#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
NEXTAI AGENT RULE ENFORCER (v5.7)
=================================
Cong cu bat buoc cho 100% AI Agents (moi model) trong Tap doan NextAI:
1. build-name     : Sinh ten file/bao cao dung luat cung <TenFile>_<TenAgent>_PHONG-<XXX>_<DD_MM_YYYY>.<ext>
2. validate-name  : Kiem dinh ten file co dat chuan luat cung hay khong
3. record-done    : Ghi tron bo 6 hang muc bat buoc sau khi xong viec:
                    (1) Log, (2) Task, (3) Memory, (4) Error, (5) Chung cat loi, (6) Kinh nghiem
4. audit          : Kiem toan su day du cua Rule_for_Agents & muc do tuan thu toan Tap doan
"""

import argparse
import json
import re
import sys
import unicodedata
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

GROUP_ROOT = Path(__file__).resolve().parents[2]
RULE_ROOT = GROUP_ROOT / "Rule_for_Agents"
MANIFEST_PATH = RULE_ROOT / "rules_manifest.json"
LEDGER_DIR = GROUP_ROOT / "00-HE-THONG-THONG-TIN-CHUNG" / "06-KY-UC-VA-KINH-NGHIEM"
ERRORS_JSON = GROUP_ROOT / "00-HE-THONG-THONG-TIN-CHUNG" / "02-CHUNG-CAT-LOI" / "errors_registry.json"
ERRORS_MD = GROUP_ROOT / "00-HE-THONG-THONG-TIN-CHUNG" / "02-CHUNG-CAT-LOI" / "CORPORATE_ERRORS.md"
COMPANY_CFG = GROUP_ROOT / "00-HE-THONG-THONG-TIN-CHUNG" / "01-DINH-HUONG-TAM-NHIN" / "company.config.json"

HARD_FILENAME_REGEX = re.compile(
    r"^[A-Za-z0-9-]+_[A-Za-z0-9-]+_PHONG-[A-Za-z0-9-]+_(0[1-9]|[12][0-9]|3[01])_(0[1-9]|1[0-2])_[0-9]{4}\.[A-Za-z0-9]+$"
)


def strip_vi(text: str) -> str:
    text = text.replace("đ", "d").replace("Đ", "D")
    nfkd = unicodedata.normalize("NFKD", text)
    ascii_only = "".join(ch for ch in nfkd if not unicodedata.combining(ch))
    cleaned = re.sub(r"[^A-Za-z0-9-]+", "-", ascii_only).strip("-")
    return re.sub(r"-{2,}", "-", cleaned) or "Item"


def build_compliant_filename(
    title: str,
    agent_name: str,
    dept_code_or_name: str,
    ext: str = "md",
    date_str: Optional[str] = None,
) -> str:
    t = strip_vi(title)
    a = strip_vi(agent_name)
    d_raw = strip_vi(dept_code_or_name).upper()
    if d_raw.startswith("PHONG-"):
        d = d_raw
    else:
        d = f"PHONG-{d_raw}"
    dt = date_str.strip() if date_str else datetime.now().strftime("%d_%m_%Y")
    clean_ext = re.sub(r"[^A-Za-z0-9]", "", ext.lstrip(".")) or "md"
    return f"{t}_{a}_{d}_{dt}.{clean_ext}"


def validate_filename(filename: str) -> Tuple[bool, str]:
    base = Path(filename).name
    if HARD_FILENAME_REGEX.match(base):
        return True, f"HOP LE: '{base}' dat 100% luat cung <TenFile>_<TenAgent>_PHONG-<XXX>_<DD_MM_YYYY>.<ext>."
    return (
        False,
        f"VI PHAM LUAT CUNG: '{base}' khong dung chuan <TenFileHoacBaoCao>_<TenAgent>_PHONG-<XXX>_<DD_MM_YYYY>.<ext> "
        f"(VD: BaoCaoKPI_ThanhTung_PHONG-MKT_30_11_2026.md).",
    )


def _read_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def _append_jsonl(path: Path, obj: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(obj, ensure_ascii=False) + "\n")


def record_task_completion(
    dept_id: str,
    agent_label: str,
    task_id: str,
    status: str,
    summary: str,
    memory_note: str,
    error_note: str = "NONE",
    lesson_learned: str = "",
    model_used: str = "",
    output_file: str = "",
    distill_error_title: str = "",
    distill_root_cause: str = "",
    distill_guardrail: str = "",
) -> Dict[str, Any]:
    now_iso = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    today_dmy = datetime.now().strftime("%d_%m_%Y")

    cfg = _read_json(COMPANY_CFG, {"departments_registry": []})
    dept_entry = next((d for d in cfg.get("departments_registry", []) if d["id"] == dept_id or d["code"] == dept_id), None)
    dept_name = dept_entry["name"] if dept_entry else dept_id
    dept_rel_path = dept_entry["path"] if dept_entry else None

    file_check = {"checked": False, "valid": True, "detail": "Khong chi dinh file dau ra."}
    if output_file:
        ok, msg = validate_filename(output_file)
        file_check = {"checked": True, "valid": ok, "detail": msg}

    # 1. LOG (Central + Department)
    log_entry = {
        "record_id": f"POST-{datetime.now().strftime('%Y%m%d%H%M%S')}",
        "timestamp": now_iso,
        "date_dmy": today_dmy,
        "department_id": dept_entry["id"] if dept_entry else dept_id,
        "department_name": dept_name,
        "agent": agent_label,
        "task_id": task_id,
        "status": status,
        "model_used": model_used or "unspecified",
        "output_file": output_file,
        "filename_compliant": file_check["valid"],
        "summary": summary,
        "memory": memory_note,
        "error": error_note or "NONE",
        "distilled_error_id": None,
        "lesson_learned": lesson_learned or "Đã hoàn thành đúng chuẩn và lưu nhật ký kiểm chứng.",
    }

    # 5. CHUNG CAT LOI (Distill Error if provided)
    distilled_id = None
    if distill_error_title.strip():
        err_reg = _read_json(ERRORS_JSON, {"schema_version": "1.0.0", "errors": []})
        err_list = err_reg.get("errors", [])
        distilled_id = f"ERR-{len(err_list) + 1:03d}"
        new_err = {
            "id": distilled_id,
            "title": distill_error_title.strip(),
            "department": dept_entry["id"] if dept_entry else dept_id,
            "severity": "HIGH",
            "symptom": error_note or distill_error_title.strip(),
            "root_cause": distill_root_cause.strip() or error_note or "Phát sinh trong quá trình thực thi tác vụ.",
            "guardrail": distill_guardrail.strip() or "Kiểm tra điều kiện đầu vào trước khi thực thi.",
            "reusable_for_future_companies": True,
            "status": "DISTILLED_ACTIVE",
            "recorded_at": now_iso,
        }
        err_list.append(new_err)
        err_reg["errors"] = err_list
        _write_json(ERRORS_JSON, err_reg)
        if ERRORS_MD.exists():
            with open(ERRORS_MD, "a", encoding="utf-8") as mf:
                mf.write(
                    f"\n### {distilled_id} — {new_err['title']}\n"
                    f"- **Phòng phát sinh:** `{new_err['department']}` ({now_iso})\n"
                    f"- **Nguyên nhân gốc:** {new_err['root_cause']}\n"
                    f"- **Rào chắn phòng ngừa:** {new_err['guardrail']}\n"
                )
        log_entry["distilled_error_id"] = distilled_id

    LEDGER_DIR.mkdir(parents=True, exist_ok=True)
    _append_jsonl(LEDGER_DIR / "TASK_EXECUTION_LOGS.jsonl", log_entry)

    # 3. MEMORY (Central + Department)
    mem_entry = {
        "timestamp": now_iso,
        "department_id": log_entry["department_id"],
        "department_name": dept_name,
        "agent": agent_label,
        "task_id": task_id,
        "memory": memory_note,
    }
    _append_jsonl(LEDGER_DIR / "CORPORATE_MEMORY.jsonl", mem_entry)

    if dept_rel_path:
        dept_dir = GROUP_ROOT / dept_rel_path
        _append_jsonl(dept_dir / "BAO-CAO" / "POST_TASK_LOGS.jsonl", log_entry)
        dept_mem_md = dept_dir / "BAO-CAO" / "DEPARTMENT_MEMORY.md"
        dept_mem_md.parent.mkdir(parents=True, exist_ok=True)
        if not dept_mem_md.exists():
            dept_mem_md.write_text(f"# SỔ KÝ ỨC & KINH NGHIỆM — {dept_name}\n\n", encoding="utf-8")
        with open(dept_mem_md, "a", encoding="utf-8") as df:
            df.write(
                f"- **[{now_iso}] `{task_id}` ({agent_label} · {status}):** "
                f"Memory: {memory_note} | Error: {error_note or 'NONE'} | Kinh nghiệm: {log_entry['lesson_learned']}\n"
            )

        # 2. TASK update in agent_tasks.json if task_id matches
        tasks_path = dept_dir / "YEU-CAU" / "agent_tasks.json"
        if tasks_path.exists():
            t_store = _read_json(tasks_path, {"tasks": []})
            changed = False
            for t in t_store.get("tasks", []):
                if t.get("task_id") == task_id:
                    t["status"] = status
                    if status in ("COMPLETED", "DIRECTOR_RESOLVED"):
                        t["progress_pct"] = 100
                    if status in ("AGENT_ERROR", "CANNOT_HANDLE", "DELAYED"):
                        t["reported_to_director"] = True
                        t["issue_reason"] = error_note
                    t["updated_at"] = now_iso
                    changed = True
                    break
            if changed:
                _write_json(tasks_path, t_store)

    # 6. KINH NGHIEM (Lessons Learned Registry)
    lessons_path = LEDGER_DIR / "LESSONS_LEARNED.json"
    lessons_reg = _read_json(lessons_path, {"schema_version": "1.0.0", "lessons": []})
    lesson_item = {
        "lesson_id": f"LSN-{len(lessons_reg.get('lessons', [])) + 1:03d}",
        "timestamp": now_iso,
        "department_id": log_entry["department_id"],
        "department_name": dept_name,
        "agent": agent_label,
        "task_id": task_id,
        "lesson": log_entry["lesson_learned"],
        "related_error": error_note or "NONE",
        "distilled_error_id": distilled_id,
    }
    lessons_reg["lessons"] = [lesson_item] + lessons_reg.get("lessons", [])
    _write_json(lessons_path, lessons_reg)

    return {
        "ok": True,
        "record": log_entry,
        "filename_check": file_check,
        "lesson_created": lesson_item,
        "distilled_error_id": distilled_id,
    }


def audit_compliance() -> Dict[str, Any]:
    manifest = _read_json(MANIFEST_PATH, {})
    missing_core: List[str] = []
    for rel in manifest.get("mandatory_pre_execution_files", []):
        if not (GROUP_ROOT / rel).exists():
            missing_core.append(rel)

    missing_depts: List[str] = []
    for d in manifest.get("department_rules", []):
        if not (GROUP_ROOT / d["rule_file"]).exists():
            missing_depts.append(d["rule_file"])

    logs_path = LEDGER_DIR / "TASK_EXECUTION_LOGS.jsonl"
    logs_count = 0
    non_compliant_files: List[str] = []
    if logs_path.exists():
        for line in logs_path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            logs_count += 1
            try:
                obj = json.loads(line)
                if obj.get("output_file") and not obj.get("filename_compliant", True):
                    non_compliant_files.append(obj["output_file"])
            except Exception:
                pass

    lessons = _read_json(LEDGER_DIR / "LESSONS_LEARNED.json", {"lessons": []}).get("lessons", [])
    verdict = "PASS" if (not missing_core and not missing_depts and not non_compliant_files) else "NEEDS_ATTENTION"
    return {
        "verdict": verdict,
        "rule_hub": str(RULE_ROOT),
        "missing_core_rules": missing_core,
        "missing_department_rules": missing_depts,
        "total_post_task_logs": logs_count,
        "total_lessons_learned": len(lessons),
        "non_compliant_output_files": non_compliant_files,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="NextAI Agent Rule Enforcer (Rule_for_Agents)")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_build = sub.add_parser("build-name")
    p_build.add_argument("--title", required=True)
    p_build.add_argument("--agent", required=True)
    p_build.add_argument("--dept", required=True)
    p_build.add_argument("--ext", default="md")
    p_build.add_argument("--date", default=None)

    p_val = sub.add_parser("validate-name")
    p_val.add_argument("--filename", required=True)

    p_rec = sub.add_parser("record-done")
    p_rec.add_argument("--dept", required=True)
    p_rec.add_argument("--agent", required=True)
    p_rec.add_argument("--task-id", required=True)
    p_rec.add_argument("--status", default="COMPLETED")
    p_rec.add_argument("--summary", required=True)
    p_rec.add_argument("--memory", required=True)
    p_rec.add_argument("--error", default="NONE")
    p_rec.add_argument("--lesson", required=True)
    p_rec.add_argument("--model", default="")
    p_rec.add_argument("--output-file", default="")
    p_rec.add_argument("--distill-error-title", default="")
    p_rec.add_argument("--distill-root-cause", default="")
    p_rec.add_argument("--distill-guardrail", default="")

    sub.add_parser("audit")

    args = parser.parse_args()
    if args.cmd == "build-name":
        out = build_compliant_filename(args.title, args.agent, args.dept, args.ext, args.date)
        print(json.dumps({"ok": True, "filename": out}, ensure_ascii=False))
    elif args.cmd == "validate-name":
        ok, msg = validate_filename(args.filename)
        print(json.dumps({"ok": ok, "message": msg}, ensure_ascii=False))
        sys.exit(0 if ok else 1)
    elif args.cmd == "record-done":
        res = record_task_completion(
            dept_id=args.dept,
            agent_label=args.agent,
            task_id=args.task_id,
            status=args.status,
            summary=args.summary,
            memory_note=args.memory,
            error_note=args.error,
            lesson_learned=args.lesson,
            model_used=args.model,
            output_file=args.output_file,
            distill_error_title=args.distill_error_title,
            distill_root_cause=args.distill_root_cause,
            distill_guardrail=args.distill_guardrail,
        )
        print(json.dumps(res, ensure_ascii=False, indent=2))
    elif args.cmd == "audit":
        print(json.dumps(audit_compliance(), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
