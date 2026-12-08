import { NextResponse } from "next/server";
import { appendActivityLog, checkChairmanPin } from "@/lib/corp-service";
import {
  clearV4EmergencyStop,
  getV4RuntimeSnapshot,
  runV4BackupVerifyDrill,
  runV4CliProbe,
  runV4ReconcileAndWatchdog,
  scanTextWithV4Security,
  triggerV4EmergencyStop,
} from "@/lib/v4-runtime-bridge";

export const dynamic = "force-dynamic";

async function logV4Action(actionCode: string, actionNote: string): Promise<void> {
  try {
    await appendActivityLog({
      agent_id: "v4-runtime-platform",
      employee_code: "SYS-V4-RUNTIME",
      display_name: "V4 Runtime Platform",
      department_id: "orch-cong-nghe",
      department_name: "Phòng Công Nghệ & Sản Phẩm",
      previous_status: "WORKING",
      new_status: "WORKING",
      action_note: `[${actionCode}] ${actionNote}`,
      actor: "Chủ tịch Tập đoàn",
    });
  } catch {
    // Best-effort audit mirror; never fail V4 control plane response
  }
}

export async function GET() {
  try {
    const data = await getV4RuntimeSnapshot();
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 503 }
    );
  }
}

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  }

  try {
    const body = await req.json();
    const action = String(body.action || "").toUpperCase();

    if (action === "PROBE_CLI") {
      const noSmoke = Boolean(body.no_smoke);
      const timeoutSeconds = Number(body.timeout_seconds || 35);
      const res = await runV4CliProbe({ noSmoke, timeoutSeconds });
      const liveCount = (res.probe.providers || []).filter((p) => p.smoke_status === "LIVE_VERIFIED").length;
      const totalCount = (res.probe.providers || []).length;
      await logV4Action(
        "V4_CLI_PROBE",
        `Đã chạy V4 CLI Capability Probe (${noSmoke ? "nhanh" : "smoke test thật"}): ${liveCount}/${totalCount} CLI LIVE_VERIFIED.`
      );
      const snapshot = await getV4RuntimeSnapshot();
      return NextResponse.json({
        ok: true,
        message: `Đã hoàn tất V4 CLI Probe: ${liveCount}/${totalCount} CLI LIVE_VERIFIED.`,
        probe: res.probe,
        data: snapshot,
      });
    }

    if (action === "RECONCILE_WATCHDOG") {
      const res = await runV4ReconcileAndWatchdog();
      await logV4Action(
        "V4_RECONCILE_WATCHDOG",
        "Chủ tịch kích hoạt đối soát khởi động & chu kỳ MasterWatchdog V4 Runtime."
      );
      const snapshot = await getV4RuntimeSnapshot();
      return NextResponse.json({
        ok: true,
        message: "Đã hoàn tất đối soát Startup Reconcile & chu kỳ MasterWatchdog V4.",
        result: res,
        data: snapshot,
      });
    }

    if (action === "BACKUP_DRILL") {
      const res = await runV4BackupVerifyDrill();
      await logV4Action(
        "V4_BACKUP_DRILL",
        "Đã chạy kiểm thử Online Backup & Restore Integrity Drill cho V4 SQLite WAL."
      );
      const snapshot = await getV4RuntimeSnapshot();
      return NextResponse.json({
        ok: true,
        message: "Backup & Restore Verify Drill cho SQLite WAL V4 đạt PASS.",
        result: res,
        data: snapshot,
      });
    }

    if (action === "SCAN_SECURITY") {
      const text = String(body.text || "");
      if (!text.trim()) {
        return NextResponse.json({ ok: false, error: "Vui lòng nhập nội dung cần quét bảo mật." }, { status: 400 });
      }
      const result = await scanTextWithV4Security(text);
      return NextResponse.json({ ok: true, scan: result });
    }

    if (action === "EMERGENCY_STOP") {
      const scope = String(body.scope || "global").trim() || "global";
      const reason = String(body.reason || "Chủ tịch kích hoạt Dừng khẩn cấp V4").trim();
      const res = await triggerV4EmergencyStop({ scope, reason, actor: "CHAIRMAN" });
      await logV4Action("V4_EMERGENCY_STOP", `Kích hoạt V4 Emergency Stop (scope=${scope}): ${reason}`);
      const snapshot = await getV4RuntimeSnapshot();
      return NextResponse.json({
        ok: true,
        message: `Đã kích hoạt Dừng khẩn cấp V4 cho phạm vi '${scope}'.`,
        result: res,
        data: snapshot,
      });
    }

    if (action === "CLEAR_EMERGENCY_STOP") {
      const controlId = String(body.control_id || "").trim();
      if (!controlId) {
        return NextResponse.json({ ok: false, error: "Thiếu mã control_id để gỡ dừng khẩn cấp." }, { status: 400 });
      }
      const res = await clearV4EmergencyStop({ control_id: controlId, actor: "CHAIRMAN" });
      await logV4Action("V4_EMERGENCY_STOP_CLEARED", `Đã gỡ Dừng khẩn cấp V4 (${controlId}).`);
      const snapshot = await getV4RuntimeSnapshot();
      return NextResponse.json({
        ok: true,
        message: `Đã gỡ lệnh dừng khẩn cấp ${controlId}.`,
        result: res,
        data: snapshot,
      });
    }

    return NextResponse.json({ ok: false, error: `Hành động '${action}' không được hỗ trợ.` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
