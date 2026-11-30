import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { NextResponse } from "next/server";
import { checkChairmanPin, getGroupRoot, readJsonSafe, syncAllToMySql } from "@/lib/corp-service";

const execFileAsync = promisify(execFile);
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const root = getGroupRoot();
    const visionPath = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "VISION_MISSION_PRODUCTS.md");
    const visionMarkdown = fs.existsSync(visionPath) ? fs.readFileSync(visionPath, "utf-8") : "";
    const errorsRegistry = readJsonSafe(
      path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "02-CHUNG-CAT-LOI", "errors_registry.json"),
      { errors: [] }
    );
    const playbooksRegistry = readJsonSafe(
      path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "03-CHUNG-CAT-QUY-TRINH", "playbooks_registry.json"),
      { playbooks: [] }
    );
    return NextResponse.json({
      ok: true,
      vision_markdown: visionMarkdown,
      errors_registry: errorsRegistry,
      playbooks_registry: playbooksRegistry,
    });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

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
from corporate_engine import add_distilled_error, add_distilled_playbook
payload = json.loads(sys.argv[2])
if payload.get("kind") == "error":
    item = add_distilled_error(
        title=payload["title"], department=payload.get("department", "orch-ceo"),
        severity=payload.get("severity", "HIGH"), symptom=payload.get("symptom", ""),
        root_cause=payload.get("root_cause", ""), guardrail=payload.get("guardrail", "")
    )
    print(json.dumps({"ok": True, "item": item}, ensure_ascii=False))
else:
    item = add_distilled_playbook(
        name=payload["name"], owner_department=payload.get("owner_department", "orch-van-hanh-ho-tro"),
        category=payload.get("category", "OPERATIONS"), summary=payload.get("summary", ""),
        expected_impact=payload.get("expected_impact", "")
    )
    print(json.dumps({"ok": True, "item": item}, ensure_ascii=False))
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
