#!/usr/bin/env python3
"""Regression tests for tools/pmz_converter/*, strip_runtime, and manifest loading."""

import importlib.util
import io
import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

REPO = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
TOOLS = os.path.join(REPO, "tools")
SCRIPTS = os.path.join(REPO, "scripts")
for p in (TOOLS, SCRIPTS):
    if p not in sys.path:
        sys.path.insert(0, p)

from pmz_converter import decrypt_game_assets, check_and_fix_case, scale_safe_images, build_manifest, write_manifest

# Load pocketmz-convert.py (hyphen in filename)
_cspec = importlib.util.spec_from_file_location("pocketmz_convert", os.path.join(TOOLS, "pocketmz-convert.py"))
pmz_conv = importlib.util.module_from_spec(_cspec)
sys.modules["pocketmz_convert"] = pmz_conv
_cspec.loader.exec_module(pmz_conv)

KEY_HEX = "00112233445566778899aabbccddeeff"
KEY_BYTES = bytes.fromhex(KEY_HEX)
PNG_PLAIN = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
OGG_PLAIN = b"OggS" + b"\x00" * 32
M4A_PLAIN = b"\x00\x00\x00\x18ftypM4A " + b"\x00" * 24


def _encrypt_rpgmv(plain, key_bytes=KEY_BYTES):
    header = b"RPGMV\x00\x01\x00\x00\x03\x01\x00\x00\x00\x00\x00"
    body = bytearray(plain)
    for i in range(min(16, len(body))):
        body[i] ^= key_bytes[i % len(key_bytes)]
    return header + bytes(body)


def test_decrypt_mv_mz_and_error_guards():
    for kind, sub in (("mz", ""), ("mv", "www")):
        d = tempfile.mkdtemp(prefix=f"pmz-dec-{kind}-")
        try:
            web = os.path.join(d, sub) if sub else d
            os.makedirs(os.path.join(web, "data"), exist_ok=True)
            os.makedirs(os.path.join(web, "img", "titles1"), exist_ok=True)
            os.makedirs(os.path.join(web, "audio", "bgm"), exist_ok=True)
            os.makedirs(os.path.join(web, "audio", "se"), exist_ok=True)
            sys_p = os.path.join(web, "data", "System.json")
            with open(sys_p, "w", encoding="utf-8") as f:
                json.dump({"encryptionKey": KEY_HEX, "hasEncryptedImages": True, "hasEncryptedAudio": True}, f)

            img_ext = ".png_" if kind == "mz" else ".rpgmvp"
            ogg_ext = ".ogg_" if kind == "mz" else ".rpgmvo"
            m4a_ext = ".m4a_" if kind == "mz" else ".rpgmvm"
            with open(os.path.join(web, "img", "titles1", "Title" + img_ext), "wb") as f:
                f.write(_encrypt_rpgmv(PNG_PLAIN))
            with open(os.path.join(web, "audio", "bgm", "Theme" + ogg_ext), "wb") as f:
                f.write(_encrypt_rpgmv(OGG_PLAIN))
            with open(os.path.join(web, "audio", "se", "Click" + m4a_ext), "wb") as f:
                f.write(_encrypt_rpgmv(M4A_PLAIN))

            # Dry-run writes nothing
            st_dry = decrypt_game_assets(d, dry_run=True)
            assert st_dry["imagesPending"] == 1 and st_dry["audioPending"] == 2
            assert os.path.isfile(os.path.join(web, "img", "titles1", "Title" + img_ext))

            st = decrypt_game_assets(d, dry_run=False)
            assert st["imagesDecrypted"] == 1 and st["audioDecrypted"] == 2
            assert st["imagesFailed"] == 0 and st["audioFailed"] == 0
            assert st["systemUpdated"] is True
            assert os.path.isfile(os.path.join(web, "img", "titles1", "Title.png"))
            assert os.path.isfile(os.path.join(web, "audio", "bgm", "Theme.ogg"))
            assert os.path.isfile(os.path.join(web, "audio", "se", "Click.m4a"))
            with open(sys_p, "r", encoding="utf-8") as f:
                sd = json.load(f)
            assert sd["hasEncryptedImages"] is False and sd["hasEncryptedAudio"] is False
        finally:
            shutil.rmtree(d, ignore_errors=True)

    # Corrupt header / missing key must preserve encrypted file & keep flags True
    d = tempfile.mkdtemp(prefix="pmz-dec-bad-")
    try:
        os.makedirs(os.path.join(d, "data"), exist_ok=True)
        os.makedirs(os.path.join(d, "img", "pictures"), exist_ok=True)
        sys_p = os.path.join(d, "data", "System.json")
        with open(sys_p, "w", encoding="utf-8") as f:
            json.dump({"encryptionKey": KEY_HEX, "hasEncryptedImages": True}, f)
        bad_p = os.path.join(d, "img", "pictures", "Bad.png_")
        with open(bad_p, "wb") as f:
            f.write(b"NOT_RPGMV_DATA" + b"\x00" * 32)
        st = decrypt_game_assets(d, dry_run=False)
        assert st["imagesFailed"] == 1 and os.path.isfile(bad_p)
        with open(sys_p, "r", encoding="utf-8") as f:
            assert json.load(f)["hasEncryptedImages"] is True
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_case_check_and_conflict():
    d = tempfile.mkdtemp(prefix="pmz-case-")
    try:
        os.makedirs(os.path.join(d, "data"), exist_ok=True)
        os.makedirs(os.path.join(d, "img", "pictures"), exist_ok=True)
        os.makedirs(os.path.join(d, "img", "characters"), exist_ok=True)
        with open(os.path.join(d, "img", "pictures", "hero.png"), "wb") as f:
            f.write(PNG_PLAIN)
        with open(os.path.join(d, "img", "characters", "npc.png"), "wb") as f:
            f.write(PNG_PLAIN)
        # Hero.png mismatched; npc.png conflicted (referenced as NPC and npc); Ghost missing
        ev = {
            "events": [
                None,
                {"pages": [{"list": [{"code": 231, "parameters": [1, "Hero"]}]}]},
                {"pages": [{"list": [{"code": 231, "parameters": [2, "Ghost"]}]}]},
            ]
        }
        with open(os.path.join(d, "data", "Map001.json"), "w", encoding="utf-8") as f:
            json.dump(ev, f)
        with open(os.path.join(d, "data", "Actors.json"), "w", encoding="utf-8") as f:
            json.dump([None, {"characterName": "NPC"}, {"characterName": "npc"}], f)

        r_dry = check_and_fix_case(d, fix=True, dry_run=True)
        assert r_dry["caseMismatch"] == 2 and r_dry["caseFixed"] == 0
        assert len(r_dry["caseConflicts"]) == 1
        assert "img/pictures/Ghost" in r_dry["missing"]

        r_fix = check_and_fix_case(d, fix=True, dry_run=False)
        assert r_fix["caseFixed"] == 1
        assert "Hero.png" in os.listdir(os.path.join(d, "img", "pictures"))
        assert "npc.png" in os.listdir(os.path.join(d, "img", "characters"))
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_safe_image_scale():
    from PIL import Image
    d = tempfile.mkdtemp(prefix="pmz-scale-")
    try:
        for sub in ("tilesets", "characters", "faces", "pictures", "titles1"):
            os.makedirs(os.path.join(d, "img", sub), exist_ok=True)
            im = Image.new("RGBA", (2400, 1200), (20, 120, 220, 180))
            im.save(os.path.join(d, "img", sub, "big.png"), format="PNG")

        st = scale_safe_images(d, max_dim=1024, dry_run=False)
        assert st["scaledCount"] == 2, st
        for sub in ("tilesets", "characters", "faces"):
            with Image.open(os.path.join(d, "img", sub, "big.png")) as im:
                assert im.size == (2400, 1200), f"{sub} must never be scaled!"
        for sub in ("pictures", "titles1"):
            with Image.open(os.path.join(d, "img", sub, "big.png")) as im:
                assert im.size == (1024, 512) and im.mode == "RGBA", (sub, im.size, im.mode)
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_strip_runtime_preserves_game_dat():
    d = tempfile.mkdtemp(prefix="pmz-strip-")
    try:
        for fn in ("nw.exe", "icudtl.dat", "resources.pak", "game_data.dat", "custom.bin"):
            with open(os.path.join(d, fn), "wb") as f:
                f.write(b"1234")
        n, _ = pmz_conv.strip_runtime(Path(d))
        assert n == 3, n
        left = set(os.listdir(d))
        assert "game_data.dat" in left and "custom.bin" in left, left
        assert "nw.exe" not in left and "icudtl.dat" not in left and "resources.pak" not in left, left
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_manifest_ratings_and_no_emoji():
    d = tempfile.mkdtemp(prefix="pmz-mf-")
    try:
        os.makedirs(os.path.join(d, "data"), exist_ok=True)
        os.makedirs(os.path.join(d, "js", "plugins"), exist_ok=True)
        with open(os.path.join(d, "js", "plugins.js"), "w", encoding="utf-8") as f:
            f.write('var $plugins = [];\n')

        mf_g = build_manifest(d, {"decrypt": {}, "caseCheck": {"missing": []}})
        assert mf_g["rating"] == "green" and mf_g["recommended"]["runtime"] == "beta"

        mf_y = build_manifest(d, {"decrypt": {}, "caseCheck": {"missing": ["img/pictures/X"]}})
        assert mf_y["rating"] == "yellow"

        mf_r = build_manifest(d, {"decrypt": {"imagesFailed": 2}, "caseCheck": {"missing": []}})
        assert mf_r["rating"] == "red" and mf_r["recommended"]["runtime"] == "nw"

        p = write_manifest(d, mf_g)
        assert os.path.isfile(p)
    finally:
        shutil.rmtree(d, ignore_errors=True)

    emoji_re = re.compile(r"[\U0001F300-\U0001FAFF\u2600-\u27BF]")
    for rel in (
        "tools/pmz_converter/__init__.py",
        "tools/pmz_converter/decrypt.py",
        "tools/pmz_converter/case_check.py",
        "tools/pmz_converter/image_scale.py",
        "tools/pmz_converter/manifest.py",
        "tools/pocketmz-convert.py",
        "tools/pocketmz-convert-gui.pyw",
    ):
        txt = open(os.path.join(REPO, rel), "r", encoding="utf-8").read()
        assert emoji_re.search(txt) is None, f"Emoji found in {rel}"


def test_se_routing_parent_dir_case_and_rollback():
    from unittest import mock

    # 1. se JSON key must route to audio/se/, never audio/bgm/
    d = tempfile.mkdtemp(prefix="pmz-case-se-")
    try:
        os.makedirs(os.path.join(d, "data"), exist_ok=True)
        os.makedirs(os.path.join(d, "audio", "se"), exist_ok=True)
        with open(os.path.join(d, "audio", "se", "click.ogg"), "wb") as f:
            f.write(OGG_PLAIN)
        with open(os.path.join(d, "data", "Actors.json"), "w", encoding="utf-8") as f:
            json.dump({"se": {"name": "Click"}}, f)
        r = check_and_fix_case(d, fix=True, dry_run=False)
        assert r["missing"] == [], f"se misrouted: {r}"
        assert r["caseFixed"] == 1
        assert "Click.ogg" in os.listdir(os.path.join(d, "audio", "se"))
    finally:
        shutil.rmtree(d, ignore_errors=True)

    # 2. Step-2 rename failure must rollback tmp -> src (no .__pmz_case_tmp__ left behind)
    d2 = tempfile.mkdtemp(prefix="pmz-case-rb-")
    try:
        os.makedirs(os.path.join(d2, "data"), exist_ok=True)
        os.makedirs(os.path.join(d2, "img", "pictures"), exist_ok=True)
        src_p = os.path.join(d2, "img", "pictures", "hero.png")
        with open(src_p, "wb") as f:
            f.write(PNG_PLAIN)
        with open(os.path.join(d2, "data", "Actors.json"), "w", encoding="utf-8") as f:
            json.dump([None, {"characterName": "Hero"}], f)
        # Re-use pictures via event code 231
        with open(os.path.join(d2, "data", "Map001.json"), "w", encoding="utf-8") as f:
            json.dump({"events": [None, {"pages": [{"list": [{"code": 231, "parameters": [1, "Hero"]}]}]}]}, f)
        os.remove(os.path.join(d2, "data", "Actors.json"))

        orig_rename = os.rename
        def flaky_rename(a, b):
            if str(a).endswith(".__pmz_case_tmp__") and str(b).endswith("Hero.png"):
                raise OSError("simulated step-2 lock")
            return orig_rename(a, b)

        with mock.patch("pmz_converter.case_check.os.rename", side_effect=flaky_rename):
            r2 = check_and_fix_case(d2, fix=True, dry_run=False)
        assert r2["caseFixed"] == 0
        assert any("case_rename_failed" in w for w in r2["warnings"])
        files = os.listdir(os.path.join(d2, "img", "pictures"))
        assert "hero.png" in files, f"original file lost: {files}"
        assert not any(".__pmz_case_tmp__" in fn for fn in files), f"temp left behind: {files}"
    finally:
        shutil.rmtree(d2, ignore_errors=True)

    # 3. Parent dir casing mismatch (img/Pictures/hero.png -> img/pictures/Hero.png)
    d3 = tempfile.mkdtemp(prefix="pmz-case-dir-")
    try:
        os.makedirs(os.path.join(d3, "data"), exist_ok=True)
        os.makedirs(os.path.join(d3, "img", "Pictures"), exist_ok=True)
        with open(os.path.join(d3, "img", "Pictures", "hero.png"), "wb") as f:
            f.write(PNG_PLAIN)
        with open(os.path.join(d3, "data", "Map001.json"), "w", encoding="utf-8") as f:
            json.dump({"events": [None, {"pages": [{"list": [{"code": 231, "parameters": [1, "Hero"]}]}]}]}, f)
        r3 = check_and_fix_case(d3, fix=True, dry_run=False)
        assert r3["caseFixed"] == 1, r3
        assert "pictures" in os.listdir(os.path.join(d3, "img")), os.listdir(os.path.join(d3, "img"))
        assert "Hero.png" in os.listdir(os.path.join(d3, "img", "pictures"))
    finally:
        shutil.rmtree(d3, ignore_errors=True)


    # 4. JS-3: _safe_rename_entry must NOT swallow FileExistsError when distinct case-colliding target exists
    from pmz_converter.case_check import _safe_rename_entry
    d4 = tempfile.mkdtemp(prefix="pmz-case-collide-")
    try:
        p_src = os.path.join(d4, "hero.png")
        with open(p_src, "wb") as f:
            f.write(PNG_PLAIN)
        with mock.patch("pmz_converter.case_check.os.path.exists", return_value=True), \
             mock.patch("pmz_converter.case_check.os.path.samefile", return_value=False):
            raised = False
            try:
                _safe_rename_entry(d4, "hero.png", "Hero.png")
            except FileExistsError:
                raised = True
            assert raised, "JS-3: FileExistsError must propagate instead of being swallowed by except OSError"
    finally:
        shutil.rmtree(d4, ignore_errors=True)


def test_result_out_dir_wired_for_push_to():
    r = pmz_conv.Result(name="demo", out_dir=Path("/tmp/demo-out"))
    assert r.out_dir == Path("/tmp/demo-out")
    src = open(os.path.join(TOOLS, "pocketmz-convert.py"), "r", encoding="utf-8").read()
    assert "res.out_dir = final" in src, "process() must populate res.out_dir for --push-to"


def main():
    test_decrypt_mv_mz_and_error_guards()
    test_case_check_and_conflict()
    test_se_routing_parent_dir_case_and_rollback()
    test_result_out_dir_wired_for_push_to()
    test_safe_image_scale()
    test_strip_runtime_preserves_game_dat()
    test_manifest_ratings_and_no_emoji()
    print("[test_pmz_converter] ALL PASS")


if __name__ == "__main__":
    main()
