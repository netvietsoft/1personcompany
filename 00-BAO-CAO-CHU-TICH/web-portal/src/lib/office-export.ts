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
  return line
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .trim();
}

function isMdTableDivider(line: string): boolean {
  const t = line.trim();
  return /^\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/.test(t);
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

    // Standalone Markdown image: ![alt](url)
    const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      const src = imgMatch[2].trim();
      if (src.startsWith("/api/") || src.startsWith("https://") || src.startsWith("http://")) {
        blocks.push({ type: "image", alt: imgMatch[1].trim() || "Hình ảnh báo cáo", src });
        i++;
        continue;
      }
    }

    // Headings
    const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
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
export function renderOfficeDocsBodyHtml(ext: string, content: string): string {
  const blocks = parseReportBlocks(ext, content);
  const parts: string[] = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      parts.push("</ul>");
      inList = false;
    }
  };

  for (const b of blocks) {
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
      parts.push(
        `<figure class="office-img-fig"><img src="${escapeHtml(b.src)}" alt="${escapeHtml(b.alt)}" loading="lazy" /><figcaption>${escapeHtml(b.alt)}</figcaption></figure>`
      );
    } else if (b.type === "table") {
      const ths = b.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("");
      const trs = b.rows
        .map((r) => `<tr>${b.headers.map((_, idx) => `<td>${escapeHtml(r[idx] ?? "")}</td>`).join("")}</tr>`)
        .join("");
      parts.push(`<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`);
    }
  }
  closeList();
  return parts.join("\n");
}

export function buildStandaloneOfficeDocsHtml(input: OfficeExportInput): string {
  const bodyHtml = renderOfficeDocsBodyHtml(input.ext, input.content);
  const title = input.filename.replace(/\.[^.]+$/, "");
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} — NextAI Docs</title>
  <style>
    body { font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, system-ui, sans-serif; background: #f4f6f9; color: #09090b; margin: 0; padding: 28px 16px; line-height: 1.65; }
    .sheet { max-width: 860px; margin: 0 auto; background: #ffffff; border: 1px solid #dde3ec; border-radius: 14px; padding: 38px 42px; box-shadow: 0 4px 20px rgba(15, 23, 42, 0.06); }
    .brand { color: #0066cc; font-size: 12px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; margin-bottom: 6px; }
    h1.doc-title { margin: 0 0 16px; font-size: 26px; line-height: 1.25; color: #09090b; }
    .meta-table { width: 100%; border-collapse: collapse; margin-bottom: 24px; font-size: 13px; }
    .meta-table th, .meta-table td { border: 1px solid #dde3ec; padding: 8px 12px; text-align: left; }
    .meta-table th { background: #f8fafc; width: 220px; color: #27303f; }
    h1, h2, h3 { color: #09090b; margin-top: 22px; margin-bottom: 8px; }
    h2 { font-size: 18px; color: #0066cc; border-bottom: 1px solid #eef2f7; padding-bottom: 6px; }
    h3 { font-size: 15px; }
    p { margin: 8px 0; }
    ul { margin: 8px 0 12px 20px; padding: 0; }
    li { margin: 4px 0; }
    table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 13.5px; }
    th, td { border: 1px solid #dde3ec; padding: 8px 10px; text-align: left; vertical-align: top; }
    th { background: #f1f5f9; font-weight: 700; }
    pre { background: #f8fafc; border: 1px solid #dde3ec; border-radius: 8px; padding: 12px; overflow-x: auto; font-size: 12.5px; }
    @media print { body { background: #ffffff; padding: 0; } .sheet { border: none; box-shadow: none; padding: 0; } }
  </style>
</head>
<body>
  <article class="sheet">
    <div class="brand">Tập đoàn NextAI · Hệ điều hành Công ty 1 Người</div>
    <h1 class="doc-title">${escapeHtml(title)}</h1>
    <table class="meta-table">
      <tr><th>Đơn vị ban hành</th><td>${escapeHtml(input.department_name)} (PHONG-${escapeHtml(input.department_code)})</td></tr>
      <tr><th>Đường dẫn lưu trữ</th><td>${escapeHtml(input.relative_path)}</td></tr>
      <tr><th>Cập nhật lần cuối</th><td>${escapeHtml(input.updated_at)}</td></tr>
      <tr><th>Trạng thái đọc</th><td>${input.is_read ? "Đã đọc" : "Chưa đọc (Mới)"}</td></tr>
      <tr><th>URL chuẩn SEO</th><td><a href="${escapeHtml(input.seo_url)}">${escapeHtml(input.seo_url)}</a></td></tr>
    </table>
    ${bodyHtml}
  </article>
</body>
</html>`;
}
