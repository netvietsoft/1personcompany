import fs from "fs";
import path from "path";
import crypto from "crypto";
import {
  appendActivityLog,
  getCompanyConfig,
  getGroupRoot,
  readJsonSafe,
  writeJsonSafe,
} from "./corp-service";
import { getPool, probeMySql } from "./db";
import { buildCompliantFileName, withPostTaskLogLockSync } from "./rules-service";
import { ensureStructuredBusinessDataDirs, getDepartmentDataSlug } from "./business-data-service";
import { buildXlsxBuffer } from "./office-export";

export type HumanDeptCode = "KHO_DONG_GOI" | "RA_RAP_MAY_MAU" | "KHAC";
export type HumanContractType = "FULL_TIME" | "PART_TIME" | "PIECE_RATE";
export type HumanStaffStatus = "ACTIVE" | "ON_LEAVE" | "RESIGNED";
export type PayrollStatus = "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "PAID";

export interface HumanDepartmentDef {
  code: HumanDeptCode;
  order: number;
  name: string;
  short_name: string;
  description: string;
  output_metric_label: string;
  output_metric_unit: string;
}

export const HUMAN_DEPARTMENTS: HumanDepartmentDef[] = [
  {
    code: "KHO_DONG_GOI",
    order: 1,
    name: "1. Đóng gói & Kho vận",
    short_name: "Đóng gói · Kho vận",
    description:
      "Nhân sự thật trực tiếp nhập kho từ xưởng, phân loại size S/M/L/XL, kiểm lỗi chỉ/khuy, đóng gói đơn hàng chuẩn thương hiệu, bàn giao Viettel Post và kiểm nhận hàng hoàn.",
    output_metric_label: "Đơn đóng gói đạt chuẩn",
    output_metric_unit: "đơn",
  },
  {
    code: "RA_RAP_MAY_MAU",
    order: 2,
    name: "2. Ra rập & May mẫu",
    short_name: "Ra rập · May mẫu",
    description:
      "Nhân sự thật trực tiếp dựng rập kỹ thuật, nhảy size S–XXL, giác sơ đồ vải, cắt vải mẫu, may hoàn thiện mẫu đầu tiên và chỉnh sửa form theo phản hồi thực tế.",
    output_metric_label: "Bộ rập / mẫu duyệt form",
    output_metric_unit: "mẫu",
  },
  {
    code: "KHAC",
    order: 3,
    name: "3. Bộ phận Nhân sự thật khác",
    short_name: "Vận hành khác",
    description: "Các vị trí con người bổ sung (Thu mua vải/phụ kiện, Kiểm QC tại xưởng, Showroom/Tư vấn trực tiếp...).",
    output_metric_label: "Hạng mục hoàn thành",
    output_metric_unit: "mục",
  },
];

export interface PayrollPolicyConfig {
  standard_work_days: number; // default 26
  overtime_multiplier: number; // default 1.5
  employer_bhxh_pct: number; // 17.5
  employer_bhyt_pct: number; // 3.0
  employer_bhtn_pct: number; // 1.0
  employer_union_fee_enabled: boolean; // default false
  employer_union_fee_pct: number; // 2.0
  employee_bhxh_pct: number; // 8.0
  employee_bhyt_pct: number; // 1.5
  employee_bhtn_pct: number; // 1.0
  pit_personal_deduction_vnd: number; // 11,000,000
  pit_dependent_deduction_vnd: number; // 4,400,000
}

export const DEFAULT_PAYROLL_POLICY: PayrollPolicyConfig = {
  standard_work_days: 26,
  overtime_multiplier: 1.5,
  employer_bhxh_pct: 17.5,
  employer_bhyt_pct: 3.0,
  employer_bhtn_pct: 1.0,
  employer_union_fee_enabled: false,
  employer_union_fee_pct: 2.0,
  employee_bhxh_pct: 8.0,
  employee_bhyt_pct: 1.5,
  employee_bhtn_pct: 1.0,
  pit_personal_deduction_vnd: 11_000_000,
  pit_dependent_deduction_vnd: 4_400_000,
};

export interface HumanStaffMember {
  staff_id: string;
  employee_code: string; // e.g. NV-TH-001
  full_name: string;
  department_code: HumanDeptCode;
  job_title: string;
  contract_type: HumanContractType;
  status: HumanStaffStatus;
  phone: string;
  start_date: string; // YYYY-MM-DD
  base_salary_vnd: number;
  allowance_vnd: number; // Ăn trưa, xăng xe, chuyên cần, trách nhiệm
  insurance_enrolled: boolean;
  insurance_base_salary_vnd: number; // Mức lương đóng BHXH
  dependents_count: number; // Số người phụ thuộc (giảm trừ TNCN)
  default_kpi_bonus_vnd: number; // Thưởng KPI / năng suất mặc định tháng
  bank_info: string;
  notes: string;
  is_template?: boolean;
  created_at: string;
  updated_at: string;
}

export interface MonthlyPayrollEntry {
  entry_id: string;
  period: string; // YYYY-MM
  staff_id: string;
  employee_code: string;
  full_name: string;
  department_code: HumanDeptCode;
  job_title: string;
  contract_type: HumanContractType;
  standard_days: number;
  actual_days: number;
  overtime_hours: number;
  output_units_completed: number; // Số đơn đóng gói HOẶC số mẫu/rập
  base_salary_vnd: number;
  prorated_base_salary_vnd: number;
  allowance_vnd: number;
  overtime_pay_vnd: number;
  kpi_bonus_vnd: number; // Thưởng năng suất / sản lượng / KPI
  extra_bonus_vnd: number; // Thưởng nóng / lễ tết / tháng 13
  other_deductions_vnd: number; // Tạm ứng / phạt lỗi
  gross_income_vnd: number; // Tổng thu nhập trước BH & thuế
  insurance_enrolled: boolean;
  insurance_base_salary_vnd: number;
  // Bảo hiểm Doanh Nghiệp đóng (Chi phí Công ty)
  employer_bhxh_vnd: number;
  employer_bhyt_vnd: number;
  employer_bhtn_vnd: number;
  employer_union_vnd: number;
  employer_insurance_total_vnd: number;
  // Bảo hiểm Người Lao Động đóng (Khấu trừ lương)
  employee_bhxh_vnd: number;
  employee_bhyt_vnd: number;
  employee_bhtn_vnd: number;
  employee_insurance_total_vnd: number;
  // Thuế TNCN & Thực lĩnh & Tổng chi DN
  dependents_count: number;
  taxable_income_vnd: number;
  pit_tax_vnd: number;
  net_take_home_vnd: number; // Thực lĩnh chuyển khoản cho NV
  total_employer_cost_vnd: number; // Tổng chi phí Kế toán DN (Gross + BH DN đóng)
  status: PayrollStatus;
  paid_at?: string;
  note: string;
  policy_snapshot?: PayrollPolicyConfig;
  updated_at: string;
}

export interface PayrollAdjustmentRecord {
  adjustment_id: string;
  source_entry_id: string;
  adjustment_type: "CORRECTION" | "REVERSAL";
  period: string;
  apply_period: string;
  staff_id: string;
  employee_code: string;
  full_name: string;
  delta_vnd: number;
  reason: string;
  actor: string;
  settlement_status: "PENDING" | "SETTLED";
  settled_at?: string;
  created_at: string;
}

export interface HumanPayrollStore {
  schema_version: string;
  updated_at: string;
  ledger_revision?: number;
  next_employee_seq?: number;
  policy: PayrollPolicyConfig;
  staff: HumanStaffMember[];
  payroll_entries: MonthlyPayrollEntry[];
  adjustments?: PayrollAdjustmentRecord[];
}

export interface DepartmentPayrollSummary {
  department_code: HumanDeptCode;
  department_name: string;
  short_name: string;
  active_staff_count: number;
  payroll_entries_count: number;
  gross_income_vnd: number;
  bonus_total_vnd: number;
  employer_insurance_vnd: number;
  employee_insurance_vnd: number;
  pit_tax_vnd: number;
  net_take_home_vnd: number;
  total_employer_cost_vnd: number;
  daily_avg_cost_vnd: number;
  output_units_total: number;
  output_metric_unit: string;
}

export interface HumanPayrollOverview {
  period: string;
  available_periods: string[];
  db_connected: boolean;
  db_mode: "MYSQL_LIVE" | "JSON_FALLBACK";
  company_name: string;
  policy: PayrollPolicyConfig;
  departments_meta: HumanDepartmentDef[];
  staff: HumanStaffMember[];
  entries: MonthlyPayrollEntry[];
  adjustments: PayrollAdjustmentRecord[];
  summary: {
    total_staff: number;
    active_staff: number;
    insured_staff: number;
    entries_count: number;
    paid_count: number;
    approved_count: number;
    total_base_and_allowance_vnd: number;
    total_bonus_vnd: number;
    total_overtime_vnd: number;
    total_gross_income_vnd: number;
    total_employer_insurance_vnd: number;
    total_employee_insurance_vnd: number;
    total_pit_tax_vnd: number;
    total_net_take_home_vnd: number;
    total_employer_cost_vnd: number;
    pending_adjustments_total_vnd: number;
    net_payable_with_adjustments_vnd: number;
    daily_human_labor_cost_vnd: number; // Chia 30 ngày cho đối soát P&L hàng ngày
    by_department: DepartmentPayrollSummary[];
  };
}

function nowVnDate(): Date {
  return new Date(Date.now() + 7 * 60 * 60 * 1000);
}

function nowStr(): string {
  const vn = nowVnDate();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${p(vn.getUTCMonth() + 1)}-${p(vn.getUTCDate())} ${p(vn.getUTCHours())}:${p(vn.getUTCMinutes())}:${p(vn.getUTCSeconds())}`;
}

export function currentPeriodStr(): string {
  const vn = nowVnDate();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${p(vn.getUTCMonth() + 1)}`;
}

function todayYmd(): string {
  const vn = nowVnDate();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${p(vn.getUTCMonth() + 1)}-${p(vn.getUTCDate())}`;
}

function safeNum(v: unknown, fallback = 0, min = 0, max = 500_000_000): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function safeStr(v: unknown, maxLen = 160): string {
  if (typeof v !== "string") return "";
  return v
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function normalizeDeptCode(v: unknown): HumanDeptCode {
  if (v === "KHO_DONG_GOI" || v === "RA_RAP_MAY_MAU" || v === "KHAC") return v;
  return "KHO_DONG_GOI";
}

function normalizePeriod(v?: string): string {
  const s = (v || "").trim();
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) return s;
  return currentPeriodStr();
}

function getLedgerPath(): string {
  const root = getGroupRoot();
  const financeDir = path.join(root, "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG TÀI CHÍNH - KẾ TOÁN", "SAN-PHAM");
  fs.mkdirSync(financeDir, { recursive: true });
  return path.join(financeDir, "HUMAN_PAYROLL_LEDGER.json");
}

function buildImmutableEntryId(period: string, staffId: string, existingIds: Set<string>): string {
  const cleanPeriod = period.replace(/[^0-9]/g, "");
  const cleanStaff = staffId.replace(/[^A-Za-z0-9-]/g, "");
  let candidate = `PAY-${cleanPeriod}-${cleanStaff}`;
  if (!existingIds.has(candidate)) return candidate;
  for (let i = 0; i < 20; i++) {
    candidate = `PAY-${cleanPeriod}-${cleanStaff}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `PAY-${cleanPeriod}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

function nextPeriodStr(periodInput: string): string {
  const norm = normalizePeriod(periodInput);
  const [yStr, mStr] = norm.split("-");
  let y = parseInt(yStr, 10);
  let m = parseInt(mStr, 10) + 1;
  if (m > 12) {
    m = 1;
    y += 1;
  }
  return `${y}-${String(m).padStart(2, "0")}`;
}

function readLedger(): HumanPayrollStore {
  const raw = readJsonSafe<Partial<HumanPayrollStore>>(getLedgerPath(), {});
  const staff = Array.isArray(raw.staff) ? raw.staff : [];
  const rawEntries = Array.isArray(raw.payroll_entries) ? raw.payroll_entries : [];

  // BGS BanDev1609 P1-01: Repair any legacy duplicate `entry_id` rows automatically on read
  // and preserve monotonic `next_employee_seq` across BOTH staff AND historical payroll entries!
  const seenIds = new Set<string>();
  let repaired = false;
  const payrollEntries = rawEntries.map((e) => {
    if (!e.entry_id || seenIds.has(e.entry_id)) {
      repaired = true;
      const newId = buildImmutableEntryId(e.period || currentPeriodStr(), e.staff_id || "LEGACY", seenIds);
      seenIds.add(newId);
      return { ...e, entry_id: newId };
    }
    seenIds.add(e.entry_id);
    return e;
  });

  let maxSeq = Number(raw.next_employee_seq || 0);
  for (const s of staff) {
    const m = (s.employee_code || "").match(/NV-TH-(\d+)/i);
    if (m) maxSeq = Math.max(maxSeq, parseInt(m[1], 10));
  }
  for (const e of payrollEntries) {
    const m = (e.employee_code || "").match(/NV-TH-(\d+)/i);
    if (m) maxSeq = Math.max(maxSeq, parseInt(m[1], 10));
  }

  const normalizedAdjustments: PayrollAdjustmentRecord[] = Array.isArray(raw.adjustments)
    ? raw.adjustments.map((a: any) => ({
        ...a,
        adjustment_type: a.adjustment_type === "REVERSAL" ? "REVERSAL" : "CORRECTION",
        apply_period: normalizePeriod(a.apply_period || nextPeriodStr(a.period || currentPeriodStr())),
        settlement_status: a.settlement_status === "SETTLED" ? "SETTLED" : "PENDING",
      }))
    : [];

  const store: HumanPayrollStore = {
    schema_version: "1.2.0",
    updated_at: raw.updated_at || nowStr(),
    ledger_revision: Math.max(0, Math.round(Number(raw.ledger_revision || 0))),
    next_employee_seq: maxSeq,
    policy: { ...DEFAULT_PAYROLL_POLICY, ...(raw.policy || {}) },
    staff,
    payroll_entries: payrollEntries,
    adjustments: normalizedAdjustments,
  };
  if (repaired) {
    try {
      writeJsonSafe(getLedgerPath(), store);
    } catch {}
  }
  return store;
}

function writeLedger(store: HumanPayrollStore): void {
  const ledgerPath = getLedgerPath();
  withPostTaskLogLockSync(ledgerPath, () => {
    const latestOnDisk = readJsonSafe<Partial<HumanPayrollStore>>(ledgerPath, {});
    const diskRev = Math.max(0, Math.round(Number(latestOnDisk?.ledger_revision || 0)));
    const memRev = Math.max(0, Math.round(Number(store.ledger_revision || 0)));
    store.ledger_revision = Math.max(diskRev, memRev) + 1;
    store.updated_at = nowStr();
    writeJsonSafe(ledgerPath, store);
  });
}

/**
 * Vietnam 7-bracket progressive Personal Income Tax (Thuế TNCN) calculator (monthly VND).
 */
export function calculateVietnamMonthlyPit(taxableIncomeVnd: number): number {
  const t = Math.max(0, Math.round(taxableIncomeVnd));
  if (t <= 0) return 0;
  const brackets: Array<[number, number]> = [
    [5_000_000, 0.05],
    [5_000_000, 0.1],
    [8_000_000, 0.15],
    [14_000_000, 0.2],
    [20_000_000, 0.25],
    [28_000_000, 0.3],
    [Infinity, 0.35],
  ];
  let remaining = t;
  let tax = 0;
  for (const [span, rate] of brackets) {
    if (remaining <= 0) break;
    const chunk = Math.min(remaining, span);
    tax += chunk * rate;
    remaining -= chunk;
  }
  return Math.round(tax);
}

/**
 * Recomputes all statutory insurance, overtime, PIT, Net Take-Home, and Total Employer Cost
 * deterministically from inputs + policy.
 */
export function computePayrollEntry(
  input: {
    entry_id: string;
    period: string;
    staff_id: string;
    employee_code: string;
    full_name: string;
    department_code: HumanDeptCode;
    job_title: string;
    contract_type: HumanContractType;
    standard_days: number;
    actual_days: number;
    overtime_hours: number;
    output_units_completed: number;
    base_salary_vnd: number;
    allowance_vnd: number;
    kpi_bonus_vnd: number;
    extra_bonus_vnd: number;
    other_deductions_vnd: number;
    insurance_enrolled: boolean;
    insurance_base_salary_vnd: number;
    dependents_count: number;
    status: PayrollStatus;
    paid_at?: string;
    note: string;
  },
  policy: PayrollPolicyConfig
): MonthlyPayrollEntry {
  const stdDays = Math.max(1, safeNum(input.standard_days, policy.standard_work_days, 1, 31));
  const actDays = safeNum(input.actual_days, stdDays, 0, 31);
  const otHours = safeNum(input.overtime_hours, 0, 0, 200);
  const baseSal = Math.round(safeNum(input.base_salary_vnd, 0));
  const allowance = Math.round(safeNum(input.allowance_vnd, 0));
  const kpiBonus = Math.round(safeNum(input.kpi_bonus_vnd, 0));
  const extraBonus = Math.round(safeNum(input.extra_bonus_vnd, 0));
  const otherDed = Math.round(safeNum(input.other_deductions_vnd, 0));

  const proratedBase = Math.round((baseSal * actDays) / stdDays);
  const hourlyRate = baseSal / (stdDays * 8);
  const otPay = Math.round(otHours * hourlyRate * (policy.overtime_multiplier || 1.5));

  const grossIncome = Math.max(0, proratedBase + allowance + otPay + kpiBonus + extraBonus);

  const insBase = input.insurance_enrolled
    ? Math.round(safeNum(input.insurance_base_salary_vnd || baseSal, baseSal))
    : 0;

  const empBhxh = input.insurance_enrolled ? Math.round((insBase * policy.employer_bhxh_pct) / 100) : 0;
  const empBhyt = input.insurance_enrolled ? Math.round((insBase * policy.employer_bhyt_pct) / 100) : 0;
  const empBhtn = input.insurance_enrolled ? Math.round((insBase * policy.employer_bhtn_pct) / 100) : 0;
  const empUnion =
    input.insurance_enrolled && policy.employer_union_fee_enabled
      ? Math.round((insBase * policy.employer_union_fee_pct) / 100)
      : 0;
  const empInsTotal = empBhxh + empBhyt + empBhtn + empUnion;

  const eeBhxh = input.insurance_enrolled ? Math.round((insBase * policy.employee_bhxh_pct) / 100) : 0;
  const eeBhyt = input.insurance_enrolled ? Math.round((insBase * policy.employee_bhyt_pct) / 100) : 0;
  const eeBhtn = input.insurance_enrolled ? Math.round((insBase * policy.employee_bhtn_pct) / 100) : 0;
  const eeInsTotal = eeBhxh + eeBhyt + eeBhtn;

  const deps = Math.round(safeNum(input.dependents_count, 0, 0, 12));
  const taxableIncome = Math.max(
    0,
    grossIncome -
      eeInsTotal -
      (policy.pit_personal_deduction_vnd || 11_000_000) -
      deps * (policy.pit_dependent_deduction_vnd || 4_400_000)
  );
  const pitTax = calculateVietnamMonthlyPit(taxableIncome);

  const netTakeHome = Math.max(0, grossIncome - eeInsTotal - pitTax - otherDed);
  const totalEmployerCost = grossIncome + empInsTotal;

  return {
    entry_id: input.entry_id,
    period: normalizePeriod(input.period),
    staff_id: input.staff_id,
    employee_code: input.employee_code,
    full_name: input.full_name,
    department_code: normalizeDeptCode(input.department_code),
    job_title: input.job_title,
    contract_type: input.contract_type,
    standard_days: stdDays,
    actual_days: actDays,
    overtime_hours: otHours,
    output_units_completed: Math.round(safeNum(input.output_units_completed, 0, 0, 500_000)),
    base_salary_vnd: baseSal,
    prorated_base_salary_vnd: proratedBase,
    allowance_vnd: allowance,
    overtime_pay_vnd: otPay,
    kpi_bonus_vnd: kpiBonus,
    extra_bonus_vnd: extraBonus,
    other_deductions_vnd: otherDed,
    gross_income_vnd: grossIncome,
    insurance_enrolled: Boolean(input.insurance_enrolled),
    insurance_base_salary_vnd: insBase,
    employer_bhxh_vnd: empBhxh,
    employer_bhyt_vnd: empBhyt,
    employer_bhtn_vnd: empBhtn,
    employer_union_vnd: empUnion,
    employer_insurance_total_vnd: empInsTotal,
    employee_bhxh_vnd: eeBhxh,
    employee_bhyt_vnd: eeBhyt,
    employee_bhtn_vnd: eeBhtn,
    employee_insurance_total_vnd: eeInsTotal,
    dependents_count: deps,
    taxable_income_vnd: taxableIncome,
    pit_tax_vnd: pitTax,
    net_take_home_vnd: netTakeHome,
    total_employer_cost_vnd: totalEmployerCost,
    status: input.status,
    paid_at: input.paid_at,
    note: safeStr(input.note, 260),
    policy_snapshot: { ...policy },
    updated_at: nowStr(),
  };
}

let tablesEnsured = false;

async function ensurePayrollMySqlTables(): Promise<boolean> {
  try {
    const db = await probeMySql();
    if (!db.connected) return false;
    if (tablesEnsured) return true;
    const pool = getPool();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS nextai_human_staff (
        staff_id VARCHAR(64) PRIMARY KEY,
        employee_code VARCHAR(32) NOT NULL,
        full_name VARCHAR(160) NOT NULL,
        department_code VARCHAR(32) NOT NULL,
        job_title VARCHAR(160) NOT NULL,
        contract_type VARCHAR(24) NOT NULL DEFAULT 'FULL_TIME',
        status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
        phone VARCHAR(32) DEFAULT '',
        start_date VARCHAR(20) DEFAULT '',
        base_salary_vnd BIGINT NOT NULL DEFAULT 0,
        allowance_vnd BIGINT NOT NULL DEFAULT 0,
        insurance_enrolled TINYINT(1) NOT NULL DEFAULT 1,
        insurance_base_salary_vnd BIGINT NOT NULL DEFAULT 0,
        dependents_count INT NOT NULL DEFAULT 0,
        default_kpi_bonus_vnd BIGINT NOT NULL DEFAULT 0,
        bank_info VARCHAR(180) DEFAULT '',
        notes TEXT,
        is_template TINYINT(1) NOT NULL DEFAULT 0,
        ledger_revision BIGINT NOT NULL DEFAULT 0,
        created_at VARCHAR(32) NOT NULL,
        updated_at VARCHAR(32) NOT NULL,
        INDEX idx_human_dept (department_code),
        INDEX idx_human_status (status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

      CREATE TABLE IF NOT EXISTS nextai_payroll_entries (
        entry_id VARCHAR(64) PRIMARY KEY,
        period VARCHAR(10) NOT NULL,
        staff_id VARCHAR(64) NOT NULL,
        employee_code VARCHAR(32) NOT NULL,
        full_name VARCHAR(160) NOT NULL,
        department_code VARCHAR(32) NOT NULL,
        job_title VARCHAR(160) NOT NULL,
        contract_type VARCHAR(24) NOT NULL DEFAULT 'FULL_TIME',
        standard_days DOUBLE NOT NULL DEFAULT 26,
        actual_days DOUBLE NOT NULL DEFAULT 26,
        overtime_hours DOUBLE NOT NULL DEFAULT 0,
        output_units_completed INT NOT NULL DEFAULT 0,
        base_salary_vnd BIGINT NOT NULL DEFAULT 0,
        prorated_base_salary_vnd BIGINT NOT NULL DEFAULT 0,
        allowance_vnd BIGINT NOT NULL DEFAULT 0,
        overtime_pay_vnd BIGINT NOT NULL DEFAULT 0,
        kpi_bonus_vnd BIGINT NOT NULL DEFAULT 0,
        extra_bonus_vnd BIGINT NOT NULL DEFAULT 0,
        other_deductions_vnd BIGINT NOT NULL DEFAULT 0,
        gross_income_vnd BIGINT NOT NULL DEFAULT 0,
        insurance_enrolled TINYINT(1) NOT NULL DEFAULT 1,
        insurance_base_salary_vnd BIGINT NOT NULL DEFAULT 0,
        employer_insurance_total_vnd BIGINT NOT NULL DEFAULT 0,
        employee_insurance_total_vnd BIGINT NOT NULL DEFAULT 0,
        pit_tax_vnd BIGINT NOT NULL DEFAULT 0,
        net_take_home_vnd BIGINT NOT NULL DEFAULT 0,
        total_employer_cost_vnd BIGINT NOT NULL DEFAULT 0,
        status VARCHAR(24) NOT NULL DEFAULT 'DRAFT',
        paid_at VARCHAR(32) DEFAULT NULL,
        note TEXT,
        ledger_revision BIGINT NOT NULL DEFAULT 0,
        updated_at VARCHAR(32) NOT NULL,
        INDEX idx_payroll_period (period),
        INDEX idx_payroll_dept (department_code),
        INDEX idx_payroll_staff (staff_id),
        UNIQUE KEY uniq_payroll_period_staff (period, staff_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

      CREATE TABLE IF NOT EXISTS nextai_payroll_meta (
        id INT PRIMARY KEY,
        ledger_revision BIGINT NOT NULL DEFAULT 0,
        updated_at VARCHAR(32) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);
    try {
      await pool.query("ALTER TABLE nextai_human_staff ADD COLUMN ledger_revision BIGINT NOT NULL DEFAULT 0");
    } catch {}
    try {
      await pool.query("ALTER TABLE nextai_payroll_entries ADD COLUMN ledger_revision BIGINT NOT NULL DEFAULT 0");
    } catch {}
    tablesEnsured = true;
    return true;
  } catch {
    return false;
  }
}

function getLatestDiskLedgerRevision(): number {
  try {
    const raw = readJsonSafe<Partial<HumanPayrollStore>>(getLedgerPath(), {});
    return Math.max(0, Math.round(Number(raw?.ledger_revision || 0)));
  } catch {
    return 0;
  }
}

export async function syncHumanPayrollToMySql(store?: HumanPayrollStore): Promise<boolean> {
  const ready = await ensurePayrollMySqlTables();
  if (!ready) return false;
  const data = store || readLedger();
  const incomingRev = Math.max(0, Math.round(Number(data.ledger_revision || 0)));
  // BGS v2.8.1 P2-02: Never allow a superseded/older snapshot to overwrite a newer disk or MySQL revision!
  if (incomingRev > 0 && getLatestDiskLedgerRevision() > incomingRev) {
    return true;
  }

  const pool: any = getPool();
  let conn: any = null;
  let db: any = pool;
  let inTx = false;

  try {
    if (typeof pool.getConnection === "function") {
      try {
        conn = await pool.getConnection();
        if (conn && typeof conn.beginTransaction === "function") {
          await conn.beginTransaction();
          inTx = true;
          db = conn;
        }
      } catch {
        conn = null;
        inTx = false;
        db = pool;
      }
    }

    if (incomingRev > 0 && getLatestDiskLedgerRevision() > incomingRev) {
      if (inTx && conn) {
        await conn.rollback();
        inTx = false;
      }
      return true;
    }
    try {
      const [metaRows] = await db.query("SELECT ledger_revision FROM nextai_payroll_meta WHERE id = 1 LIMIT 1");
      const dbRev = Array.isArray(metaRows) && metaRows[0] ? Number((metaRows[0] as any).ledger_revision || 0) : 0;
      if (incomingRev > 0 && dbRev > incomingRev) {
        if (inTx && conn) {
          await conn.rollback();
          inTx = false;
        }
        return true;
      }
    } catch {}

    // Upsert staff (monotonic ledger_revision guard on every column)
    for (const s of data.staff) {
      if (incomingRev > 0 && getLatestDiskLedgerRevision() > incomingRev) {
        if (inTx && conn) {
          await conn.rollback();
          inTx = false;
        }
        return true;
      }
      await db.query(
        `INSERT INTO nextai_human_staff (
          staff_id, employee_code, full_name, department_code, job_title, contract_type, status,
          phone, start_date, base_salary_vnd, allowance_vnd, insurance_enrolled, insurance_base_salary_vnd,
          dependents_count, default_kpi_bonus_vnd, bank_info, notes, is_template, ledger_revision, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          employee_code=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(employee_code), employee_code),
          full_name=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(full_name), full_name),
          department_code=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(department_code), department_code),
          job_title=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(job_title), job_title),
          contract_type=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(contract_type), contract_type),
          status=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(status), status),
          phone=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(phone), phone),
          start_date=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(start_date), start_date),
          base_salary_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(base_salary_vnd), base_salary_vnd),
          allowance_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(allowance_vnd), allowance_vnd),
          insurance_enrolled=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(insurance_enrolled), insurance_enrolled),
          insurance_base_salary_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(insurance_base_salary_vnd), insurance_base_salary_vnd),
          dependents_count=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(dependents_count), dependents_count),
          default_kpi_bonus_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(default_kpi_bonus_vnd), default_kpi_bonus_vnd),
          bank_info=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(bank_info), bank_info),
          notes=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(notes), notes),
          is_template=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(is_template), is_template),
          updated_at=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(updated_at), updated_at),
          ledger_revision=GREATEST(ledger_revision, VALUES(ledger_revision))`,
        [
          s.staff_id,
          s.employee_code,
          s.full_name,
          s.department_code,
          s.job_title,
          s.contract_type,
          s.status,
          s.phone || "",
          s.start_date || "",
          s.base_salary_vnd,
          s.allowance_vnd,
          s.insurance_enrolled ? 1 : 0,
          s.insurance_base_salary_vnd,
          s.dependents_count,
          s.default_kpi_bonus_vnd,
          s.bank_info || "",
          s.notes || "",
          s.is_template ? 1 : 0,
          incomingRev,
          s.created_at,
          s.updated_at,
        ]
      );
    }

    if (incomingRev > 0 && getLatestDiskLedgerRevision() > incomingRev) {
      if (inTx && conn) {
        await conn.rollback();
        inTx = false;
      }
      return true;
    }

    const staffIds = data.staff.map((s) => s.staff_id);
    if (staffIds.length === 0) {
      await db.query("DELETE FROM nextai_human_staff WHERE ledger_revision <= ?", [incomingRev]);
    } else {
      await db.query("DELETE FROM nextai_human_staff WHERE staff_id NOT IN (?) AND ledger_revision <= ?", [
        staffIds,
        incomingRev,
      ]);
    }

    // Upsert payroll entries (monotonic ledger_revision guard on every column)
    for (const e of data.payroll_entries) {
      if (incomingRev > 0 && getLatestDiskLedgerRevision() > incomingRev) {
        if (inTx && conn) {
          await conn.rollback();
          inTx = false;
        }
        return true;
      }
      await db.query(
        `INSERT INTO nextai_payroll_entries (
          entry_id, period, staff_id, employee_code, full_name, department_code, job_title, contract_type,
          standard_days, actual_days, overtime_hours, output_units_completed,
          base_salary_vnd, prorated_base_salary_vnd, allowance_vnd, overtime_pay_vnd,
          kpi_bonus_vnd, extra_bonus_vnd, other_deductions_vnd, gross_income_vnd,
          insurance_enrolled, insurance_base_salary_vnd, employer_insurance_total_vnd,
          employee_insurance_total_vnd, pit_tax_vnd, net_take_home_vnd, total_employer_cost_vnd,
          status, paid_at, note, ledger_revision, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          period=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(period), period),
          full_name=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(full_name), full_name),
          department_code=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(department_code), department_code),
          job_title=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(job_title), job_title),
          actual_days=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(actual_days), actual_days),
          overtime_hours=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(overtime_hours), overtime_hours),
          output_units_completed=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(output_units_completed), output_units_completed),
          base_salary_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(base_salary_vnd), base_salary_vnd),
          prorated_base_salary_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(prorated_base_salary_vnd), prorated_base_salary_vnd),
          allowance_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(allowance_vnd), allowance_vnd),
          overtime_pay_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(overtime_pay_vnd), overtime_pay_vnd),
          kpi_bonus_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(kpi_bonus_vnd), kpi_bonus_vnd),
          extra_bonus_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(extra_bonus_vnd), extra_bonus_vnd),
          other_deductions_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(other_deductions_vnd), other_deductions_vnd),
          gross_income_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(gross_income_vnd), gross_income_vnd),
          insurance_enrolled=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(insurance_enrolled), insurance_enrolled),
          insurance_base_salary_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(insurance_base_salary_vnd), insurance_base_salary_vnd),
          employer_insurance_total_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(employer_insurance_total_vnd), employer_insurance_total_vnd),
          employee_insurance_total_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(employee_insurance_total_vnd), employee_insurance_total_vnd),
          pit_tax_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(pit_tax_vnd), pit_tax_vnd),
          net_take_home_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(net_take_home_vnd), net_take_home_vnd),
          total_employer_cost_vnd=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(total_employer_cost_vnd), total_employer_cost_vnd),
          status=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(status), status),
          paid_at=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(paid_at), paid_at),
          note=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(note), note),
          updated_at=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(updated_at), updated_at),
          ledger_revision=GREATEST(ledger_revision, VALUES(ledger_revision))`,
        [
          e.entry_id,
          e.period,
          e.staff_id,
          e.employee_code,
          e.full_name,
          e.department_code,
          e.job_title,
          e.contract_type,
          e.standard_days,
          e.actual_days,
          e.overtime_hours,
          e.output_units_completed,
          e.base_salary_vnd,
          e.prorated_base_salary_vnd,
          e.allowance_vnd,
          e.overtime_pay_vnd,
          e.kpi_bonus_vnd,
          e.extra_bonus_vnd,
          e.other_deductions_vnd,
          e.gross_income_vnd,
          e.insurance_enrolled ? 1 : 0,
          e.insurance_base_salary_vnd,
          e.employer_insurance_total_vnd,
          e.employee_insurance_total_vnd,
          e.pit_tax_vnd,
          e.net_take_home_vnd,
          e.total_employer_cost_vnd,
          e.status,
          e.paid_at || null,
          e.note || "",
          incomingRev,
          e.updated_at,
        ]
      );
    }

    if (incomingRev > 0 && getLatestDiskLedgerRevision() > incomingRev) {
      if (inTx && conn) {
        await conn.rollback();
        inTx = false;
      }
      return true;
    }

    const entryIds = data.payroll_entries.map((e) => e.entry_id);
    if (entryIds.length === 0) {
      await db.query("DELETE FROM nextai_payroll_entries WHERE ledger_revision <= ?", [incomingRev]);
    } else {
      await db.query("DELETE FROM nextai_payroll_entries WHERE entry_id NOT IN (?) AND ledger_revision <= ?", [
        entryIds,
        incomingRev,
      ]);
    }

    await db.query(
      `INSERT INTO nextai_payroll_meta (id, ledger_revision, updated_at) VALUES (1, ?, ?)
       ON DUPLICATE KEY UPDATE
         updated_at=IF(VALUES(ledger_revision) >= ledger_revision, VALUES(updated_at), updated_at),
         ledger_revision=GREATEST(ledger_revision, VALUES(ledger_revision))`,
      [incomingRev, data.updated_at || nowStr()]
    );

    if (inTx && conn && typeof conn.commit === "function") {
      await conn.commit();
      inTx = false;
    }
    return true;
  } catch {
    if (inTx && conn && typeof conn.rollback === "function") {
      try {
        await conn.rollback();
      } catch {}
    }
    return false;
  } finally {
    if (conn && typeof conn.release === "function") {
      try {
        conn.release();
      } catch {}
    }
  }
}

function summarizePeriod(store: HumanPayrollStore, period: string) {
  const entries = store.payroll_entries.filter((e) => e.period === period);
  const activeStaff = store.staff.filter((s) => s.status === "ACTIVE");

  // If payroll entries exist for this period, sum them; otherwise compute monthly baseline projection from active staff
  const effectiveForSummary =
    entries.length > 0
      ? entries
      : activeStaff.map((s) =>
          computePayrollEntry(
            {
              entry_id: `PROJ-${s.staff_id}`,
              period,
              staff_id: s.staff_id,
              employee_code: s.employee_code,
              full_name: s.full_name,
              department_code: s.department_code,
              job_title: s.job_title,
              contract_type: s.contract_type,
              standard_days: store.policy.standard_work_days,
              actual_days: store.policy.standard_work_days,
              overtime_hours: 0,
              output_units_completed: 0,
              base_salary_vnd: s.base_salary_vnd,
              allowance_vnd: s.allowance_vnd,
              kpi_bonus_vnd: s.default_kpi_bonus_vnd,
              extra_bonus_vnd: 0,
              other_deductions_vnd: 0,
              insurance_enrolled: s.insurance_enrolled,
              insurance_base_salary_vnd: s.insurance_base_salary_vnd,
              dependents_count: s.dependents_count,
              status: "DRAFT",
              note: "",
            },
            store.policy
          )
        );

  const byDept: DepartmentPayrollSummary[] = HUMAN_DEPARTMENTS.map((d) => {
    const deptActive = activeStaff.filter((s) => s.department_code === d.code);
    const deptEntries = effectiveForSummary.filter((e) => e.department_code === d.code);
    const gross = deptEntries.reduce((a, x) => a + x.gross_income_vnd, 0);
    const bonus = deptEntries.reduce((a, x) => a + x.kpi_bonus_vnd + x.extra_bonus_vnd, 0);
    const empIns = deptEntries.reduce((a, x) => a + x.employer_insurance_total_vnd, 0);
    const eeIns = deptEntries.reduce((a, x) => a + x.employee_insurance_total_vnd, 0);
    const pit = deptEntries.reduce((a, x) => a + x.pit_tax_vnd, 0);
    const net = deptEntries.reduce((a, x) => a + x.net_take_home_vnd, 0);
    const totalCost = deptEntries.reduce((a, x) => a + x.total_employer_cost_vnd, 0);
    const outputUnits = deptEntries.reduce((a, x) => a + x.output_units_completed, 0);
    return {
      department_code: d.code,
      department_name: d.name,
      short_name: d.short_name,
      active_staff_count: deptActive.length,
      payroll_entries_count: entries.filter((e) => e.department_code === d.code).length,
      gross_income_vnd: gross,
      bonus_total_vnd: bonus,
      employer_insurance_vnd: empIns,
      employee_insurance_vnd: eeIns,
      pit_tax_vnd: pit,
      net_take_home_vnd: net,
      total_employer_cost_vnd: totalCost,
      daily_avg_cost_vnd: Math.round(totalCost / 30),
      output_units_total: outputUnits,
      output_metric_unit: d.output_metric_unit,
    };
  });

  const totalBaseAllow = effectiveForSummary.reduce((a, x) => a + x.prorated_base_salary_vnd + x.allowance_vnd, 0);
  const totalBonus = effectiveForSummary.reduce((a, x) => a + x.kpi_bonus_vnd + x.extra_bonus_vnd, 0);
  const totalOt = effectiveForSummary.reduce((a, x) => a + x.overtime_pay_vnd, 0);
  const totalGross = effectiveForSummary.reduce((a, x) => a + x.gross_income_vnd, 0);
  const totalEmpIns = effectiveForSummary.reduce((a, x) => a + x.employer_insurance_total_vnd, 0);
  const totalEeIns = effectiveForSummary.reduce((a, x) => a + x.employee_insurance_total_vnd, 0);
  const totalPit = effectiveForSummary.reduce((a, x) => a + x.pit_tax_vnd, 0);
  const totalNet = effectiveForSummary.reduce((a, x) => a + x.net_take_home_vnd, 0);
  const totalEmployerCost = effectiveForSummary.reduce((a, x) => a + x.total_employer_cost_vnd, 0);
  const pendingAdjustmentsTotal = (store.adjustments || [])
    .filter((a) => (a.period === period || a.apply_period === period) && a.settlement_status !== "SETTLED")
    .reduce((sum, a) => sum + Number(a.delta_vnd || 0), 0);

  return {
    entries,
    summary: {
      total_staff: store.staff.length,
      active_staff: activeStaff.length,
      insured_staff: activeStaff.filter((s) => s.insurance_enrolled).length,
      entries_count: entries.length,
      paid_count: entries.filter((e) => e.status === "PAID").length,
      approved_count: entries.filter((e) => e.status === "APPROVED" || e.status === "PAID").length,
      total_base_and_allowance_vnd: totalBaseAllow,
      total_bonus_vnd: totalBonus,
      total_overtime_vnd: totalOt,
      total_gross_income_vnd: totalGross,
      total_employer_insurance_vnd: totalEmpIns,
      total_employee_insurance_vnd: totalEeIns,
      total_pit_tax_vnd: totalPit,
      total_net_take_home_vnd: totalNet,
      total_employer_cost_vnd: totalEmployerCost,
      pending_adjustments_total_vnd: pendingAdjustmentsTotal,
      net_payable_with_adjustments_vnd: totalNet + pendingAdjustmentsTotal,
      daily_human_labor_cost_vnd: Math.round(totalEmployerCost / 30),
      by_department: byDept,
    },
  };
}

/**
 * Fast synchronous snapshot used by chairman-reports-service.ts to incorporate
 * real Human Labor Cost (Đóng gói/Kho vận + Ra rập/May mẫu) into Daily P&L!
 */
export function getHumanLaborCostSnapshotForPnl(period?: string): {
  period: string;
  has_human_staff: boolean;
  active_staff_count: number;
  monthly_total_employer_cost_vnd: number;
  monthly_gross_vnd: number;
  monthly_bonus_vnd: number;
  monthly_employer_insurance_vnd: number;
  daily_prorated_cost_vnd: number;
  by_department: DepartmentPayrollSummary[];
} {
  const store = readLedger();
  const targetPeriod = normalizePeriod(period);
  const { summary } = summarizePeriod(store, targetPeriod);
  return {
    period: targetPeriod,
    has_human_staff: summary.active_staff > 0 || summary.entries_count > 0,
    active_staff_count: summary.active_staff,
    monthly_total_employer_cost_vnd: summary.total_employer_cost_vnd,
    monthly_gross_vnd: summary.total_gross_income_vnd,
    monthly_bonus_vnd: summary.total_bonus_vnd,
    monthly_employer_insurance_vnd: summary.total_employer_insurance_vnd,
    daily_prorated_cost_vnd: summary.daily_human_labor_cost_vnd,
    by_department: summary.by_department,
  };
}

export async function getHumanPayrollOverview(periodInput?: string): Promise<HumanPayrollOverview> {
  const store = readLedger();
  const period = normalizePeriod(periodInput);
  const db = await probeMySql();
  const cfg = getCompanyConfig();

  const periodSet = new Set<string>([currentPeriodStr(), period]);
  for (const e of store.payroll_entries) {
    if (e.period) periodSet.add(e.period);
  }
  const availablePeriods = Array.from(periodSet).sort().reverse();

  const { entries, summary } = summarizePeriod(store, period);

  return {
    period,
    available_periods: availablePeriods,
    db_connected: db.connected,
    db_mode: db.mode,
    company_name: String(cfg.company_name || "Thời Trang Minh Châu"),
    policy: store.policy,
    departments_meta: HUMAN_DEPARTMENTS,
    staff: store.staff,
    entries,
    adjustments: (store.adjustments || []).filter((a) => a.period === period),
    summary,
  };
}

function nextEmployeeCode(store: HumanPayrollStore): string {
  let maxNum = Number(store.next_employee_seq || 0);
  for (const s of store.staff) {
    const m = (s.employee_code || "").match(/NV-TH-(\d+)/i);
    if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
  }
  for (const e of store.payroll_entries) {
    const m = (e.employee_code || "").match(/NV-TH-(\d+)/i);
    if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
  }
  const next = maxNum + 1;
  store.next_employee_seq = next;
  return `NV-TH-${String(next).padStart(3, "0")}`;
}

export async function upsertHumanStaff(payload: Partial<HumanStaffMember>): Promise<{
  ok: boolean;
  staff?: HumanStaffMember;
  error?: string;
}> {
  const fullName = safeStr(payload.full_name, 120);
  const jobTitle = safeStr(payload.job_title, 120);
  if (!fullName || !jobTitle) {
    return { ok: false, error: "Vui lòng nhập đầy đủ Họ tên và Vị trí công việc." };
  }

  const store = readLedger();
  const now = nowStr();
  const existingIdx = payload.staff_id
    ? store.staff.findIndex((s) => s.staff_id === payload.staff_id)
    : -1;

  const baseSal = Math.round(safeNum(payload.base_salary_vnd, 0));
  const insEnrolled = payload.insurance_enrolled !== false;
  const insBase = insEnrolled
    ? Math.round(safeNum(payload.insurance_base_salary_vnd || baseSal, baseSal))
    : 0;

  const record: HumanStaffMember = {
    staff_id:
      existingIdx >= 0
        ? store.staff[existingIdx].staff_id
        : `HST-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
    employee_code:
      safeStr(payload.employee_code, 24) ||
      (existingIdx >= 0 ? store.staff[existingIdx].employee_code : nextEmployeeCode(store)),
    full_name: fullName,
    department_code: normalizeDeptCode(payload.department_code),
    job_title: jobTitle,
    contract_type:
      payload.contract_type === "PART_TIME" || payload.contract_type === "PIECE_RATE"
        ? payload.contract_type
        : "FULL_TIME",
    status:
      payload.status === "ON_LEAVE" || payload.status === "RESIGNED" ? payload.status : "ACTIVE",
    phone: safeStr(payload.phone, 24),
    start_date: safeStr(payload.start_date, 16) || todayYmd(),
    base_salary_vnd: baseSal,
    allowance_vnd: Math.round(safeNum(payload.allowance_vnd, 0)),
    insurance_enrolled: insEnrolled,
    insurance_base_salary_vnd: insBase,
    dependents_count: Math.round(safeNum(payload.dependents_count, 0, 0, 12)),
    default_kpi_bonus_vnd: Math.round(safeNum(payload.default_kpi_bonus_vnd, 0)),
    bank_info: safeStr(payload.bank_info, 140),
    notes: safeStr(payload.notes, 260),
    is_template: Boolean(payload.is_template),
    created_at: existingIdx >= 0 ? store.staff[existingIdx].created_at : now,
    updated_at: now,
  };

  if (existingIdx >= 0) store.staff[existingIdx] = record;
  else store.staff.push(record);

  writeLedger(store);
  await syncHumanPayrollToMySql(store);

  try {
    appendActivityLog({
      agent_id: "accounting-human-payroll",
      employee_code: record.employee_code,
      display_name: record.full_name,
      department_id: "orch-tai-chinh-ke-toan",
      department_name: "Kế toán · Nhân sự thật",
      previous_status: existingIdx >= 0 ? "UPDATED" : "NEW",
      new_status: record.status,
      actor: "Chủ tịch / Kế toán",
      action_note: `${existingIdx >= 0 ? "Cập nhật" : "Thêm mới"} nhân sự thật ${record.employee_code} (${record.full_name} · ${record.department_code} · Lương CB ${record.base_salary_vnd.toLocaleString("vi-VN")}đ)`,
    });
  } catch {}

  return { ok: true, staff: record };
}

export async function deleteHumanStaff(staffId: string): Promise<{ ok: boolean; deleted: boolean }> {
  const store = readLedger();
  const before = store.staff.length;
  store.staff = store.staff.filter((s) => s.staff_id !== staffId);
  if (store.staff.length === before) return { ok: true, deleted: false };
  writeLedger(store);
  await syncHumanPayrollToMySql(store);
  return { ok: true, deleted: true };
}

/**
 * Explicit Chairman action: seeds realistic Minh Châu position templates for
 * (1) Đóng gói & Kho vận and (2) Ra rập & May mẫu, transparently tagged `is_template: true`
 * so Chairman can immediately edit real names, salaries, and insurance bases.
 */
export async function seedMinhChauHumanTemplates(): Promise<{
  ok: boolean;
  added_count: number;
  message: string;
}> {
  const store = readLedger();
  const now = nowStr();
  const templates: Array<Omit<HumanStaffMember, "staff_id" | "employee_code" | "created_at" | "updated_at">> = [
    {
      full_name: "[Mẫu vị trí] Trưởng ca Kho & Đóng gói",
      department_code: "KHO_DONG_GOI",
      job_title: "Quản lý tồn kho size S/M/L, kiểm soát đơn hoàn & bàn giao VTP",
      contract_type: "FULL_TIME",
      status: "ACTIVE",
      phone: "",
      start_date: todayYmd(),
      base_salary_vnd: 9_000_000,
      allowance_vnd: 1_000_000,
      insurance_enrolled: true,
      insurance_base_salary_vnd: 5_500_000,
      dependents_count: 0,
      default_kpi_bonus_vnd: 1_500_000,
      bank_info: "",
      notes: "Khung vị trí tham khảo — Anh bấm Sửa để nhập tên & mức lương thật.",
      is_template: true,
    },
    {
      full_name: "[Mẫu vị trí] Nhân viên Đóng gói & Kiểm hàng",
      department_code: "KHO_DONG_GOI",
      job_title: "Nhặt đơn, kiểm chỉ/khuy, là hơi & đóng gói đơn hàng",
      contract_type: "FULL_TIME",
      status: "ACTIVE",
      phone: "",
      start_date: todayYmd(),
      base_salary_vnd: 7_500_000,
      allowance_vnd: 800_000,
      insurance_enrolled: true,
      insurance_base_salary_vnd: 5_000_000,
      dependents_count: 0,
      default_kpi_bonus_vnd: 1_000_000,
      bank_info: "",
      notes: "Khung vị trí tham khảo — Thưởng theo số đơn đóng gói chuẩn không sai size.",
      is_template: true,
    },
    {
      full_name: "[Mẫu vị trí] Kỹ thuật Ra rập & Nhảy size",
      department_code: "RA_RAP_MAY_MAU",
      job_title: "Ra rập kỹ thuật, nhảy size S–XXL & giác sơ đồ tối ưu vải",
      contract_type: "FULL_TIME",
      status: "ACTIVE",
      phone: "",
      start_date: todayYmd(),
      base_salary_vnd: 14_000_000,
      allowance_vnd: 1_000_000,
      insurance_enrolled: true,
      insurance_base_salary_vnd: 6_000_000,
      dependents_count: 0,
      default_kpi_bonus_vnd: 2_000_000,
      bank_info: "",
      notes: "Khung vị trí tham khảo — Trực tiếp xử lý form rập chuẩn chống hoàn đơn.",
      is_template: true,
    },
    {
      full_name: "[Mẫu vị trí] Thợ May mẫu trưởng (Sample Maker)",
      department_code: "RA_RAP_MAY_MAU",
      job_title: "Cắt & may hoàn thiện mẫu đầu tiên, chỉnh form duyệt sản xuất",
      contract_type: "FULL_TIME",
      status: "ACTIVE",
      phone: "",
      start_date: todayYmd(),
      base_salary_vnd: 11_000_000,
      allowance_vnd: 1_000_000,
      insurance_enrolled: true,
      insurance_base_salary_vnd: 5_500_000,
      dependents_count: 0,
      default_kpi_bonus_vnd: 1_500_000,
      bank_info: "",
      notes: "Khung vị trí tham khảo — May mẫu chuẩn đường kim mũi chỉ Quiet Luxury.",
      is_template: true,
    },
  ];

  let added = 0;
  for (const tpl of templates) {
    const exists = store.staff.some(
      (s) => s.department_code === tpl.department_code && s.full_name === tpl.full_name
    );
    if (exists) continue;
    const code = nextEmployeeCode(store);
    store.staff.push({
      ...tpl,
      staff_id: `HST-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
      employee_code: code,
      created_at: now,
      updated_at: now,
    });
    added++;
  }

  writeLedger(store);
  await syncHumanPayrollToMySql(store);
  return {
    ok: true,
    added_count: added,
    message:
      added > 0
        ? `Đã nạp ${added} khung vị trí chuẩn cho 2 bộ phận (Đóng gói & Kho vận · Ra rập & May mẫu). Anh bấm Sửa để điền tên và mức lương thực tế.`
        : "Khung vị trí mẫu đã tồn tại trong danh sách.",
  };
}

/**
 * Generates (or refreshes missing staff rows in) the monthly payroll sheet for `period`.
 */
export async function generateMonthlyPayroll(periodInput?: string): Promise<{
  ok: boolean;
  period: string;
  created_count: number;
  total_entries: number;
  error?: string;
}> {
  const store = readLedger();
  const period = normalizePeriod(periodInput);
  const activeStaff = store.staff.filter((s) => s.status === "ACTIVE");
  if (activeStaff.length === 0) {
    return {
      ok: false,
      period,
      created_count: 0,
      total_entries: 0,
      error: "Chưa có nhân sự thật nào đang làm việc. Vui lòng thêm nhân sự ở 2 bộ phận trước khi lập bảng lương.",
    };
  }

  let created = 0;
  const existingIds = new Set(store.payroll_entries.map((e) => e.entry_id));
  for (const s of activeStaff) {
    const exists = store.payroll_entries.some((e) => e.period === period && e.staff_id === s.staff_id);
    if (exists) continue;
    const entryId = buildImmutableEntryId(period, s.staff_id, existingIds);
    existingIds.add(entryId);
    const entry = computePayrollEntry(
      {
        entry_id: entryId,
        period,
        staff_id: s.staff_id,
        employee_code: s.employee_code,
        full_name: s.full_name,
        department_code: s.department_code,
        job_title: s.job_title,
        contract_type: s.contract_type,
        standard_days: store.policy.standard_work_days,
        actual_days: store.policy.standard_work_days,
        overtime_hours: 0,
        output_units_completed: 0,
        base_salary_vnd: s.base_salary_vnd,
        allowance_vnd: s.allowance_vnd,
        kpi_bonus_vnd: s.default_kpi_bonus_vnd,
        extra_bonus_vnd: 0,
        other_deductions_vnd: 0,
        insurance_enrolled: s.insurance_enrolled,
        insurance_base_salary_vnd: s.insurance_base_salary_vnd,
        dependents_count: s.dependents_count,
        status: "DRAFT",
        note: "",
      },
      store.policy
    );
    store.payroll_entries.push(entry);
    created++;
  }

  writeLedger(store);
  await syncHumanPayrollToMySql(store);

  const totalForPeriod = store.payroll_entries.filter((e) => e.period === period).length;
  return { ok: true, period, created_count: created, total_entries: totalForPeriod };
}

const PAID_LOCKED_FIELDS: Array<keyof MonthlyPayrollEntry> = [
  "standard_days",
  "actual_days",
  "overtime_hours",
  "output_units_completed",
  "base_salary_vnd",
  "allowance_vnd",
  "kpi_bonus_vnd",
  "extra_bonus_vnd",
  "other_deductions_vnd",
  "insurance_enrolled",
  "insurance_base_salary_vnd",
  "dependents_count",
  "status",
];

export async function updatePayrollEntry(
  entryId: string,
  patch: Partial<MonthlyPayrollEntry>
): Promise<{ ok: boolean; entry?: MonthlyPayrollEntry; locked?: boolean; error?: string }> {
  const store = readLedger();
  const idx = store.payroll_entries.findIndex((e) => e.entry_id === entryId);
  if (idx === -1) return { ok: false, error: "Không tìm thấy dòng bảng lương." };
  const cur = store.payroll_entries[idx];

  // BGS BanDev1609 P1-02: PAID payroll rows are financially IMMUTABLE!
  // Editing ONLY `note` (metadata) preserves 100% of settled monetary amounts, policy snapshot, and `paid_at`
  // WITHOUT recomputing against a newer global policy. Attempting to change financial fields on a PAID row is rejected!
  if (cur.status === "PAID") {
    const mutatedFinancialFields = PAID_LOCKED_FIELDS.filter(
      (k) => patch[k] !== undefined && patch[k] !== cur[k]
    );
    if (mutatedFinancialFields.length > 0) {
      return {
        ok: false,
        locked: true,
        error: `Dòng lương ${cur.employee_code} (${cur.period}) đã ĐÃ CHI TRẢ (PAID) và đã khóa sổ tiền (${mutatedFinancialFields.join(", ")}). Chỉ được cập nhật Ghi chú; nếu cần điều chỉnh số tiền hãy lập bút toán điều chỉnh kỳ sau.`,
      };
    }
    const noteOnlyUpdated: MonthlyPayrollEntry = {
      ...cur,
      note: typeof patch.note === "string" ? safeStr(patch.note, 260) : cur.note,
      updated_at: nowStr(),
    };
    store.payroll_entries[idx] = noteOnlyUpdated;
    writeLedger(store);
    await syncHumanPayrollToMySql(store);
    return { ok: true, entry: noteOnlyUpdated };
  }

  const nextStatus: PayrollStatus =
    patch.status === "DRAFT" ||
    patch.status === "PENDING_APPROVAL" ||
    patch.status === "APPROVED" ||
    patch.status === "PAID"
      ? patch.status
      : cur.status;

  const updated = computePayrollEntry(
    {
      entry_id: cur.entry_id,
      period: cur.period,
      staff_id: cur.staff_id,
      employee_code: cur.employee_code,
      full_name: cur.full_name,
      department_code: cur.department_code,
      job_title: cur.job_title,
      contract_type: cur.contract_type,
      standard_days: patch.standard_days ?? cur.standard_days,
      actual_days: patch.actual_days ?? cur.actual_days,
      overtime_hours: patch.overtime_hours ?? cur.overtime_hours,
      output_units_completed: patch.output_units_completed ?? cur.output_units_completed,
      base_salary_vnd: patch.base_salary_vnd ?? cur.base_salary_vnd,
      allowance_vnd: patch.allowance_vnd ?? cur.allowance_vnd,
      kpi_bonus_vnd: patch.kpi_bonus_vnd ?? cur.kpi_bonus_vnd,
      extra_bonus_vnd: patch.extra_bonus_vnd ?? cur.extra_bonus_vnd,
      other_deductions_vnd: patch.other_deductions_vnd ?? cur.other_deductions_vnd,
      insurance_enrolled:
        typeof patch.insurance_enrolled === "boolean" ? patch.insurance_enrolled : cur.insurance_enrolled,
      insurance_base_salary_vnd: patch.insurance_base_salary_vnd ?? cur.insurance_base_salary_vnd,
      dependents_count: patch.dependents_count ?? cur.dependents_count,
      status: nextStatus,
      paid_at: nextStatus === "PAID" ? cur.paid_at || nowStr() : undefined,
      note: typeof patch.note === "string" ? patch.note : cur.note,
    },
    store.policy
  );

  store.payroll_entries[idx] = updated;
  writeLedger(store);
  await syncHumanPayrollToMySql(store);
  return { ok: true, entry: updated };
}

export async function bulkUpdatePayrollPeriodStatus(
  periodInput: string,
  nextStatus: PayrollStatus
): Promise<{ ok: boolean; updated_count: number }> {
  const store = readLedger();
  const period = normalizePeriod(periodInput);
  const now = nowStr();
  let count = 0;
  for (let i = 0; i < store.payroll_entries.length; i++) {
    const e = store.payroll_entries[i];
    if (e.period !== period) continue;
    // BGS BanDev1609 P1-02: Never unlock or alter already-PAID rows via bulk period status updates!
    if (e.status === "PAID") continue;
    store.payroll_entries[i] = {
      ...e,
      status: nextStatus,
      paid_at: nextStatus === "PAID" ? e.paid_at || now : e.paid_at,
      policy_snapshot: e.policy_snapshot || { ...store.policy },
      updated_at: now,
    };
    count++;
  }
  writeLedger(store);
  await syncHumanPayrollToMySql(store);

  if (count > 0) {
    try {
      appendActivityLog({
        agent_id: "accounting-human-payroll",
        employee_code: "PHONG-TCKT",
        display_name: "Kế toán Tiền lương & Bảo hiểm",
        department_id: "orch-tai-chinh-ke-toan",
        department_name: "PHÒNG TÀI CHÍNH - KẾ TOÁN",
        previous_status: "PENDING",
        new_status: nextStatus,
        actor: "Chủ tịch Tập đoàn",
        action_note: `Cập nhật trạng thái bảng lương kỳ ${period} (${count} nhân sự thật) -> ${nextStatus}`,
      });
    } catch {}
  }

  return { ok: true, updated_count: count };
}

export async function createPayrollAdjustment(
  sourceEntryId: string,
  input: {
    delta_vnd: number;
    reason: string;
    actor?: string;
    apply_period?: string;
    adjustment_type?: "CORRECTION" | "REVERSAL";
  }
): Promise<{ ok: boolean; adjustment?: PayrollAdjustmentRecord; error?: string }> {
  const store = readLedger();
  const src = store.payroll_entries.find((e) => e.entry_id === sourceEntryId);
  if (!src) return { ok: false, error: "Không tìm thấy dòng bảng lương gốc để lập bút toán điều chỉnh." };
  const delta = Math.round(Number(input.delta_vnd));
  if (!Number.isFinite(delta) || delta === 0) {
    return { ok: false, error: "Số tiền điều chỉnh (delta_vnd) phải là số khác 0." };
  }
  const reason = safeStr(input.reason, 260);
  if (!reason) {
    return { ok: false, error: "Bắt buộc ghi rõ lý do lập bút toán điều chỉnh lịch sử." };
  }
  const applyPeriod = input.apply_period ? normalizePeriod(input.apply_period) : nextPeriodStr(src.period);
  const adj: PayrollAdjustmentRecord = {
    adjustment_id: `ADJ-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
    source_entry_id: src.entry_id,
    adjustment_type: input.adjustment_type === "REVERSAL" ? "REVERSAL" : "CORRECTION",
    period: src.period,
    apply_period: applyPeriod,
    staff_id: src.staff_id,
    employee_code: src.employee_code,
    full_name: src.full_name,
    delta_vnd: delta,
    reason,
    actor: safeStr(input.actor || "Kế toán trưởng / Chủ tịch", 120),
    settlement_status: "PENDING",
    created_at: nowStr(),
  };
  if (!Array.isArray(store.adjustments)) store.adjustments = [];
  store.adjustments.push(adj);
  writeLedger(store);
  return { ok: true, adjustment: adj };
}

export async function reversePayrollEntry(
  sourceEntryId: string,
  input: { reason: string; actor?: string; apply_period?: string }
): Promise<{ ok: boolean; adjustment?: PayrollAdjustmentRecord; error?: string }> {
  const store = readLedger();
  const src = store.payroll_entries.find((e) => e.entry_id === sourceEntryId);
  if (!src) return { ok: false, error: "Không tìm thấy dòng bảng lương gốc để lập bút toán đảo." };
  const reason = safeStr(input.reason, 260);
  if (!reason) return { ok: false, error: "Bắt buộc nhập lý do lập bút toán đảo (Reversal)." };
  return createPayrollAdjustment(sourceEntryId, {
    delta_vnd: -Math.abs(src.net_take_home_vnd),
    reason: `[BÚT TOÁN ĐẢO] ${reason}`,
    actor: input.actor,
    apply_period: input.apply_period,
    adjustment_type: "REVERSAL",
  });
}

export async function settlePayrollAdjustment(
  adjustmentId: string
): Promise<{ ok: boolean; adjustment?: PayrollAdjustmentRecord; error?: string }> {
  const store = readLedger();
  const list = store.adjustments || [];
  const idx = list.findIndex((a) => a.adjustment_id === adjustmentId);
  if (idx === -1) return { ok: false, error: "Không tìm thấy bút toán điều chỉnh." };
  list[idx] = {
    ...list[idx],
    settlement_status: "SETTLED",
    settled_at: list[idx].settled_at || nowStr(),
  };
  store.adjustments = list;
  writeLedger(store);
  return { ok: true, adjustment: list[idx] };
}

export async function deletePayrollEntry(
  entryId: string
): Promise<{ ok: boolean; deleted: boolean; locked?: boolean; error?: string }> {
  const store = readLedger();
  const idx = store.payroll_entries.findIndex((e) => e.entry_id === entryId);
  if (idx === -1) return { ok: true, deleted: false };
  const target = store.payroll_entries[idx];
  const hasReferencedAdjustments = (store.adjustments || []).some((a) => a.source_entry_id === entryId);
  // BGS v2.8.1 P1-01: NEVER delete a PAID payroll row OR any row referenced by adjustment/reversal vouchers!
  if (target.status === "PAID" || hasReferencedAdjustments) {
    return {
      ok: false,
      deleted: false,
      locked: true,
      error:
        target.status === "PAID"
          ? `Không được xóa dòng lương ${target.employee_code} (${target.period}) đã ĐÃ CHI TRẢ (PAID). Nếu cần hủy hãy lập bút toán đảo (reverse_entry) để giữ chứng từ gốc và lịch sử kế toán.`
          : `Không được xóa dòng lương ${target.employee_code} (${target.period}) vì đã có bút toán điều chỉnh lịch sử tham chiếu tới mã ${entryId}.`,
    };
  }
  store.payroll_entries.splice(idx, 1);
  writeLedger(store);
  await syncHumanPayrollToMySql(store);
  return { ok: true, deleted: true };
}

export async function updatePayrollPolicy(
  patch: Partial<PayrollPolicyConfig>
): Promise<{ ok: boolean; policy: PayrollPolicyConfig }> {
  const store = readLedger();
  store.policy = {
    standard_work_days: safeNum(patch.standard_work_days, store.policy.standard_work_days, 1, 31),
    overtime_multiplier: safeNum(patch.overtime_multiplier, store.policy.overtime_multiplier, 1, 4),
    employer_bhxh_pct: safeNum(patch.employer_bhxh_pct, store.policy.employer_bhxh_pct, 0, 35),
    employer_bhyt_pct: safeNum(patch.employer_bhyt_pct, store.policy.employer_bhyt_pct, 0, 15),
    employer_bhtn_pct: safeNum(patch.employer_bhtn_pct, store.policy.employer_bhtn_pct, 0, 10),
    employer_union_fee_enabled:
      typeof patch.employer_union_fee_enabled === "boolean"
        ? patch.employer_union_fee_enabled
        : store.policy.employer_union_fee_enabled,
    employer_union_fee_pct: safeNum(patch.employer_union_fee_pct, store.policy.employer_union_fee_pct, 0, 5),
    employee_bhxh_pct: safeNum(patch.employee_bhxh_pct, store.policy.employee_bhxh_pct, 0, 20),
    employee_bhyt_pct: safeNum(patch.employee_bhyt_pct, store.policy.employee_bhyt_pct, 0, 10),
    employee_bhtn_pct: safeNum(patch.employee_bhtn_pct, store.policy.employee_bhtn_pct, 0, 10),
    pit_personal_deduction_vnd: Math.round(
      safeNum(patch.pit_personal_deduction_vnd, store.policy.pit_personal_deduction_vnd, 0, 50_000_000)
    ),
    pit_dependent_deduction_vnd: Math.round(
      safeNum(patch.pit_dependent_deduction_vnd, store.policy.pit_dependent_deduction_vnd, 0, 20_000_000)
    ),
  };

  // Recalculate DRAFT / PENDING entries with updated rates (never mutate PAID historical rows!)
  store.payroll_entries = store.payroll_entries.map((e) =>
    e.status === "PAID" ? e : computePayrollEntry(e, store.policy)
  );

  writeLedger(store);
  await syncHumanPayrollToMySql(store);
  return { ok: true, policy: store.policy };
}

/**
 * Generates authentic Excel (.xlsx) workbook buffer for a payroll period.
 */
export function buildPayrollExcelWorkbook(periodInput?: string): {
  buffer: Buffer;
  filename: string;
  period: string;
  entriesCount: number;
} {
  const store = readLedger();
  const period = normalizePeriod(periodInput);
  const { entries, summary } = summarizePeriod(store, period);
  const cfg = getCompanyConfig();

  const deptLabel = (code: HumanDeptCode) =>
    HUMAN_DEPARTMENTS.find((d) => d.code === code)?.name || code;

  const csvCell = (val: string | number) => {
    const s = String(val ?? "");
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const headers = [
    "Mã NV",
    "Họ và Tên",
    "Bộ Phận",
    "Vị Trí",
    "Ngày Công",
    "Giờ OT",
    "Sản Lượng (Đơn/Mẫu)",
    "Lương Cơ Bản (đ)",
    "Lương Theo Công (đ)",
    "Phụ Cấp (đ)",
    "Lương OT (đ)",
    "Thưởng KPI/Sản Lượng (đ)",
    "Thưởng Thêm (đ)",
    "Tổng Thu Nhập Gross (đ)",
    "Lương Đóng BH (đ)",
    "BH DN Đóng 21.5% (đ)",
    "BH NLĐ Đóng 10.5% (đ)",
    "Thuế TNCN (đ)",
    "Khấu Trừ / Tạm Ứng (đ)",
    "Thực Lĩnh NV (đ)",
    "Tổng Chi Phí DN (đ)",
    "Trạng Thái",
  ];

  const rows: string[] = [headers.map(csvCell).join(",")];
  for (const e of entries) {
    rows.push(
      [
        e.employee_code,
        e.full_name,
        deptLabel(e.department_code),
        e.job_title,
        `${e.actual_days}/${e.standard_days}`,
        e.overtime_hours,
        e.output_units_completed,
        e.base_salary_vnd,
        e.prorated_base_salary_vnd,
        e.allowance_vnd,
        e.overtime_pay_vnd,
        e.kpi_bonus_vnd,
        e.extra_bonus_vnd,
        e.gross_income_vnd,
        e.insurance_base_salary_vnd,
        e.employer_insurance_total_vnd,
        e.employee_insurance_total_vnd,
        e.pit_tax_vnd,
        e.other_deductions_vnd,
        e.net_take_home_vnd,
        e.total_employer_cost_vnd,
        e.status,
      ]
        .map(csvCell)
        .join(",")
    );
  }

  // Totals row
  rows.push(
    [
      "TỔNG CỘNG",
      `${entries.length} nhân sự`,
      cfg.company_name || "Minh Châu",
      `Kỳ ${period}`,
      "",
      "",
      "",
      "",
      "",
      "",
      summary.total_overtime_vnd,
      summary.total_bonus_vnd,
      "",
      summary.total_gross_income_vnd,
      "",
      summary.total_employer_insurance_vnd,
      summary.total_employee_insurance_vnd,
      summary.total_pit_tax_vnd,
      "",
      summary.total_net_take_home_vnd,
      summary.total_employer_cost_vnd,
      `${summary.paid_count}/${entries.length} ĐÃ CHI`,
    ]
      .map(csvCell)
      .join(",")
  );

  // Append immutable adjustment / reversal audit trail rows with explicit apply_period & settlement_status
  const periodAdjustments = (store.adjustments || []).filter(
    (a) => a.period === period || a.apply_period === period
  );
  for (const adj of periodAdjustments) {
    rows.push(
      [
        adj.adjustment_id,
        `${adj.employee_code} · ${adj.full_name}`,
        adj.adjustment_type === "REVERSAL" ? "BÚT TOÁN ĐẢO (LỊCH SỬ)" : "BÚT TOÁN ĐIỀU CHỈNH (LỊCH SỬ)",
        `Gốc: ${adj.source_entry_id} | Kỳ áp dụng: ${adj.apply_period}`,
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        adj.delta_vnd,
        adj.delta_vnd,
        `[${adj.settlement_status === "SETTLED" ? "ĐÃ HẠCH TOÁN" : "CHỜ HẠCH TOÁN KỲ " + adj.apply_period}] ${adj.created_at} · ${adj.reason}`,
      ]
        .map(csvCell)
        .join(",")
    );
  }
  if (periodAdjustments.length > 0) {
    rows.push(
      [
        "TỔNG KÈM ĐIỀU CHỈNH CHỜ TRẢ",
        `${periodAdjustments.filter((a) => a.settlement_status !== "SETTLED").length} bút toán chờ`,
        "",
        `Kỳ ${period}`,
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        summary.net_payable_with_adjustments_vnd,
        summary.total_employer_cost_vnd + summary.pending_adjustments_total_vnd,
        `Điều chỉnh chờ: ${summary.pending_adjustments_total_vnd}đ`,
      ]
        .map(csvCell)
        .join(",")
    );
  }

  const csvContent = rows.join("\n");
  const filename = buildCompliantFileName({
    title: `BangLuongThuongBaoHiem_${period.replace("-", "_")}`,
    agent: "KeToan",
    dept_code: "TCKT",
    ext: "xlsx",
  });

  const buffer = buildXlsxBuffer({
    filename,
    relative_path: `BUSINESS DATA/OUT/phong-tai-chinh-ke-toan/${filename}`,
    department_name: "PHÒNG TÀI CHÍNH - KẾ TOÁN (NHÂN SỰ THẬT)",
    department_code: "TCKT",
    folder_kind: "BUSINESS-OUT",
    updated_at: nowStr(),
    size_bytes: Buffer.byteLength(csvContent, "utf-8"),
    filename_compliant: true,
    is_read: false,
    seo_url: `/ke-toan-luong-bao-hiem`,
    ext: ".csv",
    content: csvContent,
  });

  return { buffer, filename, period, entriesCount: entries.length };
}

export async function savePayrollWorkbookToBusinessData(periodInput?: string): Promise<{
  ok: boolean;
  filename?: string;
  relative_path?: string;
  error?: string;
}> {
  const { buffer, filename, entriesCount } = buildPayrollExcelWorkbook(periodInput);
  if (entriesCount === 0) {
    return {
      ok: false,
      error: "Kỳ lương này chưa có dòng nào. Hãy bấm 'Lập bảng lương tháng' trước khi xuất lưu kho.",
    };
  }
  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  ensureStructuredBusinessDataDirs();

  const regs = Array.isArray(cfg.departments_registry) ? cfg.departments_registry : [];
  const finDept =
    regs.find((d: any) => /tai-chinh|ke-toan/i.test(String(d.id || d.code || ""))) || {
      id: "orch-tai-chinh-ke-toan",
      code: "TCKT",
      name: "PHÒNG TÀI CHÍNH - KẾ TOÁN",
      path: "TỔNG GIÁM ĐỐC (CEO)/PHÒNG TÀI CHÍNH - KẾ TOÁN",
    };

  const deptSlug = getDepartmentDataSlug(finDept);
  const outDir = path.join(root, "BUSINESS DATA", "OUT", deptSlug);
  fs.mkdirSync(outDir, { recursive: true });
  const outAbs = path.join(outDir, filename);
  fs.writeFileSync(outAbs, buffer);

  if (finDept.path) {
    const deptOutDir = path.join(root, finDept.path, "BAO-CAO");
    fs.mkdirSync(deptOutDir, { recursive: true });
    fs.writeFileSync(path.join(deptOutDir, filename), buffer);
  }

  const relativePath = path.relative(root, outAbs).replace(/\\/g, "/");
  return { ok: true, filename, relative_path: relativePath };
}
