#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
NEXTAI AGENT RULE ENFORCER (v5.8 — Strict Evidence & Integrity Audit)
=====================================================================
Cong cu bat buoc cho 100% AI Agents (moi model) trong Tap doan NextAI:
1. build-name     : Sinh ten file/bao cao dung luat cung <TenFile>_<TenAgent>_PHONG-<XXX>_<DD_MM_YYYY>.<ext>
2. validate-name  : Kiem dinh ten file co dat chuan luat cung hay khong
3. record-done    : Ghi nguyen tu (atomic) tron bo 6 hang muc bat buoc sau khi xong viec:
                    (1) Log, (2) Task, (3) Memory, (4) Error, (5) Chung cat loi, (6) Kinh nghiem
                    -> Bao rieng trang thai tung hang muc; kiem tra ton tai task_id & bang chung file!
4. audit          : Kiem toan nghiem ngat toan Tap doan:
                    - Kiem tra du luat loi & luat 10 phong
                    - Phat hien dong JSONL hong (KHONG bo qua im lang!)
                    - Doi chieu 100% task COMPLETED/DIRECTOR_RESOLVED (LIVE) co du ban ghi 6 hang muc hay khong
                    - Kiem tra ten file dau ra dung chuan cung
"""

import argparse
import errno
import json
import os
import re
import secrets
import sys
import time
import unicodedata
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple, TypeVar

T = TypeVar("T")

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
    d = d_raw if d_raw.startswith("PHONG-") else f"PHONG-{d_raw}"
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


def _with_file_lock(target_path: Path, fn: Callable[[], T], timeout_sec: float = 5.0, stale_sec: float = 15.0) -> T:
    """Cross-process exclusive `.lock` matching rules-service.ts / event-projector.ts / runtime-coordinator.mjs."""
    target_path.parent.mkdir(parents=True, exist_ok=True)
    lock_path = Path(f"{target_path}.lock")
    deadline = time.monotonic() + timeout_sec
    acquired = False
    while True:
        try:
            fd = os.open(str(lock_path), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            try:
                os.write(fd, f"{os.getpid()}:{int(time.time() * 1000)}\n".encode("utf-8"))
            finally:
                os.close(fd)
            acquired = True
            break
        except OSError as exc:
            if exc.errno != errno.EEXIST:
                raise
            try:
                st = lock_path.stat()
                if time.time() - st.st_mtime > stale_sec:
                    try:
                        lock_path.unlink()
                    except OSError:
                        pass
                    continue
            except OSError:
                continue
            if time.monotonic() >= deadline:
                raise TimeoutError(f"Timed out waiting for file lock: {lock_path}")
            time.sleep(0.02)
    try:
        return fn()
    finally:
        if acquired:
            try:
                lock_path.unlink()
            except OSError:
                pass


def _write_json_atomic(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.{secrets.token_hex(3)}.tmp")
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        for attempt in range(6):
            try:
                os.replace(tmp, path)
                return
            except PermissionError:
                if attempt == 5:
                    raise
                time.sleep(0.02 * (attempt + 1))
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def _append_jsonl(path: Path, obj: Dict[str, Any]) -> None:
    def _do_append() -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "a", encoding="utf-8") as f:
            f.write(json.dumps(obj, ensure_ascii=False) + "\n")

    _with_file_lock(path, _do_append)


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
    allow_ad_hoc: bool = False,
) -> Dict[str, Any]:
    now_iso = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    today_dmy = datetime.now().strftime("%d_%m_%Y")

    cfg = _read_json(COMPANY_CFG, {"departments_registry": []})
    dept_entry = next(
        (d for d in cfg.get("departments_registry", []) if d["id"] == dept_id or d["code"] == dept_id),
        None,
    )
    if not dept_entry:
        return {"ok": False, "error": f"Khong tim thay phong ban '{dept_id}' trong company.config.json."}

    dept_name = dept_entry["name"]
    dept_rel_path = dept_entry["path"]
    dept_dir = GROUP_ROOT / dept_rel_path

    # Per-item obligation report (Finding #5 — never hide missing task/file under a single ok:true!)
    obligations: Dict[str, Dict[str, Any]] = {
        "filename": {"ok": True, "detail": "Khong dinh kem file dau ra."},
        "task": {"ok": False, "detail": "Chua kiem tra."},
        "log": {"ok": False, "detail": ""},
        "memory": {"ok": False, "detail": ""},
        "error": {"ok": True, "detail": error_note or "NONE"},
        "distill_error": {"ok": True, "detail": "Khong phat sinh loi moi can chung cat."},
        "lesson_learned": {"ok": False, "detail": ""},
    }

    if output_file:
        fn_ok, fn_msg = validate_filename(output_file)
        obligations["filename"] = {"ok": fn_ok, "detail": fn_msg}
        # Verify physical file exists if path provided or check inside department BAO-CAO / SAN-PHAM
        candidate = Path(output_file)
        exists_on_disk = candidate.exists() or (GROUP_ROOT / output_file).exists() or (dept_dir / "BAO-CAO" / candidate.name).exists() or (dept_dir / "SAN-PHAM" / candidate.name).exists()
        obligations["filename"]["exists_on_disk"] = exists_on_disk

    # Check task existence in department agent_tasks.json
    tasks_path = dept_dir / "YEU-CAU" / "agent_tasks.json"
    t_store = _read_json(tasks_path, {"schema_version": "1.1.0", "department_id": dept_entry["id"], "tasks": []})
    matched_task = next((t for t in t_store.get("tasks", []) if t.get("task_id") == task_id), None)

    if matched_task:
        matched_task["status"] = status
        matched_task["data_origin"] = "LIVE"
        matched_task["executed_model"] = model_used or matched_task.get("executed_model", "")
        if output_file:
            matched_task["output_artifact_path"] = output_file
        matched_task["output_summary"] = summary
        if status in ("COMPLETED", "DIRECTOR_RESOLVED"):
            matched_task["progress_pct"] = 100
            matched_task["execution_stage"] = "SUCCEEDED"
        elif status in ("AGENT_ERROR", "CANNOT_HANDLE", "DELAYED"):
            matched_task["reported_to_director"] = True
            matched_task["issue_reason"] = error_note
            matched_task["execution_stage"] = "FAILED" if status == "AGENT_ERROR" else "BLOCKED_CAPABILITY"
        matched_task["updated_at"] = now_iso
        _write_json_atomic(tasks_path, t_store)
        obligations["task"] = {"ok": True, "detail": f"Da cap nhat task '{task_id}' trong {tasks_path.relative_to(GROUP_ROOT)}."}
    elif allow_ad_hoc:
        obligations["task"] = {"ok": True, "detail": f"Ghi nhan ad-hoc task '{task_id}' (khong co san trong agent_tasks.json)."}
    else:
        obligations["task"] = {
            "ok": False,
            "detail": f"KHONG TIM THAY task_id '{task_id}' trong {dept_entry['name']}/YEU-CAU/agent_tasks.json (dung --allow-ad-hoc neu la viec dot xuat ngoai bang).",
        }

    # 1. LOG
    log_entry = {
        "record_id": f"POST-{datetime.now().strftime('%Y%m%d%H%M%S')}-{secrets.token_hex(4).upper()}",
        "timestamp": now_iso,
        "date_dmy": today_dmy,
        "department_id": dept_entry["id"],
        "department_name": dept_name,
        "agent": agent_label,
        "task_id": task_id,
        "status": status,
        "model_used": model_used or "unspecified",
        "output_file": output_file,
        "filename_compliant": obligations["filename"]["ok"],
        "summary": summary,
        "memory": memory_note,
        "error": error_note or "NONE",
        "distilled_error_id": None,
        "lesson_learned": lesson_learned.strip(),
    }

    # 5. CHUNG CAT LOI
    distilled_id = None
    if distill_error_title.strip():
        err_reg = _read_json(ERRORS_JSON, {"schema_version": "1.0.0", "errors": []})
        err_list = err_reg.get("errors", [])
        distilled_id = f"ERR-{len(err_list) + 1:03d}"
        new_err = {
            "id": distilled_id,
            "title": distill_error_title.strip(),
            "department": dept_entry["id"],
            "severity": "HIGH",
            "symptom": error_note or distill_error_title.strip(),
            "root_cause": distill_root_cause.strip() or error_note or "Phat sinh trong qua trinh thuc thi tac vu.",
            "guardrail": distill_guardrail.strip() or "Kiem tra dieu kien dau vao truoc khi thuc thi.",
            "reusable_for_future_companies": True,
            "status": "DISTILLED_ACTIVE",
            "recorded_at": now_iso,
        }
        err_list.append(new_err)
        err_reg["errors"] = err_list
        _write_json_atomic(ERRORS_JSON, err_reg)
        if ERRORS_MD.exists():
            with open(ERRORS_MD, "a", encoding="utf-8") as mf:
                mf.write(
                    f"\n### {distilled_id} — {new_err['title']}\n"
                    f"- **Phòng phát sinh:** `{new_err['department']}` ({now_iso})\n"
                    f"- **Nguyên nhân gốc:** {new_err['root_cause']}\n"
                    f"- **Rào chắn phòng ngừa:** {new_err['guardrail']}\n"
                )
        log_entry["distilled_error_id"] = distilled_id
        obligations["distill_error"] = {"ok": True, "detail": f"Da chung cat thanh {distilled_id}."}

    LEDGER_DIR.mkdir(parents=True, exist_ok=True)
    _append_jsonl(LEDGER_DIR / "TASK_EXECUTION_LOGS.jsonl", log_entry)
    _append_jsonl(dept_dir / "BAO-CAO" / "POST_TASK_LOGS.jsonl", log_entry)
    obligations["log"] = {"ok": True, "detail": f"Da ghi {log_entry['record_id']} vao so trung tam & so phong."}

    # 3. MEMORY
    if memory_note.strip():
        _append_jsonl(
            LEDGER_DIR / "CORPORATE_MEMORY.jsonl",
            {
                "timestamp": now_iso,
                "department_id": dept_entry["id"],
                "department_name": dept_name,
                "agent": agent_label,
                "task_id": task_id,
                "memory": memory_note.strip(),
            },
        )
        dept_mem_md = dept_dir / "BAO-CAO" / "DEPARTMENT_MEMORY.md"
        dept_mem_md.parent.mkdir(parents=True, exist_ok=True)
        if not dept_mem_md.exists():
            dept_mem_md.write_text(f"# SỔ KÝ ỨC & KINH NGHIỆM — {dept_name}\n\n", encoding="utf-8")
        with open(dept_mem_md, "a", encoding="utf-8") as df:
            df.write(
                f"- **[{now_iso}] `{task_id}` ({agent_label} · {status}):** "
                f"Memory: {memory_note.strip()} | Error: {error_note or 'NONE'} | Kinh nghiệm: {lesson_learned.strip()}\n"
            )
        obligations["memory"] = {"ok": True, "detail": "Da luu ky uc dai han vao CORPORATE_MEMORY & DEPARTMENT_MEMORY."}
    else:
        obligations["memory"] = {"ok": False, "detail": "Thieu noi dung Memory."}

    # 6. KINH NGHIEM
    lesson_item = None
    if lesson_learned.strip():
        lessons_path = LEDGER_DIR / "LESSONS_LEARNED.json"
        lessons_reg = _read_json(lessons_path, {"schema_version": "1.0.0", "lessons": []})
        lesson_item = {
            "lesson_id": f"LSN-{len(lessons_reg.get('lessons', [])) + 1:03d}",
            "timestamp": now_iso,
            "department_id": dept_entry["id"],
            "department_name": dept_name,
            "agent": agent_label,
            "task_id": task_id,
            "lesson": lesson_learned.strip(),
            "related_error": error_note or "NONE",
            "distilled_error_id": distilled_id,
        }
        lessons_reg["lessons"] = [lesson_item] + lessons_reg.get("lessons", [])
        _write_json_atomic(lessons_path, lessons_reg)
        obligations["lesson_learned"] = {"ok": True, "detail": f"Da luu {lesson_item['lesson_id']}."}
    else:
        obligations["lesson_learned"] = {"ok": False, "detail": "Thieu noi dung Kinh nghiem (lesson_learned)."}

    all_ok = all(item["ok"] for item in obligations.values())
    return {
        "ok": all_ok,
        "obligations": obligations,
        "record": log_entry,
        "lesson_created": lesson_item,
        "distilled_error_id": distilled_id,
    }


def audit_compliance() -> Dict[str, Any]:
    manifest = _read_json(MANIFEST_PATH, {})
    cfg = _read_json(COMPANY_CFG, {"departments_registry": []})

    missing_core = [rel for rel in manifest.get("mandatory_pre_execution_files", []) if not (GROUP_ROOT / rel).exists()]
    missing_depts = [d["rule_file"] for d in manifest.get("department_rules", []) if not (GROUP_ROOT / d["rule_file"]).exists()]

    logs_path = LEDGER_DIR / "TASK_EXECUTION_LOGS.jsonl"
    logs_count = 0
    logged_task_ids = set()
    corrupted_jsonl_lines: List[Dict[str, Any]] = []
    non_compliant_files: List[str] = []
    incomplete_log_records: List[str] = []

    if logs_path.exists():
        for line_no, line in enumerate(logs_path.read_text(encoding="utf-8").splitlines(), start=1):
            if not line.strip():
                continue
            try:
                obj = json.loads(line)
                logs_count += 1
                tid = obj.get("task_id")
                if tid:
                    logged_task_ids.add(tid)
                if obj.get("output_file"):
                    ok_fn, _ = validate_filename(obj["output_file"])
                    if not ok_fn or obj.get("filename_compliant") is False:
                        non_compliant_files.append(obj["output_file"])
                # Check all mandatory fields exist in log record
                if not obj.get("summary") or not obj.get("memory") or not obj.get("lesson_learned") or obj.get("error") is None:
                    incomplete_log_records.append(f"line {line_no} ({tid})")
            except Exception as exc:
                corrupted_jsonl_lines.append({"file": "TASK_EXECUTION_LOGS.jsonl", "line": line_no, "error": str(exc)})

    mem_path = LEDGER_DIR / "CORPORATE_MEMORY.jsonl"
    if mem_path.exists():
        for line_no, line in enumerate(mem_path.read_text(encoding="utf-8").splitlines(), start=1):
            if not line.strip():
                continue
            try:
                json.loads(line)
            except Exception as exc:
                corrupted_jsonl_lines.append({"file": "CORPORATE_MEMORY.jsonl", "line": line_no, "error": str(exc)})

    # Cross-check ALL COMPLETED / DIRECTOR_RESOLVED tasks across 10 departments (Finding #5!)
    completed_tasks_missing_post_log: List[Dict[str, Any]] = []
    completed_demo_seed_tasks: List[str] = []
    for d in cfg.get("departments_registry", []):
        tp = GROUP_ROOT / d["path"] / "YEU-CAU" / "agent_tasks.json"
        if not tp.exists():
            continue
        store = _read_json(tp, {"tasks": []})
        for t in store.get("tasks", []):
            if t.get("status") in ("COMPLETED", "DIRECTOR_RESOLVED"):
                tid = t.get("task_id", "")
                if tid not in logged_task_ids:
                    if t.get("data_origin") == "DEMO_SEED":
                        completed_demo_seed_tasks.append(tid)
                    else:
                        completed_tasks_missing_post_log.append(
                            {"task_id": tid, "department_id": d["id"], "title": t.get("title", "")}
                        )

    lessons = _read_json(LEDGER_DIR / "LESSONS_LEARNED.json", {"lessons": []}).get("lessons", [])
    has_failure = bool(
        missing_core
        or missing_depts
        or non_compliant_files
        or corrupted_jsonl_lines
        or incomplete_log_records
        or completed_tasks_missing_post_log
    )

    return {
        "verdict": "FAIL" if has_failure else "PASS",
        "rule_hub": str(RULE_ROOT),
        "missing_core_rules": missing_core,
        "missing_department_rules": missing_depts,
        "total_post_task_logs": logs_count,
        "total_lessons_learned": len(lessons),
        "corrupted_jsonl_lines": corrupted_jsonl_lines,
        "incomplete_log_records": incomplete_log_records,
        "non_compliant_output_files": non_compliant_files,
        "completed_tasks_missing_post_log": completed_tasks_missing_post_log,
        "completed_demo_seed_tasks_flagged": completed_demo_seed_tasks,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="NextAI Agent Rule Enforcer v5.8")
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
    p_rec.add_argument("--allow-ad-hoc", action="store_true")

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
            allow_ad_hoc=args.allow_ad_hoc,
        )
        print(json.dumps(res, ensure_ascii=False, indent=2))
        sys.exit(0 if res.get("ok") else 1)
    elif args.cmd == "audit":
        res = audit_compliance()
        print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
