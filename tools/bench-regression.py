#!/usr/bin/env python3
"""Automated Bench MV/MZ performance regression tool for PocketMZ (pure stdlib)."""

import argparse
import datetime
import json
import os
import re
import subprocess
import sys

BENCH_RE = re.compile(r"^\[PMZ-BENCH\]\s*(\{.*\})\s*$", re.MULTILINE)
DEFAULT_SUITES = (
    ("bench_mv", "PocketMZ Bench MV", "/run/sd2/roms/rpgmaker/PocketMZ Bench MV"),
    ("bench_mz", "PocketMZ Bench MZ", "/run/sd2/roms/rpgmaker/PocketMZ Bench MZ"),
)

# Regression thresholds
MAX_AVG_FPS_DROP_PCT = 5.0
MAX_P01_FPS_DROP_PCT = 10.0
MAX_RSS_GROWTH_PCT = 15.0
MAX_BOOT_GROWTH_PCT = 20.0


def parse_bench_log(text):
    """Parse the last [PMZ-BENCH] JSON line from log text."""
    matches = BENCH_RE.findall(text or "")
    if not matches:
        return None
    return json.loads(matches[-1])


def _pct_change(cur, base):
    if base is None or base == 0 or cur is None:
        return None
    return ((cur - base) / float(base)) * 100.0


def compare_results(current_results, baseline_results):
    """Compare current results dict against baseline. Returns (passed, rows, failures)."""
    rows = []
    failures = []
    for suite_key in sorted(set(current_results.keys()) | set(baseline_results.keys())):
        cur = current_results.get(suite_key)
        base = baseline_results.get(suite_key)
        if not cur or not base:
            rows.append((suite_key, "missing", "-", "-", "WARN"))
            continue
        # jsErrors check
        je = int(cur.get("jsErrors") or 0)
        if je > 0:
            failures.append(f"{suite_key}: jsErrors={je} > 0")
        rows.append((suite_key, "jsErrors", str(base.get("jsErrors", 0)), str(je), "FAIL" if je > 0 else "PASS"))

        # avgFps (drop > 5% FAIL)
        c_fps, b_fps = cur.get("avgFps"), base.get("avgFps")
        dp = _pct_change(c_fps, b_fps)
        st = "FAIL" if (dp is not None and dp < -MAX_AVG_FPS_DROP_PCT) else "PASS"
        if st == "FAIL":
            failures.append(f"{suite_key}: avgFps dropped {dp:.1f}% ({b_fps} -> {c_fps})")
        rows.append((suite_key, "avgFps", f"{b_fps}", f"{c_fps} ({dp:+.1f}%)" if dp is not None else f"{c_fps}", st))

        # p01Fps (drop > 10% FAIL)
        c_p01, b_p01 = cur.get("p01Fps"), base.get("p01Fps")
        dp01 = _pct_change(c_p01, b_p01)
        st = "FAIL" if (dp01 is not None and dp01 < -MAX_P01_FPS_DROP_PCT) else "PASS"
        if st == "FAIL":
            failures.append(f"{suite_key}: p01Fps dropped {dp01:.1f}% ({b_p01} -> {c_p01})")
        rows.append((suite_key, "p01Fps", f"{b_p01}", f"{c_p01} ({dp01:+.1f}%)" if dp01 is not None else f"{c_p01}", st))

        # rssPeakMB (growth > 15% FAIL)
        c_rss, b_rss = cur.get("rssPeakMB"), base.get("rssPeakMB")
        dr = _pct_change(c_rss, b_rss)
        st = "FAIL" if (dr is not None and dr > MAX_RSS_GROWTH_PCT) else "PASS"
        if st == "FAIL":
            failures.append(f"{suite_key}: rssPeakMB grew {dr:.1f}% ({b_rss} -> {c_rss})")
        rows.append((suite_key, "rssPeakMB", f"{b_rss}", f"{c_rss} ({dr:+.1f}%)" if dr is not None else f"{c_rss}", st))

        # bootMs (increase > 20% FAIL)
        c_boot, b_boot = cur.get("bootMs"), base.get("bootMs")
        db = _pct_change(c_boot, b_boot)
        st = "FAIL" if (db is not None and db > MAX_BOOT_GROWTH_PCT) else "PASS"
        if st == "FAIL":
            failures.append(f"{suite_key}: bootMs grew {db:.1f}% ({b_boot} -> {c_boot})")
        rows.append((suite_key, "bootMs", f"{b_boot}", f"{c_boot} ({db:+.1f}%)" if db is not None else f"{c_boot}", st))

    return (len(failures) == 0), rows, failures


def format_markdown_table(rows):
    lines = [
        "| Suite | Metric | Baseline | Current | Status |",
        "| --- | --- | --- | --- | --- |",
    ]
    for s, m, b, c, st in rows:
        lines.append(f"| {s} | {m} | {b} | {c} | {st} |")
    return "\n".join(lines)


def _git_commit():
    try:
        r = subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True, timeout=5)
        return r.stdout.strip() if r.returncode == 0 else "unknown"
    except Exception:
        return "unknown"


def _ssh_opts(key_path):
    opts = [
        "-o", "BatchMode=yes",
        "-o", "ConnectTimeout=10",
        "-o", "ServerAliveInterval=10",
        "-o", "ServerAliveCountMax=3",
        "-o", "StrictHostKeyChecking=no",
        "-o", "UserKnownHostsFile=/dev/null",
    ]
    if key_path:
        opts = ["-i", key_path] + opts
    return opts


def _run_remote_bench(host, key_path, data_dir, autoquit_ms, timeout_s):
    opts = _ssh_opts(key_path)
    # 1. Pre-flight check: refuse to run if a user game is active
    chk = subprocess.run(
        ["ssh"] + opts + [host, "pgrep -af 'pmzrun\\.js|pocketmz-run\\.sh' || true; pidof nw MainThread 2>/dev/null || true"],
        capture_output=True, text=True, timeout=15,
    )
    active = chk.stdout.strip()
    if active:
        raise RuntimeError(f"PocketMZ game is currently running on {host}:\n{active}\nAborting bench safely.")

    results = {}
    for key, gid, src_dir in DEFAULT_SUITES:
        print(f"[bench] Running {gid} on {host} ...")
        cmd = (
            f"if [ ! -d '{src_dir}' ]; then echo 'MISSING_BENCH_DIR'; exit 2; fi; "
            f"export POCKETMZ_DATA='{data_dir}' POCKETMZ_BENCH_METRICS=1 POCKETMZ_BENCH_AUTOQUIT_MS={autoquit_ms} "
            f"POCKETMZ_STOP_ES=0 PMZ_BANANA_DUAL=0 SDL_VIDEODRIVER=offscreen; "
            f"timeout -k 5 {timeout_s} bash '{data_dir}/pocketmz-run.sh' '{src_dir}' '{gid}' 2>&1; "
            f"RC=$?; echo \"BENCH_RC=$RC\"; "
            f"cat '{data_dir}/games/{gid}/run.log' 2>/dev/null || true"
        )
        r = subprocess.run(["ssh"] + opts + [host, cmd], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout_s + 25)
        if "MISSING_BENCH_DIR" in r.stdout:
            print(f"[bench] Skipping {gid} (directory not found on device)")
            continue
        parsed = parse_bench_log(r.stdout)
        if not parsed:
            raise RuntimeError(f"[bench] Failed to parse [PMZ-BENCH] from {gid} output (tail):\n{r.stdout[-800:]}")
        results[key] = parsed
        print(f"[bench] {gid}: bootMs={parsed.get('bootMs')} avgFps={parsed.get('avgFps')} p01Fps={parsed.get('p01Fps')} rssPeakMB={parsed.get('rssPeakMB')} jsErrors={parsed.get('jsErrors')}")
    return results


def main(argv=None):
    ap = argparse.ArgumentParser(description="PocketMZ Bench MV/MZ automated regression tool")
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--ssh", help="SSH target (e.g. root@192.168.31.23)")
    src.add_argument("--local-log", help="Parse a local log file containing [PMZ-BENCH]")
    ap.add_argument("--key", default="", help="SSH private key path")
    ap.add_argument("--data", default="/data/roms/ports/PocketMZ/data", help="Remote POCKETMZ_DATA")
    ap.add_argument("--autoquit-ms", type=int, default=13000, help="Auto-quit duration per bench (ms)")
    ap.add_argument("--timeout", type=int, default=60, help="Hard timeout per bench (seconds)")
    ap.add_argument("--save-baseline", default="", help="Write structured baseline JSON to path")
    ap.add_argument("--compare", default="", help="Compare against baseline JSON path")
    args = ap.parse_args(argv)

    if args.local_log:
        txt = open(args.local_log, "r", encoding="utf-8", errors="replace").read()
        parsed = parse_bench_log(txt)
        if not parsed:
            print("ERROR: no [PMZ-BENCH] line found", file=sys.stderr)
            return 1
        key = "bench_mv" if parsed.get("engine") == "mv" else "bench_mz"
        results = {key: parsed}
        device = "local-log"
    else:
        results = _run_remote_bench(args.ssh, args.key, args.data, args.autoquit_ms, args.timeout)
        device = args.ssh

    doc = {
        "commit": _git_commit(),
        "date": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "device": device,
        "results": results,
    }

    if args.save_baseline:
        out_p = os.path.abspath(args.save_baseline)
        os.makedirs(os.path.dirname(out_p), exist_ok=True)
        with open(out_p, "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False, indent=2)
            f.write("\n")
        print(f"[bench] saved baseline: {out_p}")

    if args.compare:
        with open(args.compare, "r", encoding="utf-8") as f:
            base = json.load(f)
        passed, rows, failures = compare_results(results, base.get("results") or {})
        print(format_markdown_table(rows))
        if not passed:
            for msg in failures:
                print(f"FAIL: {msg}", file=sys.stderr)
            return 1
        print("[bench] REGRESSION CHECK: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
