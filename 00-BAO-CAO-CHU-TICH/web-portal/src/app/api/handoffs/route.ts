import fs from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { getGroupRoot, readJsonSafe } from "@/lib/corp-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const root = getGroupRoot();
    const contracts = readJsonSafe(
      path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "05-LIEN-THONG-LIEN-PHONG", "INTER_DEPARTMENT_CONTRACTS.json"),
      { contracts: [] }
    );
    const handoffsDir = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "05-LIEN-THONG-LIEN-PHONG", "handoffs");
    const handoffs: any[] = [];
    if (fs.existsSync(handoffsDir)) {
      for (const f of fs.readdirSync(handoffsDir).filter((x) => x.endsWith(".json")).sort()) {
        handoffs.push({ _file: f, ...readJsonSafe(path.join(handoffsDir, f), {}) });
      }
    }
    return NextResponse.json({ ok: true, contracts_meta: contracts, handoffs });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
