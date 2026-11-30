import fs from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { getCompanyConfig, getGroupRoot, readJsonSafe } from "@/lib/corp-service";
import { getDepartmentEmployeeReports } from "@/lib/chairman-reports-service";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const root = getGroupRoot();
    const cfg = getCompanyConfig();
    const entry = (cfg.departments_registry || []).find((d: any) => d.id === id);
    if (!entry) {
      return NextResponse.json({ ok: false, error: `Không tìm thấy phòng ban '${id}'` }, { status: 404 });
    }
    const deptPath = path.join(root, entry.path);
    const contractsData = readJsonSafe<Record<string, any>>(
      path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "05-LIEN-THONG-LIEN-PHONG", "INTER_DEPARTMENT_CONTRACTS.json"),
      { contracts: [] }
    );
    const handoffsDir = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "05-LIEN-THONG-LIEN-PHONG", "handoffs");
    const handoffs: any[] = [];
    if (fs.existsSync(handoffsDir)) {
      for (const f of fs.readdirSync(handoffsDir).filter((x) => x.endsWith(".json")).sort()) {
        handoffs.push(readJsonSafe(path.join(handoffsDir, f), {}));
      }
    }
    let employee_reports: any = null;
    try {
      employee_reports = getDepartmentEmployeeReports(id);
    } catch {}

    return NextResponse.json({
      ok: true,
      department: {
        registry: entry,
        manifest: readJsonSafe(path.join(deptPath, "department.manifest.json"), {}),
        report: readJsonSafe(path.join(deptPath, "BAO-CAO", "department_report.json"), {}),
        resources: readJsonSafe(path.join(deptPath, "TAI-NGUYEN", "resources.json"), {}),
        tools: readJsonSafe(path.join(deptPath, "TOOLS", "tools.json"), {}),
        kpi: readJsonSafe(path.join(deptPath, "KPI", "kpi.json"), {}),
        directives: readJsonSafe(path.join(deptPath, "YEU-CAU", "directives.json"), {}),
        deliverables: readJsonSafe(path.join(deptPath, "SAN-PHAM", "deliverables.json"), {}),
        qa_gate: readJsonSafe(path.join(deptPath, "PHAN-BIEN", "qa_gate_report.json"), {}),
        rework_queue: readJsonSafe(path.join(deptPath, "LAM-LAI", "rework_queue.json"), {}),
        contracts: (contractsData.contracts || []).filter(
          (c: any) => c.from_department === id || c.to_department === id || c.from_department === "ALL_DEPARTMENTS" || c.to_department === "ALL_DEPARTMENTS"
        ),
        incoming_handoffs: handoffs.filter((h) => h.to_department === id),
        outgoing_handoffs: handoffs.filter((h) => h.from_department === id),
        employee_reports,
      },
    });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
