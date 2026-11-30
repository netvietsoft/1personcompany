"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  Cpu,
  HardDrive,
  PackagePlus,
  Plus,
  Send,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type { DepartmentSummary } from "@/lib/types";
import type { LiveSystemResources, ResourcePoolItem, ResourceRequestItem } from "@/lib/resources-service";

interface ResourcesPanelProps {
  departments: DepartmentSummary[];
  onNotify: (msg: string, err?: boolean) => void;
  onDataChanged?: () => Promise<void>;
}

const PRIORITY_LABEL: Record<string, { label: string; cls: string }> = {
  URGENT: { label: "Khẩn cấp", cls: "pill-danger" },
  HIGH: { label: "Cao", cls: "pill-warn" },
  MEDIUM: { label: "Trung bình", cls: "pill" },
  LOW: { label: "Thấp", cls: "pill" },
};

export default function ResourcesPanel({
  departments,
  onNotify,
  onDataChanged,
}: ResourcesPanelProps) {
  const [subView, setSubView] = useState<"pool" | "requests" | "caps">("pool");
  const [busy, setBusy] = useState(false);

  const [liveHost, setLiveHost] = useState<LiveSystemResources | null>(null);
  const [pool, setPool] = useState<ResourcePoolItem[]>([]);
  const [deptCaps, setDeptCaps] = useState<any[]>([]);
  const [requests, setRequests] = useState<ResourceRequestItem[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [deptFilter, setDeptFilter] = useState("");

  // Popups
  const [showReqModal, setShowReqModal] = useState(false);
  const [editingRes, setEditingRes] = useState<ResourcePoolItem | null>(null);
  const [showAddResModal, setShowAddResModal] = useState(false);

  const [reqForm, setReqForm] = useState({
    department_id: "orch-marketing",
    target_resource_id: "RES-AI-TOKENS",
    resource_name: "",
    resource_type: "AI_COMPUTE_BUDGET",
    requested_amount: 10,
    unit: "triệu token",
    estimated_cost_usd: 20,
    priority: "HIGH" as "LOW" | "MEDIUM" | "HIGH" | "URGENT",
    justification: "",
  });

  const [newResForm, setNewResForm] = useState({
    name: "",
    type: "AI_COMPUTE_BUDGET",
    unit: "đơn vị",
    total_capacity: 100,
    used_amount: 0,
    notes: "",
  });

  const loadResources = useCallback(async () => {
    try {
      const r = await fetch("/api/resources").then((x) => x.json());
      if (r.ok) {
        setLiveHost(r.live_host || null);
        setPool(r.shared_pool || []);
        setDeptCaps(r.department_caps || []);
        setRequests(r.resource_requests || []);
        setSummary(r.summary || null);
      }
    } catch {}
  }, []);

  useEffect(() => {
    loadResources();
  }, [loadResources]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setShowReqModal(false);
      setEditingRes(null);
      setShowAddResModal(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const filteredPool = pool.filter((item) => {
    if (!deptFilter) return true;
    return item.allocated_to.includes("ALL_ORCHESTRATORS") || item.allocated_to.includes(deptFilter);
  });

  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/resources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "CREATE_REQUEST",
          ...reqForm,
          target_resource_id: reqForm.target_resource_id || null,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(`Đã gửi phiếu yêu cầu tài nguyên ${res.request.request_id} trình Chủ tịch duyệt.`);
      setShowReqModal(false);
      setReqForm({ ...reqForm, resource_name: "", justification: "" });
      await loadResources();
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi gửi yêu cầu tài nguyên", true);
    } finally {
      setBusy(false);
    }
  };

  const handleProcessRequest = async (reqId: string, decision: "APPROVED" | "REJECTED") => {
    const note = window.prompt(`Ghi chú của Chủ tịch cho ${reqId} (${decision === "APPROVED" ? "Duyệt cấp" : "Từ chối"}):`, "") ?? "";
    setBusy(true);
    try {
      const res = await fetch("/api/resources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "PROCESS_REQUEST",
          request_id: reqId,
          decision,
          chairman_note: note,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(
        decision === "APPROVED"
          ? `Đã phê duyệt ${reqId} và tự động cộng thêm tài nguyên vào kho.`
          : `Đã từ chối phiếu ${reqId}.`
      );
      await loadResources();
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xử lý phiếu tài nguyên", true);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveResourceEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRes) return;
    setBusy(true);
    try {
      const res = await fetch("/api/resources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "UPSERT_RESOURCE",
          id: editingRes.id,
          total_capacity: editingRes.total_capacity,
          used_amount: editingRes.used_amount,
          status: editingRes.status,
          notes: editingRes.notes,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(`Đã cập nhật số dư tài nguyên ${editingRes.name}.`);
      setEditingRes(null);
      await loadResources();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi cập nhật tài nguyên", true);
    } finally {
      setBusy(false);
    }
  };

  const handleAddNewResource = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/resources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "UPSERT_RESOURCE",
          ...newResForm,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(`Đã bổ sung tài nguyên mới "${res.resource.name}" vào kho Tập đoàn.`);
      setShowAddResModal(false);
      setNewResForm({ name: "", type: "AI_COMPUTE_BUDGET", unit: "đơn vị", total_capacity: 100, used_amount: 0, notes: "" });
      await loadResources();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi thêm tài nguyên", true);
    } finally {
      setBusy(false);
    }
  };

  const pendingRequests = requests.filter((r) => r.status === "PENDING");

  return (
    <>
      {/* REAL MEASURED HARDWARE & POOL METRICS */}
      <div className="metric-grid">
        <div className="metric-card">
          <div className="metric-label">RAM máy chủ còn trống (Đo thật)</div>
          <div className="metric-value" style={{ color: "var(--signal-ok)" }}>
            {liveHost ? `${liveHost.ram_free_gb} GB` : "--"}
          </div>
          <div className="metric-sub">
            {liveHost ? `Còn ${liveHost.ram_free_pct}% / ${liveHost.ram_total_gb} GB · ${liveHost.cpu_cores} luồng CPU` : "Đang đo OS"}
          </div>
        </div>

        <div className="metric-card">
          <div className="metric-label">Ổ đĩa trống {liveHost?.disk_root || "F:\\"} (Đo thật)</div>
          <div className="metric-value" style={{ color: "var(--accent-blue)" }}>
            {liveHost?.disk_free_gb !== null && liveHost?.disk_free_gb !== undefined ? `${liveHost.disk_free_gb} GB` : "Chưa đo"}
          </div>
          <div className="metric-sub">
            {liveHost?.disk_total_gb ? `Còn ${liveHost.disk_free_pct}% / ${liveHost.disk_total_gb} GB` : "Đo thực tế từ hệ điều hành"}
          </div>
        </div>

        <div className="metric-card">
          <div className="metric-label">Kho tài nguyên đang có</div>
          <div className="metric-value">{summary?.total_pool_items ?? pool.length}</div>
          <div className="metric-sub">
            {summary?.low_capacity_count > 0 ? `${summary.low_capacity_count} mục sắp cạn (≤ 25%)` : "Đang đủ định mức hoạt động"}
          </div>
        </div>

        <div className="metric-card">
          <div className="metric-label">Yêu cầu thêm tài nguyên</div>
          <div className="metric-value" style={{ color: pendingRequests.length > 0 ? "var(--signal-danger)" : "var(--signal-ok)" }}>
            {pendingRequests.length} phiếu
          </div>
          <div className="metric-sub">
            Ước tính duyệt: <b>${summary?.total_pending_usd ?? 0}</b>
          </div>
        </div>
      </div>

      {/* SEGMENTED NAVIGATION + ACTION BUTTONS */}
      <div className="row-head" style={{ marginBottom: 16, alignItems: "center" }}>
        <div className="segmented-wrap">
          <div className="segmented">
            <button className={`segmented-btn ${subView === "pool" ? "active" : ""}`} onClick={() => setSubView("pool")}>
              <HardDrive size={14} /> Tài nguyên đang có &amp; còn lại ({pool.length})
            </button>
            <button className={`segmented-btn ${subView === "requests" ? "active" : ""}`} onClick={() => setSubView("requests")}>
              <Send size={14} /> Yêu cầu thêm tài nguyên
              {pendingRequests.length > 0 && <span className="nav-badge nav-badge-danger">{pendingRequests.length}</span>}
            </button>
            <button className={`segmented-btn ${subView === "caps" ? "active" : ""}`} onClick={() => setSubView("caps")}>
              <Cpu size={14} /> Hạn mức 10 Phòng ban
            </button>
          </div>
        </div>

        <div className="btn-row">
          <button className="btn btn-secondary btn-sm" onClick={() => setShowAddResModal(true)}>
            <PackagePlus size={14} /> Bổ sung vào kho
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => setShowReqModal(true)}>
            <Plus size={14} /> Yêu cầu thêm tài nguyên
          </button>
        </div>
      </div>

      {/* SUBVIEW 1: CURRENT & REMAINING RESOURCES */}
      {subView === "pool" && (
        <div className="card">
          <div className="card-head">
            <div>
              <h2>Kho Tài Nguyên Tập Đoàn — Đang Có · Đã Dùng · Còn Lại ({filteredPool.length})</h2>
              <div className="muted">Theo dõi định mức thực tế và số dư còn lại của từng nhóm tài nguyên (ngân sách USD, token AI, GPU, proxy, thiết bị thật).</div>
            </div>
            <div className="filter-bar">
              <select value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)}>
                <option value="">Tất cả 10 phòng ban</option>
                {departments.map((d) => (
                  <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                ))}
              </select>
            </div>
          </div>

          {/* DESKTOP TABLE */}
          <div className="desktop-table-only table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Mã</th>
                  <th>Tên tài nguyên &amp; Nguồn đo</th>
                  <th>Đang có (Tổng)</th>
                  <th>Đã dùng</th>
                  <th>Còn lại</th>
                  <th style={{ minWidth: 140 }}>Mức còn lại</th>
                  <th>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {filteredPool.map((item) => {
                  const remPct = item.remaining_pct ?? 100;
                  const barCls = remPct <= 25 ? "is-danger" : remPct <= 50 ? "is-warn" : "is-ok";
                  return (
                    <tr key={item.id}>
                      <td><code>{item.id}</code></td>
                      <td>
                        <b>{item.name}</b>
                        <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>{item.notes}</div>
                        <div className="muted" style={{ fontSize: "0.74rem", marginTop: 2 }}>Nguồn đo: {item.measurement_source}</div>
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}><b>{item.total_capacity}</b> {item.unit}</td>
                      <td style={{ whiteSpace: "nowrap" }}>{item.used_amount} {item.unit}</td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <b style={{ color: remPct <= 25 ? "var(--signal-danger)" : "var(--signal-ok)" }}>
                          {item.remaining_amount} {item.unit}
                        </b>
                      </td>
                      <td>
                        <div className="progress-row">
                          <div className="progress-track">
                            <div className={`progress-fill ${barCls}`} style={{ width: `${remPct}%` }} />
                          </div>
                          <span className="progress-pct">{remPct}%</span>
                        </div>
                      </td>
                      <td>
                        <div className="btn-row">
                          <button className="btn btn-secondary btn-sm" onClick={() => setEditingRes({ ...item })}>
                            <SlidersHorizontal size={12} /> Điều chỉnh
                          </button>
                          <button
                            className="btn btn-ghost btn-sm"
                            onClick={() => {
                              setReqForm({
                                ...reqForm,
                                target_resource_id: item.id,
                                resource_name: `Bổ sung thêm ${item.name}`,
                                resource_type: item.type,
                                unit: item.unit,
                              });
                              setShowReqModal(true);
                            }}
                          >
                            Xin cấp thêm
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* MOBILE CARDS */}
          <div className="mobile-card-list">
            {filteredPool.map((item) => {
              const remPct = item.remaining_pct ?? 100;
              const barCls = remPct <= 25 ? "is-danger" : remPct <= 50 ? "is-warn" : "is-ok";
              return (
                <div key={item.id} className={`data-card ${remPct <= 25 ? "is-issue" : ""}`}>
                  <div className="row-head">
                    <code>{item.id}</code>
                    <span className={`pill ${remPct <= 25 ? "pill-danger" : remPct <= 50 ? "pill-warn" : "pill-ok"}`}>
                      Còn {remPct}%
                    </span>
                  </div>
                  <div className="data-card-title">{item.name}</div>
                  {item.notes && <div className="muted">{item.notes}</div>}
                  <div className="kv-list">
                    <div className="kv-row">
                      <span className="kv-label">Đang có (Tổng)</span>
                      <span className="kv-value"><b>{item.total_capacity} {item.unit}</b></span>
                    </div>
                    <div className="kv-row">
                      <span className="kv-label">Đã sử dụng</span>
                      <span className="kv-value">{item.used_amount} {item.unit}</span>
                    </div>
                    <div className="kv-row">
                      <span className="kv-label">Tài nguyên còn lại</span>
                      <span className="kv-value">
                        <b style={{ color: remPct <= 25 ? "var(--signal-danger)" : "var(--signal-ok)" }}>
                          {item.remaining_amount} {item.unit}
                        </b>
                      </span>
                    </div>
                    <div className="kv-row">
                      <span className="kv-label">Nguồn đo</span>
                      <span className="kv-value">{item.measurement_source}</span>
                    </div>
                  </div>
                  <div className="progress-row">
                    <div className="progress-track">
                      <div className={`progress-fill ${barCls}`} style={{ width: `${remPct}%` }} />
                    </div>
                    <span className="progress-pct">{remPct}%</span>
                  </div>
                  <div className="btn-row">
                    <button className="btn btn-secondary btn-sm" onClick={() => setEditingRes({ ...item })}>Điều chỉnh số dư</button>
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setReqForm({
                          ...reqForm,
                          target_resource_id: item.id,
                          resource_name: `Bổ sung thêm ${item.name}`,
                          resource_type: item.type,
                          unit: item.unit,
                        });
                        setShowReqModal(true);
                      }}
                    >
                      Yêu cầu thêm
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* SUBVIEW 2: RESOURCE REQUESTS (APPROVAL WORKFLOW) */}
      {subView === "requests" && (
        <div className="card">
          <div className="card-head">
            <div>
              <h2>Phiếu Yêu Cầu Thêm Tài Nguyên ({requests.length})</h2>
              <div className="muted">Khi Chủ tịch phê duyệt, hệ thống tự động cộng số lượng được cấp vào kho tài nguyên Tập đoàn.</div>
            </div>
            <button className="btn btn-primary btn-sm" onClick={() => setShowReqModal(true)}>
              <Plus size={14} /> Tạo phiếu yêu cầu mới
            </button>
          </div>

          <div className="list-stack">
            {requests.map((r) => {
              const pr = PRIORITY_LABEL[r.priority] || PRIORITY_LABEL.MEDIUM;
              return (
                <div className={`data-card ${r.status === "PENDING" ? "is-warn" : ""}`} key={r.request_id} style={{ marginBottom: 10 }}>
                  <div className="row-head">
                    <div>
                      <code>{r.request_id}</code> <b>{r.resource_name}</b>
                    </div>
                    <div className="btn-row" style={{ gap: 6 }}>
                      <span className={`pill ${pr.cls}`}>{pr.label}</span>
                      <span className={`pill ${r.status === "APPROVED" ? "pill-ok" : r.status === "REJECTED" ? "pill-danger" : "pill-warn"}`}>
                        {r.status === "APPROVED" ? "Đã cấp" : r.status === "REJECTED" ? "Từ chối" : "Chờ Chủ tịch duyệt"}
                      </span>
                    </div>
                  </div>

                  <div className="kv-list">
                    <div className="kv-row">
                      <span className="kv-label">Phòng đề xuất</span>
                      <span className="kv-value"><b>{r.department_name}</b> ({r.requested_by})</span>
                    </div>
                    <div className="kv-row">
                      <span className="kv-label">Số lượng &amp; Chi phí dự kiến</span>
                      <span className="kv-value"><b>+{r.requested_amount} {r.unit}</b> · Ước tính <b>${r.estimated_cost_usd}</b></span>
                    </div>
                    <div className="kv-row">
                      <span className="kv-label">Lý do yêu cầu</span>
                      <span className="kv-value">{r.justification}</span>
                    </div>
                  </div>

                  {r.chairman_note && <div className="director-note-box">Chủ tịch: {r.chairman_note}</div>}

                  {r.status === "PENDING" && (
                    <div className="btn-row">
                      <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => handleProcessRequest(r.request_id, "APPROVED")}>
                        <Check size={13} /> Phê duyệt &amp; Cộng vào kho
                      </button>
                      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => handleProcessRequest(r.request_id, "REJECTED")}>
                        Từ chối
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* SUBVIEW 3: PER-DEPARTMENT EXECUTION CAPS & BUDGETS */}
      {subView === "caps" && (
        <div className="card">
          <div className="card-head">
            <div>
              <h2>Ngân Sách Ngày &amp; Giới Hạn Phiên Chạy 10 Phòng Ban</h2>
              <div className="muted">Kiểm soát trần chi phí theo ngày, số worker chạy song song và số lần thử lại tối đa (khuyến nghị Ban Giám sát).</div>
            </div>
          </div>

          <div className="desktop-table-only table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Phòng ban</th>
                  <th>Worker song song tối đa</th>
                  <th>Trần chi ngày</th>
                  <th>Đã chi hôm nay</th>
                  <th>Còn lại hôm nay</th>
                  <th>Retry tối đa</th>
                </tr>
              </thead>
              <tbody>
                {deptCaps.map((c) => (
                  <tr key={c.department_id}>
                    <td><b>{c.department_name}</b></td>
                    <td><b>{c.max_concurrent_workers}</b> phiên</td>
                    <td>${c.daily_budget_usd}</td>
                    <td>${c.spent_today_usd}</td>
                    <td><b style={{ color: "var(--signal-ok)" }}>${c.remaining_today_usd}</b></td>
                    <td>{c.max_retries} lần</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mobile-card-list">
            {deptCaps.map((c) => (
              <div key={c.department_id} className="data-card">
                <div className="data-card-title">{c.department_name}</div>
                <div className="kv-list">
                  <div className="kv-row">
                    <span className="kv-label">Worker song song tối đa</span>
                    <span className="kv-value"><b>{c.max_concurrent_workers} phiên</b> (retry tối đa {c.max_retries} lần)</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-label">Ngân sách ngày / Còn lại</span>
                    <span className="kv-value">
                      ${c.daily_budget_usd} · Đã chi ${c.spent_today_usd} · <b style={{ color: "var(--signal-ok)" }}>Còn ${c.remaining_today_usd}</b>
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* POPUP 1: YÊU CẦU THÊM TÀI NGUYÊN */}
      {showReqModal && (
        <div className="modal-backdrop" onClick={() => setShowReqModal(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Gửi Phiếu Yêu Cầu Thêm Tài Nguyên</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowReqModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleCreateRequest}>
              <div className="modal-body form-stack">
                <div className="form-row-2">
                  <label>
                    Phòng ban yêu cầu
                    <select value={reqForm.department_id} onChange={(e) => setReqForm({ ...reqForm, department_id: e.target.value })}>
                      {departments.map((d) => (
                        <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Cộng vào mục kho sẵn có (tùy chọn)
                    <select value={reqForm.target_resource_id} onChange={(e) => setReqForm({ ...reqForm, target_resource_id: e.target.value })}>
                      <option value="">-- Tạo tài nguyên mới --</option>
                      {pool.map((p) => (
                        <option key={p.id} value={p.id}>{p.id} — {p.name}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <label>
                  Tên tài nguyên cần bổ sung
                  <input required placeholder="VD: Bổ sung 50 triệu token Claude / 20 Proxy sạch..." value={reqForm.resource_name} onChange={(e) => setReqForm({ ...reqForm, resource_name: e.target.value })} />
                </label>
                <div className="form-row-2">
                  <label>
                    Số lượng xin thêm
                    <input type="number" min={1} step="any" required value={reqForm.requested_amount} onChange={(e) => setReqForm({ ...reqForm, requested_amount: Number(e.target.value) })} />
                  </label>
                  <label>
                    Đơn vị tính
                    <input required value={reqForm.unit} onChange={(e) => setReqForm({ ...reqForm, unit: e.target.value })} />
                  </label>
                </div>
                <div className="form-row-2">
                  <label>
                    Ước tính chi phí (USD)
                    <input type="number" min={0} step="any" value={reqForm.estimated_cost_usd} onChange={(e) => setReqForm({ ...reqForm, estimated_cost_usd: Number(e.target.value) })} />
                  </label>
                  <label>
                    Mức độ ưu tiên
                    <select value={reqForm.priority} onChange={(e) => setReqForm({ ...reqForm, priority: e.target.value as any })}>
                      <option value="URGENT">Khẩn cấp</option>
                      <option value="HIGH">Cao</option>
                      <option value="MEDIUM">Trung bình</option>
                      <option value="LOW">Thấp</option>
                    </select>
                  </label>
                </div>
                <label>
                  Lý do &amp; hiệu quả dự kiến
                  <textarea rows={3} required value={reqForm.justification} onChange={(e) => setReqForm({ ...reqForm, justification: e.target.value })} />
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowReqModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Gửi yêu cầu trình Chủ tịch</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP 2: ĐIỀU CHỈNH SỐ DƯ TÀI NGUYÊN */}
      {editingRes && (
        <div className="modal-backdrop" onClick={() => setEditingRes(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Điều chỉnh {editingRes.id}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setEditingRes(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleSaveResourceEdit}>
              <div className="modal-body form-stack">
                <div className="muted"><b>{editingRes.name}</b> ({editingRes.unit})</div>
                <div className="form-row-2">
                  <label>
                    Tổng đang có ({editingRes.unit})
                    <input type="number" step="any" min={0} required value={editingRes.total_capacity} onChange={(e) => setEditingRes({ ...editingRes, total_capacity: Number(e.target.value) })} />
                  </label>
                  <label>
                    Đã sử dụng ({editingRes.unit})
                    <input type="number" step="any" min={0} required value={editingRes.used_amount} onChange={(e) => setEditingRes({ ...editingRes, used_amount: Number(e.target.value) })} />
                  </label>
                </div>
                <label>
                  Ghi chú cập nhật
                  <textarea rows={2} value={editingRes.notes} onChange={(e) => setEditingRes({ ...editingRes, notes: e.target.value })} />
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setEditingRes(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Lưu số dư mới</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP 3: BỔ SUNG TÀI NGUYÊN MỚI VÀO KHO */}
      {showAddResModal && (
        <div className="modal-backdrop" onClick={() => setShowAddResModal(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Bổ sung Tài nguyên mới vào Kho Tập đoàn</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowAddResModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleAddNewResource}>
              <div className="modal-body form-stack">
                <label>
                  Tên tài nguyên
                  <input required placeholder="VD: Quỹ quảng cáo Meta Ads / Máy chủ VPS Cloudflare" value={newResForm.name} onChange={(e) => setNewResForm({ ...newResForm, name: e.target.value })} />
                </label>
                <div className="form-row-2">
                  <label>
                    Loại tài nguyên
                    <select value={newResForm.type} onChange={(e) => setNewResForm({ ...newResForm, type: e.target.value })}>
                      <option value="AI_COMPUTE_BUDGET">Quỹ Token / Model AI</option>
                      <option value="BUDGET">Ngân sách tiền mặt (USD/VND)</option>
                      <option value="HARDWARE">Phần cứng / GPU / Server</option>
                      <option value="EXTERNAL_QUOTA">Proxy / Profile / API Quota</option>
                      <option value="BRAND_ASSET">Tên miền / Tài sản số</option>
                    </select>
                  </label>
                  <label>
                    Đơn vị
                    <input required value={newResForm.unit} onChange={(e) => setNewResForm({ ...newResForm, unit: e.target.value })} />
                  </label>
                </div>
                <div className="form-row-2">
                  <label>
                    Tổng số lượng đang có
                    <input type="number" step="any" min={0} required value={newResForm.total_capacity} onChange={(e) => setNewResForm({ ...newResForm, total_capacity: Number(e.target.value) })} />
                  </label>
                  <label>
                    Đã dùng
                    <input type="number" step="any" min={0} value={newResForm.used_amount} onChange={(e) => setNewResForm({ ...newResForm, used_amount: Number(e.target.value) })} />
                  </label>
                </div>
                <label>
                  Ghi chú phân bổ
                  <textarea rows={2} value={newResForm.notes} onChange={(e) => setNewResForm({ ...newResForm, notes: e.target.value })} />
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowAddResModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Thêm vào kho</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
