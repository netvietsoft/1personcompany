"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Edit3,
  FileCheck2,
  FolderLock,
  History,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import type { DepartmentSummary } from "@/lib/types";
import type { PostTaskRecord } from "@/lib/rules-service";

interface RuleHubPanelProps {
  departments: DepartmentSummary[];
  onNotify: (msg: string, err?: boolean) => void;
  onKnowledgeReload?: () => Promise<void>;
}

export default function RuleHubPanel({
  departments,
  onNotify,
  onKnowledgeReload,
}: RuleHubPanelProps) {
  const [data, setData] = useState<any>(null);
  const [selectedRuleKey, setSelectedRuleKey] = useState("core:index");
  const [busy, setBusy] = useState(false);

  // In-web rule editor & revision history state
  const [editingRule, setEditingRule] = useState(false);
  const [draftContent, setDraftContent] = useState("");
  const [baseRuleSha256, setBaseRuleSha256] = useState("");
  const [ruleConflict, setRuleConflict] = useState<{
    message: string;
    current_content: string;
    current_sha256: string;
    current_version: number;
  } | null>(null);
  const [editNote, setEditNote] = useState("");
  const [savingRule, setSavingRule] = useState(false);
  const [lastSaveMeta, setLastSaveMeta] = useState<{ doc_key: string; db_synced: boolean; version: number; updated_at: string } | null>(null);
  const [showRevisions, setShowRevisions] = useState(false);
  const [revisions, setRevisions] = useState<any[]>([]);
  const [loadingRevisions, setLoadingRevisions] = useState(false);

  // Filename builder & validator state
  const [fnTitle, setFnTitle] = useState("Bao Cao KPI Tuan");
  const [fnAgent, setFnAgent] = useState("NV-AI-013 Thanh Tung");
  const [fnDeptCode, setFnDeptCode] = useState("MKT");
  const [fnExt, setFnExt] = useState("md");
  const [fnResult, setFnResult] = useState("");
  const [fnCheckInput, setFnCheckInput] = useState("");
  const [fnCheckVerdict, setFnCheckVerdict] = useState<{ valid: boolean; message: string } | null>(null);

  // Post-task 6-item modal
  const [showRecordModal, setShowRecordModal] = useState(false);
  const [recForm, setRecForm] = useState({
    department_id: "orch-marketing",
    agent: "NV-AI-013-ThanhTung",
    task_id: "MKT-T-001",
    status: "COMPLETED",
    model_used: "anthropic/claude-opus-4-6",
    output_file: "",
    summary: "",
    memory: "",
    error: "NONE",
    lesson_learned: "",
    distill_error_title: "",
    distill_root_cause: "",
    distill_guardrail: "",
  });

  const loadRules = useCallback(async () => {
    try {
      const r = await fetch("/api/rules").then((x) => x.json());
      if (r.ok) setData(r);
    } catch {}
  }, []);

  useEffect(() => {
    loadRules();
  }, [loadRules]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowRecordModal(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handleBuildFilename = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "BUILD_FILENAME",
          title: fnTitle,
          agent: fnAgent,
          dept_code: fnDeptCode,
          ext: fnExt,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      setFnResult(res.filename);
      setFnCheckInput(res.filename);
      setFnCheckVerdict({ valid: res.valid, message: res.message });
    } catch (err: any) {
      onNotify(err?.message || "Lỗi sinh tên file", true);
    } finally {
      setBusy(false);
    }
  };

  const handleValidateFilename = async () => {
    if (!fnCheckInput.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "VALIDATE_FILENAME", filename: fnCheckInput }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      setFnCheckVerdict({ valid: res.valid, message: res.message });
    } catch (err: any) {
      onNotify(err?.message || "Lỗi kiểm tra tên file", true);
    } finally {
      setBusy(false);
    }
  };

  const handleRecordPostTask = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "RECORD_POST_TASK", ...recForm }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(
        `Đã đóng sổ đủ 6 hạng mục (${res.record.record_id})` +
          (res.distilled_error_id ? ` và chưng cất lỗi ${res.distilled_error_id}.` : ".")
      );
      setShowRecordModal(false);
      setRecForm({
        ...recForm,
        summary: "",
        memory: "",
        error: "NONE",
        lesson_learned: "",
        output_file: "",
        distill_error_title: "",
        distill_root_cause: "",
        distill_guardrail: "",
      });
      await loadRules();
      if (onKnowledgeReload) await onKnowledgeReload();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi ghi biên bản 6 hạng mục", true);
    } finally {
      setBusy(false);
    }
  };

  const summary = data?.compliance_summary;
  const coreRules: any[] = data?.core_rules || [];
  const deptRules: any[] = data?.department_rules || [];
  const logs: PostTaskRecord[] = data?.recent_logs || [];

  const activeDoc = selectedRuleKey.startsWith("core:")
    ? coreRules.find((c) => `core:${c.key}` === selectedRuleKey)
    : deptRules.find((d) => `dept:${d.code}` === selectedRuleKey);

  const isDirty = editingRule && activeDoc && draftContent !== (activeDoc.content || "");

  const selectRuleDoc = (nextKey: string) => {
    if (nextKey === selectedRuleKey) return;
    if (isDirty && !window.confirm("Bạn đang có thay đổi chưa lưu. Bỏ thay đổi và chuyển sang bộ luật khác?")) {
      return;
    }
    setEditingRule(false);
    setEditNote("");
    setShowRevisions(false);
    setRevisions([]);
    setSelectedRuleKey(nextKey);
  };

  const startEditActiveRule = () => {
    if (!activeDoc) return;
    setDraftContent(activeDoc.content || "");
    setBaseRuleSha256(String(activeDoc.sha256 || ""));
    setRuleConflict(null);
    setEditNote("");
    setEditingRule(true);
  };

  const handleSaveRuleDoc = useCallback(
    async (overrideExpectedSha?: string) => {
      if (!activeDoc) return;
      if (!draftContent.trim()) {
        onNotify("Nội dung bộ luật không được để trống.", true);
        return;
      }
      setSavingRule(true);
      try {
        const expected = overrideExpectedSha ?? baseRuleSha256;
        const resp = await fetch("/api/rules", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "UPDATE_RULE_DOC",
            doc_key: selectedRuleKey,
            content: draftContent,
            expected_sha256: expected || undefined,
            note: editNote.trim() || "Chỉnh sửa trực tiếp trên Web Portal",
          }),
        });
        const res = await resp.json();
        if (resp.status === 409 || res.conflict) {
          setRuleConflict({
            message: res.error || "Xung đột phiên bản bộ luật.",
            current_content: String(res.current_content ?? ""),
            current_sha256: String(res.current_sha256 ?? ""),
            current_version: Number(res.current_version || 1),
          });
          onNotify("Xung đột phiên bản bộ luật (HTTP 409): Bản nháp vẫn được giữ nguyên để gộp thay đổi.", true);
          return;
        }
        if (!res.ok) throw new Error(res.error || "Lưu bộ luật thất bại");
        setRuleConflict(null);
        setBaseRuleSha256(String(res.sha256 || ""));
        setLastSaveMeta({
          doc_key: selectedRuleKey,
          db_synced: Boolean(res.db_synced),
          version: Number(res.version || 1),
          updated_at: String(res.updated_at || ""),
        });
        onNotify(
          res.db_synced
            ? `Đã lưu '${res.rel_path}' vào tệp gốc & đồng bộ MySQL (v${res.version}).`
            : `Đã lưu '${res.rel_path}' vào tệp gốc trên đĩa.`
        );
        setEditingRule(false);
        setEditNote("");
        await loadRules();
      } catch (err: any) {
        onNotify(err?.message || "Lỗi lưu bộ luật", true);
      } finally {
        setSavingRule(false);
      }
    },
    [activeDoc, draftContent, baseRuleSha256, editNote, loadRules, onNotify, selectedRuleKey]
  );

  const handleToggleRevisions = async () => {
    if (showRevisions) {
      setShowRevisions(false);
      return;
    }
    setShowRevisions(true);
    setLoadingRevisions(true);
    try {
      const res = await fetch("/api/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "GET_REVISIONS", doc_key: selectedRuleKey }),
      }).then((r) => r.json());
      if (res.ok) setRevisions(res.revisions || []);
    } catch {
      setRevisions([]);
    } finally {
      setLoadingRevisions(false);
    }
  };

  const deptCount = summary?.dept_rules_total ?? deptRules.length;
  const deptReady = summary?.dept_rules_ready ?? deptRules.length;

  return (
    <div className="rules-left-scope">
      <div className="metric-grid">
        <div className="metric-card">
          <div className="metric-label">Luật lõi toàn Tập đoàn</div>
          <div className="metric-value" style={{ color: "var(--signal-ok)" }}>
            {summary?.core_rules_ready ?? 5}/{summary?.core_rules_total ?? 5}
          </div>
          <div className="metric-sub">Thư mục <code>Rule_for_Agents/</code></div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Luật riêng từng Phòng ban</div>
          <div className="metric-value" style={{ color: "var(--accent-blue)" }}>
            {deptReady}/{deptCount}
          </div>
          <div className="metric-sub">Đủ {deptReady}/{deptCount} Orchestrators</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Tuân thủ tên file cứng</div>
          <div className="metric-value" style={{ color: "var(--signal-ok)" }}>
            {summary?.filename_compliance_pct ?? 100}%
          </div>
          <div className="metric-sub">TenFile_TenAgent_PHONG-XXX_DD_MM_YYYY</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Sổ Log · Memory · Kinh nghiệm</div>
          <div className="metric-value">{summary?.total_logs ?? 0}</div>
          <div className="metric-sub">{summary?.total_memories ?? 0} ký ức · {summary?.total_lessons ?? 0} kinh nghiệm</div>
        </div>
      </div>

      {/* FILENAME BUILDER & HARD VALIDATOR */}
      <div className="card">
        <div className="card-head">
          <h2><FileCheck2 size={16} /> Kiểm Định Tên File</h2>
        </div>

        <form className="grid-2" onSubmit={handleBuildFilename} style={{ marginBottom: 12 }}>
          <div className="form-stack">
            <div className="form-row-2">
              <label>
                Tên file / Báo cáo
                <input required value={fnTitle} onChange={(e) => setFnTitle(e.target.value)} />
              </label>
              <label>
                Tên Agent (có thể kèm NV-AI)
                <input required value={fnAgent} onChange={(e) => setFnAgent(e.target.value)} />
              </label>
            </div>
            <div className="form-row-2">
              <label>
                Phòng ban
                <select value={fnDeptCode} onChange={(e) => setFnDeptCode(e.target.value)}>
                  {deptRules.map((d) => (
                    <option key={d.code} value={d.code}>PHONG-{d.code} ({d.name})</option>
                  ))}
                </select>
              </label>
              <label>
                Định dạng (.ext)
                <select value={fnExt} onChange={(e) => setFnExt(e.target.value)}>
                  <option value="md">.md (Markdown)</option>
                  <option value="json">.json (Dữ liệu)</option>
                  <option value="pdf">.pdf (Báo cáo)</option>
                  <option value="xlsx">.xlsx (Bảng tính)</option>
                  <option value="txt">.txt (Log)</option>
                </select>
              </label>
            </div>
            <button className="btn btn-primary btn-sm" type="submit" disabled={busy}>
              <Sparkles size={14} /> Sinh tên file đạt chuẩn
            </button>
          </div>

          <div className="form-stack">
            <label>
              Kiểm tra tên file bất kỳ theo Regex luật cứng
              <input
                placeholder="VD: BaoCaoKPI_ThanhTung_PHONG-MKT_30_11_2026.md"
                value={fnCheckInput}
                onChange={(e) => setFnCheckInput(e.target.value)}
              />
            </label>
            <div className="btn-row">
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={handleValidateFilename}>
                <CheckCircle2 size={14} /> Kiểm định tên file
              </button>
              {fnResult && <code>{fnResult}</code>}
            </div>
            {fnCheckVerdict && (
              <div className={fnCheckVerdict.valid ? "director-note-box" : "issue-note-box"}>
                {fnCheckVerdict.message}
              </div>
            )}
          </div>
        </form>
      </div>

      {/* CENTRAL RULE VIEWER & IN-WEB EDITOR (5 CORE + ALL DEPARTMENT HARD RULES) */}
      <div className="card">
        <div className="card-head">
          <h2><FolderLock size={16} /> <code>Rule_for_Agents/</code></h2>
          <span className="muted" style={{ fontSize: "0.78rem" }}>
            File gốc trên đĩa (100% AI Agents đọc trực tiếp) · Tự đồng bộ Mirror sang MySQL
          </span>
        </div>

        <div className="dept-select-mobile">
          <select
            style={{ width: "100%", minHeight: 42, fontWeight: 600 }}
            value={selectedRuleKey}
            onChange={(e) => selectRuleDoc(e.target.value)}
          >
            <optgroup label={`5 Bộ luật cứng toàn Tập đoàn`}>
              {coreRules.map((c) => (
                <option key={c.key} value={`core:${c.key}`}>{c.title}</option>
              ))}
            </optgroup>
            <optgroup label={`Luật cứng riêng ${deptRules.length} Phòng ban`}>
              {deptRules.map((d) => (
                <option key={d.code} value={`dept:${d.code}`}>PHONG-{d.code} — {d.name}</option>
              ))}
            </optgroup>
          </select>
        </div>

        <div className="dept-layout">
          <div className="dept-list-desktop" style={{ borderRight: "1px solid var(--border-hairline)", paddingRight: 10 }}>
            <div className="muted" style={{ fontWeight: 700, marginBottom: 6 }}>LUẬT TOÀN CÔNG TY ({coreRules.length})</div>
            {coreRules.map((c) => (
              <button
                key={c.key}
                className={`dept-item ${selectedRuleKey === `core:${c.key}` ? "selected" : ""}`}
                onClick={() => selectRuleDoc(`core:${c.key}`)}
              >
                <b style={{ fontSize: "0.84rem" }}>{c.title}</b>
                <span className="muted" style={{ fontSize: "0.74rem" }}>{c.rel}</span>
              </button>
            ))}

            <div className="muted" style={{ fontWeight: 700, margin: "12px 0 6px" }}>LUẬT TỪNG PHÒNG BAN ({deptRules.length})</div>
            {deptRules.map((d) => (
              <button
                key={d.code}
                className={`dept-item ${selectedRuleKey === `dept:${d.code}` ? "selected" : ""}`}
                onClick={() => selectRuleDoc(`dept:${d.code}`)}
              >
                <b style={{ fontSize: "0.83rem" }}>PHONG-{d.code} · {d.name}</b>
              </button>
            ))}
          </div>

          <div style={{ minWidth: 0 }}>
            {activeDoc ? (
              <>
                <div className="row-head" style={{ marginBottom: 10, flexWrap: "wrap", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <code>{activeDoc.rel || activeDoc.rule_file}</code>
                    {isDirty ? (
                      <span className="pill pill-warn">Chưa lưu</span>
                    ) : lastSaveMeta?.doc_key === selectedRuleKey ? (
                      <span className="pill pill-ok">
                        {lastSaveMeta.db_synced
                          ? `Đã lưu tệp & MySQL (v${lastSaveMeta.version})`
                          : "Đã lưu tệp gốc"}
                      </span>
                    ) : (
                      <span className="pill pill-ok">Bắt buộc đọc trước khi chạy</span>
                    )}
                  </div>
                  <div className="btn-row" style={{ gap: 6 }}>
                    {!editingRule ? (
                      <>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={handleToggleRevisions}>
                          <History size={14} /> Lịch sử
                        </button>
                        <button type="button" className="btn btn-primary btn-sm" onClick={startEditActiveRule}>
                          <Edit3 size={14} /> Chỉnh sửa
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={savingRule}
                          onClick={() => {
                            setEditingRule(false);
                            setDraftContent(activeDoc.content || "");
                            setEditNote("");
                          }}
                        >
                          <X size={14} /> Hủy
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={savingRule}
                          onClick={() => handleSaveRuleDoc()}
                        >
                          <Save size={14} /> {savingRule ? "Đang lưu..." : "Lưu thay đổi"}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {editingRule ? (
                  <div className="form-stack" style={{ gap: 8 }}>
                    {ruleConflict && (
                      <div
                        style={{
                          border: "1px solid #f59e0b",
                          background: "#fffbeb",
                          borderRadius: 10,
                          padding: "10px 12px",
                          display: "grid",
                          gap: 8,
                        }}
                      >
                        <div style={{ fontWeight: 700, color: "#92400e", fontSize: "0.84rem" }}>
                          Xung đột chỉnh sửa bộ luật (HTTP 409 · Bản trên máy chủ: v{ruleConflict.current_version})
                        </div>
                        <div className="muted" style={{ fontSize: "0.79rem" }}>
                          {ruleConflict.message} Bản nháp của bạn vẫn được giữ nguyên bên dưới để gộp thay đổi.
                        </div>
                        <details>
                          <summary style={{ cursor: "pointer", fontSize: "0.79rem", fontWeight: 600 }}>
                            Xem bản mới nhất trên máy chủ
                          </summary>
                          <pre
                            style={{
                              marginTop: 6,
                              maxHeight: 180,
                              overflow: "auto",
                              padding: 8,
                              background: "#fff",
                              border: "1px solid #e2e8f0",
                              borderRadius: 8,
                              fontSize: "0.76rem",
                              whiteSpace: "pre-wrap",
                            }}
                          >
                            {ruleConflict.current_content}
                          </pre>
                        </details>
                        <div className="btn-row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              setDraftContent(ruleConflict.current_content);
                              setBaseRuleSha256(ruleConflict.current_sha256);
                              setRuleConflict(null);
                            }}
                          >
                            Nạp bản máy chủ (bỏ nháp)
                          </button>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={savingRule}
                            onClick={() => handleSaveRuleDoc(ruleConflict.current_sha256)}
                          >
                            <Save size={13} /> Lưu bản nháp đã gộp trên v{ruleConflict.current_version}
                          </button>
                        </div>
                      </div>
                    )}
                    <input
                      placeholder="Ghi chú lý do chỉnh sửa (tùy chọn, lưu vào lịch sử phiên bản)..."
                      value={editNote}
                      onChange={(e) => setEditNote(e.target.value)}
                    />
                    <textarea
                      value={draftContent}
                      onChange={(e) => setDraftContent(e.target.value)}
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                          e.preventDefault();
                          handleSaveRuleDoc();
                        }
                      }}
                      style={{
                        width: "100%",
                        minHeight: 460,
                        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
                        fontSize: "0.85rem",
                        lineHeight: 1.6,
                        padding: 14,
                        borderRadius: 12,
                        border: "1px solid var(--accent-blue)",
                        background: "#ffffff",
                        resize: "vertical",
                      }}
                    />
                    <div className="row-head muted" style={{ fontSize: "0.78rem" }}>
                      <span>
                        {draftContent.split(/\r?\n/).length} dòng · {draftContent.length.toLocaleString("vi-VN")} ký tự · Nhấn Ctrl+S để lưu nhanh
                      </span>
                      <span>Lưu xuống tệp gốc Markdown & mirror sang MySQL</span>
                    </div>
                  </div>
                ) : (
                  <pre
                    style={{
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                      fontFamily: "inherit",
                      fontSize: "0.88rem",
                      lineHeight: 1.6,
                      margin: 0,
                      padding: 14,
                      background: "#f8fafc",
                      border: "1px solid var(--border-hairline)",
                      borderRadius: 12,
                      maxHeight: 520,
                      overflowY: "auto",
                    }}
                  >
                    {activeDoc.content}
                  </pre>
                )}

                {showRevisions && (
                  <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border-hairline)" }}>
                    <div className="row-head" style={{ marginBottom: 8 }}>
                      <b style={{ fontSize: "0.84rem" }}>Lịch sử phiên bản (MySQL Mirror)</b>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowRevisions(false)}>
                        <X size={14} />
                      </button>
                    </div>
                    {loadingRevisions ? (
                      <p className="muted">Đang tải lịch sử...</p>
                    ) : revisions.length === 0 ? (
                      <p className="muted">Chưa có lịch sử chỉnh sửa trong MySQL cho tài liệu này.</p>
                    ) : (
                      <div className="list-stack">
                        {revisions.map((rev: any) => (
                          <div className="list-row" key={rev.id} style={{ padding: "8px 10px" }}>
                            <div className="row-head">
                              <span>
                                <code>v{rev.version}</code> <b>{rev.updated_by}</b>{" "}
                                <span className="muted">· {rev.created_at}</span>
                              </span>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => {
                                  setDraftContent(rev.content_md || "");
                                  setEditNote(`Khôi phục từ phiên bản v${rev.version}`);
                                  setEditingRule(true);
                                  onNotify(`Đã nạp bản v${rev.version} vào trình chỉnh sửa — kiểm tra rồi bấm Lưu.`);
                                }}
                              >
                                <RotateCcw size={13} /> Nạp bản này
                              </button>
                            </div>
                            {rev.note && <div className="muted" style={{ fontSize: "0.8rem" }}>{rev.note}</div>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              <p className="muted">Chọn 1 bộ luật để xem chi tiết.</p>
            )}
          </div>
        </div>
      </div>

      {/* 6-ITEM POST-TASK LEDGER: LOG · TASK · MEMORY · ERROR · CHƯNG CẤT LỖI · KINH NGHIỆM */}
      <div className="card">
        <div className="card-head">
          <h2><ShieldAlert size={16} /> Hậu Kiểm 6 Mục ({logs.length})</h2>
          <button className="btn btn-primary btn-sm" onClick={() => setShowRecordModal(true)}>
            <Plus size={14} /> Ghi biên bản
          </button>
        </div>

        <div className="list-stack">
          {logs.map((l) => (
            <div className="data-card" key={l.record_id} style={{ marginBottom: 10 }}>
              <div className="row-head">
                <div>
                  <code>{l.task_id}</code> <b>{l.agent}</b> <span className="muted">· {l.department_name} · {l.timestamp}</span>
                </div>
                <div className="btn-row" style={{ gap: 6 }}>
                  <span className={`pill ${l.error && l.error !== "NONE" ? "pill-danger" : "pill-ok"}`}>
                    {l.status}
                  </span>
                  {l.output_file && (
                    <span className={`pill ${l.filename_compliant ? "pill-ok" : "pill-danger"}`}>
                      {l.filename_compliant ? "Tên file đạt chuẩn" : "Tên file sai luật"}
                    </span>
                  )}
                </div>
              </div>

              <div className="kv-list kv-left">
                <div className="kv-row">
                  <span className="kv-label">1. Log thực thi</span>
                  <span className="kv-value">{l.summary}</span>
                </div>
                {l.output_file && (
                  <div className="kv-row">
                    <span className="kv-label">File đầu ra</span>
                    <span className="kv-value"><code>{l.output_file}</code></span>
                  </div>
                )}
                <div className="kv-row">
                  <span className="kv-label">3. Memory (Ký ức dài hạn)</span>
                  <span className="kv-value">{l.memory}</span>
                </div>
                <div className="kv-row">
                  <span className="kv-label">4. Error (Lỗi phát sinh)</span>
                  <span className="kv-value" style={{ color: l.error !== "NONE" ? "var(--signal-danger)" : "var(--signal-ok)" }}>
                    <b>{l.error}</b> {l.distilled_error_id ? `(Đã chưng cất: ${l.distilled_error_id})` : ""}
                  </span>
                </div>
                <div className="kv-row">
                  <span className="kv-label">6. Kinh nghiệm đúc kết</span>
                  <span className="kv-value">{l.lesson_learned}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* MODAL: RECORD 6-ITEM POST-TASK COMPLETION */}
      {showRecordModal && (
        <div className="modal-backdrop" onClick={() => setShowRecordModal(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Đóng sổ công việc (Đủ 6 hạng mục bắt buộc)</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowRecordModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleRecordPostTask}>
              <div className="modal-body form-stack">
                <div className="form-row-2">
                  <label>
                    Phòng ban
                    <select value={recForm.department_id} onChange={(e) => setRecForm({ ...recForm, department_id: e.target.value })}>
                      {departments.map((d) => (
                        <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Mã Task
                    <input required value={recForm.task_id} onChange={(e) => setRecForm({ ...recForm, task_id: e.target.value })} />
                  </label>
                </div>
                <div className="form-row-2">
                  <label>
                    Agent thực hiện
                    <input required value={recForm.agent} onChange={(e) => setRecForm({ ...recForm, agent: e.target.value })} />
                  </label>
                  <label>
                    Trạng thái Task
                    <select value={recForm.status} onChange={(e) => setRecForm({ ...recForm, status: e.target.value })}>
                      <option value="COMPLETED">COMPLETED (Hoàn thành)</option>
                      <option value="DELAYED">DELAYED (Chậm tiến độ)</option>
                      <option value="AGENT_ERROR">AGENT_ERROR (Bị lỗi)</option>
                      <option value="CANNOT_HANDLE">CANNOT_HANDLE (Không làm được)</option>
                    </select>
                  </label>
                </div>
                <label>
                  Tên file đầu ra (chuẩn: TenFile_TenAgent_PHONG-XXX_DD_MM_YYYY.ext)
                  <input
                    placeholder="VD: BaoCaoKPI_ThanhTung_PHONG-MKT_30_11_2026.md"
                    value={recForm.output_file}
                    onChange={(e) => setRecForm({ ...recForm, output_file: e.target.value })}
                  />
                </label>
                <label>
                  1. Log tóm tắt kết quả thực thi
                  <textarea rows={2} required value={recForm.summary} onChange={(e) => setRecForm({ ...recForm, summary: e.target.value })} />
                </label>
                <label>
                  3. Memory (Thông tin cần nhớ cho phiên sau)
                  <textarea rows={2} required value={recForm.memory} onChange={(e) => setRecForm({ ...recForm, memory: e.target.value })} />
                </label>
                <label>
                  4. Error (Ghi NONE nếu sạch lỗi, hoặc ghi rõ lỗi gặp phải)
                  <input required value={recForm.error} onChange={(e) => setRecForm({ ...recForm, error: e.target.value })} />
                </label>
                <label>
                  5. Chưng cất lỗi mới vào kho ERR-* (tùy chọn — điền nếu có lỗi mới cần ngăn tái diễn)
                  <input
                    placeholder="Tên lỗi cần chưng cất (để trống nếu không có lỗi mới)..."
                    value={recForm.distill_error_title}
                    onChange={(e) => setRecForm({ ...recForm, distill_error_title: e.target.value })}
                  />
                </label>
                {recForm.distill_error_title.trim() && (
                  <div className="form-row-2">
                    <label>
                      Nguyên nhân gốc
                      <input value={recForm.distill_root_cause} onChange={(e) => setRecForm({ ...recForm, distill_root_cause: e.target.value })} />
                    </label>
                    <label>
                      Rào chắn phòng ngừa
                      <input value={recForm.distill_guardrail} onChange={(e) => setRecForm({ ...recForm, distill_guardrail: e.target.value })} />
                    </label>
                  </div>
                )}
                <label>
                  6. Kinh nghiệm đúc kết (Lesson Learned)
                  <textarea rows={2} required value={recForm.lesson_learned} onChange={(e) => setRecForm({ ...recForm, lesson_learned: e.target.value })} />
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowRecordModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Lưu đủ 6 hạng mục</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
