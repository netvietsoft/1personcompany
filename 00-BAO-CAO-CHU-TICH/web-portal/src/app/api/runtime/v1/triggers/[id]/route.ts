import { NextRequest, NextResponse } from "next/server";
import { RuntimeApiError } from "@/lib/runtime/contracts";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import {
  getCorrelationId,
  getExpectedVersion,
  handleRuntimeApiError,
  parseJsonBody,
} from "@/lib/runtime/http-helpers";
import { authenticateRuntimeRequest, authorizeDepartmentAccess } from "@/lib/runtime/policy";
import { validateFilterSpec } from "@/lib/runtime/trigger-service";

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = getCorrelationId(req);
  try {
    const { id } = await context.params;
    const body = await parseJsonBody<Record<string, any>>(req);
    const principal = authenticateRuntimeRequest(req.headers, "triggers:manage", { isMutation: true });

    const expectedVersion = getExpectedVersion(req, body);
    if (expectedVersion === undefined) {
      throw new RuntimeApiError(400, "INVALID_REQUEST", "PATCH trigger rule bắt buộc có header If-Match hoặc expected_version.");
    }
    if (body.filter_spec !== undefined) {
      validateFilterSpec(body.filter_spec);
    }

    const coordinator = getRuntimeCoordinator();
    const existingRule = coordinator.store.getTriggerRule(id);
    if (!existingRule) {
      throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy trigger rule '${id}'.`);
    }
    authorizeDepartmentAccess(principal, existingRule.allowed_scope, "patch_trigger_rule");
    if (body.allowed_scope !== undefined) {
      authorizeDepartmentAccess(principal, String(body.allowed_scope).trim(), "patch_trigger_rule_scope");
    }
    const rule = coordinator.store.patchTriggerRule(id, expectedVersion, {
      name: body.name,
      event_types: body.event_types,
      filter_spec: body.filter_spec,
      task_template_id: body.task_template_id,
      allowed_scope: body.allowed_scope,
      enabled: body.enabled,
      dedup_policy: body.dedup_policy,
      expiry_seconds: body.expiry_seconds !== undefined ? Number(body.expiry_seconds) : undefined,
      max_concurrency: body.max_concurrency !== undefined ? Number(body.max_concurrency) : undefined,
    });

    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        rule,
      },
      { headers: { "X-Correlation-Id": correlationId, ETag: `"${rule.version}"` } }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}
