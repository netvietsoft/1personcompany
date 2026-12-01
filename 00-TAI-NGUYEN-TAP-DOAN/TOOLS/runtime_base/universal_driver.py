#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
UNIVERSAL EXECUTION RUNTIME BASE (PASEO · CHROME DEVTOOLS · PLAYWRIGHT · LDPLAYER / ADB)
========================================================================================
Dung chung cho ca Web Portal (Local & Cloud) va Paseo Agents.
Tuan thu 100% ERR-003 (khong bao cao ao) va chong bypass CAPTCHA/2FA (dung lai bao Chu tich).
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

SCRIPT_DIR = Path(__file__).resolve().parent
CONFIG_PATH = SCRIPT_DIR / "runtime_config.json"

CAPTCHA_MARKERS = [
    "recaptcha",
    "hcaptcha",
    "cf-turnstile",
    "verify you are human",
    "xac minh ban khong phai robot",
    "xác minh bạn không phải robot",
    "slide to complete the puzzle",
    "kéo mảnh ghép",
    "captcha",
]


def load_config() -> Dict[str, Any]:
    if CONFIG_PATH.exists():
        try:
            return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {
        "execution_mode": "AUTO",
        "paseo": {"enabled": True, "host": "", "preferred_provider": "antigravity", "mode": "full-access"},
        "chrome_devtools": {"enabled": True, "cli_command": "chrome-devtools"},
        "playwright": {"enabled": True, "headless": False, "chrome_executable": "", "user_data_dir": ""},
        "ldplayer": {"enabled": True, "ldconsole_path": "", "adb_path": "", "default_index": 0},
        "safety": {"stop_on_captcha_or_2fa": True},
    }


def resolve_bin(name: str) -> Optional[str]:
    if not name:
        return None
    if os.path.isfile(name):
        return name
    for cand in (f"{name}.exe", f"{name}.cmd", f"{name}.bat", f"{name}.ps1", name):
        found = shutil.which(cand)
        if found:
            return found
    return None


def run_cmd(args: List[str], timeout: int = 30, cwd: Optional[str] = None) -> Tuple[int, str, str]:
    exe = resolve_bin(args[0]) or args[0]
    exec_args = [exe] + args[1:]
    if exe.lower().endswith(".ps1"):
        exec_args = ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", exe] + args[1:]
    try:
        proc = subprocess.run(
            exec_args,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            cwd=cwd,
        )
        return proc.returncode, (proc.stdout or "").strip(), (proc.stderr or "").strip()
    except subprocess.TimeoutExpired as e:
        return 124, "", f"Timeout sau {timeout}s: {e}"
    except Exception as e:
        return 1, "", str(e)


def find_chrome_executable(cfg: Dict[str, Any]) -> Optional[str]:
    custom = (cfg.get("playwright", {}).get("chrome_executable") or "").strip()
    if custom and os.path.isfile(custom):
        return custom
    candidates = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"),
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
    ]
    for c in candidates:
        if c and os.path.isfile(c):
            return c
    return None


def find_ldconsole(cfg: Dict[str, Any]) -> Optional[str]:
    custom = (cfg.get("ldplayer", {}).get("ldconsole_path") or os.environ.get("LDPLAYER_CONSOLE_PATH") or "").strip()
    if custom and os.path.isfile(custom):
        return custom
    candidates = [
        r"C:\LDPlayer\LDPlayer9\ldconsole.exe",
        r"D:\LDPlayer\LDPlayer9\ldconsole.exe",
        r"E:\LDPlayer\LDPlayer9\ldconsole.exe",
        r"F:\LDPlayer\LDPlayer9\ldconsole.exe",
        r"C:\LDPlayer\LDPlayer4.0\ldconsole.exe",
        r"D:\LDPlayer\LDPlayer4.0\ldconsole.exe",
        r"C:\LDPlayer\LDPlayer64\ldconsole.exe",
        r"C:\ChangZhi\dnplayer2\dnconsole.exe",
        r"D:\ChangZhi\dnplayer2\dnconsole.exe",
    ]
    for c in candidates:
        if os.path.isfile(c):
            return c
    return None


def find_adb(cfg: Dict[str, Any]) -> Optional[str]:
    custom = (cfg.get("ldplayer", {}).get("adb_path") or "").strip()
    if custom and os.path.isfile(custom):
        return custom
    ldc = find_ldconsole(cfg)
    if ldc:
        ld_adb = os.path.join(os.path.dirname(ldc), "adb.exe")
        if os.path.isfile(ld_adb):
            return ld_adb
    return resolve_bin("adb")


def probe_all() -> Dict[str, Any]:
    cfg = load_config()
    paseo_cfg = cfg.get("paseo", {})
    paseo_host = (os.environ.get("PASEO_HOST") or paseo_cfg.get("host") or "").strip()
    host_args = ["--host", paseo_host] if paseo_host else []

    # 1. Paseo Daemon & Providers
    paseo_bin = resolve_bin("paseo")
    paseo_info: Dict[str, Any] = {
        "installed": bool(paseo_bin),
        "binary": paseo_bin or "",
        "host": paseo_host or "127.0.0.1:6767 (Local Daemon)",
        "daemon_reachable": False,
        "providers": [],
        "active_agents": [],
    }
    if paseo_bin:
        rc_p, out_p, err_p = run_cmd(["paseo", "provider", "ls", "--json"] + host_args, timeout=12)
        if rc_p == 0 and out_p:
            try:
                raw_prov = json.loads(out_p)
                if isinstance(raw_prov, list):
                    paseo_info["daemon_reachable"] = True
                    paseo_info["providers"] = [
                        {
                            "id": p.get("provider") or p.get("id") or "",
                            "label": p.get("label") or p.get("provider") or "",
                            "status": p.get("status") or ("available" if p.get("available") else "unavailable"),
                            "available": str(p.get("status", "")).lower() == "available" or bool(p.get("available")),
                            "default_mode": p.get("defaultMode") or p.get("default_mode") or "",
                        }
                        for p in raw_prov
                    ]
            except Exception:
                # Fallback parse table output
                rc_t, out_t, _ = run_cmd(["paseo", "provider", "ls"] + host_args, timeout=10)
                if rc_t == 0 and "available" in out_t.lower():
                    paseo_info["daemon_reachable"] = True
                    for line in out_t.splitlines()[1:]:
                        cols = line.split()
                        if len(cols) >= 3:
                            paseo_info["providers"].append({
                                "id": cols[0],
                                "label": cols[1],
                                "status": cols[2],
                                "available": cols[2].lower() == "available",
                            })
        else:
            # Try plain table format if --json unsupported on version
            rc_t, out_t, err_t = run_cmd(["paseo", "provider", "ls"] + host_args, timeout=10)
            if rc_t == 0 and out_t:
                paseo_info["daemon_reachable"] = True
                for line in out_t.splitlines()[1:]:
                    cols = line.split()
                    if len(cols) >= 3:
                        paseo_info["providers"].append({
                            "id": cols[0],
                            "label": cols[1],
                            "status": cols[2],
                            "available": cols[2].lower() == "available",
                        })
            else:
                paseo_info["error"] = (err_t or err_p or "Không kết nối được Paseo daemon")[:200]

        rc_ls, out_ls, _ = run_cmd(["paseo", "ls", "--json"] + host_args, timeout=10)
        if rc_ls == 0 and out_ls:
            try:
                ags = json.loads(out_ls)
                if isinstance(ags, list):
                    paseo_info["daemon_reachable"] = True
                    paseo_info["active_agents"] = [
                        {
                            "id": a.get("id") or a.get("agentId") or "",
                            "name": a.get("name") or a.get("title") or "",
                            "provider": a.get("provider") or "",
                            "status": a.get("status") or "",
                            "cwd": a.get("cwd") or "",
                        }
                        for a in ags[:15]
                    ]
            except Exception:
                pass

    # 2. Chrome DevTools CLI
    cdt_bin = resolve_bin(cfg.get("chrome_devtools", {}).get("cli_command") or "chrome-devtools")
    cdt_info: Dict[str, Any] = {
        "installed": bool(cdt_bin),
        "binary": cdt_bin or "",
        "ready": False,
        "pages": [],
    }
    if cdt_bin:
        rc_c, out_c, err_c = run_cmd([cdt_bin, "list_pages"], timeout=12)
        if rc_c == 0:
            cdt_info["ready"] = True
            for line in out_c.splitlines():
                line_s = line.strip()
                if line_s and line_s[0].isdigit() and ":" in line_s:
                    cdt_info["pages"].append(line_s)
        else:
            cdt_info["error"] = (err_c or out_c)[:200]

    # 3. Playwright + Real Chrome
    pw_ok = False
    pw_path = ""
    pw_err = ""
    try:
        import playwright  # type: ignore

        pw_ok = True
        pw_path = getattr(playwright, "__file__", "")
    except Exception as e:
        pw_err = str(e)
    chrome_exe = find_chrome_executable(cfg)
    pw_info = {
        "installed": pw_ok,
        "module_path": pw_path,
        "chrome_executable": chrome_exe or "",
        "ready": bool(pw_ok and chrome_exe),
        "headless_default": bool(cfg.get("playwright", {}).get("headless", False)),
        "error": pw_err,
    }

    # 4. LDPlayer + Android ADB
    adb_bin = find_adb(cfg)
    ldc_bin = find_ldconsole(cfg)
    adb_devices: List[Dict[str, str]] = []
    if adb_bin:
        rc_a, out_a, _ = run_cmd([adb_bin, "devices"], timeout=10)
        if rc_a == 0:
            for line in out_a.splitlines()[1:]:
                parts = line.strip().split()
                if len(parts) >= 2:
                    adb_devices.append({"serial": parts[0], "state": parts[1]})

    ld_vms: List[Dict[str, Any]] = []
    if ldc_bin:
        rc_l, out_l, _ = run_cmd([ldc_bin, "list2"], timeout=10)
        if rc_l == 0:
            for line in out_l.splitlines():
                cols = line.strip().split(",")
                if len(cols) >= 5:
                    ld_vms.append({
                        "index": int(cols[0]) if cols[0].isdigit() else 0,
                        "name": cols[1],
                        "running": cols[4] == "1",
                        "pid": cols[5] if len(cols) > 5 else "",
                    })

    ld_info = {
        "adb_installed": bool(adb_bin),
        "adb_binary": adb_bin or "",
        "adb_devices": adb_devices,
        "ldplayer_installed": bool(ldc_bin),
        "ldconsole_path": ldc_bin or "",
        "ldplayer_vms": ld_vms,
        "ready": bool(ldc_bin or len(adb_devices) > 0),
        "note": (
            "LDPlayer sẵn sàng mở & điều khiển qua ldconsole + ADB."
            if ldc_bin
            else "Đã có ADB sẵn sàng cho điện thoại/giả lập Android; nhập đường dẫn ldconsole.exe (hoặc cài LDPlayer9) để bật tự khởi động LDPlayer."
        ),
    }

    return {
        "ok": True,
        "platform": sys.platform,
        "config": cfg,
        "paseo": paseo_info,
        "chrome_devtools": cdt_info,
        "playwright": pw_info,
        "ldplayer": ld_info,
    }


def cmd_devtools(args: argparse.Namespace) -> Dict[str, Any]:
    cfg = load_config()
    cdt_bin = resolve_bin(cfg.get("chrome_devtools", {}).get("cli_command") or "chrome-devtools")
    if not cdt_bin:
        return {"ok": False, "error": "Không tìm thấy CLI chrome-devtools trên PATH."}

    if args.action == "list-pages":
        rc, out, err = run_cmd([cdt_bin, "list_pages"], timeout=15)
        pages = [l.strip() for l in out.splitlines() if l.strip() and l.strip()[0].isdigit() and ":" in l.strip()]
        return {"ok": rc == 0, "pages": pages, "raw": out, "error": err if rc != 0 else ""}

    if args.action == "open":
        if not args.url:
            return {"ok": False, "error": "Thiếu --url"}
        rc, out, err = run_cmd([cdt_bin, "new_page", args.url], timeout=25)
        res: Dict[str, Any] = {"ok": rc == 0, "url": args.url, "raw": out, "error": err if rc != 0 else ""}
        if rc == 0 and args.out_screenshot:
            # Find newly created page id
            rc_l, out_l, _ = run_cmd([cdt_bin, "list_pages"], timeout=12)
            page_id = "1"
            for line in out_l.splitlines():
                ls = line.strip()
                if ls and ls[0].isdigit() and ":" in ls and "[selected]" in ls:
                    page_id = ls.split(":")[0].strip()
                    break
            Path(args.out_screenshot).parent.mkdir(parents=True, exist_ok=True)
            rc_s, out_s, err_s = run_cmd(
                [cdt_bin, "take_screenshot", page_id, "--filePath", args.out_screenshot],
                timeout=25,
            )
            res["page_id"] = page_id
            res["screenshot_ok"] = rc_s == 0 and os.path.isfile(args.out_screenshot)
            res["screenshot_path"] = args.out_screenshot if res["screenshot_ok"] else ""
            if not res["screenshot_ok"]:
                res["screenshot_error"] = err_s or out_s
        return res

    if args.action == "snapshot":
        page_id = str(args.page or "1")
        rc, out, err = run_cmd([cdt_bin, "take_snapshot", page_id], timeout=20)
        return {"ok": rc == 0, "page_id": page_id, "snapshot": out[:8000], "error": err if rc != 0 else ""}

    return {"ok": False, "error": f"Hành động devtools không hỗ trợ: {args.action}"}


def cmd_playwright(args: argparse.Namespace) -> Dict[str, Any]:
    cfg = load_config()
    try:
        from playwright.sync_api import sync_playwright  # type: ignore
    except Exception as e:
        return {"ok": False, "error": f"Chưa cài Python Playwright: {e}"}

    chrome_exe = find_chrome_executable(cfg)
    headless = args.headless or bool(cfg.get("playwright", {}).get("headless", False)) or (sys.platform != "win32" and not os.environ.get("DISPLAY"))
    profile_dir = (args.profile or cfg.get("playwright", {}).get("user_data_dir") or "").strip()

    try:
        with sync_playwright() as p:
            launch_kwargs: Dict[str, Any] = {
                "headless": headless,
                "args": ["--no-first-run", "--no-default-browser-check"],
            }
            if chrome_exe:
                launch_kwargs["executable_path"] = chrome_exe

            if profile_dir:
                Path(profile_dir).mkdir(parents=True, exist_ok=True)
                context = p.chromium.launch_persistent_context(profile_dir, viewport={"width": 1366, "height": 840}, **launch_kwargs)
                page = context.pages[0] if context.pages else context.new_page()
            else:
                browser = p.chromium.launch(**launch_kwargs)
                context = browser.new_context(viewport={"width": 1366, "height": 840})
                page = context.new_page()

            steps_executed: List[Dict[str, Any]] = []
            captcha_detected = False

            if args.steps_json and os.path.isfile(args.steps_json):
                steps = json.loads(Path(args.steps_json).read_text(encoding="utf-8"))
            else:
                steps = [{"action": "goto", "url": args.url}]
                if args.wait_ms:
                    steps.append({"action": "wait", "ms": args.wait_ms})
                if args.out_screenshot:
                    steps.append({"action": "screenshot", "path": args.out_screenshot})

            final_title = ""
            final_url = ""
            extracted_text = ""

            for st in steps:
                act = str(st.get("action", "")).lower()
                if act == "goto":
                    page.goto(st["url"], wait_until="domcontentloaded", timeout=35000)
                    page.wait_for_timeout(1200)
                    steps_executed.append({"action": "goto", "url": page.url})
                elif act == "wait":
                    page.wait_for_timeout(int(st.get("ms", 1500)))
                    steps_executed.append({"action": "wait", "ms": int(st.get("ms", 1500))})
                elif act == "click":
                    page.locator(st["selector"]).first.click(timeout=10000)
                    steps_executed.append({"action": "click", "selector": st["selector"]})
                elif act == "fill":
                    page.locator(st["selector"]).first.fill(str(st.get("value", "")), timeout=10000)
                    steps_executed.append({"action": "fill", "selector": st["selector"]})
                elif act == "press":
                    page.keyboard.press(str(st.get("key", "Enter")))
                    steps_executed.append({"action": "press", "key": st.get("key", "Enter")})
                elif act == "screenshot":
                    out_p = st.get("path") or args.out_screenshot
                    if out_p:
                        Path(out_p).parent.mkdir(parents=True, exist_ok=True)
                        page.screenshot(path=out_p, full_page=bool(st.get("full_page", False)))
                        steps_executed.append({"action": "screenshot", "path": out_p})

                # Safety guardrail: stop immediately if CAPTCHA / anti-bot challenge is present
                try:
                    body_low = (page.inner_text("body") or "")[:3000].lower()
                    html_low = (page.content() or "")[:6000].lower()
                    if any(mk in body_low or mk in html_low for mk in CAPTCHA_MARKERS):
                        captcha_detected = True
                        break
                except Exception:
                    pass

            final_title = page.title()
            final_url = page.url
            try:
                extracted_text = (page.inner_text("body") or "").strip()[:4000]
            except Exception:
                extracted_text = ""

            if args.out_screenshot and not any(s.get("action") == "screenshot" for s in steps_executed):
                Path(args.out_screenshot).parent.mkdir(parents=True, exist_ok=True)
                page.screenshot(path=args.out_screenshot, full_page=False)

            if args.out_text:
                Path(args.out_text).parent.mkdir(parents=True, exist_ok=True)
                Path(args.out_text).write_text(
                    f"# Playwright Capture: {final_title}\nURL: {final_url}\n\n{extracted_text}\n",
                    encoding="utf-8",
                )

            context.close()
            return {
                "ok": True,
                "engine": "playwright-chrome",
                "headless": headless,
                "chrome_executable": chrome_exe or "playwright-bundled-chromium",
                "title": final_title,
                "url": final_url,
                "captcha_detected": captcha_detected,
                "captcha_warning": "Phát hiện CAPTCHA/xác minh người thật — đã dừng an toàn để Chủ tịch xác minh trực tiếp." if captcha_detected else "",
                "screenshot_path": args.out_screenshot if (args.out_screenshot and os.path.isfile(args.out_screenshot)) else "",
                "text_excerpt": extracted_text[:1200],
                "steps_executed": steps_executed,
            }
    except Exception as e:
        return {"ok": False, "error": f"Lỗi chạy Playwright Chrome: {e}"}


def cmd_ldplayer(args: argparse.Namespace) -> Dict[str, Any]:
    cfg = load_config()
    ldc = find_ldconsole(cfg)
    adb = find_adb(cfg)

    if args.action == "list":
        vms = []
        if ldc:
            rc, out, _ = run_cmd([ldc, "list2"], timeout=10)
            if rc == 0:
                for line in out.splitlines():
                    cols = line.strip().split(",")
                    if len(cols) >= 5:
                        vms.append({"index": int(cols[0]) if cols[0].isdigit() else 0, "name": cols[1], "running": cols[4] == "1"})
        devs = []
        if adb:
            rc_a, out_a, _ = run_cmd([adb, "devices"], timeout=10)
            if rc_a == 0:
                for line in out_a.splitlines()[1:]:
                    p = line.strip().split()
                    if len(p) >= 2:
                        devs.append({"serial": p[0], "state": p[1]})
        return {
            "ok": True,
            "ldconsole_path": ldc or "",
            "adb_path": adb or "",
            "vms": vms,
            "adb_devices": devs,
        }

    if args.action in ("launch", "quit"):
        if not ldc:
            return {"ok": False, "error": "Chưa tìm thấy ldconsole.exe. Vui lòng cài LDPlayer 9 hoặc cấu hình đường dẫn ldconsole.exe trong tab Thực thi Runtime."}
        idx = str(args.index if args.index is not None else cfg.get("ldplayer", {}).get("default_index", 0))
        rc, out, err = run_cmd([ldc, args.action, "--index", idx], timeout=25)
        return {"ok": rc == 0, "action": args.action, "index": idx, "output": out, "error": err if rc != 0 else ""}

    if args.action == "screenshot":
        if not adb:
            return {"ok": False, "error": "Không tìm thấy adb.exe."}
        serial_args = ["-s", args.serial] if args.serial else []
        if not args.out_screenshot:
            return {"ok": False, "error": "Thiếu --out-screenshot"}
        Path(args.out_screenshot).parent.mkdir(parents=True, exist_ok=True)
        try:
            proc = subprocess.run([adb] + serial_args + ["exec-out", "screencap", "-p"], capture_output=True, timeout=20)
            if proc.returncode != 0 or len(proc.stdout) < 100:
                return {"ok": False, "error": (proc.stderr.decode("utf-8", "replace") or "Không có thiết bị Android/LDPlayer đang bật ADB.")}
            Path(args.out_screenshot).write_bytes(proc.stdout)
            return {"ok": True, "screenshot_path": args.out_screenshot, "bytes": len(proc.stdout)}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    if args.action == "open-app":
        if not adb:
            return {"ok": False, "error": "Không tìm thấy adb.exe."}
        if not args.package:
            return {"ok": False, "error": "Thiếu --package (VD: com.shopee.vn, com.ss.android.ugc.trill)"}
        serial_args = ["-s", args.serial] if args.serial else []
        rc, out, err = run_cmd([adb] + serial_args + ["shell", "monkey", "-p", args.package, "-c", "android.intent.category.LAUNCHER", "1"], timeout=15)
        return {"ok": rc == 0, "package": args.package, "output": out, "error": err if rc != 0 else ""}

    if args.action == "tap":
        if not adb:
            return {"ok": False, "error": "Không tìm thấy adb.exe."}
        serial_args = ["-s", args.serial] if args.serial else []
        rc, out, err = run_cmd([adb] + serial_args + ["shell", "input", "tap", str(args.x), str(args.y)], timeout=10)
        return {"ok": rc == 0, "x": args.x, "y": args.y, "error": err if rc != 0 else ""}

    return {"ok": False, "error": f"Hành động ldplayer không hỗ trợ: {args.action}"}


def main() -> None:
    parser = argparse.ArgumentParser(description="Universal Runtime Base Driver (Paseo / DevTools / Playwright / LDPlayer)")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("probe", help="Kiểm tra sức khỏe thật của Paseo, Chrome DevTools, Playwright, ADB & LDPlayer")

    p_dt = sub.add_parser("devtools", help="Điều khiển Chrome DevTools CLI")
    p_dt.add_argument("action", choices=["list-pages", "open", "snapshot"])
    p_dt.add_argument("--url", default="")
    p_dt.add_argument("--page", default="1")
    p_dt.add_argument("--out-screenshot", default="")

    p_pw = sub.add_parser("playwright", help="Điều khiển Chrome thật bằng Playwright")
    p_pw.add_argument("--url", default="about:blank")
    p_pw.add_argument("--steps-json", default="")
    p_pw.add_argument("--out-screenshot", default="")
    p_pw.add_argument("--out-text", default="")
    p_pw.add_argument("--profile", default="")
    p_pw.add_argument("--headless", action="store_true")
    p_pw.add_argument("--wait-ms", type=int, default=1500)

    p_ld = sub.add_parser("ldplayer", help="Điều khiển LDPlayer & Android ADB")
    p_ld.add_argument("action", choices=["list", "launch", "quit", "screenshot", "open-app", "tap"])
    p_ld.add_argument("--index", type=int, default=None)
    p_ld.add_argument("--serial", default="")
    p_ld.add_argument("--package", default="")
    p_ld.add_argument("--out-screenshot", default="")
    p_ld.add_argument("--x", type=int, default=0)
    p_ld.add_argument("--y", type=int, default=0)

    args = parser.parse_args()
    if args.cmd == "probe":
        result = probe_all()
    elif args.cmd == "devtools":
        result = cmd_devtools(args)
    elif args.cmd == "playwright":
        result = cmd_playwright(args)
    elif args.cmd == "ldplayer":
        result = cmd_ldplayer(args)
    else:
        result = {"ok": False, "error": "Unknown command"}

    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
