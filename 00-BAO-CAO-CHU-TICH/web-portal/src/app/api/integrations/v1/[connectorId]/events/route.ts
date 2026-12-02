import { NextRequest, NextResponse } from "next/server";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import { getCorrelationId, handleRuntimeApiError } from "@/lib/runtime/http-helpers";
import { ingestSignedWebhookEvent } from "@/lib/runtime/trigger-service";

export const dynamic = "force-dynamic";

/**
 * Signed Webhook Ingress (Spec Section 7.7, 8.2, AC-17):
 * - Authenticates via HMAC-SHA256 on RAW request bytes (X-Hub-Signature-256 or X-NextAI-Signature)
 * - Returns 202 for new event, 200 for duplicate replay, 401 for bad/missing signature, 409 for conflicting payload hash
 */
export async function POST(req: NextRequest, context: { params: Promise<{ connectorId: string }> }) {
  const correlationId = getCorrelationId(req);
  try {
    const { connectorId } = await context.params;
    const rawBody = await req.text();
    const coordinator = getRuntimeCoordinator();

    const result = await ingestSignedWebhookEvent(coordinator, {
      connector_id: connectorId,
      raw_body: rawBody,
      headers: req.headers,
      auto_dispatch: req.nextUrl.searchParams.get("dispatch") === "1",
    });

    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        ...result,
      },
      {
        status: result.duplicate ? 200 : 202,
        headers: { "X-Correlation-Id": correlationId },
      }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}
