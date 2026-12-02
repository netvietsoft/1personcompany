"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Cpu,
  FolderGit2,
  Globe,
  KeyRound,
  MessageSquare,
  Palette,
  Play,
  RefreshCw,
  RotateCcw,
  Server,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
} from "lucide-react";
import BrowserAuthVaultPanel from "./BrowserAuthVaultPanel";

type SettingsSectionKey =
  | "general"
  | "appearance"
  | "chat"
  | "host_daemon"
  | "providers"
  | "auth_vault"
  | "workspaces";

interface SystemSettingsPanelProps {
  onNotify: (msg: string, err?: boolean) => void;
  onNavigatePath?: (href: string) => void;
}

const EFFORT_OPTIONS: Array<{ value: "low" | "medium" | "high" | "xhigh" | "max" | "ultra"; label: string }> = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "XHigh" },
  { value: "max", label: "Max" },
  { value: "ultra", label: "Ultra" },
];

export default function SystemSettingsPanel({ onNotify, onNavigatePath }: SystemSettingsPanelProps) {
  const [section, setSection] = useState<SettingsSectionKey>("host_daemon");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState<any>(null);
  const [host, setHost] = useState<any>(null);

  const loadAll = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      try {
        const res = await fetch(`/api/settings${forceRefresh ? "?refresh=1" : ""}`, { cache: "no-store" });
        const data = await res.json();
        if (data.ok) {
          setSettings(data.settings);
          setHost(data.host);
        }
      } catch {
        onNotify("Không thể tải cấu hình hệ thống.", true);
      } finally {
        setLoading(false);
      }
    },
    [onNotify]
  );

  useEffect(() => {
    loadAll(false);
  }, [loadAll]);

  async function savePatch(patch: Record<string, any>, silent = false) {
    setBusy(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "SAVE_SETTINGS", settings: patch }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        onNotify(data.error || "Lưu cấu hình thất bại.", true);
      } else {
        setSettings(data.settings);
        setHost(data.host);
        if (!silent) onNotify(data.message || "Đã lưu cấu hình hệ thống.");
      }
    } catch (err) {
      onNotify(`Lỗi lưu cấu hình: ${String(err)}`, true);
    } finally {
      setBusy(false);
    }
  }

  async function toggleProvider(providerId: string, nextEnabled: boolean) {
    setBusy(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "TOGGLE_PROVIDER", provider_id: providerId, enabled: nextEnabled }),
      });
      const data = await res.json();
      if (data.ok) {
        setSettings(data.settings);
        setHost(data.host);
        onNotify(data.message);
      } else {
        onNotify(data.error || "Không thể đổi trạng thái nhà cung cấp.", true);
      }
    } finally {
      setBusy(false);
    }
  }

  async function runServerAction(
    action: "CHECK_DAEMON" | "START_DAEMON" | "STOP_DAEMON" | "RESTART_DAEMON" | "HIBERNATE_SESSIONS" | "REFRESH_CLI_MODELS"
  ) {
    setBusy(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (data.host) setHost(data.host);
      if (data.settings) setSettings(data.settings);
      onNotify(data.message || "Đã cập nhật trạng thái máy chủ.", !data.ok);
    } finally {
      setBusy(false);
    }
  }

  const allProviders: any[] = host?.providers || [];
  const selectedProviderObj =
    allProviders.find((p) => p.id === settings?.default_provider) ||
    allProviders.find((p) => (p.models || []).length > 0) ||
    null;
  const daemon = host?.daemon || { online: false, pid: null, port: 4789, uptime_sec: 0, active_jobs_count: 0, total_executed: 0, detail: "" };

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {/* HEADER */}
      <div className="card" style={{ padding: "14px 18px" }}>
        <div className="row-head" style={{ alignItems: "center" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Settings size={20} color="#135638" />
            <div>
              <h2 style={{ margin: 0, fontSize: "1.08rem" }}>Cài đặt Hệ thống, NextAI Daemon &amp; CLI Models</h2>
              <div className="muted" style={{ fontSize: "0.8rem" }}>
                Tự vận hành NextAI Local Daemon độc lập (cổng {daemon.port}) · Tự quét danh sách model thật từ các CLI đã cài trên máy ({host?.total_discovered_models ?? 0} models)
              </div>
            </div>
          </div>
          <div className="btn-row">
            <button
              className="btn btn-secondary btn-sm"
              disabled={busy || loading}
              onClick={() => runServerAction("REFRESH_CLI_MODELS")}
            >
              <RefreshCw size={13} /> Quét lại Model từ CLI máy
            </button>
          </div>
        </div>
      </div>

      {/* 2-COLUMN SETTINGS SHELL */}
      <div className="settings-shell">
        <nav className="settings-nav" aria-label="Danh mục cài đặt">
          <div className="settings-nav-section">Ứng dụng (App)</div>
          <button
            type="button"
            className={`settings-nav-item ${section === "general" ? "is-active" : ""}`}
            onClick={() => setSection("general")}
          >
            <Globe size={15} /> Chung (General)
          </button>
          <button
            type="button"
            className={`settings-nav-item ${section === "appearance" ? "is-active" : ""}`}
            onClick={() => setSection("appearance")}
          >
            <Palette size={15} /> Giao diện (Appearance)
          </button>
          <button
            type="button"
            className={`settings-nav-item ${section === "chat" ? "is-active" : ""}`}
            onClick={() => setSection("chat")}
          >
            <MessageSquare size={15} /> Khung Chat &amp; Quyền AI
          </button>

          <div className="settings-nav-section">Máy chủ &amp; CLI (Host)</div>
          <button
            type="button"
            className={`settings-nav-item ${section === "host_daemon" ? "is-active" : ""}`}
            onClick={() => setSection("host_daemon")}
          >
            <Server size={15} /> Host &amp; NextAI Daemon
          </button>
          <button
            type="button"
            className={`settings-nav-item ${section === "providers" ? "is-active" : ""}`}
            onClick={() => setSection("providers")}
          >
            <Cpu size={15} /> Nhà cung cấp AI (CLI Live)
          </button>
          <button
            type="button"
            className={`settings-nav-item ${section === "auth_vault" ? "is-active" : ""}`}
            onClick={() => setSection("auth_vault")}
          >
            <KeyRound size={15} /> Kho Tài khoản &amp; Cookie AI
          </button>
          <button
            type="button"
            className={`settings-nav-item ${section === "workspaces" ? "is-active" : ""}`}
            onClick={() => setSection("workspaces")}
          >
            <FolderGit2 size={15} /> Workspaces &amp; Dữ liệu
          </button>
        </nav>

        <div className="settings-content">
          {loading || !settings || !host ? (
            <p className="muted">Đang quét trực tiếp các AI CLI (`agy`, `codex`, `claude`, `ollama`) và kiểm tra NextAI Daemon...</p>
          ) : (
            <>
              {/* 1. GENERAL */}
              {section === "general" && (
                <div>
                  <h3 style={{ margin: "0 0 12px" }}>Cài đặt Chung (General)</h3>
                  <div className="settings-row">
                    <div>
                      <b>Ngôn ngữ giao diện</b>
                      <div className="muted" style={{ fontSize: "0.78rem" }}>Áp dụng cho nhãn điều hướng và thông báo Portal</div>
                    </div>
                    <select
                      value={settings.language}
                      onChange={(e) => savePatch({ language: e.target.value })}
                      style={{ width: 180 }}
                    >
                      <option value="vi">Tiếng Việt</option>
                      <option value="en">English</option>
                    </select>
                  </div>

                  <div className="settings-row">
                    <div>
                      <b>Mở báo cáo sang tab mới (URL riêng)</b>
                      <div className="muted" style={{ fontSize: "0.78rem" }}>Khi bấm Xem báo cáo sẽ mở trực tiếp sang tab trình duyệt mới</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(settings.auto_open_reports_new_tab)}
                      className={`settings-switch ${settings.auto_open_reports_new_tab ? "is-on" : ""}`}
                      onClick={() => savePatch({ auto_open_reports_new_tab: !settings.auto_open_reports_new_tab })}
                    />
                  </div>

                  <div className="settings-row">
                    <div>
                      <b>Ẩn log hệ thống &amp; lịch sử chat khỏi trang Kết quả hoàn thành</b>
                      <div className="muted" style={{ fontSize: "0.78rem" }}>Loại bỏ DAILY_ADS_WATCHDOG, ACTION_ACTIVITY_LOG, CEO_CHAT_HISTORY khỏi danh sách báo cáo</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(settings.hide_internal_logs_in_reports)}
                      className={`settings-switch ${settings.hide_internal_logs_in_reports ? "is-on" : ""}`}
                      onClick={() => savePatch({ hide_internal_logs_in_reports: !settings.hide_internal_logs_in_reports })}
                    />
                  </div>
                </div>
              )}

              {/* 2. APPEARANCE */}
              {section === "appearance" && (
                <div>
                  <h3 style={{ margin: "0 0 12px" }}>Giao diện (Appearance)</h3>
                  <div className="settings-row">
                    <div>
                      <b>Mật độ hiển thị bảng &amp; thẻ</b>
                      <div className="muted" style={{ fontSize: "0.78rem" }}>Tối ưu khoảng trống trên màn hình 100%, nền trắng chữ đen/xanh sạch sẽ</div>
                    </div>
                    <select
                      value={settings.theme_density}
                      onChange={(e) => savePatch({ theme_density: e.target.value })}
                      style={{ width: 190 }}
                    >
                      <option value="compact">Gọn gàng (Compact)</option>
                      <option value="comfortable">Thoải mái (Comfortable)</option>
                    </select>
                  </div>
                  <div className="settings-row">
                    <div>
                      <b>Cỡ chữ khung Chat điều hành</b>
                      <div className="muted" style={{ fontSize: "0.78rem" }}>Tăng cỡ chữ giúp đọc báo cáo CEO &amp; Giám đốc rõ ràng hơn</div>
                    </div>
                    <select
                      value={settings.chat_font_scale}
                      onChange={(e) => savePatch({ chat_font_scale: e.target.value })}
                      style={{ width: 190 }}
                    >
                      <option value="normal">Chuẩn (14.5px)</option>
                      <option value="large">Lớn dễ đọc (16px)</option>
                    </select>
                  </div>
                </div>
              )}

              {/* 3. CHAT */}
              {section === "chat" && (
                <div>
                  <h3 style={{ margin: "0 0 12px" }}>Khung Chat &amp; Quyền Thực Thi Mặc Định</h3>
                  <div className="settings-row">
                    <div>
                      <b>Phím tắt gửi tin nhắn (Send shortcut)</b>
                      <div className="muted" style={{ fontSize: "0.78rem" }}>Nhấn Enter gửi ngay lập tức (Shift+Enter xuống dòng)</div>
                    </div>
                    <select
                      value={settings.send_shortcut}
                      onChange={(e) => savePatch({ send_shortcut: e.target.value })}
                      style={{ width: 200 }}
                    >
                      <option value="Enter">Enter để gửi</option>
                      <option value="Ctrl+Enter">Ctrl + Enter để gửi</option>
                    </select>
                  </div>

                  <div className="settings-row">
                    <div>
                      <b>Chế độ gửi khi Agent đang bận (Default send mode)</b>
                      <div className="muted" style={{ fontSize: "0.78rem" }}>Steer: điều hướng trực tiếp · Queue: xếp hàng chờ lần lượt</div>
                    </div>
                    <select
                      value={settings.default_send_mode}
                      onChange={(e) => savePatch({ default_send_mode: e.target.value })}
                      style={{ width: 200 }}
                    >
                      <option value="steer">Steer (Điều hướng ngay)</option>
                      <option value="queue">Queue (Xếp hàng chờ)</option>
                    </select>
                  </div>

                  <div className="settings-row">
                    <div>
                      <b>Nhà cung cấp &amp; Model CLI mặc định</b>
                      <div className="muted" style={{ fontSize: "0.78rem" }}>Danh sách model quét sống trực tiếp từ các CLI đã cài trên máy</div>
                    </div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <select
                        value={settings.default_provider}
                        onChange={(e) => {
                          const pid = e.target.value;
                          const prov = allProviders.find((p) => p.id === pid);
                          const firstModel = prov?.models?.[0]?.id || "gemini-4-neon-xhigh";
                          savePatch({ default_provider: pid, default_model: firstModel });
                        }}
                        style={{ width: 190 }}
                      >
                        {allProviders
                          .filter((p) => (p.models || []).length > 0)
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                      </select>
                      <select
                        value={settings.default_model}
                        onChange={(e) => savePatch({ default_model: e.target.value })}
                        style={{ width: 230 }}
                      >
                        {(selectedProviderObj?.models || []).map((m: any) => (
                          <option key={m.id} value={m.id}>
                            {m.label} ({m.id})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="settings-row">
                    <div>
                      <b>Mức suy luận mặc định (Reasoning Effort)</b>
                      <div className="muted" style={{ fontSize: "0.78rem" }}>Áp dụng cho các model hỗ trợ đa mức effort (Codex GPT-6.2/6.1/6 · Claude · Antigravity)</div>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {EFFORT_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          className={`btn btn-sm ${settings.default_effort === opt.value ? "btn-primary" : "btn-secondary"}`}
                          onClick={() => savePatch({ default_effort: opt.value })}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings-row">
                    <div>
                      <b>Quyền thao tác trên máy (Machine Permission)</b>
                      <div className="muted" style={{ fontSize: "0.78rem" }}>Full access: toàn quyền đọc/ghi/chạy lệnh · Standard: giới hạn phòng · Read-only: chỉ đọc</div>
                    </div>
                    <select
                      value={settings.default_permission}
                      onChange={(e) => savePatch({ default_permission: e.target.value })}
                      style={{ width: 200 }}
                    >
                      <option value="full-access">Full access (Toàn quyền)</option>
                      <option value="standard">Standard (Trong phòng)</option>
                      <option value="read-only">Read-only (Chỉ đọc)</option>
                    </select>
                  </div>
                </div>
              )}

              {/* 4. HOST & INDEPENDENT NEXTAI LOCAL DAEMON */}
              {section === "host_daemon" && (
                <div style={{ display: "grid", gap: 16 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
                    <div>
                      <h3 style={{ margin: 0 }}>Host &amp; NextAI Local Daemon Độc Lập</h3>
                      <div className="muted" style={{ fontSize: "0.8rem" }}>
                        Máy chủ: <code>{host.hostname}</code> · {host.platform} · Node {host.node_version}
                      </div>
                    </div>
                    <div className="btn-row">
                      <span className={`pill ${daemon.online ? "pill-ok" : "pill-warn"}`}>
                        NextAI Daemon: {daemon.online ? `ONLINE (PID ${daemon.pid})` : "OFFLINE"}
                      </span>
                      {!daemon.online ? (
                        <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => runServerAction("START_DAEMON")}>
                          <Play size={13} /> Bật NextAI Daemon
                        </button>
                      ) : (
                        <>
                          <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => runServerAction("RESTART_DAEMON")}>
                            <RotateCcw size={13} /> Khởi động lại
                          </button>
                          <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => runServerAction("STOP_DAEMON")}>
                            <Square size={12} /> Tắt Daemon
                          </button>
                        </>
                      )}
                      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => runServerAction("CHECK_DAEMON")}>
                        <RefreshCw size={13} /> Kiểm tra lại
                      </button>
                    </div>
                  </div>

                  {/* INDEPENDENT DAEMON STATUS CARD */}
                  <div
                    style={{
                      background: "#ffffff",
                      border: "1px solid #cbd5e1",
                      borderRadius: 12,
                      padding: "14px 16px",
                      display: "grid",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#135638", fontWeight: 700, fontSize: "0.94rem" }}>
                      <ShieldCheck size={17} /> {host.daemon_answer_title}
                    </div>
                    <div style={{ fontSize: "0.84rem", color: "#09090b", whiteSpace: "pre-line", lineHeight: 1.55 }}>
                      {host.daemon_answer_summary}
                    </div>
                    <div className="kv-list" style={{ marginTop: 4 }}>
                      <div className="kv-row">
                        <span className="kv-label">Endpoint Daemon riêng</span>
                        <span className="kv-value"><code>{daemon.url}</code></span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-label">Script vận hành</span>
                        <span className="kv-value"><code style={{ fontSize: "0.75rem" }}>{daemon.script_path}</code></span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-label">Trạng thái thực thi</span>
                        <span className="kv-value">
                          {daemon.online
                            ? `Uptime ${daemon.uptime_sec}s · Đang chạy ${daemon.active_jobs_count} / Chờ ${daemon.queued_jobs_count || 0} job · Tổng ${daemon.total_executed} lượt CLI`
                            : "Đang tắt (tự động bật khi có phiên chat/tác vụ mới)"}
                        </span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-label">Phiên bền vững &amp; Cache</span>
                        <span className="kv-value">
                          {daemon.warm_sessions_count || 0} phiên ấm (Warm) · {daemon.hibernated_sessions_count || 0} ngủ đông (Resumable) ·{" "}
                          {daemon.total_warm_hits || 0} warm-hit · {Number(daemon.total_cache_read_tokens || 0).toLocaleString("vi-VN")} cache tokens tái sử dụng
                        </span>
                      </div>
                    </div>

                    {Array.isArray(daemon.sessions) && daemon.sessions.length > 0 && (
                      <div style={{ marginTop: 8, borderTop: "1px solid #e2e8f0", paddingTop: 10, display: "grid", gap: 8 }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                          <b style={{ fontSize: "0.82rem", color: "#09090b" }}>
                            Danh sách Phiên Agent Bền Vững ({daemon.sessions.length} phiên)
                          </b>
                          {daemon.online && (daemon.warm_sessions_count || 0) > 0 && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={busy}
                              onClick={() => runServerAction("HIBERNATE_SESSIONS")}
                            >
                              Ngủ đông phiên rảnh
                            </button>
                          )}
                        </div>
                        <div className="table-wrap">
                          <table>
                            <thead>
                              <tr>
                                <th>Phạm vi (Session)</th>
                                <th>CLI / Model</th>
                                <th>Trạng thái</th>
                                <th>Số lượt / Warm</th>
                                <th>Cache Tokens</th>
                                <th>ID Nối Phiên</th>
                              </tr>
                            </thead>
                            <tbody>
                              {daemon.sessions.slice(0, 12).map((s: any) => (
                                <tr key={s.session_key}>
                                  <td><code>{s.session_key}</code></td>
                                  <td>{s.cli_tool}/{s.model}</td>
                                  <td>
                                    <span className={`pill ${s.state === "BUSY" || s.state === "WARM_IDLE" ? "pill-ok" : "pill-info"}`}>
                                      {s.state === "BUSY"
                                        ? "Đang xử lý"
                                        : s.state === "WARM_IDLE"
                                        ? "Phiên ấm (Sẵn sàng)"
                                        : s.state === "HIBERNATED"
                                        ? "Ngủ đông (Tự đánh thức)"
                                        : s.state}
                                    </span>
                                  </td>
                                  <td>{s.turns_count || 0} lượt · {s.warm_hits || 0} warm</td>
                                  <td>{Number(s.cache_read_tokens_total || 0).toLocaleString("vi-VN")}</td>
                                  <td><code style={{ fontSize: "0.72rem" }}>{s.native_session_id ? `${String(s.native_session_id).slice(0, 12)}…` : "—"}</code></td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* EXECUTION ENGINE MODE SELECTOR */}
                  <div style={{ display: "grid", gap: 8 }}>
                    <b style={{ fontSize: "0.88rem" }}>Chế độ thực thi AI CLI</b>
                    <div className="org-grid-3">
                      {[
                        {
                          value: "AUTO",
                          title: "Tự động (AUTO — Khuyến nghị)",
                          desc: "Ưu tiên chạy qua NextAI Local Daemon nếu đang bật; nếu Daemon tắt sẽ tự gọi thẳng CLI máy (`agy` / `codex` / `claude`).",
                        },
                        {
                          value: "NEXTAI_DAEMON",
                          title: "Chạy qua NextAI Daemon độc lập",
                          desc: "Toàn bộ tác vụ điều phối chạy bền vững qua NextAI Daemon nội bộ (cổng 4789), không phụ thuộc bất kỳ phần mềm ngoài nào.",
                        },
                        {
                          value: "DIRECT_CLI_API",
                          title: "Gọi CLI / API trực tiếp",
                          desc: "Gọi thẳng lệnh CLI cục bộ (`agy`, `codex`, `claude`) và API từ tiến trình Web Portal mà không cần chạy tiến trình nền.",
                        },
                      ].map((opt) => {
                        const active = settings.execution_engine_mode === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => savePatch({ execution_engine_mode: opt.value })}
                            style={{
                              textAlign: "left",
                              background: "#ffffff",
                              border: active ? "2px solid #135638" : "1px solid #e2e8f0",
                              borderRadius: 12,
                              padding: "12px 14px",
                              cursor: "pointer",
                              display: "grid",
                              gap: 5,
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                              <b style={{ fontSize: "0.85rem", color: active ? "#135638" : "#09090b" }}>{opt.title}</b>
                              {active && <CheckCircle2 size={15} color="#135638" />}
                            </div>
                            <span className="muted" style={{ fontSize: "0.76rem", lineHeight: 1.45 }}>{opt.desc}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* 5. PROVIDERS — 100% AUTO-DISCOVERED FROM LOCAL CLIs */}
              {section === "providers" && (
                <div style={{ display: "grid", gap: 14 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                    <div>
                      <h3 style={{ margin: 0 }}>Nhà cung cấp AI &amp; Model Quét Tự Động Từ CLI Máy ({host.total_discovered_models} models)</h3>
                      <div className="muted" style={{ fontSize: "0.8rem" }}>
                        Đọc trực tiếp từ CLI đã cài trên máy (`agy models`, `~/.codex/models_cache.json`, `claude`, `ollama list`) — cập nhật lần cuối: {host.probed_at}
                      </div>
                    </div>
                    <div className="btn-row">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busy}
                        onClick={() => runServerAction("REFRESH_CLI_MODELS")}
                      >
                        <RefreshCw size={13} /> Quét lại CLI máy
                      </button>
                      {onNavigatePath && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => onNavigatePath("/ai-keys-canh-bao-su-co")}
                        >
                          <KeyRound size={13} /> API Keys &amp; OAuth
                        </button>
                      )}
                    </div>
                  </div>

                  <div style={{ display: "grid", gap: 10 }}>
                    {allProviders.map((prov: any) => (
                      <div
                        key={prov.id}
                        style={{
                          background: "#ffffff",
                          border: "1px solid #e2e8f0",
                          borderRadius: 12,
                          padding: "14px 16px",
                          display: "grid",
                          gap: 8,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <b style={{ fontSize: "0.94rem", color: "#09090b" }}>{prov.name}</b>
                              <span className={`pill ${prov.status_ok ? "pill-ok" : ""}`} style={{ fontSize: "0.72rem" }}>
                                {prov.status_label}
                              </span>
                            </div>
                            <div className="muted" style={{ fontSize: "0.77rem", marginTop: 2 }}>
                              {prov.discovery_source} {prov.cli_path ? `· ${prov.cli_path}` : ""}
                            </div>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={Boolean(prov.enabled)}
                            disabled={busy}
                            className={`settings-switch ${prov.enabled ? "is-on" : ""}`}
                            onClick={() => toggleProvider(prov.id, !prov.enabled)}
                            title={prov.enabled ? "Đang bật" : "Đang tắt"}
                          />
                        </div>

                        {(prov.models || []).length > 0 ? (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                            {(prov.models || []).map((m: any) => {
                              const isDefault = settings.default_provider === prov.id && settings.default_model === m.id;
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  onClick={() =>
                                    savePatch({
                                      default_provider: prov.id,
                                      default_model: m.id,
                                      default_effort: m.effort || settings.default_effort,
                                      enabled_providers: { ...settings.enabled_providers, [prov.id]: true },
                                    })
                                  }
                                  style={{
                                    border: isDefault ? "1.5px solid #135638" : "1px solid #e2e8f0",
                                    background: "#ffffff",
                                    color: isDefault ? "#135638" : "#334155",
                                    borderRadius: 8,
                                    padding: "5px 10px",
                                    fontSize: "0.76rem",
                                    fontWeight: isDefault ? 700 : 500,
                                    cursor: "pointer",
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 5,
                                  }}
                                >
                                  {isDefault && <Sparkles size={11} />}
                                  <span>{m.label}</span>
                                  <code style={{ fontSize: "0.69rem", color: "#64748b" }}>{m.id}</code>
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="muted" style={{ fontSize: "0.76rem" }}>
                            {prov.auth_detail || "Chưa phát hiện model cục bộ từ CLI này."}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 6. BROWSER AUTH VAULT */}
              {section === "auth_vault" && (
                <div>
                  <BrowserAuthVaultPanel onNotify={onNotify} />
                </div>
              )}

              {/* 7. WORKSPACES */}
              {section === "workspaces" && (
                <div style={{ display: "grid", gap: 12 }}>
                  <h3 style={{ margin: 0 }}>Workspaces &amp; Hạ tầng Dữ liệu</h3>
                  <div className="kv-list">
                    <div className="kv-row">
                      <span className="kv-label">Tập đoàn đang vận hành</span>
                      <span className="kv-value"><b>{host.company_name}</b></span>
                    </div>
                    <div className="kv-row">
                      <span className="kv-label">Thư mục gốc (NEXTAI_GROUP_ROOT)</span>
                      <span className="kv-value"><code>{host.group_root}</code></span>
                    </div>
                    <div className="kv-row">
                      <span className="kv-label">Số phòng ban Orchestrators</span>
                      <span className="kv-value"><b>{host.departments_count} phòng ban</b></span>
                    </div>
                    <div className="kv-row">
                      <span className="kv-label">Cơ sở dữ liệu MySQL</span>
                      <span className="kv-value">
                        <span className={`pill ${host.mysql_connected ? "pill-ok" : "pill-warn"}`}>{host.mysql_label}</span>
                      </span>
                    </div>
                    <div className="kv-row">
                      <span className="kv-label">NextAI Local Daemon</span>
                      <span className="kv-value">
                        <span className={`pill ${daemon.online ? "pill-ok" : "pill-warn"}`}>
                          {daemon.online ? `ONLINE · PID ${daemon.pid} · ${daemon.url}` : "OFFLINE (chạy trực tiếp CLI)"}
                        </span>
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
