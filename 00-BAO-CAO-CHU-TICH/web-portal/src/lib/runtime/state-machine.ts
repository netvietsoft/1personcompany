/**
 * NextAI Runtime State Machine & Compatibility Projection (Section 6.1)
 * Pure deterministic reducer — ZERO fake progress percentages, ZERO optimistic STOPPED/COMPLETED.
 */

import type { AcceptanceState, ObservationState, RunState } from "./contracts";

const ALLOWED_RUN_TRANSITIONS: Record<RunState, RunState[]> = {
  QUEUED: ["STARTING", "CANCEL_REQUESTED", "CANCELLED", "FAILED"],
  STARTING: ["RUNNING", "RECONCILING", "CANCEL_REQUESTED", "FAILED", "CANCELLED"],
  RUNNING: ["SUCCEEDED", "FAILED", "WAITING_PERMISSION", "CANCEL_REQUESTED", "RECONCILING"],
  WAITING_PERMISSION: ["RUNNING", "CANCEL_REQUESTED", "RECONCILING", "FAILED"],
  CANCEL_REQUESTED: ["CANCELLED", "SUCCEEDED", "FAILED", "RECONCILING"],
  RECONCILING: ["RUNNING", "WAITING_PERMISSION", "SUCCEEDED", "FAILED", "CANCELLED", "CANCEL_REQUESTED"],
  SUCCEEDED: [], // Terminal technical outcome (acceptance can still be PENDING -> PASSED / FAILED / SUPERSEDED)
  FAILED: [],
  CANCELLED: [],
};

export function isTerminalRunState(state: RunState): boolean {
  return state === "SUCCEEDED" || state === "FAILED" || state === "CANCELLED";
}

export function canTransitionRunState(from: RunState, to: RunState): boolean {
  if (from === to) return true;
  return (ALLOWED_RUN_TRANSITIONS[from] || []).includes(to);
}

export function assertRunTransition(from: RunState, to: RunState): void {
  if (!canTransitionRunState(from, to)) {
    throw new Error(`Invalid runtime state transition: ${from} -> ${to}`);
  }
}

export function canTransitionAcceptance(from: AcceptanceState, to: AcceptanceState): boolean {
  if (from === to) return true;
  if (from === "NOT_READY") return to === "PENDING" || to === "FAILED" || to === "SUPERSEDED";
  if (from === "PENDING") return to === "PASSED" || to === "FAILED" || to === "SUPERSEDED";
  if (from === "PASSED") return to === "SUPERSEDED" || to === "PENDING"; // e.g., timeline rewind invalidates prior acceptance
  if (from === "FAILED") return to === "SUPERSEDED" || to === "PENDING";
  return false;
}

/**
 * Compatibility projection table (Section 6.1):
 * Maps new RunState + AcceptanceState + ObservationState to existing Portal AgentTaskStatus / ExecutionStage
 * WITHOUT fabricating fake progress percentages!
 */
export function projectRunToLegacyTaskView(params: {
  run_state: RunState;
  acceptance_state: AcceptanceState;
  observation_state: ObservationState;
  projection_applied?: boolean;
  overdue?: boolean;
}): {
  legacy_status: "TODO" | "IN_PROGRESS" | "COMPLETED" | "AGENT_ERROR" | "DELAYED";
  legacy_stage: "QUEUED" | "RUNNING" | "BLOCKED_CAPABILITY" | "SUCCEEDED" | "FAILED" | "CANCELLED";
  ui_label: string;
  progress_pct: number | null; // null = unmeasured (UI renders phase + elapsed time, NEVER fake 65%!)
} {
  const { run_state, acceptance_state, observation_state, projection_applied, overdue } = params;

  if (run_state === "QUEUED" || run_state === "STARTING") {
    return {
      legacy_status: run_state === "QUEUED" ? "TODO" : "IN_PROGRESS",
      legacy_stage: "QUEUED",
      ui_label: run_state === "QUEUED" ? "Chờ chạy" : "Đang chuẩn bị",
      progress_pct: null,
    };
  }

  if (run_state === "WAITING_PERMISSION") {
    return {
      legacy_status: "IN_PROGRESS",
      legacy_stage: "BLOCKED_CAPABILITY",
      ui_label: "Chờ duyệt quyền (permission_required)",
      progress_pct: null,
    };
  }

  if (run_state === "CANCEL_REQUESTED") {
    return {
      legacy_status: "IN_PROGRESS",
      legacy_stage: "RUNNING",
      ui_label: "Đang yêu cầu dừng",
      progress_pct: null,
    };
  }

  if (run_state === "RECONCILING" || (run_state === "RUNNING" && observation_state !== "FRESH")) {
    return {
      legacy_status: overdue ? "DELAYED" : "IN_PROGRESS",
      legacy_stage: "RUNNING",
      ui_label: observation_state === "DISCONNECTED" ? "Mất kết nối — Đang đối soát" : "Đang đối soát",
      progress_pct: null,
    };
  }

  if (run_state === "RUNNING") {
    return {
      legacy_status: "IN_PROGRESS",
      legacy_stage: "RUNNING",
      ui_label: "Đang chạy thực tế",
      progress_pct: null,
    };
  }

  if (run_state === "SUCCEEDED") {
    if (acceptance_state === "PASSED" && projection_applied) {
      return {
        legacy_status: "COMPLETED",
        legacy_stage: "SUCCEEDED",
        ui_label: "Đã nghiệm thu & hoàn thành",
        progress_pct: 100,
      };
    }
    if (acceptance_state === "PASSED") {
      return {
        legacy_status: "IN_PROGRESS",
        legacy_stage: "SUCCEEDED",
        ui_label: "Đã nghiệm thu, chờ đồng bộ",
        progress_pct: null,
      };
    }
    if (acceptance_state === "FAILED") {
      return {
        legacy_status: "AGENT_ERROR",
        legacy_stage: "FAILED",
        ui_label: "Nghiệm thu không đạt",
        progress_pct: null,
      };
    }
    if (acceptance_state === "SUPERSEDED") {
      return {
        legacy_status: "IN_PROGRESS",
        legacy_stage: "SUCCEEDED",
        ui_label: "Đã thay thế bởi lượt mới (Superseded)",
        progress_pct: null,
      };
    }
    return {
      legacy_status: "IN_PROGRESS",
      legacy_stage: "SUCCEEDED",
      ui_label: "Xong kỹ thuật — Chờ nghiệm thu",
      progress_pct: null,
    };
  }

  if (run_state === "CANCELLED") {
    return {
      legacy_status: "TODO",
      legacy_stage: "CANCELLED",
      ui_label: "Đã xác nhận hủy",
      progress_pct: null,
    };
  }

  return {
    legacy_status: "AGENT_ERROR",
    legacy_stage: "FAILED",
    ui_label: "Thất bại kỹ thuật",
    progress_pct: null,
  };
}

export function toLegacyCompatibleRunView(run: {
  run_state: RunState;
  acceptance_state: AcceptanceState;
  observation_state: ObservationState;
  deadline?: string | null;
}) {
  const overdue = Boolean(run.deadline && Date.parse(run.deadline) < Date.now());
  return projectRunToLegacyTaskView({
    run_state: run.run_state,
    acceptance_state: run.acceptance_state,
    observation_state: run.observation_state,
    projection_applied: run.acceptance_state === "PASSED",
    overdue,
  });
}
