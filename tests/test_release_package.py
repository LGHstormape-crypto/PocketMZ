#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Regression tests for tools/release-manifest.json, tools/release_manifest.py, and packaging scripts."""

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

            out_zip = os.path.join(tmp, "out.zip")
            cnt, digest = build_zip(stage, out_zip, self.mf)
            self.assertEqual(cnt, 3)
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
        emoji_re = re.compile(r"[\U0001F300-\U0001FAFF\u2600-\u27BF]")
        for rel in ("tools/release_manifest.py", "tests/test_release_package.py"):
            with open(os.path.join(REPO, rel), "r", encoding="utf-8") as f:
                txt = f.read()
            self.assertIsNone(emoji_re.search(txt), f"Emoji found in {rel}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
