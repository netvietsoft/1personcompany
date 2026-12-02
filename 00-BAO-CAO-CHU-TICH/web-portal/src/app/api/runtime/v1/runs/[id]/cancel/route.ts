import { NextRequest, NextResponse } from "next/server";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import {
  getCorrelationId,
  getExpectedVersion,
  getIdempotencyKey,
  handleRuntimeApiError,
  parseJsonBody,
} from "@/lib/runtime/http-helpers";
import { authenticateRuntimeRequest } from "@/lib/runtime/policy";
import { toLegacyCompatibleRunView } from "@/lib/runtime/state-machine";

export const dynamic = "force-dynamic";

/**
 * Cancel run endpoint (Spec Section 7.5, 8.2, AC-06, AC-07, AC-08):
 * - ALWAYS permitted when Emergency Stop is active
 * - Supports DB-outage rescue mode (`rescue=true` or automatic fallback on STORE_UNAVAILABLE)
 */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = getCorrelationId(req);
  try {
    const { id } = await context.params;
    const body = await parseJsonBody<Record<string, any>>(req);
    const principal = authenticateRuntimeRequest(req.headers, "runtime:cancel", { isMutation: true });
    const idempotencyKey = getIdempotencyKey(req, body) || `cancel:${id}:${Date.now()}`;
    const expectedVersion = getExpectedVersion(req, body);
    const reason = String(body.reason || "Chủ tịch yêu cầu dừng tiến trình.");
    const coordinator = getRuntimeCoordinator();

    if (body.rescue === true || req.nextUrl.searchParams.get("rescue") === "1") {
      const rescueRes = await coordinator.emergencyRescueCancel(principal, id, reason);
      return NextResponse.json(
        {
          mode: "EMERGENCY_RESCUE",
          correlation_id: correlationId,
          ...rescueRes,
        },
        { status: 202, headers: { "X-Correlation-Id": correlationId } }
      );
    }

    const result = await coordinator.cancelRun(principal, {
      run_id: id,
      reason,
      include_children: Boolean(body.include_children),
      expected_version: expectedVersion,
      expected_session_id: body.expected_session_id,
      expected_turn_id: body.expected_turn_id,
      idempotency_key: idempotencyKey,
    });

    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        replayed: result.replayed,
        run: result.run,
        legacy_view: toLegacyCompatibleRunView(result.run),
        command: result.command,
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
