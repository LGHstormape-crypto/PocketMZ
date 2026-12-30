#!/usr/bin/env python3
"""Regression tests for scripts/pocketmz_meta.py, launchers, and pocketmz-run.sh playtime hooks."""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

REPO = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
SCRIPTS = os.path.join(REPO, "scripts")
if SCRIPTS not in sys.path:
    sys.path.insert(0, SCRIPTS)

import pocketmz_meta as pmz_meta


def test_atomic_write_and_legacy_migration():
    d = tempfile.mkdtemp(prefix="pmz-meta-")
    try:
        meta_path = os.path.join(d, "library-meta.json")
        state_path = os.path.join(d, "state.json")
        with open(state_path, "w", encoding="utf-8") as f:
            json.dump({"favs": ["GameA"], "favorites": ["GameB", "GameA"], "tab": "all"}, f)

        m = pmz_meta.load_meta(meta_path, state_path)
        assert os.path.isfile(meta_path), "library-meta.json must be created on migration"
        assert pmz_meta.get_entry(m, "GameA")["favorite"] is True
        assert pmz_meta.get_entry(m, "GameB")["favorite"] is True
        # Legacy state.json must not be stripped
        with open(state_path, "r", encoding="utf-8") as f:
            st = json.load(f)
        assert "favs" in st and "favorites" in st
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_record_play_session_bounds():
    d = tempfile.mkdtemp(prefix="pmz-meta-rec-")
    try:
        meta_path = os.path.join(d, "library-meta.json")
        # < 5s ignored
        m = pmz_meta.record_play_session(meta_path, "G1", 4, ended_at=1700000100)
        assert pmz_meta.get_entry(m, "G1")["playSeconds"] == 0
        assert pmz_meta.get_entry(m, "G1")["launchCount"] == 0
        # negative ignored
        m = pmz_meta.record_play_session(meta_path, "G1", -10, ended_at=1700000200)
        assert pmz_meta.get_entry(m, "G1")["playSeconds"] == 0
        # > 86400 ignored
        m = pmz_meta.record_play_session(meta_path, "G1", 86401, ended_at=1700000300)
        assert pmz_meta.get_entry(m, "G1")["playSeconds"] == 0
        # valid 5s and 86400s accumulated
        pmz_meta.record_play_session(meta_path, "G1", 5, ended_at=1700000400)
        m = pmz_meta.record_play_session(meta_path, "G1", 86400, ended_at=1700000500)
        ent = pmz_meta.get_entry(m, "G1")
        assert ent["playSeconds"] == 86405
        assert ent["launchCount"] == 2
        assert ent["lastPlayedAt"] == 1700000500
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_filter_and_sort_matrix():
    games = [
        {"id": "Alpha", "title": "Alpha", "kind": "mv", "lastPlayed": 500},
        {"id": "Beta", "title": "Beta", "kind": "MZ", "lastPlayed": 0},
        {"id": "Gamma", "title": "Gamma", "kind": "mv", "lastPlayed": 100},
        {"id": "Delta", "title": "Delta", "kind": "mz", "lastPlayed": 0},
    ]
    meta = {
        "version": 1,
        "games": {
            "Alpha": {"favorite": False, "status": "completed", "playSeconds": 100, "lastPlayedAt": 0},
            "Beta": {"favorite": True, "status": "playing", "playSeconds": 3600, "lastPlayedAt": 1000},
            "Gamma": {"favorite": False, "status": "playing", "playSeconds": 7200, "lastPlayedAt": 200},
            "Delta": {"favorite": True, "status": "", "playSeconds": 0, "lastPlayedAt": 300},
        },
    }
    # Filters
    assert [g["id"] for g in pmz_meta.filter_and_sort_games(games, meta, "all", "name", fav_first=False)] == ["Alpha", "Beta", "Delta", "Gamma"]
    assert [g["id"] for g in pmz_meta.filter_and_sort_games(games, meta, "fav", "recent", fav_first=True)] == ["Beta", "Delta"]
    assert [g["id"] for g in pmz_meta.filter_and_sort_games(games, meta, "playing", "playtime", fav_first=False)] == ["Gamma", "Beta"]
    assert [g["id"] for g in pmz_meta.filter_and_sort_games(games, meta, "completed", "recent", fav_first=False)] == ["Alpha"]
    assert [g["id"] for g in pmz_meta.filter_and_sort_games(games, meta, "mv", "name", fav_first=False)] == ["Alpha", "Gamma"]
    assert [g["id"] for g in pmz_meta.filter_and_sort_games(games, meta, "mz", "name", fav_first=True)] == ["Beta", "Delta"]

    # Sort recent with fav_first=True and legacy lastPlayed fallback (Alpha has lastPlayed=500, Gamma=200)
    rec = [g["id"] for g in pmz_meta.filter_and_sort_games(games, meta, "all", "recent", fav_first=True)]
    assert rec == ["Beta", "Delta", "Alpha", "Gamma"], rec

    # Sort playtime with fav_first=False
    pt = [g["id"] for g in pmz_meta.filter_and_sort_games(games, meta, "all", "playtime", fav_first=False)]
    assert pt == ["Gamma", "Beta", "Alpha", "Delta"], pt


def test_game_config_preservation_and_renderscale():
    d = tempfile.mkdtemp(prefix="pmz-gcfg-")
    try:
        gid = "TestGame"
        cfg_path = pmz_meta.game_config_path(d, gid)
        os.makedirs(os.path.dirname(cfg_path), exist_ok=True)
        existing = {
            "keyMap": {"x": "tab", "a": "nothing"},
            "showCheats": True,
            "backupTarget": "sd2",
            "autoMsgDelayMs": 2500,
            "renderScale": "off",
        }
        pmz_meta.atomic_write_json(cfg_path, existing)

        # Update renderScale to native & shader to sharp; preserve all in-game fields
        res = pmz_meta.save_game_config(d, gid, {"renderScale": "native", "shader": "sharp"})
        assert res["keyMap"] == {"x": "tab", "a": "nothing"}
        assert res["showCheats"] is True
        assert res["backupTarget"] == "sd2"
        assert res["autoMsgDelayMs"] == 2500
        assert res["renderScale"] == "native"
        assert res["shader"] == "sharp"

        # "default" removes only that key
        res2 = pmz_meta.save_game_config(d, gid, {"shader": "default", "renderScale": "auto"})
        assert "shader" not in res2
        assert res2["renderScale"] == "screen"
        assert res2["keyMap"] == {"x": "tab", "a": "nothing"}

        # Compat helper
        assert pmz_meta.norm_render_scale("auto") == "screen"
        assert pmz_meta.norm_render_scale("off") == "native"
        assert pmz_meta.norm_render_scale("native") == "native"
        assert pmz_meta.norm_render_scale("0.75") == "0.75"
        assert pmz_meta.norm_render_scale("default", allow_default=True) == "default"
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_run_sh_playtime_idempotency():
    bash = shutil.which("bash")
    if sys.platform == "win32":
        git_bash = r"C:\Program Files\Git\bin\bash.exe"
        if os.path.isfile(git_bash):
            bash = git_bash
    if not bash:
        return

    with open(os.path.join(SCRIPTS, "pocketmz-run.sh"), "r", encoding="utf-8") as f:
        run_sh = f.read()

    # Extract pmz_mono_now / pmz_play_start / pmz_play_finish / cleanup block from pocketmz-run.sh
    m = re.search(r"(HK_PID=\"\".*?trap 'cleanup; exit 143' TERM)", run_sh, re.S)
    assert m, "playtime functions + traps must exist in pocketmz-run.sh"
    harness_head = m.group(1)

    d = tempfile.mkdtemp(prefix="pmz-run-sim-")
    py_exe = sys.executable.replace(os.sep, "/")
    try:
        meta_json = os.path.join(d, "launcher", "library", "library-meta.json")
        # Stub external commands referenced inside cleanup()
        script = f"""
set -u
RZ="{d.replace(os.sep, '/')}"
PMZ="{SCRIPTS.replace(os.sep, '/')}"
ID="SimGame"
MENU=""
ESUDO=""
OLD_CPU_GOV=""
OLD_DMC_GOV=""
OLD_GPU_GOV=""
POCKETMZ_DETACHED=""
python3() {{ "{py_exe}" "$@"; }}
timeout() {{ shift 3; "$@"; }}
bash() {{ :; }}
ts() {{ :; }}
swap_tune_off() {{ :; }}
{harness_head}
pmz_mono_now() {{ cat "$RZ/fake_clock"; }}
echo 1000 > "$RZ/fake_clock"
pmz_play_start
echo 1042 > "$RZ/fake_clock"
PLAY_T1="$(pmz_mono_now)"
pmz_play_finish
# Calling pmz_play_finish again and exiting via cleanup() must NOT double-count!
pmz_play_finish
exit 0
"""
        r = subprocess.run([bash, "-c", script], capture_output=True, text=True, timeout=15)
        assert r.returncode == 0, r.stderr
        m1 = pmz_meta.load_meta(meta_json)
        ent = pmz_meta.get_entry(m1, "SimGame")
        assert ent["playSeconds"] == 42, ent
        assert ent["launchCount"] == 1, ent

        # Simulate SIGTERM path: cleanup() records once
        script_term = f"""
set -u
RZ="{d.replace(os.sep, '/')}"
PMZ="{SCRIPTS.replace(os.sep, '/')}"
ID="SimGameTerm"
MENU=""
ESUDO=""
OLD_CPU_GOV=""
OLD_DMC_GOV=""
OLD_GPU_GOV=""
POCKETMZ_DETACHED=""
python3() {{ "{py_exe}" "$@"; }}
timeout() {{ shift 3; "$@"; }}
bash() {{ :; }}
ts() {{ :; }}
swap_tune_off() {{ :; }}
{harness_head}
pmz_mono_now() {{ cat "$RZ/fake_clock"; }}
echo 2000 > "$RZ/fake_clock"
pmz_play_start
echo 2015 > "$RZ/fake_clock"
kill -TERM $$
"""
        r2 = subprocess.run([bash, "-c", script_term], capture_output=True, text=True, timeout=15)
        assert r2.returncode == 143 or r2.returncode < 0, r2.returncode
        m2 = pmz_meta.load_meta(meta_json)
        ent2 = pmz_meta.get_entry(m2, "SimGameTerm")
        assert ent2["playSeconds"] == 15, ent2
        assert ent2["launchCount"] == 1, ent2
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_no_unicode_emoji():
    emoji_re = re.compile(r"[\U0001F300-\U0001FAFF\u2600-\u27BF]")
    for fn in ("pocketmz_meta.py", "pocketmz-launcher-ds.py", "pocketmz-launcher.py"):
        p = os.path.join(SCRIPTS, fn)
        with open(p, "r", encoding="utf-8") as f:
            txt = f.read()
        m = emoji_re.search(txt)
        assert m is None, f"Unexpected emoji in {fn}: {m.group(0)!r}"
        if fn in ("pocketmz-launcher-ds.py", "pocketmz-launcher.py"):
            assert "[*]" not in txt, f"Legacy [*] prefix must be removed from {fn}"
            assert "fav_badge" in txt, f"fav_badge pill must exist in {fn}"
            assert "FAV_BAR" in txt, f"FAV_BAR warm-gold bar must exist in {fn}"


def test_override_tags_hide_internal_fields():
    raw_cfg = {
        "runtime": "nw",
        "renderScale": "native",
        "displayMode": "integer",
        "keyMap": {"x": "tab"},
        "backupTarget": "sd2",
        "autoMsgDelayMs": 2500,
        "autoMsgDynamic": True,
        "skipStopOnChoice": True,
        "skipToggleKey": "r2",
        "autoToggleKey": "l2",
        "touchSensitivity": 1.5,
        "stickDeadzone": 0.15,
        "cursorSpeed": 2.0,
    }
    zh_tags = pmz_meta.format_game_override_tags(raw_cfg, "zh")
    assert zh_tags == ["NW核心", "原生画质", "整数倍", "已改键位"], zh_tags
    joined = " ".join(zh_tags)
    for forbidden in (
        "backupTarget", "autoMsgDelayMs", "autoMsgDynamic", "skipStopOnChoice",
        "skipToggleKey", "autoToggleKey", "touchSensitivity", "stickDeadzone", "cursorSpeed",
    ):
        assert forbidden not in joined, f"Internal field leaked: {forbidden}"
    assert pmz_meta.format_game_override_tags({}, "zh") == []
    assert pmz_meta.format_game_override_tags({"backupTarget": "sd2", "autoMsgDelayMs": 1500}, "zh") == []


def main():
    test_atomic_write_and_legacy_migration()
    test_record_play_session_bounds()
    test_filter_and_sort_matrix()
    test_game_config_preservation_and_renderscale()
    test_override_tags_hide_internal_fields()
    test_run_sh_playtime_idempotency()
    test_no_unicode_emoji()
    print("[test_pocketmz_meta] ALL PASS")


if __name__ == "__main__":
    main()
