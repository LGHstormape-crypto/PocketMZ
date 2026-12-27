# SPDX-License-Identifier: GPL-3.0-only
"""PocketMZ PC converter (Windows).

Prepares downloaded RPG Maker MV/MZ game archives for the PocketMZ handheld
runtime: detects the game type from the archive listing, extracts into a clean
folder, unpacks Enigma Virtual Box games, strips Windows runtime files,
optionally transcodes big videos and sends the result to the handheld.

Safety: archives and extracted files are untrusted data. Nothing from them is
ever executed; every archive is extracted into a new empty folder; helper
interpreters are started with -P so the current directory is never imported.
Python standard library only.
"""
import argparse
import json
import os
import re
import secrets
import shutil
import stat
import subprocess
import tarfile
import sys
import unicodedata
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

DEFAULT_HOST = "rocknix.local"
ARCHIVE_EXTS = {".zip", ".7z", ".rar"}
IGNORED_DIRS = {"不满足", "_converted", "_x"}
RUNTIME_EXTS = {".exe", ".dll"}
RUNTIME_FILES = {
    "debug.log",
    "icudtl.dat",
    "natives_blob.bin",
    "snapshot_blob.bin",
    "v8_context_snapshot.bin",
    "nw.pak",
    "nw_100_percent.pak",
    "nw_200_percent.pak",
    "chrome_100_percent.pak",
    "chrome_200_percent.pak",
    "resources.pak",
    "credits.html",
    "vk_swiftshader_icd.json",
}
RUNTIME_DIRS = {"swiftshader"}

_TOOLS_DIR = os.path.dirname(os.path.realpath(__file__))
if _TOOLS_DIR not in sys.path:
    sys.path.insert(0, _TOOLS_DIR)
from pmz_converter import (
    win_long_path,
    decrypt_game_assets as pmz_decrypt_assets,
    check_and_fix_case as pmz_check_case,
    scale_safe_images as pmz_scale_images,
    build_manifest as pmz_build_manifest,
    write_manifest as pmz_write_manifest,
)
MB = 1024 * 1024
DLSITE_RE = re.compile(r"(?<![A-Za-z0-9])[RVB]J\d{6,8}(?!\d)")
DEFAULT_TITLES = frozenset({"project1", "project2", "untitled", "無題"})


class ToolError(Exception):
    """Expected failure with a user-facing (Chinese) message."""


@dataclass
class Entry:
    raw: str          # path exactly as the archive lists it (for 7z member args)
    norm: str         # forward slashes, no leading/trailing slash
    size: int = 0
    enc: bool = False
    is_dir: bool = False


@dataclass
class Verdict:
    kind: str                 # mz / mv / packed / reject / nested
    prefix: str = ""          # game root inside the archive (original case, '' or ends with '/')
    reason: str = ""
    inner: list = None        # nested archive entries


@dataclass
class Item:
    path: Path
    is_dir: bool
    out: Path
    reject: Path


@dataclass
class Result:
    name: str
    outcome: str = ""
    title: str = "-"
    res: str = "-"
    plugins: str = "-"
    size: int = 0
    where: str = ""
    failed: bool = False
    out_dir: Optional[Path] = None


# ---------------------------------------------------------------- helpers

def human(n):
    n = float(n)
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f}{unit}" if unit == "B" else f"{n:.1f}{unit}"
        n /= 1024


def dwidth(s):
    return sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in s)


def cut(s, width):
    if dwidth(s) <= width:
        return s
    out, w = "", 0
    for c in s:
        cw = 2 if unicodedata.east_asian_width(c) in "WF" else 1
        if w + cw > width - 1:
            break
        out += c
        w += cw
    return out + "…"


def pad(s, width):
    return s + " " * max(0, width - dwidth(s))


_RESERVED = {"con", "prn", "aux", "nul", *(f"com{i}" for i in range(1, 10)),
             *(f"lpt{i}" for i in range(1, 10))}


def sanitize(name, maxlen=None):
    """Make a string safe as a Windows file/folder name."""
    s = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name)
    s = re.sub(r"\s+", " ", s).strip()
    if maxlen:
        s = s[:maxlen]
    s = s.rstrip(". ")
    if s.lower() in _RESERVED:
        s = "_" + s
    return s


def find_7z():
    for cand in (r"C:\Program Files\7-Zip\7z.exe", r"C:\Program Files (x86)\7-Zip\7z.exe"):
        if os.path.isfile(cand):
            return cand
    return shutil.which("7z")


def rmtree(path):
    def onexc(func, p, exc):
        try:
            lp = win_long_path(p)
            os.chmod(lp, stat.S_IWRITE)
            func(lp)
        except OSError:
            pass
    shutil.rmtree(win_long_path(path), onexc=onexc)


def dir_size(path):
    total = 0
    for dp, _dn, fn in os.walk(win_long_path(path)):
        for f in fn:
            try:
                total += os.lstat(os.path.join(dp, f)).st_size
            except OSError:
                pass
    return total


def unique_dest(folder, name):
    p = Path(name)
    cand = folder / name
    n = 2
    while cand.exists():
        cand = folder / f"{p.stem} ({n}){p.suffix}"
        n += 1
    return cand


def walk_entries(root, maxdepth=None):
    """List files below root as Entry objects (symlinks skipped)."""
    out = []
    stack = [(root, "", 0)]
    while stack:
        d, rel, depth = stack.pop()
        try:
            it = list(os.scandir(d))
        except OSError:
            continue
        for e in it:
            try:
                if e.is_symlink():
                    continue
                relp = rel + e.name
                if e.is_dir(follow_symlinks=False):
                    if e.name.casefold() in IGNORED_DIRS and depth == 0 and maxdepth is not None:
                        continue
                    if maxdepth is None or depth + 1 < maxdepth:
                        stack.append((e.path, relp + "/", depth + 1))
                else:
                    out.append(Entry(relp, relp, e.stat(follow_symlinks=False).st_size))
            except OSError:
                continue
    return out


# ---------------------------------------------------------------- detection

def find_evb_exe(files, pre, min_size):
    """Return the most likely EVB-packed .exe Entry directly under prefix `pre`."""
    g = files.get(pre + "game.exe")
    if g and g.size >= min_size:
        return g
    skip_pre = ("unins", "vcredist", "dxsetup", "setup", "install")
    cands = []
    plen = len(pre)
    for k, e in files.items():
        if not k.startswith(pre) or not k.endswith(".exe"):
            continue
        rel = k[plen:]
        if "/" in rel or rel.startswith(skip_pre) or e.size < min_size:
            continue
        cands.append(e)
    return max(cands, key=lambda e: e.size) if cands else None


def detect_game(files):
    """files: dict lower-case norm path -> Entry. Returns (kind, prefix) or None."""
    def has(p):
        return p in files

    def orig_prefix(low, suffix):
        return files[low].norm[: len(low) - len(suffix)]

    best = None
    for low in files:
        suf = "js/rmmz_core.js"
        if low.endswith(suf):
            pre = low[: -len(suf)]
            if (pre == "" or pre.endswith("/")) and has(pre + "index.html"):
                if (not has(pre + "data/system.json") and has(pre + "nw.dll")
                        and has(pre + "package.json") and find_evb_exe(files, pre, 5 * MB)):
                    cand = (pre.count("/"), "packed", orig_prefix(low, suf))
                else:
                    cand = (pre.count("/"), "mz", orig_prefix(low, suf))
                best = min(best, cand) if best else cand
    if best:
        return best[1], best[2]
    for low in files:
        suf = "js/rpg_core.js"
        if low.endswith(suf):
            wpre = low[: -len(suf)]                  # ends with 'www/'
            if wpre == "www/" or wpre.endswith("/www/"):
                parent = wpre[:-4]
                if has(wpre + "index.html") and has(parent + "package.json"):
                    if (not has(wpre + "data/system.json") and has(parent + "nw.dll")
                            and find_evb_exe(files, parent, 5 * MB)):
                        cand = (parent.count("/"), "packed", orig_prefix(low, suf)[:-4])
                    else:
                        cand = (parent.count("/"), "mv", orig_prefix(low, suf)[:-4])
                    best = min(best, cand) if best else cand
    if best:
        return best[1], best[2]
    for low in files:
        if low == "nw.dll" or low.endswith("/nw.dll"):
            pre = low[:-6]
            if not (has(pre + "package.json") or has(pre + "www/package.json")):
                continue
            has_core = (has(pre + "js/rmmz_core.js")
                        or has(pre + "www/js/rpg_core.js")
                        or has(pre + "js/rpg_core.js"))
            if has_core and find_evb_exe(files, pre, 5 * MB):
                cand = (pre.count("/"), "packed", files[low].norm[:-6])
                best = min(best, cand) if best else cand
            elif (not has_core and find_evb_exe(files, pre, 15 * MB)
                  and (has(pre + "index.html") or has(pre + "www/package.json")
                       or any(k.startswith(pre + "www/") for k in files)
                       or has(pre + "game.exe"))):
                cand = (pre.count("/"), "packed", files[low].norm[:-6])
                best = min(best, cand) if best else cand
    if best:
        return best[1], best[2]
    return None


def classify(entries):
    files = {e.norm.lower(): e for e in entries if not e.is_dir}
    if any(e.enc for e in files.values()):
        return Verdict("reject", reason="加密/需要密码")
    game = detect_game(files)
    if game:
        return Verdict(game[0], prefix=game[1])
    base = {k.rsplit("/", 1)[-1] for k in files}
    if "unityplayer.dll" in base or any("unitycrashhandler" in b for b in base):
        return Verdict("reject", reason="Unity 游戏")
    if "app.asar" in base or any(k.startswith("resources/app/") or "/resources/app/" in k for k in files):
        return Verdict("reject", reason="TyranoScript/Electron 游戏")
    inner = [e for k, e in sorted(files.items()) if Path(k).suffix in ARCHIVE_EXTS]
    if inner:
        return Verdict("nested", inner=inner)
    if any(k.endswith(".exe") for k in files) and not any(k.endswith("index.html") for k in files):
        return Verdict("reject", reason="只有 Windows exe（安装包/补丁）")
    return Verdict("reject", reason="未识别出 RPG Maker MV/MZ 游戏")


# ---------------------------------------------------------------- sources

def _score_decoded_names(raw_list, encoding):
    """Score strict decode quality for CP932 vs CP936 on non-UTF8 ZIP entries."""
    score = 0
    kana_cnt = 0
    hw_kata_cnt = 0
    for raw in raw_list:
        try:
            s = raw.decode(encoding, errors="strict")
        except UnicodeDecodeError:
            return None
        for ch in s:
            cp = ord(ch)
            if 0x3040 <= cp <= 0x30FF:
                kana_cnt += 1
                score += 6
            elif 0xFF61 <= cp <= 0xFF9F:
                hw_kata_cnt += 1
                score -= 5
            elif 0x4E00 <= cp <= 0x9FFF:
                score += 2
            elif cp < 0x20 or cp == 0xFFFD:
                score -= 20
    # Half-width katakana without full-width kana is a classic GBK-as-SJIS garble signal
    if hw_kata_cnt > 0 and kana_cnt == 0:
        score -= hw_kata_cnt * 6
    return score


def detect_zip_mcp(zip_path):
    """Inspect ZIP header UTF-8 flags, System.json locale, and CP932/CP936 candidates."""
    try:
        with zipfile.ZipFile(win_long_path(zip_path), "r") as zf:
            infos = zf.infolist()
            raw_non_ascii = []
            sys_info = None
            for info in infos:
                norm_low = info.filename.replace("\\", "/").lower()
                if norm_low == "data/system.json" or norm_low.endswith("/data/system.json"):
                    if sys_info is None or norm_low.count("/") < sys_info.filename.replace("\\", "/").count("/"):
                        sys_info = info
                if (info.flag_bits & 0x800) == 0:
                    raw = info.filename.encode("cp437", errors="ignore")
                    if any(b >= 0x80 for b in raw):
                        raw_non_ascii.append(raw)
            if not raw_non_ascii:
                return []
            if sys_info is not None:
                try:
                    sys_raw = zf.read(sys_info)
                    sys_obj = json.loads(sys_raw.decode("utf-8-sig", errors="replace"))
                    loc = str((sys_obj or {}).get("locale") or "").strip().lower()
                    if loc.startswith("zh"):
                        return ["-mcp=936"]
                    if loc.startswith("ja"):
                        return ["-mcp=932"]
                except Exception:
                    pass
    except (zipfile.BadZipFile, OSError):
        return []

    s932 = _score_decoded_names(raw_non_ascii, "cp932")
    s936 = _score_decoded_names(raw_non_ascii, "cp936")
    if s936 is not None and s932 is None:
        return ["-mcp=936"]
    if s932 is not None and s936 is None:
        return ["-mcp=932"]
    if s936 is not None and s932 is not None and s936 > s932:
        return ["-mcp=936"]
    return ["-mcp=932"]


class ArchiveSource:
    def __init__(self, seven, path):
        self.seven = seven
        self.path = Path(path)
        self.extra = detect_zip_mcp(self.path) if self.path.suffix.lower() == ".zip" else []

    def _run(self, args):
        # cwd = archive folder + relative name: absolute non-ASCII paths failed before
        return subprocess.run([self.seven, *args], cwd=self.path.parent, stdin=subprocess.DEVNULL,
                              capture_output=True)

    def entries(self):
        r = self._run(["l", "-ba", "-slt", "-sccUTF-8", *self.extra, "--", self.path.name])
        text = r.stdout.decode("utf-8", "replace") + r.stderr.decode("utf-8", "replace")
        if r.returncode != 0:
            if re.search(r"password|encrypted", text, re.I):
                return [Entry("?", "?", 0, True)]
            raise ToolError("7z 无法读取压缩包: " + (text.strip().splitlines() or ["未知错误"])[-1])
        out, cur = [], {}

        def flush():
            if "Path" in cur:
                p = cur["Path"]
                out.append(Entry(p, p.replace("\\", "/").strip("/"), int(cur.get("Size") or 0),
                                 cur.get("Encrypted") == "+", cur.get("Folder") == "+"))
        for line in text.splitlines():
            if not line.strip():
                flush()
                cur = {}
                continue
            k, sep, v = line.partition(" = ")
            if sep:
                cur[k] = v
        flush()
        return out

    def read(self, entry):
        r = self._run(["e", "-so", "-spd", "-sccUTF-8", *self.extra, "--", self.path.name, entry.raw])
        return r.stdout if r.returncode == 0 and r.stdout else None

    def extract(self, dest, member=None):
        args = ["x", "-y", "-spd", f"-o{dest}", *self.extra, "--", self.path.name]
        if member:
            args.append(member)
        r = self._run(args)
        if r.returncode != 0:
            msg = r.stderr.decode("utf-8", "replace").strip().splitlines()
            raise ToolError("解压失败: " + (msg[-1] if msg else f"7z 返回 {r.returncode}"))


class FolderSource:
    def __init__(self, path):
        self.path = Path(path)

    def entries(self):
        return walk_entries(self.path)

    def read(self, entry):
        try:
            return (self.path / entry.norm).read_bytes()
        except OSError:
            return None


# ---------------------------------------------------------------- game info

def count_plugins(data):
    if not data:
        return "-"
    t = data.decode("utf-8-sig", "replace")
    a, b = t.find("["), t.rfind("]")
    if a < 0 or b < a:
        return "-"
    s = t[a:b + 1]
    for cand in (s, re.sub(r",\s*([\]}])", r"\1", s)):
        try:
            arr = json.loads(cand)
            return str(sum(1 for p in arr if isinstance(p, dict) and p.get("status") is True))
        except ValueError:
            continue
    return "-"


def read_info(read_path, kind, prefix):
    """read_path(rel_norm) -> bytes|None. Returns (title, locale, resolution, plugins)."""
    base = prefix + ("www/" if kind == "mv" else "")
    if kind == "mv" and read_path(base + "data/System.json") is None and read_path(base + "js/plugins.js") is None:
        base = prefix
    title, locale, res = "", "", "816x624"
    raw = read_path(base + "data/System.json")
    if raw:
        try:
            d = json.loads(raw.decode("utf-8-sig", "replace"))
            title = str(d.get("gameTitle", "")).split(" | ")[0].strip()
            locale = str(d.get("locale", ""))
            adv = d.get("advanced") or {}
            if adv.get("screenWidth") and adv.get("screenHeight"):
                res = f"{adv['screenWidth']}x{adv['screenHeight']}"
        except (ValueError, AttributeError):
            pass
    return title, locale, res, count_plugins(read_path(base + "js/plugins.js"))


# ---------------------------------------------------------------- work dir

class Work:
    def __init__(self, out, id_):
        self.parent = out / "_work"
        self.id = id_
        self.base = self.parent / f"w-{secrets.token_hex(4)}"

    def new(self, label):
        p = self.base / label
        os.makedirs(win_long_path(p), exist_ok=True)
        return p

    def cleanup(self):
        # only ever delete the dir this run created
        if os.path.exists(win_long_path(self.base)) and self.base.parent == self.parent and self.base.name.startswith("w-"):
            rmtree(self.base)
            try:
                self.parent.rmdir()
            except OSError:
                pass


# ---------------------------------------------------------------- conversion steps

def evb_available():
    r = subprocess.run([sys.executable, "-P", "-c", "import evbunpack"], cwd=os.environ.get("TEMP", None),
                       capture_output=True, stdin=subprocess.DEVNULL)
    return r.returncode == 0


EVB_HELP = ("需要先安装 evbunpack："
            "`python -m pip install --user https://github.com/mos9527/evbunpack/archive/refs/tags/0.2.6.tar.gz`")


def unpack_evb(final, work):
    exes = [p for p in final.iterdir() if p.is_file() and p.suffix.lower() == ".exe"]
    skip_pre = ("unins", "vcredist", "dxsetup", "setup", "install")
    exe = next((p for p in exes if p.name.lower() == "game.exe" and p.stat().st_size >= 5 * MB), None)
    if not exe:
        cands = [p for p in exes if not p.name.lower().startswith(skip_pre) and p.stat().st_size >= 5 * MB]
        exe = max(cands, key=lambda p: p.stat().st_size) if cands else None
    if not exe:
        exe = next((p for p in exes if p.name.lower() == "game.exe"), None)
    if not exe:
        raise ToolError("找不到 Game.exe")
    tmp = work.new("evb")
    shutil.copy2(exe, tmp / "Game.exe")
    # -P: never import from cwd; cwd holds only the copied exe
    r = subprocess.run([sys.executable, "-P", "-m", "evbunpack", "--ignore-pe", "Game.exe", "out"],
                       cwd=tmp, capture_output=True, stdin=subprocess.DEVNULL)
    outdir = tmp / "out"
    if r.returncode != 0 or not outdir.is_dir():
        err = r.stderr.decode("utf-8", "replace").strip().splitlines()
        raise ToolError("evbunpack 失败: " + (err[-1] if err else f"返回 {r.returncode}"))
    for dp, _dn, fn in os.walk(outdir):
        rel = os.path.relpath(dp, outdir)
        target = final if rel == "." else final / rel
        target.mkdir(parents=True, exist_ok=True)
        for f in fn:
            t = target / f
            if not t.exists():           # never overwrite existing files
                shutil.copy2(os.path.join(dp, f), t)
    if not any((final / p).is_file() for p in ("js/rmmz_core.js", "js/rpg_core.js",
                                                "www/js/rpg_core.js")):
        raise ToolError("解包后仍找不到 rmmz_core.js / rpg_core.js")
    if not any((final / p).is_file() for p in ("index.html", "www/index.html")):
        raise ToolError("解包后仍找不到 index.html")
    if not any((final / p).is_file() for p in ("data/System.json", "www/data/System.json")):
        raise ToolError("解包后仍找不到 data/System.json")


def strip_runtime(final):
    """Delete Windows runtime files at the top level of the game root only."""
    n, freed = 0, 0
    for p in list(final.iterdir()):
        low = p.name.lower()
        if p.is_symlink():
            continue
        if p.is_file() and (p.suffix.lower() in RUNTIME_EXTS or low in RUNTIME_FILES):
            lp = win_long_path(p)
            freed += os.stat(lp).st_size
            os.unlink(lp)
            n += 1
        elif p.is_dir() and low == "locales":
            # CV-5: Only remove Chromium .pak/.pak.info files; preserve game localization JSON/files
            for child in list(p.iterdir()):
                if child.is_symlink() or not child.is_file():
                    continue
                clow = child.name.lower()
                if clow.endswith(".pak") or clow.endswith(".pak.info"):
                    lp = win_long_path(child)
                    freed += os.stat(lp).st_size
                    os.unlink(lp)
                    n += 1
            try:
                if not any(p.iterdir()):
                    os.rmdir(win_long_path(p))
            except OSError:
                pass
        elif p.is_dir() and low in RUNTIME_DIRS:
            freed += dir_size(p)
            rmtree(p)
            n += 1
    return n, freed


def video_height(v):
    """--video value: 480, 720, "720p" or any height from 144 to 2160 (even)."""
    try:
        h = int(str(v).lower().rstrip("p"))
    except ValueError:
        raise argparse.ArgumentTypeError(f"视频高度应为数字，如 480 或 720：{v}")
    if not 144 <= h <= 2160:
        raise argparse.ArgumentTypeError(f"视频高度应在 144 到 2160 之间：{v}")
    return h - h % 2


def transcode_videos(final, kind, height_max=480):
    ffmpeg, ffprobe = shutil.which("ffmpeg"), shutil.which("ffprobe")
    if not ffmpeg or not ffprobe:
        print("    未找到 ffmpeg/ffprobe，跳过 --video")
        return
    mdir = final / ("www/movies" if kind == "mv" else "movies")
    if kind == "mv" and not mdir.is_dir():
        mdir = final / "movies"
    if not mdir.is_dir():
        return
    for f in sorted(mdir.iterdir()):
        if not f.is_file():
            continue
        # RPG Maker loads movies/*.webm, but some games ship MP4 (H.264) under that name; the
        # browser sniffs the content and plays both. MP4 stays MP4 (H.264 decodes cheaper on the
        # handheld's CPU than VP9), WebM stays WebM.
        with open(win_long_path(f), "rb") as fh:
            head = fh.read(12)
        if head[:4] == b"\x1a\x45\xdf\xa3":
            container = "webm"
        elif head[4:8] == b"ftyp":
            container = "mp4"
        else:
            continue
        pr = subprocess.run(
            [ffprobe, "-v", "error", "-select_streams", "v:0",
             "-show_entries", "stream=height,codec_name,pix_fmt:stream_tags=alpha_mode",
             "-of", "json", str(f)],
            capture_output=True, stdin=subprocess.DEVNULL,
        )
        try:
            probe_data = json.loads(pr.stdout.decode("utf-8", "replace"))
            stream = (probe_data.get("streams") or [{}])[0]
            height = int(stream.get("height") or 0)
            pix_fmt = str(stream.get("pix_fmt") or "").lower()
            tags = stream.get("tags") or {}
            alpha_mode = str(tags.get("alpha_mode") or tags.get("ALPHA_MODE") or "").strip()
        except (ValueError, IndexError, TypeError, AttributeError):
            continue
        if alpha_mode == "1" or pix_fmt.startswith("yuva"):
            print(f"    跳过透明视频（保留 Alpha 通道）: {f.name}")
            continue
        if height <= height_max:
            continue
        tmp = f.with_name(f"{f.stem}.__tmp__{f.suffix}")
        before = os.stat(win_long_path(f)).st_size
        print(f"    转码视频 {f.name} ({height}p) ...")
        if container == "webm":
            enc = ["-c:v", "libvpx-vp9", "-crf", "36", "-b:v", "0", "-row-mt", "1",
                   "-deadline", "good", "-cpu-used", "4", "-c:a", "copy", "-f", "webm"]
        else:
            enc = ["-c:v", "libx264", "-preset", "slow", "-crf", "23", "-pix_fmt", "yuv420p",
                   "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-f", "mp4"]
        r = subprocess.run([ffmpeg, "-y", "-nostdin", "-v", "error", "-i", str(f), "-vf", f"scale=-2:{height_max}",
                            *enc, str(tmp)],
                           capture_output=True, stdin=subprocess.DEVNULL)
        if r.returncode != 0 or not os.path.isfile(win_long_path(tmp)):
            try:
                if os.path.exists(win_long_path(tmp)):
                    os.unlink(win_long_path(tmp))
            except OSError:
                pass
            print(f"    转码失败，保留原文件: {f.name}")
            continue
        after = os.stat(win_long_path(tmp)).st_size
        if after == 0 or after >= before:
            try:
                os.unlink(win_long_path(tmp))
            except OSError:
                pass
            print(f"    转码后体积未减小，保留原文件: {f.name} ({human(before)} -> {human(after)})")
            continue
        os.replace(win_long_path(tmp), win_long_path(f))
        print(f"    {f.name}: {human(before)} -> {human(after)}")


def send_folder(folder, host, size):
    """CV-7: Delegate legacy --send directly to pmz_converter.transfer.push_game."""
    from pmz_converter.transfer import DeviceConfig, TransferError, push_game
    user = "root"
    target_host = str(host or "").strip()
    if "@" in target_host:
        user, target_host = target_host.split("@", 1)
    cfg = DeviceConfig(host=target_host, user=user)
    try:
        res = push_game(cfg, str(folder), conflict="overwrite", refresh_library=True)
    except TransferError as exc:
        raise ToolError(f"发送失败: {exc}") from exc
    print(f"    已推送到 {res['remote_dir']} (刷新库={res['library_refreshed']})")
    return res


# ---------------------------------------------------------------- item processing

def make_id(item_name, entries, title):
    m = DLSITE_RE.search(item_name)
    if not m:
        for e in entries[:500]:
            m = DLSITE_RE.search(e.norm)
            if m:
                break
    if m:
        return m.group(0)
    clean_title = sanitize(title, 40) if title else ""
    if clean_title and clean_title.strip().lower() not in DEFAULT_TITLES:
        return clean_title
    return sanitize(Path(item_name).stem, 40) or clean_title or "game"


def resolve_output_dir(out_root, folder_name, outer_name, used_names=None):
    """CV-10: Disambiguate colliding batch/existing output folder names using archive stem."""
    used = used_names if used_names is not None else set()
    cand = out_root / folder_name
    if not os.path.exists(win_long_path(cand)) and folder_name.lower() not in used:
        used.add(folder_name.lower())
        return cand
    stem = sanitize(Path(outer_name).stem, 40)
    base = f"{folder_name} ({stem})" if stem and stem.lower() != folder_name.lower() else folder_name
    cand = out_root / base
    n = 2
    while os.path.exists(win_long_path(cand)) or cand.name.lower() in used:
        cand = out_root / f"{base} ({n})"
        n += 1
    used.add(cand.name.lower())
    return cand


def reject(item, res, reason, o):
    res.outcome = f"不合格: {reason}"
    if item.is_dir:
        res.where = "文件夹，仅报告"
    elif o.dry_run:
        res.where = f"将移动到 {item.reject}"
    else:
        item.reject.mkdir(parents=True, exist_ok=True)
        dest = unique_dest(item.reject, item.path.name)
        shutil.move(str(item.path), str(dest))
        res.where = f"已移动到 {dest}"
    return res


def process(item, seven, o, used_out_names=None):
    res = Result(item.path.name)
    work = None
    final = None
    created = False
    try:
        if item.is_dir:
            src = FolderSource(item.path)
        else:
            if not seven:
                raise ToolError("未找到 7-Zip（C:\\Program Files\\7-Zip\\7z.exe）")
            src = ArchiveSource(seven, item.path)
        entries = src.entries()
        v = classify(entries)
        outer_name = item.path.name
        id_entries = entries

        if v.kind == "nested":
            names = ", ".join(e.norm for e in v.inner[:3])
            if o.dry_run:
                res.outcome = "嵌套压缩包（未展开）"
                res.where = f"内含: {cut(names, 60)}"
                return res
            work = Work(item.out, make_id(outer_name, entries, ""))
            found = None
            for e in v.inner:
                d = work.new(f"inner{secrets.token_hex(2)}")
                src.extract(d, e.raw)
                ip = (d / e.norm).resolve()
                if d.resolve() not in ip.parents or not ip.is_file():
                    continue
                isrc = ArchiveSource(seven, ip)
                try:
                    ient = isrc.entries()
                except ToolError:
                    continue
                iv = classify(ient)
                if iv.kind in ("mz", "mv", "packed"):
                    found = (isrc, ient, iv)
                    break
            if not found:
                return reject(item, res, "嵌套压缩包内未识别出游戏", o)
            src, entries, v = found
            print(f"    （嵌套压缩包: {src.path.name}）")

        if v.kind == "reject":
            return reject(item, res, v.reason, o)

        # game metadata (packed games only have it after unpacking)
        title, locale, resolution, plugins = "", "", "-", "-"
        if v.kind in ("mz", "mv"):
            lookup = {e.norm.lower(): e for e in entries if not e.is_dir}

            def read_path(rel):
                e = lookup.get(rel.lower())
                return src.read(e) if e else None
            title, locale, resolution, plugins = read_info(read_path, v.kind, v.prefix)
        low_pre = v.prefix.lower()
        res.size = sum(e.size for e in entries if not e.is_dir and e.norm.lower().startswith(low_pre))
        res.title = (title + (f" [{locale}]" if locale else "")) or "-"
        res.res, res.plugins = resolution, plugins
        id_ = make_id(outer_name, id_entries, title)
        st = sanitize(title, 40) if title else ""
        if st and st.strip().lower() in DEFAULT_TITLES:
            st = ""
        folder_name = f"{id_} {st}".strip() if st and st != id_ else id_   # no DLsite code: id is the title
        final = resolve_output_dir(item.out, folder_name, outer_name, used_out_names)
        label = {"mz": "MZ", "mv": "MV", "packed": "待解包(EVB)"}[v.kind]

        if v.kind == "packed" and not evb_available():
            res.outcome = "失败: 缺少 evbunpack"
            res.where = EVB_HELP
            res.failed = not o.dry_run
            return res
        if o.dry_run:
            res.outcome = label
            res.where = f"将输出到 {final}"
            if isinstance(src, FolderSource):
                gdir = str(src.path / v.prefix)
                dry_stats = {}
                if getattr(o, "decrypt", True):
                    dry_stats["decrypt"] = pmz_decrypt_assets(gdir, dry_run=True)
                if getattr(o, "fix_case", True):
                    dry_stats["caseCheck"] = pmz_check_case(gdir, fix=False, dry_run=True)
                if getattr(o, "downscale_images", False):
                    dry_stats["imageScale"] = pmz_scale_images(gdir, max_dim=getattr(o, "max_img_dim", 2048), dry_run=True)
                if getattr(o, "manifest", True):
                    mf = pmz_build_manifest(gdir, dry_stats)
                    res.outcome = f"{label} [{mf['rating']}]"
                    print(f"    [dry-run] rating={mf['rating']} rec={mf['recommended']['runtime']}/{mf['recommended']['renderScale']} missing={len(mf['missingAssets'])}")
            return res

        # extract / copy the game root into its final folder
        os.makedirs(win_long_path(item.out), exist_ok=True)
        if work is None:
            work = Work(item.out, id_)
        if isinstance(src, ArchiveSource):
            print("    解压中 ...")
            ex = work.new("x")
            src.extract(ex)
            game = detect_game({e.norm.lower(): e for e in walk_entries(ex)})
            if not game:
                raise ToolError("解压后找不到游戏根目录")
            root = ex / game[1]
            os.makedirs(win_long_path(final), exist_ok=True)
            created = True
            for child in list(root.iterdir()):
                shutil.move(win_long_path(child), win_long_path(final / child.name))
        else:
            print("    复制中 ...")
            root = src.path / v.prefix
            shutil.copytree(win_long_path(root), win_long_path(final), symlinks=True)
            created = True

        if v.kind == "packed":
            print("    解包 Enigma Virtual Box ...")
            unpack_evb(final, work)

        # re-read info from the final folder (needed for packed games)
        kind = v.kind
        if (final / "js/rmmz_core.js").is_file():
            kind = "mz"
        elif (final / "www/js/rpg_core.js").is_file() or (final / "js/rpg_core.js").is_file():
            kind = "mv"
        if v.kind == "packed":
            title, locale, resolution, plugins = read_info(
                lambda rel: (final / rel).read_bytes() if (final / rel).is_file() else None, kind, "")
            res.title = (title + (f" [{locale}]" if locale else "")) or "-"
            res.res, res.plugins = resolution, plugins
            if title:
                newfinal = item.out / f"{id_} {sanitize(title, 40)}".strip()
                if not newfinal.exists():
                    final.rename(newfinal)
                    final = newfinal

        if not o.keep_runtime:
            n, freed = strip_runtime(final)
            print(f"    已删除 Windows 运行时文件 {n} 项，释放 {human(freed)}")
        if o.video:
            transcode_videos(final, kind, o.video_height)

        import time as _t_mod
        _t0 = _t_mod.monotonic()
        pipe_stats = {}
        if getattr(o, "decrypt", True):
            ds = pmz_decrypt_assets(str(final), dry_run=False)
            pipe_stats["decrypt"] = ds
            if ds["imagesDecrypted"] or ds["audioDecrypted"] or ds["warnings"]:
                print(f"    离线解密: 图 {ds['imagesDecrypted']}/{ds['imagesPending']}, 音 {ds['audioDecrypted']}/{ds['audioPending']}, 告警 {len(ds['warnings'])}")
        if getattr(o, "fix_case", True):
            cc = pmz_check_case(str(final), fix=True, dry_run=False)
            pipe_stats["caseCheck"] = cc
            if cc["caseFixed"] or cc["missing"] or cc["caseConflicts"]:
                print(f"    大小写检查: 修复 {cc['caseFixed']}, 冲突 {len(cc['caseConflicts'])}, 缺失 {len(cc['missing'])}")
        if getattr(o, "downscale_images", False):
            sc = pmz_scale_images(str(final), max_dim=getattr(o, "max_img_dim", 2048), dry_run=False)
            pipe_stats["imageScale"] = sc
            if sc["scaledCount"] or sc["warnings"]:
                print(f"    安全降采样: 缩放 {sc['scaledCount']} 张, 节省 {human(sc['savedBytes'])}")
        pipe_stats["elapsedSec"] = round(_t_mod.monotonic() - _t0, 2)
        if getattr(o, "manifest", True):
            mf = pmz_build_manifest(str(final), pipe_stats)
            pmz_write_manifest(str(final), mf)
            print(f"    体检清单: pocketmz.manifest.json ({mf['rating']}, 建议 {mf['recommended']['runtime']}/{mf['recommended']['renderScale']})")

        res.size = dir_size(final)
        res.outcome = f"已解包({kind.upper()})" if v.kind == "packed" else kind.upper()
        res.where = str(final)
        res.out_dir = final
        created = False  # success: keep the folder
        if o.send:
            send_folder(final, o.send, res.size)
            res.where += f" -> {o.send}"
    except ToolError as e:
        res.outcome = f"失败: {e}"
        res.failed = True
    except Exception as e:  # unexpected
        import traceback
        traceback.print_exc()
        res.outcome = f"失败: 意外错误 {type(e).__name__}: {e}"
        res.failed = True
    finally:
        if created and final is not None and final.exists():
            rmtree(final)           # remove only the half-built folder we created
        if work is not None:
            work.cleanup()
    return res


# ---------------------------------------------------------------- input collection

def is_game_dir(p):
    files = {e.norm.lower(): e for e in walk_entries(p, maxdepth=3)}
    g = detect_game(files)
    return bool(g) and g[1] == ""


def collect(paths, o):
    items = []

    def mk(p, is_dir, base):
        out = Path(o.out) if o.out else base / "_converted"
        rej = Path(o.reject_dir) if o.reject_dir else base / "不满足"
        items.append(Item(p, is_dir, out, rej))

    def skip(child):
        return child.name.casefold() in IGNORED_DIRS

    def expand(folder, base, level):
        try:
            kids = sorted(folder.iterdir(), key=lambda x: x.name.lower())
        except OSError:
            return
        for c in kids:
            if c.is_symlink() or (c.is_dir() and skip(c)):
                continue
            if c.is_file() and c.suffix.lower() in ARCHIVE_EXTS:
                mk(c, False, base)
            elif c.is_dir():
                if is_game_dir(c):
                    mk(c, True, base)
                elif level < 2:
                    expand(c, base, level + 1)

    for raw in paths:
        p = Path(raw).resolve()
        if p.is_file():
            if p.suffix.lower() in ARCHIVE_EXTS:
                mk(p, False, p.parent)
            else:
                print(f"跳过（不支持的文件类型）: {p}")
        elif p.is_dir():
            if is_game_dir(p):
                mk(p, True, p.parent)
            else:
                expand(p, p, 1)
        else:
            print(f"跳过（路径不存在）: {raw}")
    return items


# ---------------------------------------------------------------- main

def print_table(results):
    heads = ["项目", "结果", "标题", "分辨率", "插件", "大小", "输出/去向"]
    widths = [30, 20, 26, 9, 4, 9]
    rows = [[cut(r.name, widths[0]), cut(r.outcome, widths[1]), cut(r.title, widths[2]), r.res,
             r.plugins, human(r.size) if r.size else "-", r.where] for r in results]
    print()
    print("  ".join(pad(h, w) for h, w in zip(heads, widths + [0])))
    print("-" * 100)
    for row in rows:
        print("  ".join(pad(c, w) for c, w in zip(row, widths + [0])))
    for r in results:
        if len(r.outcome) > widths[1]:
            print(f"  [{r.name}] {r.outcome}")


def _run_transfer_cli(argv):
    sub = argv[0]
    ap = argparse.ArgumentParser(prog=f"pocketmz-convert.py {sub}")
    ap.add_argument("--host", default=DEFAULT_HOST, help=f"掌机主机 IP/域名（默认 {DEFAULT_HOST}）")
    ap.add_argument("--port", type=int, default=22, help="SSH 端口（默认 22）")
    ap.add_argument("--user", default="root", help="SSH 用户名（默认 root）")
    ap.add_argument("--key", default="", help="SSH 私钥路径（可选）")
    ap.add_argument("--preset", default="auto", choices=("auto", "bananaos", "rocknix", "custom"), help="固件预设")
    ap.add_argument("--roms-root", default="", help="自定义 roms/rpgmaker 路径")
    ap.add_argument("--saves-root", default="", help="自定义 savestates/rpgmz 路径")
    ap.add_argument("--dry-run", action="store_true", help="仅演练校验，不写盘")
    if sub == "push-game":
        ap.add_argument("game_dir", help="本地 MV/MZ 游戏目录")
        ap.add_argument("--volume", default=None, help="目标卷 ID（如 sd2 / data / storage）")
        ap.add_argument("--conflict", default="abort", choices=("abort", "overwrite", "rename"), help="同名目录策略")
        ap.add_argument("--name", default=None, help="远端目标目录名（默认取源目录名）")
        ap.add_argument("--dest-dir", default=None, help="覆盖远端父目录（仅供测试/自定义路径）")
        ap.add_argument("--refresh-library", action="store_true", help="推送后尝试刷新启动器库（未运行启动器时）")
    elif sub == "pull-save":
        ap.add_argument("game_id", help="游戏目录名")
        ap.add_argument("--out", required=True, help="PC 存档归档输出目录")
        ap.add_argument("--volume", default=None, help="指定卷 ID")
    elif sub == "push-save":
        ap.add_argument("game_id", help="游戏目录名")
        ap.add_argument("local_save_dir", help="本地 save 目录")
        ap.add_argument("--volume", default=None, help="指定卷 ID")
    o = ap.parse_args(argv[1:])

    from pmz_converter.transfer import (
        DeviceConfig, TransferError, list_remote_saves,
        probe_device, pull_save, push_game, push_save,
    )
    cfg = DeviceConfig(
        host=o.host, port=o.port, user=o.user, key_path=o.key,
        preset=o.preset, roms_root=o.roms_root, saves_root=o.saves_root,
    )
    try:
        if sub == "probe":
            info = probe_device(cfg)
            print(f"连接成功: {info['host']} | 固件: {info['firmware']} | 游戏数: {len(info['games'])} | 存档数: {len(info['saves'])}")
            for v in info["volumes"]:
                print(f"  卷 {v['id']} ({v['label']}): {v['roms_dir']} | 可用 {v['free_bytes']/1048576:.1f}/{v['total_bytes']/1048576:.1f} MB | 游戏 {len(v['games'])} | 存档 {len(v['saves'])}")
            if info["running_procs"]:
                print(f"  运行中进程: {len(info['running_procs'])} (启动器={info['launcher_running']}, 游戏={info['game_running']})")
            return 0
        if sub == "list-saves":
            saves = list_remote_saves(cfg)
            if not saves:
                print("未发现远端存档。")
                return 0
            for s in saves:
                print(f"  [{s['volume_id']}] {s['game_id']} | {s['file_count']} 文件 | {s['total_bytes']/1024:.1f} KB | {s['save_dir']}")
            return 0
        if sub == "push-game":
            last_pct = [-1]
            def _prog(p):
                tot = max(p.get("bytes_total", 1), 1)
                pct = int(p.get("bytes_done", 0) * 100 / tot)
                if pct >= last_pct[0] + 10 or p.get("files_done") == p.get("files_total"):
                    last_pct[0] = pct
                    spd = p.get("speed_bps", 0) / 1048576
                    print(f"  进度 {pct}% ({p['files_done']}/{p['files_total']}) {spd:.2f} MB/s  {p['current_file']}")
            res = push_game(
                cfg, o.game_dir, volume=o.volume, conflict=o.conflict,
                target_name=o.name, remote_dest_dir=o.dest_dir,
                dry_run=o.dry_run, refresh_library=o.refresh_library, progress_cb=_prog,
            )
            tag = "[dry-run] " if res["dry_run"] else ""
            print(f"{tag}推送完成: {res['remote_dir']} ({res['engine']}, {res['files_total']} 文件, {res['bytes_total']/1048576:.2f} MB)")
            return 0
        if sub == "pull-save":
            res = pull_save(cfg, o.game_id, o.out, volume=o.volume, dry_run=o.dry_run)
            tag = "[dry-run] " if res["dry_run"] else ""
            if res.get("has_corrupt"):
                bad = res.get("corrupt_files") or []
                print(
                    f"{tag}警告：拉取到的存档包含 {len(bad)} 个损坏槽位（已保存至 {res['local_dir']}，请勿误清卡）：",
                    file=sys.stderr,
                )
                for item in bad:
                    print(f"  - {item.get('path')}: {item.get('reason')}", file=sys.stderr)
                print(f"{tag}已拉取但含损坏槽位: {res['local_dir']} (清单: {res['manifest_path']})")
            else:
                print(f"{tag}拉取完成: {res['local_dir']} (清单: {res['manifest_path']})")
            return 0
        if sub == "push-save":
            res = push_save(cfg, o.game_id, o.local_save_dir, volume=o.volume, dry_run=o.dry_run)
            tag = "[dry-run] " if res["dry_run"] else ""
            print(f"{tag}回推完成: {res['remote_save_dir']} (pre-push 快照: {res['pre_push_backup']}, {res['files_pushed']} 文件)")
            return 0
    except TransferError as exc:
        print(f"错误: {exc}", file=sys.stderr)
        return 1
    return 0


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    if not sys.stdout.isatty():
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if argv and argv[0] in ("probe", "push-game", "list-saves", "pull-save", "push-save"):
        return _run_transfer_cli(argv)
    ap = argparse.ArgumentParser(
        prog="pocketmz-convert.py",
        description="PocketMZ 转换器：整理 RPG Maker MV/MZ 游戏压缩包，可选发送到掌机。")
    ap.add_argument("paths", nargs="*", help="压缩包 (.zip .7z .rar)、游戏文件夹，或包含它们的文件夹")
    ap.add_argument("--out", help="输出目录（默认：输入所在目录\\_converted）")
    ap.add_argument("--reject-dir", help="不合格压缩包的移动目录（默认：输入所在目录\\不满足）")
    ap.add_argument("--dry-run", action="store_true", help="只检查并显示将要做什么，不解压、不移动、不发送")
    ap.add_argument("--video", action="store_true",
                    help="用 ffmpeg 把高于 --video-height 的视频（WebM，或改名为 .webm 的 MP4）转码，宽度按原比例")
    ap.add_argument("--video-height", type=video_height, default=480, metavar="高度",
                    help="视频转码的目标高度：480（默认）、720 或其他数字（144–2160）")
    ap.add_argument("--send", nargs="?", const=DEFAULT_HOST, default=None, metavar="HOST",
                    help=f"转换后通过 ssh 发送到掌机（默认主机 {DEFAULT_HOST}）")
    ap.add_argument("--push-to", dest="push_to", default=None, metavar="HOST",
                    help="转换完成后通过 Phase 3B 流式推送至掌机")
    ap.add_argument("--keep-runtime", action="store_true", help="保留 Windows 运行时文件")
    ap.add_argument("--decrypt", dest="decrypt", action="store_true", default=True, help="离线解密加密图片与音频（默认开启）")
    ap.add_argument("--no-decrypt", dest="decrypt", action="store_false", help="关闭离线解密")
    ap.add_argument("--fix-case", dest="fix_case", action="store_true", default=True, help="检查并修复 Linux 资源文件名大小写（默认开启）")
    ap.add_argument("--no-fix-case", dest="fix_case", action="store_false", help="关闭大小写检查与修复")
    ap.add_argument("--downscale-images", action="store_true", default=False, help="安全降采样白名单内超大图（默认关闭）")
    ap.add_argument("--max-img-dim", type=int, default=2048, metavar="PX", help="安全降采样最大边长（默认 2048）")
    ap.add_argument("--manifest", dest="manifest", action="store_true", default=True, help="生成 pocketmz.manifest.json 体检清单（默认开启）")
    ap.add_argument("--no-manifest", dest="manifest", action="store_false", help="不生成体检清单")
    o = ap.parse_args(argv)
    # "--send <path>" would swallow the path as HOST; give it back
    if o.send and (os.path.exists(o.send) or "\\" in o.send or "/" in o.send):
        o.paths.insert(0, o.send)
        o.send = DEFAULT_HOST
    if not o.paths:
        ap.print_help()
        return 0

    seven = find_7z()
    items = collect(o.paths, o)
    if not items:
        print("没有找到可处理的项目。")
        return 0
    if o.dry_run:
        print("【dry-run】只检查，不会修改任何文件。")
    results = []
    used_out_names = {}
    for i, it in enumerate(items, 1):
        print(f"[{i}/{len(items)}] {it.path.name}")
        used_set = used_out_names.setdefault(str(it.out).lower(), set())
        results.append(process(it, seven, o, used_out_names=used_set))
        print(f"    -> {results[-1].outcome}")
    print_table(results)
    if o.push_to and not o.dry_run:
        from pmz_converter.transfer import DeviceConfig, TransferError, push_game
        cfg = DeviceConfig(host=o.push_to)
        for r in results:
            if not r.failed and getattr(r, "out_dir", None) and os.path.isdir(r.out_dir):
                try:
                    pres = push_game(cfg, r.out_dir, conflict="abort")
                    print(f"[push-to] 已推送: {pres['remote_dir']}")
                except TransferError as exc:
                    print(f"[push-to] 失败 ({r.name}): {exc}", file=sys.stderr)
    return 1 if any(r.failed for r in results) else 0


if __name__ == "__main__":
    sys.exit(main())
