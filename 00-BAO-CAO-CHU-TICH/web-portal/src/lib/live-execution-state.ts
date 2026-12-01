/**
 * Unified Live Execution State Registry (Single Source of Truth across ALL Next.js route chunks via globalThis).
 * Ensures 100% consistency between:
 *  - Sổ bộ nhân sự AI (/phong-nhan-su)
 *  - Hoạt động nhân sự Action (/hoat-dong-nhan-su-action)
 *  - Bảng phân công từng Agent (/giao-viec-tien-do)
 *
 * RULE (ERR-003): NEVER mark an agent as WORKING or a task as "Đang chạy" from stale JSON on disk
 * when no real worker process is executing right now!
 */

export interface LiveRunningTaskEntry {
  task_id: string;
  agent_id: string;
  employee_code: string;
  department_id: string;
  title: string;
  started_at: number;
}

export interface LiveRunningChatEntry {
  job_id: string;
  scope: string;
  department_id: string;
  employee_code: string;
  title: string;
  started_at: number;
}

interface GlobalLiveExecStore {
  tasks: Map<string, LiveRunningTaskEntry>;
  chats: Map<string, LiveRunningChatEntry>;
}

function getStore(): GlobalLiveExecStore {
  const g = globalThis as unknown as { __NEXTAI_LIVE_EXEC_STATE__?: GlobalLiveExecStore };
  if (!g.__NEXTAI_LIVE_EXEC_STATE__) {
    g.__NEXTAI_LIVE_EXEC_STATE__ = {
      tasks: new Map<string, LiveRunningTaskEntry>(),
      chats: new Map<string, LiveRunningChatEntry>(),
    };
  }
  return g.__NEXTAI_LIVE_EXEC_STATE__;
}

const MAX_LIVE_AGE_MS = 10 * 60 * 1000; // Auto-expire orphaned entries after 10 minutes

function pruneExpired(store: GlobalLiveExecStore): void {
  const now = Date.now();
  for (const [k, v] of store.tasks.entries()) {
    if (now - v.started_at > MAX_LIVE_AGE_MS) store.tasks.delete(k);
  }
  for (const [k, v] of store.chats.entries()) {
    if (now - v.started_at > MAX_LIVE_AGE_MS) store.chats.delete(k);
  }
}

export function markLiveTaskRunning(entry: Omit<LiveRunningTaskEntry, "started_at">): void {
  const store = getStore();
  store.tasks.set(entry.task_id, { ...entry, started_at: Date.now() });
}

export function clearLiveTaskRunning(taskId: string): void {
  getStore().tasks.delete(taskId);
}

export function isLiveTaskRunning(taskId: string): boolean {
  const store = getStore();
  pruneExpired(store);
  return store.tasks.has(taskId);
}

export function markLiveChatRunning(entry: Omit<LiveRunningChatEntry, "started_at">): void {
  const store = getStore();
  store.chats.set(entry.job_id, { ...entry, started_at: Date.now() });
}

export function clearLiveChatRunning(jobId: string): void {
  getStore().chats.delete(jobId);
}

export function getLiveRunningTaskIds(): Set<string> {
  const store = getStore();
  pruneExpired(store);
  return new Set(store.tasks.keys());
}

/**
 * Returns ONLY agents genuinely executing a real task or background chat right now.
 * Map keys: agent_id, employee_code, and `director:<department_id>`.
 */
export function getLiveWorkingAgentsMap(): Map<string, string> {
  const store = getStore();
  pruneExpired(store);
  const map = new Map<string, string>();
  for (const t of store.tasks.values()) {
    if (t.agent_id) map.set(t.agent_id, t.title);
    if (t.employee_code) map.set(t.employee_code, t.title);
  }
  for (const c of store.chats.values()) {
    if (c.employee_code) map.set(c.employee_code, c.title);
    if (c.department_id) map.set(`director:${c.department_id}`, c.title);
  }
  return map;
}
