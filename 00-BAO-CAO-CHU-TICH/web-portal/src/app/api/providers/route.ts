import { NextResponse } from "next/server";
import { getAiProvidersRegistry } from "@/lib/corp-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ ok: true, ...getAiProvidersRegistry() });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
