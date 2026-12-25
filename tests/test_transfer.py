#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Unit tests for tools/pmz_converter/transfer.py (mocked SSH/tar)."""

import hashlib
import io
import json
import os
import sys
import tarfile
import tempfile
import threading
import unittest
from unittest import mock

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO, "tools"))

from pmz_converter.transfer import (  # noqa: E402
    DeviceConfig,
    TransferCancelled,
    TransferError,
    _build_remote_extract_script,
    _resolve_target_name,
    _validate_local_save_dir,
    list_remote_saves,
    probe_device,
    pull_save,
    push_game,
    push_save,
    validate_game_dir,
    validate_save_bytes,
)

import zlib


def _make_valid_mz_save_bytes():
    raw = json.dumps({"system": {"_framesOnSave": 600}, "party": {}, "player": {}}).encode("utf-8")
    return zlib.compress(raw).decode("latin1").encode("utf-8")


def _make_mv_game(root, name="テスト Game (1)"):
    gdir = os.path.join(root, name)
    os.makedirs(os.path.join(gdir, "www", "data"), exist_ok=True)
    with open(os.path.join(gdir, "www", "index.html"), "w", encoding="utf-8") as f:
        f.write("<html></html>")
    with open(os.path.join(gdir, "www", "data", "System.json"), "w", encoding="utf-8") as f:
        json.dump({"gameTitle": "测试"}, f, ensure_ascii=False)
    with open(os.path.join(gdir, "www", "data", "中文 文件.json"), "w", encoding="utf-8") as f:
        f.write("{}")
    return gdir


def _banana_probe(free_bytes=500 * 1024 * 1024, games=None, running_procs=None, saves=None):
    games = games if games is not None else []
    running_procs = running_procs if running_procs is not None else []
    saves = saves if saves is not None else []
    return {
        "ok": True,
        "host": "192.168.31.23",
        "firmware": "bananaos",
        "volumes": [
            {
                "id": "sd2",
                "label": "TF2 (/run/sd2)",
                "root": "/run/sd2",
                "roms_dir": "/run/sd2/roms/rpgmaker",
                "saves_dir": "/run/sd2/roms/savestates/rpgmz",
                "free_bytes": free_bytes,
                "total_bytes": 64 * 1024 * 1024 * 1024,
                "writable": True,
                "games": list(games),
                "saves": list(saves),
            },
            {
                "id": "data",
                "label": "TF1 (/data)",
                "root": "/data",
                "roms_dir": "/data/roms/rpgmaker",
                "saves_dir": "/data/roms/savestates/rpgmz",
                "free_bytes": 2 * 1024 * 1024 * 1024,
                "total_bytes": 14 * 1024 * 1024 * 1024,
                "writable": True,
                "games": [],
                "saves": [],
            },
        ],
        "games": list(games),
        "saves": list(saves),
        "running_procs": list(running_procs),
        "launcher_running": False,
        "game_running": any("pmzrun.js" in p for p in running_procs),
    }


class _FakePopen:
    def __init__(self, stdout_bytes=b"", stderr_bytes=b"", returncode=0, on_write=None):
        self.stdin = io.BytesIO()
        self.stdout = io.BytesIO(stdout_bytes)
        self.stderr = io.BytesIO(stderr_bytes)
        self.returncode = returncode
        self._on_write = on_write
        self.terminated = False
        self.killed = False

    def communicate(self):
        if self._on_write:
            self._on_write(self.stdin.getvalue())
        return b"", self.stderr.getvalue()

    def wait(self, timeout=None):
        return self.returncode

    def terminate(self):
        self.terminated = True

    def kill(self):
        self.killed = True


class TestTransfer(unittest.TestCase):
    def setUp(self):
        self.cfg = DeviceConfig(host="192.168.31.23", user="root", key_path="/tmp/fake_key")

    def test_validate_game_dir(self):
        with tempfile.TemporaryDirectory() as tmp:
            mv = _make_mv_game(tmp)
            eng, cnt, sz = validate_game_dir(mv)
            self.assertEqual(eng, "MV")
            self.assertEqual(cnt, 3)
            self.assertGreater(sz, 0)

            empty = os.path.join(tmp, "empty")
            os.makedirs(empty)
            with self.assertRaises(TransferError):
                validate_game_dir(empty)

    def test_resolve_target_name_policies(self):
        self.assertEqual(_resolve_target_name("MyGame", ["Other"], "abort"), "MyGame")
        with self.assertRaises(TransferError):
            _resolve_target_name("MyGame", ["MyGame"], "abort")
        self.assertEqual(_resolve_target_name("MyGame", ["MyGame", "MyGame-2"], "rename"), "MyGame-3")
        self.assertEqual(_resolve_target_name("MyGame", ["MyGame"], "overwrite"), "MyGame")
        # exFAT case-insensitive conflict detection
        with self.assertRaises(TransferError):
            _resolve_target_name("mygame", ["MyGame"], "abort")
        self.assertEqual(_resolve_target_name("mygame", ["MyGame", "mygame-2"], "rename"), "mygame-3")
        # JS-4: overwrite preserves exact remote casing
        self.assertEqual(_resolve_target_name("mygame", ["MyGame"], "overwrite"), "MyGame")

    def test_push_game_zero_free_space_blocked(self):
        with tempfile.TemporaryDirectory() as tmp:
            gdir = _make_mv_game(tmp)
            with mock.patch("pmz_converter.transfer.probe_device", return_value=_banana_probe(free_bytes=0)):
                with self.assertRaises(TransferError):
                    push_game(self.cfg, gdir)

    def test_pull_save_blocks_windows_drive_traversal(self):
        for bad_name in ("C:evil.txt", "D:/evil.txt", "C:\\evil.txt", "../escape.txt"):
            tar_buf = io.BytesIO()
            with tarfile.open(fileobj=tar_buf, mode="w|", format=tarfile.PAX_FORMAT) as tf:
                ti = tarfile.TarInfo(bad_name)
                ti.size = 3
                tf.addfile(ti, io.BytesIO(b"bad"))
            fake_save = {
                "game_id": "Bench MV",
                "volume_id": "sd2",
                "volume_label": "TF2 (/run/sd2)",
                "save_dir": "/run/sd2/roms/savestates/rpgmz/Bench MV/save",
                "backup_dir": "/run/sd2/roms/savestates/rpgmz/Bench MV/save-backups",
                "file_count": 1,
                "total_bytes": 3,
                "latest_mtime": 100.0,
            }
            with tempfile.TemporaryDirectory() as tmp:
                with mock.patch("pmz_converter.transfer.probe_device", return_value=_banana_probe(saves=[fake_save])), \
                     mock.patch("pmz_converter.transfer.subprocess.Popen", return_value=_FakePopen(stdout_bytes=tar_buf.getvalue())):
                    with self.assertRaises(TransferError):
                        pull_save(self.cfg, "Bench MV", tmp)

    def test_push_save_dual_card_targeting(self):
        with tempfile.TemporaryDirectory() as tmp:
            good = os.path.join(tmp, "good")
            os.makedirs(good)
            open(os.path.join(good, "file1.rmmzsave"), "wb").write(_make_valid_mz_save_bytes())
            save_tf1 = {
                "game_id": "OnlyTF1",
                "volume_id": "data",
                "volume_label": "TF1 (/data)",
                "save_dir": "/data/roms/savestates/rpgmz/OnlyTF1/save",
                "backup_dir": "/data/roms/savestates/rpgmz/OnlyTF1/save-backups",
                "file_count": 1,
                "total_bytes": 5,
                "latest_mtime": 100.0,
            }
            save_both_2 = dict(save_tf1, game_id="BothCards", volume_id="sd2", volume_label="TF2 (/run/sd2)")
            save_both_1 = dict(save_tf1, game_id="BothCards", volume_id="data", volume_label="TF1 (/data)")

            # Single match on TF1 -> auto-locks data (not vols[0]=sd2), including case-insensitive fallback (JS-4)
            with mock.patch("pmz_converter.transfer.probe_device", return_value=_banana_probe(saves=[save_tf1])):
                res = push_save(self.cfg, "OnlyTF1", good, dry_run=True)
                res_ci = push_save(self.cfg, "onlytf1", good, dry_run=True)
            self.assertEqual(res["volume_id"], "data")
            self.assertEqual(res_ci["volume_id"], "data")
            self.assertIn("/OnlyTF1/save", res_ci["remote_save_dir"])

            # Dual-card ambiguity -> must reject when volume is omitted
            with mock.patch("pmz_converter.transfer.probe_device", return_value=_banana_probe(saves=[save_both_1, save_both_2])):
                with self.assertRaises(TransferError):
                    push_save(self.cfg, "BothCards", good, dry_run=True)
                res_exp = push_save(self.cfg, "BothCards", good, volume="data", dry_run=True)
                self.assertEqual(res_exp["volume_id"], "data")

    def test_probe_device_bananaos_and_rocknix(self):
        fake = _banana_probe(games=["Bench MV"])
        cp = mock.Mock(returncode=0, stdout=json.dumps(fake).encode("utf-8"), stderr=b"")
        with mock.patch("pmz_converter.transfer.subprocess.run", return_value=cp) as mrun:
            res = probe_device(self.cfg)
            self.assertEqual(res["firmware"], "bananaos")
            self.assertEqual(len(res["volumes"]), 2)
            cmd = mrun.call_args[0][0]
            self.assertIn("root@192.168.31.23", cmd)
            self.assertIn("-i", cmd)

    def test_push_game_space_and_running_gates(self):
        with tempfile.TemporaryDirectory() as tmp:
            gdir = _make_mv_game(tmp)
            with mock.patch("pmz_converter.transfer.probe_device", return_value=_banana_probe(free_bytes=1024)):
                with self.assertRaises(TransferError):
                    push_game(self.cfg, gdir)
            with mock.patch(
                "pmz_converter.transfer.probe_device",
                return_value=_banana_probe(running_procs=["node /opt/beta/pmzrun.js テスト Game (1)"]),
            ):
                with self.assertRaises(TransferError):
                    push_game(self.cfg, gdir)

    def test_push_game_streams_utf8_tar_and_cancel_cleans_up(self):
        with tempfile.TemporaryDirectory() as tmp:
            gdir = _make_mv_game(tmp, "テスト (中文) $1")
            seen_names = []

            def fake_popen(cmd, **kw):
                fp = _FakePopen(returncode=0)
                orig_close = fp.stdin.close

                def capture_close():
                    data = fp.stdin.getvalue()
                    with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as tf:
                        seen_names.extend(m.name for m in tf.getmembers())
                    orig_close()

                fp.stdin.close = capture_close
                return fp

            with mock.patch("pmz_converter.transfer.probe_device", return_value=_banana_probe()), \
                 mock.patch("pmz_converter.transfer.subprocess.Popen", side_effect=fake_popen):
                res = push_game(self.cfg, gdir, conflict="abort")
            self.assertTrue(res["ok"])
            self.assertEqual(res["target_name"], "テスト (中文) $1")
            self.assertIn("www/data/中文 文件.json", seen_names)

            # Cancellation cleans up remote .pmz-incoming-* temp dir
            cancel = threading.Event()
            cancel.set()
            cleanup_cmds = []

            def fake_cleanup(cmd, **kw):
                cleanup_cmds.append(cmd[-1])
                return mock.Mock(returncode=0)

            with mock.patch("pmz_converter.transfer.probe_device", return_value=_banana_probe()), \
                 mock.patch("pmz_converter.transfer.subprocess.Popen", return_value=_FakePopen()), \
                 mock.patch("pmz_converter.transfer.subprocess.run", side_effect=fake_cleanup):
                with self.assertRaises(TransferCancelled):
                    push_game(self.cfg, gdir, cancel_event=cancel)
            self.assertTrue(any(".pmz-incoming-" in c and "rm -rf" in c for c in cleanup_cmds))

    def test_pull_save_writes_manifest_and_sha256(self):
        save_payload = _make_valid_mz_save_bytes()
        bad_payload = b"CORRUPT-CROSSLINKED-BYTES"
        tar_buf = io.BytesIO()
        with tarfile.open(fileobj=tar_buf, mode="w|", format=tarfile.PAX_FORMAT) as tf:
            ti = tarfile.TarInfo("file1.rmmzsave")
            ti.size = len(save_payload)
            tf.addfile(ti, io.BytesIO(save_payload))
            ti2 = tarfile.TarInfo("file4.rpgsave")
            ti2.size = len(bad_payload)
            tf.addfile(ti2, io.BytesIO(bad_payload))
        fake_save = {
            "game_id": "Bench MV",
            "volume_id": "sd2",
            "volume_label": "TF2 (/run/sd2)",
            "save_dir": "/run/sd2/roms/savestates/rpgmz/Bench MV/save",
            "backup_dir": "/run/sd2/roms/savestates/rpgmz/Bench MV/save-backups",
            "file_count": 2,
            "total_bytes": len(save_payload) + len(bad_payload),
            "latest_mtime": 100.0,
        }
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch("pmz_converter.transfer.probe_device", return_value=_banana_probe(saves=[fake_save])), \
                 mock.patch("pmz_converter.transfer.subprocess.Popen", return_value=_FakePopen(stdout_bytes=tar_buf.getvalue())):
                res = pull_save(self.cfg, "Bench MV", tmp)
            self.assertEqual(res["file_count"], 2)
            self.assertTrue(res["has_corrupt"], "FS-8: pull_save must flag corrupt pulled saves")
            self.assertEqual([c["path"] for c in res["corrupt_files"]], ["file4.rpgsave"])
            mf = json.load(open(res["manifest_path"], encoding="utf-8"))
            self.assertEqual(mf["files"][0]["sha256"], hashlib.sha256(save_payload).hexdigest())
            self.assertEqual([c["path"] for c in mf["corrupt_files"]], ["file4.rpgsave"])

    def test_push_save_validation_and_mandatory_pre_push_backup(self):
        with tempfile.TemporaryDirectory() as tmp:
            empty = os.path.join(tmp, "empty")
            os.makedirs(empty)
            with self.assertRaises(TransferError):
                _validate_local_save_dir(empty)

            zero_g = os.path.join(tmp, "zero_global")
            os.makedirs(zero_g)
            open(os.path.join(zero_g, "global.rpgsave"), "wb").close()
            with self.assertRaises(TransferError):
                _validate_local_save_dir(zero_g)

            zero_slot = os.path.join(tmp, "zero_slot")
            os.makedirs(zero_slot)
            open(os.path.join(zero_slot, "file1.rmmzsave"), "wb").close()
            with self.assertRaises(TransferError):
                _validate_local_save_dir(zero_slot)

            corrupt_slot = os.path.join(tmp, "corrupt_slot")
            os.makedirs(corrupt_slot)
            open(os.path.join(corrupt_slot, "file1.rmmzsave"), "wb").write(b"NOT_ZLIB_DATA")
            with self.assertRaises(TransferError):
                _validate_local_save_dir(corrupt_slot)

            bad_ext = os.path.join(tmp, "bad_ext")
            os.makedirs(bad_ext)
            open(os.path.join(bad_ext, "evil.exe"), "wb").write(b"x")
            with self.assertRaises(TransferError):
                _validate_local_save_dir(bad_ext)

            good = os.path.join(tmp, "good")
            os.makedirs(good)
            open(os.path.join(good, "file1.rmmzsave"), "wb").write(_make_valid_mz_save_bytes())
            events = []

            def fake_run_py(cfg, code, payload=None, timeout=30):
                events.append(("backup", payload, code))
                return {"ok": True, "copied": 0, "skipped_corrupt": ["file4.rpgsave"], "backup_dir": payload["backup_dir"]}

            def fake_popen(cmd, **kw):
                events.append(("stream_upload", cmd[-1]))
                return _FakePopen(returncode=0)

            with mock.patch("pmz_converter.transfer.probe_device", return_value=_banana_probe()), \
                 mock.patch("pmz_converter.transfer._run_ssh_python", side_effect=fake_run_py), \
                 mock.patch("pmz_converter.transfer.subprocess.Popen", side_effect=fake_popen):
                res = push_save(self.cfg, "Bench MV", good)
            self.assertEqual([e[0] for e in events], ["backup", "stream_upload"])
            self.assertIn("-pre-push", res["pre_push_backup"])
            self.assertEqual(res["pre_push_skipped_corrupt"], ["file4.rpgsave"])
            self.assertIn("skipped_corrupt", events[0][2])
            self.assertIn("os.fsync(out.fileno())", _build_remote_extract_script("/tmp/p", "save", "tok", True))


if __name__ == "__main__":
    unittest.main(verbosity=2)
