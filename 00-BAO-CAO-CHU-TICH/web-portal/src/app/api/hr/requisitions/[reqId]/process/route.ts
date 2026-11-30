import { NextResponse } from "next/server";
import { checkChairmanPin, processHrRequisition } from "@/lib/corp-service";

export const dynamic = "force-dynamic";

export async function POST(req: Request, context: { params: Promise<{ reqId: string }> }) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const { reqId } = await context.params;
    const body = await req.json();
    const decision = body.decision === "REJECT" ? "REJECT" : "FULFILL";
    const result = await processHrRequisition(decodeURIComponent(reqId), decision, {
      display_name: body.display_name,
      codename: body.codename,
      job_title: body.job_title,
      level: body.level,
      team: body.team,
      ai_provider: body.ai_provider,
      ai_model: body.ai_model,
      work_status: body.work_status,
      target_department_id: body.target_department_id,
      hr_note: body.hr_note,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
