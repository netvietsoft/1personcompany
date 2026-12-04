import { NextResponse } from "next/server";
import { startGenerateConceptsJob } from "@/lib/studio-cli-service";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { ok: false, error: "Dữ liệu yêu cầu chụp Studio không hợp lệ." },
        { status: 400 }
      );
    }

    const newModelImages = Array.isArray(body.newModelImages)
      ? body.newModelImages.filter((x: unknown): x is string => typeof x === "string" && x.trim().length > 0)
      : null;

    const res = await startGenerateConceptsJob({
      originalModelImage: typeof body.originalModelImage === "string" ? body.originalModelImage : null,
      separatedOutfitImage: typeof body.separatedOutfitImage === "string" ? body.separatedOutfitImage : null,
      newModelImage: typeof body.newModelImage === "string" ? body.newModelImage : null,
      newModelImages,
      customizations: body.customizations && typeof body.customizations === "object" ? body.customizations : undefined,
      conceptCount: typeof body.conceptCount === "number" ? body.conceptCount : Number(body.conceptCount) || undefined,
      provider_id: typeof body.provider_id === "string" ? body.provider_id : undefined,
      model: typeof body.model === "string" ? body.model : undefined,
      sessionTitle: typeof body.sessionTitle === "string" ? body.sessionTitle : undefined,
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
