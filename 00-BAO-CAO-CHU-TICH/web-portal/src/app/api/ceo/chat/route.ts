import { NextResponse } from "next/server";
import { checkChairmanPin, getSystemControlState } from "@/lib/corp-service";
import {
  clearCeoChatHistory,
  enqueueChairmanMessageBackground,
  getCeoChatHistory,
  getCeoChatSummaryMeta,
  normalizeChatScope,
  saveUploadedChatFiles,
  sendChairmanMessageToCeo,
  stopActiveChatJob,
  updateChatScopeModelPref,
  type CeoChatAttachment,
} from "@/lib/ceo-chat-service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const scope = normalizeChatScope(url.searchParams.get("scope"));
    return NextResponse.json({
      ok: true,
      scope,
      store: getCeoChatHistory(scope),
      meta: getCeoChatSummaryMeta(scope),
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || "Lỗi tải hội thoại" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  const sys = getSystemControlState();
  if (sys.emergency_stop) {
    return NextResponse.json({ ok: false, error: `Hệ thống đang Dừng khẩn: ${sys.reason}` }, { status: 423 });
  }

  try {
    const contentType = (req.headers.get("content-type") || "").toLowerCase();
    const url = new URL(req.url);
    let scope = normalizeChatScope(url.searchParams.get("scope"));
    let text = "";
    let mode: "DISPATCH" | "CHAT_ONLY" = "DISPATCH";
    let executionEngine: "AUTO" | "PASEO_FULL_TOOL" | "API_ONLY" = "AUTO";
    let autoRun = true;
    let useLiveLlm = true;
    let asyncMode = true;
    let attachments: CeoChatAttachment[] = [];
    let aiProvider: string | undefined;
    let aiModel: string | undefined;
    let reasoningEffort: string | undefined;
    let permissionMode: string | undefined;

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      if (form.get("scope")) scope = normalizeChatScope(String(form.get("scope")));
      if (String(form.get("action") || "").toUpperCase() === "STOP") {
        const stopped = await stopActiveChatJob(scope, String(form.get("job_id") || ""));
        return NextResponse.json({ ok: true, scope, ...stopped, meta: getCeoChatSummaryMeta(scope) });
      }
      text = String(form.get("text") || "");
      mode = String(form.get("mode") || "DISPATCH") === "CHAT_ONLY" ? "CHAT_ONLY" : "DISPATCH";
      const engRaw = String(form.get("execution_engine") || "AUTO").toUpperCase();
      executionEngine = engRaw === "PASEO_FULL_TOOL" || engRaw === "API_ONLY" ? engRaw : "AUTO";
      autoRun = String(form.get("auto_run") || "true") !== "false";
      useLiveLlm = String(form.get("use_live_llm") || "true") !== "false";
      asyncMode = String(form.get("async_mode") || "true") !== "false";
      if (form.get("ai_provider")) aiProvider = String(form.get("ai_provider"));
      if (form.get("ai_model")) aiModel = String(form.get("ai_model"));
      if (form.get("reasoning_effort")) reasoningEffort = String(form.get("reasoning_effort"));
      if (form.get("permission_mode")) permissionMode = String(form.get("permission_mode"));
      const fileEntries = form.getAll("files").filter((x): x is File => typeof x !== "string" && x.size > 0);
      if (fileEntries.length > 0) {
        attachments = await saveUploadedChatFiles(fileEntries, scope);
      }
    } else {
      const body = await req.json();
      if (body.scope) scope = normalizeChatScope(String(body.scope));
      if (String(body.action || "").toUpperCase() === "STOP") {
        const stopped = await stopActiveChatJob(scope, String(body.job_id || ""));
        return NextResponse.json({ ok: true, scope, ...stopped, meta: getCeoChatSummaryMeta(scope) });
      }
      text = String(body.text || "");
      mode = body.mode === "CHAT_ONLY" ? "CHAT_ONLY" : "DISPATCH";
      const engRaw = String(body.execution_engine || "AUTO").toUpperCase();
      executionEngine = engRaw === "PASEO_FULL_TOOL" || engRaw === "API_ONLY" ? engRaw : "AUTO";
      autoRun = body.auto_run !== false;
      useLiveLlm = body.use_live_llm !== false;
      asyncMode = body.async_mode !== false;
      if (body.ai_provider) aiProvider = String(body.ai_provider);
      if (body.ai_model) aiModel = String(body.ai_model);
      if (body.reasoning_effort) reasoningEffort = String(body.reasoning_effort);
      if (body.permission_mode) permissionMode = String(body.permission_mode);
      if (Array.isArray(body.attachments)) {
        attachments = body.attachments;
      }
    }

    const payload = {
      text,
      attachments,
      mode,
      scope,
      execution_engine: executionEngine,
      auto_run: autoRun,
      use_live_llm: useLiveLlm,
      ai_provider: aiProvider,
      ai_model: aiModel,
      reasoning_effort: reasoningEffort,
      permission_mode: permissionMode,
    };

    const res = asyncMode
      ? enqueueChairmanMessageBackground(payload)
      : await sendChairmanMessageToCeo(payload);
    return NextResponse.json({ ok: true, scope, ...res, meta: getCeoChatSummaryMeta(scope) });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || "Lỗi gửi chỉ đạo" }, { status: 400 });
  }
}

export async function PATCH(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  try {
    const url = new URL(req.url);
    const body = await req.json();
    const scope = normalizeChatScope(body.scope || url.searchParams.get("scope"));
    const pref = updateChatScopeModelPref(scope, {
      ai_provider: body.ai_provider,
      ai_model: body.ai_model,
      reasoning_effort: body.reasoning_effort,
      permission_mode: body.permission_mode,
    });
    return NextResponse.json({ ok: true, scope, pref, meta: getCeoChatSummaryMeta(scope) });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || "Lỗi cập nhật Model / Quyền Chat" }, { status: 400 });
  }
}

export async function DELETE(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  try {
    const url = new URL(req.url);
    const scope = normalizeChatScope(url.searchParams.get("scope"));
    const store = clearCeoChatHistory(scope);
    return NextResponse.json({ ok: true, scope, store });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || "Lỗi tạo cuộc trò chuyện mới" }, { status: 400 });
  }
}
