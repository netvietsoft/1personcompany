"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  FileSpreadsheet,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  X,
} from "lucide-react";

interface AdsWatchdogPanelProps {
  onNotify: (msg: string, err?: boolean) => void;
  onDataChanged?: () => Promise<void>;
  compactMode?: boolean;
}

function fmtVnd(val: number): string {
  const n = Number(val) || 0;
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)} tr`;
  return `${sign}${Math.round(abs).toLocaleString("vi-VN")} đ`;
}

const WORKFLOW_META: Record<string, { label: string; cls: string; step: number }> = {
  SCHEDULED: { label: "Chờ tới giờ Watchdog", cls: "pill", step: 0 },
  OVERDUE_ALERT: { label: "TRỄ GIỜ — Watchdog cảnh báo!", cls: "pill-danger", step: 0 },
  AGENT_RUNNING: { label: "Agent đang lập báo cáo...", cls: "pill-blue", step: 1 },
  WAITING_HEAD_REVIEW: { label: "Chờ Trưởng phòng kiểm tra", cls: "pill-warn", step: 1 },
  NEEDS_REVISION: { label: "Trưởng phòng trả sửa lại", cls: "pill-danger", step: 1 },
  SUBMITTED_TO_CHAIRMAN: { label: "Trưởng phòng đã check ➔ Trình Chủ tịch", cls: "pill-blue", step: 2 },
  CHAIRMAN_APPROVED: { label: "Chủ tịch đã duyệt phương án", cls: "pill-ok", step: 3 },
};

const PUNCTUALITY_LABEL: Record<string, { label: string; cls: string }> = {
  PENDING: { label: "Chờ lịch", cls: "pill" },
  ON_TIME: { label: "Đúng giờ SLA", cls: "pill-ok" },
  MANUAL_EARLY: { label: "Chạy sớm chủ động", cls: "pill-blue" },
  RECOVERED_LATE: { label: "Watchdog chạy bù", cls: "pill-warn" },
  OVERDUE: { label: "Trễ SLA", cls: "pill-danger" },
};

export default function AdsWatchdogPanel({
  onNotify,
  onDataChanged,
  compactMode = false,
}: AdsWatchdogPanelProps) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState("");
  const [viewingDoc, setViewingDoc] = useState<any>(null);

  const loadWatchdog = useCallback(async () => {
    try {
      const res = await fetch("/api/watchdog", { cache: "no-store" }).then((r) => r.json());
      if (res.ok) setData(res.data);
    } catch {
      // ignore transient poll error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadWatchdog();
    const timer = setInterval(() => {
      loadWatchdog();
    }, 30000);
    return () => clearInterval(timer);
  }, [loadWatchdog]);

  const callAction = async (payload: Record<string, any>, key: string, successMsg: string) => {
    setBusyKey(key);
    try {
      const res = await fetch("/api/watchdog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      if (res.data) setData(res.data);
      onNotify(successMsg);
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xử lý Watchdog Báo cáo Ads", true);
    } finally {
      setBusyKey("");
    }
  };

  const openReportPreview = async (relPath: string, title: string) => {
    if (!relPath) return;
    setViewingDoc({ loading: true, title, relative_path: relPath });
    try {
      const res = await fetch(`/api/deliverables?path=${encodeURIComponent(relPath)}`, { cache: "no-store" }).then((r) =>
        r.json()
      );
      if (!res.ok) throw new Error(res.error);
      setViewingDoc({ ...res.file, title, loading: false });
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Không mở được nội dung báo cáo Ads", true);
      setViewingDoc(null);
    }
  };

  const handleHeadApprove = (run: any) => {
    const note =
      window.prompt(
        `Trưởng phòng kiểm tra báo cáo [${run.short_label} ${run.date}] & Trình Chủ tịch.\nNhập ghi chú thẩm định (có thể bỏ trống để dùng mẫu chuẩn):`,
        "Đã kiểm tra số liệu Ads & đối soát Pancake, phương án hợp lý — Kính trình Chủ tịch duyệt."
      );
    if (note === null) return;
    callAction(
      { action: "HEAD_APPROVE_SUBMIT", run_key: run.run_key, note },
      `head-${run.run_key}`,
      `Trưởng phòng đã kiểm tra & trình báo cáo ${run.short_label} lên Bàn Chủ Tịch.`
    );
  };

  const handleHeadRevise = (run: any) => {
    const note = window.prompt(
      `Nhập yêu cầu chỉnh sửa gửi lại Agent ${run.agent_name} cho báo cáo [${run.short_label}]:`,
      "Kiểm tra lại chi tiết CPA nhóm Ads lỗ và bổ sung thêm phương án cắt ngân sách cụ thể."
    );
    if (note === null) return;
    callAction(
      { action: "HEAD_REQUEST_REVISION", run_key: run.run_key, note },
      `rev-${run.run_key}`,
      `Đã trả báo cáo ${run.short_label} yêu cầu Agent ${run.agent_name} chỉnh sửa lại.`
    );
  };

  const handleChairmanApprove = (run: any) => {
    const note = window.prompt(
      `Chủ tịch phê duyệt phương án triển khai của báo cáo [${run.short_label} ${run.date}]:`,
      "Đã xem & duyệt triển khai ngay các giải pháp đề xuất."
    );
    if (note === null) return;
    callAction(
      { action: "CHAIRMAN_APPROVE_PLAN", run_key: run.run_key, note },
      `ch-${run.run_key}`,
      `Chủ tịch đã phê duyệt phương án triển khai báo cáo ${run.short_label}.`
    );
  };

  if (loading && !data) {
    return (
      <div className="card">
        <p className="muted">Đang tải Watchdog Báo cáo Ads hàng ngày (07:30 · 12:00 · 20:00)...</p>
      </div>
    );
  }

  const todayRuns = data?.today_runs || [];
  const historyRuns = data?.history_runs || [];
  const logs = data?.watchdog_logs || [];
  const summary = data?.summary || {};
  const hourly = data?.hourly || {};
  const latestHourly = hourly?.latest_run || null;
  const hourlyAlerts = Array.isArray(hourly?.active_alerts) ? hourly.active_alerts : [];
  const mktTeams = data?.marketing_teams || null;

  const ALERT_STYLE: Record<string, { cls: string; bg: string; border: string }> = {
    CRITICAL_PAUSE: { cls: "pill-danger", bg: "#fef2f2", border: "#fecaca" },
    WARN_ADJUST: { cls: "pill-warn", bg: "#fffbeb", border: "#fde68a" },
    RND_OPTIMIZE: { cls: "pill-blue", bg: "#eff6ff", border: "#bfdbfe" },
    SCALE_UP: { cls: "pill-ok", bg: "#f0fdf4", border: "#bbf7d0" },
  };

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {/* HOURLY REALTIME ADS WATCHDOG (1H SELF-WAKEUP · META · GOOGLE · TIKTOK · ZALO) */}
      <div className="card">
        <div className="card-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <h2 style={{ display: "flex", alignItems: "center", gap: 8, margin: 0 }}>
              <AlertTriangle size={18} color="#b45309" /> Watchdog Ads Realtime (1 giờ/lần)
            </h2>
            <span className={`pill ${hourly?.enabled ? "pill-ok" : "pill-danger"}`}>
              {hourly?.enabled ? `Tự thức tỉnh mỗi ${hourly?.interval_minutes || 60}p · ${hourly?.next_run_countdown_label || ""}` : "Đã tắt Watchdog 1h"}
            </span>
          </div>
          <div className="btn-row">
            <button
              className="btn btn-primary btn-sm"
              disabled={busyKey === "hourly-now"}
              onClick={() =>
                callAction(
                  { action: "RUN_HOURLY_NOW", force_write_report: true },
                  "hourly-now",
                  "Nhóm Quảng Cáo đã thức tỉnh quét realtime 4 Ads Network và cập nhật cảnh báo."
                )
              }
            >
              <Play size={13} /> {busyKey === "hourly-now" ? "Đang quét 4 kênh..." : "Quét Realtime 1h ngay"}
            </button>
            <button
              className={`btn btn-sm ${hourly?.enabled ? "btn-secondary" : "btn-primary"}`}
              disabled={busyKey === "hourly-cfg"}
              onClick={() =>
                callAction(
                  { action: "UPDATE_HOURLY_CONFIG", enabled: !hourly?.enabled },
                  "hourly-cfg",
                  !hourly?.enabled ? "Đã bật Watchdog Ads tự thức tỉnh mỗi 1 tiếng." : "Đã tạm tắt Watchdog Ads 1 giờ/lần."
                )
              }
            >
              {hourly?.enabled ? "Watchdog 1h: BẬT" : "Watchdog 1h: TẮT"}
            </button>
          </div>
        </div>

        {/* Marketing 5-team coordination bar */}
        {mktTeams && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 12, fontSize: "0.76rem" }}>
            <span className="pill" style={{ fontWeight: 700 }}>GĐ Marketing: {mktTeams.director}</span>
            <span className="pill pill-warn">Ads Lead: {mktTeams.ads_lead}</span>
            <span className="pill pill-blue">RnD Lead: {mktTeams.rnd_lead}</span>
            {(mktTeams.teams || []).map((t: any) => (
              <span key={t.team} className="pill" style={{ fontSize: "0.72rem" }}>
                {t.team} ({t.count})
              </span>
            ))}
          </div>
        )}

        {/* 4 Ads Networks Realtime Strip */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(195px, 1fr))", gap: 10, marginBottom: 12 }}>
          {(latestHourly?.networks || [
            { network: "meta", label: "Facebook / Meta Ads", status: "NEEDS_TOKEN", spend_vnd: 0, orders: 0, roas: 0, campaigns_count: 0, adsets_count: 0 },
            { network: "google", label: "Google Ads", status: "NEEDS_TOKEN", spend_vnd: 0, orders: 0, roas: 0, campaigns_count: 0, adsets_count: 0 },
            { network: "tiktok", label: "TikTok Ads", status: "NEEDS_TOKEN", spend_vnd: 0, orders: 0, roas: 0, campaigns_count: 0, adsets_count: 0 },
            { network: "zalo", label: "Zalo Ads", status: "NEEDS_TOKEN", spend_vnd: 0, orders: 0, roas: 0, campaigns_count: 0, adsets_count: 0 },
          ]).map((net: any) => (
            <div
              key={net.network}
              style={{
                border: "1px solid var(--border-hairline)",
                borderRadius: 10,
                padding: "10px 12px",
                background: net.status === "LIVE_CONNECTED" ? "#f0fdf4" : "#f8fafc",
                display: "grid",
                gap: 4,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                <b style={{ fontSize: "0.84rem" }}>{net.label}</b>
                <span className={`pill ${net.status === "LIVE_CONNECTED" ? "pill-ok" : net.status === "API_ERROR" ? "pill-danger" : ""}`} style={{ fontSize: "0.68rem" }}>
                  {net.status === "LIVE_CONNECTED" ? "LIVE" : net.status === "API_ERROR" ? "Lỗi API" : "Chưa có Token"}
                </span>
              </div>
              {net.status === "LIVE_CONNECTED" ? (
                <div style={{ fontSize: "0.78rem", color: "#0f172a" }}>
                  Chi: <b>{fmtVnd(net.spend_vnd)}</b> · Đơn: <b>{net.orders}</b> · ROAS: <b>{net.roas}x</b>
                  <div className="muted" style={{ fontSize: "0.72rem" }}>
                    {net.campaigns_count} chiến dịch · {net.adsets_count} nhóm QC
                  </div>
                </div>
              ) : (
                <div className="muted" style={{ fontSize: "0.73rem" }}>
                  {net.error || "Chưa nạp API token"}
                  {net.last_success_at ? ` · Thành công cuối: ${net.last_success_at}` : ""}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Latest Hourly Adjustment Plan & Report Link */}
        {latestHourly && (
          <div style={{ border: "1px solid #e2e8f0", borderRadius: 10, padding: "10px 12px", background: "#ffffff", marginBottom: 12 }}>
            <div className="row-head" style={{ alignItems: "center", marginBottom: 6 }}>
              <div style={{ fontSize: "0.82rem", fontWeight: 700, color: "#0f172a" }}>
                Phiên gần nhất ({latestHourly.executed_at}) · {latestHourly.agent_name} ({latestHourly.employee_code})
                {latestHourly.data_coverage && (
                  <span
                    className={`pill ${
                      latestHourly.data_coverage.error_networks > 0 ||
                      (latestHourly.data_coverage.pos_configured && latestHourly.data_coverage.pos_ok === false) ||
                      !latestHourly.data_coverage.safe_to_evaluate_all
                        ? "pill-danger"
                        : "pill-ok"
                    }`}
                    style={{ marginLeft: 8, fontSize: "0.68rem" }}
                  >
                    Độ phủ: {latestHourly.data_coverage.connected_networks}/{latestHourly.data_coverage.total_networks} LIVE
                    {latestHourly.data_coverage.error_networks > 0 ? ` · ${latestHourly.data_coverage.error_networks} lỗi API` : ""}
                    {latestHourly.data_coverage.pos_configured && latestHourly.data_coverage.pos_ok === false
                      ? " · Lỗi đối soát POS"
                      : ""}
                  </span>
                )}
              </div>
              <div className="btn-row">
                <span className="pill pill-danger">
                  Tắt ngay: {latestHourly.alerts_summary?.critical_pause || 0} ({fmtVnd(latestHourly.alerts_summary?.total_loss_spend_vnd || 0)})
                </span>
                <span className="pill pill-warn">Điều chỉnh: {latestHourly.alerts_summary?.warn_adjust || 0}</span>
                <span className="pill pill-blue">RnD: {latestHourly.alerts_summary?.rnd_optimize || 0}</span>
                <span className="pill pill-ok">Scale: {latestHourly.alerts_summary?.scale_up || 0}</span>
                {latestHourly.report_relative_path && (
                  <a
                    className="btn btn-secondary btn-sm"
                    href={`/api/deliverables/export?path=${encodeURIComponent(latestHourly.report_relative_path)}&format=docs&inline=1`}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ textDecoration: "none" }}
                  >
                    <Eye size={12} /> Xem báo cáo giờ
                  </a>
                )}
              </div>
            </div>
            {latestHourly.pos_store_summary?.ok && (
              <div className="muted" style={{ fontSize: "0.75rem", marginBottom: 6 }}>
                POS toàn cửa hàng (tách riêng): <b>{latestHourly.pos_store_summary.confirmed_orders}</b> đơn (
                <b>{fmtVnd(latestHourly.pos_store_summary.confirmed_revenue_vnd)}</b>) · Khớp Meta ad_id:{" "}
                <b>{latestHourly.pos_store_summary.meta_attributed_orders}</b> đơn
              </div>
            )}
            {(latestHourly.adjustment_plan || []).length > 0 && (
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: "0.8rem", lineHeight: 1.5 }}>
                {latestHourly.adjustment_plan.map((item: string, idx: number) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Active Hourly Loss & Inefficient Campaign/Adset Alerts */}
        {hourlyAlerts.length > 0 ? (
          <div style={{ display: "grid", gap: 8 }}>
            <div style={{ fontWeight: 700, fontSize: "0.83rem", color: "#991b1b" }}>
              Cảnh báo Chiến dịch / Nhóm QC ({hourlyAlerts.length})
            </div>
            {hourlyAlerts.slice(0, 12).map((a: any) => {
              const st = ALERT_STYLE[a.severity] || ALERT_STYLE.WARN_ADJUST;
              return (
                <div
                  key={a.alert_id}
                  style={{
                    border: `1px solid ${st.border}`,
                    background: st.bg,
                    borderRadius: 10,
                    padding: "10px 12px",
                    display: "grid",
                    gap: 5,
                    fontSize: "0.8rem",
                  }}
                >
                  <div className="row-head" style={{ alignItems: "center" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span className={`pill ${st.cls}`} style={{ fontWeight: 700 }}>{a.action_label}</span>
                      {a.stale_due_to_api_error && (
                        <span className="pill pill-warn" style={{ fontSize: "0.68rem" }}>CHỜ ĐỐI SOÁT (API LỖI)</span>
                      )}
                      <span className="pill">{a.network_label}</span>
                      <b>{a.adset_name ? `${a.campaign_name} › ${a.adset_name}` : a.campaign_name}</b>
                    </div>
                    <span className="pill" style={{ fontSize: "0.7rem" }}>
                      {a.assigned_team} · {a.status}
                    </span>
                  </div>
                  <div>
                    <b>Chi:</b> {fmtVnd(a.spend_vnd)} · <b>TN:</b> {a.messages} ({(a.cost_per_msg_vnd || 0).toLocaleString("vi-VN")}đ) · <b>Đơn:</b> {a.orders} · <b>ROAS:</b> {a.roas}x · <b>CTR:</b> {a.ctr_pct}%
                  </div>
                  <div style={{ color: "#334155" }}>{a.reason} <b>➔ {a.recommended_action}</b></div>
                  {a.status === "OPEN" && (
                    <div className="btn-row">
                      <button
                        className="btn btn-secondary btn-sm"
                        disabled={busyKey === `alt-rnd-${a.alert_id}`}
                        onClick={() =>
                          callAction(
                            { action: "ACKNOWLEDGE_ALERT", alert_id: a.alert_id, status: "SENT_TO_RND", note: "Giao Nhóm RnD phân tích sâu Adset/Target" },
                            `alt-rnd-${a.alert_id}`,
                            `Đã chuyển ${a.adset_name || a.campaign_name} sang Nhóm RnD tối ưu.`
                          )
                        }
                      >
                        Chuyển RnD
                      </button>
                      {(a.severity === "CRITICAL_PAUSE" || a.severity === "WARN_ADJUST") && (
                        <button
                          className="btn btn-danger btn-sm"
                          disabled={busyKey === `alt-pause-${a.alert_id}`}
                          onClick={() =>
                            callAction(
                              { action: "ACKNOWLEDGE_ALERT", alert_id: a.alert_id, status: "APPROVED_PAUSE", note: "Duyệt tắt / hạ ngân sách" },
                              `alt-pause-${a.alert_id}`,
                              `Đã xác nhận duyệt tắt/điều chỉnh ${a.adset_name || a.campaign_name}.`
                            )
                          }
                        >
                          Duyệt Tắt / Hạ NS
                        </button>
                      )}
                      <button
                        className="btn btn-primary btn-sm"
                        disabled={busyKey === `alt-ok-${a.alert_id}`}
                        onClick={() =>
                          callAction(
                            { action: "ACKNOWLEDGE_ALERT", alert_id: a.alert_id, status: "RESOLVED", note: "Đã xử lý" },
                            `alt-ok-${a.alert_id}`,
                            `Đã đóng cảnh báo ${a.alert_id}.`
                          )
                        }
                      >
                        <Check size={12} /> Đã xử lý
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="muted" style={{ fontSize: "0.8rem" }}>
            {latestHourly ? "Không có cảnh báo chiến dịch lỗ trong phiên gần nhất." : "Bấm 'Quét Realtime 1h ngay' để kích hoạt phiên đầu tiên."}
          </div>
        )}
      </div>

      {/* WATCHDOG LIVE STATUS & CONTROLS (3 DAILY SLOTS) */}
      <div className="card">
        <div className="card-head">
          <div>
            <h2 style={{ display: "flex", alignItems: "center", gap: 8, margin: 0 }}>
              <ShieldCheck size={18} color="#135638" /> Báo Cáo Ads Hàng Ngày (07:30 · 12:00 · 20:00)
            </h2>
          </div>
          <div className="btn-row">
            <span className={`pill ${data?.enabled ? "pill-ok" : "pill-danger"}`}>
              {data?.enabled ? "Watchdog LIVE (60s)" : "Đang tắt Watchdog"}
            </span>
            <button
              className="btn btn-secondary btn-sm"
              disabled={busyKey === "tick"}
              onClick={() =>
                callAction(
                  { action: "TICK_NOW" },
                  "tick",
                  "Watchdog đã quét kiểm tra toàn bộ khung giờ 07:30 · 12:00 · 20:00."
                )
              }
            >
              <RefreshCw size={13} /> Quét Watchdog ngay
            </button>
            <button
              className={`btn btn-sm ${data?.auto_dispatch_on_time ? "btn-primary" : "btn-secondary"}`}
              disabled={busyKey === "cfg"}
              onClick={() =>
                callAction(
                  { action: "UPDATE_CONFIG", auto_dispatch_on_time: !data?.auto_dispatch_on_time },
                  "cfg",
                  !data?.auto_dispatch_on_time
                    ? "Đã bật Tự động kích Agent nộp báo cáo đúng 07:30 · 12:00 · 20:00."
                    : "Đã tắt tự động chạy (Watchdog sẽ cảnh báo đỏ nếu trễ giờ)."
                )
              }
            >
              {data?.auto_dispatch_on_time ? "Tự kích đúng giờ: BẬT" : "Tự kích đúng giờ: TẮT"}
            </button>
          </div>
        </div>

        <div className="metric-grid" style={{ marginBottom: 0 }}>
          <div className="metric-card">
            <div className="metric-label">Giờ hệ thống (Việt Nam)</div>
            <div className="metric-value" style={{ fontSize: "1.18rem", color: "#135638" }}>
              {data?.now_ict?.slice(11, 16) || "--:--"}
            </div>
            <div className="metric-sub">Ngày {data?.today_date} · Nhịp tim #{data?.heartbeat_count || 0}</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Khung giờ Watchdog kế tiếp</div>
            <div className="metric-value" style={{ fontSize: "1.18rem", color: "var(--accent-blue)" }}>
              {data?.next_slot?.scheduled_time || "20:00"}
            </div>
            <div className="metric-sub">
              {data?.next_slot?.short_label} ({data?.next_slot?.countdown_label})
            </div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Chờ Trưởng phòng kiểm tra</div>
            <div className="metric-value" style={{ color: (summary.waiting_head_review || 0) > 0 ? "var(--signal-warn)" : "var(--signal-ok)" }}>
              {summary.waiting_head_review || 0}
            </div>
            <div className="metric-sub">Kiểm số liệu Ads + phương án trước khi trình</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Đã trình Chủ tịch / Đã duyệt</div>
            <div className="metric-value" style={{ color: "var(--accent-blue)" }}>
              {summary.submitted_to_chairman || 0} / {summary.chairman_approved || 0}
            </div>
            <div className="metric-sub">
              {(summary.overdue_alerts || 0) > 0 ? `${summary.overdue_alerts} khung trễ giờ!` : "0 cảnh báo trễ hạn SLA"}
            </div>
          </div>
        </div>
      </div>

      {/* TODAY'S 3 DAILY ADS REPORT SLOTS (07:30 · 12:00 · 20:00) */}
      <div className="bulletin-board">
        <div className="card-head">
          <h2>Báo cáo Ads hôm nay ({data?.today_date})</h2>
        </div>

        <div style={{ display: "grid", gap: 12 }}>
          {todayRuns.map((run: any) => {
            const wf = WORKFLOW_META[run.workflow_status] || WORKFLOW_META.SCHEDULED;
            const punc = PUNCTUALITY_LABEL[run.punctuality] || PUNCTUALITY_LABEL.PENDING;
            const hasReport = Boolean(run.report_relative_path);
            const m = run.metrics_snapshot || {};

            return (
              <div
                key={run.run_key}
                style={{
                  border: "1px solid var(--border-hairline)",
                  borderRadius: 12,
                  padding: 15,
                  background: "#ffffff",
                  display: "grid",
                  gap: 10,
                }}
              >
                {/* Header Row */}
                <div className="row-head" style={{ alignItems: "center" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span className="pill" style={{ fontWeight: 700 }}>
                      <Clock size={12} /> {run.scheduled_time}
                    </span>
                    <b style={{ fontSize: "0.96rem" }}>{run.title}</b>
                  </div>
                  <div className="btn-row">
                    <span className={`pill ${punc.cls}`}>{punc.label}</span>
                    <span className={`pill ${wf.cls}`}>{wf.label}</span>
                  </div>
                </div>

                {/* 3-Step Visual Approval Pipeline */}
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: "0.78rem" }}>
                  <span className={`pill ${wf.step >= 1 ? "pill-ok" : ""}`}>
                    1. Agent ({run.agent_name} · {run.employee_code}) {wf.step >= 1 ? "✓ Đã nộp" : "Chờ nộp"}
                  </span>
                  <span>➔</span>
                  <span className={`pill ${wf.step >= 2 ? "pill-ok" : wf.step === 1 ? "pill-warn" : ""}`}>
                    2. Trưởng phòng kiểm tra {wf.step >= 2 ? "✓ Đã check & trình" : wf.step === 1 ? "● Đang chờ check" : "Chưa tới bước"}
                  </span>
                  <span>➔</span>
                  <span className={`pill ${wf.step >= 3 ? "pill-ok" : wf.step === 2 ? "pill-blue" : ""}`}>
                    3. Chủ tịch xem &amp; duyệt {wf.step >= 3 ? "✓ Đã duyệt phương án" : wf.step === 2 ? "● Chờ Chủ tịch xem" : "Chưa trình"}
                  </span>
                </div>

                <div className="muted" style={{ fontSize: "0.82rem" }}>{run.scope}</div>

                {/* Real Measured Ads Metrics & Action Plan */}
                {hasReport && (
                  <>
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fit, minmax(135px, 1fr))",
                        gap: 8,
                        background: "#f8fafc",
                        border: "1px solid var(--border-hairline)",
                        borderRadius: 10,
                        padding: 10,
                      }}
                    >
                      <div>
                        <div className="muted" style={{ fontSize: "0.72rem" }}>Chi phí Ads</div>
                        <b>{fmtVnd(m.spend_vnd)}</b>
                      </div>
                      <div>
                        <div className="muted" style={{ fontSize: "0.72rem" }}>Doanh thu</div>
                        <b style={{ color: "var(--accent-blue)" }}>{fmtVnd(m.revenue_vnd)}</b>
                      </div>
                      <div>
                        <div className="muted" style={{ fontSize: "0.72rem" }}>ROAS · %Ads/DT</div>
                        <b>{m.roas}x · {m.ads_to_rev_pct}%</b>
                      </div>
                      <div>
                        <div className="muted" style={{ fontSize: "0.72rem" }}>Tin nhắn / Giá Msg</div>
                        <b>{(m.messages || 0).toLocaleString("vi-VN")} / {(m.cost_per_msg_vnd || 0).toLocaleString("vi-VN")}đ</b>
                      </div>
                      <div>
                        <div className="muted" style={{ fontSize: "0.72rem" }}>Đơn chốt / Lãi ước tính</div>
                        <b style={{ color: (m.est_net_profit_vnd || 0) >= 0 ? "var(--signal-ok)" : "var(--signal-danger)" }}>
                          {m.orders} đơn · {(m.est_net_profit_vnd || 0) >= 0 ? "+" : ""}{fmtVnd(m.est_net_profit_vnd)}
                        </b>
                      </div>
                    </div>

                    {(run.action_plan_bullets || []).length > 0 && (
                      <div style={{ background: "#ffffff", border: "1px solid #e2e8f0", borderRadius: 10, padding: "10px 12px" }}>
                        <div style={{ fontWeight: 700, fontSize: "0.82rem", color: "#135638", marginBottom: 4 }}>
                          Phương án &amp; Giải pháp triển khai tiếp theo:
                        </div>
                        <ul style={{ margin: 0, paddingLeft: 18, fontSize: "0.82rem", lineHeight: 1.5, color: "#09090b" }}>
                          {run.action_plan_bullets.map((b: string, idx: number) => (
                            <li key={idx}>{b}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                )}

                {run.head_review_note && (
                  <div className={run.workflow_status === "NEEDS_REVISION" ? "issue-note-box" : "director-note-box"} style={{ fontSize: "0.81rem" }}>
                    <b>{run.head_checked_by || "Trưởng phòng"} ({run.head_checked_at}):</b> {run.head_review_note}
                  </div>
                )}

                {run.chairman_decision_note && (
                  <div className="director-note-box" style={{ fontSize: "0.81rem" }}>
                    <CheckCircle2 size={13} style={{ display: "inline", marginRight: 5 }} />
                    <b>Chủ tịch duyệt ({run.chairman_approved_at}):</b> {run.chairman_decision_note}
                  </div>
                )}

                {/* Action Buttons */}
                <div className="btn-row">
                  {hasReport && (
                    <>
                      <a
                        className="btn btn-primary btn-sm"
                        href={`/api/deliverables/export?path=${encodeURIComponent(run.report_relative_path)}&format=docs&inline=1`}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ textDecoration: "none" }}
                      >
                        <Eye size={13} /> Xem báo cáo
                      </a>
                      <a
                        className="btn btn-secondary btn-sm"
                        href={`/api/deliverables/export?path=${encodeURIComponent(run.report_relative_path)}&format=docx`}
                      >
                        <Download size={12} /> Word
                      </a>
                      <a
                        className="btn btn-secondary btn-sm"
                        href={`/api/deliverables/export?path=${encodeURIComponent(run.report_relative_path)}&format=xlsx`}
                      >
                        <FileSpreadsheet size={12} /> Excel
                      </a>
                    </>
                  )}

                  {/* Trigger / Regenerate Slot Report */}
                  <button
                    className={`btn btn-sm ${hasReport ? "btn-secondary" : "btn-primary"}`}
                    disabled={busyKey === `run-${run.run_key}`}
                    onClick={() =>
                      callAction(
                        { action: "RUN_SLOT_NOW", slot_id: run.slot_id, date: run.date },
                        `run-${run.run_key}`,
                        `Agent ${run.agent_name} đã hoàn tất lập báo cáo ${run.short_label} và gửi Trưởng phòng kiểm tra.`
                      )
                    }
                  >
                    <Play size={12} /> {busyKey === `run-${run.run_key}` ? "Đang lập..." : hasReport ? "Agent cập nhật lại" : "Chạy báo cáo ngay"}
                  </button>

                  {/* Tier 1: Trưởng phòng Check & Trình Chủ tịch */}
                  {(run.workflow_status === "WAITING_HEAD_REVIEW" || run.workflow_status === "NEEDS_REVISION") && (
                    <>
                      <button
                        className="btn btn-primary btn-sm"
                        disabled={busyKey === `head-${run.run_key}`}
                        onClick={() => handleHeadApprove(run)}
                      >
                        <Send size={12} /> Trưởng phòng kiểm tra &amp; Trình Chủ tịch
                      </button>
                      <button
                        className="btn btn-danger btn-sm"
                        disabled={busyKey === `rev-${run.run_key}`}
                        onClick={() => handleHeadRevise(run)}
                      >
                        <RotateCcw size={12} /> Trả Agent sửa lại
                      </button>
                    </>
                  )}

                  {/* Tier 2: Chủ tịch xem & phê duyệt phương án */}
                  {run.workflow_status === "SUBMITTED_TO_CHAIRMAN" && (
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={busyKey === `ch-${run.run_key}`}
                      onClick={() => handleChairmanApprove(run)}
                    >
                      <Check size={13} /> Chủ tịch duyệt phương án triển khai
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* WATCHDOG AUDIT LOG & HISTORY (FULL MODE ONLY) */}
      {!compactMode && (
        <div className="grid-2">
          <div className="card">
            <div className="card-head">
              <h2>Nhật ký Watchdog ({logs.length})</h2>
            </div>
            {logs.length === 0 ? (
              <p className="muted">Chưa có nhật ký Watchdog.</p>
            ) : (
              <div className="list-stack">
                {logs.slice(0, 10).map((lg: any, idx: number) => (
                  <div className="list-row" key={idx} style={{ padding: "7px 0" }}>
                    <div className="row-head">
                      <span style={{ fontSize: "0.82rem" }}>
                        {lg.level === "WARN" && <AlertTriangle size={12} color="#dc2626" style={{ display: "inline", marginRight: 5 }} />}
                        {lg.message}
                      </span>
                      <span className="muted" style={{ fontSize: "0.73rem", whiteSpace: "nowrap" }}>{lg.timestamp}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Lịch sử báo cáo ({historyRuns.length})</h2>
            </div>
            {historyRuns.length === 0 ? (
              <p className="muted">Chưa có lịch sử.</p>
            ) : (
              <div className="list-stack">
                {historyRuns.slice(0, 10).map((h: any) => (
                  <div className="list-row" key={h.run_key} style={{ padding: "7px 0" }}>
                    <div className="row-head">
                      <div>
                        <code>{h.date} · {h.scheduled_time}</code> <b>{h.short_label}</b>
                      </div>
                      {h.report_relative_path && (
                        <a
                          className="btn btn-secondary btn-sm"
                          href={`/api/deliverables/export?path=${encodeURIComponent(h.report_relative_path)}&format=docs&inline=1`}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ textDecoration: "none" }}
                        >
                          <Eye size={12} /> Xem
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 1-CLICK OFFICE DOCS REPORT VIEWER MODAL */}
      {viewingDoc && (
        <div className="modal-backdrop" onClick={() => setViewingDoc(null)}>
          <div className="modal-sheet" style={{ width: "min(960px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 style={{ margin: 0 }}>{viewingDoc.title || "Báo cáo Ads"}</h2>
              <div className="btn-row">
                <a className="btn btn-secondary btn-sm" href={`/api/deliverables/export?path=${encodeURIComponent(viewingDoc.relative_path)}&format=docx`}>
                  <Download size={12} /> Word (.docx)
                </a>
                <a className="btn btn-secondary btn-sm" href={`/api/deliverables/export?path=${encodeURIComponent(viewingDoc.relative_path)}&format=xlsx`}>
                  <FileSpreadsheet size={12} /> Excel (.xlsx)
                </a>
                <button className="btn btn-ghost btn-sm" onClick={() => setViewingDoc(null)}><X size={16} /></button>
              </div>
            </div>
            <div className="modal-body" style={{ maxHeight: "74vh", overflowY: "auto" }}>
              {viewingDoc.loading ? (
                <p className="muted">Đang mở báo cáo Ads chuẩn Office Docs...</p>
              ) : viewingDoc.docs_html ? (
                <div className="office-docs-paper" dangerouslySetInnerHTML={{ __html: viewingDoc.docs_html }} />
              ) : (
                <pre style={{ whiteSpace: "pre-wrap", fontSize: "0.84rem" }}>{viewingDoc.content || ""}</pre>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
