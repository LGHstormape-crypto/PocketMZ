#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Regression tests for tools/release-manifest.json, tools/release_manifest.py, and packaging scripts."""

import json
import os
import re
import shutil
import sys
import tempfile
import unittest
import zipfile

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO, "tools"))

from release_manifest import (  # noqa: E402
    build_zip,
    is_forbidden,
    load_manifest,
    resolve_data_entries,
    validate_manifest,
)


class TestReleasePackage(unittest.TestCase):
    def setUp(self):
        self.mf_path = os.path.join(REPO, "tools", "release-manifest.json")
        self.mf = load_manifest(self.mf_path)

    def test_manifest_valid_no_dupes_no_missing(self):
        errs = validate_manifest(REPO, self.mf, require_native=False)
        self.assertEqual(errs, [], f"manifest validation failed: {errs}")

    def test_plugin_overrides_in_sync_and_zip(self):
        rel = "patches/params.json"
        entry = {"src": rel, "dst": rel}
        self.assertIn(entry, self.mf["root_files"])
        pairs = resolve_data_entries(REPO, self.mf, include_native=False, include_optional=False)
        self.assertIn((rel, rel), pairs)
        with tempfile.TemporaryDirectory() as tmp:
            stage = os.path.join(tmp, "stage")
            data = os.path.join(stage, "PocketMZ", "data")
            for src, dst in pairs:
                target = os.path.join(data, dst)
                os.makedirs(os.path.dirname(target), exist_ok=True)
                shutil.copyfile(os.path.join(REPO, src), target)
            out = os.path.join(tmp, "test.zip")
            build_zip(stage, out, self.mf)
            with zipfile.ZipFile(out) as archive:
                params = json.loads(archive.read("PocketMZ/data/" + rel))
                for plugin in ("LL_StandingPicture", "LL_StandingPictureMV"):
                    for flag in ("bootCachePictures", "catheBootPicture"):
                        self.assertEqual(params[plugin][flag], "false")
            with open(os.path.join(data, rel), "w", encoding="utf-8") as f:
                f.write("{")
            with self.assertRaises(ValueError):
                build_zip(stage, out, self.mf)
        self.mf["root_files"].remove(entry)
        self.assertTrue(any(rel in e for e in validate_manifest(REPO, self.mf)))

    def test_vendor_sdl2_included_and_forbidden_excluded(self):
        pairs = resolve_data_entries(REPO, self.mf, include_native=False, include_optional=False)
        dsts = {d for _, d in pairs}
        for req in (
            "vendor/README.txt",
            "vendor/sdl2/__init__.py",
            "vendor/sdl2/dll.py",
            "vendor/sdl2/events.py",
            "vendor/sdl2/gamecontroller.py",
            "vendor/sdl2/render.py",
            "vendor/sdl2/sdlimage.py",
            "vendor/sdl2/sdlttf.py",
            "vendor/sdl2/surface.py",
            "vendor/sdl2/video.py",
            "pocketmz-install.sh",
            "pocketmz-uninstall.sh",
            "pocketmz-launcher-ds.py",
            "pocketmz-launcher.py",
            "THIRD_PARTY_LICENSES.md",
            "beta/beta-mount.sh",
            "beta/effect-lifetimes.json",
            "beta/run-pmzrun.sh",
            "beta/pmzrt/webgl.js",
        ):
            self.assertIn(req, dsts, f"missing required runtime entry: {req}")

        forbidden = self.mf["forbidden_patterns"]
        for src, dst in pairs:
            self.assertFalse(is_forbidden(src, forbidden), f"forbidden src leaked: {src}")
            self.assertFalse(is_forbidden(dst, forbidden), f"forbidden dst leaked: {dst}")
        for bad_sample in (
            "beta/pmzrt/pmzrt.c",
            "beta/pmzrt/pmzrt_gif.h",
            "beta/pmzrt/test-audio.js",
            "beta/pmzrt/test-e2e-media.sh",
            "beta/pmzrt/build.sh",
            "beta/pmzrt/deploy.sh",
            "vendor/sdl2/__pycache__/events.cpython-314.pyc",
        ):
            self.assertTrue(is_forbidden(bad_sample, forbidden), f"should be forbidden: {bad_sample}")

    def test_three_scripts_share_manifest_and_bundle_fixes_third_party(self):
        for rel in (
            "tools/build-bananaos-release.sh",
            "tools/sync-bananaos.sh",
            "scripts/pocketmz-bundle.sh",
        ):
            with open(os.path.join(REPO, rel), "r", encoding="utf-8") as f:
                txt = f.read()
            self.assertIn("release-manifest.json", txt, f"{rel} must consume release-manifest.json")

        with open(os.path.join(REPO, "scripts", "pocketmz-bundle.sh"), "r", encoding="utf-8") as f:
            bundle_code = "\n".join(line for line in f if not line.lstrip().startswith("#"))
        self.assertNotIn("THIRD-PARTY.txt", bundle_code, "pocketmz-bundle.sh must not hardcode missing THIRD-PARTY.txt")
        self.assertIn('(cd "$STAGE_TAR" && tar -cf "$OUT" -- *)', bundle_code, "pocketmz-bundle.sh must archive without ./ prefix")

        with open(os.path.join(REPO, "scripts", "pocketmz-maint.sh"), "r", encoding="utf-8") as f:
            maint_txt = f.read()
        self.assertIn("./VERSION", maint_txt, "pocketmz-maint.sh pkg_version must support both VERSION and ./VERSION")

        with open(os.path.join(REPO, "tools", "build-bananaos-release.sh"), "r", encoding="utf-8") as f:
            rel_sh = f.read()
        self.assertIn("inspect_sqfs_gate", rel_sh, "build-bananaos-release.sh must enforce sqfs gate on --skip-rebake")
        self.assertIn("effect-lifetimes.json", rel_sh, "build-bananaos-release.sh rebake must copy effect-lifetimes.json")

        with open(os.path.join(REPO, "tools", "sync-bananaos.sh"), "r", encoding="utf-8") as f:
            sync_sh = f.read()
        self.assertIn("os.chmod(tmp, 0o755)", sync_sh, "sync-bananaos.sh must preserve +x on ext4")
        self.assertIn("__PMZ_OUTER__/ports/", sync_sh, "sync-bananaos.sh must sync outer PocketMZ.sh")
        self.assertIn("__PMZ_OUTER__/pkg/VERSION", sync_sh, "sync-bananaos.sh must sync outer VERSION")

    def test_require_native_checks_aarch64_elf(self):
        tmp = tempfile.mkdtemp(prefix="pmz-elf-gate-")
        try:
            shutil.copytree(os.path.join(REPO, "tools"), os.path.join(tmp, "tools"))
            os.makedirs(os.path.join(tmp, "beta", "pmzrt"), exist_ok=True)
            os.makedirs(os.path.join(tmp, "scripts", "ports"), exist_ok=True)
            os.makedirs(os.path.join(tmp, "scripts", "vendor", "sdl2"), exist_ok=True)
            os.makedirs(os.path.join(tmp, "patches"))
            shutil.copyfile(os.path.join(REPO, "patches/params.json"), os.path.join(tmp, "patches/params.json"))
            # Minimal manifest including mandatory plugin overrides
            mini_mf = {
                "port_entry": {"src": "scripts/ports/PocketMZ.sh", "dst": "PocketMZ.sh"},
                "root_files": [{"src": "patches/params.json", "dst": "patches/params.json"}],
                "optional_root_files": [],
                "scripts_runtime": [],
                "beta_files": [],
                "beta_pmzrt_runtime_js": [],
                "beta_pmzrt_native": ["pmzrt.node"],
                "patches_exclude": [],
                "dirs": [],
                "required_vendor_files": [],
                "forbidden_patterns": [],
                "executables": ["PocketMZ.sh"],
            }
            with open(os.path.join(tmp, "scripts", "ports", "PocketMZ.sh"), "wb") as f:
                f.write(b"#!/bin/sh\n")
            node_path = os.path.join(tmp, "beta", "pmzrt", "pmzrt.node")

            # Non-ELF file rejected
            with open(node_path, "wb") as f:
                f.write(b"NOT_AN_ELF_BINARY_1234567890")
            errs = validate_manifest(tmp, mini_mf, require_native=True)
            self.assertTrue(any("EM_AARCH64 ELF" in e for e in errs), errs)

            # x86_64 ELF (e_machine=0x3E) rejected
            x86_hdr = b"\x7fELF\x02\x01\x01" + b"\x00" * 11 + (0x3E).to_bytes(2, "little") + b"\x00" * 44
            with open(node_path, "wb") as f:
                f.write(x86_hdr)
            errs2 = validate_manifest(tmp, mini_mf, require_native=True)
            self.assertTrue(any("EM_AARCH64 ELF" in e for e in errs2), errs2)

            # Valid aarch64 LE ELF (e_machine=0xB7) accepted
            arm64_hdr = b"\x7fELF\x02\x01\x01" + b"\x00" * 11 + (0xB7).to_bytes(2, "little") + b"\x00" * 44
            with open(node_path, "wb") as f:
                f.write(arm64_hdr)
            errs3 = validate_manifest(tmp, mini_mf, require_native=True)
            self.assertEqual(errs3, [], errs3)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_build_zip_sets_posix_modes_and_blocks_bad_files(self):
        tmp = tempfile.mkdtemp(prefix="pmz-relzip-")
        try:
            stage = os.path.join(tmp, "stage")
            os.makedirs(os.path.join(stage, "PocketMZ", "data"), exist_ok=True)
            with open(os.path.join(stage, "PocketMZ.sh"), "wb") as f:
                f.write(b"#!/bin/sh\necho ok\n")
            with open(os.path.join(stage, "PocketMZ", "data", "pocketmz-env.sh"), "wb") as f:
                f.write(b"#!/bin/sh\n")
            with open(os.path.join(stage, "PocketMZ", "data", "README.md"), "wb") as f:
                f.write(b"hi\n")

            patch_dir = os.path.join(stage, "PocketMZ", "data", "patches")
            os.makedirs(patch_dir)
            shutil.copy(os.path.join(REPO, "patches/params.json"), patch_dir)
            out_zip = os.path.join(tmp, "out.zip")
            cnt, digest = build_zip(stage, out_zip, self.mf)
            self.assertEqual(cnt, 4)
            self.assertEqual(len(digest), 64)
            with zipfile.ZipFile(out_zip, "r") as zf:
                for info in zf.infolist():
                    mode = (info.external_attr >> 16) & 0o777
                    if info.filename.endswith(".sh"):
                        self.assertEqual(mode, 0o755, f"{info.filename} mode={oct(mode)}")
                    else:
                        self.assertEqual(mode, 0o644, f"{info.filename} mode={oct(mode)}")

            # Forbidden file rejected
            with open(os.path.join(stage, "PocketMZ", "data", "evil.c"), "wb") as f:
                f.write(b"int main(){}")
            with self.assertRaises(RuntimeError):
                build_zip(stage, out_zip, self.mf)
            os.remove(os.path.join(stage, "PocketMZ", "data", "evil.c"))

            # CRLF .sh rejected
            with open(os.path.join(stage, "PocketMZ.sh"), "wb") as f:
                f.write(b"#!/bin/sh\r\necho bad\r\n")
            with self.assertRaises(RuntimeError):
                build_zip(stage, out_zip, self.mf)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_no_emoji_in_release_tools(self):
        # Allow BMP CJK/geometric star glyphs (\u2605, \u2606) rendered by Noto Sans CJK; block all Emoji/Dingbats/VS16
        emoji_re = re.compile(r"[\U0001F300-\U0001FAFF\u2600-\u2604\u2607-\u27BF\uFE0F]")
        scanned = 0
        for sub in ("scripts", "patches", "beta", "tools"):
            root = os.path.join(REPO, sub)
            for dp, dns, fns in os.walk(root):
                dns[:] = [d for d in dns if d not in ("vendor", "__pycache__", "dist")]
                for fn in fns:
                    if not fn.endswith((".py", ".pyw", ".sh", ".js")):
                        continue
                    fp = os.path.join(dp, fn)
                    rel = os.path.relpath(fp, REPO).replace("\\", "/")
                    with open(fp, "r", encoding="utf-8", errors="ignore") as f:
                        txt = f.read()
                    m = emoji_re.search(txt)
                    self.assertIsNone(m, f"Emoji {m.group(0)!r} found in {rel}" if m else "")
                    scanned += 1
        self.assertGreater(scanned, 50, "emoji scan must cover all runtime scripts and sources")


if __name__ == "__main__":
    unittest.main(verbosity=2)
