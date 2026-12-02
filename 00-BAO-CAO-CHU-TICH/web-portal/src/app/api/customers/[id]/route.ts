import { NextRequest, NextResponse } from "next/server";
import { getCustomer360Profile } from "@/lib/customer-crm-service";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const profile = await getCustomer360Profile(id);
    if (!profile) {
      return NextResponse.json({ ok: false, error: "Không tìm thấy hồ sơ khách hàng." }, { status: 404 });
    }
    return NextResponse.json({ ok: true, ...profile });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
