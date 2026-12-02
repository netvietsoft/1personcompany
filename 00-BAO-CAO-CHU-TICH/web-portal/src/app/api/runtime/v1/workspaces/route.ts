import { NextRequest, NextResponse } from "next/server";
import { RuntimeApiError, type WorkspaceKind } from "@/lib/runtime/contracts";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import { getCorrelationId, handleRuntimeApiError, parseJsonBody } from "@/lib/runtime/http-helpers";
import { assertNotEmergencyStopped, authenticateRuntimeRequest, authorizeDepartmentAccess } from "@/lib/runtime/policy";
import { createIsolatedWorkspace } from "@/lib/runtime/workspace-service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const correlationId = getCorrelationId(req);
  try {
    const principal = authenticateRuntimeRequest(req.headers, "runtime:read");
    const coordinator = getRuntimeCoordinator();
    const taskId = req.nextUrl.searchParams.get("task_id") || undefined;
    let workspaces = coordinator.store.listWorkspaces(taskId);
    if (principal.allowed_departments !== "*") {
      const allowed = new Set(principal.allowed_departments);
      workspaces = workspaces.filter((ws) => {
        const wsRuns = coordinator.store.listRunsByWorkspace(ws.id);
        return wsRuns.length > 0 && wsRuns.every((r) => allowed.has(r.department_id));
      });
    }
    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        workspaces,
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
    const principal = authenticateRuntimeRequest(req.headers, "runtime:run", {
      departmentId: body.department_id,
      isMutation: true,
    });
    if (principal.allowed_departments !== "*") {
      authorizeDepartmentAccess(principal, body.department_id, "create_workspace");
    }
    const coordinator = getRuntimeCoordinator();
    assertNotEmergencyStopped("CREATE_WORKSPACE", coordinator.store.root);

    const kind = String(body.kind || "ARTIFACT_DIR") as WorkspaceKind;
    if (!["GIT_WORKTREE", "ARTIFACT_DIR", "SHARED_READONLY"].includes(kind)) {
      throw new RuntimeApiError(400, "INVALID_REQUEST", `Loại workspace '${kind}' không hợp lệ.`);
    }

    const ws = createIsolatedWorkspace(coordinator.store, {
      repo_id: body.repo_id,
      kind,
      task_id: String(body.task_id || ""),
      repo_path: body.repo_path,
      base_ref: body.base_ref,
      branch_name: body.branch_name,
      worktree_root: body.worktree_root,
      retention_hours: body.retention_hours ? Number(body.retention_hours) : undefined,
    });

    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        workspace: ws,
      },
      { status: 201, headers: { "X-Correlation-Id": correlationId } }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}
