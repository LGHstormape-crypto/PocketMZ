# SPDX-License-Identifier: GPL-3.0-only
"""LAN SSH/tar streaming transfer module for PocketMZ PC Converter (Phase 3B).

Uses only the Python standard library and the system `ssh` binary.
All remote shell arguments are strictly escaped via shlex.quote().
"""

from __future__ import annotations

import dataclasses
import datetime as _dt
import hashlib
import io
import json
import ntpath
import os
import re
import shlex
import shutil
import subprocess
import tarfile
import threading
import time
import uuid
import zlib
from typing import Any, Callable, Dict, List, Optional, Tuple

MIN_FREE_MARGIN_BYTES = 64 * 1024 * 1024  # 64 MB safety headroom
FREE_SPACE_FACTOR = 1.1
GLOBAL_SAVE_NAMES = {"global.rpgsave", "global.rmmzsave"}
ALLOWED_SAVE_EXTS = {".rpgsave", ".rmmzsave", ".json", ".dat", ".sav", ".bak"}
VIRTUAL_FS_TYPES = frozenset({
    "tmpfs",
    "devtmpfs",
    "ramfs",
    "squashfs",
    "overlay",
    "proc",
    "sysfs",
    "cgroup",
    "cgroup2",
})
_MOUNT_OCTAL_RE = re.compile(r"\\([0-7]{3})")
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
_FILE_SAVE_RE = re.compile(r"^file\d+\.(rpgsave|rmmzsave)$", re.IGNORECASE)
_LZ_KEY_STR_BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/="
_LZ_BASE64_REV = {ch: idx for idx, ch in enumerate(_LZ_KEY_STR_BASE64)}


def unescape_mount_path(path: str) -> str:
    """Decode Linux /proc/mounts octal escapes such as \\040 (space) or \\011 (tab)."""
    return _MOUNT_OCTAL_RE.sub(lambda m: chr(int(m.group(1), 8)), path)


def parse_proc_mounts(text: str) -> List[Tuple[str, str]]:
    """Parse /proc/mounts content into ordered [(mountpoint, fstype), ...] tuples."""
    mounts: List[Tuple[str, str]] = []
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if len(parts) < 3:
            continue
        mp = unescape_mount_path(parts[1])
        if mp != "/":
            mp = mp.rstrip("/") or "/"
        mounts.append((mp, parts[2].lower()))
    return mounts


def match_mount_fstype(target_path: str, mounts: List[Tuple[str, str]]) -> Tuple[str, str]:
    """Longest-prefix boundary match for target_path against parsed /proc/mounts entries.

    When multiple entries share the same longest mountpoint (overmount), the latest entry wins.
    Returns (mountpoint, fstype) or ("", "") if no mount matches.
    """
    if not mounts:
        return "", ""
    norm = target_path.replace("\\", "/")
    if norm != "/":
        norm = norm.rstrip("/") or "/"
    best_mp = ""
    best_fs = ""
    best_len = -1
    for mp, fstype in mounts:
        if mp == "/":
            matched = norm.startswith("/")
        else:
            matched = norm == mp or norm.startswith(mp + "/")
        if matched and len(mp) >= best_len:
            best_len = len(mp)
            best_mp = mp
            best_fs = fstype
    return best_mp, best_fs


class TransferError(RuntimeError):
    """Raised on validation, space, safety-gate, or SSH transfer failures."""


class TransferCancelled(TransferError):
    """Raised when a streaming transfer is cancelled via cancel_event."""


@dataclasses.dataclass
class DeviceConfig:
    host: str
    port: int = 22
    user: str = "root"
    key_path: str = ""
    preset: str = "auto"  # auto | bananaos | rocknix | custom
    roms_root: str = ""
    saves_root: str = ""
    connect_timeout: int = 8
    ssh_bin: str = "ssh"

    def normalized_preset(self) -> str:
        p = (self.preset or "auto").strip().lower()
        return p if p in ("auto", "bananaos", "rocknix", "custom") else "auto"

    def ssh_base_args(self) -> List[str]:
        host = str(self.host or "").strip()
        if not host:
            raise TransferError("主机地址不能为空")
        if host.startswith("-") or any(c.isspace() or ord(c) < 32 for c in host):
            raise TransferError(f"非法主机地址: {host!r}")
        user = str(self.user or "").strip()
        if user and (user.startswith("-") or any(c.isspace() or ord(c) < 32 for c in user)):
            raise TransferError(f"非法 SSH 用户名: {user!r}")
        args = [
            self.ssh_bin,
            "-o", "BatchMode=yes",
            "-o", f"ConnectTimeout={int(self.connect_timeout)}",
            "-o", "ServerAliveInterval=10",
            "-o", "ServerAliveCountMax=3",
            "-o", "StrictHostKeyChecking=accept-new",
            "-p", str(int(self.port)),
        ]
        if self.key_path and str(self.key_path).strip():
            args += ["-i", str(self.key_path).strip()]
        target = f"{user}@{host}" if user else host
        args += ["--", target]
        return args


def _run_ssh_python(
    cfg: DeviceConfig,
    py_code: str,
    payload: Optional[Dict[str, Any]] = None,
    timeout: int = 30,
) -> Dict[str, Any]:
    """Run a small Python 3 script on the remote host over SSH stdin and parse JSON stdout."""
    env_prefix = ""
    if payload is not None:
        env_prefix = f"PMZ_REQ={shlex.quote(json.dumps(payload, ensure_ascii=False))} "
    remote_cmd = f"{env_prefix}python3 -"
    cmd = cfg.ssh_base_args() + [remote_cmd]
    try:
        proc = subprocess.run(
            cmd,
            input=py_code.encode("utf-8"),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
            creationflags=_NO_WINDOW,
        )
    except FileNotFoundError as exc:
        raise TransferError(f"未找到 SSH 客户端 ({cfg.ssh_bin})") from exc
    except subprocess.TimeoutExpired as exc:
        raise TransferError(f"连接 {cfg.host} 超时 ({timeout}s)") from exc
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        out = proc.stdout.decode("utf-8", errors="replace").strip()
        detail = err or out or f"exit {proc.returncode}"
        raise TransferError(f"远端执行失败: {detail}")
    raw = proc.stdout.decode("utf-8", errors="replace").strip()
    if not raw:
        raise TransferError("远端返回空输出")
    try:
        data = json.loads(raw.splitlines()[-1])
    except ValueError as exc:
        raise TransferError(f"远端返回非法 JSON: {raw[:200]}") from exc
    if not isinstance(data, dict):
        raise TransferError("远端返回数据结构无效")
    return data


def _sanitize_remote_name(name: str) -> str:
    bad = '/\\\x00'
    out = "".join(c for c in (name or "") if c not in bad).strip()
    if out in ("", ".", ".."):
        raise TransferError(f"非法的目标目录名: {name!r}")
    return out


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1048576), b""):
            h.update(chunk)
    return h.hexdigest()


def _dir_stats(root_dir: str) -> Tuple[int, int]:
    total_files = 0
    total_bytes = 0
    for dp, _, fns in os.walk(root_dir):
        for fn in fns:
            fp = os.path.join(dp, fn)
            try:
                if os.path.isfile(fp) and not os.path.islink(fp):
                    total_files += 1
                    total_bytes += os.path.getsize(fp)
            except OSError:
                continue
    return total_files, total_bytes


def _is_game_running(procs: List[str], game_id: str) -> bool:
    if not procs:
        return False
    low_id = (game_id or "").lower()
    for p in procs:
        lp = p.lower()
        if low_id and low_id in lp:
            return True
    return False


def _is_any_game_running(procs: List[str]) -> bool:
    for p in procs:
        lp = p.lower()
        if any(k in lp for k in ("pmzrun.js", "pocketmz-run.sh", "nwjs", "nw ")):
            return True
    return False


def lzstring_decompress_from_base64(input_str: str) -> Optional[str]:
    """Decompress an LZString Base64 string matching RPG Maker MV LZString.decompressFromBase64."""
    if not input_str or not isinstance(input_str, str):
        return None
    length = len(input_str)
    reset_value = 32
    dictionary: Dict[int, str] = {0: "", 1: "", 2: ""}
    enlarge_in = 4
    dict_size = 4
    num_bits = 3
    result: List[str] = []

    val = _LZ_BASE64_REV.get(input_str[0])
    if val is None:
        return None
    position = reset_value
    index = 1

    def read_bits(n_bits: int) -> Optional[int]:
        nonlocal val, position, index
        bits = 0
        maxpower = 1 << n_bits
        power = 1
        while power != maxpower:
            resb = val & position
            position >>= 1
            if position == 0:
                position = reset_value
                if index < length:
                    v = _LZ_BASE64_REV.get(input_str[index])
                    if v is None:
                        return None
                    val = v
                    index += 1
                elif index == length:
                    val = 0
                    index += 1
                else:
                    return None
            bits |= (1 if resb > 0 else 0) * power
            power <<= 1
        return bits

    nxt = read_bits(2)
    if nxt is None:
        return None
    if nxt == 0:
        c = read_bits(8)
        if c is None:
            return None
        first = chr(c)
    elif nxt == 1:
        c = read_bits(16)
        if c is None:
            return None
        first = chr(c)
    elif nxt == 2:
        return ""
    else:
        return None

    dictionary[3] = first
    w = first
    result.append(first)

    while True:
        if index > length:
            return None
        c = read_bits(num_bits)
        if c is None:
            return None
        if c == 0:
            b = read_bits(8)
            if b is None:
                return None
            dictionary[dict_size] = chr(b)
            c = dict_size
            dict_size += 1
            enlarge_in -= 1
        elif c == 1:
            b = read_bits(16)
            if b is None:
                return None
            dictionary[dict_size] = chr(b)
            c = dict_size
            dict_size += 1
            enlarge_in -= 1
        elif c == 2:
            return "".join(result)

        if enlarge_in == 0:
            enlarge_in = 1 << num_bits
            num_bits += 1

        if c in dictionary:
            entry = dictionary[c]
        elif c == dict_size:
            entry = w + w[0]
        else:
            return None

        result.append(entry)
        dictionary[dict_size] = w + entry[0]
        dict_size += 1
        enlarge_in -= 1
        w = entry

        if enlarge_in == 0:
            enlarge_in = 1 << num_bits
            num_bits += 1


def validate_save_bytes(filename: str, data: bytes) -> Tuple[bool, str]:
    """Validate an RPG Maker MV/MZ save payload and return (ok, reason)."""
    base = os.path.basename(filename or "")
    base_low = base.lower()
    ext = os.path.splitext(base_low)[1]

    if ext in (".rpgsave", ".rmmzsave"):
        if not data:
            return False, "0-byte save file"
        try:
            raw_text = data.decode("utf-8")
        except UnicodeDecodeError as exc:
            return False, f"invalid UTF-8: {exc}"

        if ext == ".rpgsave":
            decompressed = lzstring_decompress_from_base64(raw_text.strip())
            if not decompressed:
                return False, "LZString decompression failed"
        else:
            try:
                raw_zip = raw_text.encode("latin1")
            except UnicodeEncodeError as exc:
                return False, f"invalid rmmzsave encoding: {exc}"
            try:
                decompressed = zlib.decompress(raw_zip).decode("utf-8")
            except (zlib.error, UnicodeDecodeError) as exc:
                return False, f"zlib decompression failed: {exc}"

        try:
            obj = json.loads(decompressed)
        except ValueError as exc:
            return False, f"invalid save JSON: {exc}"

        if _FILE_SAVE_RE.match(base_low):
            if not isinstance(obj, dict):
                return False, "save slot payload is not a JSON object"
            missing = {"system", "party", "player"} - set(obj.keys())
            if missing:
                return False, f"missing required keys: {', '.join(sorted(missing))}"
            return True, "ok"
        if base_low in GLOBAL_SAVE_NAMES:
            if not isinstance(obj, list):
                return False, "global save payload is not a JSON list"
            return True, "ok"
        if base_low in ("config.rpgsave", "config.rmmzsave"):
            if not isinstance(obj, dict):
                return False, "config save payload is not a JSON object"
            return True, "ok"
        if not isinstance(obj, (dict, list)):
            return False, "custom save payload must be a JSON object or list"
        return True, "ok"

    if ext == ".json":
        if not data:
            return True, "ok"
        try:
            json.loads(data.decode("utf-8-sig"))
        except (UnicodeDecodeError, ValueError) as exc:
            return False, f"invalid JSON: {exc}"
        return True, "ok"

    if ext in ALLOWED_SAVE_EXTS:
        return True, "ok"

    return False, f"unsupported save extension: {ext}"


def validate_save_file(file_path: str) -> Tuple[bool, str]:
    """Read a save file from disk and validate its format and structure."""
    try:
        with open(file_path, "rb") as f:
            data = f.read()
    except OSError as exc:
        return False, f"read failed: {exc}"
    return validate_save_bytes(os.path.basename(file_path), data)


def validate_game_dir(src_dir: str) -> Tuple[str, int, int]:
    """Return (engine, file_count, total_bytes) or raise TransferError."""
    if not src_dir or not os.path.isdir(src_dir):
        raise TransferError(f"源游戏目录不存在: {src_dir}")
    has_mv = (
        os.path.isfile(os.path.join(src_dir, "www", "index.html"))
        or os.path.isfile(os.path.join(src_dir, "www", "data", "System.json"))
    )
    has_mz = (
        os.path.isfile(os.path.join(src_dir, "index.html"))
        and (
            os.path.isfile(os.path.join(src_dir, "js", "rmmz_core.js"))
            or os.path.isfile(os.path.join(src_dir, "data", "System.json"))
        )
    )
    if not has_mv and not has_mz:
        raise TransferError(f"不是有效的 RPG Maker MV/MZ 游戏目录: {src_dir}")
    engine = "MV" if has_mv else "MZ"
    file_count, total_bytes = _dir_stats(src_dir)
    if file_count == 0:
        raise TransferError(f"源游戏目录为空: {src_dir}")
    return engine, file_count, total_bytes


_REMOTE_PROBE_PY = r'''
import json, os, re, shutil, subprocess

req = json.loads(os.environ.get("PMZ_REQ", "{}"))
preset = req.get("preset", "auto")
custom_roms = (req.get("roms_root") or "").strip()
custom_saves = (req.get("saves_root") or "").strip()

_VIRTUAL_FS_TYPES = {
    "tmpfs", "devtmpfs", "ramfs", "squashfs",
    "overlay", "proc", "sysfs", "cgroup", "cgroup2",
}
_MOUNT_OCTAL_RE = re.compile(r"\\([0-7]{3})")

def _unescape_mount_path(p):
    return _MOUNT_OCTAL_RE.sub(lambda m: chr(int(m.group(1), 8)), p)

def _load_mounts():
    mpath = os.environ.get("PMZ_MOUNTS_FILE", "/proc/mounts")
    mounts = []
    try:
        with open(mpath, "r", encoding="utf-8", errors="replace") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                parts = line.split()
                if len(parts) < 3:
                    continue
                mp = _unescape_mount_path(parts[1])
                if mp != "/":
                    mp = mp.rstrip("/") or "/"
                mounts.append((mp, parts[2].lower()))
    except OSError:
        return []
    return mounts

def _match_mount_fstype(target_path, mounts):
    if not mounts:
        return "", ""
    rp = os.path.realpath(target_path).replace("\\", "/")
    if rp != "/":
        rp = rp.rstrip("/") or "/"
    best_mp = ""
    best_fs = ""
    best_len = -1
    for mp, fstype in mounts:
        if mp == "/":
            matched = rp.startswith("/")
        else:
            matched = rp == mp or rp.startswith(mp + "/")
        if matched and len(mp) >= best_len:
            best_len = len(mp)
            best_mp = mp
            best_fs = fstype
    return best_mp, best_fs

_MOUNTS = _load_mounts()

def detect_firmware():
    if preset in ("bananaos", "rocknix", "custom"):
        return preset
    if os.path.exists("/etc/banana/board") or os.path.isdir("/run/banana"):
        return "bananaos"
    try:
        osr = open("/etc/os-release", encoding="utf-8", errors="replace").read().lower()
        if "banana" in osr:
            return "bananaos"
        if "rocknix" in osr or "jelos" in osr:
            return "rocknix"
    except OSError:
        pass
    if os.path.isdir("/storage/roms"):
        return "rocknix"
    if os.path.isdir("/data/roms"):
        return "bananaos"
    return "generic"

def stat_vol(vid, label, root, roms_dir, saves_dir):
    if not os.path.isdir(root):
        return None
    mountpoint, fstype = _match_mount_fstype(root, _MOUNTS)
    if fstype and fstype in _VIRTUAL_FS_TYPES:
        return None
    try:
        du = shutil.disk_usage(root)
        free_b, total_b = int(du.free), int(du.total)
    except OSError:
        free_b, total_b = 0, 0
    writable = os.access(root, os.W_OK)
    games = []
    if os.path.isdir(roms_dir):
        try:
            for e in sorted(os.listdir(roms_dir)):
                ep = os.path.join(roms_dir, e)
                if os.path.isdir(ep) and not e.startswith(".pmz-"):
                    games.append(e)
        except OSError:
            pass
    saves = []
    if os.path.isdir(saves_dir):
        try:
            for e in sorted(os.listdir(saves_dir)):
                sd = os.path.join(saves_dir, e, "save")
                if not os.path.isdir(sd):
                    continue
                cnt = 0
                tot = 0
                latest = 0.0
                for fn in os.listdir(sd):
                    fp = os.path.join(sd, fn)
                    if os.path.isfile(fp):
                        st = os.stat(fp)
                        cnt += 1
                        tot += st.st_size
                        if st.st_mtime > latest:
                            latest = st.st_mtime
                saves.append({
                    "game_id": e,
                    "volume_id": vid,
                    "volume_label": label,
                    "save_dir": sd,
                    "backup_dir": os.path.join(saves_dir, e, "save-backups"),
                    "file_count": cnt,
                    "total_bytes": tot,
                    "latest_mtime": latest,
                })
        except OSError:
            pass
    return {
        "id": vid,
        "label": label,
        "root": root,
        "mountpoint": mountpoint,
        "fstype": fstype,
        "roms_dir": roms_dir,
        "saves_dir": saves_dir,
        "free_bytes": free_b,
        "total_bytes": total_b,
        "writable": writable,
        "games": games,
        "saves": saves,
    }

fw = detect_firmware()
cands = []
if custom_roms or custom_saves:
    rdir = custom_roms or "/data/roms/rpgmaker"
    sdir = custom_saves or "/data/roms/savestates/rpgmz"
    probe_dir = rdir
    while probe_dir and not os.path.isdir(probe_dir):
        parent = os.path.dirname(probe_dir)
        if parent == probe_dir:
            break
        probe_dir = parent
    root = probe_dir if os.path.isdir(probe_dir) else "/"
    cands.append(("custom", "Custom", root, rdir, sdir))
elif fw == "bananaos":
    cands.append(("sd2", "TF2 (/run/sd2)", "/run/sd2", "/run/sd2/roms/rpgmaker", "/run/sd2/roms/savestates/rpgmz"))
    cands.append(("data", "TF1 (/data)", "/data", "/data/roms/rpgmaker", "/data/roms/savestates/rpgmz"))
elif fw == "rocknix":
    cands.append(("storage", "ROCKNIX (/storage)", "/storage", "/storage/roms/rpgmaker", "/storage/roms/savestates/rpgmz"))
else:
    cands.append(("data", "TF1 (/data)", "/data", "/data/roms/rpgmaker", "/data/roms/savestates/rpgmz"))
    cands.append(("storage", "Storage (/storage)", "/storage", "/storage/roms/rpgmaker", "/storage/roms/savestates/rpgmz"))

volumes = []
seen_dev = set()
for vid, label, root, rdir, sdir in cands:
    v = stat_vol(vid, label, root, rdir, sdir)
    if not v:
        continue
    try:
        dev = os.stat(root).st_dev
    except OSError:
        dev = root
    if dev in seen_dev:
        continue
    seen_dev.add(dev)
    volumes.append(v)

running = []
try:
    out = subprocess.check_output(["ps", "-ef"], stderr=subprocess.DEVNULL).decode("utf-8", errors="replace")
    for line in out.splitlines()[1:]:
        low = line.lower()
        if any(k in low for k in ("pmzrun.js", "pocketmz-run.sh", "pocketmz-menu.sh", "pocketmz-launcher", "opt/nwjs/nw")):
            if "grep" not in low:
                running.append(line.strip())
except Exception:
    pass

data_dir = ""
for _dd in (
    "/data/store/apps/pocketmz/PocketMZ/data",
    "/data/roms/ports/PocketMZ/data",
    "/run/sd2/roms/ports/PocketMZ/data",
    "/storage/pocketmz",
    "/userdata/pocketmz",
):
    if os.path.isfile(os.path.join(_dd, "pocketmz-library.py")):
        data_dir = _dd
        break

games = sorted({g for v in volumes for g in v["games"]})
saves = [s for v in volumes for s in v["saves"]]
print(json.dumps({
    "ok": True,
    "firmware": fw,
    "data_dir": data_dir,
    "volumes": volumes,
    "games": games,
    "saves": saves,
    "running_procs": running,
    "launcher_running": any("pocketmz-launcher" in p.lower() or "pocketmz-menu.sh" in p.lower() for p in running),
    "game_running": any("pmzrun.js" in p.lower() or "pocketmz-run.sh" in p.lower() or "opt/nwjs/nw" in p.lower() for p in running),
}, ensure_ascii=False))
'''


def probe_device(cfg: DeviceConfig) -> Dict[str, Any]:
    """Probe remote handheld firmware, mounted volumes, free space, games, saves, and running processes."""
    payload = {
        "preset": cfg.normalized_preset(),
        "roms_root": cfg.roms_root,
        "saves_root": cfg.saves_root,
    }
    data = _run_ssh_python(cfg, _REMOTE_PROBE_PY, payload=payload, timeout=max(15, cfg.connect_timeout + 10))
    data["host"] = cfg.host
    return data


def _select_volume(probe: Dict[str, Any], volume: Optional[str] = None) -> Dict[str, Any]:
    raw_vols = probe.get("volumes") or []
    vols = [v for v in raw_vols if str(v.get("fstype", "")).lower() not in VIRTUAL_FS_TYPES]
    if not vols:
        raise TransferError("远端未检测到可用存储卷（已过滤 tmpfs/只读虚拟文件系统）")
    if volume:
        want = str(volume).strip().lower()
        for v in vols:
            if v.get("id", "").lower() == want or v.get("root", "").lower() == want:
                return v
        raise TransferError(f"未找到指定目标卷: {volume}")
    for v in vols:
        if v.get("writable"):
            return v
    return vols[0]


def _resolve_target_name(base_name: str, existing: List[str], conflict: str) -> str:
    clean = _sanitize_remote_name(base_name)
    ex_map = {str(e).lower(): str(e) for e in existing}
    if clean.lower() not in ex_map:
        return clean
    if conflict == "abort":
        raise TransferError(f"目标已存在同名目录: {clean}（如需覆盖请选择 overwrite 或改用 rename）")
    if conflict == "overwrite":
        return ex_map[clean.lower()]
    if conflict == "rename":
        idx = 2
        while f"{clean}-{idx}".lower() in ex_map:
            idx += 1
        return f"{clean}-{idx}"
    raise TransferError(f"未知的同名策略: {conflict}")


def _build_remote_extract_script(
    parent_dir: str,
    final_name: str,
    token: str,
    overwrite: bool,
    expected_files: Optional[int] = None,
) -> str:
    return (
        "import ntpath, os, shutil, sys, tarfile\n"
        f"parent = {parent_dir!r}\n"
        f"final_name = {final_name!r}\n"
        f"token = {token!r}\n"
        f"overwrite = {bool(overwrite)!r}\n"
        f"expected_files = {expected_files!r}\n"
        "def _fsync_dir(d):\n"
        "    try:\n"
        "        dfd = os.open(d, os.O_RDONLY)\n"
        "        try:\n"
        "            os.fsync(dfd)\n"
        "        finally:\n"
        "            os.close(dfd)\n"
        "    except OSError:\n"
        "        pass\n"
        "os.makedirs(parent, exist_ok=True)\n"
        "tmp_dir = os.path.join(parent, '.pmz-incoming-' + token)\n"
        "old_dir = os.path.join(parent, '.pmz-old-' + token)\n"
        "final_dir = os.path.join(parent, final_name)\n"
        "shutil.rmtree(tmp_dir, ignore_errors=True)\n"
        "os.makedirs(tmp_dir, exist_ok=True)\n"
        "got_files = 0\n"
        "try:\n"
        "    with tarfile.open(fileobj=sys.stdin.buffer, mode='r|') as tf:\n"
        "        for member in tf:\n"
        "            raw_name = member.name.replace('\\\\', '/')\n"
        "            rel = os.path.normpath(raw_name).replace('\\\\', '/')\n"
        "            if ntpath.splitdrive(raw_name)[0] or ntpath.splitdrive(rel)[0] or os.path.splitdrive(raw_name)[0] or os.path.splitdrive(rel)[0] or os.path.isabs(raw_name) or os.path.isabs(rel) or rel.startswith('/') or rel == '..' or rel.startswith('../'):\n"
        "                raise RuntimeError('Unsafe tar path: ' + member.name)\n"
        "            if rel in ('', '.'):\n"
        "                continue\n"
        "            dest = os.path.join(tmp_dir, rel)\n"
        "            if os.path.commonpath([os.path.realpath(tmp_dir), os.path.realpath(dest)]) != os.path.realpath(tmp_dir):\n"
        "                raise RuntimeError('Unsafe tar target escape: ' + member.name)\n"
        "            if member.isdir():\n"
        "                os.makedirs(dest, exist_ok=True)\n"
        "            elif member.isfile():\n"
        "                os.makedirs(os.path.dirname(dest), exist_ok=True)\n"
        "                src = tf.extractfile(member)\n"
        "                with open(dest, 'wb') as out:\n"
        "                    while True:\n"
        "                        chunk = src.read(65536)\n"
        "                        if not chunk:\n"
        "                            break\n"
        "                        out.write(chunk)\n"
        "                    out.flush()\n"
        "                    os.fsync(out.fileno())\n"
        "                got_files += 1\n"
        "    if expected_files is not None and got_files != expected_files:\n"
        "        raise RuntimeError(f'Incomplete tar stream: {got_files}/{expected_files}')\n"
        "    _fsync_dir(tmp_dir)\n"
        "    _fsync_dir(parent)\n"
        "    if overwrite and os.path.exists(final_dir):\n"
        "        shutil.rmtree(old_dir, ignore_errors=True)\n"
        "        os.replace(final_dir, old_dir)\n"
        "        try:\n"
        "            os.replace(tmp_dir, final_dir)\n"
        "        except Exception:\n"
        "            if os.path.exists(old_dir) and not os.path.exists(final_dir):\n"
        "                os.replace(old_dir, final_dir)\n"
        "            raise\n"
        "        _fsync_dir(parent)\n"
        "        shutil.rmtree(old_dir, ignore_errors=True)\n"
        "    else:\n"
        "        os.replace(tmp_dir, final_dir)\n"
        "        _fsync_dir(parent)\n"
        "except Exception:\n"
        "    shutil.rmtree(tmp_dir, ignore_errors=True)\n"
        "    raise\n"
    )


def _remote_cleanup_dir(cfg: DeviceConfig, path: str) -> None:
    try:
        subprocess.run(
            cfg.ssh_base_args() + [f"rm -rf {shlex.quote(path)}"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=10,
            creationflags=_NO_WINDOW,
        )
    except Exception:
        pass


def push_game(
    cfg: DeviceConfig,
    src_dir: str,
    volume: Optional[str] = None,
    conflict: str = "abort",
    target_name: Optional[str] = None,
    remote_dest_dir: Optional[str] = None,
    dry_run: bool = False,
    refresh_library: bool = False,
    progress_cb: Optional[Callable[[Dict[str, Any]], None]] = None,
    cancel_event: Optional[threading.Event] = None,
) -> Dict[str, Any]:
    """Stream a validated MV/MZ game directory over SSH tar into a temp dir and atomically move it into place."""
    if conflict not in ("abort", "overwrite", "rename"):
        raise TransferError(f"不支持的同名策略: {conflict}")
    engine, total_files, total_bytes = validate_game_dir(src_dir)
    probe = probe_device(cfg)
    vol = _select_volume(probe, volume)

    parent_dir = (remote_dest_dir or vol["roms_dir"]).rstrip("/") or "/"
    existing_games = vol.get("games") or []
    base_name = target_name or os.path.basename(os.path.abspath(src_dir))
    final_name = _resolve_target_name(base_name, existing_games if not remote_dest_dir else [], conflict)

    if _is_game_running(probe.get("running_procs") or [], final_name) or (
        probe.get("game_running") and conflict == "overwrite"
    ):
        raise TransferError(f"远端游戏进程正在运行中，请先退出游戏再推送: {final_name}")

    required_bytes = int(total_bytes * FREE_SPACE_FACTOR) + MIN_FREE_MARGIN_BYTES
    raw_free = vol.get("free_bytes")
    free_bytes = int(raw_free) if raw_free is not None else None
    if free_bytes is not None and free_bytes < required_bytes:
        raise TransferError(
            f"目标卷 {vol['label']} 剩余空间不足: 可用 {free_bytes / 1048576:.1f} MB，"
            f"需要至少 {required_bytes / 1048576:.1f} MB (源体积 * 1.1 + 64 MB)"
        )

    final_path = f"{parent_dir}/{final_name}"
    result: Dict[str, Any] = {
        "ok": True,
        "engine": engine,
        "volume_id": vol["id"],
        "volume_label": vol["label"],
        "remote_dir": final_path,
        "target_name": final_name,
        "files_total": total_files,
        "bytes_total": total_bytes,
        "conflict": conflict,
        "dry_run": bool(dry_run),
        "library_refreshed": False,
    }
    if dry_run:
        return result

    token = uuid.uuid4().hex[:10]
    tmp_path = f"{parent_dir}/.pmz-incoming-{token}"
    remote_py = _build_remote_extract_script(
        parent_dir, final_name, token, overwrite=(conflict == "overwrite"), expected_files=total_files
    )
    remote_cmd = f"python3 -c {shlex.quote(remote_py)}"
    cmd = cfg.ssh_base_args() + [remote_cmd]

    t_start = time.monotonic()
    files_done = 0
    bytes_done = 0
    try:
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=_NO_WINDOW,
        )
    except FileNotFoundError as exc:
        raise TransferError(f"未找到 SSH 客户端 ({cfg.ssh_bin})") from exc

    tf = None
    try:
        assert proc.stdin is not None
        tf = tarfile.open(fileobj=proc.stdin, mode="w|", format=tarfile.PAX_FORMAT)
        for dp, dns, fns in os.walk(src_dir):
            dns.sort()
            fns.sort()
            for fn in fns:
                if cancel_event is not None and cancel_event.is_set():
                    raise TransferCancelled("用户已取消推送")
                fp = os.path.join(dp, fn)
                if not os.path.isfile(fp) or os.path.islink(fp):
                    continue
                rel = os.path.relpath(fp, src_dir).replace("\\", "/")
                ti = tf.gettarinfo(fp, arcname=rel)
                with open(fp, "rb") as f:
                    tf.addfile(ti, f)
                files_done += 1
                bytes_done += ti.size
                if progress_cb:
                    elapsed = max(time.monotonic() - t_start, 0.001)
                    progress_cb({
                        "files_done": files_done,
                        "files_total": total_files,
                        "bytes_done": bytes_done,
                        "bytes_total": total_bytes,
                        "current_file": rel,
                        "speed_bps": bytes_done / elapsed,
                    })
        tf.close()
        tf = None
        proc.stdin.close()
        out, err = proc.communicate()
        if proc.returncode != 0:
            detail = err.decode("utf-8", errors="replace").strip() or out.decode("utf-8", errors="replace").strip()
            raise TransferError(f"流式传输失败: {detail or f'exit {proc.returncode}'}")
    except BaseException:
        # CV-1: Kill ssh & close stdin BEFORE TarFile could flush a valid 1024B EOF trailer
        if tf is not None:
            try:
                if getattr(tf, "fileobj", None) is not None:
                    tf.fileobj.closed = True
                tf.closed = True
            except Exception:
                pass
        try:
            proc.kill()
        except Exception:
            pass
        try:
            if proc.stdin is not None:
                proc.stdin.close()
        except Exception:
            pass
        try:
            proc.wait(timeout=5)
        except Exception:
            pass
        _remote_cleanup_dir(cfg, tmp_path)
        raise

    if refresh_library and not probe.get("launcher_running"):
        try:
            resp = _run_ssh_python(
                cfg,
                "import json, os, subprocess\n"
                "req = json.loads(os.environ.get('PMZ_REQ', '{}'))\n"
                "cands = []\n"
                "if req.get('data_dir'):\n"
                "    cands.append(req['data_dir'])\n"
                "cands += ['/data/store/apps/pocketmz/PocketMZ/data', '/data/roms/ports/PocketMZ/data', '/run/sd2/roms/ports/PocketMZ/data', '/storage/pocketmz', '/userdata/pocketmz']\n"
                "ok = False\n"
                "for dd in cands:\n"
                "    lib_py = os.path.join(dd, 'pocketmz-library.py')\n"
                "    lib_dir = os.path.join(dd, 'launcher', 'library')\n"
                "    if os.path.isfile(lib_py):\n"
                "        os.makedirs(lib_dir, exist_ok=True)\n"
                "        env = dict(os.environ, POCKETMZ_DATA=dd)\n"
                "        r = subprocess.run(['python3', lib_py, '--force', lib_dir], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)\n"
                "        ok = (r.returncode == 0)\n"
                "        break\n"
                "print(json.dumps({'ok': ok}))\n",
                payload={"data_dir": probe.get("data_dir") or ""},
                timeout=35,
            )
            result["library_refreshed"] = bool(resp.get("ok"))
        except Exception:
            result["library_refreshed"] = False

    result["files_done"] = files_done
    result["bytes_done"] = bytes_done
    return result


def list_remote_saves(cfg: DeviceConfig) -> List[Dict[str, Any]]:
    """List all remote savestates/rpgmz/*/save/ entries across available volumes."""
    probe = probe_device(cfg)
    return list(probe.get("saves") or [])


def _locate_remote_save(probe: Dict[str, Any], game_id: str, volume: Optional[str] = None) -> Dict[str, Any]:
    saves = probe.get("saves") or []
    candidates = saves
    if volume:
        want = str(volume).strip().lower()
        candidates = [s for s in candidates if s.get("volume_id", "").lower() == want]
    matches = [s for s in candidates if s.get("game_id") == game_id]
    if not matches:
        low_id = (game_id or "").lower()
        matches = [s for s in candidates if (s.get("game_id") or "").lower() == low_id]
    if not matches:
        raise TransferError(f"远端未找到游戏存档: {game_id}" + (f" (卷 {volume})" if volume else ""))
    # Prefer newest save when multiple volumes hold copies
    matches.sort(key=lambda s: float(s.get("latest_mtime") or 0.0), reverse=True)
    return matches[0]


def pull_save(
    cfg: DeviceConfig,
    game_id: str,
    out_dir: str,
    volume: Optional[str] = None,
    dry_run: bool = False,
    progress_cb: Optional[Callable[[Dict[str, Any]], None]] = None,
    cancel_event: Optional[threading.Event] = None,
) -> Dict[str, Any]:
    """Pull a remote game's save/ directory into <out_dir>/<game_id>/<timestamp>/save/ with manifest.json."""
    if cancel_event is not None and cancel_event.is_set():
        raise TransferCancelled("用户已取消拉取存档")
    probe = probe_device(cfg)
    entry = _locate_remote_save(probe, game_id, volume=volume)
    remote_save_dir = entry["save_dir"]
    ts = _dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    safe_id = _sanitize_remote_name(game_id)
    dest_root = os.path.join(out_dir, safe_id, ts)
    dest_save = os.path.join(dest_root, "save")
    result: Dict[str, Any] = {
        "ok": True,
        "game_id": game_id,
        "volume_id": entry["volume_id"],
        "volume_label": entry["volume_label"],
        "remote_save_dir": remote_save_dir,
        "local_dir": dest_save,
        "manifest_path": os.path.join(dest_root, "manifest.json"),
        "dry_run": bool(dry_run),
    }
    if dry_run:
        return result

    remote_py = (
        "import os, sys, tarfile\n"
        f"src = {remote_save_dir!r}\n"
        "if not os.path.isdir(src):\n"
        "    raise RuntimeError('Missing save dir: ' + src)\n"
        "with tarfile.open(fileobj=sys.stdout.buffer, mode='w|', format=tarfile.PAX_FORMAT) as tf:\n"
        "    for dp, dns, fns in os.walk(src):\n"
        "        dns.sort(); fns.sort()\n"
        "        for fn in fns:\n"
        "            fp = os.path.join(dp, fn)\n"
        "            if os.path.isfile(fp) and not os.path.islink(fp):\n"
        "                rel = os.path.relpath(fp, src).replace('\\\\', '/')\n"
        "                tf.add(fp, arcname=rel)\n"
    )
    cmd = cfg.ssh_base_args() + [f"python3 -c {shlex.quote(remote_py)}"]
    try:
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=_NO_WINDOW,
        )
    except FileNotFoundError as exc:
        raise TransferError(f"未找到 SSH 客户端 ({cfg.ssh_bin})") from exc

    partial_root = dest_root + ".__partial__"
    partial_save = os.path.join(partial_root, "save")
    shutil.rmtree(partial_root, ignore_errors=True)
    os.makedirs(partial_save, exist_ok=True)
    partial_save_real = os.path.realpath(partial_save)
    pulled_files: List[Dict[str, Any]] = []
    try:
        assert proc.stdout is not None
        with tarfile.open(fileobj=proc.stdout, mode="r|") as tf:
            for member in tf:
                if cancel_event is not None and cancel_event.is_set():
                    raise TransferCancelled("用户已取消拉取存档")
                raw_name = member.name.replace("\\", "/")
                rel = os.path.normpath(raw_name).replace("\\", "/")
                if (
                    ntpath.splitdrive(raw_name)[0]
                    or ntpath.splitdrive(rel)[0]
                    or os.path.splitdrive(raw_name)[0]
                    or os.path.splitdrive(rel)[0]
                    or os.path.isabs(raw_name)
                    or os.path.isabs(rel)
                    or rel.startswith("/")
                    or rel == ".."
                    or rel.startswith("../")
                ):
                    raise TransferError(f"远端存档含非法路径: {member.name}")
                if not member.isfile():
                    continue
                target = os.path.join(partial_save, rel.replace("/", os.sep))
                try:
                    in_dest = os.path.commonpath([partial_save_real, os.path.realpath(target)]) == partial_save_real
                except ValueError:
                    in_dest = False
                if not in_dest:
                    raise TransferError(f"远端存档路径越界: {member.name}")
                os.makedirs(os.path.dirname(target), exist_ok=True)
                src = tf.extractfile(member)
                h = hashlib.sha256()
                size = 0
                with open(target, "wb") as f:
                    while True:
                        if cancel_event is not None and cancel_event.is_set():
                            raise TransferCancelled("用户已取消拉取存档")
                        chunk = src.read(65536)
                        if not chunk:
                            break
                        f.write(chunk)
                        h.update(chunk)
                        size += len(chunk)
                pulled_files.append({"path": rel, "size": size, "sha256": h.hexdigest()})
                if progress_cb:
                    progress_cb({"files_done": len(pulled_files), "current_file": rel, "bytes_done": size})
        err = proc.stderr.read().decode("utf-8", errors="replace").strip() if proc.stderr else ""
        rc = proc.wait()
        if rc != 0:
            raise TransferError(f"拉取存档失败: {err or f'exit {rc}'}")

        corrupt_files: List[Dict[str, str]] = []
        for item in pulled_files:
            rel = item["path"]
            if os.path.splitext(rel)[1].lower() in (".rpgsave", ".rmmzsave"):
                target = os.path.join(partial_save, rel.replace("/", os.sep))
                ok_save, reason = validate_save_file(target)
                if not ok_save:
                    corrupt_files.append({"path": rel, "reason": reason})

        manifest = {
            "version": 1,
            "game_id": game_id,
            "host": cfg.host,
            "firmware": probe.get("firmware", "generic"),
            "volume_id": entry["volume_id"],
            "remote_save_dir": remote_save_dir,
            "pulled_at": _dt.datetime.now(_dt.timezone.utc).isoformat().replace("+00:00", "Z"),
            "files": pulled_files,
            "corrupt_files": corrupt_files,
            "has_corrupt": bool(corrupt_files),
        }
        partial_mf = os.path.join(partial_root, "manifest.json")
        tmp_mf = partial_mf + ".tmp"
        with open(tmp_mf, "w", encoding="utf-8") as f:
            json.dump(manifest, f, ensure_ascii=False, indent=2)
        os.replace(tmp_mf, partial_mf)

        if os.path.exists(dest_root):
            shutil.rmtree(dest_root, ignore_errors=True)
        os.replace(partial_root, dest_root)
    except BaseException:
        try:
            proc.kill()
        except Exception:
            pass
        try:
            proc.wait(timeout=5)
        except Exception:
            pass
        shutil.rmtree(partial_root, ignore_errors=True)
        raise

    result["file_count"] = len(pulled_files)
    result["total_bytes"] = sum(f["size"] for f in pulled_files)
    result["corrupt_files"] = corrupt_files
    result["has_corrupt"] = bool(corrupt_files)
    return result


def _check_manifest_game_id(dir_path: str, expected_game_id: Optional[str]) -> None:
    if not expected_game_id or not dir_path:
        return
    mf_path = os.path.join(dir_path, "manifest.json")
    if not os.path.isfile(mf_path):
        return
    try:
        with open(mf_path, "r", encoding="utf-8-sig") as f:
            mf = json.load(f)
    except (OSError, ValueError):
        return
    if not isinstance(mf, dict):
        return
    mf_gid = str(mf.get("game_id") or "").strip()
    if mf_gid and mf_gid.lower() != str(expected_game_id).strip().lower():
        raise TransferError(
            f"本地备份清单 game_id ({mf_gid}) 与目标游戏 ({expected_game_id}) 不一致，拒绝跨游戏回推"
        )


def _validate_local_save_dir(local_save_dir: str, expected_game_id: Optional[str] = None) -> List[Tuple[str, str, int]]:
    if not local_save_dir or not os.path.isdir(local_save_dir):
        raise TransferError(f"本地存档目录不存在: {local_save_dir}")

    abs_dir = os.path.abspath(local_save_dir)
    top_names = sorted(os.listdir(abs_dir))
    top_files = [n for n in top_names if os.path.isfile(os.path.join(abs_dir, n))]
    top_dirs = [n for n in top_names if os.path.isdir(os.path.join(abs_dir, n))]
    has_top_save = any(os.path.splitext(fn)[1].lower() in (".rpgsave", ".rmmzsave") for fn in top_files)

    save_root = abs_dir
    if not has_top_save:
        save_subdirs = [d for d in top_dirs if d.lower() == "save"]
        if len(save_subdirs) == 1 and len(top_dirs) == 1:
            _check_manifest_game_id(abs_dir, expected_game_id)
            save_root = os.path.join(abs_dir, save_subdirs[0])
        elif len(top_dirs) >= 1:
            raise TransferError(
                f"检测到多层或多个子目录，请选择具体 save 目录或单次备份时间戳目录: {local_save_dir}"
            )
    _check_manifest_game_id(os.path.dirname(save_root), expected_game_id)
    _check_manifest_game_id(save_root, expected_game_id)

    # Reject nested save/save/ structures
    inner_dirs = [n for n in os.listdir(save_root) if os.path.isdir(os.path.join(save_root, n))]
    if any(d.lower() == "save" for d in inner_dirs):
        raise TransferError(f"检测到多层嵌套 save/ 目录，拒绝回推: {local_save_dir}")

    entries: List[Tuple[str, str, int]] = []
    for dp, dns, fns in os.walk(save_root):
        dns.sort()
        fns.sort()
        for fn in fns:
            fp = os.path.join(dp, fn)
            if not os.path.isfile(fp) or os.path.islink(fp):
                continue
            ext = os.path.splitext(fn)[1].lower()
            if ext not in ALLOWED_SAVE_EXTS:
                raise TransferError(f"检测到非存档文件，拒绝回推: {fn}")
            sz = os.path.getsize(fp)
            if ext in (".rpgsave", ".rmmzsave"):
                if sz == 0:
                    raise TransferError(f"拒绝回推 0 字节存档文件: {fn}")
                ok_save, reason = validate_save_file(fp)
                if not ok_save:
                    raise TransferError(f"检测到损坏的存档文件，拒绝回推: {fn} ({reason})")
            elif fn.lower() in GLOBAL_SAVE_NAMES and sz == 0:
                raise TransferError(f"拒绝回推 0 字节全局索引文件: {fn}")
            rel = os.path.relpath(fp, save_root).replace("\\", "/")
            entries.append((fp, rel, sz))
    if not entries:
        raise TransferError(f"本地存档目录为空，拒绝覆盖掌机存档: {local_save_dir}")
    return entries


def push_save(
    cfg: DeviceConfig,
    game_id: str,
    local_save_dir: str,
    volume: Optional[str] = None,
    dry_run: bool = False,
    progress_cb: Optional[Callable[[Dict[str, Any]], None]] = None,
    cancel_event: Optional[threading.Event] = None,
) -> Dict[str, Any]:
    """Safely push a local save/ directory after creating a mandatory remote pre-push backup snapshot."""
    entries = _validate_local_save_dir(local_save_dir, expected_game_id=game_id)
    probe = probe_device(cfg)
    if _is_game_running(probe.get("running_procs") or [], game_id) or probe.get("game_running"):
        raise TransferError(f"远端游戏正在运行，请先退出游戏再回推存档: {game_id}")

    saves = probe.get("saves") or []
    matched_saves = [s for s in saves if s.get("game_id") == game_id]
    if not matched_saves:
        low_id = (game_id or "").lower()
        matched_saves = [s for s in saves if (s.get("game_id") or "").lower() == low_id]

    if volume is not None and str(volume).strip():
        vol = _select_volume(probe, volume)
    else:
        existing_vols = []
        seen_vids = set()
        for s in matched_saves:
            vid = s.get("volume_id")
            if vid and vid not in seen_vids:
                seen_vids.add(vid)
                existing_vols.append(vid)
        if len(existing_vols) == 1:
            vol = _select_volume(probe, existing_vols[0])
        elif len(existing_vols) > 1:
            raise TransferError(
                f"远端多张存储卡同时存在该游戏存档 ({', '.join(existing_vols)})，"
                f"请显式指定目标卷 volume 再回推: {game_id}"
            )
        else:
            vol = _select_volume(probe, None)
    matched_on_vol = [s for s in matched_saves if s.get("volume_id") == vol["id"]]
    resolved_id = matched_on_vol[0]["game_id"] if matched_on_vol and matched_on_vol[0].get("game_id") else game_id
    safe_id = _sanitize_remote_name(resolved_id)
    remote_parent = f"{vol['saves_dir']}/{safe_id}"
    remote_save_dir = f"{remote_parent}/save"
    ts = _dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    pre_push_dir = f"{remote_parent}/save-backups/{ts}-pre-push"
    total_bytes = sum(sz for _, _, sz in entries)

    result: Dict[str, Any] = {
        "ok": True,
        "game_id": game_id,
        "volume_id": vol["id"],
        "volume_label": vol["label"],
        "remote_save_dir": remote_save_dir,
        "pre_push_backup": pre_push_dir,
        "files_pushed": len(entries),
        "bytes_pushed": total_bytes,
        "dry_run": bool(dry_run),
        "pre_push_skipped_corrupt": [],
    }
    if dry_run:
        return result

    # Mandatory Step 1: create pre-push backup snapshot on remote before touching save/
    bk_res = _run_ssh_python(
        cfg,
        "import json, os, shutil, stat\n"
        "req = json.loads(os.environ['PMZ_REQ'])\n"
        "src = req['save_dir']; dst = req['backup_dir']\n"
        "os.makedirs(os.path.dirname(dst), exist_ok=True)\n"
        "copied = 0\n"
        "skipped_corrupt = []\n"
        "if os.path.isdir(src) and os.listdir(src):\n"
        "    if os.path.exists(dst): shutil.rmtree(dst)\n"
        "    os.makedirs(dst, exist_ok=True)\n"
        "    for dp, dns, fns in os.walk(src):\n"
        "        dns.sort(); fns.sort()\n"
        "        for fn in fns:\n"
        "            sp = os.path.join(dp, fn)\n"
        "            rel = os.path.relpath(sp, src).replace('\\\\', '/')\n"
        "            tp = os.path.join(dst, rel.replace('/', os.sep))\n"
        "            try:\n"
        "                st = os.lstat(sp)\n"
        "                if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):\n"
        "                    continue\n"
        "                os.makedirs(os.path.dirname(tp), exist_ok=True)\n"
        "                shutil.copy2(sp, tp)\n"
        "                copied += 1\n"
        "            except OSError:\n"
        "                if os.path.exists(tp):\n"
        "                    try:\n"
        "                        os.remove(tp)\n"
        "                    except OSError:\n"
        "                        pass\n"
        "                skipped_corrupt.append(rel)\n"
        "    if skipped_corrupt:\n"
        "        snap = {'version': 1, 'type': 'pre-push', 'skippedCorruptFiles': skipped_corrupt}\n"
        "        with open(os.path.join(dst, 'snapshot.json'), 'w', encoding='utf-8') as sf:\n"
        "            json.dump(snap, sf, ensure_ascii=False, indent=2)\n"
        "    if copied == 0 and not skipped_corrupt:\n"
        "        raise RuntimeError('pre-push backup copied 0 files')\n"
        "print(json.dumps({'ok': True, 'copied': copied, 'skipped_corrupt': skipped_corrupt, 'backup_dir': dst}))\n",
        payload={"save_dir": remote_save_dir, "backup_dir": pre_push_dir},
        timeout=30,
    )
    if not bk_res.get("ok"):
        raise TransferError(f"创建远端 pre-push 备份失败，已中止回推: {pre_push_dir}")
    result["pre_push_skipped_corrupt"] = bk_res.get("skipped_corrupt", [])

    # Step 2: stream tar into temp dir and atomically swap save/
    token = uuid.uuid4().hex[:10]
    tmp_dir = f"{remote_parent}/.pmz-incoming-{token}"
    remote_py = _build_remote_extract_script(
        remote_parent, "save", token, overwrite=True, expected_files=len(entries)
    )
    cmd = cfg.ssh_base_args() + [f"python3 -c {shlex.quote(remote_py)}"]
    try:
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=_NO_WINDOW,
        )
    except FileNotFoundError as exc:
        raise TransferError(f"未找到 SSH 客户端 ({cfg.ssh_bin})") from exc

    done_bytes = 0
    done_files = 0
    tf = None
    try:
        assert proc.stdin is not None
        tf = tarfile.open(fileobj=proc.stdin, mode="w|", format=tarfile.PAX_FORMAT)
        for fp, rel, sz in entries:
            if cancel_event is not None and cancel_event.is_set():
                raise TransferCancelled("用户已取消回推存档")
            ti = tf.gettarinfo(fp, arcname=rel)
            with open(fp, "rb") as f:
                tf.addfile(ti, f)
            done_files += 1
            done_bytes += sz
            if progress_cb:
                progress_cb({
                    "files_done": done_files,
                    "files_total": len(entries),
                    "bytes_done": done_bytes,
                    "bytes_total": total_bytes,
                    "current_file": rel,
                })
        tf.close()
        tf = None
        proc.stdin.close()
        out, err = proc.communicate()
        if proc.returncode != 0:
            detail = err.decode("utf-8", errors="replace").strip() or out.decode("utf-8", errors="replace").strip()
            raise TransferError(f"回推存档失败: {detail or f'exit {proc.returncode}'}")
    except BaseException:
        # CV-1: Kill ssh & close stdin BEFORE TarFile could flush a valid 1024B EOF trailer
        if tf is not None:
            try:
                if getattr(tf, "fileobj", None) is not None:
                    tf.fileobj.closed = True
                tf.closed = True
            except Exception:
                pass
        try:
            proc.kill()
        except Exception:
            pass
        try:
            if proc.stdin is not None:
                proc.stdin.close()
        except Exception:
            pass
        try:
            proc.wait(timeout=5)
        except Exception:
            pass
        _remote_cleanup_dir(cfg, tmp_dir)
        raise

    return result
