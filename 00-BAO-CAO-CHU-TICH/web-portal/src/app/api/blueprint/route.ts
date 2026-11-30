import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { NextResponse } from "next/server";
import { checkChairmanPin, getGroupRoot } from "@/lib/corp-service";

const execFileAsync = promisify(execFile);
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json();
    const root = getGroupRoot();
    const genScript = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "04-MAU-NHAN-BAN-CONG-TY", "company_blueprint_generator.py");
    const args = [
      genScript,
      "--name",
      body.company_name || "NewCorp",
      "--chairman",
      body.chairman_name || "Tony Phạm",
      "--preset",
      body.preset_key || "tech_media_ai",
    ];
    if (body.mode === "generate" && body.output_dir) {
      args.push("--output", String(body.output_dir).trim());
    }
    const { stdout } = await execFileAsync("python", args, { cwd: root, timeout: 35000 });
    return NextResponse.json({ ok: true, result: JSON.parse(stdout.trim()) });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
