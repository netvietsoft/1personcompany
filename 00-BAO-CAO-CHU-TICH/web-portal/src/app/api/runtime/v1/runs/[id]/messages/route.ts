import { NextRequest, NextResponse } from "next/server";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import {
  getCorrelationId,
  getExpectedVersion,
  getIdempotencyKey,
  handleRuntimeApiError,
  parseJsonBody,
} from "@/lib/runtime/http-helpers";
import { sendRuntimeMessage } from "@/lib/runtime/message-service";
import { authenticateRuntimeRequest } from "@/lib/runtime/policy";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = getCorrelationId(req);
  try {
    const { id } = await context.params;
    const body = await parseJsonBody<Record<string, any>>(req);
    const principal = authenticateRuntimeRequest(req.headers, "runtime:message", { isMutation: true });
    const idempotencyKey = getIdempotencyKey(req, body);
    const expectedRunVersion = getExpectedVersion(req, body);
    const coordinator = getRuntimeCoordinator();

    const result = await sendRuntimeMessage(coordinator, principal, id, {
      mode: body.mode || "queue",
      body_text: String(body.body_text || body.prompt || body.message || ""),
      idempotency_key: idempotencyKey,
      source_run_id: body.source_run_id ?? null,
      source_session_id: body.source_session_id ?? null,
      handoff_id: body.handoff_id ?? null,
      expected_session_id: body.expected_session_id,
      expected_turn_id: body.expected_turn_id,
      expected_run_version: expectedRunVersion,
      expires_in_ms: body.expires_in_ms ? Number(body.expires_in_ms) : undefined,
      current_task_revision: body.current_task_revision ? Number(body.current_task_revision) : undefined,
    });

    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        ...result,
      },
      {
        status: result.replayed ? 200 : 202,
        headers: { "X-Correlation-Id": correlationId },
      }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}
