#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
NextAI True Zero-Window Silent Launcher (`nextai-silent-launcher.pyw`)
======================================================================
Runs under `pythonw.exe` (Windows GUI subsystem -> ZERO console window, ZERO conhost, ZERO flash!).
- Checks `%LOCALAPPDATA%\\NextAI\\os-supervisor.lock` via Win32 OpenProcess in <15ms.
- If the supervisor PID is already alive -> exits 0 immediately WITHOUT spawning node.exe or cmd.exe!
- If not alive (OS boot / crash recovery) -> spawns `node.exe nextai-os-supervisor.mjs` directly
  with `CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP` (0x08000200) at NORMAL_PRIORITY_CLASS (0x00000020).
"""

import ctypes
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

CREATE_NO_WINDOW = 0x08000000
CREATE_NEW_PROCESS_GROUP = 0x00000200
NORMAL_PRIORITY_CLASS = 0x00000020
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
STILL_ACTIVE = 259


def is_node_pid_alive(pid: int) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    if os.name != "nt":
        try:
            os.kill(pid, 0)
            return True
        except OSError:
            return False
    kernel32 = ctypes.windll.kernel32
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return False
    try:
        code = ctypes.c_ulong(0)
        if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
            return False
        return code.value == STILL_ACTIVE
    finally:
        kernel32.CloseHandle(handle)


def resolve_node_binary() -> str:
    candidates = [
        os.environ.get("NEXTAI_NODE_BIN", ""),
        r"E:\Programming\node.exe",
        shutil.which("node") or "",
        r"C:\Program Files\nodejs\node.exe",
    ]
    for c in candidates:
        if c and Path(c).is_file():
            return str(Path(c))
    return "node.exe"


def main() -> int:
    local_app_data = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    state_dir = Path(local_app_data) / "NextAI"
    log_dir = state_dir / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    lock_path = state_dir / "os-supervisor.lock"

    # Fast zero-process check: if supervisor is already running, exit silently with 0 child spawns!
    if lock_path.exists():
        try:
            lock_data = json.loads(lock_path.read_text(encoding="utf-8"))
            pid = int(lock_data.get("pid") or 0)
            if is_node_pid_alive(pid):
                return 0
        except Exception:
            pass

    script_dir = Path(__file__).resolve().parent
    sup_script = script_dir / "nextai-os-supervisor.mjs"
    if not sup_script.exists():
        for fallback in [
            Path(r"F:\1\1COMPANY\00-BAO-CAO-CHU-TICH\web-portal\scripts\nextai-os-supervisor.mjs"),
            Path(r"E:\MINHCHAU\00-BAO-CAO-CHU-TICH\web-portal\scripts\nextai-os-supervisor.mjs"),
        ]:
            if fallback.exists():
                sup_script = fallback
                break

    node_bin = resolve_node_binary()
    log_file = log_dir / "supervisor.log"
    creation_flags = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | NORMAL_PRIORITY_CLASS if os.name == "nt" else 0

    with open(log_file, "a", encoding="utf-8") as lf:
        subprocess.Popen(
            [node_bin, str(sup_script)],
            cwd=str(sup_script.parent),
            stdin=subprocess.DEVNULL,
            stdout=lf,
            stderr=subprocess.STDOUT,
            creationflags=creation_flags,
            close_fds=True,
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
