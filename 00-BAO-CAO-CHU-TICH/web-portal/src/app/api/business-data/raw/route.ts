import fs from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { resolveBusinessPathSafe } from "@/lib/business-data-service";

export const dynamic = "force-dynamic";

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonl": "application/x-ndjson; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xls": "application/vnd.ms-excel",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".doc": "application/msword",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const rawPath = url.searchParams.get("path") || "";
    const forceDownload = url.searchParams.get("download") === "1";
    if (!rawPath) {
      return NextResponse.json({ ok: false, error: "Thiếu đường dẫn tệp." }, { status: 400 });
    }
    const resolved = resolveBusinessPathSafe(rawPath);
    if (!fs.existsSync(resolved.absPath) || !fs.statSync(resolved.absPath).isFile()) {
      return NextResponse.json({ ok: false, error: "Không tìm thấy tệp." }, { status: 404 });
    }
    const filename = path.basename(resolved.absPath);
    const ext = path.extname(filename).toLowerCase();
    const mime = MIME_BY_EXT[ext] || "application/octet-stream";
    const buf = fs.readFileSync(resolved.absPath);

    const headers: Record<string, string> = {
      "Content-Type": mime,
      "Cache-Control": "no-store",
    };
    if (forceDownload) {
      headers["Content-Disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`;
    }
    return new NextResponse(buf, { status: 200, headers });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
