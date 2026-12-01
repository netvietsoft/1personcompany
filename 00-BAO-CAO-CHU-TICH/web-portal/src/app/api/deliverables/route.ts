import { NextResponse } from "next/server";
import { checkChairmanPin } from "@/lib/corp-service";
import {
  deleteDeliverableSafely,
  getCompletedDeliverablesOverview,
  markAllDeliverablesRead,
  markDeliverableReadState,
  readDeliverableFileSafely,
} from "@/lib/deliverables-service";

export const dynamic = "force-dynamic";

function resolvePublicOrigin(req: Request): string {
  const url = new URL(req.url);
  const proto = (req.headers.get("x-forwarded-proto") || url.protocol.replace(":", "") || "http").split(",")[0].trim();
  const host = (req.headers.get("x-forwarded-host") || req.headers.get("host") || url.host || "127.0.0.1:3000")
    .split(",")[0]
    .trim()
    .replace(/^0\.0\.0\.0\b/, "127.0.0.1");
  return `${proto}://${host}`;
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const fileParam =
      url.searchParams.get("file") ||
      url.searchParams.get("slug") ||
      url.searchParams.get("path");
    const markReadParam = url.searchParams.get("markRead");
    const markRead =
      markReadParam === "0"
        ? false
        : markReadParam === "1" || Boolean(url.searchParams.get("path"));

    if (fileParam) {
      const fileData = readDeliverableFileSafely(fileParam, {
        autoMarkRead: markRead,
        originUrl: resolvePublicOrigin(req),
      });
      return NextResponse.json({ ok: true, file: fileData });
    }
    return NextResponse.json({ ok: true, ...getCompletedDeliverablesOverview() });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json();
    const action = String(body.action || "");

    if (action === "MARK_READ" || action === "MARK_UNREAD") {
      const target = String(body.relative_path || body.slug || "");
      if (!target) {
        return NextResponse.json({ ok: false, error: "Thiếu đường dẫn hoặc slug báo cáo." }, { status: 400 });
      }
      const res = markDeliverableReadState(target, action === "MARK_READ", body.actor);
      return NextResponse.json({ ok: true, result: res });
    }

    if (action === "MARK_ALL_READ") {
      const res = markAllDeliverablesRead(String(body.department_id || ""), body.actor);
      return NextResponse.json({ ok: true, result: res });
    }

    if (action === "DELETE_REPORT") {
      const target = String(body.relative_path || body.slug || "");
      if (!target) {
        return NextResponse.json({ ok: false, error: "Thiếu đường dẫn hoặc slug báo cáo cần xóa." }, { status: 400 });
      }
      const res = deleteDeliverableSafely(target);
      return NextResponse.json({ ok: true, result: res });
    }

    return NextResponse.json({ ok: false, error: `Action không hợp lệ: ${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}

export async function DELETE(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const url = new URL(req.url);
    let target =
      url.searchParams.get("path") ||
      url.searchParams.get("relative_path") ||
      url.searchParams.get("slug") ||
      "";
    if (!target) {
      try {
        const body = await req.json();
        target = String(body.relative_path || body.path || body.slug || "");
      } catch {}
    }
    if (!target) {
      return NextResponse.json({ ok: false, error: "Thiếu đường dẫn báo cáo cần xóa." }, { status: 400 });
    }
    const res = deleteDeliverableSafely(target);
    return NextResponse.json({ ok: true, result: res });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
