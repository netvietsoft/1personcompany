/**
 * Paseo Runtime Adapter with Strict Version & Capability Gating (RT-00, RT-01, RT-05, AC-01, AC-06)
 * - Detects installed `paseo --version` (e.g. `0.11.0-beta.5` vs `>= 0.18.2`)
 * - NEVER assumes upstream main APIs exist on beta.5!
 * - Explicitly rejects unsupported capabilities with `UNSUPPORTED_CAPABILITY`
 * - Uses fixed `stopPaseoAgent()` so failed/timeout stop NEVER marks STOPPED (ERR-015)
 */

import { execFile } from "child_process";
import { promisify } from "util";
import {
  getPaseoAgentLogs,
  launchPaseoFullToolAgent,
  sendPaseoFollowUp,
  stopPaseoAgent,
} from "../../agent-runtime-base";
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

const execFileAsync = promisify(execFile);

function nowIso(): string {
  return new Date().toISOString();
}

export function compareSemverMin(actual: string, minMajor: number, minMinor: number): boolean {
  const m = String(actual || "").match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return false;
  const maj = Number(m[1]);
  const min = Number(m[2]);
  if (maj !== minMajor) return maj > minMajor;
  return min >= minMinor && !/-beta|-alpha/i.test(actual);
}

/**
 * F-06: Capabilities actually implemented in this adapter right now!
 * Upgrading the Paseo binary alone NEVER enables adapter methods that are unimplemented.
 */
export const PASEO_ADAPTER_IMPLEMENTED_CAPABILITIES: RuntimeCapabilities = {
  supports_worktree: false,
  supports_labels_lookup: false,
  supports_turn_identity: false,
  supports_history_cursor: false,
  send_modes: ["queue"],
  supports_permission_decision: false,
  supports_confirmed_cancel: true,
  supports_parentage: false,
};

export function capabilitiesForPaseoVersion(version: string): RuntimeCapabilities {
  const installed = Boolean(version && version !== "not-installed" && version !== "unknown");
  const isModernStable = compareSemverMin(version, 0, 18);
  const hostSupports: RuntimeCapabilities = {
    supports_worktree: isModernStable,
    supports_labels_lookup: isModernStable,
    supports_turn_identity: isModernStable,
    supports_history_cursor: isModernStable,
    send_modes: installed ? (isModernStable ? ["queue", "steer", "interrupt"] : ["queue"]) : [],
    supports_permission_decision: isModernStable,
    supports_confirmed_cancel: installed,
    supports_parentage: isModernStable,
  };
  // Capability = intersection(probed host capabilities, actually implemented adapter methods)
  return {
    supports_worktree: hostSupports.supports_worktree && PASEO_ADAPTER_IMPLEMENTED_CAPABILITIES.supports_worktree,
    supports_labels_lookup:
      hostSupports.supports_labels_lookup && PASEO_ADAPTER_IMPLEMENTED_CAPABILITIES.supports_labels_lookup,
    supports_turn_identity:
      hostSupports.supports_turn_identity && PASEO_ADAPTER_IMPLEMENTED_CAPABILITIES.supports_turn_identity,
    supports_history_cursor:
      hostSupports.supports_history_cursor && PASEO_ADAPTER_IMPLEMENTED_CAPABILITIES.supports_history_cursor,
    send_modes: hostSupports.send_modes.filter((m) => PASEO_ADAPTER_IMPLEMENTED_CAPABILITIES.send_modes.includes(m)),
    supports_permission_decision:
      hostSupports.supports_permission_decision && PASEO_ADAPTER_IMPLEMENTED_CAPABILITIES.supports_permission_decision,
    supports_confirmed_cancel:
      hostSupports.supports_confirmed_cancel && PASEO_ADAPTER_IMPLEMENTED_CAPABILITIES.supports_confirmed_cancel,
    supports_parentage: hostSupports.supports_parentage && PASEO_ADAPTER_IMPLEMENTED_CAPABILITIES.supports_parentage,
  };
}

let cachedPaseoVersion: { version: string; at: number } | null = null;

export async function probePaseoVersion(): Promise<string> {
  if (cachedPaseoVersion && Date.now() - cachedPaseoVersion.at < 60_000) {
    return cachedPaseoVersion.version;
  }
  try {
    const cmd = process.platform === "win32" ? "cmd.exe" : "paseo";
    const args = process.platform === "win32" ? ["/c", "paseo", "--version"] : ["--version"];
    const { stdout } = await execFileAsync(cmd, args, { timeout: 5000, windowsHide: true });
    const ver = (stdout || "").trim().split(/\r?\n/)[0] || "unknown";
    cachedPaseoVersion = { version: ver, at: Date.now() };
    return ver;
  } catch {
    return "not-installed";
  }
}

export class PaseoRuntimeAdapter implements AgentRuntimeAdapter {
  readonly backend = "paseo" as const;
  private overrideVersion?: string;

  constructor(opts: { overrideVersion?: string } = {}) {
    this.overrideVersion = opts.overrideVersion;
  }

  async getVersion(): Promise<string> {
    return this.overrideVersion || (await probePaseoVersion());
  }

  async capabilities(_hostId: string): Promise<RuntimeCapabilities> {
    const ver = await this.getVersion();
    return capabilitiesForPaseoVersion(ver);
  }

  async createSession(input: AuthorizedSessionInput): Promise<SessionReceipt> {
    const ver = await this.getVersion();
    const caps = capabilitiesForPaseoVersion(ver);
    if (ver === "not-installed") {
      return {
        status: "FAILED",
        error_code: "BACKEND_UNAVAILABLE",
        error: "Paseo CLI chưa được cài đặt trên host này.",
        observed_at: nowIso(),
      };
    }
    if (input.parent_external_id && !caps.supports_parentage) {
      return {
        status: "FAILED",
        error_code: "UNSUPPORTED_CAPABILITY",
        error: `Paseo ${ver} chưa hỗ trợ parent-child session linkage (yêu cầu >= 0.18.2).`,
        observed_at: nowIso(),
      };
    }
    // Paseo beta.5 CLI creates + sends together; return accepted placeholder external ID until send
    return {
      status: "ACCEPTED",
      external_agent_id: `paseo-pending:${input.run_id}`,
      observed_at: nowIso(),
      raw: { paseo_version: ver, capabilities: caps },
    };
  }

  async findSessions(_correlation: CorrelationKey): Promise<SessionSnapshot[]> {
    // Beta 0.11.0-beta.5 lacks correlation label lookup — return empty honestly (never guess by title!)
    return [];
  }

  async inspectSession(ref: SessionRef): Promise<SessionSnapshot> {
    if (!ref.external_agent_id || ref.external_agent_id.startsWith("paseo-pending:")) {
      return {
        external_agent_id: ref.external_agent_id,
        host_id: ref.host_id,
        state: "UNKNOWN",
        observed_at: nowIso(),
      };
    }
    const res = await getPaseoAgentLogs(ref.external_agent_id);
    const rawState = String(res.status?.status || "").toLowerCase();
    const state: SessionSnapshot["state"] =
      rawState === "running"
        ? "RUNNING"
        : rawState === "completed" || rawState === "idle"
        ? "IDLE"
        : rawState === "failed" || rawState === "error"
        ? "FAILED"
        : rawState === "stopped" || rawState === "cancelled"
        ? "CANCELLED"
        : "UNKNOWN";
    return {
      external_agent_id: ref.external_agent_id,
      host_id: ref.host_id,
      state,
      output_text: res.logs || "",
      error: res.error || "",
      observed_at: nowIso(),
    };
  }

  async send(input: AuthorizedPromptCommand): Promise<DeliveryReceipt> {
    const ver = await this.getVersion();
    const caps = capabilitiesForPaseoVersion(ver);
    if (!caps.send_modes.includes(input.mode)) {
      return {
        status: "FAILED",
        error_code: "UNSUPPORTED_CAPABILITY",
        error: `Paseo ${ver} không hỗ trợ chế độ '${input.mode}' (chỉ hỗ trợ: ${caps.send_modes.join(", ")}).`,
        observed_at: nowIso(),
      };
    }

    if (input.ref.external_agent_id.startsWith("paseo-pending:")) {
      // F-06: Preserve real department_id, task_id, cwd, model, and STRICT permission_mode (never upgrade read-only!)
      const effectiveMode =
        input.permission_mode === "full-access"
          ? "full-access"
          : input.permission_mode === "standard"
            ? "standard"
            : "read-only";
      const res = await launchPaseoFullToolAgent({
        title: `[RUN ${input.run_id}]`,
        prompt: input.prompt,
        department_id: input.department_id || input.ref.session_id,
        task_id: input.task_id || input.run_id,
        provider: input.provider || "antigravity",
        model: input.model,
        cwd: input.cwd,
        strict_provider: Boolean(input.provider),
        mode: effectiveMode,
        wait_for_completion: false,
      });
      if (!res.ok || !res.paseo_agent_id) {
        return {
          status: "FAILED",
          error: res.error || "Không thể khởi chạy phiên Paseo.",
          observed_at: nowIso(),
        };
      }
      return {
        status: "ACCEPTED",
        external_turn_id: res.paseo_agent_id,
        observed_at: nowIso(),
        raw: { paseo_agent_id: res.paseo_agent_id, provider_used: res.provider_used },
      };
    }

    const follow = await sendPaseoFollowUp(input.ref.external_agent_id, input.prompt);
    return {
      status: follow.ok ? "ACCEPTED" : "FAILED",
      external_turn_id: input.ref.external_agent_id,
      output_text: follow.output,
      error: follow.error,
      observed_at: nowIso(),
    };
  }

  async cancel(input: AuthorizedCancelCommand): Promise<CancelReceipt> {
    // F-06: Placeholder external ID does NOT prove no backend process started -> return UNKNOWN, NEVER false CONFIRMED!
    if (!input.ref.external_agent_id || input.ref.external_agent_id.startsWith("paseo-pending:")) {
      return {
        status: "UNKNOWN",
        error: "Phiên Paseo đang ở trạng thái placeholder chưa có agent_id thật — không thể xác nhận dừng, cần đối soát.",
        observed_at: nowIso(),
      };
    }
    const res = await stopPaseoAgent(input.ref.external_agent_id);
    return {
      status: res.receipt.state,
      external_turn_id: input.ref.external_turn_id || undefined,
      error: res.receipt.error,
      observed_at: res.receipt.observed_at,
      raw: res.receipt,
    };
  }

  async decidePermission(_input: AuthorizedPermissionDecision): Promise<DecisionReceipt> {
    const ver = await this.getVersion();
    return {
      status: "FAILED",
      error: `UNSUPPORTED_CAPABILITY: Paseo ${ver} chưa hỗ trợ decidePermission qua adapter hiện tại.`,
      observed_at: nowIso(),
    };
  }

  async readHistory(ref: SessionRef, cursor?: string): Promise<HistoryPage> {
    const snap = await this.inspectSession(ref);
    if (snap.state === "UNKNOWN") {
      return { events: [], next_cursor: cursor || null, history_complete: false };
    }
    const key = `paseo:${ref.external_agent_id}:${snap.state}`;
    return {
      events:
        cursor === key
          ? []
          : [
              {
                source_event_key: key,
                source_cursor: key,
                event_type: `BACKEND_STATE_${snap.state}`,
                payload: { state: snap.state, log_tail: (snap.output_text || "").slice(-500) },
                occurred_at: snap.observed_at,
              },
            ],
      next_cursor: key,
      history_complete: false, // Adapter only captures snapshot, never complete cursor history
    };
  }

  async archive(_input: AuthorizedArchiveCommand): Promise<ArchiveReceipt> {
    // F-06: Refuse fake CONFIRMED when backend archive API is not implemented!
    return {
      status: "FAILED",
      error: "UNSUPPORTED_CAPABILITY: Paseo adapter chưa hỗ trợ archive phiên backend.",
      observed_at: nowIso(),
    };
  }

  async probeHostHealth() {
    const ver = await this.getVersion();
    const paseoUrl = (process.env.NEXTAI_PASEO_URL || "").trim();
    let paseoUrlValid = false;
    try {
      if (paseoUrl) {
        const u = new URL(paseoUrl);
        paseoUrlValid = u.protocol === "http:" || u.protocol === "https:";
      }
    } catch {}
    const explicitBackends = String(process.env.NEXTAI_COORDINATOR_BACKENDS || "")
      .toLowerCase()
      .split(",")
      .map((s) => s.trim());
    // Priority 3: Paseo consumer is ONLY enabled when BOTH enabled flag/list AND valid NEXTAI_PASEO_URL are configured!
    const consumerEnabled =
      paseoUrlValid &&
      (process.env.NEXTAI_ENABLE_PASEO_WORKER === "1" || explicitBackends.includes("paseo"));
    return {
      host_id: "local-paseo",
      backend: "paseo" as const,
      version: ver,
      capability_snapshot: capabilitiesForPaseoVersion(ver),
      health_status:
        ver === "not-installed"
          ? ("OFFLINE" as const)
          : consumerEnabled
            ? ("ONLINE" as const)
            : ("DEGRADED" as const),
    };
  }
}
