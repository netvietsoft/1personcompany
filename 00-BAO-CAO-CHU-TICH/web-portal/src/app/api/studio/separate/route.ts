import { NextResponse } from "next/server";
import { startSeparateOutfitJob } from "@/lib/studio-cli-service";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || typeof body.image !== "string") {
      return NextResponse.json(
        { ok: false, error: "Vui lòng gửi ảnh Người Mẫu Gốc hợp lệ để tách trang phục." },
        { status: 400 }
      );
    }

    const res = await startSeparateOutfitJob({
      image: body.image,
      provider_id: typeof body.provider_id === "string" ? body.provider_id : undefined,
      model: typeof body.model === "string" ? body.model : undefined,
    });

    if (!res.ok) {
      return NextResponse.json({ ok: false, error: res.error }, { status: res.statusCode || 400 });
    }

    return NextResponse.json({ ok: true, job: res.job });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
