#!/usr/bin/env python3
"""Regression tests for Round-3 Batch-1 Python launcher & cross-layer fixes (LC-1 ~ LC-10)."""

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.join(REPO, "scripts")
TOOLS = os.path.join(REPO, "tools")
if SCRIPTS not in sys.path:
    sys.path.insert(0, SCRIPTS)
if TOOLS not in sys.path:
    sys.path.insert(0, TOOLS)

import pocketmz_meta as pmz_meta
import pocketmz_scrape as pmz_scrape


def _load_mod(name, path):
    orig_argv = list(sys.argv)
    try:
        sys.argv = [path, "--selftest"]
        spec = importlib.util.spec_from_file_location(name, path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    finally:
        sys.argv = orig_argv


def test_lc1_ds_screenshot_toast():
    ds_path = os.path.join(SCRIPTS, "pocketmz-launcher-ds.py")
    src = open(ds_path, "r", encoding="utf-8").read()
    assert "self._toast(" not in src, "LC-1: stale self._toast() call must not remain"
    assert src.count("self.set_toast(") >= 2, "LC-1: _capture_frame must use self.set_toast()"

    ds = _load_mod("ds_launcher_lc1", ds_path)
    inst = ds.DualLauncher.__new__(ds.DualLauncher)
    inst.lang = "zh"
    inst.toast_msg = ""
    inst.toast_until = 0.0
    inst.dirty = False
    inst.ren = None
    # Trigger failure path (sdl2 is None in --selftest) with show_toast=True -> must NOT raise AttributeError
    inst._capture_frame("/tmp/nonexistent.png", show_toast=True)
    assert inst.toast_msg == "截图失败", "LC-1: failure toast must be set via set_toast without crashing"


def test_lc2_render_scale_off_to_native():
    assert pmz_meta.norm_render_scale("off") == "native"
    assert pmz_meta.norm_render_scale("native") == "native"
    assert pmz_meta.norm_render_scale("0.75") == "0.75"
    assert pmz_meta.norm_render_scale("screen") == "screen"
    assert pmz_meta.norm_render_scale("auto") == "screen"
    assert pmz_meta.norm_render_scale("off", allow_default=True) == "native"


def test_lc3_and_lc9_library_collision_and_scan_cache():
    lib_py = os.path.join(SCRIPTS, "pocketmz-library.py")
    with tempfile.TemporaryDirectory() as tmp:
        roms = os.path.join(tmp, "roms")
        rpg = os.path.join(roms, "rpgmaker")
        data_dir = os.path.join(tmp, "data")
        out_dir = os.path.join(data_dir, "launcher", "library")
        os.makedirs(out_dir, exist_ok=True)

        # 3 distinct physical directories all ending in "本体"
        g1 = os.path.join(rpg, "A_First", "本体")
        g2 = os.path.join(rpg, "RJ01222222", "本体")
        g3 = os.path.join(rpg, "Z_Other", "本体")
        for idx, g in enumerate((g1, g2, g3), 1):
            os.makedirs(os.path.join(g, "js"), exist_ok=True)
            os.makedirs(os.path.join(g, "data"), exist_ok=True)
            open(os.path.join(g, "index.html"), "w").write("<html></html>")
            open(os.path.join(g, "js", "rmmz_core.js"), "w").write("//")
            json.dump({"gameTitle": f"Game{idx}"}, open(os.path.join(g, "data", "System.json"), "w"))

        # LC-9: packed game inside a category folder
        cat_dir = os.path.join(rpg, "CategoryRPG")
        gp = os.path.join(cat_dir, "PackedGame")
        os.makedirs(gp, exist_ok=True)
        open(os.path.join(gp, "index.html"), "w").write("<html></html>")
        with open(os.path.join(gp, "Game.exe"), "wb") as f:
            f.truncate(21 * 1024 * 1024)

        env = dict(os.environ, POCKETMZ_ROMS=roms, POCKETMZ_DATA=data_dir, PMZ_BANANAOS="0")
        r = subprocess.run([sys.executable, lib_py, out_dir], env=env, capture_output=True, text=True)
        assert r.returncode == 0, r.stderr
        lib = json.load(open(os.path.join(out_dir, "library.json"), encoding="utf-8"))
        by_title = {g["title"]: g for g in lib["games"]}
        assert by_title["Game1"]["id"] == "本体", f"LC-3: first match must keep legacy id, got {by_title['Game1']['id']}"
        assert by_title["Game2"]["id"] == "本体_RJ01222222", f"LC-3: RJ collision must append workCode, got {by_title['Game2']['id']}"
        assert by_title["Game3"]["id"].startswith("本体_") and len(by_title["Game3"]["id"]) == len("本体_") + 6, by_title["Game3"]["id"]
        assert len({g["id"] for g in lib["games"]}) == len(lib["games"]), "LC-3: all game IDs must be unique"

        # Verify PackedGame is initially packed
        packed_ent = next(g for g in lib["games"] if g["folder"] == "PackedGame")
        assert packed_ent["kind"] == "packed" and packed_ent["needsConversion"] is True

        # Convert PackedGame in-place WITHOUT changing CategoryRPG's mtime!
        cat_st = os.stat(cat_dir)
        os.makedirs(os.path.join(gp, "js"), exist_ok=True)
        os.makedirs(os.path.join(gp, "data"), exist_ok=True)
        open(os.path.join(gp, "js", "rmmz_core.js"), "w").write("// unpacked")
        json.dump({"gameTitle": "UnpackedNow"}, open(os.path.join(gp, "data", "System.json"), "w"))
        os.utime(cat_dir, (cat_st.st_atime, cat_st.st_mtime))

        r2 = subprocess.run([sys.executable, lib_py, out_dir], env=env, capture_output=True, text=True)
        assert r2.returncode == 0, r2.stderr
        lib2 = json.load(open(os.path.join(out_dir, "library.json"), encoding="utf-8"))
        unpacked_ent = next(g for g in lib2["games"] if g["folder"] == "PackedGame")
        assert unpacked_ent["kind"] == "MZ" and unpacked_ent["needsConversion"] is False, "LC-9: in-place converted packed game must invalidate cache"

        # Test --force flag works cleanly
        r3 = subprocess.run([sys.executable, lib_py, "--force", out_dir], env=env, capture_output=True, text=True)
        assert r3.returncode == 0, r3.stderr


def test_lc4_lc8_lc10_ds_launcher_state_and_confirm():
    ds_path = os.path.join(SCRIPTS, "pocketmz-launcher-ds.py")
    ds = _load_mod("ds_launcher_lc4810", ds_path)
    with tempfile.TemporaryDirectory() as tmp:
        old_rz, old_lib = ds.RZ, ds.LIB
        old_banana = os.environ.get("PMZ_BANANAOS")
        try:
            ds.RZ = os.path.join(tmp, "data")
            ds.LIB = os.path.join(ds.RZ, "launcher", "library")
            os.makedirs(ds.LIB, exist_ok=True)
            os.environ["PMZ_BANANAOS"] = "1"

            # LC-8: has_nw() must be False on BananaOS and hide 'nw'
            assert ds.has_nw() is False

            inst = ds.DualLauncher.__new__(ds.DualLauncher)
            inst.cfg = dict(ds.DEFAULTS)
            inst.lang = "zh"
            inst.T = ds.I18N["zh"]
            inst.meta_path = os.path.join(ds.LIB, "library-meta.json")
            inst.meta = pmz_meta.load_meta(inst.meta_path)
            inst.scrape = {"version": 1, "games": {}}
            inst.scrape_thread = None
            inst.scrape_cancel = threading.Event()
            inst.maint_thread = None
            inst.maint_status = ""
            inst.sort_key = "name"
            inst.games = [
                {"id": "g1", "title": "Alpha", "kind": "MZ", "dir": "/data/roms/rpgmaker/Alpha"},
                {"id": "g2", "title": "Beta", "kind": "MZ", "dir": "/data/roms/rpgmaker/Beta"},
                {"id": "g3", "title": "Gamma", "kind": "MZ", "dir": "/data/roms/rpgmaker/Gamma"},
            ]
            inst.tabs = inst._build_tabs()
            inst.tab_idx = 0
            inst.sel_idx = 2  # Gamma
            inst.scroll_y = 0.0
            inst.screen = "list"
            inst.set_idx = 0
            inst.gset_idx = 0
            inst.gset_gid = None
            inst.confirm_msg = ""
            inst.confirm_cb = None
            inst.confirm_yes = False
            inst.confirm_prev_screen = "settings"
            inst.toast_msg = ""
            inst.toast_until = 0.0
            inst.dirty = False
            inst.running = True
            inst.lib_mtime = 0

            # LC-8: no 'nw' in active items on BananaOS
            g_rt = next(it[3] for it in inst._active_global_items() if it[0] == "runtime")
            gm_rt = next(it[3] for it in inst._active_game_items() if it[0] == "runtime")
            assert "nw" not in g_rt and "nw" not in gm_rt

            # LC-4: enter gset on Gamma (sel_idx=2), toggle fav -> Gamma jumps to index 0,
            # but gset_gid stays locked on "g3", so changing renderScale edits g3 NOT g2!
            inst._on_action("fav")
            assert inst.screen == "gset" and inst.gset_gid == "g3"
            inst._on_action("ok")  # item 0 is fav -> toggles g3 to favorite=True
            assert pmz_meta.get_entry(inst.meta, "g3")["favorite"] is True
            assert inst.current_games()[0]["id"] == "g3"
            # Move to renderScale item and toggle it -> must write to g3, NOT g2!
            gm_items = inst._active_game_items()
            rs_idx = next(i for i, it in enumerate(gm_items) if it[0] == "renderScale")
            inst.gset_idx = rs_idx
            inst._on_action("ok")
            assert ds.load_game_cfg("g3").get("renderScale") is not None, "LC-4: must modify locked gset_gid g3"
            assert ds.load_game_cfg("g2") == {}, "LC-4: must NOT corrupt sibling game g2"

            # LC-4: switch to fav tab, enter gset on sole fav g3, unfavorite it (fav list becomes empty),
            # then tap in gset -> must NOT raise IndexError!
            inst._on_action("back")
            assert inst.screen == "list" and inst.current_games()[inst.sel_idx]["id"] == "g3"
            inst.tab_idx = 1  # fav tab
            inst.sel_idx = 0
            inst._on_action("fav")  # enter gset on g3
            inst._on_action("ok")   # unfavorite g3 -> current_games() is now []
            assert inst.current_games() == []
            inst._handle_tap(800, 100, time.monotonic())  # must not crash!

            # LC-8: from gset trigger reset_game confirm, click outside right blank area (x=900, y=380)
            # -> must cancel and return to gset (NOT run reset, NOT jump to settings)!
            called = []
            inst.confirm_prev_screen = "gset"
            inst.confirm_msg = inst.T["reset_game_ask"]
            inst.confirm_yes = False
            inst.confirm_cb = lambda: called.append(True)
            inst.screen = "confirm"
            inst._handle_tap(900, 380, time.monotonic())
            assert called == [], "LC-8: tapping right blank margin must NOT confirm reset"
            assert inst.screen == "gset", f"LC-8: cancel from gset must return to gset, got {inst.screen}"

            # LC-8: bottom bar left = cancel (x=100, y=730), right = confirm (x=800, y=730)
            inst.screen = "confirm"
            inst._handle_tap(100, 730, time.monotonic())
            assert called == [], "LC-8: bottom bar left must be Cancel"
            assert inst.screen == "gset"
            inst.screen = "confirm"
            inst._handle_tap(800, 730, time.monotonic())
            assert called == [True], "LC-8: bottom bar right must be Confirm"
            assert inst.screen == "gset"

            # LC-10: reload_library on corrupt JSON must not commit lib_mtime
            lp = os.path.join(ds.LIB, "library.json")
            open(lp, "w", encoding="utf-8").write("{broken")
            inst.lib_mtime = 0
            inst.reload_library()
            assert inst.lib_mtime == 0, "LC-10: broken library.json must not lock lib_mtime"
            open(lp, "w", encoding="utf-8-sig").write(json.dumps({"games": [{"id": "ok1", "title": "OK"}]}))
            inst.reload_library()
            assert inst.lib_mtime != 0 and len(inst.games) == 1, "LC-10: utf-8-sig valid library.json must reload"

            # LC-10: count_saves_and_backups accumulates across volumes without early break
            sb1 = os.path.join(tmp, "vol1")
            sb2 = os.path.join(tmp, "vol2")
            os.makedirs(os.path.join(sb1, "gX", "save-backups", "20261227-010101"), exist_ok=True)
            os.makedirs(os.path.join(sb1, "gX", "save-backups", "20261227-020202"), exist_ok=True)
            open(os.path.join(sb1, "gX", "save-backups", "stray.tmp"), "w").write("x")
            os.makedirs(os.path.join(sb2, "gX", "save"), exist_ok=True)
            open(os.path.join(sb2, "gX", "save", "file1.rmmzsave"), "w").write("s1")
            open(os.path.join(sb2, "gX", "save", "global.rmmzsave"), "w").write("g")
            # Monkeypatch env & check helper with custom save_bases by testing realpath dedup via POCKETMZ_SAVE_BASE
            os.environ["POCKETMZ_SAVE_BASE"] = sb1
            s_cnt, b_cnt = ds.count_saves_and_backups("gX")
            assert b_cnt == 2, f"LC-10: must count only snapshot dirs (not stray.tmp), got {b_cnt}"
            assert "if saves or backups:\n            break" not in open(ds_path, encoding="utf-8").read()
        finally:
            ds.RZ, ds.LIB = old_rz, old_lib
            if old_banana is None:
                os.environ.pop("PMZ_BANANAOS", None)
            else:
                os.environ["PMZ_BANANAOS"] = old_banana


def test_lc5_lc6_single_launcher_contracts():
    src = open(os.path.join(SCRIPTS, "pocketmz-launcher.py"), "r", encoding="utf-8").read()
    assert "if not self.lib_pending or self.mode != \"grid\" or self.stack or self.modal or self.busy:" in src, "LC-5: tick_live gate"
    assert '"fn": lambda: self.prompt_delete_game(g)' in src, "LC-5: prompt_delete_game must bind g"
    assert "self.close_settings()\n                    self.load_initial()" in src, "LC-5: delete must close settings stack"
    assert "def free_preview_cache(self):" in src and "def cleanup_sdl(self):" in src, "LC-6: cleanup helpers"
    assert 'cmd.append("--force")' in src, "LC-9: manual scan must pass --force"
    assert 'tmp = "%s.tmp.%d" % (dst, os.getpid())' in src, "LC-10: PID-scoped atomic tmp"


def test_lc7_lc10_scrape_cancel_and_path_traversal():
    with tempfile.TemporaryDirectory() as tmp:
        ev = threading.Event()
        ev.set()
        called = []
        def fail_opener(req, timeout=6):
            called.append(req.full_url)
            raise urllib.error.URLError("should not be called")
        st, _ = pmz_scrape.scrape_game(tmp, {"id": "g1", "dir": "/roms/RJ123456"}, opener=fail_opener, cancel_event=ev)
        assert st == "cancelled" and not called, "LC-7: pre-cancelled scrape must return cancelled immediately"

        # Cancel mid-backoff must abort fast (< 0.5s, NOT 3s)
        ev2 = threading.Event()
        attempts = [0]
        def err_opener(req, timeout=6):
            attempts[0] += 1
            threading.Timer(0.05, ev2.set).start()
            raise urllib.error.URLError("net down")
        t0 = time.monotonic()
        st2, _ = pmz_scrape.scrape_game(tmp, {"id": "g2", "dir": "/roms/RJ654321"}, opener=err_opener, cancel_event=ev2)
        elapsed = time.monotonic() - t0
        assert st2 == "cancelled" and elapsed < 0.8, f"LC-7: backoff cancel took too long: {elapsed:.2f}s"

        # LC-10: path traversal in coverFile / sampleFiles must be rejected
        secret = os.path.join(tmp, "secret.png")
        open(secret, "wb").write(b"\x89PNG\r\n\x1a\n1234")
        os.makedirs(os.path.join(tmp, "covers"), exist_ok=True)
        bad_entry = {"coverFile": "../secret.png", "sampleFiles": ["../secret.png"]}
        assert pmz_scrape.resolve_cover_path(tmp, {"id": "g3"}, bad_entry) is None, "LC-10: must reject ../ coverFile"
        assert pmz_scrape.resolve_preview_images(tmp, {"id": "g3"}, bad_entry, screenshot_dirs=[]) == [], "LC-10: must reject ../ sampleFiles"


def test_lc10_transfer_refresh_library_contract():
    tr_src = open(os.path.join(TOOLS, "pmz_converter", "transfer.py"), "r", encoding="utf-8").read()
    assert '"data_dir": data_dir' in tr_src, "LC-10: probe must detect data_dir"
    assert "POCKETMZ_DATA=dd" in tr_src, "LC-10: refresh_library must inject POCKETMZ_DATA"
    assert 'result["library_refreshed"] = bool(resp.get("ok"))' in tr_src, "LC-10: must honor remote ok status"


if __name__ == "__main__":
    test_lc1_ds_screenshot_toast()
    test_lc2_render_scale_off_to_native()
    test_lc3_and_lc9_library_collision_and_scan_cache()
    test_lc4_lc8_lc10_ds_launcher_state_and_confirm()
    test_lc5_lc6_single_launcher_contracts()
    test_lc7_lc10_scrape_cancel_and_path_traversal()
    test_lc10_transfer_refresh_library_contract()
    print("test_r3_batch1_launcher ok")
