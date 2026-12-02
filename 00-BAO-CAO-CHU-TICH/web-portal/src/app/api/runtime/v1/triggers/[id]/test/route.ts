import { NextRequest, NextResponse } from "next/server";
import { RuntimeApiError } from "@/lib/runtime/contracts";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import { getCorrelationId, handleRuntimeApiError, parseJsonBody } from "@/lib/runtime/http-helpers";
import { authenticateRuntimeRequest, authorizeDepartmentAccess } from "@/lib/runtime/policy";
import { dryRunTriggerRule } from "@/lib/runtime/trigger-service";

export const dynamic = "force-dynamic";

/**
 * Dry-run preview for a trigger rule (ZERO database mutations, ZERO runs created!).
 */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = getCorrelationId(req);
  try {
    const { id } = await context.params;
    const body = await parseJsonBody<Record<string, any>>(req);
    const principal = authenticateRuntimeRequest(req.headers, "triggers:manage", { isMutation: true });
    const coordinator = getRuntimeCoordinator();
    const rule = coordinator.store.getTriggerRule(id);
    if (!rule) {
      throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy trigger rule '${id}'.`);
    }
    authorizeDepartmentAccess(principal, rule.allowed_scope, "test_trigger_rule");

    const preview = dryRunTriggerRule(rule, {
      event_type: String(body.event_type || "generic.event"),
      payload: typeof body.payload === "object" && body.payload ? body.payload : {},
    });

    return NextResponse.json(
      {
        ok: true,
        dry_run: true,
        correlation_id: correlationId,
        rule_id: rule.rule_id,
        rule_version: rule.version,
        preview,
      },
      { headers: { "X-Correlation-Id": correlationId } }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}
