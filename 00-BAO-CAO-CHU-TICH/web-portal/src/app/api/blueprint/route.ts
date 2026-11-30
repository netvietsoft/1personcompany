import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { NextResponse } from "next/server";
import { checkChairmanPin, getGroupRoot, getSystemControlState, readJsonSafe } from "@/lib/corp-service";

const execFileAsync = promisify(execFile);
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json();
    const root = getGroupRoot();
    const mode = body.mode === "generate" ? "generate" : "preview";

    // Enforce Corporate Hard Rule #8 & Emergency Stop before cloning a new company
    if (mode === "generate") {
      const ctrl = getSystemControlState();
      if (ctrl.emergency_stop) {
        return NextResponse.json(
          { ok: false, error: `Hệ thống đang ở trạng thái Dừng khẩn: ${ctrl.reason}` },
          { status: 423 }
        );
      }

      const escPath = path.join(root, "00-BAO-CAO-CHU-TICH", "ESCALATIONS_CHU_TICH.json");
      const escalations = readJsonSafe<any[]>(escPath, []);
      const reqEscId = String(body.escalation_id || "").trim();
      const approvedEsc = reqEscId
        ? escalations.find((e) => e.escalation_id === reqEscId && e.status === "APPROVED")
        : escalations.find(
            (e) =>
              e.status === "APPROVED" &&
              /nhân bản|công ty con|blueprint|thành lập/i.test(`${e.title || ""} ${e.question || ""} ${e.action_required || ""}`)
          );

      if (!approvedEsc) {
        return NextResponse.json(
          {
            ok: false,
            error:
              "VI PHẠM ĐIỀU 8 LUẬT CỨNG: Khởi tạo/nhân bản công ty con mới bắt buộc có phiếu Escalation ở trạng thái APPROVED trong ESCALATIONS_CHU_TICH.json (hãy duyệt phiếu trước hoặc truyền escalation_id đã duyệt).",
          },
          { status: 403 }
        );
      }
    }

    const genScript = path.join(
      root,
      "00-HE-THONG-THONG-TIN-CHUNG",
      "04-MAU-NHAN-BAN-CONG-TY",
      "company_blueprint_generator.py"
    );
    const args = [
      genScript,
      "--name",
      body.company_name || "NewCorp",
      "--chairman",
      body.chairman_name || "Tony Phạm",
      "--preset",
      body.preset_key || "tech_media_ai",
    ];
    if (mode === "generate" && body.output_dir) {
      args.push("--output", String(body.output_dir).trim());
    }
    const { stdout } = await execFileAsync("python", args, { cwd: root, timeout: 35000 });
    return NextResponse.json({ ok: true, result: JSON.parse(stdout.trim()) });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
