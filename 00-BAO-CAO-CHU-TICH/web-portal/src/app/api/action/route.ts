import { NextResponse } from "next/server";
import { checkChairmanPin, getActivityLogs, getAllAgentsMaster, hrUpdateAgent } from "@/lib/corp-service";
import type { WorkStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const agents = getAllAgentsMaster();
    const logs = getActivityLogs();
    const groups = {
      WORKING: agents.filter((a) => a.work_status === "WORKING"),
      IDLE: agents.filter((a) => a.work_status === "IDLE"),
      ON_BREAK: agents.filter((a) => a.work_status === "ON_BREAK"),
      OFFLINE: agents.filter((a) => a.work_status === "OFFLINE"),
      PAUSED: agents.filter((a) => a.work_status === "PAUSED" || a.status === "PAUSED"),
    };
    return NextResponse.json({
      ok: true,
      summary: {
        total: agents.length,
        working: groups.WORKING.length,
        idle: groups.IDLE.length,
        on_break: groups.ON_BREAK.length,
        offline: groups.OFFLINE.length,
        paused: groups.PAUSED.length,
        resting_total: groups.ON_BREAK.length + groups.OFFLINE.length + groups.PAUSED.length,
      },
      agents,
      logs: logs.slice(0, 60),
    });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json();
    const agentId = body.agent_id;
    const workStatus = body.work_status as WorkStatus;
    if (!agentId || !["WORKING", "IDLE", "ON_BREAK", "OFFLINE", "PAUSED"].includes(workStatus)) {
      return NextResponse.json({ ok: false, error: "Thiếu agent_id hoặc work_status không hợp lệ." }, { status: 400 });
    }
    const defaultTaskMap: Record<WorkStatus, string> = {
      WORKING: body.current_task || "Đang thực thi nhiệm vụ theo chỉ đạo mới nhất",
      IDLE: body.current_task || "Đang chờ đầu việc mới từ Orchestrator",
      ON_BREAK: body.current_task || "Đang nghỉ giữa ca theo điều phối Phòng Nhân sự / Chủ tịch",
      OFFLINE: body.current_task || "Đang ngoại tuyến / tắt ca",
      PAUSED: body.current_task || "Tạm dừng theo lệnh Chủ tịch",
    };
    const updated = await hrUpdateAgent(agentId, {
      work_status: workStatus,
      current_task: defaultTaskMap[workStatus],
      actor: body.actor || "Chủ tịch / Mục Action",
    });
    return NextResponse.json({ ok: true, agent: updated });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
