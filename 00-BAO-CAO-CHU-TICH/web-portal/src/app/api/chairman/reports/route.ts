import { NextResponse } from "next/server";
import { getChairmanExecutiveReportsHub, getDepartmentEmployeeReports } from "@/lib/chairman-reports-service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const deptId = url.searchParams.get("department_id");
    if (deptId) {
      const deptBundle = getDepartmentEmployeeReports(deptId);
      return NextResponse.json({ ok: true, department_reports: deptBundle });
    }
    const hub = getChairmanExecutiveReportsHub();
    return NextResponse.json({ ok: true, data: hub });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || "Lỗi tải báo cáo trình Chủ tịch" }, { status: 500 });
  }
}
