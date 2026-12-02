"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Chrome,
  Cloud,
  Copy,
  Globe,
  Play,
  RefreshCw,
  Save,
  Send,
  Smartphone,
  Square,
  Terminal,
  X,
  Zap,
} from "lucide-react";
import type { DepartmentSummary } from "@/lib/types";
import type { RuntimeBaseConfig, RuntimeExecutionJob, RuntimeExecutionMode } from "@/lib/agent-runtime-base";
import RuntimeCoordinatorV2Panel from "./RuntimeCoordinatorV2Panel";

interface RuntimeAutomationPanelProps {
  departments: DepartmentSummary[];
  onNotify: (msg: string, err?: boolean) => void;
  onDataChanged?: () => Promise<void>;
}

export default function RuntimeAutomationPanel({
  departments,
  onNotify,
  onDataChanged,
}: RuntimeAutomationPanelProps) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [probe, setProbe] = useState<any>(null);
  const [cfg, setCfg] = useState<RuntimeBaseConfig | null>(null);
  const [jobs, setJobs] = useState<RuntimeExecutionJob[]>([]);
  const [workers, setWorkers] = useState<Array<{ worker_name: string; last_seen: string }>>([]);

  // Quick interactive consoles
  const [paseoForm, setPaseoForm] = useState({
    department_id: departments[0]?.department_id || "orch-ceo",
    provider: "antigravity",
    prompt: "Kiểm tra hệ thống bằng Chrome DevTools hoặc Playwright và xuất tóm tắt vào BUSINESS DATA/OUT.",
  });
  const [pwForm, setPwForm] = useState({
    url: "http://127.0.0.1:9999/ban-chu-tich",
    department_id: "chu-tich",
    headless: false,
  });
  const [dtForm, setDtForm] = useState({
    url: "http://127.0.0.1:9999/du-lieu-doanh-nghiep",
    department_id: "chu-tich",
  });
  const [ldForm, setLdForm] = useState({
    index: 0,
    serial: "",
    package_name: "com.shopee.vn",
  });

  // Live Preview & Logs Modal
  const [lastOutput, setLastOutput] = useState<any>(null);
  const [logModal, setLogModal] = useState<{ agentId: string; title: string; logs: string; loading: boolean } | null>(null);
  const [followUpText, setFollowUpText] = useState("");
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const loadProbe = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch("/api/runtime", { cache: "no-store" }).then((x) => x.json());
      if (r.ok) {
        setProbe(r);
        if (r.config) setCfg(r.config);
        setJobs(r.jobs || []);
        setWorkers(r.workers_seen || []);
      }
    } catch {
      onNotify("Không đo được trạng thái Runtime Base.", true);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    loadProbe();
  }, [loadProbe]);

  const handleSaveConfig = async () => {
    if (!cfg) return;
    setBusy(true);
    try {
      const r = await fetch("/api/runtime", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "UPDATE_CONFIG", config: cfg }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      setCfg(r.config);
      onNotify(r.message);
      await loadProbe();
    } catch (e: any) {
      onNotify(e?.message || "Lỗi lưu cấu hình Runtime", true);
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (payload: Record<string, any>, successLabel: string) => {
    setBusy(true);
    try {
      const r = await fetch("/api/runtime", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }).then((x) => x.json());
      setLastOutput(r);
      if (!r.ok) throw new Error(r.error || "Thao tác không thành công");
      onNotify(r.message || successLabel);
      await loadProbe();
      if (onDataChanged) await onDataChanged();
    } catch (e: any) {
      onNotify(e?.message || "Lỗi thực thi công cụ", true);
    } finally {
      setBusy(false);
    }
  };

  const openPaseoLogs = async (agentId: string, title: string) => {
    setLogModal({ agentId, title, logs: "Đang tải log trực tiếp từ Paseo daemon...", loading: true });
    try {
      const r = await fetch(`/api/runtime?mode=paseo_logs&agent_id=${encodeURIComponent(agentId)}`, { cache: "no-store" }).then((x) => x.json());
      setLogModal({ agentId, title, logs: r.logs || r.error || "(Chưa có log)", loading: false });
    } catch (e: any) {
      setLogModal({ agentId, title, logs: e?.message || "Lỗi tải log Paseo", loading: false });
    }
  };

  const sendPaseoFollowUp = async () => {
    if (!logModal || !followUpText.trim()) return;
    setBusy(true);
    try {
      const r = await fetch("/api/runtime", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "PASEO_SEND", agent_id: logModal.agentId, prompt: followUpText.trim() }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      setFollowUpText("");
      onNotify("Đã gửi lệnh tiếp theo sang Paseo Agent.");
      await openPaseoLogs(logModal.agentId, logModal.title);
    } catch (e: any) {
      onNotify(e?.message || "Lỗi gửi lệnh Paseo", true);
    } finally {
      setBusy(false);
    }
  };

  const workerCmd =
    typeof window !== "undefined"
      ? `python 00-TAI-NGUYEN-TAP-DOAN/TOOLS/runtime_base/cloud_local_worker.py --portal ${window.location.origin} --worker-name WIN-OFFICE-01`
      : `python 00-TAI-NGUYEN-TAP-DOAN/TOOLS/runtime_base/cloud_local_worker.py --portal http://127.0.0.1:9999 --worker-name WIN-OFFICE-01`;

  const availProviders = (probe?.paseo?.providers || []).filter((p: any) => p.available);

  return (
    <div>
      {/* RUNTIME COORDINATOR V2 CONTROL PLANE (ACID RUNS · SSE · WORKSPACES · TRIGGERS) */}
      <RuntimeCoordinatorV2Panel departments={departments} onNotify={onNotify} />

      {/* 4 LIVE REAL HEALTH CARDS (NO FAKE DATA - ERR-003) */}
      <div className="metric-grid" style={{ marginBottom: 14 }}>
        <div className="metric-card">
          <div className="metric-label">Paseo Full-Tool Daemon</div>
          <div
            className="metric-value"
            style={{ color: probe?.paseo?.daemon_reachable ? "#15803d" : "#dc2626", fontSize: "1.18rem" }}
          >
            {loading ? "Đang đo..." : probe?.paseo?.daemon_reachable ? "LIVE · Sẵn sàng" : "Chưa kết nối"}
          </div>
          <div className="metric-sub">
            {availProviders.length > 0
              ? `Providers: ${availProviders.map((p: any) => p.id).join(", ")}`
              : probe?.paseo?.host || "127.0.0.1:6767"}
          </div>
        </div>

        <div className="metric-card">
          <div className="metric-label">Chrome DevTools CLI / MCP</div>
          <div
            className="metric-value"
            style={{ color: probe?.chrome_devtools?.ready ? "#15803d" : "#d97706", fontSize: "1.18rem" }}
          >
            {loading ? "Đang đo..." : probe?.chrome_devtools?.ready ? "LIVE · Sẵn sàng" : "Chưa bật"}
          </div>
          <div className="metric-sub">
            {(probe?.chrome_devtools?.pages || []).length} tab đang mở trên trình duyệt
          </div>
        </div>

        <div className="metric-card">
          <div className="metric-label">Playwright + Chrome Thật</div>
          <div
            className="metric-value"
            style={{ color: probe?.playwright?.ready ? "#15803d" : "#d97706", fontSize: "1.18rem" }}
          >
            {loading ? "Đang đo..." : probe?.playwright?.ready ? "LIVE · Sẵn sàng" : "Thiếu trình duyệt"}
          </div>
          <div className="metric-sub" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {probe?.playwright?.chrome_executable || "Chưa phát hiện chrome.exe"}
          </div>
        </div>

        <div className="metric-card">
          <div className="metric-label">LDPlayer &amp; Android ADB</div>
          <div
            className="metric-value"
            style={{
              color: probe?.ldplayer?.ldplayer_installed ? "#15803d" : probe?.ldplayer?.adb_installed ? "#2563eb" : "#dc2626",
              fontSize: "1.18rem",
            }}
          >
            {loading
              ? "Đang đo..."
              : probe?.ldplayer?.ldplayer_installed
              ? `LDPlayer (${(probe?.ldplayer?.ldplayer_vms || []).length} VM)`
              : probe?.ldplayer?.adb_installed
              ? "ADB Sẵn · Chờ LDPlayer"
              : "Chưa cài"}
          </div>
          <div className="metric-sub">
            {(probe?.ldplayer?.adb_devices || []).length} thiết bị ADB · {workers.length} Windows Worker
          </div>
        </div>
      </div>

      {/* EXECUTION MODE & CLOUD-TO-LOCAL CONFIG */}
      {cfg && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="card-head">
            <div>
              <h2>Chế độ Thực thi Toàn Năng (Làm như Paseo · Sẵn sàng Cloud ➔ Windows)</h2>
              <div className="muted" style={{ fontSize: "0.82rem" }}>
                Chọn cách Web Portal gọi Agent: tự động đẩy các lệnh cần mở Chrome/Playwright/LDPlayer sang <b>Paseo Full-Tool</b> hoặc bật chạy tất cả qua Paseo.
              </div>
            </div>
            <div className="btn-row">
              <button className="btn btn-secondary btn-sm" disabled={loading || busy} onClick={loadProbe}>
                <RefreshCw size={13} /> Đo lại thực tế
              </button>
              <button className="btn btn-primary btn-sm" disabled={busy} onClick={handleSaveConfig}>
                <Save size={13} /> Lưu cấu hình Base
              </button>
            </div>
          </div>

          <div className="grid-2" style={{ gap: 12 }}>
            <div style={{ display: "grid", gap: 8 }}>
              <label style={{ fontSize: "0.8rem", fontWeight: 700 }}>Chế độ thực thi từ Web Portal:</label>
              <select
                value={cfg.execution_mode}
                onChange={(e) => setCfg({ ...cfg, execution_mode: e.target.value as RuntimeExecutionMode })}
              >
                <option value="AUTO">AUTO — Tự bật Paseo Full-Tool khi lệnh cần Chrome/Playwright/LDPlayer/Web/Code</option>
                <option value="PASEO_FULL_TOOL">PASEO_FULL_TOOL — Chạy TẤT CẢ đầu việc Web qua Paseo Full-Tool Agent</option>
                <option value="LOCAL_API_CLI">LOCAL_API_CLI — Chỉ gọi API/CLI văn bản nhanh</option>
              </select>

              <label style={{ fontSize: "0.8rem", fontWeight: 700 }}>Provider ưu tiên trên Paseo:</label>
              <select
                value={cfg.paseo.preferred_provider}
                onChange={(e) => setCfg({ ...cfg, paseo: { ...cfg.paseo, preferred_provider: e.target.value } })}
              >
                <option value="antigravity">antigravity (Full MCP Chrome DevTools · Meta Ads · CodeGraph · Shell)</option>
                <option value="codex">codex (Full-Access Shell · Playwright · Chrome DevTools CLI)</option>
                <option value="claude">claude (Bypass Mode · Shell · Playwright)</option>
              </select>

              <label style={{ fontSize: "0.8rem", fontWeight: 700 }}>
                Paseo Host (Để trống = Local 127.0.0.1:6767 · Khi lên Cloud nhập URL/IP máy Windows văn phòng):
              </label>
              <input
                value={cfg.paseo.host}
                onChange={(e) => setCfg({ ...cfg, paseo: { ...cfg.paseo, host: e.target.value } })}
                placeholder="VD: để trống (local) hoặc tcp://100.x.x.x:6767 hoặc pairing URL Paseo"
              />
            </div>

            <div style={{ display: "grid", gap: 8 }}>
              <label style={{ fontSize: "0.8rem", fontWeight: 700 }}>
                Đường dẫn LDPlayer (<code>ldconsole.exe</code> hoặc <code>dnconsole.exe</code>):
              </label>
              <input
                value={cfg.ldplayer.ldconsole_path}
                onChange={(e) => setCfg({ ...cfg, ldplayer: { ...cfg.ldplayer, ldconsole_path: e.target.value } })}
                placeholder="VD: C:\LDPlayer\LDPlayer9\ldconsole.exe (để trống = tự dò)"
              />

              <label style={{ fontSize: "0.8rem", fontWeight: 700 }}>
                Thư mục Profile Chrome riêng cho Playwright (giữ đăng nhập Shopee/FB/TikTok):
              </label>
              <input
                value={cfg.playwright.user_data_dir}
                onChange={(e) => setCfg({ ...cfg, playwright: { ...cfg.playwright, user_data_dir: e.target.value } })}
                placeholder="VD: E:\MINHCHAU\00-TAI-NGUYEN-TAP-DOAN\CHROME_PROFILE"
              />

              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.82rem", fontWeight: 600, marginTop: 4 }}>
                <input
                  type="checkbox"
                  checked={cfg.playwright.headless}
                  onChange={(e) => setCfg({ ...cfg, playwright: { ...cfg.playwright, headless: e.target.checked } })}
                />
                Chạy Playwright ở chế độ ngầm (Headless — tự động bật khi triển khai trên Linux Cloud)
              </label>
            </div>
          </div>

          {/* CLOUD-TO-LOCAL WORKER BRIDGE BAR */}
          <div
            style={{
              marginTop: 12,
              padding: "10px 12px",
              borderRadius: 10,
              background: "#f8fafc",
              border: "1px solid var(--border-hairline)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              flexWrap: "wrap",
            }}
          >
            <div style={{ fontSize: "0.78rem", minWidth: 0, flex: 1 }}>
              <div style={{ fontWeight: 700, color: "#09090b", display: "flex", alignItems: "center", gap: 6 }}>
                <Cloud size={14} color="#2563eb" /> Cầu nối Cloud Server ➔ Máy Windows (Chrome Profile thật + LDPlayer):
              </div>
              <code style={{ fontSize: "0.73rem", wordBreak: "break-all" }}>{workerCmd}</code>
            </div>
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => {
                navigator.clipboard?.writeText(workerCmd);
                onNotify("Đã sao chép lệnh khởi chạy Cloud-to-Local Windows Worker.");
              }}
            >
              <Copy size={12} /> Copy lệnh Worker
            </button>
          </div>
        </div>
      )}

      {/* 4 LIVE INTERACTIVE CONTROL CONSOLES */}
      <div className="grid-2" style={{ gap: 14, marginBottom: 14 }}>
        {/* 1. PASEO FULL-TOOL LAUNCHER */}
        <div className="card">
          <div className="card-head">
            <h2 style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Zap size={16} color="#2563eb" /> 1. Gọi Paseo Full-Tool Agent trực tiếp
            </h2>
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            <div className="grid-2" style={{ gap: 8 }}>
              <select
                value={paseoForm.department_id}
                onChange={(e) => setPaseoForm({ ...paseoForm, department_id: e.target.value })}
              >
                {departments.map((d) => (
                  <option key={d.department_id} value={d.department_id}>
                    {d.department_name}
                  </option>
                ))}
              </select>
              <select
                value={paseoForm.provider}
                onChange={(e) => setPaseoForm({ ...paseoForm, provider: e.target.value })}
              >
                <option value="antigravity">antigravity (Full MCP)</option>
                <option value="codex">codex (Full Access)</option>
                <option value="claude">claude (Bypass)</option>
              </select>
            </div>
            <textarea
              rows={3}
              value={paseoForm.prompt}
              onChange={(e) => setPaseoForm({ ...paseoForm, prompt: e.target.value })}
              placeholder="Nhập lệnh bất kỳ (VD: Mở Chrome vào trang X, chụp ảnh, kiểm tra Ads, chạy script...)"
            />
            <button
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={() =>
                runAction(
                  {
                    action: "PASEO_RUN",
                    department_id: paseoForm.department_id,
                    provider: paseoForm.provider,
                    prompt: paseoForm.prompt,
                    title: `[Web ➔ Paseo] ${paseoForm.prompt.slice(0, 60)}`,
                  },
                  "Đã khởi chạy Paseo Full-Tool Agent!"
                )
              }
            >
              <Play size={13} /> Khởi chạy Paseo Full-Tool Agent ngay
            </button>
          </div>
        </div>

        {/* 2. PLAYWRIGHT CHROME REAL BROWSER */}
        <div className="card">
          <div className="card-head">
            <h2 style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Globe size={16} color="#15803d" /> 2. Playwright Mở Chrome &amp; Chụp màn hình
            </h2>
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            <input
              value={pwForm.url}
              onChange={(e) => setPwForm({ ...pwForm, url: e.target.value })}
              placeholder="https://... hoặc http://127.0.0.1:9999/ban-chu-tich"
            />
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.8rem" }}>
              <input
                type="checkbox"
                checked={pwForm.headless}
                onChange={(e) => setPwForm({ ...pwForm, headless: e.target.checked })}
              />
              Chạy ngầm (Headless) — bỏ chọn để mở cửa sổ Chrome thật
            </label>
            <div className="btn-row">
              <button
                className="btn btn-primary btn-sm"
                disabled={busy}
                onClick={() =>
                  runAction(
                    { action: "PLAYWRIGHT_OPEN", url: pwForm.url, department_id: pwForm.department_id, headless: pwForm.headless },
                    "Playwright đã mở Chrome và lưu ảnh vào BUSINESS DATA/OUT!"
                  )
                }
              >
                <Play size={13} /> Mở Chrome bằng Playwright &amp; Chụp ảnh
              </button>
              <button
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() =>
                  runAction(
                    {
                      action: "ENQUEUE_CLOUD_WORKER",
                      kind: "playwright_open",
                      title: `Worker Playwright: ${pwForm.url}`,
                      job_params: { url: pwForm.url, headless: pwForm.headless },
                    },
                    "Đã đẩy vào hàng đợi Windows Worker!"
                  )
                }
              >
                <Cloud size={13} /> Đẩy sang Windows Worker
              </button>
            </div>
          </div>
        </div>

        {/* 3. CHROME DEVTOOLS CLI */}
        <div className="card">
          <div className="card-head">
            <h2 style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Chrome size={16} color="#2563eb" /> 3. Chrome DevTools (Điều khiển Chrome trực tiếp)
            </h2>
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            <input
              value={dtForm.url}
              onChange={(e) => setDtForm({ ...dtForm, url: e.target.value })}
              placeholder="URL cần mở tab mới trên Chrome DevTools"
            />
            <div className="btn-row">
              <button
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => runAction({ action: "DEVTOOLS_ACTION", devtools_action: "list-pages" }, "Đã liệt kê các tab Chrome đang mở.")}
              >
                Liệt kê Tab đang mở
              </button>
              <button
                className="btn btn-primary btn-sm"
                disabled={busy}
                onClick={() =>
                  runAction(
                    { action: "DEVTOOLS_ACTION", devtools_action: "open", url: dtForm.url, department_id: dtForm.department_id },
                    "Chrome DevTools đã mở URL & chụp màn hình!"
                  )
                }
              >
                <Play size={13} /> Mở URL &amp; Chụp ảnh DevTools
              </button>
            </div>
          </div>
        </div>

        {/* 4. LDPLAYER & ANDROID ADB */}
        <div className="card">
          <div className="card-head">
            <h2 style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Smartphone size={16} color="#d97706" /> 4. LDPlayer &amp; Android ADB
            </h2>
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            <div className="grid-2" style={{ gap: 8 }}>
              <input
                type="number"
                value={ldForm.index}
                onChange={(e) => setLdForm({ ...ldForm, index: Number(e.target.value) })}
                placeholder="LDPlayer Index (0)"
              />
              <select
                value={ldForm.package_name}
                onChange={(e) => setLdForm({ ...ldForm, package_name: e.target.value })}
              >
                <option value="com.shopee.vn">Shopee VN (com.shopee.vn)</option>
                <option value="com.ss.android.ugc.trill">TikTok (com.ss.android.ugc.trill)</option>
                <option value="com.facebook.katana">Facebook (com.facebook.katana)</option>
                <option value="com.zing.zalo">Zalo (com.zing.zalo)</option>
              </select>
            </div>
            <div className="btn-row">
              <button
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => runAction({ action: "LDPLAYER_ACTION", ld_action: "list" }, "Đã quét danh sách LDPlayer & thiết bị ADB.")}
              >
                Quét VM &amp; ADB
              </button>
              <button
                className="btn btn-primary btn-sm"
                disabled={busy}
                onClick={() => runAction({ action: "LDPLAYER_ACTION", ld_action: "launch", index: ldForm.index }, "Đã gửi lệnh bật LDPlayer VM.")}
              >
                Bật LDPlayer #{ldForm.index}
              </button>
              <button
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() =>
                  runAction(
                    { action: "LDPLAYER_ACTION", ld_action: "open-app", package_name: ldForm.package_name, serial: ldForm.serial },
                    `Đã mở ứng dụng ${ldForm.package_name}.`
                  )
                }
              >
                Mở App
              </button>
              <button
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() =>
                  runAction(
                    { action: "LDPLAYER_ACTION", ld_action: "screenshot", serial: ldForm.serial },
                    "Đã chụp màn hình Android vào BUSINESS DATA/OUT!"
                  )
                }
              >
                Chụp màn hình
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* LAST RUN RESULT PREVIEW */}
      {lastOutput && (
        <div className="card" style={{ marginBottom: 14, borderColor: lastOutput.ok ? "#15803d" : "#dc2626" }}>
          <div className="row-head" style={{ alignItems: "center", marginBottom: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <CheckCircle2 size={15} color={lastOutput.ok ? "#15803d" : "#dc2626"} />
              <b>Kết quả chạy gần nhất</b>
            </div>
            <button className="btn btn-ghost btn-sm" onClick={() => setLastOutput(null)}>
              <X size={13} /> Đóng
            </button>
          </div>
          {lastOutput.job?.screenshot_raw_url && (
            <div style={{ marginBottom: 8 }}>
              <img
                src={lastOutput.job.screenshot_raw_url}
                alt="Runtime Capture"
                style={{ maxHeight: 220, borderRadius: 8, border: "1px solid var(--border-hairline)", cursor: "pointer" }}
                onClick={() => setLightboxUrl(lastOutput.job.screenshot_raw_url)}
              />
            </div>
          )}
          <pre style={{ fontSize: "0.75rem", background: "#f8fafc", padding: 10, borderRadius: 8, overflow: "auto", maxHeight: 180, margin: 0 }}>
            {JSON.stringify(lastOutput, null, 2)}
          </pre>
        </div>
      )}

      {/* LIVE RUNTIME JOBS & PASEO AGENTS TABLE */}
      <div className="card">
        <div className="card-head">
          <div>
            <h2>Lịch sử Job Thực Thi &amp; Paseo Agents ({jobs.length} job · {(probe?.paseo?.active_agents || []).length} Paseo Agent)</h2>
            <div className="muted" style={{ fontSize: "0.8rem" }}>
              Theo dõi ảnh chụp màn hình từ Playwright/DevTools/Android và xem log / điều khiển trực tiếp các Paseo Full-Tool Agent.
            </div>
          </div>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Mã Job / Agent</th>
                <th>Động cơ</th>
                <th>Nội dung</th>
                <th>Trạng thái</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {jobs.length === 0 && (
                <tr>
                  <td colSpan={5} className="muted" style={{ textAlign: "center", padding: 18 }}>
                    Chưa có job thực thi nào. Hãy bấm thử Playwright, Chrome DevTools hoặc Paseo Full-Tool ở trên!
                  </td>
                </tr>
              )}
              {jobs.map((j) => (
                <tr key={j.job_id}>
                  <td>
                    <code>{j.job_id}</code>
                    {j.paseo_agent_id && (
                      <div className="muted" style={{ fontSize: "0.72rem" }}>
                        Paseo: <code>{j.paseo_agent_id.slice(0, 8)}</code>
                      </div>
                    )}
                  </td>
                  <td><span className="pill pill-blue">{j.engine}</span></td>
                  <td>
                    <b>{j.title}</b>
                    <div className="muted" style={{ fontSize: "0.76rem" }}>{j.output_summary}</div>
                  </td>
                  <td>
                    <span className={`pill ${j.status === "COMPLETED" ? "pill-ok" : j.status === "FAILED" ? "pill-danger" : "pill-warn"}`}>
                      {j.status}
                    </span>
                  </td>
                  <td>
                    <div className="btn-row" style={{ gap: 4 }}>
                      {j.screenshot_raw_url && (
                        <button className="btn btn-secondary btn-sm" onClick={() => setLightboxUrl(j.screenshot_raw_url!)}>
                          Xem ảnh
                        </button>
                      )}
                      {j.paseo_agent_id && (
                        <>
                          <button className="btn btn-secondary btn-sm" onClick={() => openPaseoLogs(j.paseo_agent_id!, j.title)}>
                            <Terminal size={12} /> Log
                          </button>
                          <button
                            className="btn btn-ghost btn-sm"
                            style={{ color: "#dc2626" }}
                            onClick={() => runAction({ action: "PASEO_STOP", agent_id: j.paseo_agent_id }, "Đã gửi lệnh dừng Paseo Agent.")}
                          >
                            <Square size={12} /> Dừng
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* PASEO LOG MODAL */}
      {logModal && (
        <div className="modal-backdrop" onClick={() => setLogModal(null)}>
          <div className="modal-sheet" style={{ width: "min(840px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2 style={{ margin: 0 }}>Paseo Agent Log ({logModal.agentId.slice(0, 8)})</h2>
                <div className="muted" style={{ fontSize: "0.78rem" }}>{logModal.title}</div>
              </div>
              <div className="btn-row">
                <button className="btn btn-secondary btn-sm" onClick={() => openPaseoLogs(logModal.agentId, logModal.title)}>
                  <RefreshCw size={12} /> Làm mới
                </button>
                <button className="btn btn-ghost btn-sm" onClick={() => setLogModal(null)}><X size={16} /></button>
              </div>
            </div>
            <div className="modal-body" style={{ display: "grid", gap: 10 }}>
              <pre style={{ background: "#0f172a", color: "#e2e8f0", padding: 12, borderRadius: 10, fontSize: "0.76rem", maxHeight: 380, overflow: "auto", whiteSpace: "pre-wrap", margin: 0 }}>
                {logModal.logs}
              </pre>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  style={{ flex: 1 }}
                  value={followUpText}
                  onChange={(e) => setFollowUpText(e.target.value)}
                  placeholder="Gửi thêm lệnh tiếp theo cho Paseo Agent..."
                  onKeyDown={(e) => {
                    if (e.key === "Enter") sendPaseoFollowUp();
                  }}
                />
                <button className="btn btn-primary btn-sm" disabled={busy} onClick={sendPaseoFollowUp}>
                  <Send size={12} /> Gửi tiếp
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SCREENSHOT LIGHTBOX */}
      {lightboxUrl && (
        <div className="modal-backdrop" onClick={() => setLightboxUrl(null)}>
          <div className="modal-sheet" style={{ width: "min(960px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 style={{ margin: 0 }}>Ảnh chụp màn hình thực tế từ Runtime Base</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setLightboxUrl(null)}><X size={16} /></button>
            </div>
            <div className="modal-body" style={{ textAlign: "center" }}>
              <img src={lightboxUrl} alt="Capture" style={{ maxWidth: "100%", maxHeight: "74vh", borderRadius: 10 }} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
