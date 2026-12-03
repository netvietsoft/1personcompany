import { NextResponse } from "next/server";
import { checkChairmanPin, getHrRequisitions, submitHrRequisition } from "@/lib/corp-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const list = getHrRequisitions();
    return NextResponse.json({
      ok: true,
      pending_count: list.filter((r) => r.status === "PENDING").length,
      requisitions: list,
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
    if (!body.requesting_department || !body.requested_job_title) {
      return NextResponse.json({ ok: false, error: "Thiếu requesting_department hoặc requested_job_title." }, { status: 400 });
    }
    const created = await submitHrRequisition({
      request_type: body.request_type,
      requesting_department: body.requesting_department,
      target_department: body.target_department,
      target_agent_id: body.target_agent_id,
      requested_job_title: body.requested_job_title,
      requested_level: body.requested_level,
      requested_team: body.requested_team || body.team || undefined,
      preferred_provider: body.preferred_provider,
      preferred_model: body.preferred_model,
      quantity: body.quantity,
      justification: body.justification,
    });
    return NextResponse.json({ ok: true, requisition: created });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
