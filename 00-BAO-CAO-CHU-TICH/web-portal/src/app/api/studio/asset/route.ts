import fs from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { detectImageFormat, resolveSafeStudioAssetPath } from "@/lib/studio-cli-service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const relFile = (url.searchParams.get("file") || "").trim();
    const download = url.searchParams.get("download") === "1";

    const abs = resolveSafeStudioAssetPath(relFile);
    if (!abs) {
      return NextResponse.json({ ok: false, error: "Không tìm thấy ảnh Studio." }, { status: 404 });
    }

    const buf = fs.readFileSync(abs);
    const fmt = detectImageFormat(buf);
    if (!fmt) {
      return NextResponse.json({ ok: false, error: "Tệp không phải ảnh hợp lệ." }, { status: 400 });
    }

    const base = path.basename(abs).replace(/\.[^.]+$/, "");
    const safeDownloadName = `${base.replace(/[^a-zA-Z0-9_-]/g, "_")}.${fmt.ext}`;

    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type": fmt.mime,
        "Content-Disposition": download
          ? `attachment; filename="${safeDownloadName}"`
          : `inline; filename="${safeDownloadName}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
