#!/usr/bin/env python3
"""Unit tests for tools/bench-regression.py."""

import json
import os
import shutil
import subprocess
import sys
import tempfile

REPO = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
TOOLS = os.path.join(REPO, "tools")
if TOOLS not in sys.path:
    sys.path.insert(0, TOOLS)

import importlib.util

spec = importlib.util.spec_from_file_location("bench_regression", os.path.join(TOOLS, "bench-regression.py"))
br = importlib.util.module_from_spec(spec)
spec.loader.exec_module(br)


def test_parse_and_compare():
    sample_log = (
        "0.5s window init\n"
        '[PMZ-BENCH] {"engine":"mv","bootMs":1200,"avgFps":59.5,"p01Fps":55.0,"minFps":50.0,"sampleFrames":300,"rssPeakMB":140.0,"rssSteadyMB":132.0,"swapPeakMB":0,"jsErrors":0}\n'
    )
    parsed = br.parse_bench_log(sample_log)
    assert parsed["engine"] == "mv" and parsed["avgFps"] == 59.5

    base = {"bench_mv": dict(parsed)}

    # Normal jitter -> PASS
    cur_ok = {"bench_mv": dict(parsed, avgFps=58.0, p01Fps=53.0, rssPeakMB=150.0, bootMs=1350)}
    passed, rows, fails = br.compare_results(cur_ok, base)
    assert passed and not fails, (rows, fails)
    md = br.format_markdown_table(rows)
    assert "| Suite | Metric | Baseline | Current | Status |" in md

    # avgFps drop > 5% -> FAIL
    cur_fps = {"bench_mv": dict(parsed, avgFps=50.0)}
    passed, _, fails = br.compare_results(cur_fps, base)
    assert not passed and any("avgFps" in f for f in fails), fails

    # rssPeakMB growth > 15% -> FAIL
    cur_rss = {"bench_mv": dict(parsed, rssPeakMB=170.0)}
    passed, _, fails = br.compare_results(cur_rss, base)
    assert not passed and any("rssPeakMB" in f for f in fails), fails

    # bootMs growth > 20% -> FAIL
    cur_boot = {"bench_mv": dict(parsed, bootMs=1600)}
    passed, _, fails = br.compare_results(cur_boot, base)
    assert not passed and any("bootMs" in f for f in fails), fails

    # jsErrors > 0 -> FAIL
    cur_err = {"bench_mv": dict(parsed, jsErrors=1)}
    passed, _, fails = br.compare_results(cur_err, base)
    assert not passed and any("jsErrors" in f for f in fails), fails

    # CLI --local-log + --save-baseline + --compare
    d = tempfile.mkdtemp(prefix="pmz-br-")
    try:
        lp = os.path.join(d, "run.log")
        bp = os.path.join(d, "base.json")
        with open(lp, "w", encoding="utf-8") as f:
            f.write(sample_log)
        r = subprocess.run(
            [sys.executable, os.path.join(TOOLS, "bench-regression.py"), "--local-log", lp, "--save-baseline", bp],
            capture_output=True, text=True, timeout=15,
        )
        assert r.returncode == 0, r.stderr
        assert os.path.isfile(bp)
        r2 = subprocess.run(
            [sys.executable, os.path.join(TOOLS, "bench-regression.py"), "--local-log", lp, "--compare", bp],
            capture_output=True, text=True, timeout=15,
        )
        assert r2.returncode == 0 and "PASS" in r2.stdout, r2.stdout + r2.stderr
    finally:
        shutil.rmtree(d, ignore_errors=True)


def main():
    test_parse_and_compare()
    print("[test_bench_regression] ALL PASS")


if __name__ == "__main__":
    main()
