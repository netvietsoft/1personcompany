import { NextResponse } from "next/server";
import { checkChairmanPin, getSystemControlState } from "@/lib/corp-service";
import {
  acknowledgeHourlyAdsAlert,
  approveDailyAdsReportByChairman,
  generateDailyAdsSlotReport,
  getAdsWatchdogOverview,
  reviewDailyAdsReportByHead,
  runAdsWatchdogTick,
  runHourlyAdsWatchdogCycle,
  updateHourlyWatchdogConfig,
  updateWatchdogConfig,
  type AdsSlotId,
} from "@/lib/ads-watchdog-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ ok: true, data: getAdsWatchdogOverview() });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || "Lỗi tải trạng thái Watchdog Ads" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  const sys = getSystemControlState();
  if (sys.emergency_stop) {
    return NextResponse.json({ ok: false, error: `Hệ thống đang Dừng khẩn: ${sys.reason}` }, { status: 423 });
  }

  try {
    const body = await req.json();
    const action = String(body.action || "");

    if (action === "TICK_NOW") {
      const tick = await runAdsWatchdogTick("MANUAL_TICK");
      return NextResponse.json({ ok: true, tick, data: getAdsWatchdogOverview() });
    }

    if (action === "RUN_HOURLY_NOW") {
      const hourlyRun = await runHourlyAdsWatchdogCycle({
        triggeredBy: body.actor ? String(body.actor) : "Chủ tịch / Giám đốc MKT kích quét 1h ngay",
        forceWriteReport: body.force_write_report !== false,
      });
      return NextResponse.json({ ok: true, hourly_run: hourlyRun, data: getAdsWatchdogOverview() });
    }

    if (action === "UPDATE_HOURLY_CONFIG") {
      const hourlyConfig = updateHourlyWatchdogConfig({
        enabled: body.enabled,
        interval_minutes: body.interval_minutes,
        auto_escalate_critical_loss: body.auto_escalate_critical_loss,
        auto_notify_rnd: body.auto_notify_rnd,
        thresholds: body.thresholds,
      });
      return NextResponse.json({ ok: true, hourly_config: hourlyConfig, data: getAdsWatchdogOverview() });
    }

    if (action === "ACKNOWLEDGE_ALERT") {
      const alert = acknowledgeHourlyAdsAlert({
        alert_id: String(body.alert_id || ""),
        status: String(body.status || "RESOLVED") as "SENT_TO_RND" | "APPROVED_PAUSE" | "RESOLVED",
        note: body.note ? String(body.note) : "",
        actor: body.actor ? String(body.actor) : undefined,
      });
      return NextResponse.json({ ok: true, alert, data: getAdsWatchdogOverview() });
    }

    if (action === "RUN_SLOT_NOW") {
      const slotId = String(body.slot_id || "") as AdsSlotId;
      const run = await generateDailyAdsSlotReport(slotId, {
        dateStr: body.date ? String(body.date) : undefined,
        triggeredBy: body.actor ? String(body.actor) : "Chủ tịch / Trưởng phòng kích chạy ngay",
        forceRegenerate: true,
      });
      return NextResponse.json({ ok: true, run, data: getAdsWatchdogOverview() });
    }

    if (action === "HEAD_APPROVE_SUBMIT" || action === "HEAD_REQUEST_REVISION") {
      const run = await reviewDailyAdsReportByHead({
        run_key: String(body.run_key || ""),
        decision: action === "HEAD_APPROVE_SUBMIT" ? "APPROVE_SUBMIT" : "REQUEST_REVISION",
        note: body.note ? String(body.note) : "",
        actor: body.actor ? String(body.actor) : undefined,
      });
      return NextResponse.json({ ok: true, run, data: getAdsWatchdogOverview() });
    }

    if (action === "CHAIRMAN_APPROVE_PLAN") {
      const run = await approveDailyAdsReportByChairman({
        run_key: String(body.run_key || ""),
        note: body.note ? String(body.note) : "",
        actor: body.actor ? String(body.actor) : "Chủ tịch Tony Phạm",
      });
      return NextResponse.json({ ok: true, run, data: getAdsWatchdogOverview() });
    }

    if (action === "UPDATE_CONFIG") {
      updateWatchdogConfig({
        enabled: body.enabled,
        auto_dispatch_on_time: body.auto_dispatch_on_time,
        grace_minutes: body.grace_minutes,
      });
      return NextResponse.json({ ok: true, data: getAdsWatchdogOverview() });
    }

    return NextResponse.json({ ok: false, error: `Không hỗ trợ hành động Watchdog '${action}'.` }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || "Lỗi thực thi Watchdog Ads" }, { status: 400 });
  }
}
