#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
CLOUD-TO-LOCAL WINDOWS DEVICE WORKER NODE (PASEO · CHROME · PLAYWRIGHT · LDPLAYER)
===================================================================================
Chay tren may Windows van phong (hoac Windows VPS co Chrome/LDPlayer) khi Web Portal
duoc dat len Cloud Server Linux. Worker nay se:
  1. Poll hang doi job tu Cloud Portal (GET /api/runtime?action=poll_worker_job)
  2. Thuc thi job bang universal_driver.py (Chrome DevTools / Playwright / LDPlayer / Paseo)
  3. Upload anh chup man hinh & bao cao ket qua nguoc ve Cloud Portal!

Cach chay:
  python 00-TAI-NGUYEN-TAP-DOAN/TOOLS/runtime_base/cloud_local_worker.py --portal http://127.0.0.1:9999 --worker-name WIN-OFFICE-01
"""

import argparse
import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
DRIVER_PATH = SCRIPT_DIR / "universal_driver.py"


def api_json(url: str, method: str = "GET", payload: dict = None, pin: str = "") -> dict:
    headers = {"Content-Type": "application/json"}
    if pin:
        headers["x-chairman-pin"] = pin
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=25) as resp:
        return json.loads(resp.read().decode("utf-8"))


def execute_local_job(job: dict) -> dict:
    kind = str(job.get("kind", "")).lower()
    params = job.get("params") or {}
    cmd = [sys.executable, str(DRIVER_PATH)]

    if kind == "playwright_open":
        cmd += ["playwright", "--url", str(params.get("url", "about:blank"))]
        if params.get("headless"):
            cmd += ["--headless"]
        if params.get("out_screenshot"):
            cmd += ["--out-screenshot", str(params["out_screenshot"])]
    elif kind == "devtools_open":
        cmd += ["devtools", "open", "--url", str(params.get("url", "about:blank"))]
        if params.get("out_screenshot"):
            cmd += ["--out-screenshot", str(params["out_screenshot"])]
    elif kind == "ldplayer_action":
        cmd += ["ldplayer", str(params.get("action", "list"))]
        if params.get("index") is not None:
            cmd += ["--index", str(params["index"])]
        if params.get("serial"):
            cmd += ["--serial", str(params["serial"])]
        if params.get("package"):
            cmd += ["--package", str(params["package"])]
        if params.get("out_screenshot"):
            cmd += ["--out-screenshot", str(params["out_screenshot"])]
    else:
        cmd += ["probe"]

    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180)
    try:
        return json.loads(proc.stdout)
    except Exception:
        return {"ok": proc.returncode == 0, "stdout": proc.stdout[:2000], "stderr": proc.stderr[:1000]}


def main() -> None:
    ap = argparse.ArgumentParser(description="NextAI / MinhChau Cloud-to-Local Windows Worker Node")
    ap.add_argument("--portal", default="http://127.0.0.1:9999", help="URL Web Portal (Local hoặc Cloud HTTPS)")
    ap.add_argument("--pin", default=os.environ.get("CHAIRMAN_PIN", ""), help="Chairman PIN nếu Portal bật PIN")
    ap.add_argument("--worker-name", default=socket.gethostname(), help="Tên máy Windows Worker")
    ap.add_argument("--interval", type=float, default=4.0, help="Chu kỳ poll giây")
    ap.add_argument("--once", action="store_true", help="Chỉ chạy 1 vòng kiểm tra rồi thoát")
    args = ap.parse_args()

    base = args.portal.rstrip("/")
    print(f"[WORKER {args.worker_name}] Ket noi toi {base}/api/runtime ...")

    while True:
        try:
            res = api_json(
                f"{base}/api/runtime",
                method="POST",
                payload={"action": "WORKER_CLAIM_NEXT", "worker_name": args.worker_name},
                pin=args.pin,
            )
            job = res.get("job")
            if job:
                print(f"[WORKER] Nhan job {job.get('job_id')} ({job.get('kind')})...")
                out = execute_local_job(job)
                api_json(
                    f"{base}/api/runtime",
                    method="POST",
                    payload={
                        "action": "WORKER_COMPLETE_JOB",
                        "job_id": job.get("job_id"),
                        "worker_name": args.worker_name,
                        "ok": bool(out.get("ok")),
                        "result": out,
                    },
                    pin=args.pin,
                )
                print(f"[WORKER] Hoan thanh job {job.get('job_id')} -> ok={out.get('ok')}")
        except Exception as e:
            print(f"[WORKER] Tam ngung/cho ket noi: {e}")

        if args.once:
            break
        time.sleep(args.interval)


if __name__ == "__main__":
    main()
