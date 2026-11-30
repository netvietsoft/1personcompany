import { NextResponse } from "next/server";
import { checkChairmanPin } from "@/lib/corp-service";
import { dispatchReportDeliverable } from "@/lib/deliverables-service";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const url = new URL(req.url);
    const body = await req.json();
    const slugOrPath = String(body.slug || body.relative_path || "");
    if (!slugOrPath) {
      return NextResponse.json({ ok: false, error: "Thiếu mã slug hoặc đường dẫn báo cáo." }, { status: 400 });
    }

    const channel = String(body.channel || "SHARE_LINK") as
      | "INTERNAL_DEPARTMENT"
      | "EMAIL"
      | "WEBHOOK"
      | "SHARE_LINK";
    const format = String(body.format || "docx") as "docx" | "xlsx" | "docs" | "original";

    const proto = (req.headers.get("x-forwarded-proto") || url.protocol.replace(":", "") || "http").split(",")[0].trim();
    const host = (req.headers.get("x-forwarded-host") || req.headers.get("host") || url.host || "127.0.0.1:3000")
      .split(",")[0]
      .trim()
      .replace(/^0\.0\.0\.0\b/, "127.0.0.1");

    const result = await dispatchReportDeliverable({
      slugOrPath,
      channel,
      format,
      recipient: String(body.recipient || ""),
      note: String(body.note || ""),
      originUrl: `${proto}://${host}`,
      actor: body.actor || "Chủ tịch Tony Phạm",
    });

    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
