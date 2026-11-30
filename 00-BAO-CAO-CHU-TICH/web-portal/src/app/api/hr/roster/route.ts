import { NextResponse } from "next/server";
import { checkChairmanPin, getAllAgentsMaster, getCompanyConfig, hrHireAgent } from "@/lib/corp-service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const deptFilter = url.searchParams.get("department") || "";
    const statusFilter = url.searchParams.get("work_status") || "";
    const q = (url.searchParams.get("q") || "").trim().toLowerCase();

    const all = getAllAgentsMaster();
    const filtered = all.filter((a) => {
      if (deptFilter && a.department_id !== deptFilter) return false;
      if (statusFilter === "RESTING") {
        if (!["ON_BREAK", "OFFLINE", "PAUSED"].includes(a.work_status)) return false;
      } else if (statusFilter && a.work_status !== statusFilter) {
        return false;
      }
      if (q) {
        const hay = `${a.employee_code} ${a.id} ${a.display_name} ${a.name} ${a.job_title} ${a.department_name} ${a.team} ${a.current_task}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const summary = {
      total: all.length,
      working: all.filter((a) => a.work_status === "WORKING").length,
      idle: all.filter((a) => a.work_status === "IDLE").length,
      on_break: all.filter((a) => a.work_status === "ON_BREAK").length,
      offline: all.filter((a) => a.work_status === "OFFLINE").length,
      paused: all.filter((a) => a.work_status === "PAUSED" || a.status === "PAUSED").length,
    };

    const cfg = getCompanyConfig();
    return NextResponse.json({
      ok: true,
      managed_by: "PHÒNG NHÂN SỰ (orch-nhan-su)",
      summary,
      departments: cfg.departments_registry || [],
      agents: filtered,
    });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json();
    if (!body.department_id || !body.display_name || !body.job_title) {
      return NextResponse.json({ ok: false, error: "Thiếu department_id, display_name hoặc job_title." }, { status: 400 });
    }
    const created = await hrHireAgent({
      department_id: body.department_id,
      display_name: body.display_name,
      codename: body.codename || body.name || body.display_name,
      job_title: body.job_title,
      level: body.level,
      team: body.team,
      ai_provider: body.ai_provider,
      ai_model: body.ai_model,
      model_tier: body.model_tier,
      task: body.task,
      work_status: body.work_status,
    });
    return NextResponse.json({ ok: true, agent: created });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
