import { NextResponse } from "next/server";
import { checkChairmanPin } from "@/lib/corp-service";
import {
  createExternalConnector,
  listConnectorsWithSecretState,
  testExternalConnectorLive,
  updateConnectorConfig,
} from "@/lib/connectors-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const connectors = listConnectorsWithSecretState();
    return NextResponse.json({
      ok: true,
      total: connectors.length,
      ready_count: connectors.filter((c) => c.last_status === "CONNECTED" || c.last_status === "READY_LOCAL").length,
      needs_token_count: connectors.filter((c) => c.last_status === "NEEDS_TOKEN").length,
      connectors,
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
    if (body.action === "TEST" && body.connector_id) {
      const tested = await testExternalConnectorLive(String(body.connector_id));
      return NextResponse.json({ ok: true, connector: tested });
    }

    if (!body.name || !body.endpoint_or_command) {
      return NextResponse.json({ ok: false, error: "Vui lòng nhập tên kết nối và Endpoint URL hoặc lệnh MCP." }, { status: 400 });
    }
    const created = createExternalConnector({
      name: String(body.name),
      kind: body.kind || "REST_API",
      category: body.category,
      endpoint_or_command: String(body.endpoint_or_command),
      env_token_key: body.env_token_key,
      token_value: body.token_value,
      capabilities: Array.isArray(body.capabilities)
        ? body.capabilities
        : typeof body.capabilities === "string"
        ? body.capabilities.split(",").map((s: string) => s.trim()).filter(Boolean)
        : undefined,
      assigned_departments: Array.isArray(body.assigned_departments) ? body.assigned_departments : undefined,
      auto_pull_schedule: body.auto_pull_schedule,
      description: body.description,
    });
    return NextResponse.json({ ok: true, connector: created });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}

export async function PATCH(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json();
    if (!body.connector_id) {
      return NextResponse.json({ ok: false, error: "Thiếu connector_id." }, { status: 400 });
    }
    const updated = updateConnectorConfig(String(body.connector_id), {
      assigned_departments: body.assigned_departments,
      toggle_department_id: body.toggle_department_id,
      enabled: body.enabled,
      endpoint_or_command: body.endpoint_or_command,
      token_value: body.token_value,
      auto_pull_schedule: body.auto_pull_schedule,
    });
    return NextResponse.json({ ok: true, connector: updated });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
