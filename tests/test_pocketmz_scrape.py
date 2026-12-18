#!/usr/bin/env python3
"""Regression tests for scripts/pocketmz_scrape.py & tools/scrape-library.py."""

import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.error

REPO = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
SCRIPTS = os.path.join(REPO, "scripts")
TOOLS = os.path.join(REPO, "tools")
for p in (SCRIPTS, TOOLS):
    if p not in sys.path:
        sys.path.insert(0, p)

import pocketmz_meta as pmz_meta
import pocketmz_scrape as pmz_scrape

PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
JPG_BYTES = b"\xff\xd8\xff\xe0" + b"\x00" * 32
WEBP_BYTES = b"RIFF\x24\x00\x00\x00WEBP" + b"\x00" * 24


class _FakeResp:
    def __init__(self, data):
        self._data = data

    def read(self, n=-1):
        return self._data if n < 0 else self._data[:n]

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def test_extract_work_code():
    assert pmz_scrape.extract_work_code({"dir": "/roms/RJ01319586 小悪魔"}) == "RJ01319586"
    assert pmz_scrape.extract_work_code({"dir": "/roms/vj123456_test"}) == "VJ123456"
    assert pmz_scrape.extract_work_code({"id": "bj1234567", "title": "foo"}) == "BJ1234567"
    assert pmz_scrape.extract_work_code({"title": "[rj01234567] Title"}) == "RJ01234567"
    # Boundary rejection
    assert pmz_scrape.extract_work_code({"id": "ARJ123456", "title": "RJ123456789"}) == ""
    assert pmz_scrape.extract_work_code({"id": "ランダムレリック"}) == ""


def test_scrape_http_fallback_magic_cooldown_and_isolation():
    d = tempfile.mkdtemp(prefix="pmz-scrape-")
    try:
        # Existing user meta must remain completely untouched
        meta_path = os.path.join(d, "library-meta.json")
        pmz_meta.update_game_meta(meta_path, "G_HOME", favorite=True, status="playing")
        pmz_meta.record_play_session(meta_path, "G_HOME", 120, ended_at=1700000000)
        before_meta = open(meta_path, "rb").read()

        # 1) maniax -> 404, home -> 200 JSON array with //img.dlsite.jp/... + valid JPEG
        seen_urls = []

        def opener_home(req, timeout=6.0):
            u = req.full_url
            seen_urls.append(u)
            if "/maniax/api/" in u:
                raise urllib.error.HTTPError(u, 404, "Not Found", {}, None)
            if "/home/api/" in u:
                payload = [{
                    "work_name": "Test Work",
                    "maker_name": "TestCircle",
                    "regist_date": "2025-02-14 00:00:00",
                    "genres": [{"name": "RPG"}, {"name": "Fantasy"}, {"name": "RPG"}, {"name": ""}],
                    "image_main": {"url": "//img.dlsite.jp/modpub/images2/work/doujin/RJ01234567.jpg"},
                    "image_samples": [
                        {"url": "//img.dlsite.jp/modpub/images2/work/doujin/RJ01234567_smp1.jpg"},
                        {"url": "https://img.dlsite.jp/modpub/images2/work/doujin/RJ01234567_smp2.webp"},
                    ],
                }]
                return _FakeResp(json.dumps(payload).encode("utf-8"))
            if u == "https://img.dlsite.jp/modpub/images2/work/doujin/RJ01234567.jpg":
                return _FakeResp(JPG_BYTES)
            if u == "https://img.dlsite.jp/modpub/images2/work/doujin/RJ01234567_smp1.jpg":
                return _FakeResp(JPG_BYTES)
            if u == "https://img.dlsite.jp/modpub/images2/work/doujin/RJ01234567_smp2.webp":
                return _FakeResp(WEBP_BYTES)
            raise AssertionError("Unexpected URL: " + u)

        g = {"id": "G_HOME", "title": "RJ01234567 Test"}
        st, ent = pmz_scrape.scrape_game(d, g, opener=opener_home, now_ts=1700001000)
        assert st == "ok", (st, ent)
        assert any("/maniax/api/" in u for u in seen_urls)
        assert any("/home/api/" in u for u in seen_urls)
        assert ent["circle"] == "TestCircle"
        assert ent["releaseDate"] == "2025-02-14"
        assert ent["tags"] == ["RPG", "Fantasy"]
        assert ent["coverFile"] == "G_HOME.scrape.jpg"
        assert ent["sampleFiles"] == ["G_HOME.sample1.jpg", "G_HOME.sample2.webp"], ent["sampleFiles"]
        assert os.path.isfile(os.path.join(d, "covers", "G_HOME.scrape.jpg"))
        assert os.path.isfile(os.path.join(d, "covers", "G_HOME.sample1.jpg"))
        assert os.path.isfile(os.path.join(d, "covers", "G_HOME.sample2.webp"))

        # Verify library-meta.json was NOT touched at all
        assert open(meta_path, "rb").read() == before_meta

        # 2) Reject fake HTML image response
        def opener_bad_img(req, timeout=6.0):
            u = req.full_url
            if "/api/" in u:
                return _FakeResp(json.dumps([{"work_name": "X", "maker_name": "C", "image_main": {"url": "https://x.test/a.jpg"}}]).encode())
            return _FakeResp(b"<html>not an image</html>")

        st2, ent2 = pmz_scrape.scrape_game(d, {"id": "G_BADIMG", "title": "RJ01111111"}, opener=opener_bad_img, now_ts=1700002000)
        assert st2 == "ok"
        assert ent2["coverFile"] == ""
        assert "invalid_image_magic" in ent2["lastError"]

        # 3) 404 -> 7-day cooldown; force=True bypasses cooldown
        calls = [0]

        def opener_404(req, timeout=6.0):
            calls[0] += 1
            raise urllib.error.HTTPError(req.full_url, 404, "Not Found", {}, None)

        st3, ent3 = pmz_scrape.scrape_game(d, {"id": "G_404", "title": "RJ02222222"}, opener=opener_404, now_ts=1000)
        assert st3 == "not_found"
        assert ent3["cooldownUntil"] == 1000 + 7 * 86400
        prev_calls = calls[0]
        st3_cd, _ = pmz_scrape.scrape_game(d, {"id": "G_404", "title": "RJ02222222"}, opener=opener_404, now_ts=2000)
        assert st3_cd == "cooldown" and calls[0] == prev_calls
        st3_f, _ = pmz_scrape.scrape_game(d, {"id": "G_404", "title": "RJ02222222"}, force=True, opener=opener_404, now_ts=2000)
        assert st3_f == "not_found" and calls[0] > prev_calls

        # 4) Timeout -> 1-hour cooldown
        def opener_to(req, timeout=6.0):
            raise TimeoutError("timed out")

        st4, ent4 = pmz_scrape.scrape_game(d, {"id": "G_TO", "title": "RJ03333333"}, opener=opener_to, now_ts=5000)
        assert st4 == "error" and ent4["cooldownUntil"] == 5000 + 3600
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_cover_priority_and_prune():
    d = tempfile.mkdtemp(prefix="pmz-prio-")
    try:
        cov = os.path.join(d, "covers")
        os.makedirs(cov, exist_ok=True)
        gdir = os.path.join(d, "game_src")
        tdir = os.path.join(gdir, "img", "titles1")
        os.makedirs(tdir, exist_ok=True)
        plain_p = os.path.join(tdir, "Title.png")
        with open(plain_p, "wb") as f:
            f.write(PNG_BYTES)

        g = {"id": "Game1", "dir": gdir, "cover1": "Game1-1.png"}
        # Level 4: plain img/titles1
        assert pmz_scrape.resolve_cover_path(d, g) == plain_p

        # Level 3: covers/Game1-1.png
        c1 = os.path.join(cov, "Game1-1.png")
        with open(c1, "wb") as f:
            f.write(PNG_BYTES)
        assert pmz_scrape.resolve_cover_path(d, g) == c1

        # Level 2: covers/Game1.scrape.webp
        sc = os.path.join(cov, "Game1.scrape.webp")
        with open(sc, "wb") as f:
            f.write(WEBP_BYTES)
        assert pmz_scrape.resolve_cover_path(d, g, {"coverFile": "Game1.scrape.webp"}) == sc

        # Level 1: covers/Game1.custom.png
        cu = os.path.join(cov, "Game1.custom.png")
        with open(cu, "wb") as f:
            f.write(PNG_BYTES)
        assert pmz_scrape.resolve_cover_path(d, g, {"coverFile": "Game1.scrape.webp"}) == cu

        # Legacy -2.png / -3.png / cover2 must be strictly ignored
        c2 = os.path.join(cov, "Game1-2.png")
        c3 = os.path.join(cov, "Game1-3.png")
        with open(c2, "wb") as f:
            f.write(PNG_BYTES)
        with open(c3, "wb") as f:
            f.write(PNG_BYTES)
        g["cover2"] = "Game1-2.png"

        # Multi-image preview order: custom > cover > sample > screenshot > single title
        shot_dir = os.path.join(d, "shots")
        os.makedirs(shot_dir, exist_ok=True)
        shot_p = os.path.join(shot_dir, "Game1-20261201-120000.png")
        with open(shot_p, "wb") as f:
            f.write(PNG_BYTES)
        smp_p = os.path.join(cov, "Game1.sample1.jpg")
        with open(smp_p, "wb") as f:
            f.write(JPG_BYTES)
        pv = pmz_scrape.resolve_preview_images(d, g, {"coverFile": "Game1.scrape.webp", "sampleFiles": ["Game1.sample1.jpg"]}, screenshot_dirs=[shot_dir])
        kinds = [k for _, k in pv]
        paths = [os.path.basename(p) for p, _ in pv]
        assert kinds == ["custom", "cover", "sample", "screenshot", "title"], (kinds, pv)
        assert "Game1-2.png" not in paths and "Game1-3.png" not in paths, paths

        # Hotkeys 40-char truncated screenshot name matching
        long_id = "A" * 55
        long_shot = os.path.join(shot_dir, ("A" * 40) + "-20261202-010203.png")
        with open(long_shot, "wb") as f:
            f.write(PNG_BYTES)
        pv_long = pmz_scrape.resolve_preview_images(d, {"id": long_id}, screenshot_dirs=[shot_dir])
        assert pv_long == [(long_shot, "screenshot")], pv_long

        # Verify pocketmz-library.py only extracts titles1 (no titles2 / pictures)
        import importlib.util
        lib_spec = importlib.util.spec_from_file_location("pmz_lib_mod", os.path.join(SCRIPTS, "pocketmz-library.py"))
        pmz_lib = importlib.util.module_from_spec(lib_spec)
        lib_spec.loader.exec_module(pmz_lib)
        web = os.path.join(d, "mock_game")
        for sub, fn in (("titles1", "MainTitle.png"), ("titles2", "FrameOverlay.png"), ("pictures", "Layer.png")):
            os.makedirs(os.path.join(web, "img", sub), exist_ok=True)
            with open(os.path.join(web, "img", sub, fn), "wb") as f:
                f.write(PNG_BYTES)
        out_c1 = os.path.join(cov, "MockG-1.png")
        res_c1 = pmz_lib.cover(web, {"title1Name": "MainTitle", "title2Name": "FrameOverlay"}, "MainTitle", "titles1", out_c1)
        assert res_c1 == "MockG-1.png" and os.path.isfile(out_c1)
        assert not os.path.exists(os.path.join(cov, "MockG-2.png"))

        # Orphan prune: GameOrphan.scrape.jpg & GameOrphan.sample1.jpg removed, .custom.* kept
        orphan_sc = os.path.join(cov, "GameOrphan.scrape.jpg")
        orphan_sm = os.path.join(cov, "GameOrphan.sample1.jpg")
        orphan_cu = os.path.join(cov, "GameOrphan.custom.jpg")
        with open(orphan_sc, "wb") as f:
            f.write(JPG_BYTES)
        with open(orphan_sm, "wb") as f:
            f.write(JPG_BYTES)
        with open(orphan_cu, "wb") as f:
            f.write(JPG_BYTES)
        pmz_scrape.update_scrape_entry(d, "GameOrphan", {"workCode": "RJ999999", "coverFile": "GameOrphan.scrape.jpg", "sampleFiles": ["GameOrphan.sample1.jpg"]})
        rf, re_cnt = pmz_scrape.prune_orphan_covers(d, ["Game1"])
        assert rf == 2 and re_cnt == 1, (rf, re_cnt)
        assert not os.path.exists(orphan_sc) and not os.path.exists(orphan_sm)
        assert os.path.exists(orphan_cu) and os.path.exists(cu)
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_cli_dry_run_and_no_emoji():
    d = tempfile.mkdtemp(prefix="pmz-cli-")
    try:
        lib_p = os.path.join(d, "library.json")
        with open(lib_p, "w", encoding="utf-8") as f:
            json.dump({"games": [{"id": "RJ01319586 Test", "title": "Test"}]}, f)
        r = subprocess.run(
            [sys.executable, os.path.join(TOOLS, "scrape-library.py"), "--local", d, "--dry-run"],
            capture_output=True, text=True, timeout=15,
        )
        assert r.returncode == 0, r.stderr
        assert "RJ01319586" in r.stdout
    finally:
        shutil.rmtree(d, ignore_errors=True)

    emoji_re = re.compile(r"[\U0001F300-\U0001FAFF\u2600-\u27BF]")
    for p in (os.path.join(SCRIPTS, "pocketmz_scrape.py"), os.path.join(TOOLS, "scrape-library.py")):
        with open(p, "r", encoding="utf-8") as f:
            assert emoji_re.search(f.read()) is None, f"Emoji found in {p}"


def main():
    test_extract_work_code()
    test_scrape_http_fallback_magic_cooldown_and_isolation()
    test_cover_priority_and_prune()
    test_cli_dry_run_and_no_emoji()
    print("[test_pocketmz_scrape] ALL PASS")


if __name__ == "__main__":
    main()
