import { NextResponse } from "next/server";
import { cancelStudioJob, getStudioJobStatus, listRecentStudioJobs } from "@/lib/studio-cli-service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const jobId = (url.searchParams.get("job_id") || "").trim();
    if (jobId) {
      const job = getStudioJobStatus(jobId);
      if (!job) {
        return NextResponse.json({ ok: false, error: "Không tìm thấy phiên Studio." }, { status: 404 });
      }
      return NextResponse.json({ ok: true, job });
    }
    return NextResponse.json({ ok: true, jobs: listRecentStudioJobs(20) });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || body.action !== "cancel" || typeof body.job_id !== "string") {
      return NextResponse.json({ ok: false, error: "Hành động không hợp lệ." }, { status: 400 });
    }
    const res = cancelStudioJob(body.job_id.trim());
    return NextResponse.json(res, { status: res.ok ? 200 : 404 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
