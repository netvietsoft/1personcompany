import path from "path";
import { NextResponse } from "next/server";
import { probeMySql } from "@/lib/db";
import { getAllAgentsMaster, getCompanyConfig, getExecutiveReport, getGroupRoot, getRuntimeMode, getSystemControlState, readJsonSafe } from "@/lib/corp-service";
import { inspectAllProvidersHealth } from "@/lib/provider-health";
import { getAllIssuesAcrossCorporation, getCeoWorkBoard } from "@/lib/work-service";
import { ensureAdsWatchdogSchedulerStarted } from "@/lib/ads-watchdog-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    ensureAdsWatchdogSchedulerStarted();
    const root = getGroupRoot();
    const [dbStatus, providerHealth] = await Promise.all([probeMySql(), inspectAllProvidersHealth()]);
    const executiveReport = getExecutiveReport();
    const companyConfig = getCompanyConfig();
    const ceoBoard = getCeoWorkBoard();
    const allWorkIssues = getAllIssuesAcrossCorporation();
    const groupResources = readJsonSafe(
      path.join(root, "00-TAI-NGUYEN-TAP-DOAN", "TAI-NGUYEN", "group_resources.json"),
      {}
    );
    const presets = readJsonSafe<Record<string, any>>(
      path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "04-MAU-NHAN-BAN-CONG-TY", "industry_presets.json"),
      { presets: {} }
    );
    const agents = getAllAgentsMaster();
    const actionSummary = {
      total: agents.length,
      working: agents.filter((a) => a.work_status === "WORKING").length,
      idle: agents.filter((a) => a.work_status === "IDLE").length,
      on_break: agents.filter((a) => a.work_status === "ON_BREAK").length,
      offline: agents.filter((a) => a.work_status === "OFFLINE").length,
      paused: agents.filter((a) => a.work_status === "PAUSED" || a.status === "PAUSED").length,
    };

    return NextResponse.json({
      ok: true,
      runtime_mode: getRuntimeMode(),
      system_control: getSystemControlState(),
      db_status: dbStatus,
      provider_health: providerHealth,
      executive_report: executiveReport,
      company_config: companyConfig,
      group_resources: groupResources,
      industry_presets: presets.presets || {},
      workforce_action: actionSummary,
      work_summary: {
        chairman_requests_count: ceoBoard.chairman_requests.length,
        ceo_assignments_count: ceoBoard.ceo_assignments.length,
        active_issues_count: ceoBoard.all_issues_summary.total_issues,
        issues_by_department: ceoBoard.all_issues_summary.by_department,
        recent_issues: allWorkIssues.slice(0, 6),
      },
    });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
