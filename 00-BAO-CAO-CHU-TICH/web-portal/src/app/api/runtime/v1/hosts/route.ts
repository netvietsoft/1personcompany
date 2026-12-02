import path from "path";
import { NextRequest, NextResponse } from "next/server";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import { getCorrelationId, handleRuntimeApiError } from "@/lib/runtime/http-helpers";
import {
  authenticateRuntimeRequest,
  getAttestationKeyHealth,
  getEmergencyStopLatch,
  readEmergencyJournal,
} from "@/lib/runtime/policy";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const correlationId = getCorrelationId(req);
  try {
    const principal = authenticateRuntimeRequest(req.headers, "runtime:read");
    const coordinator = getRuntimeCoordinator();
    const refresh = req.nextUrl.searchParams.get("refresh") !== "0";
    const hosts = refresh ? await coordinator.refreshHostsCatalog() : coordinator.store.listHosts();
    const metrics = coordinator.store.getDashboardMetrics(principal.allowed_departments);
    const latch = getEmergencyStopLatch(coordinator.store.root);
    const rawAttestationHealth = getAttestationKeyHealth(coordinator.store.root);
    const attestationKey =
      principal.allowed_departments === "*"
        ? rawAttestationHealth
        : { ...rawAttestationHealth, key_path: path.basename(rawAttestationHealth.key_path) };
    const emergencyJournalTail =
      principal.allowed_departments === "*" ? readEmergencyJournal(coordinator.store.root).slice(-10) : [];

    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        coordinator_owner: coordinator.ownerId,
        emergency_stop: latch,
        attestation_key: attestationKey,
        metrics,
        hosts,
        emergency_journal_tail: emergencyJournalTail,
      },
      { headers: { "X-Correlation-Id": correlationId } }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}
