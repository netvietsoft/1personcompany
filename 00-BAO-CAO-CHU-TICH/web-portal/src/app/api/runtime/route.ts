import { NextResponse } from "next/server";
import { checkChairmanPin, getSystemControlState } from "@/lib/corp-service";
import {
  claimNextWorkerJob,
  completeWorkerJob,
  enqueueCloudWorkerJob,
  getCompanyRootInfoForWorker,
  getPaseoAgentLogs,
  getRuntimeConfig,
  launchPaseoFullToolAgent,
  probeRuntimeBase,
  runChromeDevToolsAction,
  runLdPlayerAction,
  runPlaywrightChromeCapture,
  saveRuntimeConfig,
  sendPaseoFollowUp,
  stopPaseoAgent,
} from "@/lib/agent-runtime-base";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  // RT-02: Enforce shared auth guard on GET runtime routes as well
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const url = new URL(req.url);
    const mode = url.searchParams.get("mode") || "probe";
    const agentId = url.searchParams.get("agent_id") || "";

    if (mode === "paseo_logs" && agentId) {
      const logs = await getPaseoAgentLogs(agentId);
      return NextResponse.json(logs);
    }
    if (mode === "config") {
      return NextResponse.json({ ok: true, config: getRuntimeConfig(), worker_info: getCompanyRootInfoForWorker() });
    }

    const data = await probeRuntimeBase();
    return NextResponse.json({ ...data, worker_info: getCompanyRootInfoForWorker() });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || "Lỗi kiểm tra Runtime Base" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json();
    const action = String(body.action || "").toUpperCase();

    // RT-02: Actions ALLOWED even during Emergency Stop (stop/cancel/complete-reporting/config)
    if (action === "PASEO_STOP") {
      const agentId = String(body.agent_id || "").trim();
      if (!agentId) return NextResponse.json({ ok: false, error: "Thiếu agent_id." }, { status: 400 });
      const res = await stopPaseoAgent(agentId);
      return NextResponse.json(res, { status: res.ok ? 200 : 502 });
    }

    if (action === "WORKER_COMPLETE_JOB") {
      const job = completeWorkerJob(
        String(body.job_id || ""),
        String(body.worker_name || "WIN-WORKER"),
        Boolean(body.ok),
        body.result
      );
      return NextResponse.json({ ok: true, job });
    }

    if (action === "UPDATE_CONFIG") {
      const saved = saveRuntimeConfig(body.config || {});
      return NextResponse.json({ ok: true, config: saved, message: "Đã lưu cấu hình Runtime Base (Paseo · Chrome · Playwright · LDPlayer)." });
    }

    // RT-02: Emergency Stop guard blocks ALL new claims, launches, sends, and side-effect actions!
    const sys = getSystemControlState();
    if (sys.emergency_stop) {
      return NextResponse.json({ ok: false, error: `Hệ thống đang Dừng khẩn: ${sys.reason}`, code: "EMERGENCY_STOP_ACTIVE" }, { status: 423 });
    }

    if (action === "WORKER_CLAIM_NEXT") {
      const job = claimNextWorkerJob(String(body.worker_name || "WIN-WORKER"));
      return NextResponse.json({ ok: true, job });
    }

    if (action === "PASEO_RUN") {
      const prompt = String(body.prompt || "").trim();
      if (!prompt) return NextResponse.json({ ok: false, error: "Vui lòng nhập lệnh cho Paseo Full-Tool Agent." }, { status: 400 });
      const res = await launchPaseoFullToolAgent({
        title: String(body.title || prompt.slice(0, 70)),
        prompt,
        department_id: String(body.department_id || "orch-ceo"),
        task_id: body.task_id ? String(body.task_id) : undefined,
        provider: body.provider ? String(body.provider) : undefined,
        mode: body.mode ? String(body.mode) : undefined,
        image_relative_paths: Array.isArray(body.image_relative_paths) ? body.image_relative_paths : [],
        wait_for_completion: Boolean(body.wait_for_completion),
      });
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    if (action === "PASEO_SEND") {
      const agentId = String(body.agent_id || "").trim();
      const prompt = String(body.prompt || "").trim();
      if (!agentId || !prompt) return NextResponse.json({ ok: false, error: "Thiếu agent_id hoặc nội dung lệnh tiếp." }, { status: 400 });
      const res = await sendPaseoFollowUp(agentId, prompt);
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    if (action === "PLAYWRIGHT_OPEN") {
      const targetUrl = String(body.url || "").trim();
      if (!targetUrl) return NextResponse.json({ ok: false, error: "Vui lòng nhập URL cần mở bằng Playwright Chrome." }, { status: 400 });
      const res = await runPlaywrightChromeCapture({
        url: targetUrl,
        department_id: String(body.department_id || "chu-tich"),
        headless: body.headless === true,
        wait_ms: Number(body.wait_ms || 1800),
      });
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    if (action === "DEVTOOLS_ACTION") {
      const dtAction = String(body.devtools_action || "list-pages") as "list-pages" | "open" | "snapshot";
      const res = await runChromeDevToolsAction({
        action: dtAction,
        url: body.url ? String(body.url) : undefined,
        page: body.page ? String(body.page) : undefined,
        department_id: String(body.department_id || "chu-tich"),
      });
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    if (action === "LDPLAYER_ACTION") {
      const ldAction = String(body.ld_action || "list") as "list" | "launch" | "quit" | "screenshot" | "open-app" | "tap";
      const res = await runLdPlayerAction({
        action: ldAction,
        index: body.index !== undefined && body.index !== "" ? Number(body.index) : undefined,
        serial: body.serial ? String(body.serial) : undefined,
        packageName: body.package_name ? String(body.package_name) : undefined,
        x: body.x !== undefined ? Number(body.x) : undefined,
        y: body.y !== undefined ? Number(body.y) : undefined,
        department_id: String(body.department_id || "chu-tich"),
      });
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    if (action === "ENQUEUE_CLOUD_WORKER") {
      const job = enqueueCloudWorkerJob({
        kind: (body.kind || "playwright_open") as any,
        title: String(body.title || "Cloud-to-Local Job"),
        department_id: String(body.department_id || "chu-tich"),
        job_params: body.job_params || {},
      });
      return NextResponse.json({ ok: true, job, message: `Đã đẩy ${job.job_id} vào hàng đợi Cloud-to-Local Windows Worker.` });
    }

    return NextResponse.json({ ok: false, error: `Hành động Runtime không hỗ trợ: ${action}` }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || "Lỗi thực thi Runtime Base" }, { status: 400 });
  }
}
