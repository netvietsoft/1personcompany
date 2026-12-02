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
 * Spec Section 8.2 + AC-09 + F-01/F-10:
 * - Standard SSE text/event-stream with Last-Event-ID / ?after_seq= replay
 * - Enforces department resource ownership (`authorizeRunAccess`) AND token revocation/expiry disconnect mid-stream
 * - Paginates catch-up cleanly across >500 events so zero events are dropped on reconnect!
 * - Emits `reset_required` if requested cursor exceeds current max seq or an epoch replacement occurred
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
    const parsedSeq = Number(afterSeqParam ?? lastEventHeader ?? 0);
    let cursorSeq = Number.isFinite(parsedSeq) && parsedSeq >= 0 ? parsedSeq : 0;

    const encoder = new TextEncoder();

    const stream = new ReadableStream({
      start(controller) {
        let closed = false;
        const safeEnqueue = (chunk: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            closed = true;
          }
        };

        const currentRun = coordinator.store.getRun(id);
        if (!currentRun) {
          closed = true;
          controller.close();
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

        // F-10: Paginated catch-up so histories >500 events replay completely without truncation!
        const pageSize = 250;
        for (let pages = 0; pages < 40; pages++) {
          const batch = coordinator.store.listEventsAfter(id, cursorSeq, pageSize);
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
          }
          if (batch.length < pageSize) break;
        }

        safeEnqueue(
          formatSseFrame({
            event: "snapshot",
            data: {
              run_id: currentRun.id,
              run_state: currentRun.run_state,
              acceptance_state: currentRun.acceptance_state,
              observation_state: currentRun.observation_state,
              last_event_seq: cursorSeq,
              version: currentRun.version,
            },
          })
        );

        const isTerminal = ["SUCCEEDED", "FAILED", "CANCELLED"].includes(currentRun.run_state);
        if (snapshotOnce || isTerminal) {
          closed = true;
          controller.close();
          return;
        }

        let ticks = 0;
        const interval = setInterval(() => {
          if (closed) {
            clearInterval(interval);
            return;
          }
          ticks++;
          // F-01: Re-check scoped token revocation / expiry on long-lived SSE connections!
          if (!isPrincipalTokenValid(principal, coordinator.store.root)) {
            safeEnqueue(
              formatSseFrame({
                event: "auth_revoked",
                data: { run_id: id, reason: "Token đã hết hạn hoặc bị thu hồi." },
              })
            );
            clearInterval(interval);
            closed = true;
            controller.close();
            return;
          }
          const latest = coordinator.store.getRun(id);
          if (!latest) {
            clearInterval(interval);
            closed = true;
            controller.close();
            return;
          }
          // Priority 5 (F-10): Paginated drain loop so >100 trailing events NEVER drop before terminal close!
          const livePageSize = 250;
          for (let page = 0; page < 40; page++) {
            const delta = coordinator.store.listEventsAfter(id, cursorSeq, livePageSize);
            if (delta.length === 0) break;
            for (const ev of delta) {
              safeEnqueue(
                formatSseFrame({
                  id: ev.event_seq,
                  event: ev.event_type === "TIMELINE_EPOCH_REPLACED" ? "reset_required" : "runtime_event",
                  data: ev,
                })
              );
              cursorSeq = Math.max(cursorSeq, ev.event_seq);
            }
            if (delta.length < livePageSize) break;
          }

          if (["SUCCEEDED", "FAILED", "CANCELLED"].includes(latest.run_state)) {
            // Final drain pass in case events arrived concurrently with terminal transition
            while (true) {
              const tail = coordinator.store.listEventsAfter(id, cursorSeq, livePageSize);
              if (tail.length === 0) break;
              for (const ev of tail) {
                safeEnqueue(
                  formatSseFrame({
                    id: ev.event_seq,
                    event: ev.event_type === "TIMELINE_EPOCH_REPLACED" ? "reset_required" : "runtime_event",
                    data: ev,
                  })
                );
                cursorSeq = Math.max(cursorSeq, ev.event_seq);
              }
              if (tail.length < livePageSize) break;
            }
            safeEnqueue(
              formatSseFrame({
                event: "snapshot",
                data: {
                  run_id: latest.id,
                  run_state: latest.run_state,
                  acceptance_state: latest.acceptance_state,
                  observation_state: latest.observation_state,
                  last_event_seq: cursorSeq,
                  version: latest.version,
                },
              })
            );
            clearInterval(interval);
            closed = true;
            controller.close();
            return;
          }

          if (ticks % 10 === 0) {
            safeEnqueue(`: keepalive ${new Date().toISOString()}\n\n`);
          }
        }, 1200);

        req.signal.addEventListener("abort", () => {
          clearInterval(interval);
          closed = true;
          try {
            controller.close();
          } catch {}
        });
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
