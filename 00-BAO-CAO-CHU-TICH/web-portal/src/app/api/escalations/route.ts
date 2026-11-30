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
from corporate_engine import resolve_escalation
payload = json.loads(sys.argv[2])
esc = resolve_escalation(payload["escalation_id"], payload.get("decision", "APPROVED"), payload.get("note", ""))
print(json.dumps({"ok": True, "escalation": esc}, ensure_ascii=False))
`;
    const { stdout } = await execFileAsync("python", ["-c", pyScript, root, JSON.stringify(body)], {
      cwd: root,
      timeout: 25000,
    });
    const parsed = JSON.parse(stdout.trim());
    await syncAllToMySql();
    return NextResponse.json(parsed);
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
