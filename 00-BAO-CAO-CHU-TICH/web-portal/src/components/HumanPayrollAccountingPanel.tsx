"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  BadgeCheck,
  Building2,
  Calculator,
  CheckCircle2,
  Download,
  Edit3,
  FileSpreadsheet,
  FolderPlus,
  Package,
  Plus,
  RefreshCw,
  Save,
  Scissors,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  Wallet,
  X,
} from "lucide-react";
import styles from "./HumanPayrollAccountingPanel.module.css";

type HumanDeptCode = "KHO_DONG_GOI" | "RA_RAP_MAY_MAU" | "KHAC";
type PayrollStatus = "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "PAID";
type SubTab = "overview" | "payroll" | "staff" | "policy";

interface HumanStaffMember {
  staff_id: string;
  employee_code: string;
  full_name: string;
  department_code: HumanDeptCode;
  job_title: string;
  contract_type: "FULL_TIME" | "PART_TIME" | "PIECE_RATE";
  status: "ACTIVE" | "ON_LEAVE" | "RESIGNED";
  phone: string;
  start_date: string;
  base_salary_vnd: number;
  allowance_vnd: number;
  insurance_enrolled: boolean;
  insurance_base_salary_vnd: number;
  dependents_count: number;
  default_kpi_bonus_vnd: number;
  bank_info: string;
  notes: string;
  is_template?: boolean;
}

interface MonthlyPayrollEntry {
  entry_id: string;
  period: string;
  staff_id: string;
  employee_code: string;
  full_name: string;
  department_code: HumanDeptCode;
  job_title: string;
  contract_type: "FULL_TIME" | "PART_TIME" | "PIECE_RATE";
  standard_days: number;
  actual_days: number;
  overtime_hours: number;
  output_units_completed: number;
  base_salary_vnd: number;
  prorated_base_salary_vnd: number;
  allowance_vnd: number;
  overtime_pay_vnd: number;
  kpi_bonus_vnd: number;
  extra_bonus_vnd: number;
  other_deductions_vnd: number;
  gross_income_vnd: number;
  insurance_enrolled: boolean;
  insurance_base_salary_vnd: number;
  employer_bhxh_vnd: number;
  employer_bhyt_vnd: number;
  employer_bhtn_vnd: number;
  employer_union_vnd: number;
  employer_insurance_total_vnd: number;
  employee_bhxh_vnd: number;
  employee_bhyt_vnd: number;
  employee_bhtn_vnd: number;
  employee_insurance_total_vnd: number;
  dependents_count: number;
  taxable_income_vnd: number;
  pit_tax_vnd: number;
  net_take_home_vnd: number;
  total_employer_cost_vnd: number;
  status: PayrollStatus;
  paid_at?: string;
  note: string;
}

interface PayrollPolicyConfig {
  standard_work_days: number;
  overtime_multiplier: number;
  employer_bhxh_pct: number;
  employer_bhyt_pct: number;
  employer_bhtn_pct: number;
  employer_union_fee_enabled: boolean;
  employer_union_fee_pct: number;
  employee_bhxh_pct: number;
  employee_bhyt_pct: number;
  employee_bhtn_pct: number;
  pit_personal_deduction_vnd: number;
  pit_dependent_deduction_vnd: number;
}

interface Props {
  onNotify: (msg: string, isError?: boolean) => void;
  onDataChanged: () => Promise<void> | void;
}

function fmtVnd(n: number | undefined | null): string {
  const v = Math.round(Number(n || 0));
  return `${v.toLocaleString("vi-VN")}đ`;
}

function fmtShortVnd(n: number | undefined | null): string {
  const v = Number(n || 0);
  if (Math.abs(v) >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)} tỷ`;
  if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(1)} tr`;
  return `${Math.round(v).toLocaleString("vi-VN")}đ`;
}

function deptBadgeLabel(code: HumanDeptCode): string {
  if (code === "KHO_DONG_GOI") return "1. Đóng gói & Kho vận";
  if (code === "RA_RAP_MAY_MAU") return "2. Ra rập & May mẫu";
  return "3. Bộ phận khác";
}

function statusPill(status: PayrollStatus) {
  if (status === "PAID") return <span className="pill pill-ok">Đã chi trả</span>;
  if (status === "APPROVED") return <span className="pill pill-blue">Chủ tịch đã duyệt</span>;
  if (status === "PENDING_APPROVAL") return <span className="pill pill-warn">Chờ duyệt</span>;
  return <span className="pill">Bản nháp</span>;
}

function emptyStaffForm(dept: HumanDeptCode = "KHO_DONG_GOI"): Partial<HumanStaffMember> {
  return {
    full_name: "",
    department_code: dept,
    job_title:
      dept === "KHO_DONG_GOI"
        ? "Nhân viên Đóng gói & Kho vận"
        : dept === "RA_RAP_MAY_MAU"
        ? "Kỹ thuật Ra rập & May mẫu"
        : "Nhân sự vận hành",
    contract_type: "FULL_TIME",
    status: "ACTIVE",
    phone: "",
    start_date: new Date().toISOString().slice(0, 10),
    base_salary_vnd: dept === "RA_RAP_MAY_MAU" ? 12_000_000 : 8_000_000,
    allowance_vnd: 1_000_000,
    insurance_enrolled: true,
    insurance_base_salary_vnd: 5_500_000,
    dependents_count: 0,
    default_kpi_bonus_vnd: 1_000_000,
    bank_info: "",
    notes: "",
    is_template: false,
  };
}

export default function HumanPayrollAccountingPanel({ onNotify, onDataChanged }: Props) {
  const [subTab, setSubTab] = useState<SubTab>("overview");
  const [period, setPeriod] = useState<string>(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  });
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [deptFilter, setDeptFilter] = useState<"ALL" | HumanDeptCode>("ALL");

  // Staff modal state
  const [staffModalOpen, setStaffModalOpen] = useState(false);
  const [staffForm, setStaffForm] = useState<Partial<HumanStaffMember>>(emptyStaffForm());

  // Payroll entry modal state
  const [editingEntry, setEditingEntry] = useState<MonthlyPayrollEntry | null>(null);
  const [editingEntryLockedPaid, setEditingEntryLockedPaid] = useState(false);

  // Policy draft state
  const [policyDraft, setPolicyDraft] = useState<PayrollPolicyConfig | null>(null);

  const loadOverview = useCallback(
    async (targetPeriod = period) => {
      setLoading(true);
      try {
        const res = await fetch(`/api/accounting/payroll?period=${encodeURIComponent(targetPeriod)}`, {
          cache: "no-store",
        }).then((r) => r.json());
        if (!res.ok) throw new Error(res.error || "Không tải được sổ kế toán tiền lương.");
        setData(res);
        setPolicyDraft(res.policy);
      } catch (err: any) {
        onNotify(err?.message || "Lỗi tải dữ liệu Kế toán · Lương · Bảo hiểm", true);
      } finally {
        setLoading(false);
      }
    },
    [period, onNotify]
  );

  useEffect(() => {
    loadOverview(period);
  }, [period, loadOverview]);

  const callAction = async (action: string, payload: Record<string, any> = {}, successMsg?: string) => {
    setBusy(action);
    try {
      const res = await fetch("/api/accounting/payroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...payload }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error || "Thao tác thất bại.");
      if (successMsg) onNotify(successMsg);
      else if (res.message) onNotify(res.message);
      await loadOverview(period);
      await onDataChanged();
      return res;
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xử lý", true);
      return null;
    } finally {
      setBusy("");
    }
  };

  const openAddStaff = (dept: HumanDeptCode = "KHO_DONG_GOI") => {
    setStaffForm(emptyStaffForm(dept));
    setStaffModalOpen(true);
  };

  const openEditStaff = (s: HumanStaffMember) => {
    setStaffForm({ ...s, is_template: false });
    setStaffModalOpen(true);
  };

  const handleSaveStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await callAction(
      "upsert_staff",
      { staff: staffForm },
      staffForm.staff_id
        ? `Đã cập nhật hồ sơ nhân sự thật ${staffForm.full_name}.`
        : `Đã thêm nhân sự thật ${staffForm.full_name} vào sổ Kế toán.`
    );
    if (res?.ok) setStaffModalOpen(false);
  };

  const handleDeleteStaff = async (s: HumanStaffMember) => {
    if (!window.confirm(`Xóa nhân sự thật "${s.full_name}" (${s.employee_code}) khỏi danh sách?`)) return;
    await callAction("delete_staff", { staff_id: s.staff_id }, `Đã xóa ${s.full_name}.`);
  };

  const handleSaveEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEntry) return;
    const patch = editingEntryLockedPaid
      ? { note: editingEntry.note }
      : {
          actual_days: Number(editingEntry.actual_days),
          overtime_hours: Number(editingEntry.overtime_hours),
          output_units_completed: Number(editingEntry.output_units_completed),
          base_salary_vnd: Number(editingEntry.base_salary_vnd),
          allowance_vnd: Number(editingEntry.allowance_vnd),
          kpi_bonus_vnd: Number(editingEntry.kpi_bonus_vnd),
          extra_bonus_vnd: Number(editingEntry.extra_bonus_vnd),
          other_deductions_vnd: Number(editingEntry.other_deductions_vnd),
          insurance_enrolled: editingEntry.insurance_enrolled,
          insurance_base_salary_vnd: Number(editingEntry.insurance_base_salary_vnd),
          dependents_count: Number(editingEntry.dependents_count),
          status: editingEntry.status,
          note: editingEntry.note,
        };
    const res = await callAction(
      "update_entry",
      {
        entry_id: editingEntry.entry_id,
        patch,
      },
      editingEntryLockedPaid
        ? `Đã lưu ghi chú cho dòng lương đã chi trả ${editingEntry.full_name} (giữ nguyên số tiền đã chốt).`
        : `Đã tính lại lương, thưởng & BHXH cho ${editingEntry.full_name}.`
    );
    if (res?.ok) {
      setEditingEntry(null);
      setEditingEntryLockedPaid(false);
    }
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policyDraft) return;
    await callAction(
      "update_policy",
      { policy: policyDraft },
      "Đã lưu cấu hình BHXH · BHYT · BHTN · Thuế TNCN và tự tính lại các kỳ chưa chi trả."
    );
  };

  const staffList: HumanStaffMember[] = data?.staff || [];
  const entriesList: MonthlyPayrollEntry[] = data?.entries || [];
  const summary = data?.summary || {};
  const byDept: any[] = summary.by_department || [];
  const policy: PayrollPolicyConfig | null = data?.policy || null;

  const filteredStaff = useMemo(() => {
    if (deptFilter === "ALL") return staffList;
    return staffList.filter((s) => s.department_code === deptFilter);
  }, [staffList, deptFilter]);

  const filteredEntries = useMemo(() => {
    if (deptFilter === "ALL") return entriesList;
    return entriesList.filter((e) => e.department_code === deptFilter);
  }, [entriesList, deptFilter]);

  if (loading && !data) {
    return (
      <div className="card">
        <p className="muted">Đang tải phân hệ Kế toán · Tiền lương · Thưởng · Bảo hiểm (Nhân sự thật)...</p>
      </div>
    );
  }

  const empInsRate = policy
    ? (
        policy.employer_bhxh_pct +
        policy.employer_bhyt_pct +
        policy.employer_bhtn_pct +
        (policy.employer_union_fee_enabled ? policy.employer_union_fee_pct : 0)
      ).toFixed(1)
    : "21.5";
  const eeInsRate = policy
    ? (policy.employee_bhxh_pct + policy.employee_bhyt_pct + policy.employee_bhtn_pct).toFixed(1)
    : "10.5";

  return (
    <div className={styles.root}>
      {/* ARCHITECTURE DISTINCTION BANNER: AI BACK-OFFICE vs REAL HUMAN OPS */}
      <div className={styles.banner}>
        <div>
          <div className={styles.bannerTitle}>
            <Calculator size={17} color="#0071e3" />
            Kế Toán Tiền Lương · Thưởng · Bảo Hiểm (Khối Nhân Sự Thật)
          </div>
          <div className={styles.bannerSub}>
            Tách bạch rõ <b>Khối Văn Phòng Tự Hành (AI Agents)</b> với <b>Khối Nhân Sự Con Người Thực Thi Vật Lý</b>{" "}
            (<b>1. Đóng gói &amp; Kho vận</b> · <b>2. Ra rập &amp; May mẫu</b>). Tự tính BHXH/BHYT/BHTN (DN {empInsRate}% · NLĐ{" "}
            {eeInsRate}%), Thuế TNCN &amp; đẩy thẳng vào Lãi ròng thực (P&amp;L).
          </div>
        </div>
        <div className={styles.bannerBadges}>
          <span className={`pill ${data?.db_connected ? "pill-ok" : "pill-warn"}`}>
            {data?.db_connected ? "MySQL 8.4 + Sổ Kế toán LIVE" : "JSON Sổ Kế toán"}
          </span>
          <input
            type="month"
            className={styles.input}
            style={{ width: 150 }}
            value={period}
            onChange={(e) => e.target.value && setPeriod(e.target.value)}
            aria-label="Chọn kỳ lương"
          />
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => loadOverview(period)}>
            <RefreshCw size={13} /> Làm mới
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => openAddStaff("KHO_DONG_GOI")}>
            <UserPlus size={13} /> Thêm nhân sự thật
          </button>
        </div>
      </div>

      {/* TOP 4 ACCOUNTING KPI CARDS */}
      <div className="metric-grid" style={{ marginBottom: 0 }}>
        <div className="metric-card">
          <div className="metric-label">Nhân sự thật đang làm việc</div>
          <div className="metric-value">{summary.active_staff || 0} người</div>
          <div className="metric-sub">
            Đóng BHXH bắt buộc: <b>{summary.insured_staff || 0}</b> người · Tổng hồ sơ: {summary.total_staff || 0}
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Quỹ Lương + Thưởng Gross ({period})</div>
          <div className="metric-value" style={{ color: "var(--accent-blue)" }}>
            {fmtShortVnd(summary.total_gross_income_vnd)}
          </div>
          <div className="metric-sub">
            Thưởng KPI/sản lượng: <b>{fmtVnd(summary.total_bonus_vnd)}</b> · OT: {fmtVnd(summary.total_overtime_vnd)}
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-label">BHXH · BHYT · BHTN Công ty đóng ({empInsRate}%)</div>
          <div className="metric-value" style={{ color: "#b45309" }}>
            {fmtShortVnd(summary.total_employer_insurance_vnd)}
          </div>
          <div className="metric-sub">
            NLĐ đóng ({eeInsRate}%): {fmtVnd(summary.total_employee_insurance_vnd)} · TNCN: {fmtVnd(summary.total_pit_tax_vnd)}
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Tổng Chi Phí DN / Tháng (Trừ vào P&amp;L)</div>
          <div className="metric-value" style={{ color: "var(--signal-danger)" }}>
            {fmtShortVnd(summary.total_employer_cost_vnd)}
          </div>
          <div className="metric-sub">
            Thực lĩnh NV: <b>{fmtVnd(summary.total_net_take_home_vnd)}</b> · Bình quân:{" "}
            <b>{fmtVnd(summary.daily_human_labor_cost_vnd)}/ngày</b>
          </div>
        </div>
      </div>

      {/* SUB-NAVIGATION TABS */}
      <div className="segmented-wrap">
        <div className="segmented">
          <button
            type="button"
            className={`segmented-btn ${subTab === "overview" ? "active" : ""}`}
            onClick={() => setSubTab("overview")}
          >
            <Building2 size={14} /> Tổng quan 2 Bộ phận thật
          </button>
          <button
            type="button"
            className={`segmented-btn ${subTab === "payroll" ? "active" : ""}`}
            onClick={() => setSubTab("payroll")}
          >
            <FileSpreadsheet size={14} /> Bảng Lương · Thưởng · BH ({entriesList.length})
          </button>
          <button
            type="button"
            className={`segmented-btn ${subTab === "staff" ? "active" : ""}`}
            onClick={() => setSubTab("staff")}
          >
            <Users size={14} /> Hồ sơ Nhân sự thật ({staffList.length})
          </button>
          <button
            type="button"
            className={`segmented-btn ${subTab === "policy" ? "active" : ""}`}
            onClick={() => setSubTab("policy")}
          >
            <Settings size={14} /> Tỷ lệ BHXH &amp; Thuế TNCN
          </button>
        </div>
      </div>

      {/* ====================================================================
          SUB-TAB 1: OVERVIEW + 2 CORE HUMAN DEPARTMENTS
         ==================================================================== */}
      {subTab === "overview" && (
        <>
          <div className={styles.deptGrid}>
            {byDept.map((dep: any) => {
              const isKho = dep.department_code === "KHO_DONG_GOI";
              const isRap = dep.department_code === "RA_RAP_MAY_MAU";
              const meta = (data?.departments_meta || []).find((m: any) => m.code === dep.department_code);
              return (
                <div className={styles.deptCard} key={dep.department_code}>
                  <div className={styles.deptHeader}>
                    <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                      <div
                        className={`${styles.deptIconWrap} ${
                          isKho ? styles.deptIconKho : isRap ? styles.deptIconRap : styles.deptIconKhac
                        }`}
                      >
                        {isKho ? <Package size={17} /> : isRap ? <Scissors size={17} /> : <Users size={17} />}
                      </div>
                      <div>
                        <div className={styles.deptTitle}>{dep.department_name}</div>
                        <div className={styles.deptDesc}>{meta?.description || ""}</div>
                      </div>
                    </div>
                    <span className={`pill ${dep.active_staff_count > 0 ? "pill-ok" : ""}`}>
                      {dep.active_staff_count} người
                    </span>
                  </div>

                  <div className={styles.deptStatsRow}>
                    <div>
                      <div className={styles.deptStatLabel}>Lương + Thưởng</div>
                      <div className={styles.deptStatVal}>{fmtShortVnd(dep.gross_income_vnd)}</div>
                    </div>
                    <div>
                      <div className={styles.deptStatLabel}>BHXH DN ({empInsRate}%)</div>
                      <div className={styles.deptStatVal} style={{ color: "#b45309" }}>
                        {fmtShortVnd(dep.employer_insurance_vnd)}
                      </div>
                    </div>
                    <div>
                      <div className={styles.deptStatLabel}>Tổng chi / tháng</div>
                      <div className={styles.deptStatVal} style={{ color: "#0071e3" }}>
                        {fmtShortVnd(dep.total_employer_cost_vnd)}
                      </div>
                    </div>
                  </div>

                  <div className="row-head">
                    <span className="muted" style={{ fontSize: "0.75rem" }}>
                      Phân bổ ngày: <b>{fmtVnd(dep.daily_avg_cost_vnd)}/ngày</b>
                      {dep.output_units_total > 0 ? ` · ${dep.output_units_total} ${dep.output_metric_unit}` : ""}
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => openAddStaff(dep.department_code as HumanDeptCode)}
                    >
                      <Plus size={12} /> Thêm nhân sự
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {staffList.length === 0 ? (
            <div className="card">
              <div className={styles.emptyBox}>
                <div style={{ fontWeight: 700, fontSize: "0.94rem", color: "#1d1d1f" }}>
                  Sổ Kế toán Nhân sự thật đang sạch (0 bản ghi ảo — tuân thủ ERR-003)
                </div>
                <div className="muted" style={{ fontSize: "0.83rem", lineHeight: 1.55 }}>
                  Anh có thể tự bấm <b>+ Thêm nhân sự thật</b> để nhập từng người ở 2 bộ phận{" "}
                  <b>1. Đóng gói &amp; Kho vận</b> và <b>2. Ra rập &amp; May mẫu</b>, hoặc bấm nút bên dưới để nạp nhanh{" "}
                  <b>4 khung vị trí tham khảo</b> (đánh dấu rõ <code>[Mẫu vị trí]</code> để anh sửa lại tên &amp; mức lương thật).
                </div>
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => openAddStaff("KHO_DONG_GOI")}
                  >
                    <UserPlus size={13} /> Nhập nhân sự Đóng gói &amp; Kho vận
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => openAddStaff("RA_RAP_MAY_MAU")}
                  >
                    <Scissors size={13} /> Nhập nhân sự Ra rập &amp; May mẫu
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy === "seed_templates"}
                    onClick={() => callAction("seed_templates")}
                  >
                    <Sparkles size={13} /> Nạp 4 khung vị trí mẫu Minh Châu
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="card">
              <div className="card-head">
                <h2>Tình trạng kỳ lương tháng {period}</h2>
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy === "generate_payroll"}
                    onClick={async () => {
                      const res = await callAction(
                        "generate_payroll",
                        { period },
                        `Đã cập nhật bảng lương kỳ ${period}.`
                      );
                      if (res?.ok) setSubTab("payroll");
                    }}
                  >
                    <Calculator size={13} /> Lập / Cập nhật Bảng lương {period}
                  </button>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSubTab("payroll")}>
                    Mở Bảng lương chi tiết →
                  </button>
                </div>
              </div>
              <div className="muted" style={{ fontSize: "0.84rem", lineHeight: 1.6 }}>
                Hiện có <b>{entriesList.length}</b> dòng bảng lương đã chốt lập cho kỳ <code>{period}</code> (
                <b>{summary.approved_count || 0}</b> đã duyệt · <b>{summary.paid_count || 0}</b> đã chi trả). Tổng chi phí DN
                ước tính <b>{fmtVnd(summary.total_employer_cost_vnd)}/tháng</b> ({fmtVnd(summary.daily_human_labor_cost_vnd)}
                /ngày) đã được liên kết trực tiếp sang tab <b>Báo cáo &amp; P&amp;L → Chi phí hàng ngày</b>.
              </div>
            </div>
          )}
        </>
      )}

      {/* ====================================================================
          SUB-TAB 2: MONTHLY PAYROLL, BONUS & INSURANCE LEDGER
         ==================================================================== */}
      {subTab === "payroll" && (
        <div className="card">
          <div className={styles.toolbar}>
            <div className={styles.toolbarGroup}>
              <h2 style={{ margin: 0 }}>Bảng Lương · Thưởng · Bảo Hiểm kỳ {period}</h2>
              <select
                className={styles.select}
                style={{ width: 205 }}
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value as any)}
              >
                <option value="ALL">Tất cả bộ phận thật</option>
                <option value="KHO_DONG_GOI">1. Đóng gói &amp; Kho vận</option>
                <option value="RA_RAP_MAY_MAU">2. Ra rập &amp; May mẫu</option>
                <option value="KHAC">3. Bộ phận khác</option>
              </select>
            </div>
            <div className={styles.toolbarGroup}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy === "generate_payroll"}
                onClick={() =>
                  callAction("generate_payroll", { period }, `Đã lập bảng lương kỳ ${period} cho toàn bộ nhân sự thật đang làm việc.`)
                }
              >
                <Calculator size={13} /> Lập bảng lương {period}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={entriesList.length === 0 || busy === "bulk_status"}
                onClick={() =>
                  callAction("bulk_status", { period, status: "APPROVED" }, `Đã duyệt toàn bộ bảng lương kỳ ${period}.`)
                }
              >
                <BadgeCheck size={13} /> Duyệt kỳ lương
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={entriesList.length === 0 || busy === "bulk_status"}
                onClick={() =>
                  callAction("bulk_status", { period, status: "PAID" }, `Đã đánh dấu ĐÃ CHI TRẢ kỳ lương ${period}.`)
                }
              >
                <CheckCircle2 size={13} /> Đánh dấu đã chi
              </button>
              <a
                className="btn btn-secondary btn-sm"
                href={`/api/accounting/payroll/export?period=${encodeURIComponent(period)}`}
                style={{ textDecoration: "none" }}
              >
                <Download size={13} /> Tải Excel (.xlsx)
              </a>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={entriesList.length === 0 || busy === "save_excel_to_out"}
                onClick={() =>
                  callAction("save_excel_to_out", { period }, `Đã lưu bảng lương Excel kỳ ${period} vào Kho Kế toán (OUT).`)
                }
              >
                <FolderPlus size={13} /> Lưu kho OUT
              </button>
            </div>
          </div>

          {filteredEntries.length === 0 ? (
            <div className={styles.emptyBox}>
              <div style={{ fontWeight: 700, fontSize: "0.9rem" }}>Chưa có dòng lương nào trong kỳ {period}.</div>
              <div className="muted" style={{ fontSize: "0.82rem" }}>
                {staffList.length === 0
                  ? "Hãy thêm ít nhất 1 nhân sự thật (Đóng gói & Kho vận hoặc Ra rập & May mẫu), sau đó bấm 'Lập bảng lương'."
                  : `Hiện có ${summary.active_staff || 0} nhân sự thật đang làm việc. Bấm 'Lập bảng lương ${period}' để hệ thống tự tính Công · Thưởng · BHXH · Thuế TNCN.`}
              </div>
              <div className="btn-row">
                {staffList.length === 0 ? (
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => openAddStaff("KHO_DONG_GOI")}>
                    <UserPlus size={13} /> Thêm nhân sự thật
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() =>
                      callAction("generate_payroll", { period }, `Đã lập bảng lương kỳ ${period}.`)
                    }
                  >
                    <Calculator size={13} /> Lập bảng lương {period} ngay
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Nhân sự &amp; Bộ phận</th>
                    <th>Công / OT / SL</th>
                    <th>Lương + PC</th>
                    <th>Thưởng + OT</th>
                    <th>Gross</th>
                    <th>BH DN ({empInsRate}%)</th>
                    <th>BH NLĐ ({eeInsRate}%)</th>
                    <th>Thuế TNCN</th>
                    <th>Thực lĩnh NV</th>
                    <th>Tổng chi DN</th>
                    <th>Trạng thái</th>
                    <th>Sửa</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredEntries.map((e) => (
                    <tr key={e.entry_id}>
                      <td>
                        <b>{e.full_name}</b>{" "}
                        <code style={{ fontSize: "0.72rem" }}>{e.employee_code}</code>
                        <div className="muted" style={{ fontSize: "0.74rem", marginTop: 2 }}>
                          {deptBadgeLabel(e.department_code)} · {e.job_title}
                        </div>
                      </td>
                      <td style={{ whiteSpace: "nowrap", fontSize: "0.8rem" }}>
                        <b>
                          {e.actual_days}/{e.standard_days}
                        </b>{" "}
                        công
                        {e.overtime_hours > 0 && <div className="muted">OT: {e.overtime_hours}h</div>}
                        {e.output_units_completed > 0 && (
                          <div className="muted">
                            SL: {e.output_units_completed}{" "}
                            {e.department_code === "RA_RAP_MAY_MAU" ? "mẫu" : "đơn"}
                          </div>
                        )}
                      </td>
                      <td className={styles.mono}>{fmtVnd(e.prorated_base_salary_vnd + e.allowance_vnd)}</td>
                      <td className={styles.mono}>
                        {fmtVnd(e.kpi_bonus_vnd + e.extra_bonus_vnd + e.overtime_pay_vnd)}
                      </td>
                      <td className={styles.mono}>{fmtVnd(e.gross_income_vnd)}</td>
                      <td className={styles.mono} style={{ color: "#b45309" }}>
                        {e.insurance_enrolled ? fmtVnd(e.employer_insurance_total_vnd) : <span className="muted">0đ</span>}
                      </td>
                      <td className={styles.mono}>
                        {e.insurance_enrolled ? fmtVnd(e.employee_insurance_total_vnd) : <span className="muted">0đ</span>}
                      </td>
                      <td className={styles.mono}>{fmtVnd(e.pit_tax_vnd)}</td>
                      <td className={styles.mono} style={{ color: "var(--signal-ok)" }}>
                        {fmtVnd(e.net_take_home_vnd)}
                      </td>
                      <td className={styles.mono} style={{ color: "var(--accent-blue)" }}>
                        {fmtVnd(e.total_employer_cost_vnd)}
                      </td>
                      <td>{statusPill(e.status)}</td>
                      <td>
                        <div className="btn-row" style={{ flexWrap: "nowrap", gap: 4 }}>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            title="Chỉnh công, thưởng, BHXH"
                            onClick={() => {
                              setEditingEntry({ ...e });
                              setEditingEntryLockedPaid(e.status === "PAID");
                            }}
                          >
                            <Edit3 size={12} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={e.status === "PAID"}
                            title={
                              e.status === "PAID"
                                ? "Dòng lương đã ĐÃ CHI TRẢ (PAID) bị khóa xóa. Dùng bút toán đảo nếu cần điều chỉnh."
                                : "Xóa dòng lương"
                            }
                            style={e.status === "PAID" ? { opacity: 0.4, cursor: "not-allowed" } : undefined}
                            onClick={() =>
                              e.status !== "PAID" &&
                              window.confirm(`Xóa dòng bảng lương của ${e.full_name} kỳ ${e.period}?`) &&
                              callAction("delete_entry", { entry_id: e.entry_id }, "Đã xóa dòng lương.")
                            }
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {/* TOTALS FOOTER ROW */}
                  <tr style={{ background: "#f8fafc", fontWeight: 700 }}>
                    <td>
                      <b>TỔNG CỘNG ({filteredEntries.length} nhân sự)</b>
                    </td>
                    <td />
                    <td className={styles.mono}>
                      {fmtVnd(filteredEntries.reduce((a, x) => a + x.prorated_base_salary_vnd + x.allowance_vnd, 0))}
                    </td>
                    <td className={styles.mono}>
                      {fmtVnd(
                        filteredEntries.reduce((a, x) => a + x.kpi_bonus_vnd + x.extra_bonus_vnd + x.overtime_pay_vnd, 0)
                      )}
                    </td>
                    <td className={styles.mono}>
                      {fmtVnd(filteredEntries.reduce((a, x) => a + x.gross_income_vnd, 0))}
                    </td>
                    <td className={styles.mono} style={{ color: "#b45309" }}>
                      {fmtVnd(filteredEntries.reduce((a, x) => a + x.employer_insurance_total_vnd, 0))}
                    </td>
                    <td className={styles.mono}>
                      {fmtVnd(filteredEntries.reduce((a, x) => a + x.employee_insurance_total_vnd, 0))}
                    </td>
                    <td className={styles.mono}>{fmtVnd(filteredEntries.reduce((a, x) => a + x.pit_tax_vnd, 0))}</td>
                    <td className={styles.mono} style={{ color: "var(--signal-ok)" }}>
                      {fmtVnd(filteredEntries.reduce((a, x) => a + x.net_take_home_vnd, 0))}
                    </td>
                    <td className={styles.mono} style={{ color: "var(--accent-blue)" }}>
                      {fmtVnd(filteredEntries.reduce((a, x) => a + x.total_employer_cost_vnd, 0))}
                    </td>
                    <td colSpan={2} />
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          SUB-TAB 3: HUMAN STAFF DIRECTORY
         ==================================================================== */}
      {subTab === "staff" && (
        <div className="card">
          <div className={styles.toolbar}>
            <div className={styles.toolbarGroup}>
              <h2 style={{ margin: 0 }}>Danh Sách Nhân Sự Thật ({filteredStaff.length})</h2>
              {(
                [
                  ["ALL", "Tất cả"],
                  ["KHO_DONG_GOI", "1. Đóng gói & Kho vận"],
                  ["RA_RAP_MAY_MAU", "2. Ra rập & May mẫu"],
                  ["KHAC", "3. Khác"],
                ] as const
              ).map(([code, label]) => (
                <button
                  key={code}
                  type="button"
                  className={`btn btn-sm ${deptFilter === code ? "btn-active-blue" : "btn-secondary"}`}
                  onClick={() => setDeptFilter(code)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className={styles.toolbarGroup}>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => openAddStaff("KHO_DONG_GOI")}>
                <UserPlus size={13} /> Thêm nhân sự thật
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy === "seed_templates"}
                onClick={() => callAction("seed_templates")}
              >
                <Sparkles size={13} /> Nạp khung vị trí mẫu
              </button>
            </div>
          </div>

          {filteredStaff.length === 0 ? (
            <p className="muted">Chưa có nhân sự nào thuộc nhóm bộ lọc này.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Mã &amp; Họ tên</th>
                    <th>Bộ phận &amp; Vị trí</th>
                    <th>Lương cơ bản</th>
                    <th>Phụ cấp · Thưởng KPI</th>
                    <th>BHXH · BHYT · BHTN</th>
                    <th>Trạng thái</th>
                    <th>Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredStaff.map((s) => (
                    <tr key={s.staff_id}>
                      <td>
                        <b>{s.full_name}</b>{" "}
                        <code style={{ fontSize: "0.72rem" }}>{s.employee_code}</code>
                        {s.is_template && (
                          <span className="pill pill-warn" style={{ marginLeft: 6 }}>
                            Khung mẫu
                          </span>
                        )}
                        <div className="muted" style={{ fontSize: "0.74rem", marginTop: 2 }}>
                          {s.phone || "Chưa nhập SĐT"} · Vào làm: {s.start_date}
                        </div>
                      </td>
                      <td>
                        <span className="pill pill-blue">{deptBadgeLabel(s.department_code)}</span>
                        <div className="muted" style={{ fontSize: "0.76rem", marginTop: 3 }}>
                          {s.job_title}
                        </div>
                      </td>
                      <td className={styles.mono}>{fmtVnd(s.base_salary_vnd)}</td>
                      <td style={{ fontSize: "0.8rem" }}>
                        PC: <b>{fmtVnd(s.allowance_vnd)}</b>
                        <div className="muted">KPI mặc định: {fmtVnd(s.default_kpi_bonus_vnd)}</div>
                      </td>
                      <td style={{ fontSize: "0.8rem" }}>
                        {s.insurance_enrolled ? (
                          <>
                            <span className="pill pill-ok">Có đóng BH</span>
                            <div className="muted" style={{ marginTop: 2 }}>
                              Nền đóng: {fmtVnd(s.insurance_base_salary_vnd)}
                            </div>
                          </>
                        ) : (
                          <span className="pill">Không đóng BH</span>
                        )}
                      </td>
                      <td>
                        <span
                          className={`pill ${
                            s.status === "ACTIVE" ? "pill-ok" : s.status === "ON_LEAVE" ? "pill-warn" : "pill-danger"
                          }`}
                        >
                          {s.status === "ACTIVE" ? "Đang làm" : s.status === "ON_LEAVE" ? "Tạm nghỉ" : "Đã nghỉ"}
                        </span>
                      </td>
                      <td>
                        <div className="btn-row" style={{ flexWrap: "nowrap", gap: 5 }}>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => openEditStaff(s)}
                          >
                            <Edit3 size={12} /> Sửa
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={() => handleDeleteStaff(s)}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          SUB-TAB 4: STATUTORY INSURANCE & PIT TAX POLICY CONFIG
         ==================================================================== */}
      {subTab === "policy" && policyDraft && (
        <form onSubmit={handleSavePolicy} className="card" style={{ display: "grid", gap: 14 }}>
          <div className="card-head">
            <div>
              <h2>Cấu Hình Tỷ Lệ BHXH · BHYT · BHTN · Thuế TNCN (Chuẩn Việt Nam)</h2>
              <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>
                Lưu thay đổi sẽ tự tính lại toàn bộ bảng lương chưa đánh dấu Đã chi trả (PAID).
              </div>
            </div>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "update_policy"}>
              <Save size={13} /> Lưu cấu hình kế toán
            </button>
          </div>

          <div className={styles.policyGrid}>
            <div className={styles.policyBox}>
              <div className={styles.policyHeading}>
                <span>Phần Doanh Nghiệp Đóng</span>
                <span className="pill pill-warn">
                  Tổng:{" "}
                  {(
                    Number(policyDraft.employer_bhxh_pct) +
                    Number(policyDraft.employer_bhyt_pct) +
                    Number(policyDraft.employer_bhtn_pct) +
                    (policyDraft.employer_union_fee_enabled ? Number(policyDraft.employer_union_fee_pct) : 0)
                  ).toFixed(1)}
                  %
                </span>
              </div>
              <div className={styles.formGrid}>
                <label className={styles.formField}>
                  <span className={styles.formLabel}>BHXH DN (%)</span>
                  <input
                    type="number"
                    step="0.1"
                    className={styles.input}
                    value={policyDraft.employer_bhxh_pct}
                    onChange={(e) => setPolicyDraft({ ...policyDraft, employer_bhxh_pct: Number(e.target.value) })}
                  />
                </label>
                <label className={styles.formField}>
                  <span className={styles.formLabel}>BHYT DN (%)</span>
                  <input
                    type="number"
                    step="0.1"
                    className={styles.input}
                    value={policyDraft.employer_bhyt_pct}
                    onChange={(e) => setPolicyDraft({ ...policyDraft, employer_bhyt_pct: Number(e.target.value) })}
                  />
                </label>
                <label className={styles.formField}>
                  <span className={styles.formLabel}>BHTN DN (%)</span>
                  <input
                    type="number"
                    step="0.1"
                    className={styles.input}
                    value={policyDraft.employer_bhtn_pct}
                    onChange={(e) => setPolicyDraft({ ...policyDraft, employer_bhtn_pct: Number(e.target.value) })}
                  />
                </label>
                <label className={styles.formField}>
                  <span className={styles.formLabel}>Kinh phí Công đoàn (%)</span>
                  <input
                    type="number"
                    step="0.1"
                    className={styles.input}
                    value={policyDraft.employer_union_fee_pct}
                    onChange={(e) => setPolicyDraft({ ...policyDraft, employer_union_fee_pct: Number(e.target.value) })}
                  />
                </label>
              </div>
              <label className={styles.checkboxRow}>
                <input
                  type="checkbox"
                  checked={policyDraft.employer_union_fee_enabled}
                  onChange={(e) =>
                    setPolicyDraft({ ...policyDraft, employer_union_fee_enabled: e.target.checked })
                  }
                />
                Bật trích Kinh phí Công đoàn (2% quỹ lương đóng BHXH)
              </label>
            </div>

            <div className={styles.policyBox}>
              <div className={styles.policyHeading}>
                <span>Phần Người Lao Động Đóng &amp; Thuế TNCN</span>
                <span className="pill pill-blue">
                  NLĐ:{" "}
                  {(
                    Number(policyDraft.employee_bhxh_pct) +
                    Number(policyDraft.employee_bhyt_pct) +
                    Number(policyDraft.employee_bhtn_pct)
                  ).toFixed(1)}
                  %
                </span>
              </div>
              <div className={styles.formGrid}>
                <label className={styles.formField}>
                  <span className={styles.formLabel}>BHXH NLĐ (%)</span>
                  <input
                    type="number"
                    step="0.1"
                    className={styles.input}
                    value={policyDraft.employee_bhxh_pct}
                    onChange={(e) => setPolicyDraft({ ...policyDraft, employee_bhxh_pct: Number(e.target.value) })}
                  />
                </label>
                <label className={styles.formField}>
                  <span className={styles.formLabel}>BHYT NLĐ (%)</span>
                  <input
                    type="number"
                    step="0.1"
                    className={styles.input}
                    value={policyDraft.employee_bhyt_pct}
                    onChange={(e) => setPolicyDraft({ ...policyDraft, employee_bhyt_pct: Number(e.target.value) })}
                  />
                </label>
                <label className={styles.formField}>
                  <span className={styles.formLabel}>BHTN NLĐ (%)</span>
                  <input
                    type="number"
                    step="0.1"
                    className={styles.input}
                    value={policyDraft.employee_bhtn_pct}
                    onChange={(e) => setPolicyDraft({ ...policyDraft, employee_bhtn_pct: Number(e.target.value) })}
                  />
                </label>
                <label className={styles.formField}>
                  <span className={styles.formLabel}>Ngày công chuẩn / Hệ số OT</span>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                    <input
                      type="number"
                      className={styles.input}
                      value={policyDraft.standard_work_days}
                      onChange={(e) => setPolicyDraft({ ...policyDraft, standard_work_days: Number(e.target.value) })}
                    />
                    <input
                      type="number"
                      step="0.1"
                      className={styles.input}
                      value={policyDraft.overtime_multiplier}
                      onChange={(e) => setPolicyDraft({ ...policyDraft, overtime_multiplier: Number(e.target.value) })}
                    />
                  </div>
                </label>
                <label className={styles.formField}>
                  <span className={styles.formLabel}>Giảm trừ bản thân (VNĐ/tháng)</span>
                  <input
                    type="number"
                    step="100000"
                    className={styles.input}
                    value={policyDraft.pit_personal_deduction_vnd}
                    onChange={(e) =>
                      setPolicyDraft({ ...policyDraft, pit_personal_deduction_vnd: Number(e.target.value) })
                    }
                  />
                </label>
                <label className={styles.formField}>
                  <span className={styles.formLabel}>Giảm trừ người phụ thuộc (VNĐ)</span>
                  <input
                    type="number"
                    step="100000"
                    className={styles.input}
                    value={policyDraft.pit_dependent_deduction_vnd}
                    onChange={(e) =>
                      setPolicyDraft({ ...policyDraft, pit_dependent_deduction_vnd: Number(e.target.value) })
                    }
                  />
                </label>
              </div>
            </div>
          </div>
        </form>
      )}

      {/* ====================================================================
          MODAL 1: ADD / EDIT HUMAN STAFF MEMBER
         ==================================================================== */}
      {staffModalOpen && (
        <div className={styles.modalBackdrop} onClick={() => setStaffModalOpen(false)}>
          <form
            className={styles.modalPanel}
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSaveStaff}
          >
            <div className={styles.modalHead}>
              <div className={styles.modalTitle}>
                {staffForm.staff_id ? `Cập nhật Nhân sự thật (${staffForm.employee_code})` : "Thêm Nhân sự thật mới"}
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setStaffModalOpen(false)}>
                <X size={14} />
              </button>
            </div>

            <div className={styles.formGrid}>
              <label className={styles.formField}>
                <span className={styles.formLabel}>Họ và Tên *</span>
                <input
                  required
                  className={styles.input}
                  placeholder="Ví dụ: Nguyễn Thị Hoa"
                  value={staffForm.full_name || ""}
                  onChange={(e) => setStaffForm({ ...staffForm, full_name: e.target.value })}
                />
              </label>

              <label className={styles.formField}>
                <span className={styles.formLabel}>Bộ phận vận hành thật *</span>
                <select
                  className={styles.select}
                  value={staffForm.department_code || "KHO_DONG_GOI"}
                  onChange={(e) => setStaffForm({ ...staffForm, department_code: e.target.value as HumanDeptCode })}
                >
                  <option value="KHO_DONG_GOI">1. Đóng gói &amp; Kho vận</option>
                  <option value="RA_RAP_MAY_MAU">2. Ra rập &amp; May mẫu</option>
                  <option value="KHAC">3. Bộ phận Nhân sự thật khác</option>
                </select>
              </label>

              <label className={styles.formField}>
                <span className={styles.formLabel}>Vị trí công việc *</span>
                <input
                  required
                  className={styles.input}
                  placeholder="VD: Kỹ thuật ra rập / Nhân viên đóng gói"
                  value={staffForm.job_title || ""}
                  onChange={(e) => setStaffForm({ ...staffForm, job_title: e.target.value })}
                />
              </label>

              <label className={styles.formField}>
                <span className={styles.formLabel}>Hình thức &amp; Trạng thái</span>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                  <select
                    className={styles.select}
                    value={staffForm.contract_type || "FULL_TIME"}
                    onChange={(e) => setStaffForm({ ...staffForm, contract_type: e.target.value as any })}
                  >
                    <option value="FULL_TIME">Toàn thời gian</option>
                    <option value="PART_TIME">Bán thời gian</option>
                    <option value="PIECE_RATE">Khoán sản phẩm</option>
                  </select>
                  <select
                    className={styles.select}
                    value={staffForm.status || "ACTIVE"}
                    onChange={(e) => setStaffForm({ ...staffForm, status: e.target.value as any })}
                  >
                    <option value="ACTIVE">Đang làm</option>
                    <option value="ON_LEAVE">Tạm nghỉ</option>
                    <option value="RESIGNED">Đã nghỉ</option>
                  </select>
                </div>
              </label>

              <label className={styles.formField}>
                <span className={styles.formLabel}>Lương cơ bản (VNĐ/tháng)</span>
                <input
                  type="number"
                  min={0}
                  step={100000}
                  className={styles.input}
                  value={staffForm.base_salary_vnd ?? 0}
                  onChange={(e) => setStaffForm({ ...staffForm, base_salary_vnd: Number(e.target.value) })}
                />
              </label>

              <label className={styles.formField}>
                <span className={styles.formLabel}>Phụ cấp ăn trưa / đi lại (VNĐ)</span>
                <input
                  type="number"
                  min={0}
                  step={50000}
                  className={styles.input}
                  value={staffForm.allowance_vnd ?? 0}
                  onChange={(e) => setStaffForm({ ...staffForm, allowance_vnd: Number(e.target.value) })}
                />
              </label>

              <label className={styles.formField}>
                <span className={styles.formLabel}>Thưởng KPI / Sản lượng mặc định (VNĐ)</span>
                <input
                  type="number"
                  min={0}
                  step={100000}
                  className={styles.input}
                  value={staffForm.default_kpi_bonus_vnd ?? 0}
                  onChange={(e) => setStaffForm({ ...staffForm, default_kpi_bonus_vnd: Number(e.target.value) })}
                />
              </label>

              <label className={styles.formField}>
                <span className={styles.formLabel}>Số người phụ thuộc (giảm trừ TNCN)</span>
                <input
                  type="number"
                  min={0}
                  max={10}
                  className={styles.input}
                  value={staffForm.dependents_count ?? 0}
                  onChange={(e) => setStaffForm({ ...staffForm, dependents_count: Number(e.target.value) })}
                />
              </label>

              <div className={`${styles.formField} ${styles.formFieldFull}`}>
                <label className={styles.checkboxRow}>
                  <input
                    type="checkbox"
                    checked={staffForm.insurance_enrolled !== false}
                    onChange={(e) => setStaffForm({ ...staffForm, insurance_enrolled: e.target.checked })}
                  />
                  Tham gia đóng BHXH · BHYT · BHTN bắt buộc (DN {empInsRate}% · NLĐ {eeInsRate}%)
                </label>
              </div>

              {staffForm.insurance_enrolled !== false && (
                <label className={styles.formField}>
                  <span className={styles.formLabel}>Mức lương đóng BHXH (VNĐ)</span>
                  <input
                    type="number"
                    min={0}
                    step={100000}
                    className={styles.input}
                    value={staffForm.insurance_base_salary_vnd ?? 0}
                    onChange={(e) =>
                      setStaffForm({ ...staffForm, insurance_base_salary_vnd: Number(e.target.value) })
                    }
                  />
                </label>
              )}

              <label className={styles.formField}>
                <span className={styles.formLabel}>SĐT liên hệ</span>
                <input
                  className={styles.input}
                  placeholder="09xx..."
                  value={staffForm.phone || ""}
                  onChange={(e) => setStaffForm({ ...staffForm, phone: e.target.value })}
                />
              </label>

              <label className={styles.formField}>
                <span className={styles.formLabel}>Tài khoản Ngân hàng nhận lương</span>
                <input
                  className={styles.input}
                  placeholder="VCB / Techcombank · STK"
                  value={staffForm.bank_info || ""}
                  onChange={(e) => setStaffForm({ ...staffForm, bank_info: e.target.value })}
                />
              </label>

              <label className={styles.formField}>
                <span className={styles.formLabel}>Ngày vào làm</span>
                <input
                  type="date"
                  className={styles.input}
                  value={staffForm.start_date || ""}
                  onChange={(e) => setStaffForm({ ...staffForm, start_date: e.target.value })}
                />
              </label>

              <label className={`${styles.formField} ${styles.formFieldFull}`}>
                <span className={styles.formLabel}>Ghi chú hợp đồng / định mức thưởng</span>
                <input
                  className={styles.input}
                  value={staffForm.notes || ""}
                  onChange={(e) => setStaffForm({ ...staffForm, notes: e.target.value })}
                />
              </label>
            </div>

            <div className="btn-row" style={{ justifyContent: "flex-end" }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setStaffModalOpen(false)}>
                Hủy
              </button>
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "upsert_staff"}>
                <Save size={13} /> Lưu hồ sơ nhân sự thật
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ====================================================================
          MODAL 2: EDIT PAYROLL ENTRY (DAYS / OT / UNITS / BONUS / INSURANCE)
         ==================================================================== */}
      {editingEntry && (
        <div className={styles.modalBackdrop} onClick={() => setEditingEntry(null)}>
          <form
            className={styles.modalPanel}
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSaveEntry}
          >
            <div className={styles.modalHead}>
              <div className={styles.modalTitle}>
                Chấm công · Thưởng · BHXH — {editingEntry.full_name} ({editingEntry.period})
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditingEntry(null)}>
                <X size={14} />
              </button>
            </div>

            {editingEntryLockedPaid && (
              <div
                style={{
                  border: "1px solid #f59e0b",
                  background: "#fffbeb",
                  color: "#92400e",
                  borderRadius: 10,
                  padding: "8px 12px",
                  fontSize: "0.8rem",
                }}
              >
                <b>Dòng lương đã ĐÃ CHI TRẢ (PAID):</b> Toàn bộ số tiền, công, BHXH và ngày chi (
                <code>{editingEntry.paid_at || "đã chốt"}</code>) đã khóa bất biến. Chỉ được phép cập nhật{" "}
                <b>Ghi chú kỳ lương</b>.
              </div>
            )}

            <div className={styles.formGrid}>
              <label className={styles.formField}>
                <span className={styles.formLabel}>Ngày công thực tế (Chuẩn {editingEntry.standard_days})</span>
                <input
                  type="number"
                  step="0.5"
                  min={0}
                  max={31}
                  disabled={editingEntryLockedPaid}
                  className={styles.input}
                  value={editingEntry.actual_days}
                  onChange={(e) => setEditingEntry({ ...editingEntry, actual_days: Number(e.target.value) })}
                />
              </label>
              <label className={styles.formField}>
                <span className={styles.formLabel}>Số giờ tăng ca (OT)</span>
                <input
                  type="number"
                  step="0.5"
                  min={0}
                  disabled={editingEntryLockedPaid}
                  className={styles.input}
                  value={editingEntry.overtime_hours}
                  onChange={(e) => setEditingEntry({ ...editingEntry, overtime_hours: Number(e.target.value) })}
                />
              </label>
              <label className={styles.formField}>
                <span className={styles.formLabel}>
                  Sản lượng hoàn thành ({editingEntry.department_code === "RA_RAP_MAY_MAU" ? "Số bộ rập / mẫu" : "Số đơn đóng gói"})
                </span>
                <input
                  type="number"
                  min={0}
                  disabled={editingEntryLockedPaid}
                  className={styles.input}
                  value={editingEntry.output_units_completed}
                  onChange={(e) =>
                    setEditingEntry({ ...editingEntry, output_units_completed: Number(e.target.value) })
                  }
                />
              </label>
              <label className={styles.formField}>
                <span className={styles.formLabel}>Trạng thái chi trả</span>
                <select
                  disabled={editingEntryLockedPaid}
                  className={styles.select}
                  value={editingEntry.status}
                  onChange={(e) => setEditingEntry({ ...editingEntry, status: e.target.value as PayrollStatus })}
                >
                  <option value="DRAFT">Bản nháp</option>
                  <option value="PENDING_APPROVAL">Chờ duyệt</option>
                  <option value="APPROVED">Chủ tịch đã duyệt</option>
                  <option value="PAID">Đã chi trả</option>
                </select>
              </label>
              <label className={styles.formField}>
                <span className={styles.formLabel}>Thưởng KPI / Sản lượng (VNĐ)</span>
                <input
                  type="number"
                  min={0}
                  step={50000}
                  disabled={editingEntryLockedPaid}
                  className={styles.input}
                  value={editingEntry.kpi_bonus_vnd}
                  onChange={(e) => setEditingEntry({ ...editingEntry, kpi_bonus_vnd: Number(e.target.value) })}
                />
              </label>
              <label className={styles.formField}>
                <span className={styles.formLabel}>Thưởng nóng / Thưởng Lễ Tết (VNĐ)</span>
                <input
                  type="number"
                  min={0}
                  step={50000}
                  disabled={editingEntryLockedPaid}
                  className={styles.input}
                  value={editingEntry.extra_bonus_vnd}
                  onChange={(e) => setEditingEntry({ ...editingEntry, extra_bonus_vnd: Number(e.target.value) })}
                />
              </label>
              <label className={styles.formField}>
                <span className={styles.formLabel}>Khấu trừ / Tạm ứng (VNĐ)</span>
                <input
                  type="number"
                  min={0}
                  step={50000}
                  disabled={editingEntryLockedPaid}
                  className={styles.input}
                  value={editingEntry.other_deductions_vnd}
                  onChange={(e) =>
                    setEditingEntry({ ...editingEntry, other_deductions_vnd: Number(e.target.value) })
                  }
                />
              </label>
              <label className={styles.formField}>
                <span className={styles.formLabel}>Mức lương đóng BHXH (VNĐ)</span>
                <input
                  type="number"
                  min={0}
                  step={100000}
                  disabled={editingEntryLockedPaid}
                  className={styles.input}
                  value={editingEntry.insurance_base_salary_vnd}
                  onChange={(e) =>
                    setEditingEntry({ ...editingEntry, insurance_base_salary_vnd: Number(e.target.value) })
                  }
                />
              </label>
              <div className={`${styles.formField} ${styles.formFieldFull}`}>
                <label className={styles.checkboxRow}>
                  <input
                    type="checkbox"
                    disabled={editingEntryLockedPaid}
                    checked={editingEntry.insurance_enrolled}
                    onChange={(e) => setEditingEntry({ ...editingEntry, insurance_enrolled: e.target.checked })}
                  />
                  Trích đóng BHXH · BHYT · BHTN trong kỳ này
                </label>
              </div>
              <label className={`${styles.formField} ${styles.formFieldFull}`}>
                <span className={styles.formLabel}>Ghi chú kỳ lương</span>
                <input
                  className={styles.input}
                  value={editingEntry.note || ""}
                  onChange={(e) => setEditingEntry({ ...editingEntry, note: e.target.value })}
                />
              </label>
            </div>

            <div className="btn-row" style={{ justifyContent: "flex-end" }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditingEntry(null)}>
                Hủy
              </button>
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "update_entry"}>
                <Save size={13} /> Tính lại &amp; Lưu dòng lương
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
