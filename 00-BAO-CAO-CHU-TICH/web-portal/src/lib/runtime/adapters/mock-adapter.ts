/**
 * Deterministic Mock Runtime Adapter — STRICTLY FOR AUTOMATED CONTRACT / E2E / FAILURE-INJECTION TESTS (RT-10, AC-01..AC-24)
 * Never registered in LIVE production dispatch; clearly tagged `backend: "mock"`.
 */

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

export interface MockFaultOptions {
  capabilities?: Partial<RuntimeCapabilities>;
  createResponseMode?: "CONFIRMED" | "LOST_AFTER_CREATE" | "AMBIGUOUS_DUPLICATES" | "FAILED";
  sendResponseMode?: "ACCEPTED" | "CONFIRMED" | "LOST_AFTER_SEND" | "FAILED";
  cancelMode?: "CONFIRMED" | "ALREADY_FINISHED" | "FAILED" | "TIMEOUT_UNKNOWN";
  permissionMode?: "CONFIRMED" | "FAILED";
  historyEpoch?: number;
}

function nowIso(): string {
  return new Date().toISOString();
}

export class MockRuntimeAdapter implements AgentRuntimeAdapter {
  readonly backend = "mock" as const;
  faults: MockFaultOptions;
  sessions = new Map<string, SessionSnapshot & { labels: Record<string, string>; turnSeq: number }>();
  createCalls = 0;
  sendCalls = 0;
  cancelCalls = 0;
  historyEvents = new Map<string, HistoryPage["events"]>();

  constructor(faults: MockFaultOptions = {}) {
    this.faults = { ...faults };
  }

  async capabilities(_hostId: string): Promise<RuntimeCapabilities> {
    return {
      supports_worktree: true,
      supports_labels_lookup: true,
      supports_turn_identity: true,
      supports_history_cursor: true,
      send_modes: ["queue", "steer", "interrupt"],
      supports_permission_decision: true,
      supports_confirmed_cancel: true,
      supports_parentage: true,
      ...(this.faults.capabilities || {}),
    };
  }

  async createSession(input: AuthorizedSessionInput): Promise<SessionReceipt> {
    this.createCalls++;
    const mode = this.faults.createResponseMode || "CONFIRMED";
    if (mode === "FAILED") {
      return { status: "FAILED", error: "Mock createSession failure", observed_at: nowIso() };
    }
    if (mode === "AMBIGUOUS_DUPLICATES") {
      for (let i = 1; i <= 2; i++) {
        const eid = `mock-dup-${input.run_id}-${i}`;
        this.sessions.set(eid, {
          external_agent_id: eid,
          host_id: input.host_id,
          state: "RUNNING",
          external_turn_id: `turn-${eid}-1`,
          labels: { ...input.labels, run_id: input.run_id },
          turnSeq: 1,
          observed_at: nowIso(),
        });
      }
      return { status: "UNKNOWN", error: "Network drop after ambiguous create", observed_at: nowIso() };
    }
    const eid = `mock-ses-${input.run_id}`;
    this.sessions.set(eid, {
      external_agent_id: eid,
      host_id: input.host_id,
      state: "IDLE",
      external_turn_id: `turn-${input.run_id}-1`,
      labels: { ...input.labels, run_id: input.run_id },
      turnSeq: 1,
      observed_at: nowIso(),
    });
    if (mode === "LOST_AFTER_CREATE") {
      // Session WAS created on backend, but response dropped on wire!
      return { status: "UNKNOWN", error: "Simulated response loss after createSession", observed_at: nowIso() };
    }
    return {
      status: "CONFIRMED",
      external_agent_id: eid,
      external_turn_id: `turn-${input.run_id}-1`,
      observed_at: nowIso(),
    };
  }

  async findSessions(correlation: CorrelationKey): Promise<SessionSnapshot[]> {
    const caps = await this.capabilities("mock-host");
    if (!caps.supports_labels_lookup) return [];
    const out: SessionSnapshot[] = [];
    for (const s of this.sessions.values()) {
      if (
        (correlation.external_agent_id && s.external_agent_id === correlation.external_agent_id) ||
        (correlation.run_id && s.labels.run_id === correlation.run_id)
      ) {
        out.push({ ...s });
      }
    }
    return out;
  }

  async inspectSession(ref: SessionRef): Promise<SessionSnapshot> {
    const s = this.sessions.get(ref.external_agent_id);
    if (!s) {
      return { external_agent_id: ref.external_agent_id, host_id: ref.host_id, state: "UNKNOWN", observed_at: nowIso() };
    }
    return { ...s, observed_at: nowIso() };
  }

  async send(input: AuthorizedPromptCommand): Promise<DeliveryReceipt> {
    this.sendCalls++;
    const caps = await this.capabilities(input.ref.host_id);
    if (!caps.send_modes.includes(input.mode)) {
      return {
        status: "FAILED",
        error_code: "UNSUPPORTED_CAPABILITY",
        error: `Mock backend does not support send mode '${input.mode}'`,
        observed_at: nowIso(),
      };
    }
    const mode = this.faults.sendResponseMode || "ACCEPTED";
    if (mode === "FAILED") {
      return { status: "FAILED", error: "Mock send failure", observed_at: nowIso() };
    }
    const s = this.sessions.get(input.ref.external_agent_id);
    const turnId = s ? `turn-${input.run_id}-${s.turnSeq}` : `turn-${input.run_id}-1`;
    if (s) {
      s.state = "RUNNING";
      s.external_turn_id = turnId;
      s.observed_at = nowIso();
    }
    if (mode === "LOST_AFTER_SEND") {
      return { status: "UNKNOWN", external_turn_id: turnId, error: "Response lost after send", observed_at: nowIso() };
    }
    return {
      status: mode === "CONFIRMED" ? "CONFIRMED" : "ACCEPTED",
      external_turn_id: turnId,
      observed_at: nowIso(),
    };
  }

  async cancel(input: AuthorizedCancelCommand): Promise<CancelReceipt> {
    this.cancelCalls++;
    const mode = this.faults.cancelMode || "CONFIRMED";
    const s = this.sessions.get(input.ref.external_agent_id);
    if (mode === "ALREADY_FINISHED" || s?.state === "COMPLETED") {
      return { status: "ALREADY_FINISHED", external_turn_id: s?.external_turn_id, observed_at: nowIso() };
    }
    if (mode === "FAILED") {
      return { status: "FAILED", error: "Mock cancel failed (daemon refused)", observed_at: nowIso() };
    }
    if (mode === "TIMEOUT_UNKNOWN") {
      return { status: "UNKNOWN", error: "Mock cancel timed out", observed_at: nowIso() };
    }
    if (s) s.state = "CANCELLED";
    return { status: "CONFIRMED", external_turn_id: s?.external_turn_id, observed_at: nowIso() };
  }

  async decidePermission(input: AuthorizedPermissionDecision): Promise<DecisionReceipt> {
    const caps = await this.capabilities(input.ref.host_id);
    if (!caps.supports_permission_decision) {
      return { status: "FAILED", error: "UNSUPPORTED_CAPABILITY", observed_at: nowIso() };
    }
    if (this.faults.permissionMode === "FAILED") {
      return { status: "FAILED", error: "Mock permission failure", observed_at: nowIso() };
    }
    const s = this.sessions.get(input.ref.external_agent_id);
    if (s && input.decision === "allow") s.state = "RUNNING";
    return { status: "CONFIRMED", observed_at: nowIso() };
  }

  async readHistory(ref: SessionRef, cursor?: string): Promise<HistoryPage> {
    const all = this.historyEvents.get(ref.external_agent_id) || [];
    const idx = cursor ? all.findIndex((e) => e.source_cursor === cursor) : -1;
    const slice = idx >= 0 ? all.slice(idx + 1) : all;
    const nextCursor = slice.length > 0 ? slice[slice.length - 1].source_cursor : cursor || null;
    return { events: slice, next_cursor: nextCursor, history_complete: true };
  }

  async archive(input: AuthorizedArchiveCommand): Promise<ArchiveReceipt> {
    this.sessions.delete(input.ref.external_agent_id);
    return { status: "CONFIRMED", observed_at: nowIso() };
  }

  // Test helper: mark mock session completed externally
  simulateExternalOutcome(externalAgentId: string, state: SessionSnapshot["state"], outputText = "Mock done") {
    const s = this.sessions.get(externalAgentId);
    if (s) {
      s.state = state;
      s.output_text = outputText;
      s.observed_at = nowIso();
    }
  }
}
