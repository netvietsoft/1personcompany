import { NextResponse } from "next/server";
import { checkChairmanPin, runPythonCorporateSync, syncAllToMySql } from "@/lib/corp-service";
import {
  getModelRoutingConfig,
  updateCapabilityRoute,
  updateCeoDispatchPolicy,
  updateDepartmentModelProfile,
} from "@/lib/autonomy-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const config = await getModelRoutingConfig();
    return NextResponse.json({ ok: true, ...config });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json();
    const kind = body.kind || "department";

    if (kind === "ceo_policy") {
      updateCeoDispatchPolicy({
        mode: body.mode,
        ceo_master_provider: body.ceo_master_provider,
        ceo_master_model: body.ceo_master_model,
        auto_fallback_to_ceo_when_missing: body.auto_fallback_to_ceo_when_missing,
        auto_cascade_to_department_agents: body.auto_cascade_to_department_agents,
      });
      const updatedConfig = await getModelRoutingConfig();
      return NextResponse.json({ ok: true, ...updatedConfig });
    }

    if (kind === "capability") {
      if (!body.capability_id || !body.primary_provider || !body.primary_model) {
        return NextResponse.json({ ok: false, error: "Thiếu capability_id, primary_provider hoặc primary_model." }, { status: 400 });
      }
      const route = updateCapabilityRoute({
        capability_id: String(body.capability_id),
        primary_provider: String(body.primary_provider),
        primary_model: String(body.primary_model),
        fallback_provider: body.fallback_provider,
        fallback_model: body.fallback_model,
      });
      return NextResponse.json({ ok: true, route });
    }

    if (kind === "department") {
      if (!body.department_id || !body.primary_provider || !body.primary_model) {
        return NextResponse.json({ ok: false, error: "Thiếu department_id, primary_provider hoặc primary_model." }, { status: 400 });
      }
      const res = updateDepartmentModelProfile({
        department_id: String(body.department_id),
        primary_provider: String(body.primary_provider),
        primary_model: String(body.primary_model),
        fallback_provider: body.fallback_provider,
        fallback_model: body.fallback_model,
        task_overrides: body.task_overrides,
        notes: body.notes,
        apply_to_agents: Boolean(body.apply_to_agents),
      });
      if (body.apply_to_agents) {
        await runPythonCorporateSync(false);
        await syncAllToMySql();
      }
      return NextResponse.json({ ok: true, ...res });
    }

    return NextResponse.json({ ok: false, error: `Loại cập nhật '${kind}' không hợp lệ.` }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
