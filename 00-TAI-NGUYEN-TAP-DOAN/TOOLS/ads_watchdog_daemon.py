#!/usr/bin/env python3
"""
Minh Chau / NextAI Daily Ads Watchdog Daemon (07:30 · 12:00 · 20:00 ICT)
Giam sat va kich hoat Agent bao cao Ads dung gio qua Web Portal API (/api/watchdog).
"""
import argparse
import json
import sys
import time
import urllib.request
import urllib.error
from datetime import datetime, timezone, timedelta

VN_TZ = timezone(timedelta(hours=7))


def tick_portal(portal_url: str) -> dict:
    endpoint = f"{portal_url.rstrip('/')}/api/watchdog"
    payload = json.dumps({"action": "TICK_NOW"}).encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main():
    parser = argparse.ArgumentParser(description="Daily Ads Watchdog Daemon (07:30 / 12:00 / 20:00 ICT)")
    parser.add_argument("--portal", default="http://127.0.0.1:9999", help="Portal base URL")
    parser.add_argument("--interval", type=int, default=60, help="Heartbeat interval in seconds")
    parser.add_argument("--once", action="store_true", help="Run one tick and exit")
    args = parser.parse_args()

    print(f"[ADS-WATCHDOG] Started monitoring {args.portal} (Slots: 07:30, 12:00, 20:00 ICT)")
    while True:
        now_vn = datetime.now(VN_TZ).strftime("%Y-%m-%d %H:%M:%S ICT")
        try:
            res = tick_portal(args.portal)
            tick = res.get("tick", {})
            triggered = tick.get("triggered_slots", [])
            overdue = tick.get("overdue_slots", [])
            print(f"[{now_vn}] OK | triggered={triggered} | overdue={overdue}")
        except urllib.error.URLError as exc:
            print(f"[{now_vn}] Portal unreachable ({exc}) — will retry in {args.interval}s", file=sys.stderr)
        except Exception as exc:
            print(f"[{now_vn}] Watchdog error: {exc}", file=sys.stderr)

        if args.once:
            break
        time.sleep(max(15, args.interval))


if __name__ == "__main__":
    main()
