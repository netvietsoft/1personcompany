"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  FolderGit2,
  Play,
  Radio,
  RefreshCw,
  Send,
  ShieldAlert,
  Square,
  Webhook,
  X,
} from "lucide-react";
import type { DepartmentSummary } from "@/lib/types";

interface Props {
  departments: DepartmentSummary[];
  onNotify: (msg: string, err?: boolean) => void;
}

type SubTab = "runs" | "hosts" | "workspaces" | "triggers";

const RUN_STATE_LABEL: Record<string, string> = {
  QUEUED: "Chờ chạy",
  STARTING: "Đang khởi tạo",
  RUNNING: "Đang chạy thực tế",
  WAITING_PERMISSION: "Chờ phê duyệt",
  CANCEL_REQUESTED: "Đang yêu cầu dừng",
  RECONCILING: "Đang đối soát",
  SUCCEEDED: "Hoàn tất (Chờ nghiệm thu)",
  FAILED: "Thất bại",
  CANCELLED: "Đã dừng (Xác nhận)",
};

const ACCEPT_LABEL: Record<string, string> = {
  NOT_READY: "Chưa sẵn sàng",
  PENDING: "Chờ nghiệm thu",
  PASSED: "Đã nghiệm thu ĐẠT",
  FAILED: "Nghiệm thu KHÔNG ĐẠT",
  SUPERSEDED: "Đã thay thế (Superseded)",
};

export default function RuntimeCoordinatorV2Panel({ departments, onNotify }: Props) {
  const [subTab, setSubTab] = useState<SubTab>("runs");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const [hostsData, setHostsData] = useState<any>(null);
  const [runs, setRuns] = useState<any[]>([]);
  const [workspaces, setWorkspaces] = useState<any[]>([]);
  const [triggersData, setTriggersData] = useState<any>({ rules: [], trigger_runs: [], integration_events: [] });

  // New run form
  const [runForm, setRunForm] = useState({
    task_id: `RT-PILOT-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}`,
    department_id: departments[0]?.department_id || "orch-ceo",
    runtime: "native",
    prompt: "Kiểm tra nhanh trạng thái vận hành và xuất tóm tắt ngắn.",
  });

  // Live SSE detail drawer
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [runDetail, setRunDetail] = useState<any>(null);
  const [sseEvents, setSseEvents] = useState<any[]>([]);
  const [sseConnected, setSseConnected] = useState(false);
  const [msgMode, setMsgMode] = useState<"queue" | "steer" | "interrupt">("queue");
  const [msgText, setMsgText] = useState("");
  const esRef = useRef<EventSource | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [h, r, w, t] = await Promise.all([
        fetch("/api/runtime/v1/hosts?refresh=0", { cache: "no-store" }).then((x) => x.json()),
        fetch("/api/runtime/v1/runs?limit=40", { cache: "no-store" }).then((x) => x.json()),
        fetch("/api/runtime/v1/workspaces", { cache: "no-store" }).then((x) => x.json()),
        fetch("/api/runtime/v1/triggers", { cache: "no-store" }).then((x) => x.json()),
      ]);
      if (h.ok) setHostsData(h);
      if (r.ok) setRuns(r.runs || []);
      if (w.ok) setWorkspaces(w.workspaces || []);
      if (t.ok) setTriggersData(t);
    } catch {
      onNotify("Không tải được dữ liệu Runtime Coordinator v2.", true);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const openRunDetail = useCallback(
    async (runId: string) => {
      setSelectedRunId(runId);
      setSseEvents([]);
      setSseConnected(false);
      if (esRef.current) {
        esRef.current.close();
        esRef.current = null;
      }
      try {
        const res = await fetch(`/api/runtime/v1/runs/${encodeURIComponent(runId)}`, { cache: "no-store" }).then((x) => x.json());
        if (res.ok) {
          setRunDetail(res);
          setSseEvents(res.events || []);
        }
      } catch {
        onNotify("Không tải được chi tiết Run.", true);
      }

      if (typeof window !== "undefined" && typeof EventSource !== "undefined") {
        const es = new EventSource(`/api/runtime/v1/runs/${encodeURIComponent(runId)}/events`);
        esRef.current = es;
        es.onopen = () => setSseConnected(true);
        es.addEventListener("runtime_event", (ev) => {
          try {
            const parsed = JSON.parse((ev as MessageEvent).data);
            setSseEvents((prev) => (prev.some((p) => p.event_id === parsed.event_id) ? prev : [...prev, parsed]));
          } catch {}
        });
        es.addEventListener("snapshot", () => {
          fetch(`/api/runtime/v1/runs/${encodeURIComponent(runId)}`, { cache: "no-store" })
            .then((x) => x.json())
            .then((d) => {
              if (d.ok) setRunDetail(d);
            })
            .catch(() => {});
        });
        es.onerror = () => {
          setSseConnected(false);
        };
      }
    },
    [onNotify]
  );

  useEffect(() => {
    return () => {
      if (esRef.current) esRef.current.close();
    };
  }, []);

  const handleSubmitRun = async () => {
    if (!runForm.task_id.trim()) return;
    setBusy(true);
    try {
      const idemKey = `ui-run-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const res = await fetch("/api/runtime/v1/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idemKey },
        body: JSON.stringify({
          task_id: runForm.task_id.trim(),
          task_revision: 1,
          runtime: runForm.runtime,
          department_id: runForm.department_id,
          prompt: runForm.prompt.trim(),
          dispatch: false,
        }),
      }).then((x) => x.json());
      if (!res.ok) throw new Error(res.error?.message || "Không tạo được Run");
      onNotify(`Đã tạo Run ${res.run.id} (${RUN_STATE_LABEL[res.run.run_state] || res.run.run_state}).`);
      setRunForm((f) => ({ ...f, task_id: `RT-PILOT-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}` }));
      await loadAll();
    } catch (e: any) {
      onNotify(e?.message || "Lỗi tạo Run", true);
    } finally {
      setBusy(false);
    }
  };

  const handleCancelRun = async (runId: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/runtime/v1/runs/${encodeURIComponent(runId)}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": `ui-cancel-${runId}-${Date.now()}` },
        body: JSON.stringify({ reason: "Chủ tịch yêu cầu dừng từ Runtime Coordinator v2." }),
      }).then((x) => x.json());
      if (!res.ok) throw new Error(res.error?.message || "Không gửi được yêu cầu dừng");
      onNotify(`Trạng thái thực tế sau lệnh dừng: ${RUN_STATE_LABEL[res.run?.run_state] || res.run?.run_state}`);
      await loadAll();
      if (selectedRunId === runId) await openRunDetail(runId);
    } catch (e: any) {
      onNotify(e?.message || "Lỗi gửi yêu cầu dừng", true);
    } finally {
      setBusy(false);
    }
  };

  const handleSendMessage = async () => {
    if (!selectedRunId || !msgText.trim()) return;
    setBusy(true);
    try {
      const run = runDetail?.run;
      const res = await fetch(`/api/runtime/v1/runs/${encodeURIComponent(selectedRunId)}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": `ui-msg-${Date.now()}` },
        body: JSON.stringify({
          mode: msgMode,
          body_text: msgText.trim(),
          expected_session_id: run?.session_id || undefined,
          expected_turn_id: run?.external_turn_id || undefined,
          expected_run_version: run?.version,
        }),
      }).then((x) => x.json());
      if (!res.ok) throw new Error(res.error?.message || "Không gửi được tin nhắn");
      setMsgText("");
      onNotify(`Đã gửi [${msgMode}] — ${res.message?.delivery_state || res.command?.dispatch_state}`);
      await loadAll();
      await openRunDetail(res.successor_run?.id || selectedRunId);
    } catch (e: any) {
      onNotify(e?.message || "Lỗi gửi tin nhắn tới Run", true);
    } finally {
      setBusy(false);
    }
  };

  const [checkedCriteria, setCheckedCriteria] = useState<Record<string, boolean>>({});
  const [acceptanceReason, setAcceptanceReason] = useState("");

  const handleAcceptance = async (runId: string, decision: "PASSED" | "FAILED") => {
    setBusy(true);
    try {
      const targetRun = runDetail?.run?.id === runId ? runDetail.run : runs.find((r) => r.id === runId);
      const lockedChecks: string[] = Array.isArray(targetRun?.policy_snapshot?.required_checks)
        ? targetRun.policy_snapshot.required_checks
        : [];
      const checksPayload = lockedChecks.map((name) => ({
        name,
        passed: Boolean(checkedCriteria[name]),
        detail: checkedCriteria[name] ? "Người duyệt đã xác nhận đạt trên Portal." : "Chưa đạt / chưa xác nhận.",
      }));
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (targetRun?.version !== undefined) {
        headers["If-Match"] = `"${targetRun.version}"`;
      }
      const res = await fetch(`/api/runtime/v1/runs/${encodeURIComponent(runId)}/acceptance`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          decision,
          reason:
            acceptanceReason.trim() ||
            (decision === "PASSED" ? "Người duyệt đã kiểm tra artifact & tiêu chí đạt nghiệm thu." : "Yêu cầu làm lại."),
          checks: checksPayload.length > 0 ? checksPayload : undefined,
          criteria_version: Number(targetRun?.policy_snapshot?.criteria_version || 1),
          expected_run_version: targetRun?.version,
        }),
      }).then((x) => x.json());
      if (!res.ok) throw new Error(res.error?.message || "Lỗi ghi biên bản nghiệm thu");
      setAcceptanceReason("");
      onNotify(`Đã ghi biên bản nghiệm thu ${decision} (${res.receipt?.id}).`);
      await loadAll();
      if (selectedRunId === runId) await openRunDetail(runId);
    } catch (e: any) {
      onNotify(e?.message || "Lỗi nghiệm thu", true);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleEmergencyStop = async () => {
    const nextActive = !hostsData?.emergency_stop?.active;
    setBusy(true);
    try {
      const res = await fetch("/api/runtime/v1/emergency-stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          active: nextActive,
          reason: nextActive ? "Chủ tịch bật Dừng khẩn toàn cục từ Bảng điều phối v2." : "Chủ tịch gỡ Dừng khẩn.",
        }),
      }).then((x) => x.json());
      if (!res.ok) throw new Error(res.error?.message || "Lỗi chuyển trạng thái dừng khẩn");
      onNotify(nextActive ? "Đã kích hoạt DỪNG KHẨN (khóa toàn bộ lệnh chạy mới)." : "Đã tắt Dừng khẩn.");
      await loadAll();
    } catch (e: any) {
      onNotify(e?.message || "Lỗi Dừng khẩn", true);
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveWorkspace = async (wsId: string, version: number) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/runtime/v1/workspaces/${encodeURIComponent(wsId)}/archive`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "If-Match": `"${version}"` },
        body: JSON.stringify({ expected_version: version }),
      }).then((x) => x.json());
      if (!res.ok) throw new Error(res.error?.message || "Không thể lưu trữ workspace");
      onNotify(`Đã lưu trữ workspace ${wsId}.`);
      await loadAll();
    } catch (e: any) {
      onNotify(e?.message || "Workspace đang bị phụ thuộc", true);
    } finally {
      setBusy(false);
    }
  };

  const metrics = hostsData?.metrics || {};
  const needAttention = runs.filter(
    (r) =>
      r.run_state === "WAITING_PERMISSION" ||
      r.run_state === "CANCEL_REQUESTED" ||
      r.run_state === "RECONCILING" ||
      r.observation_state !== "FRESH" ||
      (r.run_state === "SUCCEEDED" && r.acceptance_state === "PENDING")
  );

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="card-head" style={{ flexWrap: "wrap", gap: 10 }}>
        <div>
          <h2 style={{ display: "flex", alignItems: "center", gap: 8, margin: 0 }}>
            <Activity size={17} /> Điều phối Runtime v2 (ACID Runs · SSE · Workspaces · Triggers)
          </h2>
          <div className="muted" style={{ fontSize: "0.8rem", marginTop: 2 }}>
            Tách bạch trạng thái chạy &amp; nghiệm thu · Chống đè lệnh (Idempotency) · Không tự báo Đã dừng khi backend chưa xác nhận.
          </div>
        </div>
        <div className="btn-row" style={{ gap: 6 }}>
          <button
            className="btn btn-secondary btn-sm"
            disabled={busy}
            onClick={handleToggleEmergencyStop}
            style={
              hostsData?.emergency_stop?.active
                ? { borderColor: "#dc2626", color: "#dc2626", fontWeight: 600 }
                : undefined
            }
          >
            <ShieldAlert size={13} />
            {hostsData?.emergency_stop?.active ? "Đang DỪNG KHẨN · Bấm để mở lại" : "Bật Dừng khẩn"}
          </button>
          <button className="btn btn-secondary btn-sm" disabled={loading} onClick={loadAll}>
            <RefreshCw size={13} /> Làm mới
          </button>
        </div>
      </div>

      {/* COMPACT TELEMETRY STRIP (Zero fake percentages!) */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
          gap: 8,
          marginBottom: 12,
        }}
      >
        {[
          { label: "Hàng đợi", val: metrics.queue_depth ?? 0 },
          { label: "Đang chạy thật", val: metrics.active_runs ?? 0 },
          { label: "Cần đối soát / Stale", val: metrics.stale_or_reconciling ?? 0 },
          { label: "Chờ nghiệm thu", val: metrics.pending_acceptance ?? 0 },
          { label: "Chờ cấp quyền", val: metrics.pending_permissions ?? 0 },
          { label: "Outbox tồn", val: metrics.projection_backlog ?? 0 },
        ].map((m) => (
          <div
            key={m.label}
            style={{
              background: "#ffffff",
              border: "1px solid var(--border-hairline)",
              borderRadius: 10,
              padding: "8px 10px",
            }}
          >
            <div className="muted" style={{ fontSize: "0.72rem" }}>{m.label}</div>
            <div style={{ fontSize: "1.1rem", fontWeight: 700, color: "#0f172a" }}>{m.val}</div>
          </div>
        ))}
      </div>

      {/* ATTENTION QUEUE (Only shown when genuinely needing action) */}
      {needAttention.length > 0 && (
        <div
          style={{
            background: "#ffffff",
            border: "1px solid #d97706",
            borderRadius: 10,
            padding: "8px 12px",
            marginBottom: 12,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.82rem", color: "#0f172a" }}>
            <AlertTriangle size={15} color="#d97706" />
            <b>Cần xử lý ({needAttention.length}):</b>{" "}
            {needAttention
              .slice(0, 3)
              .map((r) => `${r.task_id} (${RUN_STATE_LABEL[r.run_state] || r.run_state})`)
              .join(" · ")}
          </div>
          <button className="btn btn-secondary btn-sm" onClick={() => openRunDetail(needAttention[0].id)}>
            Mở xem ngay
          </button>
        </div>
      )}

      {/* SUB-NAV TABS — Điều 12 Neutral resting, #135638 active/hover */}
      <div className="btn-row" style={{ gap: 6, marginBottom: 12, flexWrap: "wrap" }}>
        {(
          [
            { id: "runs", label: `Phiên chạy (${runs.length})`, icon: <Radio size={13} /> },
            { id: "hosts", label: `Hosts & Năng lực (${(hostsData?.hosts || []).length})`, icon: <Activity size={13} /> },
            { id: "workspaces", label: `Workspaces (${workspaces.length})`, icon: <FolderGit2 size={13} /> },
            { id: "triggers", label: `Webhook Triggers (${(triggersData.rules || []).length})`, icon: <Webhook size={13} /> },
          ] as Array<{ id: SubTab; label: string; icon: React.ReactNode }>
        ).map((t) => {
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              className={active ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
              onClick={() => setSubTab(t.id)}
            >
              {t.icon} {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: RUNS */}
      {subTab === "runs" && (
        <div style={{ display: "grid", gap: 12 }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr 120px 2fr auto",
              gap: 8,
              alignItems: "center",
            }}
          >
            <input
              value={runForm.task_id}
              onChange={(e) => setRunForm({ ...runForm, task_id: e.target.value })}
              placeholder="Mã Task (vd: RT-PILOT-01)"
            />
            <select
              value={runForm.department_id}
              onChange={(e) => setRunForm({ ...runForm, department_id: e.target.value })}
            >
              {departments.map((d) => (
                <option key={d.department_id} value={d.department_id}>
                  {d.department_name}
                </option>
              ))}
            </select>
            <select
              value={runForm.runtime}
              onChange={(e) => setRunForm({ ...runForm, runtime: e.target.value })}
            >
              <option value="native">native</option>
              <option value="paseo">paseo</option>
            </select>
            <input
              value={runForm.prompt}
              onChange={(e) => setRunForm({ ...runForm, prompt: e.target.value })}
              placeholder="Yêu cầu thực thi..."
            />
            <button className="btn btn-secondary btn-sm" disabled={busy} onClick={handleSubmitRun}>
              <Play size={13} /> Tạo Run
            </button>
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Run / Task</th>
                  <th>Phòng / Nhân sự</th>
                  <th>Trạng thái chạy</th>
                  <th>Nghiệm thu</th>
                  <th>Quan sát</th>
                  <th>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {runs.length === 0 && (
                  <tr>
                    <td colSpan={6} className="muted" style={{ textAlign: "center", padding: 16 }}>
                      Chưa có Run nào trong Runtime Coordinator v2.
                    </td>
                  </tr>
                )}
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <code>{r.id}</code>
                      <div className="muted" style={{ fontSize: "0.74rem" }}>
                        {r.task_id} · lần #{r.attempt_no} · {r.runtime}
                      </div>
                    </td>
                    <td>
                      <b>{r.employee_id}</b>
                      <div className="muted" style={{ fontSize: "0.74rem" }}>{r.department_id}</div>
                    </td>
                    <td>
                      <span style={{ fontSize: "0.8rem", fontWeight: 600, color: r.run_state === "FAILED" ? "#dc2626" : "#0f172a" }}>
                        {RUN_STATE_LABEL[r.run_state] || r.run_state}
                      </span>
                    </td>
                    <td style={{ fontSize: "0.78rem" }}>
                      {ACCEPT_LABEL[r.acceptance_state] || r.acceptance_state}
                    </td>
                    <td style={{ fontSize: "0.76rem" }}>
                      {r.observation_state} · v{r.version}
                    </td>
                    <td>
                      <div className="btn-row" style={{ gap: 4 }}>
                        <button className="btn btn-secondary btn-sm" onClick={() => openRunDetail(r.id)}>
                          SSE / Chi tiết
                        </button>
                        {!["SUCCEEDED", "FAILED", "CANCELLED"].includes(r.run_state) && (
                          <button
                            className="btn btn-secondary btn-sm"
                            disabled={busy}
                            onClick={() => handleCancelRun(r.id)}
                          >
                            <Square size={11} /> Dừng
                          </button>
                        )}
                        {r.run_state === "SUCCEEDED" && r.acceptance_state === "PENDING" && (
                          <button
                            className="btn btn-secondary btn-sm"
                            disabled={busy}
                            onClick={() => openRunDetail(r.id)}
                          >
                            <CheckCircle2 size={11} /> Kiểm duyệt
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: HOSTS & CAPABILITY MATRIX */}
      {subTab === "hosts" && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Host ID</th>
                <th>Backend</th>
                <th>Phiên bản thực đo</th>
                <th>Sức khỏe</th>
                <th>Capabilities thực tế</th>
              </tr>
            </thead>
            <tbody>
              {(hostsData?.hosts || []).map((h: any) => (
                <tr key={h.host_id}>
                  <td><code>{h.host_id}</code></td>
                  <td><b>{h.backend}</b></td>
                  <td><code>{h.version}</code></td>
                  <td>{h.health_status}</td>
                  <td style={{ fontSize: "0.76rem" }}>
                    worktree: {String(h.capability_snapshot?.supports_worktree)} ·
                    labels: {String(h.capability_snapshot?.supports_labels_lookup)} ·
                    cancel: {String(h.capability_snapshot?.supports_confirmed_cancel)} ·
                    send: [{(h.capability_snapshot?.send_modes || []).join(", ")}]
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB 3: WORKSPACES */}
      {subTab === "workspaces" && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Workspace ID</th>
                <th>Loại</th>
                <th>Task / Branch</th>
                <th>Đường dẫn thực</th>
                <th>Trạng thái</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {workspaces.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted" style={{ textAlign: "center", padding: 14 }}>
                    Chưa có workspace cô lập nào.
                  </td>
                </tr>
              )}
              {workspaces.map((ws) => (
                <tr key={ws.id}>
                  <td><code>{ws.id}</code></td>
                  <td>{ws.kind}</td>
                  <td>
                    {ws.task_id}
                    {ws.branch && <div className="muted" style={{ fontSize: "0.72rem" }}>{ws.branch}</div>}
                  </td>
                  <td style={{ fontSize: "0.74rem", maxWidth: 280, overflow: "hidden", textOverflow: "ellipsis" }}>
                    <code>{ws.canonical_path}</code>
                  </td>
                  <td>{ws.lifecycle} (v{ws.version})</td>
                  <td>
                    {ws.lifecycle === "ACTIVE" && (
                      <button
                        className="btn btn-secondary btn-sm"
                        disabled={busy}
                        onClick={() => handleArchiveWorkspace(ws.id, ws.version)}
                      >
                        Lưu trữ
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB 4: TRIGGERS */}
      {subTab === "triggers" && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Rule ID</th>
                <th>Tên rule</th>
                <th>Connector / Event</th>
                <th>Phạm vi</th>
                <th>Trạng thái</th>
              </tr>
            </thead>
            <tbody>
              {(triggersData.rules || []).length === 0 && (
                <tr>
                  <td colSpan={5} className="muted" style={{ textAlign: "center", padding: 14 }}>
                    Chưa có Trigger Rule webhook nào được cấu hình.
                  </td>
                </tr>
              )}
              {(triggersData.rules || []).map((tr: any) => (
                <tr key={tr.rule_id}>
                  <td><code>{tr.rule_id}</code> (v{tr.version})</td>
                  <td><b>{tr.name}</b></td>
                  <td>{tr.connector_id} · {(tr.event_types || []).join(", ")}</td>
                  <td>{tr.allowed_scope}</td>
                  <td>{tr.enabled ? "Đang bật" : "Đang tắt"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* RUN DETAIL + LIVE SSE TIMELINE MODAL */}
      {selectedRunId && runDetail?.run && (
        <div className="modal-backdrop" onClick={() => setSelectedRunId(null)}>
          <div className="modal-sheet" style={{ width: "min(860px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2 style={{ margin: 0 }}>
                  Run {runDetail.run.id} · {RUN_STATE_LABEL[runDetail.run.run_state] || runDetail.run.run_state}
                </h2>
                <div className="muted" style={{ fontSize: "0.78rem" }}>
                  Task: {runDetail.run.task_id} · Nghiệm thu: {ACCEPT_LABEL[runDetail.run.acceptance_state]} ·
                  SSE: {sseConnected ? "Đang kết nối LIVE" : "Snapshot"}
                </div>
              </div>
              <button className="btn btn-secondary btn-sm" onClick={() => setSelectedRunId(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body" style={{ display: "grid", gap: 10 }}>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <select value={msgMode} onChange={(e) => setMsgMode(e.target.value as any)} style={{ width: 120 }}>
                  <option value="queue">queue</option>
                  <option value="steer">steer</option>
                  <option value="interrupt">interrupt</option>
                </select>
                <input
                  style={{ flex: 1 }}
                  value={msgText}
                  onChange={(e) => setMsgText(e.target.value)}
                  placeholder="Gửi chỉ đạo queue / steer / interrupt tới Run này..."
                />
                <button className="btn btn-secondary btn-sm" disabled={busy} onClick={handleSendMessage}>
                  <Send size={12} /> Gửi
                </button>
              </div>

              {/* Priority 4 (F-02): Acceptance Evidence & Locked Criteria Review Panel */}
              <div
                style={{
                  background: "#f8fafc",
                  border: "1px solid var(--border-hairline)",
                  borderRadius: 10,
                  padding: 10,
                  fontSize: "0.78rem",
                  display: "grid",
                  gap: 8,
                }}
              >
                <div style={{ fontWeight: 700 }}>
                  Bằng chứng Artifact & Tiêu chí Nghiệm thu (criteria v{runDetail.run.policy_snapshot?.criteria_version || 1})
                </div>
                {(runDetail.artifacts || []).length === 0 ? (
                  <div className="muted">Chưa có artifact hợp lệ nào được xuất ra BUSINESS DATA/OUT cho run này.</div>
                ) : (
                  <div style={{ display: "grid", gap: 4 }}>
                    {(runDetail.artifacts || []).map((art: any) => (
                      <div key={art.id} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                        <span>
                          <code>{art.output_relative_path}</code> ({art.byte_size} bytes)
                        </span>
                        <span className="muted">
                          sha256:{String(art.sha256 || "").slice(0, 12)} · {art.validation_result?.valid ? "Hợp lệ" : "Lỗi"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {Array.isArray(runDetail.run.policy_snapshot?.required_checks) &&
                  runDetail.run.policy_snapshot.required_checks.length > 0 && (
                    <div style={{ display: "grid", gap: 4 }}>
                      <div style={{ fontWeight: 600 }}>Tiêu chí bắt buộc đã khóa:</div>
                      {runDetail.run.policy_snapshot.required_checks.map((chk: string) => (
                        <label key={chk} style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            checked={Boolean(checkedCriteria[chk])}
                            onChange={(e) => setCheckedCriteria((prev) => ({ ...prev, [chk]: e.target.checked }))}
                          />
                          <span>{chk}</span>
                        </label>
                      ))}
                    </div>
                  )}

                {runDetail.run.run_state === "SUCCEEDED" && runDetail.run.acceptance_state === "PENDING" && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    <input
                      style={{ flex: 1, minWidth: 180 }}
                      value={acceptanceReason}
                      onChange={(e) => setAcceptanceReason(e.target.value)}
                      placeholder="Nhận xét nghiệm thu của người duyệt..."
                    />
                    <button
                      className="btn btn-secondary btn-sm"
                      disabled={busy || (runDetail.artifacts || []).length === 0}
                      onClick={() => handleAcceptance(runDetail.run.id, "PASSED")}
                    >
                      <CheckCircle2 size={12} /> Xác nhận ĐẠT
                    </button>
                    <button
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => handleAcceptance(runDetail.run.id, "FAILED")}
                    >
                      Yêu cầu làm lại (FAILED)
                    </button>
                  </div>
                )}
              </div>

              <div
                style={{
                  background: "#ffffff",
                  border: "1px solid var(--border-hairline)",
                  borderRadius: 10,
                  padding: 10,
                  maxHeight: 320,
                  overflow: "auto",
                  fontSize: "0.76rem",
                }}
              >
                <div style={{ fontWeight: 700, marginBottom: 6 }}>Timeline sự kiện (ordered by event_seq)</div>
                {sseEvents.map((ev) => (
                  <div
                    key={ev.event_id}
                    style={{
                      padding: "4px 0",
                      borderBottom: "1px solid #f1f5f9",
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <div>
                      <code>#{ev.event_seq}</code> <b>{ev.event_type}</b>{" "}
                      <span className="muted">{JSON.stringify(ev.payload).slice(0, 140)}</span>
                    </div>
                    <span className="muted" style={{ whiteSpace: "nowrap" }}>
                      {String(ev.occurred_at || "").slice(11, 19)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
