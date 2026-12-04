import { NextResponse } from "next/server";
import { saveStudioAssetToBusinessData } from "@/lib/studio-cli-service";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || typeof body.asset_file !== "string") {
      return NextResponse.json(
        { ok: false, error: "Thiếu đường dẫn ảnh Studio cần lưu vào Kho Doanh Nghiệp." },
        { status: 400 }
      );
    }

    const res = saveStudioAssetToBusinessData({
      assetFile: body.asset_file,
      title: typeof body.title === "string" ? body.title : undefined,
      departmentId: typeof body.department_id === "string" ? body.department_id : undefined,
      copyToDeptSanPham: body.copy_to_dept_san_pham !== false,
    });

    if (!res.ok) {
      return NextResponse.json({ ok: false, error: res.error }, { status: 400 });
    }
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
