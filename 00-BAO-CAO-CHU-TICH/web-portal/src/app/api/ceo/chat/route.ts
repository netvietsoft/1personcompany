import { NextResponse } from "next/server";
import { checkChairmanPin, getSystemControlState } from "@/lib/corp-service";
import {
  clearCeoChatHistory,
  getCeoChatHistory,
  getCeoChatSummaryMeta,
  saveUploadedChatFiles,
  sendChairmanMessageToCeo,
  type CeoChatAttachment,
} from "@/lib/ceo-chat-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({
      ok: true,
      store: getCeoChatHistory(),
      meta: getCeoChatSummaryMeta(),
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || "Lỗi tải hội thoại CEO" }, { status: 500 });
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
    let text = "";
    let mode: "DISPATCH" | "CHAT_ONLY" = "DISPATCH";
    let autoRun = true;
    let useLiveLlm = true;
    let attachments: CeoChatAttachment[] = [];

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      text = String(form.get("text") || "");
      mode = String(form.get("mode") || "DISPATCH") === "CHAT_ONLY" ? "CHAT_ONLY" : "DISPATCH";
      autoRun = String(form.get("auto_run") || "true") !== "false";
      useLiveLlm = String(form.get("use_live_llm") || "true") !== "false";
      const fileEntries = form.getAll("files").filter((x): x is File => typeof x !== "string" && x.size > 0);
      if (fileEntries.length > 0) {
        attachments = await saveUploadedChatFiles(fileEntries);
      }
    } else {
      const body = await req.json();
      text = String(body.text || "");
      mode = body.mode === "CHAT_ONLY" ? "CHAT_ONLY" : "DISPATCH";
      autoRun = body.auto_run !== false;
      useLiveLlm = body.use_live_llm !== false;
      if (Array.isArray(body.attachments)) {
        attachments = body.attachments;
      }
    }

    const res = await sendChairmanMessageToCeo({
      text,
      attachments,
      mode,
      auto_run: autoRun,
      use_live_llm: useLiveLlm,
    });
    return NextResponse.json({ ok: true, ...res, meta: getCeoChatSummaryMeta() });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || "Lỗi gửi chỉ đạo tới CEO" }, { status: 400 });
  }
}

export async function DELETE(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  try {
    const store = clearCeoChatHistory();
    return NextResponse.json({ ok: true, store });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || "Lỗi tạo cuộc trò chuyện mới" }, { status: 400 });
  }
}
