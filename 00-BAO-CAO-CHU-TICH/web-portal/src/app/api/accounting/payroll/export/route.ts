import { NextRequest, NextResponse } from "next/server";
import { buildPayrollExcelWorkbook } from "@/lib/human-payroll-service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const period = req.nextUrl.searchParams.get("period") || undefined;
    const { buffer, filename } = buildPayrollExcelWorkbook(period);
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${encodeURIComponent(filename)}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || "Không xuất được file Excel bảng lương." },
      { status: 500 }
    );
  }
}
