import { NextResponse } from "next/server";
import { initMySqlSchema } from "@/lib/db";
import { checkChairmanPin, getExecutiveReport, runPythonCorporateSync, syncAllToMySql } from "@/lib/corp-service";
import { syncWorkTablesToMySql } from "@/lib/work-service";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json().catch(() => ({}));
    let schemaMsg: string | null = null;
    if (body.init_schema) {
      const initRes = await initMySqlSchema();
      schemaMsg = initRes.detail;
    }
    await runPythonCorporateSync(Boolean(body.run_marketing_runner));
    const dbSync = await syncAllToMySql();
    await syncWorkTablesToMySql();
    return NextResponse.json({
      ok: true,
      schema_init: schemaMsg,
      db_sync: dbSync,
      executive_report: getExecutiveReport(),
    });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
