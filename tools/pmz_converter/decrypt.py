"""Offline MV/MZ asset decryptor (.rpgmvp/.rpgmvo/.rpgmvm/.png_/.ogg_/.m4a_)."""

import json
import os
import re

from .winpath import win_long_path

MV_HEADER_LEN = 16
HEX32_RE = re.compile(r"^[0-9a-fA-F]{32}$")

IMG_EXT_MAP = {
    ".rpgmvp": ".png",
    ".png_": ".png",
}
AUDIO_EXT_MAP = {
    ".rpgmvo": ".ogg",
    ".ogg_": ".ogg",
    ".rpgmvm": ".m4a",
    ".m4a_": ".m4a",
}


def find_web_root(game_dir):
    www = os.path.join(game_dir, "www")
    if os.path.isdir(win_long_path(os.path.join(www, "data"))):
        return www, "mv"
    if os.path.isdir(win_long_path(os.path.join(game_dir, "data"))):
        has_mv_core = os.path.isfile(win_long_path(os.path.join(game_dir, "js", "rpg_core.js")))
        has_mz_core = os.path.isfile(win_long_path(os.path.join(game_dir, "js", "rmmz_core.js")))
        if has_mv_core and not has_mz_core:
            return game_dir, "mv"
        return game_dir, "mz"
    return game_dir, "unknown"


def _verify_plaintext_magic(data, out_ext):
    if out_ext == ".png":
        return data[:8] == b"\x89PNG\r\n\x1a\n"
    if out_ext == ".ogg":
        return data[:4] == b"OggS"
    if out_ext == ".m4a":
        return len(data) >= 8 and data[4:8] == b"ftyp"
    return False


def _decrypt_bytes(data, key_bytes):
    if len(data) < MV_HEADER_LEN + 8 or data[:5] != b"RPGMV":
        return None
    body = bytearray(data[MV_HEADER_LEN:])
    klen = len(key_bytes)
    for i in range(min(16, len(body))):
        body[i] ^= key_bytes[i % klen]
    return bytes(body)


def _atomic_write_bytes(path, data):
    tmp = "%s.tmp.%d" % (path, os.getpid())
    lp_tmp = win_long_path(tmp)
    lp_path = win_long_path(path)
    try:
        with open(lp_tmp, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(lp_tmp, lp_path)
    except OSError:
        try:
            if os.path.exists(lp_tmp):
                os.unlink(lp_tmp)
        except OSError:
            pass
        raise


def _atomic_write_json(path, obj):
    raw = (json.dumps(obj, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    _atomic_write_bytes(path, raw)


def decrypt_game_assets(game_dir, dry_run=False):
    """Decrypt MV/MZ encrypted images & audio safely. Updates System.json only when all succeed."""
    web_root, engine = find_web_root(game_dir)
    sys_path = os.path.join(web_root, "data", "System.json")
    stats = {
        "engine": engine,
        "imagesDecrypted": 0,
        "imagesFailed": 0,
        "audioDecrypted": 0,
        "audioFailed": 0,
        "imagesPending": 0,
        "audioPending": 0,
        "imagesSkippedExisting": 0,
        "audioSkippedExisting": 0,
        "skippedDisabled": 0,
        "systemUpdated": False,
        "warnings": [],
    }
    if not os.path.isfile(win_long_path(sys_path)):
        stats["warnings"].append("System.json not found")
        return stats

    try:
        with open(win_long_path(sys_path), "r", encoding="utf-8-sig") as f:
            system = json.load(f)
    except (OSError, ValueError) as e:
        stats["warnings"].append("Failed to parse System.json: %s" % e)
        return stats

    if not isinstance(system, dict):
        stats["warnings"].append("System.json root is not an object")
        return stats

    enc_img_on = bool(system.get("hasEncryptedImages"))
    enc_audio_on = bool(system.get("hasEncryptedAudio"))
    key_hex = str(system.get("encryptionKey") or "").strip()
    key_valid = bool(HEX32_RE.match(key_hex))
    key_bytes = bytes.fromhex(key_hex) if key_valid else b""

    targets = []
    for sub, ext_map, is_img in (("img", IMG_EXT_MAP, True), ("audio", AUDIO_EXT_MAP, False)):
        base = os.path.join(web_root, sub)
        if not os.path.isdir(win_long_path(base)):
            continue
        for root, _, files in os.walk(win_long_path(base)):
            for fn in files:
                low = fn.lower()
                for enc_ext, out_ext in ext_map.items():
                    if low.endswith(enc_ext):
                        src = os.path.join(root, fn)
                        dst = os.path.join(root, fn[: len(fn) - len(enc_ext)] + out_ext)
                        rel_src = os.path.relpath(src, win_long_path(game_dir)).replace("\\", "/")
                        if os.path.exists(win_long_path(dst)):
                            stats["warnings"].append(
                                "Plaintext already exists, skipping encrypted %s" % rel_src
                            )
                            if is_img:
                                stats["imagesSkippedExisting"] += 1
                            else:
                                stats["audioSkippedExisting"] += 1
                            break
                        enc_flag = enc_img_on if is_img else enc_audio_on
                        if not enc_flag:
                            stats["warnings"].append(
                                "Encryption flag disabled in System.json, skipping %s" % rel_src
                            )
                            stats["skippedDisabled"] += 1
                            break
                        targets.append((src, dst, out_ext, is_img, rel_src))
                        break

    if not targets:
        return stats

    for _, _, _, is_img, _ in targets:
        if is_img:
            stats["imagesPending"] += 1
        else:
            stats["audioPending"] += 1

    if not key_valid:
        stats["warnings"].append("Missing or invalid 32-hex encryptionKey; encrypted assets kept")
        stats["imagesFailed"] = stats["imagesPending"]
        stats["audioFailed"] = stats["audioPending"]
        return stats

    if dry_run:
        return stats

    for src, dst, out_ext, is_img, rel_src in targets:
        try:
            if os.path.exists(win_long_path(dst)):
                stats["warnings"].append("Plaintext already exists, skipping encrypted %s" % rel_src)
                if is_img:
                    stats["imagesSkippedExisting"] += 1
                else:
                    stats["audioSkippedExisting"] += 1
                continue
            with open(win_long_path(src), "rb") as f:
                raw = f.read()
            plain = _decrypt_bytes(raw, key_bytes)
            if plain is None or not _verify_plaintext_magic(plain, out_ext):
                raise ValueError("corrupt header or plaintext magic mismatch")
            _atomic_write_bytes(dst, plain)
            os.unlink(win_long_path(src))
            if is_img:
                stats["imagesDecrypted"] += 1
            else:
                stats["audioDecrypted"] += 1
        except Exception as e:
            stats["warnings"].append("Decrypt failed %s: %s" % (rel_src, e))
            if is_img:
                stats["imagesFailed"] += 1
            else:
                stats["audioFailed"] += 1

    changed = False
    if stats["imagesPending"] > 0 and stats["imagesFailed"] == 0 and system.get("hasEncryptedImages"):
        system["hasEncryptedImages"] = False
        changed = True
    if stats["audioPending"] > 0 and stats["audioFailed"] == 0 and system.get("hasEncryptedAudio"):
        system["hasEncryptedAudio"] = False
        changed = True
    if changed:
        _atomic_write_json(sys_path, system)
        stats["systemUpdated"] = True

    return stats
