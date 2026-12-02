import { NextRequest, NextResponse } from "next/server";
import { RuntimeApiError } from "@/lib/runtime/contracts";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import { getCorrelationId, handleRuntimeApiError } from "@/lib/runtime/http-helpers";
import { authenticateRuntimeRequest } from "@/lib/runtime/policy";
import { toLegacyCompatibleRunView } from "@/lib/runtime/state-machine";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = getCorrelationId(req);
  try {
    authenticateRuntimeRequest(req.headers, "runtime:read");
    const { id } = await context.params;
    const coordinator = getRuntimeCoordinator();

    if (req.nextUrl.searchParams.get("reconcile") === "1") {
      await coordinator.reconcileRun(id).catch(() => {});
    }

    const run = coordinator.store.getRun(id);
    if (!run) {
      throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${id}'.`);
    }

    const artifacts = coordinator.store.listArtifactsForRun(id);
    const acceptances = coordinator.store.listAcceptancesForRun(id);
    const permissions = coordinator.store.listPermissionsForRun(id);
    const messages = coordinator.store.listMessagesForRun(id);
    const children = coordinator.store.listChildren(id);
    const events = coordinator.store.listEventsAfter(id, 0, 200);
    const workspace = run.workspace_id ? coordinator.store.getWorkspace(run.workspace_id) : null;
    const activeClaim = coordinator.store.getTaskClaim(run.task_id);

    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        run,
        legacy_view: toLegacyCompatibleRunView(run),
        workspace,
        active_claim: activeClaim,
        artifacts,
        acceptances,
        permissions,
        messages,
        children,
        events,
      },
      { headers: { "X-Correlation-Id": correlationId } }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}
