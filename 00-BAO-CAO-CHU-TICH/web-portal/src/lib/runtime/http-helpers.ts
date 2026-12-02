/**
 * Shared HTTP utilities for /api/runtime/v1/* and /api/integrations/v1/* routes (RT-06 · Spec Section 8.2)
 */

import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { RuntimeApiError } from "./contracts";

export function getCorrelationId(req: NextRequest): string {
  return (
    req.headers.get("x-correlation-id") ||
    req.headers.get("x-request-id") ||
    `COR-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`
  );
}

export function getIdempotencyKey(req: NextRequest, body?: any): string {
  return (
    req.headers.get("idempotency-key") ||
    req.headers.get("x-idempotency-key") ||
    (body && typeof body.idempotency_key === "string" ? body.idempotency_key : "") ||
    ""
  ).trim();
}

export function getExpectedVersion(req: NextRequest, body?: any): number | undefined {
  const ifMatch = (req.headers.get("if-match") || "").replace(/["'W/]/g, "").trim();
  if (ifMatch && /^\d+$/.test(ifMatch)) {
    return Number(ifMatch);
  }
  if (body && body.expected_version !== undefined && body.expected_version !== null) {
    const n = Number(body.expected_version);
    if (Number.isFinite(n)) return n;
  }
  if (body && body.expected_run_version !== undefined && body.expected_run_version !== null) {
    const n = Number(body.expected_run_version);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

export async function parseJsonBody<T = Record<string, any>>(req: NextRequest): Promise<T> {
  const raw = await req.text();
  if (!raw.trim()) return {} as T;
  if (Buffer.byteLength(raw, "utf-8") > 300_000) {
    throw new RuntimeApiError(413, "INVALID_REQUEST", "Payload vượt quá giới hạn kích thước cho phép.");
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new RuntimeApiError(400, "INVALID_REQUEST", "Body không phải JSON hợp lệ.");
  }
}

export function handleRuntimeApiError(err: unknown, correlationId: string): NextResponse {
  if (err instanceof RuntimeApiError) {
    return NextResponse.json(err.toResponseBody(correlationId), {
      status: err.httpStatus,
      headers: { "X-Correlation-Id": correlationId },
    });
  }
  const msg = err instanceof Error ? err.message : String(err);
  const isDbDown = /SQLITE_CANTOPEN|ECONNREFUSED|STORE_UNAVAILABLE/i.test(msg);
  return NextResponse.json(
    {
      error: {
        code: isDbDown ? "STORE_UNAVAILABLE" : "BACKEND_UNAVAILABLE",
        message: msg || "Lỗi nội bộ Runtime Coordinator.",
        retryable: isDbDown,
        correlation_id: correlationId,
      },
    },
    {
      status: isDbDown ? 503 : 500,
      headers: { "X-Correlation-Id": correlationId },
    }
  );
}
