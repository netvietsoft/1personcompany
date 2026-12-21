/**
 * Native NextAI Durable Daemon Adapter (RT-05)
 * Bridges the verified NextAI Durable Session Daemon v2 (:4789) behind the canonical AgentRuntimeAdapter interface
 * WITHOUT breaking warm agy stream-json sessions or codex/claude native resume!
 */

import {
  cancelCliJob,
  ensureNextAiDaemonOnline,
  NEXTAI_DAEMON_URL,
  probeNextAiDaemon,
} from "../../nextai-daemon-service";
import type {
  AgentRuntimeAdapter,
  ArchiveReceipt,
  AuthorizedArchiveCommand,
  AuthorizedCancelCommand,
  AuthorizedPermissionDecision,
  AuthorizedPromptCommand,
  AuthorizedSessionInput,
  CancelReceipt,
  CorrelationKey,
  DecisionReceipt,
  DeliveryReceipt,
  HistoryPage,
  RuntimeCapabilities,
  SessionReceipt,
  SessionRef,
  SessionSnapshot,
} from "../contracts";

export const NATIVE_CAPABILITIES: RuntimeCapabilities = {
  supports_worktree: true,
  supports_labels_lookup: true,
  supports_turn_identity: true,
  supports_history_cursor: true,
  send_modes: ["queue", "interrupt"],
  supports_permission_decision: false,
  supports_confirmed_cancel: true,
  supports_parentage: false,
};

function nowIso(): string {
  return new Date().toISOString();
}

function mapProviderToCliTool(provider: string, model: string): "agy" | "codex" | "claude" {
  const p = (provider || "").toLowerCase();
  const m = (model || "").toLowerCase();
  if (p === "codex" || p === "openai" || /^(gpt-|o3|o4|codex)/i.test(m)) return "codex";
  if (p === "claude" || p === "anthropic") {
    return /^claude-(opus|sonnet)-5-5/i.test(m) ? "agy" : "claude";
  }
  return "agy";
}

export class NativeNextAiAdapter implements AgentRuntimeAdapter {
  readonly backend = "native" as const;

  async capabilities(_hostId: string): Promise<RuntimeCapabilities> {
    return { ...NATIVE_CAPABILITIES };
  }

  async createSession(input: AuthorizedSessionInput): Promise<SessionReceipt> {
    const online = await ensureNextAiDaemonOnline();
    if (!online) {
      return {
        status: "FAILED",
        error_code: "BACKEND_UNAVAILABLE",
        error: "NextAI Local Daemon (:4789) không phản hồi khi khởi tạo phiên.",
        observed_at: nowIso(),
      };
    }
    // Native durable daemon session key is deterministic per run/scope
    const externalAgentId = `native:${input.run_id}`;
    return {
      status: "CONFIRMED",
      external_agent_id: externalAgentId,
      external_turn_id: `turn:${input.run_id}:1`,
      observed_at: nowIso(),
      raw: { host_id: input.host_id, labels: input.labels },
    };
  }

  async findSessions(correlation: CorrelationKey): Promise<SessionSnapshot[]> {
    try {
      const res = await fetch(`${NEXTAI_DAEMON_URL}/jobs?limit=60`, {
        cache: "no-store",
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return [];
      const data: any = await res.json();
      const jobs: any[] = Array.isArray(data?.jobs) ? data.jobs : [];
      const matches = jobs.filter(
        (j) =>
          (correlation.run_id && (j.job_id === correlation.run_id || j.meta?.run_id === correlation.run_id)) ||
          (correlation.external_agent_id && j.session_key === correlation.external_agent_id)
      );
      return matches.map((j) => this.mapJobToSnapshot(j));
    } catch {
      return [];
    }
  }

  async inspectSession(ref: SessionRef): Promise<SessionSnapshot> {
    const jobId = ref.external_turn_id || ref.external_agent_id.replace(/^native:/, "");
    try {
      const res = await fetch(`${NEXTAI_DAEMON_URL}/jobs/${encodeURIComponent(jobId)}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const data: any = await res.json();
        if (data?.job) return this.mapJobToSnapshot(data.job, ref.external_agent_id);
      }
    } catch {}
    return {
      external_agent_id: ref.external_agent_id,
      host_id: ref.host_id,
      state: "UNKNOWN",
      external_turn_id: ref.external_turn_id || undefined,
      observed_at: nowIso(),
    };
  }

  private mapJobToSnapshot(j: any, fallbackAgentId?: string): SessionSnapshot {
    const st = String(j.status || "").toUpperCase();
    const mapped: SessionSnapshot["state"] =
      st === "COMPLETED"
        ? "COMPLETED"
        : st === "FAILED"
        ? "FAILED"
        : st === "CANCELLED"
        ? "CANCELLED"
        : st === "RUNNING" || st === "QUEUED" || st === "CANCEL_REQUESTED"
        ? "RUNNING"
        : "UNKNOWN";
    return {
      external_agent_id: fallbackAgentId || j.session_key || `native:${j.job_id}`,
      host_id: "local-native",
      state: mapped,
      external_turn_id: j.job_id,
      output_text: j.result_text || "",
      error: j.error || "",
      observed_at: nowIso(),
      raw: {
        daemon_status: st,
        process_exited: j.process_exited ?? null,
      },
    };
  }

  async send(input: AuthorizedPromptCommand): Promise<DeliveryReceipt> {
    if (!NATIVE_CAPABILITIES.send_modes.includes(input.mode)) {
      return {
        status: "FAILED",
        error_code: "UNSUPPORTED_CAPABILITY",
        error: `Native adapter không hỗ trợ chế độ '${input.mode}'. Hỗ trợ: ${NATIVE_CAPABILITIES.send_modes.join(", ")}.`,
        observed_at: nowIso(),
      };
    }
    const cliTool = mapProviderToCliTool(input.provider, input.model);
    const turnJobId = input.ref.external_turn_id || input.run_id;
    try {
      const res = await fetch(`${NEXTAI_DAEMON_URL}/jobs/enqueue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          job_id: turnJobId,
          scope: input.ref.session_id,
          kind: "task",
          session_key: input.ref.external_agent_id,
          persist_session: false,
          cli_tool: cliTool,
          model: input.model,
          effort: input.effort || "medium",
          permission_mode: input.permission_mode || "read-only",
          prompt: input.prompt,
          images: input.images || [],
          cwd: input.cwd,
          // ERR-044 (21/12/2026): 240s produced false FAILED runs; code work via codex needs more headroom.
          timeout_ms: input.timeout_ms || (cliTool === "codex" ? 720_000 : 480_000),
          meta: {
            run_id: input.run_id,
            command_id: input.command_id,
            session_id: input.ref.session_id,
          },
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        return {
          status: "FAILED",
          error: `NextAI Daemon enqueue HTTP ${res.status}`,
          observed_at: nowIso(),
        };
      }
      const data: any = await res.json();
      return {
        status: "ACCEPTED",
        external_turn_id: data.job_id || turnJobId,
        observed_at: nowIso(),
        raw: data,
      };
    } catch (err: any) {
      // Transport failure after send -> UNKNOWN so reconciler verifies rather than blind retry!
      return {
        status: "UNKNOWN",
        external_turn_id: turnJobId,
        error: err instanceof Error ? err.message : String(err),
        observed_at: nowIso(),
      };
    }
  }

  async cancel(input: AuthorizedCancelCommand): Promise<CancelReceipt> {
    const jobId = input.ref.external_turn_id || input.run_id;
    // Check if already completed first (AC-07: late cancel must NOT erase natural completion!)
    const snap = await this.inspectSession(input.ref);
    if (snap.state === "COMPLETED" || snap.state === "FAILED") {
      return {
        status: "ALREADY_FINISHED",
        external_turn_id: jobId,
        observed_at: nowIso(),
        raw: { actual_state: snap.state },
      };
    }
    try {
      const r = await cancelCliJob(jobId);
      if (r.already_finished) {
        return {
          status: "ALREADY_FINISHED",
          external_turn_id: jobId,
          observed_at: nowIso(),
          raw: r,
        };
      }
      if (r.cancelled && r.process_exited === true) {
        return {
          status: "CONFIRMED",
          external_turn_id: jobId,
          observed_at: nowIso(),
          raw: r,
        };
      }
      if (r.accepted) {
        return {
          status: "ACCEPTED",
          external_turn_id: jobId,
          observed_at: nowIso(),
          raw: r,
        };
      }
      return {
        status: "UNKNOWN",
        external_turn_id: jobId,
        observed_at: nowIso(),
        raw: r,
      };
    } catch (err: any) {
      return {
        status: "FAILED",
        external_turn_id: jobId,
        error: err instanceof Error ? err.message : String(err),
        observed_at: nowIso(),
      };
    }
  }

  async decidePermission(_input: AuthorizedPermissionDecision): Promise<DecisionReceipt> {
    return {
      status: "FAILED",
      error: "UNSUPPORTED_CAPABILITY: Native CLI adapter không hỗ trợ interactive permission decision.",
      observed_at: nowIso(),
    };
  }

  async readHistory(ref: SessionRef, cursor?: string): Promise<HistoryPage> {
    const snap = await this.inspectSession(ref);
    const events: HistoryPage["events"] = [];
    if (snap.state !== "UNKNOWN") {
      const key = `native:${ref.external_turn_id || ref.external_agent_id}:${snap.state}`;
      if (cursor !== key) {
        events.push({
          source_event_key: key,
          source_cursor: key,
          event_type: `BACKEND_STATE_${snap.state}`,
          payload: {
            state: snap.state,
            output_preview: (snap.output_text || "").slice(0, 400),
            error: snap.error || "",
          },
          occurred_at: snap.observed_at,
        });
      }
      return { events, next_cursor: key, history_complete: true };
    }
    return { events: [], next_cursor: cursor || null, history_complete: false };
  }

  async archive(input: AuthorizedArchiveCommand): Promise<ArchiveReceipt> {
    try {
      await fetch(`${NEXTAI_DAEMON_URL}/sessions/hibernate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_key: input.ref.external_agent_id }),
        signal: AbortSignal.timeout(2500),
      });
      return { status: "CONFIRMED", observed_at: nowIso() };
    } catch (err: any) {
      return { status: "UNKNOWN", error: err instanceof Error ? err.message : String(err), observed_at: nowIso() };
    }
  }

  async probeHostHealth() {
    const h = await probeNextAiDaemon();
    return {
      host_id: "local-native",
      backend: "native" as const,
      version: h.architecture || "nextai-durable-daemon-v2",
      capability_snapshot: NATIVE_CAPABILITIES,
      health_status: h.online ? ("ONLINE" as const) : ("OFFLINE" as const),
    };
  }
}
