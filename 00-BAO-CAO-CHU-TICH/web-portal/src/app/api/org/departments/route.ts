import { NextResponse } from "next/server";
import { checkChairmanPin } from "@/lib/corp-service";
import {
  createOfficeDepartment,
  deleteOfficeDepartment,
  listOfficeDepartmentsWithStaff,
  updateOfficeDepartment,
} from "@/lib/org-management-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ ok: true, ...listOfficeDepartmentsWithStaff() });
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
    const body = await req.json();
    const action = String(body.action || "CREATE").toUpperCase();

    if (action === "CREATE") {
      const result = await createOfficeDepartment(body.department || body);
      return NextResponse.json({ ok: true, ...result });
    }

    if (action === "UPDATE") {
      const deptId = String(body.department_id || body.id || body.department?.id || "").trim();
      if (!deptId) {
        return NextResponse.json({ ok: false, error: "Thiếu mã phòng ban cần cập nhật." }, { status: 400 });
      }
      const result = await updateOfficeDepartment(deptId, body.department || body);
      return NextResponse.json({ ok: true, ...result });
    }

    if (action === "DELETE") {
      const deptId = String(body.department_id || body.id || "").trim();
      if (!deptId) {
        return NextResponse.json({ ok: false, error: "Thiếu mã phòng ban cần xóa." }, { status: 400 });
      }
      const result = await deleteOfficeDepartment(deptId);
      return NextResponse.json({ ok: true, ...result });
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
    let deptId = (url.searchParams.get("id") || url.searchParams.get("department_id") || "").trim();
    if (!deptId) {
      try {
        const body = await req.json();
        deptId = String(body.department_id || body.id || "").trim();
      } catch {}
    }
    if (!deptId) {
      return NextResponse.json({ ok: false, error: "Thiếu mã phòng ban cần xóa." }, { status: 400 });
    }
    const result = await deleteOfficeDepartment(deptId);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
