import fs from "fs";
import path from "path";
import { spawn } from "child_process";
import { getGroupRoot } from "./corp-service";

export interface V4CliProbeProvider {
  provider_id: "AGY" | "CODEX" | "CLAUDE" | string;
  installed: boolean;
  binary_path?: string | null;
  resolved_argv_prefix?: string[];
  version?: string | null;
  auth_status: string;
  auth_detail?: string;
  smoke_status:
    | "LIVE_VERIFIED"
    | "BLOCKED_AUTH"
    | "BLOCKED_QUOTA"
    | "TIMEOUT"
    | "FAILED"
    | "NOT_INSTALLED"
    | "SKIPPED"
    | string;
  smoke_latency_ms?: number | null;
  smoke_exit_code?: number | null;
  smoke_output_preview?: string;
  smoke_parsed?: Record<string, unknown> | null;
  supported_flags?: string[];
  capabilities?: string[];
  probed_at?: string;
}

export interface V4CliProbeReport {
  schema_version?: number;
  generated_at: string;
  providers: V4CliProbeProvider[];
}

export interface V4RuntimeSnapshotResponse {
  ok: boolean;
  version: string;
  workspace_root: string;
  db_path: string;
  db_health: Record<string, unknown>;
  company: Record<string, unknown>;
  runtime_config: Record<string, unknown>;
  cli_probe: V4CliProbeReport | null;
  snapshot: {
    generated_at?: string;
    db_health?: Record<string, unknown>;
    counts?: Record<string, number>;
    projects?: Array<Record<string, unknown>>;
    tasks?: Array<Record<string, unknown>>;
    active_leases?: Array<Record<string, unknown>>;
    resources?: Array<Record<string, unknown>>;
    active_reservations?: Array<Record<string, unknown>>;
    cli_providers?: Array<Record<string, unknown>>;
    incidents?: Array<Record<string, unknown>>;
    emergency_controls?: Array<Record<string, unknown>>;
    effect_ledger?: Array<Record<string, unknown>>;
    audit_verdicts?: Array<Record<string, unknown>>;
    failovers?: Array<Record<string, unknown>>;
    critical_path?: Record<string, unknown>;
    cost_summary?: Record<string, unknown>;
  };
  v4_modules: string[];
  recent_backups: Array<{ name: string; size_bytes: number; modified_at: string }>;
  error?: string;
}

export interface V4SecurityScanResult {
  ok: boolean;
  input_length: number;
  secret_count: number;
  secret_findings: Array<{
    rule: string;
    severity?: string;
    match_preview?: string;
    start?: number;
    end?: number;
  }>;
  prompt_injection_count: number;
  prompt_injection_findings: Array<{
    rule: string;
    severity?: string;
    matched_text?: string;
  }>;
  quarantine_recommended: boolean;
  secret_redaction_applied: boolean;
  redacted_preview: string;
}

function getProbeReportPath(): string {
  return path.join(getGroupRoot(), "DATA", "V4_RUNTIME", "cli_probe_report.json");
}

/**
 * Fast synchronous reader for the cached V4 CLI smoke probe report.
 * Used by provider-health.ts so /api/providers/health never pays Python startup latency.
 */
export function readCachedV4CliProbe(): V4CliProbeReport | null {
  try {
    const p = getProbeReportPath();
    if (!fs.existsSync(p)) return null;
    const raw = fs.readFileSync(p, "utf-8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.providers)) {
      return parsed as V4CliProbeReport;
    }
    return null;
  } catch {
    return null;
  }
}

async function runV4Bridge<T>(
  args: string[],
  options?: { stdinJson?: Record<string, unknown>; timeoutMs?: number }
): Promise<T> {
  const root = getGroupRoot();
  const timeoutMs = options?.timeoutMs ?? 20_000;

  return new Promise<T>((resolve, reject) => {
    const pyArgs = ["-B", "-m", "SYSTEM.V4_RUNTIME.portal_bridge", ...args, "--root", root];
    const child = spawn("python", pyArgs, {
      cwd: root,
      shell: false,
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
    });

    let stdout = "";
    let stderr = "";
    let finished = false;

    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      try {
        child.kill();
      } catch {}
      reject(new Error(`V4 Runtime Bridge timeout sau ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);

    child.stdout.setEncoding("utf-8");
    child.stderr.setEncoding("utf-8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(new Error(`Không gọi được Python V4 Runtime Bridge: ${err.message}`));
    });

    child.on("close", (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);

      const trimmed = stdout.trim();
      let parsed: any = null;
      if (trimmed) {
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          const lastLine = trimmed.split(/\r?\n/).reverse().find((l) => l.trim().startsWith("{"));
          if (lastLine) {
            try {
              parsed = JSON.parse(lastLine);
            } catch {}
          }
        }
      }

      if (parsed && parsed.ok === true && code === 0) {
        resolve(parsed as T);
        return;
      }

      const errMsg =
        parsed?.error ||
        stderr.trim().slice(-400) ||
        `V4 Runtime Bridge thoát với mã ${code ?? "null"}`;
      reject(new Error(errMsg));
    });

    if (options?.stdinJson !== undefined) {
      try {
        child.stdin.write(JSON.stringify(options.stdinJson));
      } catch {}
    }
    try {
      child.stdin.end();
    } catch {}
  });
}

export async function getV4RuntimeSnapshot(): Promise<V4RuntimeSnapshotResponse> {
  return runV4Bridge<V4RuntimeSnapshotResponse>(["snapshot"], { timeoutMs: 20_000 });
}

export async function runV4CliProbe(opts?: {
  noSmoke?: boolean;
  timeoutSeconds?: number;
}): Promise<{ ok: boolean; probe_report_path: string; probe: V4CliProbeReport }> {
  const args = ["probe-cli"];
  if (opts?.noSmoke) args.push("--no-smoke");
  const smokeTimeout = Math.max(10, Math.min(60, Number(opts?.timeoutSeconds || 35)));
  args.push("--timeout", String(smokeTimeout));
  // 3 CLIs sequentially -> allow generous bounded wall timeout
  return runV4Bridge(args, { timeoutMs: opts?.noSmoke ? 30_000 : (smokeTimeout * 3 + 30) * 1000 });
}

export async function runV4ReconcileAndWatchdog(): Promise<Record<string, unknown>> {
  return runV4Bridge(["reconcile"], { timeoutMs: 25_000 });
}

export async function runV4BackupVerifyDrill(): Promise<Record<string, unknown>> {
  return runV4Bridge(["backup-drill"], { timeoutMs: 25_000 });
}

export async function scanTextWithV4Security(text: string): Promise<V4SecurityScanResult> {
  return runV4Bridge<V4SecurityScanResult>(["scan-security"], {
    stdinJson: { text },
    timeoutMs: 15_000,
  });
}

export async function triggerV4EmergencyStop(payload: {
  scope?: string;
  reason?: string;
  actor?: string;
}): Promise<Record<string, unknown>> {
  return runV4Bridge(["emergency-stop"], {
    stdinJson: payload,
    timeoutMs: 15_000,
  });
}

export async function clearV4EmergencyStop(payload: {
  control_id: string;
  actor?: string;
}): Promise<Record<string, unknown>> {
  return runV4Bridge(["clear-emergency-stop"], {
    stdinJson: payload,
    timeoutMs: 15_000,
  });
}
