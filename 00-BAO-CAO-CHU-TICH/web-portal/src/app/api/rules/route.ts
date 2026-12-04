import { NextResponse } from "next/server";
import { checkChairmanPin } from "@/lib/corp-service";
import {
  KnowledgeConflictError,
  buildCompliantFileName,
  deleteDepartmentPostTaskLog,
  getRuleDocumentRevisions,
  getRuleHubOverview,
  pruneExpiredDepartmentPostTaskLogs,
  recordPostTaskCompliance,
  syncKnowledgeDocsToMySql,
  updateRuleDocument,
  validateCompliantFileName,
} from "@/lib/rules-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ ok: true, ...getRuleHubOverview() });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json();
    const action = body.action;

    if (action === "BUILD_FILENAME") {
      const filename = buildCompliantFileName({
        title: String(body.title || "BaoCao"),
        agent: String(body.agent || "Agent"),
        dept_code: String(body.dept_code || "CEO"),
        ext: String(body.ext || "md"),
        date_dmy: body.date_dmy,
      });
      const check = validateCompliantFileName(filename);
      return NextResponse.json({ ok: true, filename, ...check });
    }

    if (action === "VALIDATE_FILENAME") {
      const check = validateCompliantFileName(String(body.filename || ""));
      return NextResponse.json({ ok: true, ...check });
    }

    if (action === "RECORD_POST_TASK") {
      if (!body.department_id || !body.agent || !body.task_id || !body.summary || !body.memory || !body.lesson_learned) {
        return NextResponse.json(
          { ok: false, error: "Bắt buộc điền đủ: Phòng ban, Agent, Mã Task, Tóm tắt Log, Memory và Kinh nghiệm." },
          { status: 400 }
        );
      }
      const res = recordPostTaskCompliance({
        department_id: String(body.department_id),
        agent: String(body.agent),
        task_id: String(body.task_id),
        status: String(body.status || "COMPLETED"),
        summary: String(body.summary),
        memory: String(body.memory),
        error: body.error ? String(body.error) : "NONE",
        lesson_learned: String(body.lesson_learned),
        model_used: body.model_used ? String(body.model_used) : undefined,
        output_file: body.output_file ? String(body.output_file) : undefined,
        distill_error_title: body.distill_error_title ? String(body.distill_error_title) : undefined,
        distill_root_cause: body.distill_root_cause ? String(body.distill_root_cause) : undefined,
        distill_guardrail: body.distill_guardrail ? String(body.distill_guardrail) : undefined,
      });
      return NextResponse.json({ ok: true, ...res });
    }

    if (action === "DELETE_POST_TASK_LOG") {
      if (!body.department_id) {
        return NextResponse.json({ ok: false, error: "Thiếu department_id." }, { status: 400 });
      }
      const res = deleteDepartmentPostTaskLog({
        department_id: String(body.department_id),
        record_id: body.record_id ? String(body.record_id) : undefined,
        task_id: body.task_id ? String(body.task_id) : undefined,
        timestamp: body.timestamp ? String(body.timestamp) : undefined,
        delete_all: false,
      });
      return NextResponse.json({ ok: true, ...res });
    }

    if (action === "CLEAR_POST_TASK_LOGS") {
      if (!body.department_id) {
        return NextResponse.json({ ok: false, error: "Thiếu department_id." }, { status: 400 });
      }
      const res = deleteDepartmentPostTaskLog({
        department_id: String(body.department_id),
        delete_all: true,
      });
      return NextResponse.json({ ok: true, ...res });
    }

    if (action === "UPDATE_RULE_DOC") {
      if (!body.doc_key) {
        return NextResponse.json({ ok: false, error: "Thiếu doc_key." }, { status: 400 });
      }
      const res = await updateRuleDocument({
        doc_key: String(body.doc_key),
        content: String(body.content ?? ""),
        updated_by: body.updated_by ? String(body.updated_by) : "Chủ tịch (Web Portal)",
        note: body.note ? String(body.note) : "Chỉnh sửa trực tiếp trên Web Portal",
        expected_sha256: body.expected_sha256 ? String(body.expected_sha256) : undefined,
        force_overwrite: Boolean(body.force_overwrite),
      });
      return NextResponse.json({ ok: true, ...res });
    }

    if (action === "GET_REVISIONS") {
      const revisions = await getRuleDocumentRevisions(
        String(body.doc_key || ""),
        body.limit ? Number(body.limit) : 15
      );
      return NextResponse.json({ ok: true, revisions });
    }

    if (action === "SYNC_DOCS_MYSQL") {
      const res = await syncKnowledgeDocsToMySql();
      return NextResponse.json({ ok: true, ...res });
    }

    if (action === "PRUNE_POST_TASK_LOGS") {
      const res = pruneExpiredDepartmentPostTaskLogs(
        body.department_id ? String(body.department_id) : undefined,
        body.ttl_hours ? Number(body.ttl_hours) : 48
      );
      return NextResponse.json({ ok: true, ...res });
    }

    return NextResponse.json({ ok: false, error: `Hành động '${action}' không hợp lệ.` }, { status: 400 });
  } catch (err: any) {
    if (err instanceof KnowledgeConflictError || err?.conflict === true || err?.statusCode === 409) {
      return NextResponse.json(
        {
          ok: false,
          conflict: true,
          error: err.message || "Xung đột phiên bản bộ luật.",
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
