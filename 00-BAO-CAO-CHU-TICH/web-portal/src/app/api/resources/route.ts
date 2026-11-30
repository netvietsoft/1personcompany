import { NextResponse } from "next/server";
import { checkChairmanPin } from "@/lib/corp-service";
import {
  createResourceRequest,
  getResourcesOverview,
  processResourceRequest,
  updateResourcePoolItem,
} from "@/lib/resources-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ ok: true, ...getResourcesOverview() });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json();
    const action = body.action || "CREATE_REQUEST";

    if (action === "CREATE_REQUEST") {
      if (!body.department_id || !body.resource_name || !body.justification) {
        return NextResponse.json({ ok: false, error: "Vui lòng chọn phòng ban, tên tài nguyên cần thêm và lý do." }, { status: 400 });
      }
      const created = createResourceRequest({
        department_id: String(body.department_id),
        requested_by: body.requested_by,
        target_resource_id: body.target_resource_id || null,
        resource_name: String(body.resource_name),
        resource_type: body.resource_type,
        requested_amount: Number(body.requested_amount || 1),
        unit: body.unit,
        estimated_cost_usd: Number(body.estimated_cost_usd || 0),
        priority: body.priority,
        justification: String(body.justification),
      });
      return NextResponse.json({ ok: true, request: created });
    }

    if (action === "PROCESS_REQUEST") {
      if (!body.request_id || !["APPROVED", "REJECTED"].includes(body.decision)) {
        return NextResponse.json({ ok: false, error: "Thiếu request_id hoặc quyết định APPROVED/REJECTED." }, { status: 400 });
      }
      const processed = processResourceRequest(String(body.request_id), body.decision, String(body.chairman_note || ""));
      return NextResponse.json({ ok: true, request: processed });
    }

    if (action === "UPSERT_RESOURCE") {
      const saved = updateResourcePoolItem(body);
      return NextResponse.json({ ok: true, resource: saved });
    }

    return NextResponse.json({ ok: false, error: `Hành động '${action}' không hợp lệ.` }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
