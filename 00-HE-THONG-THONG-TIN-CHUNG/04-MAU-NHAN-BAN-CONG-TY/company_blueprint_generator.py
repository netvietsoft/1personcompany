#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
NEXTAI 1-PERSON COMPANY BLUEPRINT GENERATOR
===========================================
Nhan ban Cong ty Mau NextAI sang 1 cong ty moi voi ten thuong hieu, Chu tich,
nganh nghe, danh sach phong ban Orchestrator va bo tri thuc chung cat (Loi + Quy trinh)
duoc ke thua 100% tu Tap doan NextAI.
"""

import argparse
import json
import os
import shutil
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional


GROUP_ROOT = Path(__file__).resolve().parents[2]
PRESETS_PATH = Path(__file__).resolve().parent / "industry_presets.json"
SOURCE_CONFIG_PATH = GROUP_ROOT / "00-HE-THONG-THONG-TIN-CHUNG" / "01-DINH-HUONG-TAM-NHIN" / "company.config.json"


def load_json(path: Path) -> Dict[str, Any]:
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def preview_blueprint(
    company_name: str,
    chairman_name: str,
    preset_key: str,
    selected_departments: Optional[List[str]] = None,
) -> Dict[str, Any]:
    presets = load_json(PRESETS_PATH)["presets"]
    src_cfg = load_json(SOURCE_CONFIG_PATH)
    preset = presets.get(preset_key, presets["tech_media_ai"])
    dept_ids = selected_departments or preset["departments"]
    # Always guarantee Chairman Office, Independent Audit, CEO & HR exist for governance safety
    for required_id in ("orch-vp-chu-tich", "orch-ban-giam-sat", "orch-ceo", "orch-nhan-su"):
        if required_id not in dept_ids:
            dept_ids = [required_id] + dept_ids

    dept_entries = [d for d in src_cfg["departments_registry"] if d["id"] in dept_ids]
    slug = "".join(ch.lower() if ch.isalnum() else "-" for ch in company_name).strip("-") or "new-company"
    pkg_slug = "".join(ch.lower() for ch in company_name if ch.isalnum()) or "newcorp"

    errors_count = len(
        load_json(GROUP_ROOT / "00-HE-THONG-THONG-TIN-CHUNG" / "02-CHUNG-CAT-LOI" / "errors_registry.json").get("errors", [])
    )
    playbooks_count = len(
        load_json(GROUP_ROOT / "00-HE-THONG-THONG-TIN-CHUNG" / "03-CHUNG-CAT-QUY-TRINH" / "playbooks_registry.json").get("playbooks", [])
    )

    return {
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "company_id": f"{slug}-1person-corp",
        "company_name": company_name,
        "chairman_name": chairman_name,
        "preset_key": preset_key,
        "preset_label": preset["label"],
        "package_root": f"com.{pkg_slug}.solution",
        "departments_count": len(dept_entries),
        "departments": dept_entries,
        "inherited_distilled_errors": errors_count,
        "inherited_proven_playbooks": playbooks_count,
        "cli_command": (
            f'python "00-HE-THONG-THONG-TIN-CHUNG/04-MAU-NHAN-BAN-CONG-TY/company_blueprint_generator.py" '
            f'--name "{company_name}" --chairman "{chairman_name}" --preset {preset_key} --output "F:\\COMPANIES\\{slug.upper()}"'
        ),
    }


def generate_company_instance(
    company_name: str,
    chairman_name: str,
    output_dir: Path,
    preset_key: str = "tech_media_ai",
    selected_departments: Optional[List[str]] = None,
) -> Dict[str, Any]:
    plan = preview_blueprint(company_name, chairman_name, preset_key, selected_departments)
    output_dir = output_dir.resolve()
    if output_dir == GROUP_ROOT:
        raise ValueError("Thư mục đích không được trùng với thư mục gốc Tập đoàn mẫu.")
    output_dir.mkdir(parents=True, exist_ok=True)

    # 1. Copy centralized Rule_for_Agents, distilled knowledge, memory/lessons ledger, shared multi-model skills & corporate tools/portal
    copy_pairs = [
        ("Rule_for_Agents", "Rule_for_Agents"),
        ("scripts", "scripts"),
        (".agents/skills", ".agents/skills"),
        (".github", ".github"),
        ("00-HE-THONG-THONG-TIN-CHUNG/02-CHUNG-CAT-LOI", "00-HE-THONG-THONG-TIN-CHUNG/02-CHUNG-CAT-LOI"),
        ("00-HE-THONG-THONG-TIN-CHUNG/03-CHUNG-CAT-QUY-TRINH", "00-HE-THONG-THONG-TIN-CHUNG/03-CHUNG-CAT-QUY-TRINH"),
        ("00-HE-THONG-THONG-TIN-CHUNG/04-MAU-NHAN-BAN-CONG-TY", "00-HE-THONG-THONG-TIN-CHUNG/04-MAU-NHAN-BAN-CONG-TY"),
        ("00-HE-THONG-THONG-TIN-CHUNG/06-KY-UC-VA-KINH-NGHIEM", "00-HE-THONG-THONG-TIN-CHUNG/06-KY-UC-VA-KINH-NGHIEM"),
        ("00-TAI-NGUYEN-TAP-DOAN", "00-TAI-NGUYEN-TAP-DOAN"),
        ("00-BAO-CAO-CHU-TICH/web-portal", "00-BAO-CAO-CHU-TICH/web-portal"),
    ]
    ignore_fn = shutil.ignore_patterns("node_modules", ".next", "__pycache__", ".env.local")
    for rel_src, rel_dst in copy_pairs:
        src = GROUP_ROOT / rel_src
        dst = output_dir / rel_dst
        if src.exists():
            shutil.copytree(src, dst, dirs_exist_ok=True, ignore=ignore_fn)

    # 2. Write customized company.config.json & vision
    src_cfg = load_json(SOURCE_CONFIG_PATH)
    new_cfg = dict(src_cfg)
    new_cfg["company_id"] = plan["company_id"]
    new_cfg["company_name"] = company_name
    new_cfg["legal_display_name"] = f"Công ty Tự chủ 1 Người {company_name}"
    new_cfg["is_reference_template"] = False
    new_cfg["runtime_mode"] = "LIVE"
    new_cfg["cloned_from_template"] = src_cfg["company_id"]
    new_cfg["cloned_at"] = plan["generated_at"]
    new_cfg["chairman"]["name"] = chairman_name
    new_cfg["brand"]["primary_name"] = company_name
    new_cfg["brand"]["package_root"] = plan["package_root"]
    new_cfg["departments_registry"] = plan["departments"]

    save_json(
        output_dir / "00-HE-THONG-THONG-TIN-CHUNG" / "01-DINH-HUONG-TAM-NHIN" / "company.config.json",
        new_cfg,
    )
    vision_path = output_dir / "00-HE-THONG-THONG-TIN-CHUNG" / "01-DINH-HUONG-TAM-NHIN" / "VISION_MISSION_PRODUCTS.md"
    vision_path.write_text(
        f"# HỒ SƠ TẦM NHÌN & ĐỊNH HƯỚNG — {company_name}\n\n"
        f"- **Chủ tịch:** {chairman_name}\n"
        f"- **Nhân bản từ Công ty Mẫu:** NextAI Group OS v5.8 ({plan['generated_at']})\n"
        f"- **Mô hình ngành:** {plan['preset_label']}\n"
        f"- **Số Orchestrator phòng ban:** {plan['departments_count']} (Không giới hạn số lượng AI Agents)\n"
        f"- **Tri thức kế thừa:** {plan['inherited_distilled_errors']} lỗi đã chưng cất & {plan['inherited_proven_playbooks']} quy trình chuẩn.\n",
        encoding="utf-8",
    )

    # 3. Copy filtered Inter-Department Contracts
    dept_id_set = {d["id"] for d in plan["departments"]}
    contracts_src = GROUP_ROOT / "00-HE-THONG-THONG-TIN-CHUNG" / "05-LIEN-THONG-LIEN-PHONG" / "INTER_DEPARTMENT_CONTRACTS.json"
    if contracts_src.exists():
        c_data = load_json(contracts_src)
        filtered = [
            c for c in c_data.get("contracts", [])
            if (c["from_department"] in dept_id_set or c["from_department"] == "ALL_DEPARTMENTS")
            and (c["to_department"] in dept_id_set or c["to_department"] == "ALL_DEPARTMENTS")
        ]
        c_data["contracts"] = filtered
        save_json(
            output_dir / "00-HE-THONG-THONG-TIN-CHUNG" / "05-LIEN-THONG-LIEN-PHONG" / "INTER_DEPARTMENT_CONTRACTS.json",
            c_data,
        )
    (output_dir / "00-HE-THONG-THONG-TIN-CHUNG" / "05-LIEN-THONG-LIEN-PHONG" / "handoffs").mkdir(parents=True, exist_ok=True)

    # 4. Copy each selected Department Orchestrator skeleton cleanly
    std_subdirs = ["TAI-NGUYEN", "TOOLS", "YEU-CAU", "KPI", "SAN-PHAM", "BAO-CAO", "PHAN-BIEN", "LAM-LAI"]
    for d in plan["departments"]:
        src_dept = GROUP_ROOT / d["path"]
        dst_dept = output_dir / d["path"]
        dst_dept.mkdir(parents=True, exist_ok=True)
        for sub in std_subdirs:
            if (src_dept / sub).exists():
                shutil.copytree(src_dept / sub, dst_dept / sub, dirs_exist_ok=True)
            else:
                (dst_dept / sub).mkdir(parents=True, exist_ok=True)
        for fname in ("AGENTS.md", "department.manifest.json"):
            if (src_dept / fname).exists():
                shutil.copy2(src_dept / fname, dst_dept / fname)

    # 4b. Initialize clean BUSINESS DATA (IN / OUT) vault for the new company (never copying confidential template data)
    biz_in_dir = output_dir / "BUSINESS DATA" / "IN"
    biz_out_dir = output_dir / "BUSINESS DATA" / "OUT"
    biz_in_dir.mkdir(parents=True, exist_ok=True)
    biz_out_dir.mkdir(parents=True, exist_ok=True)
    biz_readme_src = GROUP_ROOT / "BUSINESS DATA" / "README.md"
    if biz_readme_src.exists():
        shutil.copy2(biz_readme_src, output_dir / "BUSINESS DATA" / "README.md")
    (biz_in_dir / "input_business_data.txt").write_text(
        f"Là nơi Chủ tịch {chairman_name} đưa data / import dữ liệu hiện có của {company_name} để vận hành và phân tích (AI Agents chỉ đọc).\n",
        encoding="utf-8",
    )
    (biz_out_dir / "Output_Business_data.txt").write_text(
        f"Là nơi lưu trữ dữ liệu đã làm sạch, chắt lọc, báo cáo sức khỏe doanh nghiệp, sản phẩm và thành phẩm của {company_name}.\n",
        encoding="utf-8",
    )

    # 5. Copy root control files & launcher bats
    for root_file in (
        "package.json",
        "README.md",
        ".gitignore",
        "AGENTS.md",
        "CLAUDE.md",
        "GEMINI.md",
        ".clinerules",
        ".cursorrules",
        "paseo.json",
        "MO_WEB_PORTAL_CHU_TICH.bat",
        "BAT_MYSQL_DOCKER.bat",
        "BAT_CLOUDFLARE_TUNNEL.bat",
        "CHAY_TOAN_TAP_DOAN.bat",
        "KHOI_DONG_ORCHESTRATORS.bat",
    ):
        src_rf = GROUP_ROOT / root_file
        if src_rf.exists():
            shutil.copy2(src_rf, output_dir / root_file)

    plan["output_dir"] = str(output_dir)
    plan["status"] = "GENERATED"
    return plan


def main() -> None:
    parser = argparse.ArgumentParser(description="Nhân bản Công ty Mẫu 1 Người NextAI sang công ty mới")
    parser.add_argument("--name", required=True, help="Tên thương hiệu công ty mới (VD: AlphaMedia)")
    parser.add_argument("--chairman", default="Tony Phạm", help="Tên Chủ tịch quản lý công ty")
    parser.add_argument("--preset", default="tech_media_ai", help="Mẫu ngành nghề (tech_media_ai, game_app_studio, ecommerce_dtc, b2b_ai_agency)")
    parser.add_argument("--output", help="Thư mục đích để tạo công ty mới (bỏ trống để chỉ xem trước kế hoạch)")
    parser.add_argument("--departments", help="Danh sách ID phòng ban tùy chọn, cách nhau bởi dấu phẩy")
    args = parser.parse_args()

    selected = [x.strip() for x in args.departments.split(",") if x.strip()] if args.departments else None
    if args.output:
        res = generate_company_instance(args.name, args.chairman, Path(args.output), args.preset, selected)
    else:
        res = preview_blueprint(args.name, args.chairman, args.preset, selected)
    print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
