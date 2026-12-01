import { NextResponse } from "next/server";
import { readBusinessFileContent } from "@/lib/business-data-service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const targetPath = url.searchParams.get("path") || "";
    if (!targetPath) {
      return NextResponse.json({ ok: false, error: "Thiếu tham số path." }, { status: 400 });
    }
    const file = readBusinessFileContent(targetPath);
    return NextResponse.json({ ok: true, file });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
