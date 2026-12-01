import { NextResponse } from "next/server";
import {
  checkChairmanPin,
  getSystemControlState,
  resolveChairmanEscalationDirect,
  syncAllToMySql,
} from "@/lib/corp-service";
import { approveDailyAdsReportByChairman } from "@/lib/ads-watchdog-service";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  const sys = getSystemControlState();
  if (sys.emergency_stop) {
    return NextResponse.json({ ok: false, error: `Hệ thống đang Dừng khẩn: ${sys.reason}` }, { status: 423 });
  }

  try {
    const body = await req.json();
    const escId = String(body.escalation_id || "").trim();
    const decision: "APPROVED" | "REJECTED" = body.decision === "REJECTED" ? "REJECTED" : "APPROVED";
    const note = String(body.note || "");
    if (!escId) {
      return NextResponse.json({ ok: false, error: "Thiếu escalation_id." }, { status: 400 });
    }
    const escalation = resolveChairmanEscalationDirect(escId, decision, note, "Chủ tịch Tony Phạm");
    if (escalation?.linked_watchdog_run && decision === "APPROVED") {
      try {
        await approveDailyAdsReportByChairman({
          run_key: String(escalation.linked_watchdog_run),
          note,
          actor: "Chủ tịch Tony Phạm",
        });
      } catch {}
    }
    await syncAllToMySql();
    return NextResponse.json({ ok: true, escalation });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
