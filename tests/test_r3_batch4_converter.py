#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Round-3 Batch 4 fault-injection & regression tests (CV-1 ~ CV-10)."""

import importlib.machinery
import importlib.util
import io
import json
import ntpath
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import threading
import types
import unittest
import zipfile
import zlib
from pathlib import Path
from unittest import mock

REPO = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
TOOLS = os.path.join(REPO, "tools")
if TOOLS not in sys.path:
    sys.path.insert(0, TOOLS)

from pmz_converter import (  # noqa: E402
    DeviceConfig,
    TransferCancelled,
    TransferError,
    build_manifest,
    check_and_fix_case,
    decrypt_game_assets,
    pull_save,
    push_game,
    push_save,
    scale_safe_images,
    win_long_path,
)
from pmz_converter.decrypt import find_web_root  # noqa: E402
from pmz_converter.transfer import (  # noqa: E402
    VIRTUAL_FS_TYPES,
    _REMOTE_PROBE_PY,
    _build_remote_extract_script,
    _select_volume,
    _validate_local_save_dir,
    match_mount_fstype,
    parse_proc_mounts,
    unescape_mount_path,
)

# Load pocketmz-convert.py
_cspec = importlib.util.spec_from_file_location("pocketmz_convert_r3b4", os.path.join(TOOLS, "pocketmz-convert.py"))
pmz_conv = importlib.util.module_from_spec(_cspec)
sys.modules["pocketmz_convert_r3b4"] = pmz_conv
_cspec.loader.exec_module(pmz_conv)

# Load pocketmz-convert-gui.pyw (helpers only, no Tk mainloop)
# On Linux, importlib.machinery.SOURCE_SUFFIXES excludes '.pyw', so pass SourceFileLoader explicitly;
# also stub tkinter when running headless without python3-tk.
_gui_path = os.path.join(TOOLS, "pocketmz-convert-gui.pyw")
_gloader = importlib.machinery.SourceFileLoader("pocketmz_gui_r3b4", _gui_path)
_gspec = importlib.util.spec_from_loader("pocketmz_gui_r3b4", _gloader)
pmz_gui = importlib.util.module_from_spec(_gspec)
sys.modules["pocketmz_gui_r3b4"] = pmz_gui
_tk_saved = None
try:
    import tkinter  # noqa: F401
except ImportError:
    _tk_names = ("tkinter", "tkinter.font", "tkinter.filedialog", "tkinter.messagebox", "tkinter.ttk")
    _tk_saved = {n: sys.modules.get(n) for n in _tk_names}
    _tk_mod = types.ModuleType("tkinter")
    _tk_font = types.ModuleType("tkinter.font")
    _tk_fd = types.ModuleType("tkinter.filedialog")
    _tk_mb = types.ModuleType("tkinter.messagebox")
    _tk_ttk = types.ModuleType("tkinter.ttk")
    _tk_mod.font = _tk_font
    _tk_mod.filedialog = _tk_fd
    _tk_mod.messagebox = _tk_mb
    _tk_mod.ttk = _tk_ttk
    sys.modules.update({
        "tkinter": _tk_mod,
        "tkinter.font": _tk_font,
        "tkinter.filedialog": _tk_fd,
        "tkinter.messagebox": _tk_mb,
        "tkinter.ttk": _tk_ttk,
    })
try:
    _gloader.exec_module(pmz_gui)
finally:
    if _tk_saved is not None:
        for _n, _orig in _tk_saved.items():
            if _orig is None:
                sys.modules.pop(_n, None)
            else:
                sys.modules[_n] = _orig

KEY_HEX = "00112233445566778899aabbccddeeff"
KEY_BYTES = bytes.fromhex(KEY_HEX)
PNG_OLD = b"\x89PNG\r\n\x1a\n" + b"OLD_ENCRYPTED_PNG_BODY" + b"\x00" * 16
PNG_NEW = b"\x89PNG\r\n\x1a\n" + b"NEW_HOTFIX_PLAINTEXT!!" + b"\x00" * 16
OGG_OLD = b"OggS" + b"OLD_ENCRYPTED_OGG_BODY" + b"\x00" * 16
OGG_NEW = b"OggS" + b"NEW_HOTFIX_OGG_PLAIN!!" + b"\x00" * 16


def _encrypt_rpgmv(plain, key_bytes=KEY_BYTES):
    header = b"RPGMV\x00\x01\x00\x00\x03\x01\x00\x00\x00\x00\x00"
    body = bytearray(plain)
    for i in range(min(16, len(body))):
        body[i] ^= key_bytes[i % len(key_bytes)]
    return header + bytes(body)


def _make_valid_mz_save_bytes(frames=600):
    raw = json.dumps({"system": {"_framesOnSave": frames}, "party": {}, "player": {}}).encode("utf-8")
    return zlib.compress(raw).decode("latin1").encode("utf-8")


def _make_mv_game(root, name="TestMV"):
    gdir = os.path.join(root, name)
    os.makedirs(os.path.join(gdir, "www", "data"), exist_ok=True)
    with open(os.path.join(gdir, "www", "index.html"), "w", encoding="utf-8") as f:
        f.write("<html></html>")
    with open(os.path.join(gdir, "www", "data", "System.json"), "w", encoding="utf-8") as f:
        json.dump({"gameTitle": "TestGame"}, f)
    with open(os.path.join(gdir, "www", "data", "Actors.json"), "w", encoding="utf-8") as f:
        json.dump([None], f)
    return gdir


def _banana_probe(games=None, saves=None):
    return {
        "ok": True,
        "host": "192.168.31.23",
        "firmware": "bananaos",
        "data_dir": "/data/store/apps/pocketmz/PocketMZ/data",
        "volumes": [
            {
                "id": "sd2",
                "label": "TF2 (/run/sd2)",
                "root": "/run/sd2",
                "roms_dir": "/run/sd2/roms/rpgmaker",
                "saves_dir": "/run/sd2/roms/savestates/rpgmz",
                "free_bytes": 500 * 1024 * 1024,
                "total_bytes": 64 * 1024 * 1024 * 1024,
                "writable": True,
                "games": list(games or []),
                "saves": list(saves or []),
            }
        ],
        "games": list(games or []),
        "saves": list(saves or []),
        "running_procs": [],
        "launcher_running": False,
        "game_running": False,
    }


class _CapturePipe:
    """In-memory writable buffer that records bytes even after close()."""

    def __init__(self):
        self.chunks = []
        self.closed = False

    def write(self, data):
        if self.closed:
            raise ValueError("I/O operation on closed file")
        self.chunks.append(bytes(data))
        return len(data)

    def flush(self):
        pass

    def close(self):
        self.closed = True

    def getvalue(self):
        return b"".join(self.chunks)


class _FakePopen:
    def __init__(self, stdout_bytes=b"", stderr_bytes=b"", returncode=0):
        self.stdin = _CapturePipe()
        self.stdout = io.BytesIO(stdout_bytes)
        self.stderr = io.BytesIO(stderr_bytes)
        self.returncode = returncode
        self.killed = False
        self.kill_order = []

    def communicate(self):
        return b"", self.stderr.getvalue()

    def wait(self, timeout=None):
        return self.returncode

    def kill(self):
        self.killed = True
        self.kill_order.append(("kill", self.stdin.closed, len(self.stdin.getvalue())))


class TestR3Batch4Converter(unittest.TestCase):
    def setUp(self):
        self.cfg = DeviceConfig(host="192.168.31.23", user="root", key_path="/tmp/fake_key")

    # ---- CV-1: Fault injection on remote extract script & local cancel/read error ----
    def test_cv1_remote_script_rejects_incomplete_tar_and_preserves_existing(self):
        with tempfile.TemporaryDirectory() as tmp:
            existing = os.path.join(tmp, "save")
            os.makedirs(existing)
            orig_bytes = b"ORIGINAL_INTACT_SAVE_DATA"
            with open(os.path.join(existing, "file1.rmmzsave"), "wb") as f:
                f.write(orig_bytes)

            # Build a syntactically valid tar with 1024B EOF trailer containing only 1 of 3 expected files
            tar_buf = io.BytesIO()
            with tarfile.open(fileobj=tar_buf, mode="w|", format=tarfile.PAX_FORMAT) as tf:
                ti = tarfile.TarInfo("config.rmmzsave")
                ti.size = 4
                tf.addfile(ti, io.BytesIO(b"part"))

            script = _build_remote_extract_script(tmp, "save", "tok1", overwrite=True, expected_files=3)
            r = subprocess.run(
                [sys.executable, "-c", script],
                input=tar_buf.getvalue(),
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )
            self.assertNotEqual(r.returncode, 0, "Remote extract must fail when got_files != expected_files")
            self.assertIn("Incomplete tar stream: 1/3", r.stderr.decode("utf-8", errors="replace"))
            # Original save/ MUST be 100% untouched, and tmp dir cleaned up
            with open(os.path.join(existing, "file1.rmmzsave"), "rb") as rf:
                self.assertEqual(rf.read(), orig_bytes)
            self.assertFalse(os.path.exists(os.path.join(tmp, ".pmz-incoming-tok1")))

    def test_cv1_push_game_cancel_and_push_save_read_error_prevent_eof_trailer(self):
        with tempfile.TemporaryDirectory() as tmp:
            gdir = _make_mv_game(tmp, "GameA")
            # 1) push_game cancelled mid-stream after file 1 of 3
            cancel = threading.Event()
            fp_game = _FakePopen()

            def on_prog(p):
                if p["files_done"] >= 1:
                    cancel.set()

            with mock.patch("pmz_converter.transfer.probe_device", return_value=_banana_probe(games=["GameA"])), \
                 mock.patch("pmz_converter.transfer.subprocess.Popen", return_value=fp_game), \
                 mock.patch("pmz_converter.transfer._remote_cleanup_dir") as mclean:
                with self.assertRaises(TransferCancelled):
                    push_game(self.cfg, gdir, conflict="overwrite", progress_cb=on_prog, cancel_event=cancel)
            self.assertTrue(fp_game.killed)
            self.assertTrue(fp_game.stdin.closed)
            self.assertTrue(mclean.called)
            raw_sent = fp_game.stdin.getvalue()
            # Must NOT end with a 1024-byte zero EOF trailer flushed by TarFile.__exit__
            self.assertFalse(len(raw_sent) >= 1024 and raw_sent[-1024:] == b"\x00" * 1024)

            # Feed exact captured partial bytes into real remote extract script -> existing game stays intact
            remote_parent = os.path.join(tmp, "remote_roms")
            existing_game = os.path.join(remote_parent, "GameA")
            os.makedirs(existing_game)
            with open(os.path.join(existing_game, "sentinel.txt"), "wb") as f:
                f.write(b"KEEP_ME")
            script = _build_remote_extract_script(remote_parent, "GameA", "tokg", overwrite=True, expected_files=3)
            r = subprocess.run([sys.executable, "-c", script], input=raw_sent, capture_output=True)
            self.assertNotEqual(r.returncode, 0)
            with open(os.path.join(existing_game, "sentinel.txt"), "rb") as rf:
                self.assertEqual(rf.read(), b"KEEP_ME")
            self.assertFalse(os.path.exists(os.path.join(remote_parent, ".pmz-incoming-tokg")))

            # 2) push_save local read error on file 2 of 2
            sdir = os.path.join(tmp, "local_save")
            os.makedirs(sdir)
            f1 = os.path.join(sdir, "file1.rmmzsave")
            f2 = os.path.join(sdir, "file2.rmmzsave")
            with open(f1, "wb") as f:
                f.write(_make_valid_mz_save_bytes(100))
            with open(f2, "wb") as f:
                f.write(_make_valid_mz_save_bytes(200))

            fp_save = _FakePopen()
            orig_open = open
            stream_phase = [False]

            def flaky_open(path, mode="r", *a, **kw):
                if stream_phase[0] and "rb" in mode and str(path).endswith("file2.rmmzsave"):
                    raise PermissionError("simulated disk read error on file2")
                return orig_open(path, mode, *a, **kw)

            def fake_run_py(cfg, code, payload=None, timeout=30):
                stream_phase[0] = True
                return {"ok": True, "copied": 1, "skipped_corrupt": [], "backup_dir": payload["backup_dir"]}

            with mock.patch("pmz_converter.transfer.probe_device", return_value=_banana_probe()), \
                 mock.patch("pmz_converter.transfer._run_ssh_python", side_effect=fake_run_py), \
                 mock.patch("pmz_converter.transfer.subprocess.Popen", return_value=fp_save), \
                 mock.patch("pmz_converter.transfer._remote_cleanup_dir") as mclean2, \
                 mock.patch("builtins.open", side_effect=flaky_open):
                with self.assertRaises(PermissionError):
                    push_save(self.cfg, "GameA", sdir)
            self.assertTrue(fp_save.killed)
            self.assertTrue(mclean2.called)
            raw_save = fp_save.stdin.getvalue()
            self.assertFalse(len(raw_save) >= 1024 and raw_save[-1024:] == b"\x00" * 1024)

    # ---- CV-2: Save nesting unwrap, game_id mismatch, atomic pull_save & corrupt warnings ----
    def test_cv2_save_unwrap_mismatch_atomic_pull_and_corrupt_warnings(self):
        with tempfile.TemporaryDirectory() as tmp:
            # Standard pull_save timestamp layout: <ts>/manifest.json + <ts>/save/file1.rmmzsave
            ts_dir = os.path.join(tmp, "20261228-010000")
            os.makedirs(os.path.join(ts_dir, "save"))
            with open(os.path.join(ts_dir, "manifest.json"), "w", encoding="utf-8") as f:
                json.dump({"version": 1, "game_id": "MyGame"}, f)
            with open(os.path.join(ts_dir, "save", "file1.rmmzsave"), "wb") as f:
                f.write(_make_valid_mz_save_bytes())

            # Passing outer <ts> dir auto-unwraps save/ and excludes manifest.json
            entries = _validate_local_save_dir(ts_dir, expected_game_id="MyGame")
            self.assertEqual([e[1] for e in entries], ["file1.rmmzsave"])

            # Cross-game mismatch must be rejected (both outer <ts> and inner save/)
            with self.assertRaises(TransferError):
                _validate_local_save_dir(ts_dir, expected_game_id="OtherGame")
            with self.assertRaises(TransferError):
                _validate_local_save_dir(os.path.join(ts_dir, "save"), expected_game_id="OtherGame")

            # Nested save/save/ must be rejected
            nested = os.path.join(tmp, "nested")
            os.makedirs(os.path.join(nested, "save", "save"))
            with open(os.path.join(nested, "save", "save", "file1.rmmzsave"), "wb") as f:
                f.write(_make_valid_mz_save_bytes())
            with self.assertRaises(TransferError):
                _validate_local_save_dir(nested, expected_game_id="MyGame")

            # Multiple timestamp dirs under <game_id> parent must be rejected
            multi = os.path.join(tmp, "MyGame")
            os.makedirs(os.path.join(multi, "20261227-010000", "save"))
            os.makedirs(os.path.join(multi, "20261228-010000", "save"))
            with self.assertRaises(TransferError):
                _validate_local_save_dir(multi, expected_game_id="MyGame")

            # pull_save interrupted mid-stream leaves NO partial dir and NO final timestamp dir
            fake_save = {
                "game_id": "MyGame",
                "volume_id": "sd2",
                "volume_label": "TF2 (/run/sd2)",
                "save_dir": "/run/sd2/roms/savestates/rpgmz/MyGame/save",
                "backup_dir": "/run/sd2/roms/savestates/rpgmz/MyGame/save-backups",
                "file_count": 1,
                "total_bytes": 100,
                "latest_mtime": 100.0,
            }
            out_dir = os.path.join(tmp, "pull_out")
            os.makedirs(out_dir)
            with mock.patch("pmz_converter.transfer.probe_device", return_value=_banana_probe(saves=[fake_save])), \
                 mock.patch("pmz_converter.transfer.subprocess.Popen", return_value=_FakePopen(stdout_bytes=b"BAD_TAR", returncode=1)):
                with self.assertRaises(Exception):
                    pull_save(self.cfg, "MyGame", out_dir)
            game_out = os.path.join(out_dir, "MyGame")
            self.assertEqual(os.listdir(game_out) if os.path.isdir(game_out) else [], [])

            # CLI & GUI corrupt pull warnings
            corrupt_res = {
                "ok": True,
                "dry_run": False,
                "local_dir": "/tmp/save",
                "manifest_path": "/tmp/manifest.json",
                "has_corrupt": True,
                "corrupt_files": [{"path": "file4.rpgsave", "reason": "LZString decompression failed"}],
            }
            err_buf = io.StringIO()
            out_buf = io.StringIO()
            with mock.patch("pmz_converter.transfer.pull_save", return_value=corrupt_res), \
                 mock.patch.object(sys, "stderr", err_buf), \
                 mock.patch.object(sys, "stdout", out_buf):
                rc = pmz_conv._run_transfer_cli(["pull-save", "MyGame", "--out", out_dir])
            self.assertEqual(rc, 0)
            self.assertIn("file4.rpgsave", err_buf.getvalue())
            self.assertNotIn("拉取完成:", out_buf.getvalue())

            warn_txt = pmz_gui.format_pull_corrupt_warning(corrupt_res)
            self.assertIn("file4.rpgsave", warn_txt)
            self.assertIn("损坏", warn_txt)

    # ---- CV-3: Do not overwrite existing plaintext + flat MV detection & movies fallback ----
    def test_cv3_decrypt_preserves_plaintext_and_flat_mv_detection(self):
        with tempfile.TemporaryDirectory() as tmp:
            # 1) Existing plaintext must NEVER be overwritten (both flag=True and flag=False)
            for flag in (True, False):
                g = os.path.join(tmp, f"g_{flag}")
                os.makedirs(os.path.join(g, "www", "data"))
                os.makedirs(os.path.join(g, "www", "img", "pictures"))
                os.makedirs(os.path.join(g, "www", "audio", "bgm"))
                with open(os.path.join(g, "www", "data", "System.json"), "w", encoding="utf-8") as f:
                    json.dump({"encryptionKey": KEY_HEX, "hasEncryptedImages": flag, "hasEncryptedAudio": flag}, f)
                # Stale encrypted old files + newer plaintext hotfix files
                with open(os.path.join(g, "www", "img", "pictures", "Hero.rpgmvp"), "wb") as f:
                    f.write(_encrypt_rpgmv(PNG_OLD))
                with open(os.path.join(g, "www", "img", "pictures", "Hero.png"), "wb") as f:
                    f.write(PNG_NEW)
                with open(os.path.join(g, "www", "audio", "bgm", "Theme.rpgmvo"), "wb") as f:
                    f.write(_encrypt_rpgmv(OGG_OLD))
                with open(os.path.join(g, "www", "audio", "bgm", "Theme.ogg"), "wb") as f:
                    f.write(OGG_NEW)
                st = decrypt_game_assets(g, dry_run=False)
                self.assertEqual(st["imagesDecrypted"], 0)
                self.assertEqual(st["audioDecrypted"], 0)
                self.assertEqual(st["imagesFailed"], 0)
                self.assertEqual(st["audioFailed"], 0)
                with open(os.path.join(g, "www", "img", "pictures", "Hero.png"), "rb") as rf:
                    self.assertEqual(rf.read(), PNG_NEW)
                with open(os.path.join(g, "www", "audio", "bgm", "Theme.ogg"), "rb") as rf:
                    self.assertEqual(rf.read(), OGG_NEW)
                self.assertGreaterEqual(len(st["warnings"]), 2)

            # 2) Flat MV (no www/, has data/ + js/rpg_core.js, no rmmz_core.js)
            flat = os.path.join(tmp, "flat_mv")
            os.makedirs(os.path.join(flat, "data"))
            os.makedirs(os.path.join(flat, "js"))
            os.makedirs(os.path.join(flat, "movies"))
            with open(os.path.join(flat, "js", "rpg_core.js"), "w", encoding="utf-8") as f:
                f.write("// mv")
            with open(os.path.join(flat, "data", "System.json"), "w", encoding="utf-8") as f:
                json.dump({"gameTitle": "FlatMV"}, f)
            web_root, eng = find_web_root(flat)
            self.assertEqual(web_root, flat)
            self.assertEqual(eng, "mv")
            mf = build_manifest(flat, {"decrypt": {}, "caseCheck": {"missing": []}})
            self.assertEqual(mf["engine"], "mv")

            # transcode_videos with kind="mv" falls back to root movies/ when www/movies absent
            vid = os.path.join(flat, "movies", "op.webm")
            with open(vid, "wb") as f:
                f.write(b"\x1a\x45\xdf\xa3" + b"\x00" * 32)
            probed = []
            def fake_run(cmd, **kw):
                probed.append(cmd)
                return mock.Mock(returncode=0, stdout=json.dumps({"streams": [{"height": 360, "pix_fmt": "yuv420p"}]}).encode())
            with mock.patch("shutil.which", return_value="/usr/bin/fake"), \
                 mock.patch("subprocess.run", side_effect=fake_run):
                pmz_conv.transcode_videos(Path(flat), "mv", 480)
            self.assertTrue(any(str(vid) in c for c in probed), f"Flat MV movies/ not scanned: {probed}")

    # ---- CV-4: battlerName routing, event codes 205/322/283/284/132-140, conservative plugin params ----
    def test_cv4_battler_routing_events_and_conservative_plugin_params(self):
        with tempfile.TemporaryDirectory() as tmp:
            for rel in (
                "data", "js/plugins",
                "img/sv_actors", "img/sv_enemies", "img/characters", "img/faces",
                "img/battlebacks1", "img/battlebacks2", "img/parallaxes", "img/pictures",
                "audio/bgm", "audio/me", "audio/se",
            ):
                os.makedirs(os.path.join(tmp, rel), exist_ok=True)
            # Disk files with mismatched casing
            disk_files = [
                "img/sv_actors/actor1_1.png",
                "img/sv_enemies/slime_sv.png",
                "img/characters/walk_hero.png",
                "img/characters/actor_walk.png",
                "img/faces/actor_face.png",
                "img/sv_actors/actor_sv2.png",
                "img/battlebacks1/grass1.png",
                "img/battlebacks2/grass2.png",
                "img/parallaxes/sky_bg.png",
                "img/pictures/stand_a.png",
                "img/pictures/menubg.png",
                "audio/bgm/battle_theme.ogg",
                "audio/bgm/ship_theme.ogg",
                "audio/me/win_me.ogg",
                "audio/me/lose_me.ogg",
                "audio/se/step_se.ogg",
                "js/plugins/MyPlugin.js",
            ]
            for rel in disk_files:
                with open(os.path.join(tmp, rel), "wb") as f:
                    f.write(b"x")

            with open(os.path.join(tmp, "data", "System.json"), "w", encoding="utf-8") as f:
                json.dump({"optSideView": True}, f)
            with open(os.path.join(tmp, "data", "Actors.json"), "w", encoding="utf-8") as f:
                json.dump([None, {"battlerName": "Actor1_1"}], f)
            with open(os.path.join(tmp, "data", "Enemies.json"), "w", encoding="utf-8") as f:
                json.dump([None, {"battlerName": "Slime_SV"}], f)
            with open(os.path.join(tmp, "data", "Map001.json"), "w", encoding="utf-8") as f:
                json.dump({
                    "events": [None, {"pages": [{"list": [
                        {"code": 205, "parameters": [-1, {"list": [
                            {"code": 41, "parameters": ["Walk_Hero", 0]},
                            {"code": 44, "parameters": [{"name": "Step_SE"}]},
                        ]}]},
                        {"code": 322, "parameters": [1, "Actor_Walk", 0, "Actor_Face", 0, "Actor_SV2"]},
                        {"code": 283, "parameters": ["Grass1", "Grass2"]},
                        {"code": 284, "parameters": ["Sky_BG", True, False, 0, 0]},
                        {"code": 132, "parameters": [{"name": "Battle_Theme"}]},
                        {"code": 133, "parameters": [{"name": "Win_ME"}]},
                        {"code": 139, "parameters": [{"name": "Lose_ME"}]},
                        {"code": 140, "parameters": [1, {"name": "Ship_Theme"}]},
                    ]}]}]
                }, f)
            plugins = [{
                "name": "MyPlugin",
                "status": True,
                "parameters": {
                    "nested": json.dumps({"pic": "img/pictures/Stand_A", "bg": "MenuBg"}),
                    "storyText": "Welcome hero, this is ordinary dialogue text not a file!",
                    "missingFake": "img/pictures/DoesNotExist",
                },
            }]
            with open(os.path.join(tmp, "js", "plugins.js"), "w", encoding="utf-8") as f:
                f.write("var $plugins = " + json.dumps(plugins) + ";\n")

            res = check_and_fix_case(tmp, fix=True, dry_run=False)
            self.assertEqual(res["missing"], [], f"Side-view battlers or free text must not be missing: {res}")
            self.assertEqual(res["caseFixed"], 16, res)
            self.assertIn("Actor1_1.png", os.listdir(os.path.join(tmp, "img", "sv_actors")))
            self.assertIn("Slime_SV.png", os.listdir(os.path.join(tmp, "img", "sv_enemies")))
            self.assertIn("Walk_Hero.png", os.listdir(os.path.join(tmp, "img", "characters")))
            self.assertIn("Step_SE.ogg", os.listdir(os.path.join(tmp, "audio", "se")))
            self.assertIn("Stand_A.png", os.listdir(os.path.join(tmp, "img", "pictures")))
            self.assertIn("MenuBg.png", os.listdir(os.path.join(tmp, "img", "pictures")))

            mf = build_manifest(tmp, {"decrypt": {}, "caseCheck": res})
            self.assertEqual(mf["rating"], "green", mf)

    # ---- CV-5: strip_runtime preserves locales/*.json while removing Chromium *.pak ----
    def test_cv5_strip_runtime_locales_selective(self):
        with tempfile.TemporaryDirectory() as tmp:
            # Mixed locales/: remove .pak/.pak.info, preserve zh.json
            g1 = Path(tmp) / "g1"
            (g1 / "locales").mkdir(parents=True)
            (g1 / "locales" / "en-US.pak").write_bytes(b"pak1")
            (g1 / "locales" / "ja.pak.info").write_bytes(b"info")
            (g1 / "locales" / "zh.json").write_text('{"hi":"你好"}', encoding="utf-8")
            n1, _ = pmz_conv.strip_runtime(g1)
            self.assertEqual(n1, 2)
            self.assertTrue((g1 / "locales" / "zh.json").is_file())
            self.assertFalse((g1 / "locales" / "en-US.pak").exists())
            self.assertFalse((g1 / "locales" / "ja.pak.info").exists())

            # Pure Chromium .pak locales/: directory removed once emptied
            g2 = Path(tmp) / "g2"
            (g2 / "locales").mkdir(parents=True)
            (g2 / "locales" / "en-US.pak").write_bytes(b"pak1")
            (g2 / "locales" / "en-US.pak.info").write_bytes(b"info")
            n2, _ = pmz_conv.strip_runtime(g2)
            self.assertEqual(n2, 2)
            self.assertFalse((g2 / "locales").exists())

    # ---- CV-6: win_long_path + shortened Work.base & .~pmzc ----
    def test_cv6_win_long_path_and_short_work_dir(self):
        fake_nt_os = types.SimpleNamespace(name="nt", fspath=os.fspath, path=ntpath)
        with mock.patch("pmz_converter.winpath.os", fake_nt_os):
            p = win_long_path(r"C:\games\long\dir\file.png")
            self.assertTrue(p.startswith("\\\\?\\"), p)
            self.assertEqual(win_long_path(p), p)
            unc = win_long_path(r"\\192.168.31.23\banana\roms\game.png")
            self.assertEqual(unc, r"\\?\UNC\192.168.31.23\banana\roms\game.png")
        with mock.patch("pmz_converter.winpath.os.name", "posix"):
            self.assertEqual(win_long_path("/tmp/a/b"), "/tmp/a/b")

        with tempfile.TemporaryDirectory() as tmp:
            w = pmz_conv.Work(Path(tmp), "VeryLongJapaneseGameTitleThatWouldOverflowMaxPath")
            self.assertRegex(w.base.name, r"^w-[0-9a-f]{8}$")
            sub = w.new("x")
            self.assertTrue(sub.is_dir())
            w.cleanup()
            self.assertFalse(w.base.exists())

    # ---- CV-7: _tr_use_conv_out single/multi subdir + pull_save cancel + GUI/CLI contracts ----
    def test_cv7_gui_conv_out_pull_cancel_and_no_dead_scan_script(self):
        with tempfile.TemporaryDirectory() as tmp:
            conv_out = os.path.join(tmp, "_converted")
            os.makedirs(conv_out)
            g1 = _make_mv_game(conv_out, "OnlyGame")
            # Single valid game -> auto-selects it
            picked1 = pmz_gui.resolve_converted_game_dir(conv_out)
            self.assertEqual(os.path.normpath(picked1), os.path.normpath(g1))

            # Multiple valid games -> asks user with initialdir=conv_out
            g2 = _make_mv_game(conv_out, "SecondGame")
            asked = []
            def fake_ask(initialdir):
                asked.append(initialdir)
                return g2
            picked2 = pmz_gui.resolve_converted_game_dir(conv_out, ask_dir_fn=fake_ask)
            self.assertEqual(asked, [os.path.normpath(conv_out)])
            self.assertEqual(os.path.normpath(picked2), os.path.normpath(g2))

            # pull_save honors cancel_event & cleans partial dir
            cancel = threading.Event()
            cancel.set()
            with self.assertRaises(TransferCancelled):
                pull_save(self.cfg, "OnlyGame", tmp, cancel_event=cancel)

            # Source checks: GUI cancel/close guards & removal of dead pocketmz-scan.sh
            with open(os.path.join(TOOLS, "pocketmz-convert-gui.pyw"), encoding="utf-8") as gf:
                gui_src = gf.read()
            self.assertIn("if self.tr_busy:", gui_src)
            self.assertIn("cancel_event=self.tr_cancel", gui_src)
            self.assertGreaterEqual(gui_src.count("self.tr_cancel.clear()"), 4)
            with open(os.path.join(TOOLS, "pocketmz-convert.py"), encoding="utf-8") as cf:
                conv_src = cf.read()
            self.assertNotIn("pocketmz-scan.sh", conv_src)

    # ---- CV-8: Non-UTF8 GBK/CP936 vs Shift-JIS/CP932 ZIP codepage auto-detection ----
    def test_cv8_zip_codepage_auto_detection(self):
        import struct

        def make_legacy_zip(zpath, raw_name_bytes, sys_locale=None):
            # Build a genuine legacy non-UTF8 ZIP (flag bit 11 == 0, raw CP936/CP932 filename bytes)
            entries = []
            if sys_locale is not None:
                entries.append((b"www/data/System.json", json.dumps({"locale": sys_locale}).encode("utf-8")))
            entries.append((raw_name_bytes, b"pngdata"))
            local_parts = []
            central_parts = []
            offset = 0
            for name_b, data_b in entries:
                crc = zlib.crc32(data_b) & 0xFFFFFFFF
                lh = struct.pack(
                    "<4sHHHHHIIIHH",
                    b"PK\x03\x04", 20, 0, 0, 0, 0, crc, len(data_b), len(data_b), len(name_b), 0,
                )
                local_parts.append(lh + name_b + data_b)
                ch = struct.pack(
                    "<4sHHHHHHIIIHHHHHII",
                    b"PK\x01\x02", 20, 20, 0, 0, 0, 0, crc, len(data_b), len(data_b), len(name_b), 0, 0, 0, 0, 0, offset,
                )
                central_parts.append(ch + name_b)
                offset += len(lh) + len(name_b) + len(data_b)
            cd = b"".join(central_parts)
            eocd = struct.pack("<4sHHHHIIH", b"PK\x05\x06", 0, 0, len(entries), len(entries), len(cd), offset, 0)
            with open(zpath, "wb") as f:
                f.write(b"".join(local_parts) + cd + eocd)

        with tempfile.TemporaryDirectory() as tmp:
            z_gbk = os.path.join(tmp, "cn.zip")
            make_legacy_zip(z_gbk, "www/img/pictures/立绘_通常.png".encode("cp936"), sys_locale="zh_CN")
            self.assertEqual(pmz_conv.detect_zip_mcp(Path(z_gbk)), ["-mcp=936"])

            # Even without System.json, pure GBK bytes not valid in CP932 pick 936
            z_gbk_noloc = os.path.join(tmp, "cn_noloc.zip")
            make_legacy_zip(z_gbk_noloc, "www/img/pictures/简体中文立绘说明文档.png".encode("cp936"), sys_locale=None)
            self.assertEqual(pmz_conv.detect_zip_mcp(Path(z_gbk_noloc)), ["-mcp=936"])

            z_sjis = os.path.join(tmp, "jp.zip")
            make_legacy_zip(z_sjis, "www/img/pictures/立ち絵_通常.png".encode("cp932"), sys_locale="ja_JP")
            self.assertEqual(pmz_conv.detect_zip_mcp(Path(z_sjis)), ["-mcp=932"])

            z_sjis_noloc = os.path.join(tmp, "jp_noloc.zip")
            make_legacy_zip(z_sjis_noloc, "www/img/pictures/ヒロイン立ち絵あいうえお.png".encode("cp932"), sys_locale=None)
            self.assertEqual(pmz_conv.detect_zip_mcp(Path(z_sjis_noloc)), ["-mcp=932"])

            # UTF-8 flagged zip needs no -mcp override
            z_utf8 = os.path.join(tmp, "utf8.zip")
            with zipfile.ZipFile(z_utf8, "w") as zf:
                zf.writestr("www/img/pictures/中文与日本語.png", b"pngdata")
            self.assertEqual(pmz_conv.detect_zip_mcp(Path(z_utf8)), [])

    # ---- CV-9: Transparent WebM skip, size-increase rollback, P-mode tRNS PNG downscale ----
    def test_cv9_transparent_webm_size_rollback_and_palette_png(self):
        from PIL import Image

        with tempfile.TemporaryDirectory() as tmp:
            g = Path(tmp) / "game"
            (g / "movies").mkdir(parents=True)
            v_alpha = g / "movies" / "cutin.webm"
            v_grow = g / "movies" / "intro.webm"
            v_alpha.write_bytes(b"\x1a\x45\xdf\xa3" + b"A" * 200)
            v_grow.write_bytes(b"\x1a\x45\xdf\xa3" + b"B" * 200)

            ffmpeg_calls = []
            def fake_run(cmd, **kw):
                exe = cmd[0]
                if "ffprobe" in exe:
                    target = cmd[-1]
                    if target.endswith("cutin.webm"):
                        payload = {"streams": [{"height": 1080, "codec_name": "vp9", "pix_fmt": "yuva420p", "tags": {"alpha_mode": "1"}}]}
                    else:
                        payload = {"streams": [{"height": 1080, "codec_name": "vp9", "pix_fmt": "yuv420p", "tags": {}}]}
                    return mock.Mock(returncode=0, stdout=json.dumps(payload).encode())
                ffmpeg_calls.append(cmd)
                # Simulate transcoded output being LARGER than original
                Path(cmd[-1]).write_bytes(b"\x1a\x45\xdf\xa3" + b"X" * 500)
                return mock.Mock(returncode=0, stdout=b"", stderr=b"")

            with mock.patch("shutil.which", side_effect=lambda n: f"/usr/bin/{n}"), \
                 mock.patch("subprocess.run", side_effect=fake_run):
                pmz_conv.transcode_videos(g, "mz", 480)

            # cutin.webm skipped completely; intro.webm rolled back because 504 >= 204
            self.assertEqual(len(ffmpeg_calls), 1)
            self.assertTrue(any(str(a).endswith("intro.webm") for a in ffmpeg_calls[0]))
            self.assertEqual(v_alpha.read_bytes(), b"\x1a\x45\xdf\xa3" + b"A" * 200)
            self.assertEqual(v_grow.read_bytes(), b"\x1a\x45\xdf\xa3" + b"B" * 200)
            self.assertFalse((g / "movies" / "intro.__tmp__.webm").exists())

            # P-mode PNG with tRNS semi-transparent palette
            (g / "data").mkdir()
            (g / "img" / "pictures").mkdir(parents=True)
            p_im = Image.new("P", (2400, 1200), 0)
            # Palette index 0 = red (alpha 100), index 1 = blue (alpha 255)
            pal = [255, 0, 0, 0, 0, 255] + [0] * (768 - 6)
            p_im.putpalette(pal)
            p_im.info["transparency"] = bytes([100, 255])
            # Draw horizontal gradient/bands so file is large enough to shrink on resize
            p_im.paste(1, (0, 0, 1200, 1200))
            p_path = g / "img" / "pictures" / "pal.png"
            # Save uncompressed/large enough then force shrink
            p_im.save(p_path, format="PNG", compress_level=0)
            st = scale_safe_images(str(g), max_dim=512, dry_run=False)
            self.assertEqual(st["scaledCount"], 1, st)
            with Image.open(p_path) as out_im:
                self.assertEqual(out_im.mode, "RGBA")
                self.assertEqual(out_im.size, (512, 256))
                # Right half (palette idx 0) must keep semi-transparent alpha ~100
                px = out_im.getpixel((450, 128))
                self.assertTrue(80 <= px[3] <= 120, f"Expected semi-transparent alpha ~100, got {px}")

    # ---- CV-10: SSH keepalive/validation/--, multi-firmware refresh_library (LC-10 preserved), default title disambiguation ----
    def test_cv10_ssh_hardening_refresh_library_and_title_disambiguation(self):
        args = self.cfg.ssh_base_args()
        self.assertIn("ServerAliveInterval=10", args)
        self.assertIn("ServerAliveCountMax=3", args)
        self.assertEqual(args[-2:], ["--", "root@192.168.31.23"])

        for bad_host in ("-oProxyCommand=id", "192.168.1.1 evil", "host\nnext"):
            with self.assertRaises(TransferError):
                DeviceConfig(host=bad_host, user="").ssh_base_args()
        for bad_user in ("-oBad", "root extra"):
            with self.assertRaises(TransferError):
                DeviceConfig(host="192.168.31.23", user=bad_user).ssh_base_args()

        # Verify refresh_library preserves LC-10 (POCKETMZ_DATA + multi-firmware probe + truthful library_refreshed)
        with tempfile.TemporaryDirectory() as tmp:
            gdir = _make_mv_game(tmp, "LibTest")
            captured = []
            def fake_run_py(cfg, code, payload=None, timeout=35):
                captured.append((code, payload))
                return {"ok": False}

            with mock.patch("pmz_converter.transfer.probe_device", return_value=_banana_probe()), \
                 mock.patch("pmz_converter.transfer.subprocess.Popen", return_value=_FakePopen(returncode=0)), \
                 mock.patch("pmz_converter.transfer._run_ssh_python", side_effect=fake_run_py):
                res = push_game(self.cfg, gdir, refresh_library=True)
            self.assertFalse(res["library_refreshed"])
            self.assertEqual(len(captured), 1)
            code, payload = captured[0]
            for expected_path in (
                "/data/store/apps/pocketmz/PocketMZ/data",
                "/data/roms/ports/PocketMZ/data",
                "/run/sd2/roms/ports/PocketMZ/data",
                "/storage/pocketmz",
            ):
                self.assertIn(expected_path, code)
            self.assertIn("POCKETMZ_DATA=dd", code)

            # Default titles fall back to archive stem
            for dt in ("Project1", "project2", "Untitled", "無題"):
                self.assertEqual(pmz_conv.make_id("MyCoolIndieGame.zip", [], dt), "MyCoolIndieGame")
            self.assertEqual(pmz_conv.make_id("foo.zip", [], "Real Title"), "Real Title")

            # Batch output collision disambiguation using archive stem
            out_root = Path(tmp) / "_converted"
            out_root.mkdir()
            used = set()
            p1 = pmz_conv.resolve_output_dir(out_root, "SameTitle", "alpha.zip", used)
            p2 = pmz_conv.resolve_output_dir(out_root, "SameTitle", "beta.zip", used)
            self.assertEqual(p1.name, "SameTitle")
            self.assertEqual(p2.name, "SameTitle (beta)")

    # ---- Virtual/read-only mount filtering in transfer._REMOTE_PROBE_PY ----
    def _run_remote_probe_sim(self, mounts_text, existing_dirs, dev_map, req_payload=None):
        """Execute verbatim _REMOTE_PROBE_PY against mocked POSIX filesystem + temp /proc/mounts."""
        with tempfile.TemporaryDirectory() as tmp:
            mfile = os.path.join(tmp, "proc_mounts")
            with open(mfile, "w", encoding="utf-8", newline="\n") as f:
                f.write(mounts_text)

            existing_set = {p.rstrip("/") or "/" for p in existing_dirs}

            def fake_isdir(p):
                norm = str(p).replace("\\", "/").rstrip("/") or "/"
                return norm in existing_set

            def fake_realpath(p):
                return str(p).replace("\\", "/")

            def fake_stat(p):
                norm = str(p).replace("\\", "/").rstrip("/") or "/"
                return mock.Mock(st_dev=dev_map.get(norm, 1))

            def fake_du(p):
                return mock.Mock(free=10 * 1024 ** 3, total=32 * 1024 ** 3)

            buf = io.StringIO()
            env_patch = {
                "PMZ_REQ": json.dumps(req_payload or {"preset": "bananaos"}),
                "PMZ_MOUNTS_FILE": mfile,
            }
            with mock.patch.dict(os.environ, env_patch, clear=False), \
                 mock.patch("os.path.isdir", side_effect=fake_isdir), \
                 mock.patch("os.path.isfile", return_value=False), \
                 mock.patch("os.path.exists", return_value=False), \
                 mock.patch("os.path.realpath", side_effect=fake_realpath), \
                 mock.patch("os.stat", side_effect=fake_stat), \
                 mock.patch("os.access", return_value=True), \
                 mock.patch("shutil.disk_usage", side_effect=fake_du), \
                 mock.patch("subprocess.check_output", return_value=b"UID PID CMD\n"), \
                 mock.patch("sys.stdout", buf):
                exec(compile(_REMOTE_PROBE_PY, "<remote_probe>", "exec"), {"__name__": "__main__"})
            return json.loads(buf.getvalue())

    def test_probe_filters_tmpfs_sd2_keeps_real_data(self):
        # Case A: BananaOS without TF2 card inserted -> /run/sd2 sits on tmpfs /run
        mounts_no_tf2 = (
            "/dev/root / squashfs ro,relatime 0 0\n"
            "devtmpfs /dev devtmpfs rw,relatime 0 0\n"
            "tmpfs /run tmpfs rw,nosuid,nodev,size=502400k 0 0\n"
            "/dev/mmcblk1p2 /data ext4 rw,relatime 0 0\n"
        )
        res = self._run_remote_probe_sim(
            mounts_no_tf2,
            existing_dirs=["/run/sd2", "/data"],
            dev_map={"/run/sd2": 15, "/data": 20},
        )
        self.assertEqual([v["id"] for v in res["volumes"]], ["data"])
        self.assertEqual(res["volumes"][0]["fstype"], "ext4")
        picked = _select_volume(res, volume=None)
        self.assertEqual(picked["id"], "data")
        self.assertEqual(picked["root"], "/data")

        # Case B: All candidates are on tmpfs/squashfs -> empty volumes & _select_volume raises TransferError
        mounts_only_virtual = (
            "/dev/root / squashfs ro 0 0\n"
            "tmpfs /run tmpfs rw 0 0\n"
            "tmpfs /data tmpfs rw 0 0\n"
        )
        res_empty = self._run_remote_probe_sim(
            mounts_only_virtual,
            existing_dirs=["/run/sd2", "/data"],
            dev_map={"/run/sd2": 15, "/data": 16},
        )
        self.assertEqual(res_empty["volumes"], [])
        with self.assertRaises(TransferError):
            _select_volume(res_empty, volume=None)

    def test_probe_keeps_both_sd2_and_data_when_tf2_mounted(self):
        # Real TF2 card mounted at /run/sd2 as exfat (overmounting /run tmpfs)
        mounts_with_tf2 = (
            "/dev/root / squashfs ro 0 0\n"
            "tmpfs /run tmpfs rw 0 0\n"
            "/dev/mmcblk2p1 /run/sd2 exfat rw,noatime 0 0\n"
            "/dev/mmcblk1p2 /data exfat rw,noatime 0 0\n"
        )
        res = self._run_remote_probe_sim(
            mounts_with_tf2,
            existing_dirs=["/run/sd2", "/data"],
            dev_map={"/run/sd2": 31, "/data": 20},
        )
        self.assertEqual([v["id"] for v in res["volumes"]], ["sd2", "data"])
        self.assertEqual(res["volumes"][0]["fstype"], "exfat")
        self.assertEqual(res["volumes"][1]["fstype"], "exfat")
        self.assertEqual(_select_volume(res, volume=None)["id"], "sd2")

    def test_mount_octal_escape_boundary_and_virtual_fs_filtering(self):
        mounts_text = (
            "/dev/root / squashfs ro 0 0\n"
            "tmpfs /run tmpfs rw 0 0\n"
            "/dev/sda1 /mnt/my\\040sd exfat rw 0 0\n"
            "/dev/loop0 /mnt/my\\040sd/ro\\040img squashfs ro 0 0\n"
            "overlay /mnt/ovl\\040vol overlay rw 0 0\n"
            "/dev/mmcblk0p2 /runtime ext4 rw 0 0\n"
        )
        self.assertEqual(unescape_mount_path("/mnt/my\\040sd"), "/mnt/my sd")
        mounts = parse_proc_mounts(mounts_text)
        # Boundary check: /runtime must NOT match /run
        self.assertEqual(match_mount_fstype("/runtime/roms", mounts), ("/runtime", "ext4"))
        # Octal \040 space path matches exfat
        self.assertEqual(match_mount_fstype("/mnt/my sd/roms", mounts), ("/mnt/my sd", "exfat"))
        # Longer squashfs submount under space path is matched & filtered
        mp_sq, fs_sq = match_mount_fstype("/mnt/my sd/ro img/games", mounts)
        self.assertEqual((mp_sq, fs_sq), ("/mnt/my sd/ro img", "squashfs"))
        self.assertIn(fs_sq, VIRTUAL_FS_TYPES)
        # Overlay volume with space in path is matched & filtered
        mp_ov, fs_ov = match_mount_fstype("/mnt/ovl vol/roms", mounts)
        self.assertEqual((mp_ov, fs_ov), ("/mnt/ovl vol", "overlay"))
        self.assertIn(fs_ov, VIRTUAL_FS_TYPES)

        # End-to-end custom candidate on squashfs & overlay -> filtered; on space exfat -> kept
        for bad_path in ("/mnt/my sd/ro img/roms", "/mnt/ovl vol/roms"):
            r_bad = self._run_remote_probe_sim(
                mounts_text,
                existing_dirs=[bad_path],
                dev_map={bad_path: 40},
                req_payload={"preset": "custom", "roms_root": bad_path, "saves_root": bad_path},
            )
            self.assertEqual(r_bad["volumes"], [], f"Expected {bad_path} filtered out")
        r_good = self._run_remote_probe_sim(
            mounts_text,
            existing_dirs=["/mnt/my sd/roms"],
            dev_map={"/mnt/my sd/roms": 41},
            req_payload={"preset": "custom", "roms_root": "/mnt/my sd/roms", "saves_root": "/mnt/my sd/saves"},
        )
        self.assertEqual(len(r_good["volumes"]), 1)
        self.assertEqual(r_good["volumes"][0]["fstype"], "exfat")


if __name__ == "__main__":
    unittest.main(verbosity=2)
