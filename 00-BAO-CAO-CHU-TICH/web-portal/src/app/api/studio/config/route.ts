import { NextResponse } from "next/server";
import { getStudioCliStatus, listRecentStudioJobs, readHistoryStore } from "@/lib/studio-cli-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const status = await getStudioCliStatus();
    const history = readHistoryStore();
    const recentJobs = listRecentStudioJobs(10);
    return NextResponse.json({
      ok: true,
      ...status,
      history_count: history.length,
      recent_jobs: recentJobs,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
