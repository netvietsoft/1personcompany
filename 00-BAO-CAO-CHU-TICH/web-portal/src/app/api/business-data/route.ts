import { NextResponse } from "next/server";
import { checkChairmanPin, getSystemControlState } from "@/lib/corp-service";
import {
  assignBusinessInForAnalysis,
  getBusinessDataOverview,
  publishReportToBusinessOut,
  saveBusinessDataFile,
  type BusinessDataZone,
} from "@/lib/business-data-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ ok: true, ...getBusinessDataOverview() });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const contentType = (req.headers.get("content-type") || "").toLowerCase();

    // 1. Multipart file upload directly to BUSINESS DATA/IN or BUSINESS DATA/OUT
    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      const zoneRaw = String(form.get("zone") || "IN").toUpperCase();
      const zone: BusinessDataZone = zoneRaw === "OUT" ? "OUT" : "IN";
      const subfolder = String(form.get("subfolder") || "");

      if (!file || !(file instanceof File)) {
        return NextResponse.json({ ok: false, error: "Vui lòng chọn tệp dữ liệu cần tải lên." }, { status: 400 });
      }
      const arrayBuf = await file.arrayBuffer();
      const saved = saveBusinessDataFile({
        zone,
        filename: file.name,
        buffer: Buffer.from(arrayBuf),
        subfolder,
      });
      return NextResponse.json({
        ok: true,
        file: saved,
        message: `Đã lưu '${saved.filename}' vào ${saved.relative_path}.`,
      });
    }

    // 2. JSON Actions
    const body = await req.json();
    const action = String(body.action || "").toUpperCase();

    if (action === "CREATE_TEXT_DATA") {
      const zone: BusinessDataZone = String(body.zone || "IN").toUpperCase() === "OUT" ? "OUT" : "IN";
      const filename = String(body.filename || "").trim();
      const content = String(body.content || "");
      const subfolder = String(body.subfolder || "").trim();
      if (!filename) {
        return NextResponse.json({ ok: false, error: "Vui lòng nhập tên tệp (VD: doanh_thu_2026.csv)." }, { status: 400 });
      }
      const saved = saveBusinessDataFile({
        zone,
        filename,
        buffer: Buffer.from(content, "utf-8"),
        subfolder,
      });
      return NextResponse.json({
        ok: true,
        file: saved,
        message: `Đã tạo tệp dữ liệu '${saved.filename}' trong BUSINESS DATA/${zone}.`,
      });
    }

    if (action === "PUBLISH_TO_OUT") {
      const sourceRel = String(body.source_relative_path || "").trim();
      const subfolder = String(body.subfolder || "").trim();
      if (!sourceRel) {
        return NextResponse.json({ ok: false, error: "Vui lòng chọn báo cáo/sản phẩm cần đưa vào BUSINESS DATA/OUT." }, { status: 400 });
      }
      const published = publishReportToBusinessOut(sourceRel, subfolder);
      return NextResponse.json({
        ok: true,
        file: published,
        message: `Đã xuất bản '${published.filename}' vào BUSINESS DATA/OUT (${published.relative_path}).`,
      });
    }

    if (action === "ASSIGN_IN_ANALYSIS") {
      const ctrl = getSystemControlState();
      if (ctrl.emergency_stop) {
        return NextResponse.json(
          { ok: false, error: `Hệ thống đang bật Dừng khẩn (${ctrl.reason || "Global Kill-Switch"}).` },
          { status: 423 }
        );
      }
      const rel = String(body.relative_path || "").trim();
      const deptId = String(body.department_id || "orch-ceo").trim();
      const assignment = await assignBusinessInForAnalysis({
        relative_path: rel,
        department_id: deptId,
        instruction: String(body.instruction || ""),
        priority: body.priority || "HIGH",
        deadline: body.deadline || "2026-12-20",
      });
      return NextResponse.json({
        ok: true,
        assignment,
        message: `Đã giao ${assignment.assignment_id} cho ${assignment.department_name} phân tích dữ liệu từ ${rel} và xuất kết quả sang BUSINESS DATA/OUT.`,
      });
    }

    return NextResponse.json({ ok: false, error: `Hành động không hỗ trợ: ${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
