import { NextResponse } from "next/server";
import { checkChairmanPin, hrUpdateAgent } from "@/lib/corp-service";

export const dynamic = "force-dynamic";

export async function PATCH(req: Request, context: { params: Promise<{ agentId: string }> }) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const { agentId } = await context.params;
    const body = await req.json();
    const updated = await hrUpdateAgent(decodeURIComponent(agentId), {
      display_name: body.display_name,
      codename: body.codename ?? body.name,
      job_title: body.job_title,
      level: body.level,
      team: body.team,
      ai_provider: body.ai_provider,
      ai_model: body.ai_model,
      model_tier: body.model_tier,
      task: body.task,
      current_task: body.current_task,
      work_status: body.work_status,
      target_department_id: body.target_department_id,
      actor: body.actor || "Phòng Nhân sự (orch-nhan-su)",
    });
    return NextResponse.json({ ok: true, agent: updated });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
