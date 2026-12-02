import { NextRequest, NextResponse } from "next/server";
import { setEmergencyStop } from "@/lib/corp-service";
import { RuntimeApiError } from "@/lib/runtime/contracts";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import { getCorrelationId, handleRuntimeApiError, parseJsonBody } from "@/lib/runtime/http-helpers";
import { authenticateRuntimeRequest, getEmergencyStopLatch, setEmergencyStopLatch } from "@/lib/runtime/policy";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const correlationId = getCorrelationId(req);
  try {
    authenticateRuntimeRequest(req.headers, "runtime:read");
    const coordinator = getRuntimeCoordinator();
    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        emergency_stop: getEmergencyStopLatch(coordinator.store.root),
      },
      { headers: { "X-Correlation-Id": correlationId } }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}

export async function POST(req: NextRequest) {
  const correlationId = getCorrelationId(req);
  try {
    const body = await parseJsonBody<Record<string, any>>(req);
    const principal = authenticateRuntimeRequest(req.headers, "runtime:cancel", { isMutation: true });
    if (principal.allowed_departments !== "*") {
      throw new RuntimeApiError(403, "SCOPE_DENIED", "Chỉ Chủ tịch hoặc token toàn cục (*) mới có quyền bật/tắt Dừng khẩn toàn Tập đoàn.");
    }
    const coordinator = getRuntimeCoordinator();
    const active = Boolean(body.active);
    const reason = String(body.reason || (active ? "Chủ tịch bật Dừng khẩn Runtime v2." : "Chủ tịch tắt Dừng khẩn."));
    const latch = setEmergencyStopLatch(active, reason, principal.actor_name, coordinator.store.root);
    // Keep legacy SYSTEM_CONTROL_STATE.json synchronized too
    setEmergencyStop(active, latch.reason, principal.actor_name);
    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        emergency_stop: latch,
      },
      { headers: { "X-Correlation-Id": correlationId } }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}
