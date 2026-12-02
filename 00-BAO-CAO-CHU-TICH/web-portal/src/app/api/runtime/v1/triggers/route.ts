import { NextRequest, NextResponse } from "next/server";
import { RuntimeApiError } from "@/lib/runtime/contracts";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import { getCorrelationId, handleRuntimeApiError, parseJsonBody } from "@/lib/runtime/http-helpers";
import { authenticateRuntimeRequest, authorizeDepartmentAccess } from "@/lib/runtime/policy";
import { validateFilterSpec } from "@/lib/runtime/trigger-service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const correlationId = getCorrelationId(req);
  try {
    const principal = authenticateRuntimeRequest(req.headers, "runtime:read");
    const coordinator = getRuntimeCoordinator();
    let rules = coordinator.store.listTriggerRules();
    let triggerRuns = coordinator.store.listTriggerRuns(30);
    const integrationEvents =
      principal.allowed_departments === "*" ? coordinator.store.listIntegrationEvents(30) : [];

    if (principal.allowed_departments !== "*") {
      const allowed = new Set(principal.allowed_departments);
      rules = rules.filter((r) => allowed.has(r.allowed_scope));
      const allowedRuleIds = new Set(rules.map((r) => r.rule_id));
      triggerRuns = triggerRuns.filter((tr) => allowedRuleIds.has(tr.rule_id));
    }

    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        rules,
        trigger_runs: triggerRuns,
        integration_events: integrationEvents,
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
    const principal = authenticateRuntimeRequest(req.headers, "triggers:manage", { isMutation: true });

    if (!body.name || !body.connector_id || !body.task_template_id || !body.allowed_scope) {
      throw new RuntimeApiError(
        400,
        "INVALID_REQUEST",
        "Thiếu trường bắt buộc: name, connector_id, task_template_id, allowed_scope."
      );
    }
    authorizeDepartmentAccess(principal, String(body.allowed_scope).trim(), "create_trigger_rule");

    const filterSpec = Array.isArray(body.filter_spec) ? body.filter_spec : [];
    validateFilterSpec(filterSpec);

    const coordinator = getRuntimeCoordinator();
    const rule = coordinator.store.createTriggerRule({
      name: String(body.name).trim(),
      source: String(body.source || "webhook").trim(),
      connector_id: String(body.connector_id).trim(),
      event_types: Array.isArray(body.event_types) ? body.event_types.map(String) : ["*"],
      filter_spec: filterSpec,
      task_template_id: String(body.task_template_id).trim(),
      allowed_scope: String(body.allowed_scope).trim(),
      enabled: Boolean(body.enabled),
      dedup_policy: String(body.dedup_policy || "DELIVERY_ID"),
      expiry_seconds: Number(body.expiry_seconds || 3600),
      max_concurrency: Math.max(1, Number(body.max_concurrency || 2)),
    });

    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        rule,
      },
      { status: 201, headers: { "X-Correlation-Id": correlationId, ETag: `"${rule.version}"` } }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}
