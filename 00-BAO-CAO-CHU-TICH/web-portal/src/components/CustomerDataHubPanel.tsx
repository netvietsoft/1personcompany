"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Database,
  Download,
  Eye,
  MessageSquare,
  Package,
  RefreshCw,
  Search,
  ShoppingBag,
  Truck,
  Upload,
  Users,
  X,
} from "lucide-react";
import { CUSTOMER_SUBMENU_ROUTES, type CustomerSubViewKey } from "@/lib/seo-routes";
import type { CustomerHubResponse } from "@/lib/customer-crm-service";

interface Props {
  initialSubView?: CustomerSubViewKey;
  onNavigatePath?: (href: string) => void;
  onNotify: (msg: string, err?: boolean) => void;
}

const fmtVnd = (n: number) =>
  new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 }).format(Math.round(n || 0)) + " đ";

const fmtNum = (n: number) => new Intl.NumberFormat("vi-VN").format(Number(n || 0));

const RANK_LABELS: Record<string, string> = {
  MEMBER: "Thành viên",
  SILVER: "Bạc (Silver)",
  GOLD: "Vàng (Gold)",
  DIAMOND: "Kim cương",
  PLATINUM: "Bạch kim",
};

const VTP_GROUP_LABEL: Record<string, string> = {
  DELIVERED: "Giao thành công (501)",
  PENDING_RESCUE: "Tồn · Cần cứu đơn",
  RETURNING_CANCELLED: "Hoàn / Hủy",
  IN_TRANSIT: "Đang vận chuyển",
};

export default function CustomerDataHubPanel({
  initialSubView = "overview",
  onNavigatePath,
  onNotify,
}: Props) {
  const [subView, setSubView] = useState<CustomerSubViewKey>(initialSubView);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [data, setData] = useState<CustomerHubResponse | null>(null);

  // Filters
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [channelFilter, setChannelFilter] = useState("");
  const [rankFilter, setRankFilter] = useState("");
  const [provinceFilter, setProvinceFilter] = useState("");
  const [vtpGroup, setVtpGroup] = useState("");
  const [page, setPage] = useState(1);

  // 360 Profile modal
  const [profileLoading, setProfileLoading] = useState(false);
  const [profile, setProfile] = useState<any>(null);

  // Batch Import Modal (Shopee / TikTok / Zalo)
  const [showImportModal, setShowImportModal] = useState(false);
  const [importChannel, setImportChannel] = useState<"shopee" | "tiktok" | "zalo">("shopee");
  const [importRaw, setImportRaw] = useState("");

  useEffect(() => {
    setSubView(initialSubView);
    setPage(1);
    setChannelFilter("");
    setVtpGroup("");
  }, [initialSubView]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      qs.set("view", subView);
      qs.set("page", String(page));
      qs.set("page_size", "40");
      if (search.trim()) qs.set("search", search.trim());
      if (channelFilter) qs.set("channel", channelFilter);
      if (rankFilter) qs.set("rank", rankFilter);
      if (provinceFilter) qs.set("province", provinceFilter);
      if (vtpGroup) qs.set("vtp_group", vtpGroup);

      const res = await fetch(`/api/customers?${qs.toString()}`, { cache: "no-store" }).then((r) => r.json());
      setData(res);
    } catch {
      onNotify("Không tải được dữ liệu Data Khách Hàng từ MySQL CRM.", true);
    } finally {
      setLoading(false);
    }
  }, [subView, page, search, channelFilter, rankFilter, provinceFilter, vtpGroup, onNotify]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const switchSubView = (key: CustomerSubViewKey) => {
    setSubView(key);
    setPage(1);
    const meta = CUSTOMER_SUBMENU_ROUTES.find((r) => r.key === key);
    if (meta && onNavigatePath) {
      onNavigatePath(meta.href);
    }
  };

  const openProfile = async (customerId: string) => {
    setProfileLoading(true);
    setProfile({ loading: true });
    try {
      const r = await fetch(`/api/customers/${encodeURIComponent(customerId)}`, { cache: "no-store" }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error || "Không mở được hồ sơ khách hàng");
      setProfile(r);
    } catch (e: any) {
      setProfile(null);
      onNotify(e?.message || "Lỗi mở hồ sơ 360°", true);
    } finally {
      setProfileLoading(false);
    }
  };

  const runSync = async (channel: "pancake" | "viettel_post" | "zalo_messenger" | "all", days = 7) => {
    setSyncing(true);
    try {
      const r = await fetch("/api/customers/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel, days }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error || "Đồng bộ không thành công");
      const summaryMsg = (r.results || []).map((x: any) => `[${x.channel}] ${x.detail}`).join(" · ");
      onNotify(summaryMsg || "Đã hoàn tất đồng bộ dữ liệu khách hàng.");
      await loadData();
    } catch (e: any) {
      onNotify(e?.message || "Lỗi đồng bộ kênh", true);
    } finally {
      setSyncing(false);
    }
  };

  const handleImportSubmit = async () => {
    const lines = importRaw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      onNotify("Vui lòng dán ít nhất 1 dòng dữ liệu khách hàng (Tên, SĐT, Mã đơn, Tiền, Tỉnh, Sản phẩm).", true);
      return;
    }

    const importRows = lines.map((line) => {
      const cols = line.includes("\t") ? line.split("\t") : line.split(",");
      return {
        name: (cols[0] || "").trim(),
        phone: (cols[1] || "").trim(),
        order_code: (cols[2] || "").trim(),
        total_amount: Number(String(cols[3] || "0").replace(/[^\d.-]/g, "")) || 0,
        province: (cols[4] || "").trim(),
        product_name: (cols[5] || "").trim(),
        channel_uid: (cols[6] || "").trim(),
      };
    });

    setSyncing(true);
    try {
      const r = await fetch("/api/customers/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel: importChannel, import_rows: importRows }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error || "Lỗi nhập dữ liệu");
      onNotify(r.results?.[0]?.detail || `Đã nhập ${importRows.length} dòng ${importChannel.toUpperCase()} vào MySQL.`);
      setImportRaw("");
      setShowImportModal(false);
      await loadData();
    } catch (e: any) {
      onNotify(e?.message || "Lỗi nhập dữ liệu kênh", true);
    } finally {
      setSyncing(false);
    }
  };

  const exportUrl = (() => {
    const qs = new URLSearchParams();
    qs.set("view", subView);
    if (search.trim()) qs.set("search", search.trim());
    if (channelFilter) qs.set("channel", channelFilter);
    if (rankFilter) qs.set("rank", rankFilter);
    if (provinceFilter) qs.set("province", provinceFilter);
    return `/api/customers/export?${qs.toString()}`;
  })();

  const s = data?.summary;
  const dbOk = data?.db_status?.connected;

  return (
    <div style={{ display: "grid", gap: 14 }}>
      {/* SHARED MYSQL CRM CONNECTION BAR */}
      <div
        className="card"
        style={{
          padding: "12px 16px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <Database size={16} color={dbOk ? "#135638" : "#c81e1e"} />
          <div style={{ fontSize: "0.84rem" }}>
            <b>{dbOk ? "MySQL LIVE" : "Chưa kết nối MySQL"}:</b>{" "}
            <span className="muted">
              {data?.db_status?.detail || "Đang kiểm tra kết nối MySQL customer_crm..."}
            </span>
          </div>
          <span
            style={{
              fontSize: "0.74rem",
              padding: "2px 8px",
              borderRadius: 999,
              border: "1px solid var(--border-hairline)",
              color: "var(--text-secondary)",
            }}
          >
            {data?.crm_repo_link || "NextAI Unified MySQL (Cloud-Ready)"}
          </span>
        </div>

        <div className="btn-row" style={{ gap: 6 }}>
          <button
            className="btn btn-secondary btn-sm"
            disabled={syncing || !dbOk}
            onClick={() => runSync("all", 7)}
          >
            <RefreshCw size={13} /> {syncing ? "Đang đồng bộ..." : "Đồng bộ Toàn Kênh"}
          </button>
          <button
            className="btn btn-secondary btn-sm"
            disabled={!dbOk}
            onClick={() => setShowImportModal(true)}
          >
            <Upload size={13} /> Nhập Shopee · TikTok · Zalo
          </button>
          <a
            href={exportUrl}
            className="btn btn-secondary btn-sm"
            style={{ textDecoration: "none" }}
          >
            <Download size={13} /> Xuất Excel (CSV)
          </a>
        </div>
      </div>

      {/* 4 EXECUTIVE KPI CARDS */}
      <div className="metric-grid">
        <div className="metric-card">
          <div className="metric-label">Tổng Data Khách Hàng</div>
          <div className="metric-value">{fmtNum(s?.total_customers || 0)}</div>
          <div className="metric-sub">
            {fmtNum(s?.customers_with_phone || 0)} khách có SĐT chuẩn ·{" "}
            {(s?.ranks || [])
              .filter((r) => r.rank !== "MEMBER")
              .reduce((a, b) => a + b.count, 0)}{" "}
            khách VIP (Bạc/Vàng/Kim cương)
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Đơn Hàng &amp; Doanh Thu Đa Kênh</div>
          <div className="metric-value">{fmtNum(s?.total_orders || 0)}</div>
          <div className="metric-sub">Tổng doanh thu: {fmtVnd(s?.total_revenue || 0)}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Vận Đơn Viettel Post</div>
          <div className="metric-value">{fmtNum(s?.viettel_shipments || 0)}</div>
          <div className="metric-sub" style={{ color: (s?.viettel_pending_rescue || 0) > 0 ? "#a15c07" : undefined }}>
            {fmtNum(s?.viettel_pending_rescue || 0)} đơn tồn cần cứu · {fmtNum(s?.viettel_returning || 0)} đơn hoàn/hủy
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Zalo · Messenger · Sàn TMĐT</div>
          <div className="metric-value">{fmtNum((s?.messenger_contacts || 0) + (s?.zalo_identities || 0))}</div>
          <div className="metric-sub">
            {fmtNum(s?.messenger_contacts || 0)} Messenger · {fmtNum(s?.shopee_orders || 0)} Shopee ·{" "}
            {fmtNum(s?.tiktok_orders || 0)} TikTok
          </div>
        </div>
      </div>

      {/* 6-CHANNEL QUICK DISTRIBUTION STRIP */}
      {s?.channels && s.channels.length > 0 && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))",
            gap: 8,
          }}
        >
          {s.channels.map((ch) => {
            const targetView: CustomerSubViewKey =
              ch.code === "PANCAKE"
                ? "pancake"
                : ch.code === "VIETTEL"
                  ? "viettel_post"
                  : ch.code === "ZALO" || ch.code === "MESSENGER"
                    ? "zalo_messenger"
                    : "shopee_tiktok";
            return (
              <button
                key={ch.code}
                type="button"
                onClick={() => switchSubView(targetView)}
                style={{
                  textAlign: "left",
                  background: "#ffffff",
                  border: "1px solid var(--border-hairline)",
                  borderRadius: 10,
                  padding: "10px 12px",
                  cursor: "pointer",
                  transition: "border-color 0.14s ease, background-color 0.14s ease",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                  <b style={{ fontSize: "0.84rem", color: "#09090b" }}>{ch.label}</b>
                  <span
                    style={{
                      fontSize: "0.68rem",
                      padding: "1px 6px",
                      borderRadius: 999,
                      border: "1px solid var(--border-hairline)",
                      color: ch.integration_active ? "#135638" : "#64748b",
                    }}
                  >
                    {ch.integration_active ? "Đang nối" : "Chờ nối"}
                  </span>
                </div>
                <div style={{ fontSize: "0.95rem", fontWeight: 700, marginTop: 4, color: "#09090b" }}>
                  {fmtNum(ch.customers)} <span className="muted" style={{ fontWeight: 400, fontSize: "0.75rem" }}>khách</span>
                </div>
                <div className="muted" style={{ fontSize: "0.73rem", marginTop: 2 }}>
                  {fmtNum(ch.orders)} đơn · {fmtVnd(ch.revenue)}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* SUBMENU TABS (Mirrors sidebar submenus, Điều 12 Neutral resting -> #135638 active) */}
      <div className="btn-row" style={{ gap: 6, flexWrap: "wrap" }}>
        {CUSTOMER_SUBMENU_ROUTES.map((r) => {
          const active = subView === r.key;
          return (
            <button
              key={r.key}
              className={active ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
              onClick={() => switchSubView(r.key)}
            >
              {r.label}
            </button>
          );
        })}
      </div>

      {/* ERROR / DB DISCONNECTED STATE */}
      {!loading && data && !data.ok && (
        <div className="card" style={{ borderColor: "#c81e1e" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <AlertTriangle size={18} color="#c81e1e" />
            <div>
              <b>Chưa kết nối được MySQL CRM</b>
              <div className="muted" style={{ fontSize: "0.84rem" }}>{data.error}</div>
            </div>
          </div>
        </div>
      )}

      {/* =================== SUBVIEW 1, 2, 5: UNIFIED / PANCAKE / SHOPEE & TIKTOK CUSTOMERS =================== */}
      {(subView === "overview" || subView === "pancake" || subView === "shopee_tiktok") && data?.ok && (
        <div className="card">
          <div className="card-head" style={{ flexWrap: "wrap", gap: 10 }}>
            <div>
              <h2 style={{ margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
                {subView === "pancake" ? (
                  <>
                    <Package size={16} /> Khách hàng đồng bộ từ Pancake POS
                  </>
                ) : subView === "shopee_tiktok" ? (
                  <>
                    <ShoppingBag size={16} /> Khách hàng &amp; Đơn Shopee · TikTok Shop
                  </>
                ) : (
                  <>
                    <Users size={16} /> Danh sách Khách hàng Hợp nhất Đa kênh ({fmtNum(data.pagination.total)})
                  </>
                )}
              </h2>
              <div className="muted" style={{ fontSize: "0.8rem", marginTop: 2 }}>
                Hợp nhất tự động theo SĐT chuẩn Việt Nam · Bấm vào từng khách hàng để xem Hồ sơ 360° &amp; lịch sử đơn.
              </div>
            </div>

            <div className="btn-row" style={{ gap: 6 }}>
              {subView === "pancake" && (
                <button
                  className="btn btn-secondary btn-sm"
                  disabled={syncing}
                  onClick={() => runSync("pancake", 7)}
                >
                  <RefreshCw size={13} /> Đồng bộ Pancake LIVE (7 ngày)
                </button>
              )}
              {subView === "shopee_tiktok" && (
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setImportChannel("shopee");
                    setShowImportModal(true);
                  }}
                >
                  <Upload size={13} /> Nhập CSV/Dán đơn Shopee · TikTok
                </button>
              )}
            </div>
          </div>

          {/* SEARCH & FILTERS */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "2fr 1fr 1fr 1fr auto",
              gap: 8,
              marginBottom: 12,
              alignItems: "center",
            }}
          >
            <div style={{ display: "flex", gap: 6 }}>
              <input
                style={{ flex: 1 }}
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    setPage(1);
                    setSearch(searchInput);
                  }
                }}
                placeholder="Tìm tên khách, SĐT, email, địa chỉ..."
              />
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setPage(1);
                  setSearch(searchInput);
                }}
              >
                <Search size={13} /> Tìm
              </button>
            </div>

            {subView === "overview" ? (
              <select
                value={channelFilter}
                onChange={(e) => {
                  setChannelFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">Tất cả kênh</option>
                <option value="PANCAKE">Pancake POS</option>
                <option value="VIETTEL">Viettel Post</option>
                <option value="ZALO">Zalo OA</option>
                <option value="SHOPEE">Shopee</option>
                <option value="TIKTOK">TikTok Shop</option>
                <option value="PORTAL_DIRECT">Website</option>
              </select>
            ) : subView === "shopee_tiktok" ? (
              <select
                value={channelFilter}
                onChange={(e) => {
                  setChannelFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">Shopee + TikTok</option>
                <option value="SHOPEE">Chỉ Shopee</option>
                <option value="TIKTOK">Chỉ TikTok Shop</option>
              </select>
            ) : (
              <div className="muted" style={{ fontSize: "0.8rem" }}>Nguồn: Pancake POS</div>
            )}

            <select
              value={rankFilter}
              onChange={(e) => {
                setRankFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">Tất cả hạng</option>
              <option value="DIAMOND">Kim cương (DIAMOND)</option>
              <option value="GOLD">Vàng (GOLD)</option>
              <option value="SILVER">Bạc (SILVER)</option>
              <option value="MEMBER">Thành viên (MEMBER)</option>
            </select>

            <select
              value={provinceFilter}
              onChange={(e) => {
                setProvinceFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">Tất cả tỉnh/TP</option>
              {(data.provinces || []).map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>

            <button
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setSearchInput("");
                setSearch("");
                setChannelFilter("");
                setRankFilter("");
                setProvinceFilter("");
                setPage(1);
              }}
            >
              Xóa lọc
            </button>
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Khách hàng &amp; SĐT</th>
                  <th>Kênh mua</th>
                  <th>Hạng</th>
                  <th>Đơn hàng</th>
                  <th>Doanh thu / Tích lũy</th>
                  <th>Địa chỉ / Tỉnh</th>
                  <th>Đơn gần nhất</th>
                  <th>Hồ sơ</th>
                </tr>
              </thead>
              <tbody>
                {loading && (
                  <tr>
                    <td colSpan={8} className="muted" style={{ textAlign: "center", padding: 20 }}>
                      Đang truy vấn MySQL customer_crm...
                    </td>
                  </tr>
                )}
                {!loading && (data.customers || []).length === 0 && (
                  <tr>
                    <td colSpan={8} className="muted" style={{ textAlign: "center", padding: 20 }}>
                      {subView === "shopee_tiktok"
                        ? "Chưa có dữ liệu đơn Shopee / TikTok trong MySQL customer_crm. Bấm 'Nhập CSV/Dán đơn Shopee · TikTok' để đồng bộ ngay."
                        : "Không tìm thấy khách hàng phù hợp với bộ lọc hiện tại."}
                    </td>
                  </tr>
                )}
                {!loading &&
                  (data.customers || []).map((c) => (
                    <tr key={c.id}>
                      <td>
                        <b>{c.name}</b>
                        <div className="muted" style={{ fontSize: "0.76rem" }}>
                          {c.phone || "(Chưa có SĐT)"}
                          {c.vtp_cancel_count > 0 && (
                            <span style={{ color: "#c81e1e", fontWeight: 600, marginLeft: 6 }}>
                              · Cảnh báo hoàn ({c.vtp_cancel_count})
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                          {(c.channels.length > 0 ? c.channels : ["CRM"]).map((ch) => (
                            <span
                              key={ch}
                              style={{
                                fontSize: "0.7rem",
                                padding: "1px 6px",
                                borderRadius: 6,
                                border: "1px solid var(--border-hairline)",
                                color: "#09090b",
                              }}
                            >
                              {ch}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td style={{ fontSize: "0.8rem", fontWeight: c.rank !== "MEMBER" ? 600 : 400 }}>
                        {RANK_LABELS[c.rank] || c.rank}
                      </td>
                      <td>{fmtNum(c.order_count)}</td>
                      <td>
                        <b>{fmtVnd(Math.max(c.orders_revenue, c.total_spent))}</b>
                      </td>
                      <td style={{ fontSize: "0.78rem", maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis" }}>
                        {c.province || c.address || "—"}
                      </td>
                      <td className="muted" style={{ fontSize: "0.76rem", whiteSpace: "nowrap" }}>
                        {c.last_order_at ? c.last_order_at.slice(0, 10) : c.created_at.slice(0, 10)}
                      </td>
                      <td>
                        <button className="btn btn-secondary btn-sm" onClick={() => openProfile(c.id)}>
                          <Eye size={12} /> 360°
                        </button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>

          {/* PAGINATION */}
          {data.pagination.total_pages > 1 && (
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12 }}>
              <div className="muted" style={{ fontSize: "0.8rem" }}>
                Trang {data.pagination.page} / {data.pagination.total_pages} · Tổng {fmtNum(data.pagination.total)} khách hàng
              </div>
              <div className="btn-row" style={{ gap: 6 }}>
                <button
                  className="btn btn-secondary btn-sm"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Trang trước
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  disabled={page >= data.pagination.total_pages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Trang sau
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* =================== SUBVIEW 3: VIETTEL POST =================== */}
      {subView === "viettel_post" && data?.ok && (
        <div className="card">
          <div className="card-head" style={{ flexWrap: "wrap", gap: 10 }}>
            <div>
              <h2 style={{ margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
                <Truck size={16} /> Khách hàng &amp; Vận đơn Viettel Post ({fmtNum(data.viettel_summary?.total || 0)})
              </h2>
              <div className="muted" style={{ fontSize: "0.8rem", marginTop: 2 }}>
                Bảng <code>viettel_customers</code> từ MySQL <code>customer_crm</code> · Theo dõi tồn cần cứu đơn, hoàn/hủy &amp; đối soát COD.
              </div>
            </div>
            <button
              className="btn btn-secondary btn-sm"
              disabled={syncing}
              onClick={() => runSync("viettel_post")}
            >
              <RefreshCw size={13} /> Đồng bộ &amp; Đối soát VTP LIVE
            </button>
          </div>

          {/* VTP STATUS GROUP FILTER CHIPS */}
          <div className="btn-row" style={{ gap: 6, marginBottom: 12, flexWrap: "wrap" }}>
            {[
              { id: "", label: `Tất cả (${data.viettel_summary?.total || 0})` },
              { id: "PENDING_RESCUE", label: `Tồn cần cứu đơn (${data.viettel_summary?.pending_rescue || 0})` },
              { id: "RETURNING_CANCELLED", label: `Hoàn / Hủy (${data.viettel_summary?.returning_cancelled || 0})` },
              { id: "IN_TRANSIT", label: `Đang giao (${data.viettel_summary?.in_transit || 0})` },
              { id: "DELIVERED", label: `Thành công 501 (${data.viettel_summary?.delivered || 0})` },
            ].map((g) => (
              <button
                key={g.id}
                className={vtpGroup === g.id ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
                onClick={() => {
                  setVtpGroup(g.id);
                  setPage(1);
                }}
              >
                {g.label}
              </button>
            ))}
          </div>

          {/* BLACKLIST WARNING STRIP */}
          {(data.viettel_summary?.blacklist_phones || []).length > 0 && (
            <div
              style={{
                border: "1px solid #d97706",
                borderRadius: 10,
                padding: "8px 12px",
                marginBottom: 12,
                fontSize: "0.82rem",
              }}
            >
              <b>Cảnh báo SĐT từng hoàn/hủy VTP:</b>{" "}
              {(data.viettel_summary?.blacklist_phones || [])
                .slice(0, 6)
                .map((b) => `${b.name} (${b.phone}: ${b.cancel_count} đơn)`)
                .join(" · ")}
            </div>
          )}

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Mã vận đơn</th>
                  <th>Người nhận &amp; SĐT</th>
                  <th>Sản phẩm</th>
                  <th>COD</th>
                  <th>Trạng thái VTP</th>
                  <th>Vị trí / Ghi chú</th>
                </tr>
              </thead>
              <tbody>
                {(data.viettel_shipments || []).map((v) => (
                  <tr key={v.id}>
                    <td>
                      <code>{v.tracking_code}</code>
                      {v.send_date && (
                        <div className="muted" style={{ fontSize: "0.72rem" }}>{v.send_date.slice(0, 10)}</div>
                      )}
                    </td>
                    <td>
                      <b>{v.receiver_fullname || "(Chưa enrich)"}</b>
                      <div className="muted" style={{ fontSize: "0.75rem" }}>
                        {v.receiver_phone || "—"}
                        {v.phone_cancel_count > 0 && (
                          <span style={{ color: "#c81e1e", fontWeight: 600 }}> · {v.phone_cancel_count} lần hoàn</span>
                        )}
                      </div>
                    </td>
                    <td style={{ fontSize: "0.78rem", maxWidth: 220 }}>{v.product_name || "—"}</td>
                    <td style={{ fontWeight: 600, whiteSpace: "nowrap" }}>{fmtVnd(v.cod)}</td>
                    <td>
                      <div style={{ fontSize: "0.78rem", fontWeight: 600 }}>
                        [{v.status ?? "—"}] {v.status_name || VTP_GROUP_LABEL[v.status_group]}
                      </div>
                    </td>
                    <td className="muted" style={{ fontSize: "0.76rem", maxWidth: 260 }}>
                      {v.location_currently || v.return_note || v.receiver_address || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* =================== SUBVIEW 4: ZALO & MESSENGER PAGE =================== */}
      {subView === "zalo_messenger" && data?.ok && (
        <div style={{ display: "grid", gap: 12 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
            {(data.msg_pages || []).map((p) => (
              <div key={p.id} className="card" style={{ padding: 12 }}>
                <div style={{ fontWeight: 700, fontSize: "0.9rem" }}>{p.name}</div>
                <div className="muted" style={{ fontSize: "0.76rem" }}>
                  {p.platform} · Page ID: <code>{p.external_id}</code>
                </div>
                <div style={{ marginTop: 6, fontWeight: 600 }}>{fmtNum(p.contacts_count)} liên hệ khách</div>
              </div>
            ))}
          </div>

          <div className="card">
            <div className="card-head" style={{ flexWrap: "wrap", gap: 10 }}>
              <div>
                <h2 style={{ margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
                  <MessageSquare size={16} /> Khách hàng Zalo OA &amp; Facebook Messenger ({fmtNum(data.pagination.total)})
                </h2>
                <div className="muted" style={{ fontSize: "0.8rem", marginTop: 2 }}>
                  Hợp nhất từ <code>msg_contacts</code> + <code>users.zalo_user_id</code> + <code>customer_contact_identities</code>.
                </div>
              </div>
              <div className="btn-row" style={{ gap: 6 }}>
                <button
                  className="btn btn-secondary btn-sm"
                  disabled={syncing}
                  onClick={() => runSync("zalo_messenger")}
                >
                  <RefreshCw size={13} /> Hợp nhất SĐT Zalo/Messenger
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setImportChannel("zalo");
                    setShowImportModal(true);
                  }}
                >
                  <Upload size={13} /> Nhập danh sách Zalo OA
                </button>
              </div>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Tên liên hệ</th>
                    <th>Fanpage / Kênh</th>
                    <th>SĐT trích xuất</th>
                    <th>PSID</th>
                    <th>Liên kết hồ sơ CRM</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.messenger_contacts || []).map((m) => (
                    <tr key={m.id}>
                      <td><b>{m.name}</b></td>
                      <td>{m.page_name}</td>
                      <td>{m.phone || <span className="muted">Chưa có SĐT</span>}</td>
                      <td><code style={{ fontSize: "0.74rem" }}>{m.psid}</code></td>
                      <td>
                        {m.linked_user_id ? (
                          <button className="btn btn-secondary btn-sm" onClick={() => openProfile(m.linked_user_id!)}>
                            <Eye size={12} /> {RANK_LABELS[m.linked_user_rank || "MEMBER"]} · {fmtVnd(m.linked_total_spent)}
                          </button>
                        ) : (
                          <span className="muted" style={{ fontSize: "0.76rem" }}>Chưa khớp SĐT</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =================== SUBVIEW 6: SYNC & CHANNELS CONFIG =================== */}
      {subView === "sync_channels" && data?.ok && (
        <div style={{ display: "grid", gap: 14 }}>
          <div className="card">
            <div className="card-head">
              <div>
                <h2 style={{ margin: 0 }}>Tích hợp Kênh trong NextAI Unified MySQL</h2>
                <div className="muted" style={{ fontSize: "0.8rem" }}>
                  Đọc/ghi trực tiếp vào <code>store_integrations</code> và <code>order_sources</code> trong CSDL riêng của NextAI (sẵn sàng triển khai Local &amp; Cloud).
                </div>
              </div>
              <button className="btn btn-secondary btn-sm" disabled={syncing} onClick={() => runSync("all", 7)}>
                <RefreshCw size={13} /> Chạy Đồng bộ Toàn Kênh
              </button>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Nền tảng</th>
                    <th>Shop / Tài khoản</th>
                    <th>Trạng thái</th>
                    <th>Cập nhật cuối</th>
                    <th>Thao tác nhanh</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.summary.channels || []).map((ch) => (
                    <tr key={ch.code}>
                      <td><b>{ch.label}</b> (<code>{ch.code}</code>)</td>
                      <td>{ch.shop_or_account || "—"}</td>
                      <td>{ch.integration_active ? "Đang hoạt động" : "Chưa bật OAuth / Import"}</td>
                      <td className="muted" style={{ fontSize: "0.78rem" }}>
                        {ch.last_synced_at ? ch.last_synced_at.slice(0, 19).replace("T", " ") : "—"}
                      </td>
                      <td>
                        {ch.code === "PANCAKE" ? (
                          <button className="btn btn-secondary btn-sm" disabled={syncing} onClick={() => runSync("pancake", 7)}>
                            Đồng bộ Pancake
                          </button>
                        ) : ch.code === "VIETTEL" ? (
                          <button className="btn btn-secondary btn-sm" disabled={syncing} onClick={() => runSync("viettel_post")}>
                            Đối soát VTP
                          </button>
                        ) : ch.code === "MESSENGER" ? (
                          <button className="btn btn-secondary btn-sm" disabled={syncing} onClick={() => runSync("zalo_messenger")}>
                            Hợp nhất Page
                          </button>
                        ) : (
                          <button
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              setImportChannel(ch.code === "ZALO" ? "zalo" : ch.code === "TIKTOK" ? "tiktok" : "shopee");
                              setShowImportModal(true);
                            }}
                          >
                            Nhập dữ liệu {ch.label}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <h2 style={{ margin: 0 }}>Nhật ký Đồng bộ Kênh (<code>crm_portal_sync_logs</code>)</h2>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Thời gian</th>
                    <th>Kênh</th>
                    <th>Chế độ</th>
                    <th>Trạng thái</th>
                    <th>Khách / Đơn</th>
                    <th>Chi tiết thực tế</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.sync_logs || []).length === 0 && (
                    <tr>
                      <td colSpan={6} className="muted" style={{ textAlign: "center", padding: 16 }}>
                        Chưa có lượt đồng bộ nào được ghi nhận từ Web Portal.
                      </td>
                    </tr>
                  )}
                  {(data.sync_logs || []).map((l) => (
                    <tr key={l.id}>
                      <td className="muted" style={{ fontSize: "0.76rem", whiteSpace: "nowrap" }}>
                        {l.created_at.slice(0, 19).replace("T", " ")}
                      </td>
                      <td><b>{l.channel}</b></td>
                      <td><code>{l.mode}</code></td>
                      <td>{l.status}</td>
                      <td>{l.upserted_customers} KH / {l.upserted_orders} đơn</td>
                      <td style={{ fontSize: "0.78rem" }}>{l.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =================== 360 CUSTOMER PROFILE MODAL =================== */}
      {profile && (
        <div className="modal-backdrop" onClick={() => setProfile(null)}>
          <div className="modal-sheet" style={{ width: "min(860px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2 style={{ margin: 0 }}>
                  {profileLoading ? "Đang tải Hồ sơ 360°..." : `${profile.customer?.name} · ${profile.customer?.phone || "Chưa có SĐT"}`}
                </h2>
                {!profileLoading && profile.customer && (
                  <div className="muted" style={{ fontSize: "0.8rem" }}>
                    Hạng: {RANK_LABELS[profile.customer.rank] || profile.customer.rank} · Chi tiêu:{" "}
                    {fmtVnd(profile.customer.total_spent)} · Mã GT: <code>{profile.customer.referral_code}</code>
                  </div>
                )}
              </div>
              <button className="btn btn-secondary btn-sm" onClick={() => setProfile(null)}>
                <X size={15} />
              </button>
            </div>
            {!profileLoading && profile.customer && (
              <div className="modal-body" style={{ display: "grid", gap: 12, maxHeight: "75vh", overflow: "auto" }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, fontSize: "0.84rem" }}>
                  <div style={{ border: "1px solid var(--border-hairline)", borderRadius: 10, padding: 10 }}>
                    <div><b>Địa chỉ:</b> {profile.customer.address || "—"}</div>
                    <div><b>Tỉnh/TP:</b> {profile.customer.province || "—"}</div>
                    <div><b>Email:</b> {profile.customer.email || "—"}</div>
                  </div>
                  <div style={{ border: "1px solid var(--border-hairline)", borderRadius: 10, padding: 10 }}>
                    <div><b>Tổng đơn CRM:</b> {(profile.orders || []).length} đơn</div>
                    <div><b>Vận đơn VTP khớp SĐT:</b> {(profile.viettel_shipments || []).length} vận đơn</div>
                    <div>
                      <b>Cảnh báo hoàn/hủy:</b>{" "}
                      <span style={{ color: profile.vtp_cancel_count > 0 ? "#c81e1e" : "#135638", fontWeight: 600 }}>
                        {profile.vtp_cancel_count > 0 ? `${profile.vtp_cancel_count} lần hoàn/hủy` : "An toàn (0)"}
                      </span>
                    </div>
                  </div>
                </div>

                <div>
                  <h3 style={{ margin: "4px 0 8px", fontSize: "0.9rem" }}>Lịch sử Đơn hàng ({(profile.orders || []).length})</h3>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Mã đơn</th>
                          <th>Nguồn</th>
                          <th>Sản phẩm</th>
                          <th>Tổng tiền</th>
                          <th>Trạng thái</th>
                          <th>Ngày đặt</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(profile.orders || []).map((o: any) => (
                          <tr key={o.id}>
                            <td><code>{o.order_code}</code></td>
                            <td>{o.source}</td>
                            <td style={{ fontSize: "0.78rem" }}>
                              {(o.items || []).length > 0
                                ? o.items.map((i: any) => `${i.product_name} x${i.quantity}`).join(", ")
                                : o.note || "—"}
                            </td>
                            <td style={{ fontWeight: 600 }}>{fmtVnd(o.total_amount)}</td>
                            <td>{o.status}</td>
                            <td className="muted" style={{ fontSize: "0.76rem" }}>{o.created_at.slice(0, 10)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* =================== BATCH IMPORT MODAL (SHOPEE / TIKTOK / ZALO) =================== */}
      {showImportModal && (
        <div className="modal-backdrop" onClick={() => setShowImportModal(false)}>
          <div className="modal-sheet" style={{ width: "min(720px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2 style={{ margin: 0 }}>Nhập / Đồng bộ nhanh Data Khách hàng vào MySQL CRM</h2>
                <div className="muted" style={{ fontSize: "0.8rem" }}>
                  Tự chuẩn hóa SĐT (0xxx/84xxx), chống trùng khách hàng và ghi thẳng vào <code>users</code> + <code>orders</code>.
                </div>
              </div>
              <button className="btn btn-secondary btn-sm" onClick={() => setShowImportModal(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body" style={{ display: "grid", gap: 10 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <label style={{ fontSize: "0.84rem", fontWeight: 600 }}>Kênh nguồn:</label>
                <select value={importChannel} onChange={(e) => setImportChannel(e.target.value as any)}>
                  <option value="shopee">Shopee</option>
                  <option value="tiktok">TikTok Shop</option>
                  <option value="zalo">Zalo OA</option>
                </select>
              </div>
              <div className="muted" style={{ fontSize: "0.78rem" }}>
                Dán từng dòng theo cột (ngăn bằng dấu phẩy hoặc copy trực tiếp từ Excel/Tab):{" "}
                <code>Họ tên, SĐT, Mã đơn, Tổng tiền, Tỉnh/TP, Tên sản phẩm, UID kênh</code>
              </div>
              <textarea
                rows={7}
                value={importRaw}
                onChange={(e) => setImportRaw(e.target.value)}
                placeholder={"Nguyễn Thị Lan, 0912345678, SP-20261202-01, 1250000, Hà Nội, Váy Kemy Size M"}
              />
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button className="btn btn-secondary btn-sm" onClick={() => setShowImportModal(false)}>
                  Đóng
                </button>
                <button className="btn btn-primary btn-sm" disabled={syncing} onClick={handleImportSubmit}>
                  <Upload size={13} /> {syncing ? "Đang ghi MySQL..." : "Đồng bộ vào MySQL"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
