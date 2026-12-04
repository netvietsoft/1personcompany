import { NextRequest, NextResponse } from "next/server";
import { checkPayrollAccess } from "@/lib/corp-service";
import {
  bulkUpdatePayrollPeriodStatus,
  createPayrollAdjustment,
  deleteHumanStaff,
  deletePayrollEntry,
  generateMonthlyPayroll,
  getHumanPayrollOverview,
  reversePayrollEntry,
  savePayrollWorkbookToBusinessData,
  seedMinhChauHumanTemplates,
  settlePayrollAdjustment,
  updatePayrollEntry,
  updatePayrollPolicy,
  upsertHumanStaff,
} from "@/lib/human-payroll-service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = checkPayrollAccess(req.headers, "READ");
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }
  try {
    const period = req.nextUrl.searchParams.get("period") || undefined;
    const overview = await getHumanPayrollOverview(period);
    return NextResponse.json({ ok: true, access_role: auth.role, ...overview });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || "Không tải được dữ liệu Kế toán · Lương · Bảo hiểm." },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = checkPayrollAccess(req.headers, "WRITE");
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "").trim();

    if (action === "upsert_staff") {
      const res = await upsertHumanStaff(body.staff || {});
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    if (action === "delete_staff") {
      const staffId = String(body.staff_id || "").trim();
      if (!staffId) return NextResponse.json({ ok: false, error: "Thiếu staff_id." }, { status: 400 });
      const res = await deleteHumanStaff(staffId);
      return NextResponse.json(res);
    }

    if (action === "seed_templates") {
      const res = await seedMinhChauHumanTemplates();
      return NextResponse.json(res);
    }

    if (action === "generate_payroll") {
      const res = await generateMonthlyPayroll(body.period);
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    if (action === "update_entry") {
      const entryId = String(body.entry_id || "").trim();
      if (!entryId) return NextResponse.json({ ok: false, error: "Thiếu entry_id." }, { status: 400 });
      const res = await updatePayrollEntry(entryId, body.patch || {});
      return NextResponse.json(res, { status: res.ok ? 200 : res.locked ? 409 : 400 });
    }

    if (action === "create_adjustment") {
      const entryId = String(body.entry_id || "").trim();
      if (!entryId) return NextResponse.json({ ok: false, error: "Thiếu entry_id." }, { status: 400 });
      const res = await createPayrollAdjustment(entryId, {
        delta_vnd: Number(body.delta_vnd),
        reason: String(body.reason || ""),
        actor: body.actor ? String(body.actor) : undefined,
        apply_period: body.apply_period ? String(body.apply_period) : undefined,
        adjustment_type: body.adjustment_type === "REVERSAL" ? "REVERSAL" : "CORRECTION",
      });
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    if (action === "reverse_entry") {
      const entryId = String(body.entry_id || "").trim();
      if (!entryId) return NextResponse.json({ ok: false, error: "Thiếu entry_id." }, { status: 400 });
      const res = await reversePayrollEntry(entryId, {
        reason: String(body.reason || ""),
        actor: body.actor ? String(body.actor) : undefined,
        apply_period: body.apply_period ? String(body.apply_period) : undefined,
      });
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    if (action === "settle_adjustment") {
      const adjId = String(body.adjustment_id || "").trim();
      if (!adjId) return NextResponse.json({ ok: false, error: "Thiếu adjustment_id." }, { status: 400 });
      const res = await settlePayrollAdjustment(adjId);
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    if (action === "bulk_status") {
      const status = body.status;
      if (!["DRAFT", "PENDING_APPROVAL", "APPROVED", "PAID"].includes(status)) {
        return NextResponse.json({ ok: false, error: "Trạng thái kỳ lương không hợp lệ." }, { status: 400 });
      }
      const res = await bulkUpdatePayrollPeriodStatus(String(body.period || ""), status);
      return NextResponse.json(res);
    }

    if (action === "delete_entry") {
      const entryId = String(body.entry_id || "").trim();
      if (!entryId) return NextResponse.json({ ok: false, error: "Thiếu entry_id." }, { status: 400 });
      const res = await deletePayrollEntry(entryId);
      return NextResponse.json(res, { status: res.ok ? 200 : res.locked ? 409 : 400 });
    }

    if (action === "update_policy") {
      const res = await updatePayrollPolicy(body.policy || {});
      return NextResponse.json(res);
    }

    if (action === "save_excel_to_out") {
      const res = await savePayrollWorkbookToBusinessData(body.period);
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    return NextResponse.json({ ok: false, error: `Action '${action}' không được hỗ trợ.` }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || "Lỗi xử lý nghiệp vụ Kế toán · Lương · Bảo hiểm." },
      { status: 500 }
    );
  }
}
