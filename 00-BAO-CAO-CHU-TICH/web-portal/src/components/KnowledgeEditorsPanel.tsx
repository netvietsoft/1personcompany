"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Edit3, History, Pencil, RotateCcw, Save, Trash2, X } from "lucide-react";
import type { DepartmentSummary } from "@/lib/types";

interface VisionEditorCardProps {
  visionMarkdown: string;
  visionSha256?: string;
  relPath?: string;
  dbConnected?: boolean;
  onNotify: (msg: string, err?: boolean) => void;
  onSaved: () => Promise<void>;
}

export function VisionEditorCard({
  visionMarkdown,
  visionSha256,
  relPath = "00-HE-THONG-THONG-TIN-CHUNG/01-DINH-HUONG-TAM-NHIN/VISION_MISSION_PRODUCTS.md",
  dbConnected,
  onNotify,
  onSaved,
}: VisionEditorCardProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(visionMarkdown || "");
  const [baseSha256, setBaseSha256] = useState(visionSha256 || "");
  const [conflictInfo, setConflictInfo] = useState<{
    message: string;
    current_content: string;
    current_sha256: string;
    current_version: number;
  } | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [showRevisions, setShowRevisions] = useState(false);
  const [revisions, setRevisions] = useState<any[]>([]);
  const [loadingRev, setLoadingRev] = useState(false);

  useEffect(() => {
    if (!editing) {
      setDraft(visionMarkdown || "");
      setBaseSha256(visionSha256 || "");
      setConflictInfo(null);
    }
  }, [visionMarkdown, visionSha256, editing]);

  const isDirty = editing && draft !== (visionMarkdown || "");

  const handleSave = useCallback(
    async (overrideExpectedSha?: string) => {
      if (!draft.trim()) {
        onNotify("Nội dung Tầm nhìn không được để trống.", true);
        return;
      }
      setSaving(true);
      try {
        const expected = overrideExpectedSha ?? baseSha256;
        const resp = await fetch("/api/knowledge", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "vision",
            content: draft,
            expected_sha256: expected || undefined,
            note: note.trim() || "Cập nhật Tầm nhìn trực tiếp trên Web Portal",
          }),
        });
        const res = await resp.json();
        if (resp.status === 409 || res.conflict) {
          setConflictInfo({
            message: res.error || "Xung đột phiên bản: tài liệu đã bị thay đổi từ tab khác.",
            current_content: String(res.current_content ?? ""),
            current_sha256: String(res.current_sha256 ?? ""),
            current_version: Number(res.current_version || 1),
          });
          onNotify("Xung đột phiên bản (HTTP 409): Bản nháp của bạn vẫn được giữ nguyên — hãy đối chiếu và gộp thay đổi.", true);
          return;
        }
        if (!res.ok) throw new Error(res.error || "Lưu Tầm nhìn thất bại");
        setConflictInfo(null);
        setBaseSha256(String(res.sha256 || ""));
        onNotify(
          res.db_synced
            ? `Đã lưu Tầm nhìn vào tệp gốc & đồng bộ MySQL (v${res.version}).`
            : "Đã lưu Tầm nhìn vào tệp gốc trên đĩa."
        );
        setEditing(false);
        setNote("");
        await onSaved();
      } catch (err: any) {
        onNotify(err?.message || "Lỗi lưu Tầm nhìn", true);
      } finally {
        setSaving(false);
      }
    },
    [draft, baseSha256, note, onNotify, onSaved]
  );

  const loadRevisions = async () => {
    if (showRevisions) {
      setShowRevisions(false);
      return;
    }
    setShowRevisions(true);
    setLoadingRev(true);
    try {
      const res = await fetch("/api/knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "vision_revisions" }),
      }).then((r) => r.json());
      if (res.ok) setRevisions(res.revisions || []);
    } catch {
      setRevisions([]);
    } finally {
      setLoadingRev(false);
    }
  };

  return (
    <div className="card">
      <div className="card-head" style={{ flexWrap: "wrap", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <code>{relPath}</code>
          {dbConnected !== undefined && (
            <span className={`pill ${dbConnected ? "pill-ok" : "pill-warn"}`}>
              {dbConnected ? "File gốc + Mirror MySQL" : "File gốc (JSON Fallback)"}
            </span>
          )}
          {isDirty && <span className="pill pill-warn">Chưa lưu</span>}
        </div>
        <div className="btn-row" style={{ gap: 6 }}>
          {!editing ? (
            <>
              <button type="button" className="btn btn-secondary btn-sm" onClick={loadRevisions}>
                <History size={14} /> Lịch sử
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setDraft(visionMarkdown || "");
                  setBaseSha256(visionSha256 || "");
                  setConflictInfo(null);
                  setEditing(true);
                }}
              >
                <Edit3 size={14} /> Chỉnh sửa
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={saving}
                onClick={() => {
                  setEditing(false);
                  setDraft(visionMarkdown || "");
                  setNote("");
                }}
              >
                <X size={14} /> Hủy
              </button>
              <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={() => handleSave()}>
                <Save size={14} /> {saving ? "Đang lưu..." : "Lưu Tầm nhìn"}
              </button>
            </>
          )}
        </div>
      </div>

      {editing ? (
        <div className="form-stack" style={{ gap: 10 }}>
          {conflictInfo && (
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
              <div style={{ fontWeight: 700, color: "#92400e", fontSize: "0.85rem" }}>
                Xung đột chỉnh sửa (HTTP 409 · Bản trên máy chủ: v{conflictInfo.current_version})
              </div>
              <div className="muted" style={{ fontSize: "0.8rem" }}>
                {conflictInfo.message} Bản nháp bên dưới của bạn vẫn được giữ nguyên.
              </div>
              <details>
                <summary style={{ cursor: "pointer", fontSize: "0.8rem", fontWeight: 600 }}>
                  Xem nội dung mới nhất trên máy chủ để đối chiếu &amp; gộp
                </summary>
                <pre
                  style={{
                    marginTop: 6,
                    maxHeight: 200,
                    overflow: "auto",
                    padding: 8,
                    background: "#ffffff",
                    border: "1px solid #e2e8f0",
                    borderRadius: 8,
                    fontSize: "0.78rem",
                    whiteSpace: "pre-wrap",
                  }}
                >
                  {conflictInfo.current_content}
                </pre>
              </details>
              <div className="btn-row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setDraft(conflictInfo.current_content);
                    setBaseSha256(conflictInfo.current_sha256);
                    setConflictInfo(null);
                  }}
                >
                  <RotateCcw size={13} /> Nạp bản máy chủ (bỏ nháp)
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={saving}
                  onClick={() => handleSave(conflictInfo.current_sha256)}
                >
                  <Save size={13} /> Lưu bản nháp đã gộp trên v{conflictInfo.current_version}
                </button>
              </div>
            </div>
          )}
          <input
            placeholder="Ghi chú lý do chỉnh sửa (tùy chọn, lưu vào lịch sử phiên bản)..."
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                handleSave();
              }
            }}
            style={{
              width: "100%",
              minHeight: 460,
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
              fontSize: "0.86rem",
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
              {draft.split(/\r?\n/).length} dòng · {draft.length.toLocaleString("vi-VN")} ký tự · Nhấn Ctrl+S để lưu nhanh
            </span>
            <span>Ghi trực tiếp xuống tệp gốc & tự đồng bộ MySQL mirror</span>
          </div>
        </div>
      ) : (
        <pre
          style={{
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            fontFamily: "inherit",
            fontSize: "0.9rem",
            lineHeight: 1.65,
            margin: 0,
            padding: 14,
            background: "#f8fafc",
            border: "1px solid var(--border-hairline)",
            borderRadius: 12,
            maxHeight: 560,
            overflowY: "auto",
          }}
        >
          {visionMarkdown || "(Chưa có nội dung Tầm nhìn — bấm Chỉnh sửa để nhập)"}
        </pre>
      )}

      {showRevisions && (
        <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border-hairline)" }}>
          <div className="row-head" style={{ marginBottom: 8 }}>
            <b style={{ fontSize: "0.85rem" }}>Lịch sử phiên bản lưu trong MySQL</b>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowRevisions(false)}>
              <X size={14} />
            </button>
          </div>
          {loadingRev ? (
            <p className="muted">Đang tải lịch sử...</p>
          ) : revisions.length === 0 ? (
            <p className="muted">Chưa có bản ghi lịch sử nào trong MySQL (sẽ tự lưu kể từ lần bấm Lưu tiếp theo).</p>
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
                        setDraft(rev.content_md || "");
                        setEditing(true);
                        setNote(`Khôi phục từ phiên bản v${rev.version}`);
                        onNotify(`Đã nạp phiên bản v${rev.version} vào trình sửa — kiểm tra rồi bấm Lưu.`);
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
    </div>
  );
}

interface DistilledErrorsEditorProps {
  errors: any[];
  departments: DepartmentSummary[];
  onNotify: (msg: string, err?: boolean) => void;
  onSaved: () => Promise<void>;
}

const EMPTY_ERR_FORM = {
  id: "",
  title: "",
  department: "orch-ceo",
  severity: "HIGH",
  symptom: "",
  root_cause: "",
  guardrail: "",
};

export function DistilledErrorsEditor({
  errors,
  departments,
  onNotify,
  onSaved,
}: DistilledErrorsEditorProps) {
  const [form, setForm] = useState(EMPTY_ERR_FORM);
  const [busy, setBusy] = useState(false);

  const isEditing = Boolean(form.id);

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: isEditing ? "error_update" : "error",
          ...form,
        }),
      }).then((x) => x.json());
      if (!res.ok) throw new Error(res.error || "Lưu lỗi thất bại");
      onNotify(
        `${isEditing ? "Đã cập nhật" : "Đã lưu"} ${res.item.id}` +
          (res.db_synced ? " (đã đồng bộ tệp & MySQL)." : " (đã lưu tệp).")
      );
      setForm(EMPTY_ERR_FORM);
      await onSaved();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi lưu kho lỗi chưng cất", true);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm(`Xóa mục lỗi ${id} khỏi kho chưng cất?`)) return;
    setBusy(true);
    try {
      const res = await fetch("/api/knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "error_delete", id }),
      }).then((x) => x.json());
      if (!res.ok) throw new Error(res.error || "Xóa thất bại");
      if (form.id === id) setForm(EMPTY_ERR_FORM);
      onNotify(`Đã xóa ${id}${res.db_synced ? " (đồng bộ MySQL)." : "."}`);
      await onSaved();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xóa mục lỗi", true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid-2">
      <div className="card">
        <div className="card-head">
          <h2>Kho lỗi chưng cất ({errors.length})</h2>
        </div>
        <div className="list-stack" style={{ maxHeight: 620, overflowY: "auto" }}>
          {errors.map((e: any) => (
            <div
              className="list-row"
              key={e.id}
              style={{
                borderColor: form.id === e.id ? "var(--accent-blue)" : undefined,
                background: form.id === e.id ? "#eff6ff" : undefined,
              }}
            >
              <div className="row-head" style={{ gap: 8, alignItems: "flex-start" }}>
                <div style={{ minWidth: 0 }}>
                  <b>
                    <code>{e.id}</code> {e.title}
                  </b>
                </div>
                <div className="btn-row" style={{ gap: 4, flexShrink: 0 }}>
                  <span className="pill pill-danger">{e.severity || "HIGH"}</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    title="Chỉnh sửa lỗi này"
                    onClick={() =>
                      setForm({
                        id: e.id || "",
                        title: e.title || "",
                        department: e.department || "orch-ceo",
                        severity: e.severity || "HIGH",
                        symptom: e.symptom || "",
                        root_cause: e.root_cause || "",
                        guardrail: e.guardrail || "",
                      })
                    }
                  >
                    <Pencil size={13} /> Sửa
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    title="Xóa lỗi này"
                    disabled={busy}
                    onClick={() => handleDelete(e.id)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
              {e.root_cause && (
                <div className="muted" style={{ fontSize: "0.8rem", marginTop: 4 }}>
                  <b>Gốc:</b> {e.root_cause}
                </div>
              )}
              <div className="muted" style={{ fontSize: "0.82rem", marginTop: 2 }}>
                <b>Rào chắn:</b> {e.guardrail}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>{isEditing ? `Chỉnh sửa ${form.id}` : "Chưng cất lỗi mới"}</h2>
          {isEditing && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForm(EMPTY_ERR_FORM)}>
              <X size={14} /> Hủy sửa
            </button>
          )}
        </div>
        <form className="form-stack" onSubmit={handleSubmit}>
          <label>
            Tên lỗi
            <input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </label>
          <div className="form-row-2">
            <label>
              Phòng phát sinh
              <select value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })}>
                <option value="orch-ceo">Tổng Giám Đốc (CEO)</option>
                {departments.map((d) => (
                  <option key={d.department_id} value={d.department_id}>
                    {d.department_name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Mức độ
              <select value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value })}>
                <option value="CRITICAL">CRITICAL</option>
                <option value="HIGH">HIGH</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="LOW">LOW</option>
              </select>
            </label>
          </div>
          <label>
            Triệu chứng
            <textarea rows={2} required value={form.symptom} onChange={(e) => setForm({ ...form, symptom: e.target.value })} />
          </label>
          <label>
            Nguyên nhân gốc
            <textarea rows={2} required value={form.root_cause} onChange={(e) => setForm({ ...form, root_cause: e.target.value })} />
          </label>
          <label>
            Rào chắn phòng ngừa
            <textarea rows={3} required value={form.guardrail} onChange={(e) => setForm({ ...form, guardrail: e.target.value })} />
          </label>
          <div className="btn-row">
            <button className="btn btn-primary" type="submit" disabled={busy}>
              <Save size={14} /> {busy ? "Đang lưu..." : isEditing ? `Cập nhật ${form.id}` : "Lưu vào kho lỗi"}
            </button>
            {isEditing && (
              <button type="button" className="btn btn-secondary" onClick={() => setForm(EMPTY_ERR_FORM)}>
                Hủy
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}

interface ProvenPlaybooksEditorProps {
  playbooks: any[];
  departments: DepartmentSummary[];
  defaultOwnerDept?: string;
  onNotify: (msg: string, err?: boolean) => void;
  onSaved: () => Promise<void>;
}

export function ProvenPlaybooksEditor({
  playbooks,
  departments,
  defaultOwnerDept = "orch-ceo",
  onNotify,
  onSaved,
}: ProvenPlaybooksEditorProps) {
  const emptyForm = {
    id: "",
    name: "",
    owner_department: defaultOwnerDept,
    category: "OPERATIONS",
    summary: "",
    expected_impact: "",
  };
  const [form, setForm] = useState(emptyForm);
  const [busy, setBusy] = useState(false);

  const isEditing = Boolean(form.id);

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: isEditing ? "playbook_update" : "playbook",
          ...form,
        }),
      }).then((x) => x.json());
      if (!res.ok) throw new Error(res.error || "Lưu quy trình thất bại");
      onNotify(
        `${isEditing ? "Đã cập nhật" : "Đã lưu"} ${res.item.id}` +
          (res.db_synced ? " (đã đồng bộ tệp & MySQL)." : " (đã lưu tệp).")
      );
      setForm(emptyForm);
      await onSaved();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi lưu quy trình mẫu", true);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm(`Xóa quy trình mẫu ${id}?`)) return;
    setBusy(true);
    try {
      const res = await fetch("/api/knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "playbook_delete", id }),
      }).then((x) => x.json());
      if (!res.ok) throw new Error(res.error || "Xóa thất bại");
      if (form.id === id) setForm(emptyForm);
      onNotify(`Đã xóa ${id}${res.db_synced ? " (đồng bộ MySQL)." : "."}`);
      await onSaved();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xóa quy trình mẫu", true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid-2">
      <div className="card">
        <div className="card-head">
          <h2>Quy trình hiệu quả đã chuẩn hóa ({playbooks.length})</h2>
        </div>
        <div className="list-stack" style={{ maxHeight: 620, overflowY: "auto" }}>
          {playbooks.map((p: any) => (
            <div
              className="list-row"
              key={p.id}
              style={{
                borderColor: form.id === p.id ? "var(--accent-blue)" : undefined,
                background: form.id === p.id ? "#eff6ff" : undefined,
              }}
            >
              <div className="row-head" style={{ gap: 8, alignItems: "flex-start" }}>
                <div style={{ minWidth: 0 }}>
                  <b>
                    <code>{p.id}</code> {p.name}
                  </b>
                </div>
                <div className="btn-row" style={{ gap: 4, flexShrink: 0 }}>
                  <span className="pill pill-ok">{p.category || "OPERATIONS"}</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    title="Chỉnh sửa quy trình này"
                    onClick={() =>
                      setForm({
                        id: p.id || "",
                        name: p.name || "",
                        owner_department: p.owner_department || defaultOwnerDept,
                        category: p.category || "OPERATIONS",
                        summary: p.summary || "",
                        expected_impact: p.expected_impact || "",
                      })
                    }
                  >
                    <Pencil size={13} /> Sửa
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    title="Xóa quy trình này"
                    disabled={busy}
                    onClick={() => handleDelete(p.id)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
              <div className="muted" style={{ fontSize: "0.82rem", marginTop: 4 }}>{p.summary}</div>
              {p.expected_impact && (
                <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>
                  <b>Hiệu quả:</b> {p.expected_impact}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>{isEditing ? `Chỉnh sửa ${form.id}` : "Lưu quy trình mẫu mới"}</h2>
          {isEditing && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForm(emptyForm)}>
              <X size={14} /> Hủy sửa
            </button>
          )}
        </div>
        <form className="form-stack" onSubmit={handleSubmit}>
          <label>
            Tên quy trình
            <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <div className="form-row-2">
            <label>
              Phòng chủ trì
              <select value={form.owner_department} onChange={(e) => setForm({ ...form, owner_department: e.target.value })}>
                <option value="orch-ceo">Tổng Giám Đốc (CEO)</option>
                {departments.map((d) => (
                  <option key={d.department_id} value={d.department_id}>
                    {d.department_name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Nhóm quy trình
              <input
                value={form.category}
                placeholder="VD: OPERATIONS, MARKETING, GOVERNANCE"
                onChange={(e) => setForm({ ...form, category: e.target.value })}
              />
            </label>
          </div>
          <label>
            Tóm tắt cốt lõi
            <textarea rows={3} required value={form.summary} onChange={(e) => setForm({ ...form, summary: e.target.value })} />
          </label>
          <label>
            Hiệu quả kỳ vọng
            <textarea rows={2} required value={form.expected_impact} onChange={(e) => setForm({ ...form, expected_impact: e.target.value })} />
          </label>
          <div className="btn-row">
            <button className="btn btn-primary" type="submit" disabled={busy}>
              <Save size={14} /> {busy ? "Đang lưu..." : isEditing ? `Cập nhật ${form.id}` : "Lưu quy trình mẫu"}
            </button>
            {isEditing && (
              <button type="button" className="btn btn-secondary" onClick={() => setForm(emptyForm)}>
                Hủy
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
