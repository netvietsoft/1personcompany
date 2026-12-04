import fs from "fs";
import path from "path";
import zlib from "zlib";

/**
 * Pure-Node zero-dependency Office Document Export Engine:
 * - Authentic Microsoft Word (.docx) OOXML package (opens natively in Word, Google Docs, LibreOffice)
 * - Authentic Microsoft Excel (.xlsx) OOXML workbook with 2 sheets (Metadata + Parsed Structured Rows)
 * - Clean Apple-styled Office Docs HTML (.html) ready for browser viewing, Google Docs import & Print-to-PDF
 */

export interface OfficeExportInput {
  filename: string;
  relative_path: string;
  department_name: string;
  department_code: string;
  folder_kind: string;
  updated_at: string;
  size_bytes: number;
  filename_compliant: boolean;
  is_read: boolean;
  seo_url: string;
  ext: string;
  content: string;
}

// ============================================================================
// 1. PURE NODE ZIP WRITER (CRC32 + DEFLATE RAW, UTF-8 SAFE)
// ============================================================================
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntryInput {
  name: string;
  data: Buffer | string;
}

function createZipBuffer(entries: ZipEntryInput[]): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((Math.floor(now.getSeconds() / 2) & 0x1f));
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, "/"), "utf-8");
    const rawBuf = typeof entry.data === "string" ? Buffer.from(entry.data, "utf-8") : entry.data;
    const compBuf = zlib.deflateRawSync(rawBuf, { level: 6 });
    const checksum = crc32(rawBuf);

    // Local file header (30 bytes + filename)
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4); // version needed 2.0
    lh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lh.writeUInt16LE(8, 8); // Deflate compression
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(checksum, 14);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localChunks.push(lh, nameBuf, compBuf);

    // Central directory header (46 bytes + filename)
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4); // version made by
    ch.writeUInt16LE(20, 6); // version needed
    ch.writeUInt16LE(0x0800, 8); // UTF-8 flag
    ch.writeUInt16LE(8, 10); // Deflate
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(checksum, 16);
    ch.writeUInt32LE(compBuf.length, 20);
    ch.writeUInt32LE(rawBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);

    centralChunks.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralBuf, eocd]);
}

function escapeXml(str: string): string {
  return String(str ?? "")
    // Strip illegal XML 1.0 control chars except \t \n \r
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeHtml(str: string): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function stripMdInline(line: string): string {
  // BGS v2.6 P2 #5 + v2.7 Red-Team (V27-MED-04):
  // 1. Protect multi-backtick & single-backtick inline code spans FIRST (`*.test.ts`, ``a * b``).
  // 2. Protect backslash-escaped Markdown punctuation (`\*`, `\_`, etc.) so `\*giữ nguyên\*` -> `*giữ nguyên*`.
  // 3. Unwrap ONLY well-formed flanking Markdown emphasis with strict boundary guards so arithmetic
  //    (`12 * 3 = 36`, `2*3*4`, `a*b*c`) and comma-separated globs (`*.test.ts,*.spec.ts`) are NEVER mangled!
  const protectedTokens: string[] = [];
  const stash = (val: string) => {
    const idx = protectedTokens.length;
    protectedTokens.push(val);
    return `\u0000TOK_${idx}\u0000`;
  };

  let s = String(line || "").replace(/(`+)([\s\S]*?)\1/g, (_m, _ticks, inner) => {
    let text = String(inner);
    if (text.length >= 2 && text.startsWith(" ") && text.endsWith(" ") && text.trim().length > 0) {
      text = text.slice(1, -1);
    }
    return stash(text);
  });

  s = s.replace(/\\([\\`*_{}[\]()#+\-.!|])/g, (_m, ch) => stash(String(ch)));

  for (let pass = 0; pass < 4; pass++) {
    const next = s
      .replace(/\[([^\]]+)\]\((?:<([^>\r\n]+)>|((?:[^()\r\n]|\([^()\r\n]*\))+))\)/g, (_m, txt, u1, u2) => `${txt} (${u1 || u2})`)
      .replace(/\*\*\*([^\s*](?:[\s\S]*?[^\s*])?)\*\*\*/g, "$1")
      .replace(/\*\*([^\s*](?:[\s\S]*?[^\s*])?)\*\*/g, "$1")
      .replace(/(^|[^\w])__([^\s_](?:[\s\S]*?[^\s_])?)__(?=$|[^\w])/g, "$1$2")
      .replace(/(^|[\s(\[{"'—–-])\*([^\s*.](?:[^*]*?[^\s*])?)\*(?=$|[\s.,;:!?)\]}"'—–-])/g, "$1$2");
    if (next === s) break;
    s = next;
  }

  s = s.replace(/\u0000TOK_(\d+)\u0000/g, (_m, idxStr) => protectedTokens[Number(idxStr)] ?? "");
  return s.trim();
}

function isMdTableDivider(line: string): boolean {
  const t = line.trim();
  return /^\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/.test(t);
}

function normalizeReportImageSrc(rawSrc: string): string | null {
  const s = String(rawSrc || "").trim().replace(/^<|>$/g, "");
  if (!s || /["'<>\r\n]/.test(s)) return null;
  if (s.startsWith("/api/") || s.startsWith("https://") || s.startsWith("http://") || s.startsWith("data:image/")) {
    if (/\s/.test(s)) return null;
    return s;
  }
  const clean = s.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
  if (!/\.(png|jpe?g|webp|gif|svg)$/i.test(clean)) return null;
  if (/^BUSINESS DATA\/(OUT|IN)\//i.test(clean)) {
    const exp = clean.replace(/^BUSINESS DATA\//i, "");
    return `/api/business-data/raw?path=${encodeURIComponent(exp)}`;
  }
  if (/^(OUT|IN)\//i.test(clean)) {
    return `/api/business-data/raw?path=${encodeURIComponent(clean)}`;
  }
  return null;
}

function splitMdTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => stripMdInline(c.trim()));
}

// ============================================================================
// 2. CONTENT STRUCTURE PARSER (MARKDOWN / JSON / JSONL / CSV / TEXT)
// ============================================================================
type ParsedBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "bullet"; text: string }
  | { type: "paragraph"; text: string }
  | { type: "code"; text: string }
  | { type: "image"; alt: string; src: string }
  | { type: "table"; headers: string[]; rows: string[][] };

function flattenJsonToTableRows(value: unknown, prefix = "", out: Array<[string, string]> = []): Array<[string, string]> {
  if (value === null || value === undefined) {
    out.push([prefix || "value", ""]);
    return out;
  }
  if (typeof value !== "object") {
    out.push([prefix || "value", String(value)]);
    return out;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      out.push([prefix || "list", "[]"]);
      return out;
    }
    const allPrimitive = value.every((v) => v === null || typeof v !== "object");
    if (allPrimitive) {
      out.push([prefix || "list", value.map((v) => String(v ?? "")).join("; ")]);
      return out;
    }
    value.slice(0, 80).forEach((item, idx) => {
      flattenJsonToTableRows(item, prefix ? `${prefix}[${idx + 1}]` : `#${idx + 1}`, out);
    });
    return out;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const nextKey = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === "object") {
      flattenJsonToTableRows(v, nextKey, out);
    } else {
      out.push([nextKey, String(v ?? "")]);
    }
  }
  return out;
}

function parseReportBlocks(ext: string, content: string): ParsedBlock[] {
  const blocks: ParsedBlock[] = [];
  const lowerExt = ext.toLowerCase();

  if (lowerExt === ".json") {
    try {
      const parsed = JSON.parse(content);
      const kvRows = flattenJsonToTableRows(parsed);
      blocks.push({ type: "heading", level: 2, text: "Dữ liệu cấu trúc JSON" });
      blocks.push({
        type: "table",
        headers: ["Trường dữ liệu", "Giá trị"],
        rows: kvRows.slice(0, 400).map(([k, v]) => [k, v.slice(0, 500)]),
      });
      return blocks;
    } catch {
      // fall through to plain text
    }
  }

  if (lowerExt === ".jsonl") {
    const lines = content.split(/\r?\n/).filter((l) => l.trim());
    const objs: Record<string, unknown>[] = [];
    for (const line of lines.slice(0, 200)) {
      try {
        const obj = JSON.parse(line);
        if (obj && typeof obj === "object" && !Array.isArray(obj)) objs.push(obj);
      } catch {}
    }
    if (objs.length > 0) {
      const keySet = new Set<string>();
      objs.forEach((o) => Object.keys(o).forEach((k) => keySet.add(k)));
      const headers = Array.from(keySet).slice(0, 12);
      const rows = objs.map((o) =>
        headers.map((h) => {
          const v = o[h];
          if (v === null || v === undefined) return "";
          return typeof v === "object" ? JSON.stringify(v).slice(0, 300) : String(v).slice(0, 300);
        })
      );
      blocks.push({ type: "heading", level: 2, text: `Nhật ký dữ liệu (${objs.length} bản ghi)` });
      blocks.push({ type: "table", headers, rows });
      return blocks;
    }
  }

  if (lowerExt === ".csv") {
    const lines = content.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length > 0) {
      const parseCsvLine = (line: string) =>
        line.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
      blocks.push({
        type: "table",
        headers: parseCsvLine(lines[0]),
        rows: lines.slice(1, 400).map(parseCsvLine),
      });
      return blocks;
    }
  }

  // Markdown / Plain text parser
  const lines = content.split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed || /^<!--[\s\S]*-->$/.test(trimmed)) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing ```
      if (codeLines.length > 0) {
        blocks.push({ type: "code", text: codeLines.join("\n") });
      }
      continue;
    }

    // Markdown table
    if (trimmed.includes("|") && i + 1 < lines.length && isMdTableDivider(lines[i + 1])) {
      const headers = splitMdTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|") && !lines[i].trim().startsWith("#")) {
        rows.push(splitMdTableRow(lines[i]));
        i++;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // BGS v2.6 P2 #5 + v2.7 Red-Team (V27-MED-05):
    // 1. Detect heading/bullet/blockquote structure FIRST so `## Minh họa ![Ảnh](...)` preserves H2!
    // 2. Mask inline code spans & escaped `\!` BEFORE scanning for Markdown images so `` `![Alt](OUT/x.png)` `` stays text!
    // 3. Support balanced parentheses (`OUT/chart_(1).png`) and `<...>` wrapped URLs!
    // 4. Emit text and image blocks in EXACT left-to-right interleaved order (never scrambling captions)!
    const preHeading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    const preBullet = !preHeading ? trimmed.match(/^(?:[-*+]|\d+\.)\s+(.+)$/) : null;
    const preKind: "heading" | "bullet" | "paragraph" = preHeading ? "heading" : preBullet ? "bullet" : "paragraph";
    const preHeadingLevel = (preHeading ? Math.min(3, preHeading[1].length) : 2) as 1 | 2 | 3;
    const preBody = preHeading ? preHeading[2] : preBullet ? preBullet[1] : trimmed.replace(/^>\s*/, "");

    const maskedSpans: string[] = [];
    const maskedBody = preBody
      .replace(/(`+)([\s\S]*?)\1/g, (m) => {
        const idx = maskedSpans.length;
        maskedSpans.push(m);
        return `\u0000ICODE_${idx}\u0000`;
      })
      .replace(/\\!/g, (m) => {
        const idx = maskedSpans.length;
        maskedSpans.push(m);
        return `\u0000ICODE_${idx}\u0000`;
      });
    const restoreMasked = (txt: string) =>
      txt.replace(/\u0000ICODE_(\d+)\u0000/g, (_m, idxStr) => maskedSpans[Number(idxStr)] ?? "");

    const imgRegex = /!\[([^\]]*)\]\((?:<([^>\r\n]+)>|((?:[^()\r\n]|\([^()\r\n]*\))+))\)/g;
    const matchedImages: Array<{ start: number; end: number; alt: string; src: string }> = [];
    let mImg: RegExpExecArray | null;
    while ((mImg = imgRegex.exec(maskedBody)) !== null) {
      const rawUrl = restoreMasked(mImg[2] || mImg[3] || "");
      const normSrc = normalizeReportImageSrc(rawUrl);
      if (normSrc) {
        matchedImages.push({
          start: mImg.index,
          end: mImg.index + mImg[0].length,
          alt: stripMdInline(restoreMasked(mImg[1])) || "Hình ảnh báo cáo",
          src: normSrc,
        });
      }
    }
    if (matchedImages.length > 0) {
      let cursor = 0;
      let emittedLead = false;
      for (const im of matchedImages) {
        const segText = stripMdInline(restoreMasked(maskedBody.slice(cursor, im.start)));
        if (segText) {
          if (!emittedLead && preKind === "heading") {
            blocks.push({ type: "heading", level: preHeadingLevel, text: segText });
          } else if (!emittedLead && preKind === "bullet") {
            blocks.push({ type: "bullet", text: segText });
          } else {
            blocks.push({ type: "paragraph", text: segText });
          }
          emittedLead = true;
        }
        blocks.push({ type: "image", alt: im.alt, src: im.src });
        cursor = im.end;
      }
      const tailText = stripMdInline(restoreMasked(maskedBody.slice(cursor)));
      if (tailText) {
        if (!emittedLead && preKind === "heading") {
          blocks.push({ type: "heading", level: preHeadingLevel, text: tailText });
        } else if (!emittedLead && preKind === "bullet") {
          blocks.push({ type: "bullet", text: tailText });
        } else {
          blocks.push({ type: "paragraph", text: tailText });
        }
      }
      i++;
      continue;
    }

    // Headings (H1 to H4)
    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = Math.min(3, hMatch[1].length) as 1 | 2 | 3;
      blocks.push({ type: "heading", level, text: stripMdInline(hMatch[2]) });
      i++;
      continue;
    }

    // Horizontal rule -> skip cleanly
    if (/^[-*_]{3,}$/.test(trimmed)) {
      i++;
      continue;
    }

    // Bullet / numbered list item
    const bMatch = trimmed.match(/^(?:[-*+]|\d+\.)\s+(.+)$/);
    if (bMatch) {
      blocks.push({ type: "bullet", text: stripMdInline(bMatch[1]) });
      i++;
      continue;
    }

    // Blockquote / normal paragraph
    const cleanText = stripMdInline(trimmed.replace(/^>\s*/, ""));
    if (cleanText) {
      blocks.push({ type: "paragraph", text: cleanText });
    }
    i++;
  }

  return blocks;
}

// ============================================================================
// 3. MICROSOFT WORD (.docx) OOXML GENERATOR
// ============================================================================
function wParagraph(text: string, opts?: { bold?: boolean; sizeHalfPt?: number; color?: string; spaceAfter?: number; spaceBefore?: number; indentLeft?: number; fill?: string }): string {
  const pPrParts: string[] = [];
  if (opts?.spaceAfter !== undefined || opts?.spaceBefore !== undefined) {
    pPrParts.push(
      `<w:spacing w:before="${opts.spaceBefore ?? 0}" w:after="${opts.spaceAfter ?? 120}" w:line="276" w:lineRule="auto"/>`
    );
  }
  if (opts?.indentLeft) {
    pPrParts.push(`<w:ind w:left="${opts.indentLeft}"/>`);
  }
  if (opts?.fill) {
    pPrParts.push(`<w:shd w:val="clear" w:color="auto" w:fill="${opts.fill}"/>`);
  }
  const rPrParts: string[] = [
    `<w:rFonts w:ascii="Segoe UI" w:hAnsi="Segoe UI" w:cs="Segoe UI"/>`,
  ];
  if (opts?.bold) rPrParts.push(`<w:b/>`);
  if (opts?.sizeHalfPt) {
    rPrParts.push(`<w:sz w:val="${opts.sizeHalfPt}"/><w:szCs w:val="${opts.sizeHalfPt}"/>`);
  }
  if (opts?.color) rPrParts.push(`<w:color w:val="${opts.color}"/>`);

  const lines = String(text ?? "").split("\n");
  const runs = lines
    .map((line, idx) => `${idx > 0 ? "<w:br/>" : ""}<w:t xml:space="preserve">${escapeXml(line)}</w:t>`)
    .join("");

  return `<w:p>${pPrParts.length ? `<w:pPr>${pPrParts.join("")}</w:pPr>` : ""}<w:r><w:rPr>${rPrParts.join("")}</w:rPr>${runs}</w:r></w:p>`;
}

function wTable(headers: string[], rows: string[][]): string {
  const colCount = Math.max(1, headers.length, ...rows.map((r) => r.length));
  const cellWidth = Math.floor(9360 / colCount);

  const renderRow = (cells: string[], isHeader: boolean) => {
    const padded = Array.from({ length: colCount }, (_, idx) => cells[idx] ?? "");
    const tcs = padded
      .map(
        (cell) =>
          `<w:tc><w:tcPr><w:tcW w:w="${cellWidth}" w:type="dxa"/>${
            isHeader ? `<w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>` : ""
          }<w:tcMar><w:top w:w="80" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:left w:w="110" w:type="dxa"/><w:right w:w="110" w:type="dxa"/></w:tcMar></w:tcPr>${wParagraph(
            cell,
            { bold: isHeader, sizeHalfPt: isHeader ? 20 : 19, color: "09090B", spaceAfter: 0 }
          )}</w:tc>`
      )
      .join("");
    return `<w:tr>${isHeader ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${tcs}</w:tr>`;
  };

  const borders =
    `<w:tblBorders>` +
    `<w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
    `<w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
    `<w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
    `<w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
    `<w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>` +
    `<w:insideV w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>` +
    `</w:tblBorders>`;

  return `<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/>${borders}</w:tblPr>${renderRow(headers, true)}${rows
    .map((r) => renderRow(r, false))
    .join("")}</w:tbl><w:p><w:pPr><w:spacing w:after="120"/></w:pPr></w:p>`;
}

export function buildDocxBuffer(input: OfficeExportInput): Buffer {
  const blocks = parseReportBlocks(input.ext, input.content);
  const bodyParts: string[] = [];

  // Executive Letterhead
  bodyParts.push(
    wParagraph("TẬP ĐOÀN NEXTAI — HỆ ĐIỀU HÀNH CÔNG TY 1 NGƯỜI", {
      bold: true,
      sizeHalfPt: 18,
      color: "0066CC",
      spaceAfter: 60,
    })
  );
  bodyParts.push(
    wParagraph(input.filename.replace(/\.[^.]+$/, ""), {
      bold: true,
      sizeHalfPt: 34,
      color: "09090B",
      spaceAfter: 140,
    })
  );

  // Metadata Summary Table
  bodyParts.push(
    wTable(
      ["Thông tin báo cáo", "Chi tiết"],
      [
        ["Đơn vị ban hành", `${input.department_name} (PHONG-${input.department_code})`],
        ["Thư mục lưu trữ", `${input.folder_kind} · ${input.relative_path}`],
        ["Thời gian cập nhật", input.updated_at],
        ["Trạng thái chuẩn tên file", input.filename_compliant ? "Đạt chuẩn cứng Rule_for_Agents" : "Tệp báo cáo hệ thống"],
        ["Trạng thái đọc", input.is_read ? "Đã đọc" : "Chưa đọc (Mới)"],
        ["Link chia sẻ SEO", input.seo_url],
      ]
    )
  );

  // Parsed Content Blocks
  for (const b of blocks) {
    if (b.type === "heading") {
      const sz = b.level === 1 ? 28 : b.level === 2 ? 24 : 21;
      bodyParts.push(
        wParagraph(b.text, {
          bold: true,
          sizeHalfPt: sz,
          color: b.level === 1 ? "09090B" : "0066CC",
          spaceBefore: 180,
          spaceAfter: 80,
        })
      );
    } else if (b.type === "bullet") {
      bodyParts.push(
        wParagraph(`• ${b.text}`, {
          sizeHalfPt: 21,
          color: "09090B",
          indentLeft: 320,
          spaceAfter: 60,
        })
      );
    } else if (b.type === "code") {
      bodyParts.push(
        wParagraph(b.text.slice(0, 4000), {
          sizeHalfPt: 18,
          color: "1E293B",
          fill: "F8FAFC",
          indentLeft: 180,
          spaceAfter: 100,
        })
      );
    } else if (b.type === "table") {
      bodyParts.push(wTable(b.headers, b.rows));
    } else if (b.type === "image") {
      bodyParts.push(
        wParagraph(`[HÌNH ẢNH THIẾT KẾ] ${b.alt} (${b.src})`, {
          bold: true,
          sizeHalfPt: 20,
          color: "135638",
          fill: "F4EFE7",
          indentLeft: 180,
          spaceAfter: 100,
        })
      );
    } else {
      bodyParts.push(
        wParagraph(b.text, {
          sizeHalfPt: 21,
          color: "09090B",
          spaceAfter: 100,
        })
      );
    }
  }

  const documentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:body>${bodyParts.join("")}` +
    `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr>` +
    `</w:body></w:document>`;

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
    `</Types>`;

  const relsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
    `</Relationships>`;

  const coreXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">` +
    `<dc:title>${escapeXml(input.filename)}</dc:title>` +
    `<dc:creator>NextAI Group OS</dc:creator>` +
    `<dc:subject>${escapeXml(input.department_name)}</dc:subject>` +
    `</cp:coreProperties>`;

  return createZipBuffer([
    { name: "[Content_Types].xml", data: contentTypesXml },
    { name: "_rels/.rels", data: relsXml },
    { name: "word/document.xml", data: documentXml },
    { name: "docProps/core.xml", data: coreXml },
  ]);
}

// ============================================================================
// 4. MICROSOFT EXCEL (.xlsx) OOXML WORKBOOK GENERATOR
// ============================================================================
function colIndexToLetter(index: number): string {
  let n = index + 1;
  let letters = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function buildWorksheetXml(rows: string[][], colWidths?: number[]): string {
  const maxCols = Math.max(1, ...rows.map((r) => r.length));
  const colsXml =
    `<cols>` +
    Array.from({ length: maxCols }, (_, idx) => {
      const w = colWidths?.[idx] ?? (idx === 0 ? 28 : 48);
      return `<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`;
    }).join("") +
    `</cols>`;

  const rowsXml = rows
    .map((cells, rIdx) => {
      const isHeader = rIdx === 0;
      const cellXml = cells
        .map((val, cIdx) => {
          const ref = `${colIndexToLetter(cIdx)}${rIdx + 1}`;
          const styleId = isHeader ? 1 : 2;
          const cleanVal = String(val ?? "").slice(0, 32000);
          return `<c r="${ref}" t="inlineStr" s="${styleId}"><is><t xml:space="preserve">${escapeXml(cleanVal)}</t></is></c>`;
        })
        .join("");
      return `<row r="${rIdx + 1}">${cellXml}</row>`;
    })
    .join("");

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    colsXml +
    `<sheetData>${rowsXml}</sheetData>` +
    `</worksheet>`
  );
}

export function buildXlsxBuffer(input: OfficeExportInput): Buffer {
  const blocks = parseReportBlocks(input.ext, input.content);

  // Sheet 1: Corporate Metadata
  const metaRows: string[][] = [
    ["Hạng mục báo cáo", "Giá trị"],
    ["Tên tệp báo cáo", input.filename],
    ["Phòng ban / Đơn vị", `${input.department_name} (PHONG-${input.department_code})`],
    ["Thư mục", input.folder_kind],
    ["Đường dẫn tương đối", input.relative_path],
    ["Cập nhật lần cuối", input.updated_at],
    ["Dung lượng (bytes)", String(input.size_bytes)],
    ["Chuẩn tên file Rule_for_Agents", input.filename_compliant ? "Đạt chuẩn cứng" : "Tệp hệ thống"],
    ["Trạng thái đọc", input.is_read ? "Đã đọc" : "Chưa đọc"],
    ["URL chuẩn SEO chia sẻ", input.seo_url],
  ];

  // Sheet 2: Structured Table / Content Rows
  const dataRows: string[][] = [];
  const tableBlocks = blocks.filter((b): b is Extract<ParsedBlock, { type: "table" }> => b.type === "table");

  if (tableBlocks.length === 1 && blocks.length <= 2) {
    // Pure tabular data (JSON/JSONL/CSV)
    dataRows.push(tableBlocks[0].headers);
    for (const r of tableBlocks[0].rows) dataRows.push(r);
  } else {
    // Mixed Markdown report: preserve sections, bullets, paragraphs AND table rows cleanly
    dataRows.push(["STT", "Mục / Loại", "Nội dung chính", "Chi tiết bổ sung"]);
    let stt = 1;
    let currentSection = "Mở đầu";
    for (const b of blocks) {
      if (b.type === "heading") {
        currentSection = b.text;
        dataRows.push([String(stt++), `Tiêu đề H${b.level}`, b.text, ""]);
      } else if (b.type === "bullet") {
        dataRows.push([String(stt++), currentSection, b.text, "Gạch đầu dòng"]);
      } else if (b.type === "paragraph") {
        dataRows.push([String(stt++), currentSection, b.text, ""]);
      } else if (b.type === "table") {
        dataRows.push([String(stt++), `${currentSection} [Bảng]`, b.headers.join(" | "), "Tiêu đề bảng"]);
        for (const r of b.rows) {
          dataRows.push([String(stt++), currentSection, r[0] || "", r.slice(1).join(" | ")]);
        }
      } else if (b.type === "code") {
        dataRows.push([String(stt++), `${currentSection} [Mã/Log]`, b.text.slice(0, 1500), ""]);
      } else if (b.type === "image") {
        dataRows.push([String(stt++), `${currentSection} [Ảnh thiết kế]`, b.alt, b.src]);
      }
    }
  }

  const sheet1Xml = buildWorksheetXml(metaRows, [32, 68]);
  const sheet2Xml = buildWorksheetXml(dataRows, [10, 28, 62, 48]);

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="2">` +
    `<font><sz val="11"/><name val="Segoe UI"/><color rgb="FF09090B"/></font>` +
    `<font><b/><sz val="11"/><name val="Segoe UI"/><color rgb="FF09090B"/></font>` +
    `</fonts>` +
    `<fills count="3">` +
    `<fill><patternFill patternType="none"/></fill>` +
    `<fill><patternFill patternType="gray125"/></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/><bgColor indexed="64"/></patternFill></fill>` +
    `</fills>` +
    `<borders count="2">` +
    `<border><left/><right/><top/><bottom/><diagonal/></border>` +
    `<border>` +
    `<left style="thin"><color rgb="FFDDE3EC"/></left>` +
    `<right style="thin"><color rgb="FFDDE3EC"/></right>` +
    `<top style="thin"><color rgb="FFDDE3EC"/></top>` +
    `<bottom style="thin"><color rgb="FFDDE3EC"/></bottom>` +
    `</border>` +
    `</borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="3">` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
    `<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>` +
    `</cellXfs>` +
    `</styleSheet>`;

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets>` +
    `<sheet name="ThongTinBaoCao" sheetId="1" r:id="rId1"/>` +
    `<sheet name="NoiDungChiTiet" sheetId="2" r:id="rId2"/>` +
    `</sheets>` +
    `</workbook>`;

  const workbookRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>` +
    `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `</Types>`;

  return createZipBuffer([
    { name: "[Content_Types].xml", data: contentTypesXml },
    { name: "_rels/.rels", data: rootRelsXml },
    { name: "xl/workbook.xml", data: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", data: workbookRelsXml },
    { name: "xl/styles.xml", data: stylesXml },
    { name: "xl/worksheets/sheet1.xml", data: sheet1Xml },
    { name: "xl/worksheets/sheet2.xml", data: sheet2Xml },
  ]);
}

// ============================================================================
// 5. OFFICE DOCS HTML RENDERER (PORTABLE DOCS / GOOGLE DOCS IMPORT / PRINT PDF)
// ============================================================================
const EMBED_IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
};

function resolveEmbeddedBusinessDataImage(imgSrc: string, groupRoot?: string): string {
  if (!groupRoot || !imgSrc || imgSrc.startsWith("data:image/")) return imgSrc;
  let bizRel = "";
  if (imgSrc.startsWith("/api/business-data/raw?")) {
    try {
      const qs = imgSrc.slice(imgSrc.indexOf("?") + 1);
      const p = new URLSearchParams(qs).get("path") || "";
      bizRel = p.replace(/\\/g, "/").replace(/^\/+/, "");
    } catch {
      return imgSrc;
    }
  } else if (/^BUSINESS DATA\/(OUT|IN)\//i.test(imgSrc)) {
    bizRel = imgSrc.replace(/^BUSINESS DATA\//i, "").replace(/\\/g, "/");
  } else if (/^(OUT|IN)\//i.test(imgSrc)) {
    bizRel = imgSrc.replace(/\\/g, "/");
  } else {
    return imgSrc;
  }

  if (!bizRel || bizRel.includes("..")) return imgSrc;
  const ext = path.extname(bizRel).toLowerCase();
  const mime = EMBED_IMAGE_MIME[ext];
  if (!mime) return imgSrc;

  try {
    const bizRoot = path.resolve(groupRoot, "BUSINESS DATA");
    const realBizRoot = fs.realpathSync.native ? fs.realpathSync.native(bizRoot) : fs.realpathSync(bizRoot);
    const candidate = path.resolve(bizRoot, bizRel);
    if (!fs.existsSync(candidate)) return imgSrc;
    const realTarget = fs.realpathSync.native ? fs.realpathSync.native(candidate) : fs.realpathSync(candidate);
    const bNorm = process.platform === "win32" ? realBizRoot.toLowerCase() : realBizRoot;
    const tNorm = process.platform === "win32" ? realTarget.toLowerCase() : realTarget;
    const relCheck = path.relative(bNorm, tNorm);
    if (!relCheck || relCheck.startsWith("..") || path.isAbsolute(relCheck)) return imgSrc;
    const st = fs.statSync(realTarget);
    if (!st.isFile() || st.size <= 0 || st.size > 10 * 1024 * 1024) return imgSrc;
    const b64 = fs.readFileSync(realTarget).toString("base64");
    return `data:${mime};base64,${b64}`;
  } catch {
    return imgSrc;
  }
}

export function renderOfficeDocsBodyHtml(
  ext: string,
  content: string,
  opts?: { embedLocalImages?: boolean; groupRoot?: string }
): string {
  const blocks = parseReportBlocks(ext, content);
  const parts: string[] = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      parts.push("</ul>");
      inList = false;
    }
  };
  const resolveImgSrc = (src: string) =>
    opts?.embedLocalImages && opts?.groupRoot ? resolveEmbeddedBusinessDataImage(src, opts.groupRoot) : src;

  for (let idx = 0; idx < blocks.length; idx++) {
    const b = blocks[idx];
    if (b.type === "bullet") {
      if (!inList) {
        parts.push("<ul>");
        inList = true;
      }
      parts.push(`<li>${escapeHtml(b.text)}</li>`);
      continue;
    }
    closeList();
    if (b.type === "heading") {
      parts.push(`<h${b.level}>${escapeHtml(b.text)}</h${b.level}>`);
    } else if (b.type === "paragraph") {
      parts.push(`<p>${escapeHtml(b.text)}</p>`);
    } else if (b.type === "code") {
      parts.push(`<pre><code>${escapeHtml(b.text)}</code></pre>`);
    } else if (b.type === "image") {
      const imgBatch: Array<{ alt: string; src: string }> = [{ alt: b.alt, src: resolveImgSrc(b.src) }];
      while (idx + 1 < blocks.length && blocks[idx + 1].type === "image") {
        idx++;
        const nextImg = blocks[idx] as Extract<ParsedBlock, { type: "image" }>;
        imgBatch.push({ alt: nextImg.alt, src: resolveImgSrc(nextImg.src) });
      }
      const figs = imgBatch
        .map(
          (im) =>
            `<figure class="office-img-fig"><img src="${escapeHtml(im.src)}" alt="${escapeHtml(im.alt)}" loading="lazy" /><figcaption>${escapeHtml(im.alt)}</figcaption></figure>`
        )
        .join("\n");
      if (imgBatch.length >= 2) {
        parts.push(`<div class="office-img-grid">${figs}</div>`);
      } else {
        parts.push(figs);
      }
    } else if (b.type === "table") {
      const ths = b.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("");
      const trs = b.rows
        .map((r) => `<tr>${b.headers.map((_, ci) => `<td>${escapeHtml(r[ci] ?? "")}</td>`).join("")}</tr>`)
        .join("");
      parts.push(`<div class="table-scroll"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`);
    }
  }
  closeList();
  return parts.join("\n");
}

export function buildStandaloneOfficeDocsHtml(
  input: OfficeExportInput,
  opts?: { embedLocalImages?: boolean; groupRoot?: string }
): string {
  const bodyHtml = renderOfficeDocsBodyHtml(input.ext, input.content, opts);
  const title = input.filename.replace(/\.[^.]+$/, "");
  const encodedPath = encodeURIComponent(input.relative_path);
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} — NextAI Docs</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      overflow-x: hidden;
      font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
      background: #f4f6f9;
      color: #09090b;
      line-height: 1.65;
      font-size: 15px;
    }
    .doc-topbar {
      position: sticky;
      top: 0;
      z-index: 30;
      background: rgba(255, 255, 255, 0.96);
      backdrop-filter: blur(8px);
      border-bottom: 1px solid #e2e8f0;
      padding: 10px 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .doc-topbar-title {
      font-size: 14px;
      font-weight: 700;
      color: #09090b;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: min(620px, 60vw);
    }
    .doc-topbar-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .doc-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      border-radius: 8px;
      border: 1px solid #cbd5e1;
      background: #ffffff;
      color: #09090b;
      font-size: 13px;
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
      transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
    }
    .doc-btn:hover {
      background: #135638;
      color: #ffffff;
      border-color: #135638;
    }
    .page-wrap {
      width: 100%;
      padding: 24px 16px 56px;
      display: flex;
      justify-content: center;
    }
    .sheet {
      width: 100%;
      max-width: 980px;
      margin: 0 auto;
      background: #ffffff;
      border: 1px solid #dde3ec;
      border-radius: 14px;
      padding: 26px 32px;
      box-shadow: 0 4px 22px rgba(15, 23, 42, 0.05);
      overflow-wrap: break-word;
      font-size: 14px;
      line-height: 1.62;
    }
    .brand { color: #64748b; font-size: 11px; font-weight: 600; letter-spacing: 0.03em; text-transform: uppercase; margin-bottom: 4px; }
    h1.doc-title { margin: 0 0 14px; font-size: 15px; font-weight: 600; line-height: 1.4; color: #0f172a; overflow-wrap: anywhere; }
    .meta-table { width: 100%; border-collapse: collapse; margin-bottom: 18px; font-size: 13px; }
    .meta-table th, .meta-table td { border: 1px solid #e2e8f0; padding: 7px 10px; text-align: left; }
    .meta-table th { background: #f8fafc; width: 180px; color: #475569; font-weight: 600; }
    h1, h2, h3, h4 { color: #0f172a; line-height: 1.38; font-weight: 600; }
    .sheet h1:not(.doc-title) { font-size: 16px; margin-top: 18px; margin-bottom: 8px; }
    .sheet h2 { font-size: 14.5px; color: #135638; border-bottom: 1px solid #e2e8f0; padding-bottom: 5px; margin-top: 18px; margin-bottom: 8px; }
    .sheet h3 { font-size: 13.5px; color: #1e293b; margin-top: 14px; margin-bottom: 6px; }
    .sheet h4 { font-size: 13px; color: #334155; margin-top: 10px; margin-bottom: 4px; }
    p { margin: 8px 0; }
    ul { margin: 6px 0 12px 20px; padding: 0; }
    li { margin: 4px 0; }
    .table-scroll { width: 100%; overflow-x: auto; margin: 12px 0; border-radius: 10px; border: 1px solid #e2e8f0; }
    .table-scroll table { margin: 0; border: none; }
    table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 13px; font-variant-numeric: tabular-nums; }
    th, td { border: 1px solid #e2e8f0; padding: 7px 9px; text-align: left; vertical-align: top; }
    th { background: #f8fafc; font-weight: 600; font-size: 12.5px; color: #334155; }
    tr:hover td { background: #fafcff; }
    pre { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px; overflow-x: auto; font-size: 13px; white-space: pre-wrap; word-break: break-word; }
    .office-img-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 14px;
      margin: 14px 0 18px;
    }
    .office-img-grid figure.office-img-fig {
      margin: 0;
      padding: 10px;
    }
    .office-img-grid figure.office-img-fig img {
      max-height: 540px;
    }
    @media (max-width: 680px) {
      .office-img-grid { grid-template-columns: 1fr; }
    }
    figure.office-img-fig {
      margin: 16px auto;
      padding: 12px;
      background: #fafafa;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      text-align: center;
      max-width: 100%;
    }
    figure.office-img-fig img,
    .sheet img {
      display: block;
      margin: 0 auto;
      max-width: 100%;
      width: auto;
      max-height: 74vh;
      height: auto;
      object-fit: contain;
      border-radius: 8px;
      cursor: zoom-in;
      transition: transform 0.16s ease, box-shadow 0.16s ease;
    }
    figure.office-img-fig img:hover,
    .sheet img:hover {
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14);
    }
    figure.office-img-fig figcaption {
      margin-top: 10px;
      font-size: 13px;
      color: #475569;
      font-weight: 500;
    }
    /* Interactive Fullscreen Image Zoom Lightbox */
    .lb-backdrop {
      position: fixed;
      inset: 0;
      z-index: 9999;
      background: rgba(9, 9, 11, 0.9);
      display: none;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
      padding: 16px;
    }
    .lb-backdrop.is-open { display: flex; }
    .lb-bar {
      width: 100%;
      max-width: 1100px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      color: #ffffff;
      font-size: 13.5px;
      flex-wrap: wrap;
    }
    .lb-controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .lb-btn {
      border: 1px solid rgba(255,255,255,0.28);
      background: rgba(255,255,255,0.12);
      color: #ffffff;
      border-radius: 8px;
      padding: 6px 11px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    .lb-btn:hover { background: #135638; border-color: #135638; }
    .lb-stage {
      flex: 1;
      width: 100%;
      overflow: auto;
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 12px 0;
    }
    .lb-stage img {
      max-width: 92vw;
      max-height: 80vh;
      object-fit: contain;
      border-radius: 8px;
      transform-origin: center center;
      transition: transform 0.15s ease;
      cursor: zoom-out;
    }
    @media (max-width: 720px) {
      .sheet { padding: 20px 16px; }
      .meta-table th { width: 130px; }
    }
    @media print {
      .doc-topbar, .lb-backdrop { display: none !important; }
      body { background: #ffffff; }
      .page-wrap { padding: 0; }
      .sheet { border: none; box-shadow: none; padding: 0; max-width: 100%; }
    }
  </style>
</head>
<body>
  <header class="doc-topbar">
    <div class="doc-topbar-title">${escapeHtml(title)}</div>
    <div class="doc-topbar-actions">
      <a class="doc-btn" href="/api/deliverables/export?path=${encodedPath}&format=docx">Tải Word (.docx)</a>
      <a class="doc-btn" href="/api/deliverables/export?path=${encodedPath}&format=xlsx">Tải Excel (.xlsx)</a>
      <button type="button" class="doc-btn" onclick="window.print()">In / Lưu PDF</button>
    </div>
  </header>
  <main class="page-wrap">
    <article class="sheet">
      <div class="brand">Tập đoàn NextAI · Báo cáo chuẩn Văn phòng HTML</div>
      <h1 class="doc-title">${escapeHtml(title)}</h1>
      <table class="meta-table">
        <tr><th>Đơn vị ban hành</th><td>${escapeHtml(input.department_name)} (PHONG-${escapeHtml(input.department_code)})</td></tr>
        <tr><th>Cập nhật lần cuối</th><td>${escapeHtml(input.updated_at)}</td></tr>
        <tr><th>Trạng thái đọc</th><td>${input.is_read ? "Đã đọc" : "Đã mở xem"}</td></tr>
      </table>
      ${bodyHtml}
    </article>
  </main>

  <div class="lb-backdrop" id="docLightbox" role="dialog" aria-modal="true">
    <div class="lb-bar">
      <div id="lbCaption" style="font-weight:600;">Xem ảnh phóng to / thu nhỏ</div>
      <div class="lb-controls">
        <button type="button" class="lb-btn" id="lbPrev">← Ảnh trước</button>
        <button type="button" class="lb-btn" id="lbNext">Ảnh tiếp →</button>
        <button type="button" class="lb-btn" id="lbOut">Thu nhỏ (−)</button>
        <button type="button" class="lb-btn" id="lbReset">Vừa khung (100%)</button>
        <button type="button" class="lb-btn" id="lbIn">Phóng to (+)</button>
        <button type="button" class="lb-btn" id="lbClose">Đóng (Esc)</button>
      </div>
    </div>
    <div class="lb-stage" id="lbStage">
      <img id="lbImg" src="" alt="" />
    </div>
  </div>

  <script>
    (function () {
      var imgs = Array.prototype.slice.call(document.querySelectorAll(".sheet img"));
      if (!imgs.length) return;
      var lb = document.getElementById("docLightbox");
      var lbImg = document.getElementById("lbImg");
      var lbCaption = document.getElementById("lbCaption");
      var idx = 0;
      var zoom = 1;

      function applyZoom() {
        lbImg.style.transform = "scale(" + zoom + ")";
        lbImg.style.cursor = zoom > 1 ? "zoom-out" : "zoom-in";
        document.getElementById("lbReset").textContent = Math.round(zoom * 100) + "%";
      }
      function openAt(i) {
        idx = (i + imgs.length) % imgs.length;
        zoom = 1;
        var el = imgs[idx];
        lbImg.src = el.src;
        lbImg.alt = el.alt || "";
        lbCaption.textContent = (idx + 1) + " / " + imgs.length + " · " + (el.alt || "Ảnh báo cáo");
        applyZoom();
        lb.classList.add("is-open");
      }
      function closeLb() { lb.classList.remove("is-open"); }

      imgs.forEach(function (img, i) {
        img.title = "Bấm để xem phóng to / thu nhỏ (Zoom In / Zoom Out)";
        img.addEventListener("click", function () { openAt(i); });
      });
      document.getElementById("lbPrev").onclick = function () { openAt(idx - 1); };
      document.getElementById("lbNext").onclick = function () { openAt(idx + 1); };
      document.getElementById("lbOut").onclick = function () { zoom = Math.max(0.4, +(zoom - 0.25).toFixed(2)); applyZoom(); };
      document.getElementById("lbIn").onclick = function () { zoom = Math.min(3.5, +(zoom + 0.35).toFixed(2)); applyZoom(); };
      document.getElementById("lbReset").onclick = function () { zoom = 1; applyZoom(); };
      document.getElementById("lbClose").onclick = closeLb;
      lbImg.onclick = function () { zoom = zoom > 1 ? 1 : 1.75; applyZoom(); };
      document.getElementById("lbStage").addEventListener("click", function (e) { if (e.target === this) closeLb(); });
      document.getElementById("lbStage").addEventListener("wheel", function (e) {
        e.preventDefault();
        zoom = e.deltaY < 0 ? Math.min(3.5, +(zoom + 0.2).toFixed(2)) : Math.max(0.4, +(zoom - 0.2).toFixed(2));
        applyZoom();
      }, { passive: false });
      window.addEventListener("keydown", function (e) {
        if (!lb.classList.contains("is-open")) return;
        if (e.key === "Escape") closeLb();
        else if (e.key === "ArrowRight") openAt(idx + 1);
        else if (e.key === "ArrowLeft") openAt(idx - 1);
        else if (e.key === "+" || e.key === "=") { zoom = Math.min(3.5, +(zoom + 0.25).toFixed(2)); applyZoom(); }
        else if (e.key === "-") { zoom = Math.max(0.4, +(zoom - 0.25).toFixed(2)); applyZoom(); }
        else if (e.key === "0") { zoom = 1; applyZoom(); }
      });
    })();
  </script>
</body>
</html>`;
}
