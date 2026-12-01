import { NextResponse } from "next/server";
import { checkChairmanPin, getSystemControlState } from "@/lib/corp-service";
import {
  assignBusinessInForAnalysis,
  createBusinessFolder,
  deleteBusinessEntry,
  getBusinessDataOverview,
  moveBusinessEntry,
  publishReportToBusinessOut,
  renameBusinessEntry,
  saveBusinessDataFile,
  syncDataSourcesToBusinessIn,
  updateBusinessFileContent,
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

    // 1. Multipart single or multi-file upload to ANY folder inside BUSINESS DATA/IN or OUT
    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const explorerFolder = String(form.get("explorer_folder") || "").trim().replace(/\\/g, "/");
      let zone: BusinessDataZone = String(form.get("zone") || "IN").toUpperCase() === "OUT" ? "OUT" : "IN";
      let subfolder = String(form.get("subfolder") || "").trim();

      if (explorerFolder) {
        if (explorerFolder.startsWith("OUT/") || explorerFolder === "OUT") {
          zone = "OUT";
          subfolder = explorerFolder === "OUT" ? "" : explorerFolder.slice(4);
        } else if (explorerFolder.startsWith("IN/") || explorerFolder === "IN") {
          zone = "IN";
          subfolder = explorerFolder === "IN" ? "" : explorerFolder.slice(3);
        } else {
          subfolder = explorerFolder;
        }
      }

      const rawFiles = [
        ...form.getAll("files"),
        ...form.getAll("file"),
      ].filter((x): x is File => typeof x !== "string" && x.size > 0);

      if (rawFiles.length === 0) {
        return NextResponse.json({ ok: false, error: "Vui lòng chọn ít nhất 1 tệp hoặc ảnh để tải lên." }, { status: 400 });
      }

      const savedList = [];
      for (const f of rawFiles.slice(0, 20)) {
        const arrayBuf = await f.arrayBuffer();
        const saved = saveBusinessDataFile({
          zone,
          filename: f.name,
          buffer: Buffer.from(arrayBuf),
          subfolder,
        });
        savedList.push(saved);
      }

      return NextResponse.json({
        ok: true,
        file: savedList[0],
        files: savedList,
        message:
          savedList.length === 1
            ? `Đã lưu '${savedList[0].filename}' vào ${savedList[0].relative_path}.`
            : `Đã tải lên ${savedList.length} tệp vào BUSINESS DATA/${zone}${subfolder ? `/${subfolder}` : ""}.`,
      });
    }

    // 2. JSON Actions
    const body = await req.json();
    const action = String(body.action || "").toUpperCase();

    if (action === "CREATE_FOLDER") {
      const parentPath = String(body.parent_path || "IN/chung").trim();
      const folderName = String(body.folder_name || "").trim();
      if (!folderName) {
        return NextResponse.json({ ok: false, error: "Vui lòng nhập tên thư mục mới." }, { status: 400 });
      }
      const created = createBusinessFolder(parentPath, folderName);
      return NextResponse.json({
        ok: true,
        folder: created,
        message: `Đã tạo thư mục '${created.relative_path}'.`,
      });
    }

    if (action === "CREATE_TEXT_DATA") {
      const explorerFolder = String(body.explorer_folder || "").trim().replace(/\\/g, "/");
      let zone: BusinessDataZone = String(body.zone || "IN").toUpperCase() === "OUT" ? "OUT" : "IN";
      let subfolder = String(body.subfolder || "").trim();
      if (explorerFolder) {
        if (explorerFolder === "OUT" || explorerFolder.startsWith("OUT/")) {
          zone = "OUT";
          subfolder = explorerFolder === "OUT" ? "" : explorerFolder.slice(4);
        } else if (explorerFolder === "IN" || explorerFolder.startsWith("IN/")) {
          zone = "IN";
          subfolder = explorerFolder === "IN" ? "" : explorerFolder.slice(3);
        }
      }
      const filename = String(body.filename || "").trim();
      const content = String(body.content || "");
      if (!filename) {
        return NextResponse.json({ ok: false, error: "Vui lòng nhập tên tệp (VD: ghi_chu.md, bang_gia.csv)." }, { status: 400 });
      }
      const saved = saveBusinessDataFile({
        zone,
        filename,
        buffer: Buffer.from(content, "utf-8"),
        subfolder,
        overwrite: Boolean(body.overwrite),
      });
      return NextResponse.json({
        ok: true,
        file: saved,
        message: `Đã tạo tệp '${saved.filename}' tại ${saved.relative_path}.`,
      });
    }

    if (action === "SYNC_DATA_SOURCES") {
      const synced = syncDataSourcesToBusinessIn();
      return NextResponse.json({
        ok: true,
        ...synced,
        message: `Đã đồng bộ ${synced.synced_files.length} nguồn Data Sync vào BUSINESS DATA/IN/data-sync/.`,
      });
    }

    if (action === "PUBLISH_TO_OUT") {
      const sourceRel = String(body.source_relative_path || "").trim();
      const subfolder = String(body.subfolder || "chu-tich").trim();
      if (!sourceRel) {
        return NextResponse.json({ ok: false, error: "Vui lòng chọn báo cáo/sản phẩm cần đưa vào BUSINESS DATA/OUT." }, { status: 400 });
      }
      const published = publishReportToBusinessOut(sourceRel, subfolder);
      return NextResponse.json({
        ok: true,
        file: published,
        message: `Đã xuất bản '${published.filename}' vào ${published.relative_path}.`,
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
        message: `Đã giao ${assignment.assignment_id} cho ${assignment.department_name} phân tích dữ liệu từ ${rel}.`,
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

export async function PATCH(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json();
    const action = String(body.action || "").toUpperCase();
    const targetPath = String(body.path || "").trim();
    if (!targetPath) {
      return NextResponse.json({ ok: false, error: "Thiếu đường dẫn tệp/thư mục (path)." }, { status: 400 });
    }

    if (action === "EDIT_CONTENT") {
      const updated = updateBusinessFileContent(targetPath, String(body.content ?? ""));
      return NextResponse.json({
        ok: true,
        file: updated,
        message: `Đã lưu nội dung mới cho '${updated.relative_path}'.`,
      });
    }

    if (action === "RENAME") {
      const newName = String(body.new_name || "").trim();
      if (!newName) {
        return NextResponse.json({ ok: false, error: "Vui lòng nhập tên mới." }, { status: 400 });
      }
      const renamed = renameBusinessEntry(targetPath, newName);
      return NextResponse.json({
        ok: true,
        ...renamed,
        message: `Đã đổi tên thành '${renamed.relative_path}'.`,
      });
    }

    if (action === "MOVE") {
      const targetFolder = String(body.target_folder || "").trim();
      if (!targetFolder) {
        return NextResponse.json({ ok: false, error: "Vui lòng chọn thư mục đích." }, { status: 400 });
      }
      const moved = moveBusinessEntry(targetPath, targetFolder);
      return NextResponse.json({
        ok: true,
        ...moved,
        message: `Đã di chuyển tới '${moved.relative_path}'.`,
      });
    }

    return NextResponse.json({ ok: false, error: `Hành động PATCH không hỗ trợ: ${action}` }, { status: 400 });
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
    let targetPath = url.searchParams.get("path") || "";
    if (!targetPath) {
      try {
        const body = await req.json();
        targetPath = String(body.path || "").trim();
      } catch {}
    }
    if (!targetPath) {
      return NextResponse.json({ ok: false, error: "Thiếu đường dẫn tệp/thư mục cần xóa." }, { status: 400 });
    }
    const deleted = deleteBusinessEntry(targetPath);
    return NextResponse.json({
      ok: true,
      ...deleted,
      message: `Đã xóa ${deleted.was_directory ? "thư mục" : "tệp"} 'BUSINESS DATA/${deleted.deleted_path}'.`,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
