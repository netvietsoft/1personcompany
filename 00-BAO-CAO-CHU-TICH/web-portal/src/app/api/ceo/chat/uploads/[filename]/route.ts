import fs from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { getChatUploadsDir } from "@/lib/ceo-chat-service";

export const dynamic = "force-dynamic";

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export async function GET(_req: Request, context: { params: Promise<{ filename: string }> }) {
  try {
    const { filename } = await context.params;
    const safeName = path.basename(decodeURIComponent(filename || ""));
    if (!safeName || safeName.includes("..")) {
      return NextResponse.json({ ok: false, error: "Tên tệp không hợp lệ." }, { status: 400 });
    }
    const dir = getChatUploadsDir();
    const abs = path.resolve(dir, safeName);
    if (!abs.startsWith(path.resolve(dir) + path.sep) || !fs.existsSync(abs)) {
      return NextResponse.json({ ok: false, error: "Không tìm thấy tệp đính kèm." }, { status: 404 });
    }
    const ext = path.extname(abs).toLowerCase();
    const mime = MIME_BY_EXT[ext] || "application/octet-stream";
    const buf = fs.readFileSync(abs);
    return new NextResponse(buf, {
      status: 200,
      headers: {
        "Content-Type": mime,
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || "Lỗi đọc tệp đính kèm" }, { status: 500 });
  }
}
