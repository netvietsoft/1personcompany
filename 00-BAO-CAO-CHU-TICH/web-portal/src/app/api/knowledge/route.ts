import fs from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { checkChairmanPin, getGroupRoot, readJsonSafe } from "@/lib/corp-service";
import { probeMySql } from "@/lib/db";
import {
  KnowledgeConflictError,
  deleteDistilledError,
  deleteProvenPlaybook,
  getRuleDocumentRevisions,
  saveDistilledError,
  saveProvenPlaybook,
  sha256Text,
  updateVisionMarkdown,
} from "@/lib/rules-service";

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
    const dbStatus = await probeMySql();
    return NextResponse.json({
      ok: true,
      vision_markdown: visionMarkdown,
      vision_sha256: sha256Text(visionMarkdown),
      vision_rel_path: "00-HE-THONG-THONG-TIN-CHUNG/01-DINH-HUONG-TAM-NHIN/VISION_MISSION_PRODUCTS.md",
      errors_registry: errorsRegistry,
      playbooks_registry: playbooksRegistry,
      db_connected: dbStatus.connected,
      db_mode: dbStatus.mode,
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
    const kind = String(body.kind || "").trim().toLowerCase();

    if (kind === "vision") {
      const saved = await updateVisionMarkdown({
        content: String(body.content ?? ""),
        updated_by: body.updated_by ? String(body.updated_by) : "Chủ tịch (Web Portal)",
        note: body.note ? String(body.note) : "Cập nhật Tầm nhìn trên Web Portal",
        expected_sha256: body.expected_sha256 ? String(body.expected_sha256) : undefined,
        force_overwrite: Boolean(body.force_overwrite),
      });
      return NextResponse.json({ ok: true, ...saved });
    }

    if (kind === "vision_revisions") {
      const revisions = await getRuleDocumentRevisions("vision:main", 15);
      return NextResponse.json({ ok: true, revisions });
    }

    if (kind === "error" || kind === "error_update") {
      const res = await saveDistilledError({
        id: body.id ? String(body.id) : undefined,
        title: String(body.title || ""),
        department: body.department ? String(body.department) : "orch-ceo",
        severity: body.severity ? String(body.severity) : "HIGH",
        symptom: body.symptom !== undefined ? String(body.symptom) : "",
        root_cause: body.root_cause !== undefined ? String(body.root_cause) : "",
        guardrail: body.guardrail !== undefined ? String(body.guardrail) : "",
      });
      return NextResponse.json({ ok: true, ...res });
    }

    if (kind === "error_delete") {
      const res = await deleteDistilledError(String(body.id || ""));
      return NextResponse.json({ ok: true, ...res });
    }

    if (kind === "playbook" || kind === "playbook_update") {
      const res = await saveProvenPlaybook({
        id: body.id ? String(body.id) : undefined,
        name: String(body.name || ""),
        owner_department: body.owner_department ? String(body.owner_department) : "orch-ceo",
        category: body.category ? String(body.category) : "OPERATIONS",
        summary: body.summary !== undefined ? String(body.summary) : "",
        expected_impact: body.expected_impact !== undefined ? String(body.expected_impact) : "",
      });
      return NextResponse.json({ ok: true, ...res });
    }

    if (kind === "playbook_delete") {
      const res = await deleteProvenPlaybook(String(body.id || ""));
      return NextResponse.json({ ok: true, ...res });
    }

    return NextResponse.json({ ok: false, error: `Loại thao tác '${kind}' không hợp lệ.` }, { status: 400 });
  } catch (err: any) {
    if (err instanceof KnowledgeConflictError || err?.conflict === true || err?.statusCode === 409) {
      return NextResponse.json(
        {
          ok: false,
          conflict: true,
          error: err.message || "Xung đột phiên bản tài liệu.",
          current_content: err.current_content ?? "",
          current_sha256: err.current_sha256 ?? "",
          current_version: err.current_version ?? 1,
        },
        { status: 409 }
      );
    }
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
