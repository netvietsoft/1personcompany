import { NextRequest } from "next/server";
import { RuntimeApiError } from "@/lib/runtime/contracts";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import { getCorrelationId, handleRuntimeApiError } from "@/lib/runtime/http-helpers";
import { authenticateRuntimeRequest, authorizeRunAccess, isPrincipalTokenValid } from "@/lib/runtime/policy";

export const dynamic = "force-dynamic";

function formatSseFrame(opts: { id?: number | string; event?: string; data: unknown }): string {
  const lines: string[] = [];
  if (opts.id !== undefined) lines.push(`id: ${opts.id}`);
  if (opts.event) lines.push(`event: ${opts.event}`);
  lines.push(`data: ${JSON.stringify(opts.data)}`);
  return lines.join("\n") + "\n\n";
}

/**
 * Spec Section 8.2 + AC-09 + F-01/F-10 + v2.3 Priority 5:
 * - Standard SSE text/event-stream with Last-Event-ID / ?after_seq= replay
 * - Enforces department resource ownership (`authorizeRunAccess`) AND token revocation/expiry disconnect mid-stream
 * - Replays FULL persisted history (>10,000+ events) in async-yielding 250-row pages without silent truncation!
 * - If caller passes explicit `?max_events=N`, stops cleanly at N events and emits explicit `page_end` +
 *   `snapshot` with `{ has_more: true, next_after_seq, persisted_last_seq }` so client can resume deterministically.
 */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = getCorrelationId(req);
  try {
    const principal = authenticateRuntimeRequest(req.headers, "runtime:read");
    const { id } = await context.params;
    const coordinator = getRuntimeCoordinator();
    const run = coordinator.store.getRun(id);
    if (!run) {
      throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${id}'.`);
    }
    authorizeRunAccess(principal, run, "stream_events");

    const lastEventHeader = req.headers.get("last-event-id");
    const afterSeqParam = req.nextUrl.searchParams.get("after_seq");
    const snapshotOnce = req.nextUrl.searchParams.get("snapshot_once") === "1";
    const maxEventsRaw = req.nextUrl.searchParams.get("max_events");
    let maxEvents: number | null = null;
    if (maxEventsRaw !== null && maxEventsRaw.trim() !== "") {
      const n = Number(maxEventsRaw);
      if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) {
        throw new RuntimeApiError(
          400,
          "INVALID_REQUEST",
          `Tham số max_events ('${maxEventsRaw}') không hợp lệ — bắt buộc là số nguyên >= 1.`
        );
      }
      maxEvents = n;
    }
    // HIGH-01: Blank `?after_seq=` MUST NOT shadow `Last-Event-ID` header!
    const effectiveAfterRaw =
      afterSeqParam !== null && afterSeqParam.trim() !== ""
        ? afterSeqParam.trim()
        : lastEventHeader !== null && lastEventHeader.trim() !== ""
        ? lastEventHeader.trim()
        : "0";
    const parsedSeq = Number(effectiveAfterRaw);
    if (!Number.isFinite(parsedSeq) || parsedSeq < 0) {
      throw new RuntimeApiError(
        400,
        "INVALID_REQUEST",
        `Tham số after_seq / Last-Event-ID ('${effectiveAfterRaw}') không hợp lệ.`
      );
    }
    let cursorSeq = Math.floor(parsedSeq);

    const encoder = new TextEncoder();

    const stream = new ReadableStream({
      async start(controller) {
        let closed = false;
        let interval: ReturnType<typeof setInterval> | null = null;
        const safeEnqueue = (chunk: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            closed = true;
          }
        };
        const safeClose = () => {
          if (interval) {
            clearInterval(interval);
            interval = null;
          }
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {}
          }
        };

        req.signal.addEventListener("abort", () => safeClose());

        const drainEvents = async (limitRemaining: number | null): Promise<{ emitted: number; hitLimit: boolean }> => {
          const pageSize = 250;
          let emitted = 0;
          let pages = 0;
          while (!closed) {
            const take = limitRemaining !== null ? Math.min(pageSize, limitRemaining - emitted) : pageSize;
            if (take <= 0) {
              return { emitted, hitLimit: true };
            }
            const batch = coordinator.store.listEventsAfter(id, cursorSeq, take);
            if (batch.length === 0) break;
            for (const ev of batch) {
              safeEnqueue(
                formatSseFrame({
                  id: ev.event_seq,
                  event: ev.event_type === "TIMELINE_EPOCH_REPLACED" ? "reset_required" : "runtime_event",
                  data: ev,
                })
              );
              cursorSeq = Math.max(cursorSeq, ev.event_seq);
              emitted++;
            }
            pages++;
            if (limitRemaining !== null && emitted >= limitRemaining) {
              const probeMore = coordinator.store.listEventsAfter(id, cursorSeq, 1);
              return { emitted, hitLimit: probeMore.length > 0 };
            }
            // HIGH-01: Respect stream backpressure when consumer queue is full!
            if (controller.desiredSize !== null && controller.desiredSize <= 0) {
              await new Promise((r) => setTimeout(r, 10));
            } else if (pages % 4 === 0) {
              await new Promise((r) => setImmediate(r));
            }
            if (batch.length < take) break;
          }
          return { emitted, hitLimit: false };
        };

        const currentRun = coordinator.store.getRun(id);
        if (!currentRun) {
          safeClose();
          return;
        }

        // Cursor ahead of persisted sequence -> emit reset_required per Section 8.2!
        if (cursorSeq > currentRun.last_event_seq) {
          safeEnqueue(
            formatSseFrame({
              event: "reset_required",
              data: {
                run_id: id,
                requested_after_seq: cursorSeq,
                current_last_seq: currentRun.last_event_seq,
                reason: "CURSOR_EXPIRED",
              },
            })
          );
          cursorSeq = 0;
        }

        // Priority 5 & HIGH-01: Drain ALL persisted events without silent truncation OR live-to-terminal race drops!
        const catchup = await drainEvents(maxEvents);
        if (closed) return;

        let refreshed = coordinator.store.getRun(id) || currentRun;
        if (maxEvents === null) {
          let guardPasses = 0;
          while (!closed && cursorSeq < refreshed.last_event_seq && guardPasses < 8) {
            await drainEvents(null);
            refreshed = coordinator.store.getRun(id) || refreshed;
            guardPasses++;
          }
        }
        const persistedLastSeq = refreshed.last_event_seq;
        // HIGH-01: Unconditionally report has_more whenever persistedLastSeq > cursorSeq!
        const hasMore = catchup.hitLimit || cursorSeq < persistedLastSeq;

        if (hasMore) {
          safeEnqueue(
            formatSseFrame({
              event: "page_end",
              data: {
                run_id: refreshed.id,
                has_more: true,
                next_after_seq: cursorSeq,
                persisted_last_seq: persistedLastSeq,
                emitted_count: catchup.emitted,
              },
            })
          );
        }

        safeEnqueue(
          formatSseFrame({
            event: "snapshot",
            data: {
              run_id: refreshed.id,
              run_state: refreshed.run_state,
              acceptance_state: refreshed.acceptance_state,
              observation_state: refreshed.observation_state,
              last_event_seq: cursorSeq,
              persisted_last_seq: persistedLastSeq,
              has_more: hasMore,
              next_after_seq: hasMore ? cursorSeq : null,
              version: refreshed.version,
            },
          })
        );

        const isTerminal = ["SUCCEEDED", "FAILED", "CANCELLED"].includes(refreshed.run_state);
        if (snapshotOnce || isTerminal || hasMore) {
          safeClose();
          return;
        }

        let ticks = 0;
        let draining = false;
        interval = setInterval(() => {
          if (closed || draining) return;
          draining = true;
          void (async () => {
            try {
              ticks++;
              // F-01: Re-check scoped token revocation / expiry on long-lived SSE connections!
              if (!isPrincipalTokenValid(principal, coordinator.store.root)) {
                safeEnqueue(
                  formatSseFrame({
                    event: "auth_revoked",
                    data: { run_id: id, reason: "Token đã hết hạn hoặc bị thu hồi." },
                  })
                );
                safeClose();
                return;
              }
              const latest = coordinator.store.getRun(id);
              if (!latest) {
                safeClose();
                return;
              }
              await drainEvents(null);
              if (closed) return;

              const postDrainRun = coordinator.store.getRun(id) || latest;
              if (["SUCCEEDED", "FAILED", "CANCELLED"].includes(postDrainRun.run_state)) {
                // HIGH-01: Drain until cursorSeq catches up to final persisted last_event_seq!
                let finalRun = postDrainRun;
                let finalPasses = 0;
                while (!closed && cursorSeq < finalRun.last_event_seq && finalPasses < 8) {
                  await drainEvents(null);
                  finalRun = coordinator.store.getRun(id) || finalRun;
                  finalPasses++;
                }
                const finalHasMore = cursorSeq < finalRun.last_event_seq;
                if (finalHasMore) {
                  safeEnqueue(
                    formatSseFrame({
                      event: "page_end",
                      data: {
                        run_id: finalRun.id,
                        has_more: true,
                        next_after_seq: cursorSeq,
                        persisted_last_seq: finalRun.last_event_seq,
                      },
                    })
                  );
                }
                safeEnqueue(
                  formatSseFrame({
                    event: "snapshot",
                    data: {
                      run_id: finalRun.id,
                      run_state: finalRun.run_state,
                      acceptance_state: finalRun.acceptance_state,
                      observation_state: finalRun.observation_state,
                      last_event_seq: cursorSeq,
                      persisted_last_seq: finalRun.last_event_seq,
                      has_more: finalHasMore,
                      next_after_seq: finalHasMore ? cursorSeq : null,
                      version: finalRun.version,
                    },
                  })
                );
                safeClose();
                return;
              }

              if (ticks % 10 === 0) {
                safeEnqueue(`: keepalive ${new Date().toISOString()}\n\n`);
              }
            } finally {
              draining = false;
            }
          })();
        }, 1200);
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Correlation-Id": correlationId,
      },
    });
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}
