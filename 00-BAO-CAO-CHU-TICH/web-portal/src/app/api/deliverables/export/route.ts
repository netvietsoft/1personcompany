import fs from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { getGroupRoot } from "@/lib/corp-service";
import { buildOfficeExportPayload, markDeliverableReadState } from "@/lib/deliverables-service";
import {
  buildDocxBuffer,
  buildStandaloneOfficeDocsHtml,
  buildXlsxBuffer,
} from "@/lib/office-export";

export const dynamic = "force-dynamic";

function makeSafeAsciiName(name: string): string {
  return (
    name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D")
      .replace(/[^a-zA-Z0-9._-]+/g, "_")
      .replace(/^_+|_+$/g, "") || "NextAI_Report"
  );
}

function buildContentDisposition(filename: string, inline = false): string {
  const ascii = makeSafeAsciiName(filename);
  const encoded = encodeURIComponent(filename);
  const disp = inline ? "inline" : "attachment";
  return `${disp}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const target =
      url.searchParams.get("slug") ||
      url.searchParams.get("file") ||
      url.searchParams.get("path") ||
      "";
    const format = (url.searchParams.get("format") || "docx").toLowerCase();
    const inline = url.searchParams.get("inline") === "1";

    if (!target) {
      return NextResponse.json({ ok: false, error: "Thiếu tham số slug hoặc file." }, { status: 400 });
    }

    const proto = (req.headers.get("x-forwarded-proto") || url.protocol.replace(":", "") || "http").split(",")[0].trim();
    const host = (req.headers.get("x-forwarded-host") || req.headers.get("host") || url.host || "127.0.0.1:3000")
      .split(",")[0]
      .trim()
      .replace(/^0\.0\.0\.0\b/, "127.0.0.1");
    const { input, absPath } = buildOfficeExportPayload(target, `${proto}://${host}`);
    const baseNoExt = input.filename.replace(/\.[^.]+$/, "");

    if (format === "docx" || format === "word") {
      if (input.ext === ".docx") {
        const raw = fs.readFileSync(absPath);
        return new NextResponse(new Uint8Array(raw), {
          headers: {
            "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "Content-Disposition": buildContentDisposition(input.filename, false),
            "Cache-Control": "no-store",
          },
        });
      }
      const docxBuf = buildDocxBuffer(input);
      return new NextResponse(new Uint8Array(docxBuf), {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "Content-Disposition": buildContentDisposition(`${baseNoExt}.docx`, false),
          "Cache-Control": "no-store",
        },
      });
    }

    if (format === "xlsx" || format === "excel") {
      if (input.ext === ".xlsx") {
        const raw = fs.readFileSync(absPath);
        return new NextResponse(new Uint8Array(raw), {
          headers: {
            "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "Content-Disposition": buildContentDisposition(input.filename, false),
            "Cache-Control": "no-store",
          },
        });
      }
      const xlsxBuf = buildXlsxBuffer(input);
      return new NextResponse(new Uint8Array(xlsxBuf), {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": buildContentDisposition(`${baseNoExt}.xlsx`, false),
          "Cache-Control": "no-store",
        },
      });
    }

    if (format === "docs" || format === "html") {
      if (inline && input.relative_path) {
        try {
          markDeliverableReadState(input.relative_path, true);
        } catch {}
      }
      // BGS v2.7 P2-07: Embed local BUSINESS DATA images as Base64 data URIs when downloading standalone HTML attachment
      // so opening the saved `.docs.html` completely offline from disk renders every image reliably!
      const html = buildStandaloneOfficeDocsHtml(input, {
        embedLocalImages: !inline,
        groupRoot: getGroupRoot(),
      });
      return new NextResponse(html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Disposition": buildContentDisposition(`${baseNoExt}.docs.html`, inline),
          "Cache-Control": "no-store",
        },
      });
    }

    // Original file download
    const raw = fs.readFileSync(absPath);
    const ext = path.extname(absPath).toLowerCase();
    const mimeMap: Record<string, string> = {
      ".md": "text/markdown; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".jsonl": "application/x-ndjson; charset=utf-8",
      ".txt": "text/plain; charset=utf-8",
      ".csv": "text/csv; charset=utf-8",
      ".html": "text/html; charset=utf-8",
      ".pdf": "application/pdf",
      ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    };

    return new NextResponse(new Uint8Array(raw), {
      headers: {
        "Content-Type": mimeMap[ext] || "application/octet-stream",
        "Content-Disposition": buildContentDisposition(input.filename, false),
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
