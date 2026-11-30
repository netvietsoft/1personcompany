import { NextResponse } from "next/server";
import { getCompletedDeliverablesOverview, readDeliverableFileSafely } from "@/lib/deliverables-service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const fileParam = searchParams.get("file");
    if (fileParam) {
      const fileData = readDeliverableFileSafely(fileParam);
      return NextResponse.json({ ok: true, file: fileData });
    }
    return NextResponse.json({ ok: true, ...getCompletedDeliverablesOverview() });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
