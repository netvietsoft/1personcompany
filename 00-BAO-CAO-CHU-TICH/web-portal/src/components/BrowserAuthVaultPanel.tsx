"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Chrome,
  Cookie,
  Globe,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { BrowserVaultAccountView } from "@/lib/browser-auth-vault";

interface BrowserAuthVaultPanelProps {
  onNotify: (msg: string, err?: boolean) => void;
}

const STATUS_META: Record<
  BrowserVaultAccountView["session_status"],
  { label: string; cls: string }
> = {
  COOKIE_LIVE: { label: "Đã có Cookie LIVE (Chạy Server/Mobile OK)", cls: "pill-ok" },
  PROFILE_SAVED: { label: "Đã lưu Chrome Profile", cls: "pill-ok" },
  CREDENTIALS_READY: { label: "Đã lưu User + Pass mã hóa", cls: "pill-blue" },
  NOT_CONFIGURED: { label: "Chưa cấu hình đăng nhập", cls: "pill-warn" },
};

export default function BrowserAuthVaultPanel({ onNotify }: BrowserAuthVaultPanelProps) {
  const [accounts, setAccounts] = useState<BrowserVaultAccountView[]>([]);
  const [summary, setSummary] = useState({ total: 0, cookie_live: 0, credentials_ready: 0, profile_saved: 0 });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // Add / Edit Account Modal
  const [editing, setEditing] = useState<{
    id?: string;
    platform: string;
    label: string;
    login_url: string;
    username: string;
    password: string;
    totp_secret: string;
    notes: string;
    preferred_auth_mode: "COOKIE_SESSION" | "CREDENTIALS_AUTO" | "HYBRID";
  } | null>(null);

  // Import Cookie Modal
  const [cookieTarget, setCookieTarget] = useState<BrowserVaultAccountView | null>(null);
  const [cookieInput, setCookieInput] = useState("");

  const loadVault = useCallback(async () => {
    try {
      const res = await fetch("/api/vault/accounts", { cache: "no-store" }).then((r) => r.json());
      if (res.ok) {
        setAccounts(res.accounts || []);
        if (res.summary) setSummary(res.summary);
      }
    } catch {
      onNotify("Không tải được Kho Tài khoản & Phiên AI.", true);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    loadVault();
  }, [loadVault]);

  const openEditModal = (a?: BrowserVaultAccountView) => {
    if (a) {
      setEditing({
        id: a.id,
        platform: a.platform,
        label: a.label,
        login_url: a.login_url,
        username: a.username || "",
        password: "",
        totp_secret: "",
        notes: a.notes || "",
        preferred_auth_mode: a.preferred_auth_mode || "HYBRID",
      });
    } else {
      setEditing({
        platform: "",
        label: "",
        login_url: "https://",
        username: "",
        password: "",
        totp_secret: "",
        notes: "",
        preferred_auth_mode: "HYBRID",
      });
    }
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setBusy(true);
    try {
      const res = await fetch("/api/vault/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "SAVE_ACCOUNT", account: editing }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error || "Không lưu được tài khoản.");
      onNotify(`Đã mã hóa AES-256 & lưu thông tin tài khoản "${editing.label}" cho AI Agent.`);
      setEditing(null);
      await loadVault();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi lưu tài khoản", true);
    } finally {
      setBusy(false);
    }
  };

  const handleImportCookies = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cookieTarget || !cookieInput.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/vault/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "IMPORT_COOKIES",
          account_id: cookieTarget.id,
          cookies_raw: cookieInput,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error || "Không nạp được Cookie.");
      onNotify(`Đã nạp ${res.imported_count} cookie cho ${cookieTarget.label} — Playwright & AI Agent đã tự động đăng nhập sẵn!`);
      setCookieTarget(null);
      setCookieInput("");
      await loadVault();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi nạp Cookie", true);
    } finally {
      setBusy(false);
    }
  };

  const handleOpenLocalBrowser = async (a: BrowserVaultAccountView) => {
    setBusy(true);
    try {
      const res = await fetch("/api/vault/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "OPEN_LOGIN_BROWSER", account_id: a.id }),
      }).then((r) => r.json());
      onNotify(res.detail || (res.ok ? "Đã mở trình duyệt đăng nhập." : "Máy chủ headless — hãy dùng Nạp Cookie JSON."), !res.ok);
      await loadVault();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi mở trình duyệt", true);
    } finally {
      setBusy(false);
    }
  };

  const handleClearSession = async (a: BrowserVaultAccountView) => {
    if (!window.confirm(`Xóa phiên Cookie đã lưu của "${a.label}"?`)) return;
    setBusy(true);
    try {
      const res = await fetch("/api/vault/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "CLEAR_SESSION", account_id: a.id }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(`Đã đăng xuất & xóa cookie phiên của "${a.label}".`);
      await loadVault();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xóa phiên", true);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAccount = async (a: BrowserVaultAccountView) => {
    if (!window.confirm(`Xóa hoàn toàn cấu hình tài khoản "${a.label}" khỏi Kho?`)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/vault/accounts?id=${encodeURIComponent(a.id)}`, { method: "DELETE" }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(`Đã xóa "${a.label}" khỏi Kho Tài khoản AI.`);
      await loadVault();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xóa tài khoản", true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {/* ARCHITECTURE EXPLANATION CARD */}
      <div className="card" style={{ background: "#f8fafc" }}>
        <div className="card-head" style={{ marginBottom: 8 }}>
          <div>
            <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <ShieldCheck size={18} color="#0284c7" /> Kho Tài Khoản &amp; Phiên Đăng Nhập AI (Playwright Tự Vận Hành)
            </h2>
            <div className="muted" style={{ marginTop: 3, lineHeight: 1.5 }}>
              Giải quyết triệt để bài toán AI Agent mở <b>Facebook, Pancake, Shopee, TikTok, Viettel Post</b> chạy ngầm trên <b>Máy cá nhân, Server Cloud hoặc điều khiển từ Mobile App</b>:
            </div>
          </div>
          <div className="btn-row">
            <button className="btn btn-secondary btn-sm" disabled={loading} onClick={() => loadVault()}>
              <RefreshCw size={13} /> Làm mới
            </button>
            <button className="btn btn-primary btn-sm" onClick={() => openEditModal()}>
              <Plus size={14} /> Thêm Website / Tài khoản
            </button>
          </div>
        </div>

        <div className="org-grid-3" style={{ fontSize: "0.8rem", color: "#334155" }}>
          <div style={{ background: "#fff", border: "1px solid var(--border-hairline)", borderRadius: 10, padding: 12 }}>
            <b style={{ color: "#0369a1" }}>Cách 1 · Nạp Cookie JSON (Khuyên dùng Server / Mobile)</b>
            <div className="muted" style={{ marginTop: 4 }}>
              Xuất Cookie từ Chrome (Cookie-Editor) dán vào đây 1 lần ➔ lưu thành <code>storage_state.json</code>. AI Agent mở Facebook/Shopee <b>đã đăng nhập sẵn</b>, không bị Checkpoint &amp; không cần màn hình!
            </div>
          </div>
          <div style={{ background: "#fff", border: "1px solid var(--border-hairline)", borderRadius: 10, padding: 12 }}>
            <b style={{ color: "#15803d" }}>Cách 2 · Đặt sẵn User / Pass mã hóa AES-256</b>
            <div className="muted" style={{ marginTop: 4 }}>
              Lưu sẵn Email/SĐT + Mật khẩu + mã 2FA (mã hóa AES-256-GCM tại máy chủ, không lộ ra web &amp; không push GitHub). Khi phiên hết hạn, Agent tự động đăng nhập lại.
            </div>
          </div>
          <div style={{ background: "#fff", border: "1px solid var(--border-hairline)", borderRadius: 10, padding: 12 }}>
            <b style={{ color: "#7c3aed" }}>Cách 3 · Mở Chrome đăng nhập 1 lần (Máy PC)</b>
            <div className="muted" style={{ marginTop: 4 }}>
              Bấm <b>Mở Chrome đăng nhập</b> ➔ Chủ tịch tự đăng nhập + xác minh 2FA 1 lần duy nhất ➔ phiên lưu vĩnh viễn vào <code>chrome_profile</code> riêng để Agent dùng ngầm mãi về sau.
            </div>
          </div>
        </div>
      </div>

      {/* METRICS */}
      <div className="metric-grid" style={{ marginBottom: 0 }}>
        <div className="metric-card">
          <div className="metric-label">Tổng nền tảng quản lý</div>
          <div className="metric-value">{summary.total}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Phiên Cookie LIVE</div>
          <div className="metric-value" style={{ color: "var(--signal-ok)" }}>{summary.cookie_live}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Đã lưu User + Pass mã hóa</div>
          <div className="metric-value" style={{ color: "var(--accent-blue)" }}>{summary.credentials_ready}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Chrome Profile cố định</div>
          <div className="metric-value">{summary.profile_saved}</div>
        </div>
      </div>

      {/* ACCOUNTS LIST */}
      <div className="card">
        <div className="card-head">
          <h2>Danh sách Nền tảng &amp; Trạng thái Phiên đăng nhập ({accounts.length})</h2>
        </div>

        {loading ? (
          <p className="muted">Đang tải danh sách Kho Tài khoản AI...</p>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 420px), 1fr))", gap: 14 }}>
            {accounts.map((a) => {
              const st = STATUS_META[a.session_status] || STATUS_META.NOT_CONFIGURED;
              return (
                <div
                  key={a.id}
                  style={{
                    border: "1px solid var(--border-hairline)",
                    borderRadius: 12,
                    padding: 15,
                    background: "#ffffff",
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  <div className="row-head" style={{ alignItems: "flex-start" }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <Globe size={15} color="#0284c7" />
                        <b style={{ fontSize: "0.95rem" }}>{a.label}</b>
                        <span className={`pill ${st.cls}`}>{st.label}</span>
                      </div>
                      <div className="muted" style={{ fontSize: "0.77rem", marginTop: 3 }}>{a.login_url}</div>
                    </div>
                    <button
                      className="btn btn-ghost btn-sm"
                      disabled={busy}
                      title="Xóa nền tảng này"
                      onClick={() => handleDeleteAccount(a)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>

                  {a.notes && <div className="muted" style={{ fontSize: "0.8rem", lineHeight: 1.45 }}>{a.notes}</div>}

                  <div
                    style={{
                      background: "#f8fafc",
                      border: "1px solid var(--border-hairline)",
                      borderRadius: 9,
                      padding: "8px 10px",
                      fontSize: "0.79rem",
                      display: "grid",
                      gap: 4,
                    }}
                  >
                    <div>
                      <KeyRound size={12} style={{ verticalAlign: "-2px" }} /> <b>Tài khoản:</b>{" "}
                      {a.username ? <span>{a.username}</span> : <span className="muted">(Chưa nhập)</span>}
                      {" · "}
                      <b>Mật khẩu:</b> {a.has_password ? <span style={{ color: "#15803d" }}>•••••••• (AES-256)</span> : <span className="muted">(Chưa đặt)</span>}
                      {a.has_totp && <span className="pill pill-ok" style={{ marginLeft: 6, fontSize: "0.68rem" }}>Có 2FA</span>}
                    </div>
                    <div>
                      <Cookie size={12} style={{ verticalAlign: "-2px" }} /> <b>Phiên Cookie Playwright:</b>{" "}
                      {a.has_cookie_session ? (
                        <span style={{ color: "#15803d", fontWeight: 600 }}>
                          {a.cookie_count} cookies (Cập nhật {a.cookie_updated_at})
                        </span>
                      ) : (
                        <span className="muted">Chưa nạp cookie</span>
                      )}
                    </div>
                  </div>

                  <div className="btn-row" style={{ gap: 6, flexWrap: "wrap" }}>
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={busy}
                      onClick={() => {
                        setCookieTarget(a);
                        setCookieInput("");
                      }}
                    >
                      <Upload size={12} /> Nạp Cookie JSON
                    </button>
                    <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => openEditModal(a)}>
                      <Lock size={12} /> Đặt User / Pass
                    </button>
                    <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => handleOpenLocalBrowser(a)}>
                      <Chrome size={12} /> Mở Chrome đăng nhập 1 lần
                    </button>
                    {a.has_cookie_session && (
                      <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => handleClearSession(a)}>
                        Xóa phiên
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* MODAL 1: SAVE CREDENTIALS (AES-256 ENCRYPTED) */}
      {editing && (
        <div className="modal-backdrop" onClick={() => !busy && setEditing(null)}>
          <div className="modal-sheet" style={{ width: "min(680px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2 style={{ margin: 0 }}>{editing.id ? `Cấu hình tài khoản: ${editing.label}` : "Thêm Website / Tài khoản AI mới"}</h2>
                <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>
                  Mật khẩu &amp; mã 2FA được mã hóa AES-256-GCM an toàn trên máy chủ, không bao giờ gửi công khai.
                </div>
              </div>
              <button className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleSaveAccount}>
              <div className="modal-body form-stack" style={{ display: "grid", gap: 12 }}>
                <div className="org-grid-2">
                  <label className="org-form-field">
                    <span>Tên nền tảng / Website *</span>
                    <input
                      required
                      placeholder="VD: Facebook / Meta Business"
                      value={editing.label}
                      onChange={(e) => setEditing({ ...editing, label: e.target.value })}
                    />
                  </label>
                  <label className="org-form-field">
                    <span>URL trang đăng nhập *</span>
                    <input
                      required
                      placeholder="https://www.facebook.com/login"
                      value={editing.login_url}
                      onChange={(e) => setEditing({ ...editing, login_url: e.target.value })}
                    />
                  </label>
                </div>

                <div className="org-grid-2">
                  <label className="org-form-field">
                    <span>Email / SĐT / Tên đăng nhập</span>
                    <input
                      placeholder="VD: admin@minhchau.vn hoặc 090..."
                      value={editing.username}
                      onChange={(e) => setEditing({ ...editing, username: e.target.value })}
                    />
                  </label>
                  <label className="org-form-field">
                    <span>Mật khẩu {editing.id ? "(để trống nếu giữ nguyên mật khẩu cũ)" : ""}</span>
                    <input
                      type="password"
                      autoComplete="new-password"
                      placeholder="Nhập mật khẩu để mã hóa AES-256..."
                      value={editing.password}
                      onChange={(e) => setEditing({ ...editing, password: e.target.value })}
                    />
                  </label>
                </div>

                <div className="org-grid-2">
                  <label className="org-form-field">
                    <span>Khóa bí mật 2FA TOTP (tùy chọn)</span>
                    <input
                      type="password"
                      placeholder="VD: JBSWY3DPEHPK3PXP (nếu bật Authenticator)"
                      value={editing.totp_secret}
                      onChange={(e) => setEditing({ ...editing, totp_secret: e.target.value })}
                    />
                  </label>
                  <label className="org-form-field">
                    <span>Chế độ ưu tiên đăng nhập AI</span>
                    <select
                      value={editing.preferred_auth_mode}
                      onChange={(e) => setEditing({ ...editing, preferred_auth_mode: e.target.value as any })}
                    >
                      <option value="HYBRID">Kết hợp: Ưu tiên Cookie ➔ Hết hạn tự dùng User/Pass</option>
                      <option value="COOKIE_SESSION">Chỉ dùng Cookie Session đã nạp sẵn</option>
                      <option value="CREDENTIALS_AUTO">Tự động điền User/Pass khi mở Playwright</option>
                    </select>
                  </label>
                </div>

                <label className="org-form-field">
                  <span>Ghi chú phạm vi AI Agent được thao tác</span>
                  <textarea
                    rows={2}
                    placeholder="VD: Chỉ cho phép xem ảnh Fanpage đối thủ, lấy số liệu đơn hàng, không tự ý đổi mật khẩu..."
                    value={editing.notes}
                    onChange={(e) => setEditing({ ...editing, notes: e.target.value })}
                  />
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setEditing(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  <CheckCircle2 size={14} /> {busy ? "Đang mã hóa & lưu..." : "Lưu vào Kho Tài khoản AI"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: IMPORT COOKIES JSON (SERVER & MOBILE READY) */}
      {cookieTarget && (
        <div className="modal-backdrop" onClick={() => !busy && setCookieTarget(null)}>
          <div className="modal-sheet" style={{ width: "min(700px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2 style={{ margin: 0 }}>Nạp Cookie Phiên Đăng Nhập — {cookieTarget.label}</h2>
                <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>
                  Hỗ trợ dán JSON từ tiện ích <b>Cookie-Editor / EditThisCookie</b>, Playwright <code>storageState</code>, hoặc chuỗi <code>c_user=...; xs=...;</code>.
                </div>
              </div>
              <button className="btn btn-ghost btn-sm" onClick={() => setCookieTarget(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleImportCookies}>
              <div className="modal-body form-stack">
                <label className="org-form-field">
                  <span>Dán Cookie JSON hoặc chuỗi Cookie Header tại đây *</span>
                  <textarea
                    required
                    rows={8}
                    style={{ fontFamily: "var(--font-mono)", fontSize: "0.78rem", minHeight: 160 }}
                    placeholder='[{"name":"c_user","value":"...","domain":".facebook.com","path":"/"}, ...]'
                    value={cookieInput}
                    onChange={(e) => setCookieInput(e.target.value)}
                  />
                </label>
                <div className="muted" style={{ fontSize: "0.78rem" }}>
                  Sau khi bấm Lưu, mọi AI Agent chạy Playwright ngầm trên PC hoặc Server Cloud sẽ tự động sử dụng phiên đăng nhập này mà không hiện màn hình đăng nhập.
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setCookieTarget(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy || !cookieInput.trim()}>
                  <Cookie size={14} /> {busy ? "Đang nạp phiên..." : "Lưu Phiên Cookie cho AI Agent"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
