import { NextRequest, NextResponse } from "next/server";
import { getCustomerHubData, type CustomerHubView } from "@/lib/customer-crm-service";

export const dynamic = "force-dynamic";

const ALLOWED_VIEWS = new Set<CustomerHubView>([
  "overview",
  "pancake",
  "viettel_post",
  "zalo_messenger",
  "shopee_tiktok",
  "sync_channels",
]);

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const rawView = (sp.get("view") || "overview") as CustomerHubView;
    const view: CustomerHubView = ALLOWED_VIEWS.has(rawView) ? rawView : "overview";

    const data = await getCustomerHubData({
      view,
      search: sp.get("search") || undefined,
      channel: sp.get("channel") || undefined,
      rank: sp.get("rank") || undefined,
      province: sp.get("province") || undefined,
      vtpGroup: sp.get("vtp_group") || undefined,
      page: sp.get("page") ? Number(sp.get("page")) : 1,
      pageSize: sp.get("page_size") ? Number(sp.get("page_size")) : 40,
    });

    return NextResponse.json(data, { status: data.ok ? 200 : 503 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
