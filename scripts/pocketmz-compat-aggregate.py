#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Aggregate anonymized PocketMZ probe summaries into COMPATIBILITY.md."""

import argparse
import json
import os
import re
import sys
import tempfile


def _extract_issue_fields(body):
    """Parse GitHub Issue Form markdown headings (### Label\\n\\nValue)."""
    fields = {}
    if not body:
        return fields
    cur = None
    buf = []
    for line in body.splitlines():
        m = re.match(r"^###\s+(.+?)\s*$", line)
        if m:
            if cur is not None:
                fields[cur] = "\n".join(buf).strip()
            cur = m.group(1)
            buf = []
        elif cur is not None:
            buf.append(line)
    if cur is not None:
        fields[cur] = "\n".join(buf).strip()
    return fields


def _extract_json_objects(text):
    """Extract schemaVersion==1 JSON objects from fenced blocks or raw text."""
    objs = []
    if not text:
        return objs
    candidates = re.findall(r"```(?:json)?\s*\n(.*?)```", text, flags=re.DOTALL | re.IGNORECASE)
    candidates.append(text)
    dec = json.JSONDecoder()
    for chunk in candidates:
        i = 0
        n = len(chunk)
        while i < n:
            idx = chunk.find("{", i)
            if idx < 0:
                break
            try:
                obj, end = dec.raw_decode(chunk, idx)
                if isinstance(obj, dict) and obj.get("schemaVersion") == 1:
                    objs.append(obj)
                i = max(end, idx + 1)
            except Exception:
                i = idx + 1
        if objs:
            break
    return objs


def _norm_entry(raw, meta=None, source_order=0):
    meta = meta or {}
    e = dict(raw)
    e["device"] = str(raw.get("device") or meta.get("device") or "unknown").strip()
    e["driver"] = str(raw.get("driver") or meta.get("driver") or "unknown").strip()
    e["firmware"] = str(raw.get("firmware") or meta.get("firmware") or "-").strip()
    e["rt"] = str(raw.get("rt") or meta.get("rt") or "unknown").strip()
    e["gameId"] = str(raw.get("gameId") or "unknown").strip()
    e["grade"] = str(raw.get("grade") or "D").strip().upper()
    e["_order"] = source_order
    return e


def load_entries(seed_json=None, dirs=None, issues_json=None):
    entries = []
    order = 0
    if seed_json and os.path.isfile(seed_json):
        with open(seed_json, "r", encoding="utf-8") as f:
            data = json.load(f)
        items = data if isinstance(data, list) else [data]
        for item in items:
            if isinstance(item, dict) and item.get("schemaVersion") == 1:
                order += 1
                entries.append(_norm_entry(item, source_order=order))

    for d in (dirs or []):
        if os.path.isfile(d):
            paths = [d]
        elif os.path.isdir(d):
            paths = [os.path.join(d, fn) for fn in sorted(os.listdir(d)) if fn.endswith(".json")]
        else:
            paths = []
        for fp in paths:
            with open(fp, "r", encoding="utf-8") as f:
                data = json.load(f)
            items = data if isinstance(data, list) else [data]
            for item in items:
                if isinstance(item, dict) and item.get("schemaVersion") == 1:
                    order += 1
                    entries.append(_norm_entry(item, source_order=order))

    if issues_json and os.path.isfile(issues_json):
        with open(issues_json, "r", encoding="utf-8") as f:
            issues = json.load(f)
        if isinstance(issues, dict):
            issues = [issues]
        for iss in issues:
            if not isinstance(iss, dict):
                continue
            body = iss.get("body") or ""
            fields = _extract_issue_fields(body)
            meta = {}
            for k, v in fields.items():
                kl = k.lower()
                if "soc" in kl or "掌机" in kl or "device" in kl:
                    meta["device"] = v
                elif "gpu" in kl or "驱动" in kl or "driver" in kl:
                    meta["driver"] = v
                elif "固件" in kl or "firmware" in kl:
                    meta["firmware"] = v
                elif "核心" in kl or "runtime" in kl:
                    meta["rt"] = v
            objs = _extract_json_objects(body)
            for obj in objs:
                order += 1
                entries.append(_norm_entry(obj, meta=meta, source_order=order))

    # Deduplicate by (gameId, device, driver, rt), keeping latest entry
    dedup = {}
    for e in entries:
        key = (e["gameId"], e["device"], e["driver"], e["rt"])
        dedup[key] = e
    return list(dedup.values())


def render_markdown(entries):
    ordered = sorted(
        entries,
        key=lambda r: (
            {"A": 0, "B": 1, "C": 2, "D": 3}.get(r.get("grade", "D"), 9),
            -float((r.get("fps") or {}).get("avg", 0.0)),
            r.get("gameId", ""),
            r.get("device", ""),
        ),
    )
    grades = {"A": 0, "B": 0, "C": 0, "D": 0}
    stub_counts = {}
    for r in ordered:
        g = r.get("grade", "D")
        grades[g] = grades.get(g, 0) + 1
        for s in (r.get("stubs") or []):
            stub_counts[s] = stub_counts.get(s, 0) + 1

    lines = [
        "# PocketMZ Compatibility Matrix",
        "",
        "> Auto-generated from anonymized `pocketmz-probe.py --summary --anonymize` telemetry reports.",
        "> Grades: **A** (`>=50 fps`, 0 errors), **B** (`>=30 fps`, 0 errors), **C** (`>=15 fps`, 0 errors), **D** (`<15 fps` or errors > 0).",
        "",
        f"- **Total reports**: {len(ordered)} (A: {grades.get('A', 0)}, B: {grades.get('B', 0)}, C: {grades.get('C', 0)}, D: {grades.get('D', 0)})",
    ]
    if stub_counts:
        top_stubs = sorted(stub_counts.items(), key=lambda kv: (-kv[1], kv[0]))[:8]
        lines.append("- **Top missing stubs**: " + ", ".join(f"`{k}` ({v})" for k, v in top_stubs))
    lines.extend([
        "",
        "| Game ID | Device | Driver | Runtime | Grade | Avg FPS | p99 ms | Peak RSS | Peak DRM | Errors | Stubs |",
        "| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |",
    ])
    for r in ordered:
        pm = r.get("peakMem") or {}
        rss = f"{pm['rssMB']:.1f} MB" if pm.get("rssMB") is not None else "-"
        drm = f"{pm['drmResMB']:.1f} MB" if pm.get("drmResMB") is not None else "-"
        errs = int(r.get("glErrs", 0)) + int(r.get("otherErrs", 0))
        stubs = ", ".join(r.get("stubs") or []) or "-"
        fps = r.get("fps") or {}
        lines.append(
            f"| `{r.get('gameId', '?')}` | {r.get('device', '?')} | {r.get('driver', '?')} | {r.get('rt', '?')} | "
            f"**{r.get('grade', '?')}** | {float(fps.get('avg', 0.0)):.1f} | {float(fps.get('p99', 0.0)):.1f} | "
            f"{rss} | {drm} | {errs} | {stubs} |"
        )
    return "\n".join(lines) + "\n"


def run_selftest():
    tmp = tempfile.mkdtemp(prefix="pmz-compat-agg-")
    try:
        seed = os.path.join(tmp, "seed.json")
        with open(seed, "w", encoding="utf-8") as f:
            json.dump([
                {
                    "schemaVersion": 1, "gameId": "bench-mz", "device": "RK3566", "driver": "Panfrost",
                    "rt": "beta", "fps": {"avg": 58.3, "p99": 21.0},
                    "peakMem": {"rssMB": 195.8, "drmResMB": 48.0}, "glErrs": 0, "otherErrs": 0, "stubs": [], "grade": "A",
                }
            ], f)
        issues = os.path.join(tmp, "issues.json")
        body = (
            "### 掌机型号与 SoC\n\nRG35XX H (H700)\n\n"
            "### GPU 驱动\n\nlibmali\n\n"
            "### 系统固件与版本\n\nStock OS\n\n"
            "### 运行时核心\n\nbeta\n\n"
            "### 脱敏摘要 JSON（pocketmz-probe.py --summary --anonymize 输出）\n\n"
            "```json\n"
            + json.dumps({
                "schemaVersion": 1, "gameId": "abcdef123456", "rt": "beta",
                "fps": {"avg": 35.0, "p99": 32.0},
                "peakMem": {"rssMB": 210.0, "drmResMB": None},
                "glErrs": 0, "otherErrs": 0, "stubs": ["indexedDB.open"], "grade": "B",
            })
            + "\n```\n"
        )
        with open(issues, "w", encoding="utf-8") as f:
            json.dump([{"number": 1, "body": body}], f)
        entries = load_entries(seed_json=seed, issues_json=issues)
        assert len(entries) == 2, f"expected 2 entries, got {len(entries)}"
        md = render_markdown(entries)
        assert "| `bench-mz` | RK3566 | Panfrost | beta | **A** | 58.3 |" in md
        assert "| `abcdef123456` | RG35XX H (H700) | libmali | beta | **B** | 35.0 |" in md
        assert "indexedDB.open" in md
        print("pocketmz-compat-aggregate selftest ok")
    finally:
        for fn in os.listdir(tmp):
            os.remove(os.path.join(tmp, fn))
        os.rmdir(tmp)


def main():
    ap = argparse.ArgumentParser(description="Aggregate anonymized PocketMZ compatibility summaries")
    ap.add_argument("--seed-json", help="Baseline JSON file (list of schemaVersion=1 summaries)")
    ap.add_argument("--dir", action="append", default=[], help="Directory or JSON file of summaries")
    ap.add_argument("--issues-json", help="GitHub issues JSON array from gh api")
    ap.add_argument("--out", help="Output Markdown path (defaults to stdout)")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()

    if args.selftest:
        run_selftest()
        return 0

    entries = load_entries(seed_json=args.seed_json, dirs=args.dir, issues_json=args.issues_json)
    md = render_markdown(entries)
    if args.out:
        with open(args.out, "w", encoding="utf-8", newline="\n") as f:
            f.write(md)
        print(f"wrote {args.out} ({len(entries)} entries)")
    else:
        sys.stdout.write(md)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
