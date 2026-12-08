"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  Factory,
  FileSpreadsheet,
  FolderOpen,
  RefreshCw,
  ShieldCheck,
  Trash2,
  TrendingDown,
  TrendingUp,
  Users,
  Wallet,
  X,
} from "lucide-react";
import AdsWatchdogPanel from "./AdsWatchdogPanel";

export type ChairmanReportLeafKey =
  | "bao-cao-ads-hang-ngay"
  | "ho-so-trinh-duyet"
  | "doanh-thu-hang-ngay"
  | "chi-phi-hang-ngay"
  | "kinh-doanh-nhan-vien"
  | "san-xuat-kho-xuong";

const CATEGORY_TABS: Array<{ key: ChairmanReportLeafKey; label: string; slug: string }> = [
  { key: "bao-cao-ads-hang-ngay", label: "Báo cáo Ads 7h30 · 12h · 20h", slug: "bao-cao-ads-hang-ngay" },
  { key: "ho-so-trinh-duyet", label: "Hồ sơ & Báo cáo gửi lên", slug: "ho-so-trinh-duyet" },
  { key: "doanh-thu-hang-ngay", label: "Doanh thu hàng ngày", slug: "doanh-thu-hang-ngay" },
  { key: "chi-phi-hang-ngay", label: "Chi phí hàng ngày & Lãi/Lỗ", slug: "chi-phi-hang-ngay" },
  { key: "kinh-doanh-nhan-vien", label: "Kinh doanh & Nhân viên", slug: "kinh-doanh-nhan-vien" },
  { key: "san-xuat-kho-xuong", label: "Sản xuất · Xưởng · Kho", slug: "san-xuat-kho-xuong" },
];

function fmtVnd(val: number): string {
  const n = Number(val) || 0;
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1_000_000_000) return `${sign}${(abs / 1_000_000_000).toFixed(2)} tỷ`;
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)} tr`;
  return `${sign}${Math.round(abs).toLocaleString("vi-VN")} đ`;
}

function fmtExactVnd(val: number): string {
  return `${Math.round(Number(val) || 0).toLocaleString("vi-VN")} đ`;
}

interface ChairmanReportsPanelProps {
  initialLeaf?: string;
  initialReportSlug?: string;
  onNavigatePath: (href: string) => void;
  onEscalationDecision: (escId: string, decision: "APPROVED" | "REJECTED") => Promise<void>;
  onNotify: (msg: string, err?: boolean) => void;
  onDataChanged: () => Promise<void>;
}

export default function ChairmanReportsPanel({
  initialLeaf,
  initialReportSlug,
  onNavigatePath,
  onEscalationDecision,
  onNotify,
  onDataChanged,
}: ChairmanReportsPanelProps) {
  const validLeaf = (val?: string): ChairmanReportLeafKey => {
    if (
      val === "bao-cao-ads-hang-ngay" ||
      val === "doanh-thu-hang-ngay" ||
      val === "chi-phi-hang-ngay" ||
      val === "kinh-doanh-nhan-vien" ||
      val === "san-xuat-kho-xuong" ||
      val === "ho-so-trinh-duyet"
    ) {
      return val;
    }
    return "bao-cao-ads-hang-ngay";
  };

  const [activeLeaf, setActiveLeaf] = useState<ChairmanReportLeafKey>(validLeaf(initialLeaf));
  const [hub, setHub] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [deptFilter, setDeptFilter] = useState("ALL");
  const [readFilter, setReadFilter] = useState<"ALL" | "UNREAD" | "READ">("ALL");
  const [docSearch, setDocSearch] = useState("");
  const [docPage, setDocPage] = useState(1);
  const [deletingDoc, setDeletingDoc] = useState("");
  const [pnlFilter, setPnlFilter] = useState<"ALL" | "WIN" | "LOSS">("ALL");
  const [busyEsc, setBusyEsc] = useState("");
  const [syncingLive, setSyncingLive] = useState(false);

  const DOCS_PAGE_SIZE = 10;

  useEffect(() => {
    setDocPage(1);
  }, [deptFilter, readFilter, docSearch]);

  // 1-Click Office Docs Viewer Modal
  const [viewingDoc, setViewingDoc] = useState<any>(null);
  const [viewerLoading, setViewerLoading] = useState(false);

  useEffect(() => {
    setActiveLeaf(validLeaf(initialLeaf));
  }, [initialLeaf]);

  const loadHub = useCallback(async () => {
    try {
      const res = await fetch("/api/chairman/reports", { cache: "no-store" }).then((r) => r.json());
      if (res.ok) setHub(res.data);
    } catch {
      // ignore transient error
    } finally {
      setLoading(false);
    }
  }, []);

  const syncLiveFinancials = useCallback(async () => {
    if (syncingLive) return;
    setSyncingLive(true);
    try {
      const res = await fetch("/api/watchdog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "RUN_HOURLY_NOW",
          force_write_report: false,
          actor: "Chủ tịch cập nhật số liệu Doanh thu & Chi phí Live",
        }),
      }).then((r) => r.json());
      if (!res.ok) {
        throw new Error(res.error || "Không kéo được dữ liệu Live từ Meta × Pancake POS");
      }
      await loadHub();
      onNotify("Đã đồng bộ số liệu Doanh thu & Chi phí LIVE mới nhất từ Meta Ads × Pancake POS.");
    } catch (err: any) {
      onNotify(err?.message || "Lỗi cập nhật số liệu Live", true);
    } finally {
      setSyncingLive(false);
    }
  }, [syncingLive, loadHub, onNotify]);

  useEffect(() => {
    loadHub();
  }, [loadHub]);

  const openReportDoc = useCallback(
    async (doc: any, syncUrl = true) => {
      setViewerLoading(true);
      setViewingDoc({ ...doc, loading: true, docs_html: "", content: "" });
      if (syncUrl && doc.seo_slug) {
        onNavigatePath(`/ban-chu-tich/bao-cao/xem/${doc.seo_slug}`);
      }
      try {
        const res = await fetch(
          `/api/deliverables?path=${encodeURIComponent(doc.relative_path)}`,
          { cache: "no-store" }
        ).then((r) => r.json());
        if (!res.ok) throw new Error(res.error);
        setViewingDoc({
          ...doc,
          ...res.file,
          loading: false,
        });
        await loadHub();
        await onDataChanged();
      } catch (err: any) {
        onNotify(err?.message || "Không mở được nội dung báo cáo", true);
        setViewingDoc(null);
      } finally {
        setViewerLoading(false);
      }
    },
    [loadHub, onDataChanged, onNavigatePath, onNotify]
  );

  // Auto-open specific report if user visits /ban-chu-tich/bao-cao/xem/[reportSlug]
  useEffect(() => {
    if (!initialReportSlug || !hub?.submitted_reports?.length) return;
    if (viewingDoc?.seo_slug === initialReportSlug) return;
    const found = hub.submitted_reports.find((r: any) => r.seo_slug === initialReportSlug);
    if (found) {
      openReportDoc(found, false);
    }
  }, [initialReportSlug, hub, viewingDoc?.seo_slug, openReportDoc]);

  const switchLeaf = (next: ChairmanReportLeafKey) => {
    setActiveLeaf(next);
    setViewingDoc(null);
    onNavigatePath(`/ban-chu-tich/bao-cao/${next}`);
  };

  const handleDecision = async (escId: string, decision: "APPROVED" | "REJECTED") => {
    setBusyEsc(escId);
    try {
      await onEscalationDecision(escId, decision);
      await loadHub();
    } finally {
      setBusyEsc("");
    }
  };

  const handleDeleteReport = async (doc: { relative_path: string; title?: string; filename?: string }) => {
    const label = doc.title || doc.filename || "báo cáo này";
    if (!window.confirm(`Xác nhận xóa vĩnh viễn báo cáo "${label}"?`)) return;
    setDeletingDoc(doc.relative_path);
    try {
      const res = await fetch(`/api/deliverables?path=${encodeURIComponent(doc.relative_path)}`, {
        method: "DELETE",
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error || "Không xóa được báo cáo.");
      onNotify(`Đã xóa báo cáo "${label}".`);
      if (viewingDoc?.relative_path === doc.relative_path) {
        setViewingDoc(null);
      }
      await loadHub();
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xóa báo cáo", true);
    } finally {
      setDeletingDoc("");
    }
  };

  const filteredDocs = useMemo(() => {
    const list = hub?.submitted_reports || [];
    return list.filter((d: any) => {
      if (deptFilter !== "ALL" && d.department_id !== deptFilter) return false;
      if (readFilter === "UNREAD" && d.is_read) return false;
      if (readFilter === "READ" && !d.is_read) return false;
      if (docSearch.trim()) {
        const q = docSearch.toLowerCase();
        if (!`${d.title} ${d.filename} ${d.department_name} ${d.author_label} ${d.category_label}`.toLowerCase().includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [hub, deptFilter, readFilter, docSearch]);

  const totalDocPages = Math.max(1, Math.ceil(filteredDocs.length / DOCS_PAGE_SIZE));
  const safeDocPage = Math.min(docPage, totalDocPages);
  const pagedDocs = useMemo(
    () => filteredDocs.slice((safeDocPage - 1) * DOCS_PAGE_SIZE, safeDocPage * DOCS_PAGE_SIZE),
    [filteredDocs, safeDocPage]
  );

  const filteredPnl = useMemo(() => {
    const rows = hub?.product_pnl || [];
    if (pnlFilter === "WIN") return rows.filter((r: any) => r.net_profit_vnd > 0);
    if (pnlFilter === "LOSS") return rows.filter((r: any) => r.net_profit_vnd < 0);
    return rows;
  }, [hub, pnlFilter]);

  const activeTabMeta = CATEGORY_TABS.find((t) => t.key === activeLeaf) || CATEGORY_TABS[0];

  if (loading && !hub) {
    return (
      <div className="card">
        <p className="muted">Đang tổng hợp Báo cáo trình Chủ tịch (Doanh thu · Chi phí · Kinh doanh · 12 Phòng ban)...</p>
      </div>
    );
  }

  const totals = hub?.period_totals || {};
  const latestDay = hub?.latest_day || null;
  const dailyMetrics = hub?.daily_metrics || [];
  const humanLabor = hub?.human_labor_summary || null;
  const maxDailyRev = Math.max(1, ...dailyMetrics.map((d: any) => d.revenue_vnd || 0));
  const pendingDecisions = hub?.pending_decisions || [];
  const deptRollup = hub?.department_rollup || [];
  const pancake7d = hub?.pancake_7d || null;
  const sc = hub?.supply_chain_summary || {};

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {/* CHA -> CON -> LÁ BREADCRUMB */}
      <div className="slug-breadcrumb-bar">
        <div className="slug-breadcrumb-trail">
          <Link href="/ban-chu-tich" onClick={(e) => { e.preventDefault(); onNavigatePath("/ban-chu-tich"); }}>
            Bàn Chủ Tịch
          </Link>
          <ChevronRight size={13} />
          <Link href="/ban-chu-tich/bao-cao" onClick={(e) => { e.preventDefault(); switchLeaf("ho-so-trinh-duyet"); }}>
            Báo cáo trình Chủ tịch
          </Link>
          <ChevronRight size={13} />
          <strong>{activeTabMeta.label}</strong>
          {viewingDoc && (
            <>
              <ChevronRight size={13} />
              <span className="pill pill-blue">{viewingDoc.title || "Chi tiết báo cáo"}</span>
            </>
          )}
        </div>
        <div className="btn-row">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={syncingLive}
            onClick={syncLiveFinancials}
            title="Kéo ngay số liệu Chi phí Ads & Doanh thu hôm nay từ Meta Graph API × Pancake POS"
          >
            <RefreshCw size={13} /> {syncingLive ? "Đang kéo Live..." : "Cập nhật Live (Meta × POS)"}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => loadHub()}>
            <RefreshCw size={13} /> Làm mới số liệu
          </button>
        </div>
      </div>

      {/* TOP 4 EXECUTIVE KPI CARDS */}
      <div className="metric-grid">
        <div className="metric-card" style={{ cursor: "pointer" }} onClick={() => switchLeaf("doanh-thu-hang-ngay")}>
          <div className="metric-label">Doanh thu ghi nhận ({totals.days_count || 0} ngày gần nhất)</div>
          <div className="metric-value" style={{ color: "var(--accent-blue)" }}>
            {hub?.has_real_daily_financials ? fmtVnd(totals.revenue_vnd) : `${hub?.submitted_reports?.length || 0} báo cáo`}
          </div>
          <div className="metric-sub">
            {latestDay
              ? `Ngày ${latestDay.date}: ${fmtVnd(latestDay.revenue_vnd)} (${latestDay.orders} đơn)`
              : "Bấm xem chi tiết báo cáo kinh doanh"}
          </div>
        </div>

        <div className="metric-card" style={{ cursor: "pointer" }} onClick={() => switchLeaf("chi-phi-hang-ngay")}>
          <div className="metric-label">Tổng chi phí (Ads + GV 30% + Ship)</div>
          <div className="metric-value" style={{ color: "#b45309" }}>
            {hub?.has_real_daily_financials ? fmtVnd(totals.total_cost_vnd) : "Theo phòng"}
          </div>
          <div className="metric-sub">
            {hub?.has_real_daily_financials
              ? `Riêng Ads: ${fmtVnd(totals.ads_spend_vnd)} (${totals.avg_ads_to_rev_pct}% DT · ROAS ${totals.avg_roas}x)`
              : "Xem báo cáo tài chính chi tiết"}
          </div>
        </div>

        <div className="metric-card" style={{ cursor: "pointer" }} onClick={() => switchLeaf("chi-phi-hang-ngay")}>
          <div className="metric-label">Lợi nhuận ròng thực (Sau Lương &amp; BH)</div>
          <div
            className="metric-value"
            style={{
              color:
                ((humanLabor?.has_human_staff ? totals.net_profit_after_human_labor_vnd : totals.est_net_profit_vnd) || 0) >= 0
                  ? "var(--signal-ok)"
                  : "var(--signal-danger)",
            }}
          >
            {hub?.has_real_daily_financials
              ? fmtVnd(humanLabor?.has_human_staff ? totals.net_profit_after_human_labor_vnd : totals.est_net_profit_vnd)
              : "LIVE"}
          </div>
          <div className="metric-sub">
            {hub?.has_real_daily_financials
              ? humanLabor?.has_human_staff
                ? `Biên ròng sau lương: ${totals.net_margin_after_human_pct}% · Lương+BH: ${fmtVnd(totals.human_labor_vnd)}`
                : `Biên gộp vận hành: ${totals.profit_margin_pct}% · Chưa khai báo nhân sự thật`
              : "Cập nhật tự động từ TCKT & MKT"}
          </div>
        </div>

        <div className="metric-card" style={{ cursor: "pointer" }} onClick={() => switchLeaf("ho-so-trinh-duyet")}>
          <div className="metric-label">Trình Chủ tịch xem &amp; duyệt</div>
          <div
            className="metric-value"
            style={{ color: pendingDecisions.length > 0 ? "var(--signal-danger)" : "var(--signal-ok)" }}
          >
            {pendingDecisions.length} chờ duyệt
          </div>
          <div className="metric-sub">
            {hub?.unread_submitted_count || 0} văn bản chưa xem / {(hub?.submitted_reports || []).length} tổng hồ sơ
          </div>
        </div>
      </div>

      {/* CHILD SLUG NAVIGATION STRIP (CON -> LÁ) */}
      <div className="segmented-wrap">
        <div className="segmented">
          {CATEGORY_TABS.map((t) => (
            <button
              key={t.key}
              className={`segmented-btn ${activeLeaf === t.key ? "active" : ""}`}
              onClick={() => switchLeaf(t.key)}
            >
              {t.key === "bao-cao-ads-hang-ngay" && <ShieldCheck size={14} />}
              {t.key === "ho-so-trinh-duyet" && <BookOpen size={14} />}
              {t.key === "doanh-thu-hang-ngay" && <TrendingUp size={14} />}
              {t.key === "chi-phi-hang-ngay" && <Wallet size={14} />}
              {t.key === "kinh-doanh-nhan-vien" && <Users size={14} />}
              {t.key === "san-xuat-kho-xuong" && <Factory size={14} />}
              {t.label}
              {t.key === "ho-so-trinh-duyet" && (hub?.unread_submitted_count || 0) > 0 && (
                <span className="nav-badge">{hub.unread_submitted_count}</span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* ====================================================================
          LEAF 0: WATCHDOG BÁO CÁO ADS HÀNG NGÀY (07:30 · 12:00 · 20:00) & DUYỆT 2 CẤP
          ==================================================================== */}
      {activeLeaf === "bao-cao-ads-hang-ngay" && (
        <AdsWatchdogPanel
          onNotify={onNotify}
          onDataChanged={async () => {
            await loadHub();
            await onDataChanged();
          }}
        />
      )}

      {/* ====================================================================
          LEAF 1: HỒ SƠ & BÁO CÁO GỬI LÊN CHỦ TỊCH (CHỦ TỊCH CHỈ BẤM XEM & DUYỆT)
          ==================================================================== */}
      {activeLeaf === "ho-so-trinh-duyet" && (
        <>
          {/* Pending Chairman Decisions (100% Unified with Realtime 5 Channels!) */}
          <div className="card">
            <div className="card-head">
              <h2>Chờ duyệt</h2>
              <span className={`pill ${pendingDecisions.length > 0 ? "pill-warn" : "pill-ok"}`}>
                {pendingDecisions.length > 0 ? `${pendingDecisions.length} chờ duyệt` : "Đã duyệt"}
              </span>
            </div>

            {pendingDecisions.length === 0 ? (
              <div className="muted" style={{ padding: "8px 0", display: "flex", alignItems: "center", gap: 8 }}>
                <CheckCircle2 size={16} color="#15803d" /> Không còn quyết định nào tồn đọng. Mọi đề xuất đã được Chủ tịch phê duyệt và đồng bộ.
              </div>
            ) : (
              <div className="list-stack">
                {pendingDecisions.map((e: any) => (
                  <div className="list-row" key={e.escalation_id}>
                    <div className="row-head">
                      <div>
                        <code>{e.escalation_id}</code>{" "}
                        {e.linked_event_id && <span className="pill pill-blue" style={{ marginRight: 6 }}>Realtime · {e.linked_event_id}</span>}
                        <b>{e.title}</b>
                      </div>
                      <span className={`pill ${e.priority === "HIGH" ? "pill-danger" : "pill-warn"}`}>{e.priority}</span>
                    </div>
                    <div className="muted">{e.question}</div>
                    <div className="btn-row" style={{ marginTop: 6 }}>
                      <button
                        className="btn btn-primary btn-sm"
                        disabled={busyEsc === e.escalation_id}
                        onClick={() => handleDecision(e.escalation_id, "APPROVED")}
                      >
                        <Check size={13} /> Phê duyệt &amp; Thực thi ngay
                      </button>
                      <button
                        className="btn btn-secondary btn-sm"
                        disabled={busyEsc === e.escalation_id}
                        onClick={() => handleDecision(e.escalation_id, "REJECTED")}
                      >
                        Từ chối
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* All Reports Submitted Up to Chairman — 1-Click View */}
          <div className="card">
            <div className="card-head">
              <h2>Báo cáo phòng ban ({filteredDocs.length})</h2>
              <div className="filter-bar">
                <select value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)}>
                  <option value="ALL">Tất cả phòng ban</option>
                  {deptRollup.map((d: any) => (
                    <option key={d.department_id} value={d.department_id}>
                      {d.department_name} ({d.submitted_docs_count})
                    </option>
                  ))}
                </select>
                <select value={readFilter} onChange={(e) => setReadFilter(e.target.value as any)}>
                  <option value="ALL">Tất cả trạng thái</option>
                  <option value="UNREAD">Chưa xem ({hub?.unread_submitted_count || 0})</option>
                  <option value="READ">Đã xem</option>
                </select>
                <input
                  placeholder="Tìm tên báo cáo, người lập..."
                  value={docSearch}
                  onChange={(e) => setDocSearch(e.target.value)}
                />
              </div>
            </div>

            {filteredDocs.length === 0 ? (
              <p className="muted">Không có báo cáo nào khớp bộ lọc hiện tại.</p>
            ) : (
              <>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Trạng thái</th>
                        <th>Tiêu đề báo cáo</th>
                        <th>Phòng trình &amp; Nhân sự lập</th>
                        <th>Nhóm báo cáo</th>
                        <th>Cập nhật</th>
                        <th>Thao tác 1-Click</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pagedDocs.map((d: any) => (
                        <tr key={d.id} className={!d.is_read ? "report-row-unread" : ""}>
                          <td>
                            {d.is_read ? (
                              <span className="pill pill-ok">Đã xem</span>
                            ) : (
                              <span className="pill pill-blue"><span className="unread-dot" /> Mới gửi</span>
                            )}
                          </td>
                          <td>
                            <a
                              href={`/api/deliverables/export?path=${encodeURIComponent(d.relative_path)}&format=docs&inline=1`}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{
                                textDecoration: "none",
                                fontWeight: 700,
                                color: "var(--text-primary)",
                                fontSize: "0.9rem",
                              }}
                            >
                              {d.title}
                            </a>
                          </td>
                          <td>
                            <b>{d.department_name}</b>
                            <div className="muted" style={{ fontSize: "0.76rem" }}>Lập bởi: {d.author_label}</div>
                          </td>
                          <td><span className="pill">{d.category_label}</span></td>
                          <td style={{ whiteSpace: "nowrap", fontSize: "0.8rem" }}>{d.updated_at}</td>
                          <td>
                            <div className="btn-row" style={{ flexWrap: "nowrap", gap: 5 }}>
                              <a
                                className="btn btn-primary btn-sm"
                                href={`/api/deliverables/export?path=${encodeURIComponent(d.relative_path)}&format=docs&inline=1`}
                                target="_blank"
                                rel="noopener noreferrer"
                                style={{ textDecoration: "none" }}
                              >
                                <Eye size={12} /> Xem
                              </a>
                              <a
                                className="btn btn-secondary btn-sm"
                                href={`/api/deliverables/export?path=${encodeURIComponent(d.relative_path)}&format=docx`}
                              >
                                <Download size={12} /> Word
                              </a>
                              <a
                                className="btn btn-secondary btn-sm"
                                href={`/api/deliverables/export?path=${encodeURIComponent(d.relative_path)}&format=xlsx`}
                              >
                                <FileSpreadsheet size={12} /> Excel
                              </a>
                              {d.source_zone !== "DAILY_ADS_IN" && (
                                <button
                                  className="btn btn-danger btn-sm"
                                  disabled={deletingDoc === d.relative_path}
                                  title="Xóa báo cáo này"
                                  onClick={() => handleDeleteReport(d)}
                                >
                                  <Trash2 size={12} /> Xóa
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* PAGINATION BAR (DEFAULT 10 NEWEST REPORTS PER PAGE) */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: 10,
                    marginTop: 12,
                    paddingTop: 12,
                    borderTop: "1px solid var(--border-hairline)",
                  }}
                >
                  <div className="muted" style={{ fontSize: "0.8rem" }}>
                    Hiển thị <b>{(safeDocPage - 1) * DOCS_PAGE_SIZE + 1}</b>–<b>{Math.min(safeDocPage * DOCS_PAGE_SIZE, filteredDocs.length)}</b> / <b>{filteredDocs.length}</b> báo cáo mới nhất (mặc định {DOCS_PAGE_SIZE}/trang)
                  </div>
                  <div className="btn-row" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={safeDocPage <= 1}
                      onClick={() => setDocPage((p) => Math.max(1, p - 1))}
                    >
                      <ChevronLeft size={13} /> Trước
                    </button>
                    <span className="pill" style={{ fontWeight: 700 }}>
                      Trang {safeDocPage} / {totalDocPages}
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={safeDocPage >= totalDocPages}
                      onClick={() => setDocPage((p) => Math.min(totalDocPages, p + 1))}
                    >
                      Sau <ChevronRight size={13} />
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Per-Department Quick Report Directory (Click straight into Dept Employee Reports Leaf!) */}
          <div className="card">
            <div className="card-head">
              <h2>Theo phòng ban ({deptRollup.length})</h2>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))", gap: 10 }}>
              {deptRollup.map((d: any) => (
                <div
                  key={d.department_id}
                  style={{
                    border: "1px solid var(--border-hairline)",
                    borderRadius: 12,
                    padding: 13,
                    background: "#fff",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <div>
                    <div className="row-head">
                      <b style={{ fontSize: "0.88rem" }}>{d.department_name}</b>
                      {d.unread_count > 0 ? (
                        <span className="pill pill-blue">{d.unread_count} mới</span>
                      ) : (
                        <span className="pill">{d.submitted_docs_count} tệp</span>
                      )}
                    </div>
                    <div className="muted" style={{ fontSize: "0.76rem", marginTop: 4 }}>
                      {d.submitted_docs_count} văn bản báo cáo · {d.completed_tasks_count} nhiệm vụ xong
                    </div>
                    {d.latest_doc && (
                      <div className="muted" style={{ fontSize: "0.74rem", marginTop: 4 }}>
                        Mới nhất: <b>{d.latest_doc.title}</b>
                      </div>
                    )}
                  </div>
                  <div className="btn-row">
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => onNavigatePath(`/giao-viec-tien-do/phong-ban/${d.department_slug}/bao-cao`)}
                    >
                      <FolderOpen size={12} /> Xem báo cáo nhân viên <ArrowUpRight size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {/* ====================================================================
          LEAF 2: BÁO CÁO DOANH THU HÀNG NGÀY (REAL DAILY DATA)
          ==================================================================== */}
      {activeLeaf === "doanh-thu-hang-ngay" && (
        <>
          {pancake7d && (
            <div className="card">
              <div className="card-head">
                <h2>Doanh thu Pancake 7 ngày ({pancake7d.snapshot_date})</h2>
                <span className="pill pill-ok">ROAS {pancake7d.est_real_roas}x</span>
              </div>
              <div className="metric-grid" style={{ marginBottom: 0 }}>
                <div className="metric-card">
                  <div className="metric-label">Doanh thu đơn xác nhận (7 ngày)</div>
                  <div className="metric-value" style={{ color: "var(--accent-blue)" }}>{fmtVnd(pancake7d.rev_totals?.confirmed || 0)}</div>
                  <div className="metric-sub">{pancake7d.totals?.confirmed || 0} đơn xác nhận / {pancake7d.totals?.real_orders || 0} đơn tạo</div>
                </div>
                <div className="metric-card">
                  <div className="metric-label">Doanh thu ước giao thành công</div>
                  <div className="metric-value" style={{ color: "var(--signal-ok)" }}>{fmtVnd(pancake7d.est_delivered_rev || 0)}</div>
                  <div className="metric-sub">Đã giao: {fmtVnd(pancake7d.rev_totals?.delivered || 0)} · Đang giao: {fmtVnd(pancake7d.rev_totals?.in_transit || 0)}</div>
                </div>
                <div className="metric-card">
                  <div className="metric-label">Tỷ lệ hoàn toàn hệ thống (7 ngày)</div>
                  <div className="metric-value" style={{ color: (pancake7d.global_return_rate_pct || 0) > 20 ? "var(--signal-danger)" : "var(--signal-ok)" }}>
                    {pancake7d.global_return_rate_pct}%
                  </div>
                  <div className="metric-sub">Đơn hoàn: {pancake7d.totals?.returned || 0} ({fmtVnd(pancake7d.rev_totals?.returned || 0)})</div>
                </div>
                <div className="metric-card">
                  <div className="metric-label">Lead SĐT chưa chốt (Cơ hội 0đ Ads)</div>
                  <div className="metric-value">{pancake7d.unclosed_unique_lead_phones || 0} SĐT</div>
                  <div className="metric-sub">Trên tổng {pancake7d.lead_phones_unique || 0} khách để lại SĐT 7 ngày qua</div>
                </div>
              </div>
            </div>
          )}

          <div className="card">
            <div className="card-head">
              <div>
                <h2>Doanh thu hàng ngày ({dailyMetrics.length} ngày)</h2>
                {hub?.live_financials_updated_at && (
                  <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>
                    Cập nhật Live Meta Ads × Pancake POS gần nhất: <b>{hub.live_financials_updated_at}</b>
                  </div>
                )}
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={syncingLive}
                onClick={syncLiveFinancials}
              >
                <RefreshCw size={13} /> {syncingLive ? "Đang kéo Live..." : "Đồng bộ hôm nay"}
              </button>
            </div>
            {dailyMetrics.length === 0 ? (
              <p className="muted">Chưa có dữ liệu doanh thu hàng ngày trong BUSINESS DATA/IN. Khi import dữ liệu bán hàng/POS, bảng doanh thu hàng ngày sẽ tự hiển thị tại đây.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Ngày</th>
                      <th style={{ minWidth: 190 }}>Doanh thu ghi nhận</th>
                      <th>Số đơn</th>
                      <th>Tin nhắn (Inbox)</th>
                      <th>Chi phí Ads</th>
                      <th>ROAS</th>
                      <th>Chi phí / Đơn</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dailyMetrics.map((d: any) => {
                      const barPct = Math.round(((d.revenue_vnd || 0) / maxDailyRev) * 100);
                      return (
                        <tr key={d.date}>
                          <td style={{ whiteSpace: "nowrap" }}>
                            <div>
                              <Calendar size={12} style={{ display: "inline", marginRight: 5 }} />
                              <b>{d.date}</b>
                            </div>
                            {d.data_source_type === "LIVE_INTRADAY" ? (
                              <span className="pill pill-ok" style={{ marginTop: 3, fontSize: "0.68rem" }}>
                                {d.data_source_label || "LIVE hôm nay"}
                              </span>
                            ) : d.data_source_type === "LIVE_SETTLED" ? (
                              <div className="muted" style={{ fontSize: "0.7rem", marginTop: 2 }}>
                                {d.data_source_label || "Meta × POS"}
                              </div>
                            ) : null}
                          </td>
                          <td>
                            <b>{fmtExactVnd(d.revenue_vnd)}</b>
                            <div className="progress-track" style={{ marginTop: 4, height: 6 }}>
                              <div className="progress-fill" style={{ width: `${barPct}%`, background: "var(--accent-blue)" }} />
                            </div>
                          </td>
                          <td><b>{d.orders}</b> đơn</td>
                          <td>{d.messages.toLocaleString("vi-VN")} msg</td>
                          <td>{fmtVnd(d.ads_spend_vnd)}</td>
                          <td>
                            <span className={`pill ${d.roas >= 3.0 ? "pill-ok" : d.roas >= 2.2 ? "pill-warn" : "pill-danger"}`}>
                              {d.roas}x
                            </span>
                          </td>
                          <td>{fmtExactVnd(d.cost_per_order_vnd)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* ====================================================================
          LEAF 3: BÁO CÁO CHI PHÍ HÀNG NGÀY & LÃI/LỖ THEO MÃ SẢN PHẨM
          ==================================================================== */}
      {activeLeaf === "chi-phi-hang-ngay" && (
        <>
          {/* CHI PHÍ NHÂN SỰ THẬT (TIỀN LƯƠNG · THƯỞNG · BHXH/BHYT/BHTN) */}
          <div className="card">
            <div className="card-head">
              <div>
                <h2>Chi phí Nhân sự thật (Tiền lương · Thưởng · BHXH)</h2>
                <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>
                  Khối con người thực thi vật lý (Đóng gói &amp; Kho vận · Ra rập &amp; May mẫu) — tự động khấu trừ vào Lãi ròng thực hàng ngày.
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onNavigatePath("/ke-toan-luong-bao-hiem")}
              >
                <Wallet size={13} /> Mở Kế toán · Lương · BH <ArrowUpRight size={13} />
              </button>
            </div>

            {!humanLabor?.has_human_staff ? (
              <div
                style={{
                  padding: "12px 14px",
                  borderRadius: 10,
                  background: "var(--bg-subtle)",
                  border: "1px dashed var(--border-subtle)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 10,
                }}
              >
                <div className="muted" style={{ fontSize: "0.84rem" }}>
                  Chưa có hồ sơ <b>Nhân sự thật</b> (Đóng gói &amp; Kho vận / Ra rập &amp; May mẫu) cho kỳ{" "}
                  <code>{humanLabor?.period || "hiện tại"}</code>. Hãy khai báo nhân sự trong mục{" "}
                  <b>Kế toán · Lương · Bảo hiểm</b> để hệ thống tự tính BHXH 21.5% và trừ vào Lãi ròng thực.
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => onNavigatePath("/ke-toan-luong-bao-hiem")}
                >
                  Khai báo Nhân sự thật ngay →
                </button>
              </div>
            ) : (
              <>
                <div className="metric-grid" style={{ marginBottom: 12 }}>
                  <div className="metric-card">
                    <div className="metric-label">Nhân sự thật đang làm việc</div>
                    <div className="metric-value">{humanLabor.active_staff_count} người</div>
                    <div className="metric-sub">Kỳ kế toán {humanLabor.period}</div>
                  </div>
                  <div className="metric-card">
                    <div className="metric-label">Quỹ Lương + Thưởng Gross / tháng</div>
                    <div className="metric-value" style={{ color: "var(--accent-blue)" }}>
                      {fmtVnd(humanLabor.monthly_gross_vnd)}
                    </div>
                    <div className="metric-sub">Riêng thưởng KPI/sản lượng: {fmtVnd(humanLabor.monthly_bonus_vnd)}</div>
                  </div>
                  <div className="metric-card">
                    <div className="metric-label">BHXH · BHYT · BHTN DN đóng (21.5%)</div>
                    <div className="metric-value" style={{ color: "#b45309" }}>
                      {fmtVnd(humanLabor.monthly_employer_insurance_vnd)}
                    </div>
                    <div className="metric-sub">Chi phí bảo hiểm bắt buộc phía công ty</div>
                  </div>
                  <div className="metric-card">
                    <div className="metric-label">Tổng chi phí Nhân sự / tháng (Bình quân / ngày)</div>
                    <div className="metric-value" style={{ color: "var(--signal-danger)" }}>
                      {fmtVnd(humanLabor.monthly_total_employer_cost_vnd)}
                    </div>
                    <div className="metric-sub">Phân bổ P&amp;L ngày: {fmtExactVnd(humanLabor.daily_prorated_cost_vnd)}/ngày</div>
                  </div>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 10 }}>
                  {(humanLabor.by_department || []).map((dep: any) => (
                    <div
                      key={dep.department_code}
                      style={{
                        border: "1px solid var(--border-hairline)",
                        borderRadius: 10,
                        padding: "10px 12px",
                        background: "#fff",
                      }}
                    >
                      <div className="row-head">
                        <b style={{ fontSize: "0.86rem" }}>{dep.department_name}</b>
                        <span className="pill">{dep.active_staff_count} người</span>
                      </div>
                      <div className="muted" style={{ fontSize: "0.78rem", marginTop: 4 }}>
                        Tổng chi DN: <b>{fmtVnd(dep.total_employer_cost_vnd)}</b>/tháng ·{" "}
                        <span>{fmtVnd(dep.daily_avg_cost_vnd)}/ngày</span>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>

          <div className="card">
            <div className="card-head">
              <div>
                <h2>Chi phí &amp; Lợi nhuận ({dailyMetrics.length} ngày)</h2>
                {hub?.live_financials_updated_at && (
                  <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>
                    Tự động hợp nhất Meta Ads LIVE × Pancake POS (cập nhật: <b>{hub.live_financials_updated_at}</b>) + lịch sử CSV
                  </div>
                )}
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={syncingLive}
                onClick={syncLiveFinancials}
              >
                <RefreshCw size={13} /> {syncingLive ? "Đang kéo Live..." : "Đồng bộ hôm nay"}
              </button>
            </div>
            {dailyMetrics.length === 0 ? (
              <p className="muted">Chưa có bảng chi phí hàng ngày trong BUSINESS DATA/IN.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Ngày</th>
                      <th>Doanh thu</th>
                      <th>Chi phí Ads</th>
                      <th>% Ads / DT</th>
                      <th>Giá vốn (30%)</th>
                      <th>Phí Ship (~25k/đơn)</th>
                      <th>Lương &amp; BH ngày</th>
                      <th>Tổng Chi Phí</th>
                      <th>Lãi Ròng Thực (Sau Lương)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dailyMetrics.map((d: any) => {
                      const totalWithHuman = (d.total_cost_vnd || 0) + (d.daily_human_labor_vnd || 0);
                      const netReal = d.net_profit_after_human_labor_vnd ?? d.est_net_profit_vnd;
                      return (
                        <tr key={d.date}>
                          <td style={{ whiteSpace: "nowrap" }}>
                            <div><b>{d.date}</b></div>
                            {d.data_source_type === "LIVE_INTRADAY" ? (
                              <span className="pill pill-ok" style={{ marginTop: 3, fontSize: "0.68rem" }}>
                                {d.data_source_label || "LIVE hôm nay"}
                              </span>
                            ) : d.data_source_type === "LIVE_SETTLED" ? (
                              <div className="muted" style={{ fontSize: "0.7rem", marginTop: 2 }}>
                                {d.data_source_label || "Meta × POS"}
                              </div>
                            ) : null}
                          </td>
                          <td>{fmtVnd(d.revenue_vnd)}</td>
                          <td><b>{fmtVnd(d.ads_spend_vnd)}</b></td>
                          <td>
                            <span className={`pill ${d.ads_to_rev_pct <= 33 ? "pill-ok" : d.ads_to_rev_pct <= 45 ? "pill-warn" : "pill-danger"}`}>
                              {d.ads_to_rev_pct}%
                            </span>
                          </td>
                          <td>{fmtVnd(d.est_cogs_vnd)}</td>
                          <td>{fmtVnd(d.est_ship_vnd)}</td>
                          <td>
                            {d.daily_human_labor_vnd > 0 ? (
                              <span style={{ color: "#92400e", fontWeight: 600 }}>{fmtVnd(d.daily_human_labor_vnd)}</span>
                            ) : (
                              <span className="muted">0đ</span>
                            )}
                          </td>
                          <td><b>{fmtVnd(totalWithHuman)}</b></td>
                          <td>
                            <b style={{ color: netReal >= 0 ? "var(--signal-ok)" : "var(--signal-danger)" }}>
                              {netReal >= 0 ? "+" : ""}{fmtVnd(netReal)}
                            </b>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {(hub?.product_pnl || []).length > 0 && (
            <div className="card">
              <div className="card-head">
                <h2>Lãi / Lỗ theo mã SP ({filteredPnl.length})</h2>
                <div className="btn-row">
                  <button className={`btn btn-sm ${pnlFilter === "ALL" ? "btn-active-blue" : "btn-secondary"}`} onClick={() => setPnlFilter("ALL")}>
                    Tất cả ({hub.product_pnl.length})
                  </button>
                  <button className={`btn btn-sm ${pnlFilter === "WIN" ? "btn-active-blue" : "btn-secondary"}`} onClick={() => setPnlFilter("WIN")}>
                    <TrendingUp size={13} /> Đang có lãi ({hub.product_pnl.filter((r: any) => r.net_profit_vnd > 0).length})
                  </button>
                  <button className={`btn btn-sm ${pnlFilter === "LOSS" ? "btn-active-danger" : "btn-secondary"}`} onClick={() => setPnlFilter("LOSS")}>
                    <TrendingDown size={13} /> Đang lỗ ({hub.product_pnl.filter((r: any) => r.net_profit_vnd < 0).length})
                  </button>
                </div>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Mã Sản Phẩm</th>
                      <th>CostBase / SP</th>
                      <th>Chi Ads</th>
                      <th>Chốt / Giao / Hoàn</th>
                      <th>% Hoàn</th>
                      <th>DT ước giao</th>
                      <th>ROAS thực</th>
                      <th>Lãi Ròng (CostBase thật)</th>
                      <th>Khuyến nghị</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPnl.map((p: any, idx: number) => (
                      <tr key={`${p.product}-${idx}`}>
                        <td><b>{p.product}</b></td>
                        <td style={{ whiteSpace: "nowrap" }}>
                          {p.costbase_source === "COSTBASE_REAL" && p.unit_costbase_vnd > 0 ? (
                            <>
                              <div><b>{Math.round(p.unit_costbase_vnd / 1000).toLocaleString("vi-VN")}k</b></div>
                              <span
                                className={`pill ${
                                  (p.real_cogs_pct || 30) <= 28
                                    ? "pill-ok"
                                    : (p.real_cogs_pct || 30) <= 32
                                    ? "pill-warn"
                                    : "pill-danger"
                                }`}
                                style={{ fontSize: "0.68rem", marginTop: 2 }}
                              >
                                {p.real_cogs_pct}% DT
                              </span>
                            </>
                          ) : (
                            <span className="muted" style={{ fontSize: "0.76rem" }}>Ước 30%</span>
                          )}
                        </td>
                        <td>{fmtVnd(p.spend_vnd)}</td>
                        <td>{p.confirmed} / {p.delivered} / {p.returned}</td>
                        <td>
                          <span className={`pill ${p.return_rate_pct <= 20 ? "pill-ok" : p.return_rate_pct <= 35 ? "pill-warn" : "pill-danger"}`}>
                            {p.return_rate_pct}%
                          </span>
                        </td>
                        <td>{fmtVnd(p.rev_est_delivered_vnd)}</td>
                        <td><b>{p.est_real_roas}x</b></td>
                        <td>
                          <b style={{ color: p.net_profit_vnd >= 0 ? "var(--signal-ok)" : "var(--signal-danger)" }}>
                            {p.net_profit_vnd >= 0 ? "+" : ""}{fmtVnd(p.net_profit_vnd)}
                          </b>
                          {p.costbase_source === "COSTBASE_REAL" &&
                            typeof p.net_profit_gv30_vnd === "number" &&
                            p.net_profit_gv30_vnd !== p.net_profit_vnd && (
                              <div className="muted" style={{ fontSize: "0.7rem" }}>
                                GV30%: {p.net_profit_gv30_vnd >= 0 ? "+" : ""}{fmtVnd(p.net_profit_gv30_vnd)}
                              </div>
                            )}
                        </td>
                        <td>
                          <span className={`pill ${p.verdict.includes("SCALE") ? "pill-ok" : p.verdict.includes("LỖ") ? "pill-danger" : "pill-warn"}`}>
                            {p.verdict}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* ====================================================================
          LEAF 4: BÁO CÁO KINH DOANH & HIỆU SUẤT NHÂN VIÊN CHỐT ĐƠN
          ==================================================================== */}
      {activeLeaf === "kinh-doanh-nhan-vien" && (
        <div className="card">
          <div className="card-head">
            <h2>Hiệu suất Sale</h2>
          </div>
          {(hub?.seller_performance || []).length === 0 ? (
            <p className="muted">Chưa có bảng hiệu suất nhân viên trong BUSINESS DATA/IN.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Nhân sự Sale</th>
                    <th>Đơn tạo / Xác nhận</th>
                    <th>Tỷ trọng</th>
                    <th>Giao TC / Hoàn</th>
                    <th>% Hoàn</th>
                    <th>% Thành công ròng</th>
                    <th>AOV</th>
                    <th>Doanh thu đã giao</th>
                    <th>DT ước thành công</th>
                  </tr>
                </thead>
                <tbody>
                  {hub.seller_performance.map((s: any) => (
                    <tr key={s.seller}>
                      <td><b>{s.seller}</b></td>
                      <td>{s.total_created} / <b>{s.confirmed}</b></td>
                      <td><span className="pill">{s.share_pct}%</span></td>
                      <td>{s.delivered} / {s.returned}</td>
                      <td>
                        <span className={`pill ${s.return_rate_pct <= 24 ? "pill-ok" : "pill-warn"}`}>
                          {s.return_rate_pct}%
                        </span>
                      </td>
                      <td><b style={{ color: "var(--signal-ok)" }}>{s.net_success_pct}%</b></td>
                      <td>{fmtExactVnd(s.aov_vnd)}</td>
                      <td><b>{fmtVnd(s.rev_delivered_vnd)}</b></td>
                      <td><b style={{ color: "var(--accent-blue)" }}>{fmtVnd(s.rev_est_delivered_vnd)}</b></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          LEAF 5: BÁO CÁO SẢN XUẤT · 6 XƯỞNG · VẢI · KHO & VIETTEL POST
          ==================================================================== */}
      {activeLeaf === "san-xuat-kho-xuong" && (
        <>
          {!sc.has_fashion_data ? (
            <div className="card">
              <p className="muted">Công ty hiện tại chưa bật phân hệ Chuỗi Sản xuất Thời trang. Xem báo cáo các phòng tại tab &ldquo;Hồ sơ &amp; Báo cáo gửi lên&rdquo;.</p>
            </div>
          ) : (
            <>
              <div className="grid-2">
                <div className="card">
                  <div className="card-head">
                    <h2>Cảnh báo Tồn Vải &amp; Vật tư Nhập khẩu ({sc.fabrics_total})</h2>
                    <span className={`pill ${sc.fabrics_low_stock > 0 ? "pill-danger" : "pill-ok"}`}>
                      {sc.fabrics_low_stock} dưới ngưỡng
                    </span>
                  </div>
                  <div className="list-stack">
                    {(sc.fabrics || []).map((f: any) => (
                      <div className="list-row" key={f.fabric_id}>
                        <div className="row-head">
                          <div><code>{f.fabric_id}</code> <b>{f.name}</b></div>
                          <span className={`pill ${f.stock_qty <= f.min_threshold ? "pill-danger" : "pill-ok"}`}>
                            {f.stock_qty}/{f.min_threshold} {f.unit}
                          </span>
                        </div>
                        <div className="muted">NCC: {f.supplier} · Màu: {f.color}</div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="card">
                  <div className="card-head">
                    <h2>Tiến độ Lệnh SX tại 6 Xưởng Đối Tác ({sc.production_orders_total})</h2>
                    <button className="btn btn-secondary btn-sm" onClick={() => onNavigatePath("/cong-doi-tac-san-xuat")}>
                      Cổng Đối Tác <ArrowUpRight size={13} />
                    </button>
                  </div>
                  <div className="list-stack">
                    {(sc.production_orders || []).map((po: any) => (
                      <div className="list-row" key={po.po_id}>
                        <div className="row-head">
                          <div><code>{po.po_id}</code> <b>{po.design_name}</b></div>
                          <span className="pill pill-blue">{po.stage}</span>
                        </div>
                        <div className="muted">
                          {po.partner_name} · Hoàn thành: <b>{po.completed_qty}/{po.total_qty} sp</b> · Hạn: {po.due_date}
                        </div>
                        {po.issue_flag && (
                          <div className="issue-note-box" style={{ marginTop: 4 }}>{po.issue_flag}</div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="card">
                <div className="card-head">
                  <h2>Vận đơn Viettel Post cần lưu ý &amp; Tồn kho SKU ({(sc.shipments_vtp || []).length} vận đơn)</h2>
                  <button className="btn btn-secondary btn-sm" onClick={() => onNavigatePath("/van-hanh-thoi-trang")}>
                    Mở Chuỗi Thời Trang <ArrowUpRight size={13} />
                  </button>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Mã vận đơn VTP</th>
                        <th>Kênh &amp; Khách</th>
                        <th>Mã hàng</th>
                        <th>COD</th>
                        <th>Trạng thái VTP</th>
                        <th>Trạng thái cứu đơn</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(sc.shipments_vtp || []).map((s: any) => (
                        <tr key={s.tracking_code}>
                          <td><code>{s.tracking_code}</code></td>
                          <td><b>{s.customer}</b> <span className="muted">({s.channel})</span></td>
                          <td>{s.sku_summary}</td>
                          <td><b>{fmtExactVnd(s.cod_amount)}</b></td>
                          <td>
                            <span className={`pill ${s.vtp_status === "THANH_CONG" ? "pill-ok" : s.vtp_status === "GIAO_THAT_BAI" || s.vtp_status === "NGUY_CO_HOAN" ? "pill-danger" : "pill-warn"}`}>
                              {s.vtp_status}
                            </span>
                          </td>
                          <td><span className="pill">{s.rescue_status}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </>
      )}

      {/* ====================================================================
          1-CLICK OFFICE DOCS REPORT VIEWER MODAL (CHỦ TỊCH CHỈ BẤM XEM)
          ==================================================================== */}
      {viewingDoc && (
        <div
          className="modal-backdrop"
          onClick={() => {
            setViewingDoc(null);
            onNavigatePath(`/ban-chu-tich/bao-cao/${activeLeaf}`);
          }}
        >
          <div className="modal-sheet" style={{ width: "min(1140px, calc(100vw - 32px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2 style={{ margin: 0 }}>{viewingDoc.title || "Báo cáo"}</h2>
                {viewingDoc.department_name && (
                  <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>
                    {viewingDoc.department_name}
                  </div>
                )}
              </div>
              <div className="btn-row">
                <a
                  className="btn btn-secondary btn-sm"
                  href={`/api/deliverables/export?path=${encodeURIComponent(viewingDoc.relative_path)}&format=docx`}
                >
                  <Download size={13} /> Word (.docx)
                </a>
                <a
                  className="btn btn-secondary btn-sm"
                  href={`/api/deliverables/export?path=${encodeURIComponent(viewingDoc.relative_path)}&format=xlsx`}
                >
                  <FileSpreadsheet size={13} /> Excel (.xlsx)
                </a>
                {viewingDoc.source_zone !== "DAILY_ADS_IN" && (
                  <button
                    className="btn btn-danger btn-sm"
                    disabled={deletingDoc === viewingDoc.relative_path}
                    onClick={() => handleDeleteReport(viewingDoc)}
                  >
                    <Trash2 size={13} /> Xóa
                  </button>
                )}
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    setViewingDoc(null);
                    onNavigatePath(`/ban-chu-tich/bao-cao/${activeLeaf}`);
                  }}
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="modal-body" style={{ maxHeight: "74vh", overflowY: "auto" }}>
              {viewerLoading || viewingDoc.loading ? (
                <p className="muted">Đang mở văn bản báo cáo chuẩn Office Docs...</p>
              ) : viewingDoc.docs_html ? (
                <div
                  className="office-docs-paper"
                  dangerouslySetInnerHTML={{ __html: viewingDoc.docs_html }}
                />
              ) : (
                <pre style={{ whiteSpace: "pre-wrap", fontSize: "0.84rem" }}>
                  {viewingDoc.content || "Không có nội dung hiển thị."}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
