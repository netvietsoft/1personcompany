import { NextRequest } from "next/server";
import { exportCustomersCsv, type CustomerHubView } from "@/lib/customer-crm-service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const csv = await exportCustomersCsv({
      view: (sp.get("view") || "overview") as CustomerHubView,
      search: sp.get("search") || undefined,
      channel: sp.get("channel") || undefined,
      rank: sp.get("rank") || undefined,
      province: sp.get("province") || undefined,
    });
    const stamp = new Date().toISOString().slice(0, 10);
    return new Response(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="DataKhachHang_CRM_${stamp}.csv"`,
      },
    });
  } catch (err) {
    return new Response(err instanceof Error ? err.message : String(err), { status: 500 });
  }
}
