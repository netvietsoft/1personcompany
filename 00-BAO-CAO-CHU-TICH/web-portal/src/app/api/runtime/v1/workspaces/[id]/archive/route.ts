import { NextRequest, NextResponse } from "next/server";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import {
  getCorrelationId,
  getExpectedVersion,
  handleRuntimeApiError,
  parseJsonBody,
} from "@/lib/runtime/http-helpers";
import { authenticateRuntimeRequest } from "@/lib/runtime/policy";
import { archiveWorkspaceSafely } from "@/lib/runtime/workspace-service";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = getCorrelationId(req);
  try {
    const { id } = await context.params;
    const body = await parseJsonBody<Record<string, any>>(req);
    const principal = authenticateRuntimeRequest(req.headers, "runtime:run", { isMutation: true });
    const expectedVersion = getExpectedVersion(req, body);
    const coordinator = getRuntimeCoordinator();

    const workspace = archiveWorkspaceSafely(coordinator.store, id, {
      expected_version: expectedVersion,
      remove_worktree_dir: body.remove_worktree_dir !== false,
      force_discard_dirty: body.force_discard_dirty === true,
      principal,
    });

    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        workspace,
      },
      { headers: { "X-Correlation-Id": correlationId } }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}
