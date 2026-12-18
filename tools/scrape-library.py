#!/usr/bin/env python3
"""PC-side batch cover & metadata scraper for PocketMZ (local or SSH -> BananaOS)."""

import argparse
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile

REPO = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
SCRIPTS = os.path.join(REPO, "scripts")
if SCRIPTS not in sys.path:
    sys.path.insert(0, SCRIPTS)

import pocketmz_meta as pmz_meta
import pocketmz_scrape as pmz_scrape

try:
    from PIL import Image
except ImportError:
    Image = None


def resize_cover_pil(img_bytes, ext):
    """Resize cover/sample to max width 640px JPEG Q85 for crisp DS display."""
    if Image is None:
        return img_bytes, ext
    try:
        with Image.open(io.BytesIO(img_bytes)) as im:
            w, h = im.size
            if w > 640:
                nh = max(1, int(round(h * (640.0 / w))))
                im = im.resize((640, nh), Image.Resampling.LANCZOS)
            if im.mode not in ("RGB", "L"):
                im = im.convert("RGB")
            elif im.mode == "L":
                im = im.convert("RGB")
            buf = io.BytesIO()
            im.save(buf, format="JPEG", quality=85, optimize=True)
            return buf.getvalue(), "jpg"
    except Exception:
        return img_bytes, ext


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


def _select_games(games, only=None):
    if not only:
        return list(games)
    needle = str(only).strip().lower()
    out = []
    for g in games:
        gid = str(g.get("id") or "").lower()
        code = pmz_scrape.extract_work_code(g).lower()
        if gid == needle or code == needle:
            out.append(g)
    return out


def _run_scrape(lib_dir, games, force=False, dry_run=False, prune=False, only=None):
    targets = _select_games(games, only=only)
    scrape_data = pmz_scrape.load_scrape(lib_dir)
    ok_cnt = skip_cnt = err_cnt = 0
    new_covers = []

    for g in targets:
        gid = str(g.get("id") or "")
        code = pmz_scrape.extract_work_code(g)
        if not code:
            continue
        ent = scrape_data["games"].get(gid) or {}
        if dry_run:
            state = "force" if force else ("cached" if ent.get("fetchedAt") else "pending")
            print(f"[dry-run] code={code} id={gid} state={state}")
            continue
        st, res = pmz_scrape.scrape_game(lib_dir, g, force=force, resize_fn=resize_cover_pil)
        if st == "ok":
            ok_cnt += 1
            cf = (res or {}).get("coverFile") or ""
            if cf:
                new_covers.append(cf)
            for sf in ((res or {}).get("sampleFiles") or []):
                new_covers.append(sf)
            print(f"[ok] {code} -> {gid} ({(res or {}).get('circle', '')}, samples={len((res or {}).get('sampleFiles') or [])})")
        elif st in ("cached", "cooldown"):
            skip_cnt += 1
            print(f"[{st}] {code} -> {gid}")
        else:
            err_cnt += 1
            print(f"[{st}] {code} -> {gid} ({(res or {}).get('lastError', '')})")

    if prune and not dry_run:
        valid_ids = [g.get("id") for g in games if g.get("id")]
        rf, re_cnt = pmz_scrape.prune_orphan_covers(lib_dir, valid_ids)
        print(f"[prune] removed_files={rf} removed_entries={re_cnt}")
    elif prune and dry_run:
        valid_ids = {str(g.get("id")) for g in games if g.get("id")}
        stale = [gid for gid in scrape_data["games"] if gid not in valid_ids]
        print(f"[dry-run][prune] stale_entries={len(stale)}")

    if not dry_run:
        print(f"[summary] ok={ok_cnt} skipped={skip_cnt} err={err_cnt}")
    return new_covers


def main(argv=None):
    ap = argparse.ArgumentParser(description="PocketMZ batch cover & metadata scraper")
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--local", help="Local launcher/library directory")
    src.add_argument("--ssh", help="Remote SSH target (e.g. root@192.168.31.23)")
    ap.add_argument("--key", default="", help="SSH private key path")
    ap.add_argument("--data", default="/data/roms/ports/PocketMZ/data", help="Remote POCKETMZ_DATA dir")
    ap.add_argument("--force", action="store_true", help="Ignore cache and cooldown")
    ap.add_argument("--only", default="", help="Filter by exact game_id or RJ/VJ/BJ code")
    ap.add_argument("--dry-run", action="store_true", help="List detected codes without network or writes")
    ap.add_argument("--prune", action="store_true", help="Prune orphaned .scrape.* covers and entries")
    args = ap.parse_args(argv)

    if args.local:
        lib_dir = os.path.abspath(args.local)
        lib_path = os.path.join(lib_dir, "library.json")
        lib = pmz_meta._read_json(lib_path)
        if not isinstance(lib, dict) or not isinstance(lib.get("games"), list):
            print(f"ERROR: invalid library.json: {lib_path}", file=sys.stderr)
            return 1
        _run_scrape(lib_dir, lib["games"], force=args.force, dry_run=args.dry_run, prune=args.prune, only=args.only)
        return 0

    # SSH mode: read-only pull -> local scrape -> scp -O push (unless --dry-run)
    opts = _ssh_opts(args.key)
    remote_lib = args.data.rstrip("/") + "/launcher/library"
    stage = tempfile.mkdtemp(prefix="pmz-scrape-ssh-")
    try:
        r_lib = subprocess.run(
            ["ssh"] + opts + [args.ssh, f"cat '{remote_lib}/library.json'"],
            capture_output=True, text=True, encoding="utf-8", timeout=20, check=True,
        )
        lib = json.loads(r_lib.stdout)
        games = lib.get("games") or []
        with open(os.path.join(stage, "library.json"), "w", encoding="utf-8") as f:
            json.dump(lib, f, ensure_ascii=False)

        r_scr = subprocess.run(
            ["ssh"] + opts + [args.ssh, f"[ -f '{remote_lib}/library-scrape.json' ] && cat '{remote_lib}/library-scrape.json' || echo '{{}}'"],
            capture_output=True, text=True, encoding="utf-8", timeout=20, check=True,
        )
        with open(os.path.join(stage, "library-scrape.json"), "w", encoding="utf-8") as f:
            f.write(r_scr.stdout or "{}")

        print(f"[ssh] loaded {len(games)} games from {args.ssh}:{remote_lib}")
        new_covers = _run_scrape(stage, games, force=args.force, dry_run=args.dry_run, prune=args.prune, only=args.only)
        if args.dry_run:
            return 0

        if new_covers:
            subprocess.run(["ssh"] + opts + [args.ssh, f"mkdir -p '{remote_lib}/covers'"], check=True, timeout=20)
            cover_paths = [os.path.join(stage, "covers", c) for c in new_covers]
            subprocess.run(["scp", "-O"] + opts + cover_paths + [f"{args.ssh}:{remote_lib}/covers/"], check=True, timeout=60)

        local_scr = os.path.join(stage, "library-scrape.json")
        if os.path.isfile(local_scr):
            subprocess.run(
                ["scp", "-O"] + opts + [local_scr, f"{args.ssh}:{remote_lib}/library-scrape.json.tmp"],
                check=True, timeout=20,
            )
            subprocess.run(
                ["ssh"] + opts + [args.ssh, f"mv -f '{remote_lib}/library-scrape.json.tmp' '{remote_lib}/library-scrape.json'"],
                check=True, timeout=20,
            )
            print("[ssh] synced library-scrape.json & covers.")
        return 0
    finally:
        shutil.rmtree(stage, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
