import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { NextResponse } from "next/server";
import { checkChairmanPin, getGroupRoot, syncAllToMySql } from "@/lib/corp-service";

const execFileAsync = promisify(execFile);
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json();
    const root = getGroupRoot();
    const pyScript = `
import json, sys
from pathlib import Path
root = Path(sys.argv[1])
sys.path.insert(0, str(root / "00-TAI-NGUYEN-TAP-DOAN" / "TOOLS"))
from corporate_engine import apply_chairman_intervention
payload = json.loads(sys.argv[2])
res = apply_chairman_intervention(
    department_id=payload["department_id"],
    action=payload.get("action", "DIRECTIVE"),
    message=payload.get("message", "Yêu cầu rà soát ngay"),
    adapter=payload.get("adapter", "local"),
    agent_id=payload.get("agent_id") or None,
    extra=payload.get("extra") or {},
)
print(json.dumps(res, ensure_ascii=False))
`;
    const { stdout } = await execFileAsync("python", ["-c", pyScript, root, JSON.stringify(body)], {
      cwd: root,
      timeout: 35000,
    });
    const parsed = JSON.parse(stdout.trim());
    await syncAllToMySql();
    return NextResponse.json(parsed);
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
