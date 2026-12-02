import { NextRequest, NextResponse } from "next/server";
import { checkChairmanPin } from "@/lib/corp-service";
import { syncChannelData } from "@/lib/customer-crm-service";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const pin = checkChairmanPin(req.headers);
    if (!pin.ok) {
      return NextResponse.json({ ok: false, error: pin.error || "Yêu cầu xác thực Chủ tịch." }, { status: 401 });
    }
    const body = await req.json().catch(() => ({}));
    const channel = String(body.channel || "all").toLowerCase();
    const validChannels = ["pancake", "viettel_post", "zalo_messenger", "shopee", "tiktok", "zalo", "all"];
    if (!validChannels.includes(channel)) {
      return NextResponse.json({ ok: false, error: `Kênh đồng bộ '${channel}' không hợp lệ.` }, { status: 400 });
    }

    const res = await syncChannelData({
      channel: channel as any,
      days: body.days ? Number(body.days) : 7,
      actor: body.actor || "Chủ tịch Tony Phạm",
      importRows: Array.isArray(body.import_rows) ? body.import_rows : undefined,
    });
    return NextResponse.json(res, { status: res.ok ? 200 : 503 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
