#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
# PocketMZ BananaOS Dual-Screen Launcher (1024x1536 single stacked SDL window).
# Top panel (y=0..767, DSI-2): game details, lazy title preview, or setting description.
# Bottom panel (y=768..1535, DSI-1): scrollable game list / settings with gamepad + GT911 touch.
import ctypes
import faulthandler
try:
    faulthandler.enable()
except Exception:
    pass
try:
    import fcntl
except ImportError:
    fcntl = None
import glob
import json
import math
import os
import queue
import struct
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import zlib

HERE = os.path.dirname(os.path.realpath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import pocketmz_meta as pmz_meta
import pocketmz_scrape as pmz_scrape
RZ = os.environ.get("POCKETMZ_DATA", "/storage/pocketmz")
LIB = sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].startswith("-") else os.path.join(RZ, "launcher", "library")
SELFTEST = "--selftest" in sys.argv[1:]
START_SETTINGS = "--settings" in sys.argv[1:]

WIN_W = 1024
PANEL_H = 768
WIN_H = PANEL_H * 2
TOP_Y = 0
BOT_Y = PANEL_H

sdl2 = None
sdlimg = None
ttf = None
if not SELFTEST:
    sys.path.insert(0, os.path.join(HERE, "vendor"))
    os.environ.setdefault("PYSDL2_DLL_PATH", "/usr/lib:/usr/lib/aarch64-linux-gnu:/usr/local/lib:/lib/aarch64-linux-gnu")
    os.environ["SDL_VIDEO_WAYLAND_WMCLASS"] = "pocketmz-menu"
    import sdl2
    try:
        import sdl2.sdlimage as sdlimg
    except Exception:
        sdlimg = None
    import sdl2.sdlttf as ttf

FONT_CANDIDATES = [
    "/usr/share/banana/rnds/fonts/fusion-pixel-12px-proportional-zh_hans.ttf",
    "/usr/share/fonts/truetype/noto-cjk/NotoSansCJKsc-Regular.otf",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    os.path.join(RZ, "beta/rt/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"),
    "/usr/share/banana/banana/fonts/Inter-Regular.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]

GAMEPAD_DB = os.environ.get("SDL_GAMECONTROLLERCONFIG_FILE") or "/tmp/pmz-gamecontrollerdb.txt"

DEFAULTS = {
    "defaultFps": 30,
    "renderScale": "screen",
    "displayMode": "fit",
    "smooth": False,
    "stopES": False,
    "runtime": "auto",
    "testMode": False,
    "language": "auto",
}

I18N = {
    "zh": {
        "app": "PocketMZ 双屏启动器",
        "lib": "游戏库",
        "all": "全部",
        "fav": "收藏",
        "fav_badge": "收藏",
        "playing": "在玩",
        "completed": "通关",
        "dropped": "搁置",
        "sort_recent": "排序:最近",
        "sort_name": "排序:名称",
        "sort_playtime": "排序:时长",
        "never_played": "未游玩",
        "playtime": "累计",
        "last_played": "最近",
        "empty": "未发现 RPG Maker MV/MZ 游戏\n请将游戏目录放入 TF1/TF2 的 roms/rpgmaker/ 后刷新",
        "no_fav": "暂无符合当前筛选的游戏\n可用 L1/R1 切换分类，或按 Y 快速收藏",
        "global_settings": "全局设置",
        "game_settings": "单游戏设置",
        "confirm": "确认操作",
        "yes": "确认",
        "no": "取消",
        "btn_play": "A 启动",
        "btn_gset": "X 参数",
        "btn_set": "Start 设置",
        "btn_exit": "B 退出",
        "btn_back": "B 返回",
        "btn_toggle": "A / <> 切换",
        "engine": "游戏引擎",
        "storage": "存储位置",
        "saves": "存档 / 自动备份",
        "overrides": "单游戏覆写",
        "none": "跟随全局默认",
        "on": "开启",
        "off": "关闭",
        "auto": "自动",
        "scan_ing": "正在扫描游戏库...",
        "scrape_no_code": "未检测到 RJ/VJ/BJ 编号",
        "scrape_running": "刮削任务正在进行中",
        "scrape_prog": "[刮削 %d/%d · B 取消]",
        "scrape_done": "刮削完成：成功 %d，失败 %d",
        "scrape_cancelled": "已取消刮削（完成 %d）",
        "circle": "社团",
        "release": "发行",
        "code": "编号",
        "tags": "标签",
        "pv_custom": "封面",
        "pv_cover": "封面",
        "pv_sample": "实机",
        "pv_screenshot": "截图",
        "pv_title": "标题",
        "needs_conv": "此游戏尚未解包，请先在电脑用转换器处理",
        "missing_dir": "原游戏目录已不存在",
        "export_ok": "存档已导出",
        "export_fail": "存档导出失败",
        "trim_ok": "缓存清理完成",
        "trim_fail": "缓存清理失败",
        "working_export": "正在导出全部存档...",
        "working_trim": "正在清理运行缓存...",
        "maint_running": "维护任务正在进行中",
        "reset_ok": "已重置设置（存档已保留）",
        "reset_all_ask": "确定重置所有全局默认设置与单游戏覆写吗？\n所有游戏存档与本体文件都会完整保留。",
        "reset_game_ask": "确定重置当前游戏的单独设置吗？\n游戏存档与本体文件都会保留。",
    },
    "en": {
        "app": "PocketMZ Dual-Screen",
        "lib": "Library",
        "all": "All",
        "fav": "Fav",
        "fav_badge": "FAV",
        "playing": "Playing",
        "completed": "Cleared",
        "dropped": "Dropped",
        "sort_recent": "Sort:Recent",
        "sort_name": "Sort:Name",
        "sort_playtime": "Sort:Time",
        "never_played": "Never",
        "playtime": "Time",
        "last_played": "Last",
        "empty": "No RPG Maker MV/MZ games found.\nCopy games to roms/rpgmaker/ on TF1 or TF2.",
        "no_fav": "No games in this filter.\nUse L1/R1 to switch tabs or Y to favorite.",
        "global_settings": "Global Settings",
        "game_settings": "Game Settings",
        "confirm": "Confirm",
        "yes": "Confirm",
        "no": "Cancel",
        "btn_play": "A Play",
        "btn_gset": "X Options",
        "btn_set": "Start Settings",
        "btn_exit": "B Exit",
        "btn_back": "B Back",
        "btn_toggle": "A / <> Change",
        "engine": "Engine",
        "storage": "Storage",
        "saves": "Saves / Backups",
        "overrides": "Game Overrides",
        "none": "Follow global default",
        "on": "On",
        "off": "Off",
        "auto": "Auto",
        "scan_ing": "Scanning games...",
        "scrape_no_code": "No RJ/VJ/BJ code detected",
        "scrape_running": "Scrape already running",
        "scrape_prog": "[Scrape %d/%d · B Cancel]",
        "scrape_done": "Scraped: %d ok, %d failed",
        "scrape_cancelled": "Scrape cancelled (%d done)",
        "circle": "Circle",
        "release": "Date",
        "code": "Code",
        "tags": "Tags",
        "pv_custom": "Cover",
        "pv_cover": "Cover",
        "pv_sample": "Sample",
        "pv_screenshot": "Shot",
        "pv_title": "Title",
        "needs_conv": "Needs conversion on PC before launching",
        "missing_dir": "Game directory is missing",
        "export_ok": "Saves exported",
        "export_fail": "Save export failed",
        "trim_ok": "Cache trimmed",
        "trim_fail": "Cache trim failed",
        "working_export": "Exporting saves...",
        "working_trim": "Trimming cache...",
        "maint_running": "Maintenance task running",
        "reset_ok": "Settings reset (saves kept)",
        "reset_all_ask": "Reset all global & per-game settings?\nAll saves and game files are kept.",
        "reset_game_ask": "Reset settings for this game?\nSaves and game files are kept.",
    },
}


# ---------- JSON & settings helpers ----------
def settings_path():
    return os.path.join(RZ, "settings.json")


def load_settings():
    s = dict(DEFAULTS)
    try:
        with open(settings_path(), "r", encoding="utf-8-sig") as f:
            d = json.load(f)
        if not isinstance(d, dict):
            return s
        if d.get("defaultFps") in (30, 60):
            s["defaultFps"] = d["defaultFps"]
        if d.get("renderScale") in ("screen", "native", "0.75", "auto", "off", "0.6", "0.5"):
            s["renderScale"] = pmz_meta.norm_render_scale(d["renderScale"])
        if d.get("displayMode") in ("fit", "cover", "integer"):
            s["displayMode"] = d["displayMode"]
        if isinstance(d.get("smooth"), bool):
            s["smooth"] = d["smooth"]
        if isinstance(d.get("stopES"), bool):
            s["stopES"] = d["stopES"]
        if d.get("runtime") in ("auto", "beta", "nw"):
            s["runtime"] = d["runtime"]
        if isinstance(d.get("testMode"), bool):
            s["testMode"] = d["testMode"]
        if d.get("language") in ("auto", "zh", "en", "ja"):
            s["language"] = d["language"]
    except Exception:
        pass
    return s


def save_settings(s):
    try:
        os.makedirs(RZ, exist_ok=True)
        tmp = settings_path() + ".tmp.%d" % os.getpid()
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(s, f, indent=2, ensure_ascii=False)
            f.write("\n")
        os.replace(tmp, settings_path())
        return True
    except Exception:
        return False


def pick_lang(cfg=None):
    if isinstance(cfg, dict) and cfg.get("language") in ("zh", "en"):
        return cfg["language"]
    v = (os.environ.get("POCKETMZ_UI_LANG") or os.environ.get("LANG") or "").strip().lower()
    return "en" if v.startswith("en") else "zh"


def has_nw():
    if os.environ.get("PMZ_BANANAOS", "").strip() == "1" or os.path.isfile("/etc/banana/board") or os.path.isdir("/run/banana"):
        return False
    return (
        os.path.isfile(os.path.join(HERE, "rootfs.sqfs"))
        or os.path.isfile(os.path.join(RZ, "rootfs.sqfs"))
        or os.path.isdir(os.path.join(RZ, "rootfs"))
    )


def read_json(path, default=None):
    try:
        with open(path, "r", encoding="utf-8-sig") as f:
            return json.load(f)
    except Exception:
        return default


def write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp.%d" % os.getpid()
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, path)


def game_cfg_path(gid):
    return os.path.join(RZ, "games", gid, "game", "pocketmz.json")


def load_game_cfg(gid):
    return pmz_meta.load_game_config(RZ, gid)


def save_game_cfg(gid, cfg):
    return pmz_meta.save_game_config(RZ, gid, cfg)


def reset_game_settings(gid):
    for rel in ("game/pocketmz.json", "pocketmz.json", "env"):
        try:
            os.unlink(os.path.join(RZ, "games", gid, rel))
        except Exception:
            pass


def reset_all_settings():
    save_settings(dict(DEFAULTS))
    gdir = os.path.join(RZ, "games")
    if os.path.isdir(gdir):
        for name in os.listdir(gdir):
            reset_game_settings(name)


def count_saves_and_backups(gid):
    save_bases = [
        os.environ.get("POCKETMZ_SAVE_BASE", ""),
        "/run/sd2/roms/savestates/rpgmz",
        "/data/roms/savestates/rpgmz",
        "/run/sd2/savestates/rpgmz",
        "/data/saves/rpgmz",
        "/storage/roms/savestates/rpgmz",
    ]
    saves = 0
    backups = 0
    seen_bases = set()
    for sb in save_bases:
        if not sb or not os.path.isdir(sb):
            continue
        rp = os.path.realpath(sb)
        if rp in seen_bases:
            continue
        seen_bases.add(rp)
        sd = os.path.join(sb, gid, "save")
        if os.path.isdir(sd):
            try:
                saves += sum(1 for x in os.listdir(sd) if x.endswith(".rmmzsave") or x.endswith(".rpgsave"))
            except OSError:
                pass
        bd = os.path.join(sb, gid, "save-backups")
        if os.path.isdir(bd):
            try:
                backups += sum(
                    1 for x in os.listdir(bd)
                    if not x.startswith(".") and os.path.isdir(os.path.join(bd, x))
                )
            except OSError:
                pass
    if saves == 0:
        for rel in ("game/save", "game/www/save"):
            sd = os.path.join(RZ, "games", gid, rel)
            if os.path.isdir(sd):
                try:
                    saves += sum(1 for x in os.listdir(sd) if x.endswith(".rmmzsave") or x.endswith(".rpgsave"))
                except OSError:
                    pass
    return saves, backups


def detect_storage_label(gdir):
    if not gdir:
        return "-"
    if gdir.startswith("/run/sd2"):
        return "TF2 (/run/sd2)"
    if gdir.startswith("/data"):
        return "TF1 (/data)"
    return os.path.dirname(gdir)


def detect_game_base(g):
    gdir = g.get("dir") or ""
    if not gdir or not os.path.isdir(gdir):
        return ""
    if os.path.isdir(os.path.join(gdir, "www", "data")):
        return os.path.join(gdir, "www")
    return gdir


def read_system_meta(base):
    if not base:
        return "", False, ""
    sp = os.path.join(base, "data", "System.json")
    if not os.path.isfile(sp):
        return "", False, ""
    try:
        with open(sp, "r", encoding="utf-8-sig") as f:
            sd = json.load(f)
        return (
            str(sd.get("title1Name") or ""),
            bool(sd.get("hasEncryptedImages", False)),
            str(sd.get("encryptionKey") or "").strip(),
        )
    except Exception:
        return "", False, ""


def compute_fit_rect(src_w, src_h, box_x, box_y, box_w, box_h):
    if src_w <= 0 or src_h <= 0 or box_w <= 0 or box_h <= 0:
        return box_x, box_y, 0, 0
    sc = min(float(box_w) / src_w, float(box_h) / src_h)
    dw = max(1, int(round(src_w * sc)))
    dh = max(1, int(round(src_h * sc)))
    dx = box_x + (box_w - dw) // 2
    dy = box_y + (box_h - dh) // 2
    return dx, dy, dw, dh


def decrypt_rpgm_bytes(data, hex_key):
    if not data or len(data) <= 32:
        return data
    if data[:4] != b"RPGM":
        return data
    try:
        kb = bytes.fromhex(hex_key)
    except Exception:
        return data
    if len(kb) < 16:
        return data
    hdr = bytes(data[16 + i] ^ kb[i] for i in range(16))
    return hdr + data[32:]


_IMG_EXTS = (".png", ".rpgmvp", ".png_", ".jpg", ".jpeg")


def resolve_title_image(g):
    base = detect_game_base(g)
    if not base:
        return None, ""
    t1_name, _, enc_key = read_system_meta(base)
    tdir = os.path.join(base, "img", "titles1")
    if os.path.isdir(tdir):
        try:
            entries = sorted(os.listdir(tdir))
        except Exception:
            entries = []
        if t1_name:
            low_map = {fn.lower(): fn for fn in entries}
            t1_low = t1_name.lower()
            for ext in _IMG_EXTS:
                hit = low_map.get(t1_low + ext)
                if hit:
                    return os.path.join(tdir, hit), enc_key
        for fn in entries:
            if fn.lower().endswith(_IMG_EXTS):
                return os.path.join(tdir, fn), enc_key
    idir = os.path.join(base, "icon")
    if os.path.isdir(idir):
        for fn in ("icon.png", "icon.rpgmvp", "icon.png_"):
            ip = os.path.join(idir, fn)
            if os.path.isfile(ip):
                return ip, enc_key
    return None, enc_key


def load_image_bytes_for_game(path, enc_key=""):
    try:
        with open(path, "rb") as f:
            raw = f.read(8 * 1024 * 1024)
    except Exception:
        return None
    low = path.lower()
    if low.endswith((".rpgmvp", ".png_")) or raw[:4] == b"RPGM":
        return decrypt_rpgm_bytes(raw, enc_key)
    return raw


# ---------- Pure-Python PNG decoder (RGB/RGBA/Gray/PLTE+tRNS, non-interlaced & Adam7) ----------
def _paeth(a, b, c):
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    return a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)


def _unfilter_scanlines(raw, w, h, bpp):
    stride = (w * bpp + 7) // 8 if bpp < 8 else w * (bpp // 8)
    fstep = max(1, bpp // 8)
    if len(raw) < h * (stride + 1):
        return None
    recon = bytearray(h * stride)
    prev = bytearray(stride)
    idx = 0
    for y in range(h):
        ft = raw[idx]
        idx += 1
        row = bytearray(raw[idx:idx + stride])
        idx += stride
        if ft == 1:
            for i in range(fstep, stride):
                row[i] = (row[i] + row[i - fstep]) & 0xFF
        elif ft == 2:
            for i in range(stride):
                row[i] = (row[i] + prev[i]) & 0xFF
        elif ft == 3:
            for i in range(stride):
                a = row[i - fstep] if i >= fstep else 0
                row[i] = (row[i] + ((a + prev[i]) >> 1)) & 0xFF
        elif ft == 4:
            for i in range(stride):
                a = row[i - fstep] if i >= fstep else 0
                b = prev[i]
                c = prev[i - fstep] if i >= fstep else 0
                row[i] = (row[i] + _paeth(a, b, c)) & 0xFF
        recon[y * stride:(y + 1) * stride] = row
        prev = row
    return recon, stride


def decode_png_rgba(src, max_dim=2048):
    try:
        if isinstance(src, (bytes, bytearray)):
            data = bytes(src)
        else:
            with open(src, "rb") as f:
                data = f.read(8 * 1024 * 1024)
        if not data.startswith(b"\x89PNG\r\n\x1a\n"):
            return None
        pos = 8
        w = h = bit = ctype = inter = 0
        plte = b""
        trns = b""
        idat = bytearray()
        while pos + 8 <= len(data):
            ln, kind = struct.unpack(">I4s", data[pos:pos + 8])
            pos += 8
            chunk = data[pos:pos + ln]
            pos += ln + 4
            if kind == b"IHDR":
                w, h, bit, ctype, comp, filt, inter = struct.unpack(">IIBBBBB", chunk)
                if comp != 0 or filt != 0 or inter not in (0, 1) or w <= 0 or h <= 0 or w > max_dim or h > max_dim:
                    return None
                if bit != 8 and not (ctype == 3 and bit in (1, 2, 4, 8)):
                    return None
            elif kind == b"PLTE":
                plte = chunk
            elif kind == b"tRNS":
                trns = chunk
            elif kind == b"IDAT":
                idat.extend(chunk)
            elif kind == b"IEND":
                break
        ch_map = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}
        ch = ch_map.get(ctype, 0)
        if ch == 0 or not idat or (ctype == 3 and not plte):
            return None
        raw = zlib.decompress(bytes(idat))
        bpp = bit * ch
        out = bytearray(w * h * 4)

        def write_px(px_idx, row_bytes, col_x):
            o = px_idx * 4
            if ctype == 6:
                out[o:o + 4] = row_bytes[col_x * 4:col_x * 4 + 4]
            elif ctype == 2:
                out[o:o + 3] = row_bytes[col_x * 3:col_x * 3 + 3]
                out[o + 3] = 255
            elif ctype == 0:
                v = row_bytes[col_x]
                out[o:o + 4] = bytes((v, v, v, 255))
            elif ctype == 4:
                v, a = row_bytes[col_x * 2], row_bytes[col_x * 2 + 1]
                out[o:o + 4] = bytes((v, v, v, a))
            elif ctype == 3:
                if bit == 8:
                    pi = row_bytes[col_x]
                else:
                    ppb = 8 // bit
                    mask = (1 << bit) - 1
                    shift = (ppb - 1 - (col_x % ppb)) * bit
                    pi = (row_bytes[col_x // ppb] >> shift) & mask
                po = pi * 3
                if po + 3 <= len(plte):
                    out[o:o + 3] = plte[po:po + 3]
                    out[o + 3] = trns[pi] if pi < len(trns) else 255

        if inter == 0:
            res = _unfilter_scanlines(raw, w, h, bpp)
            if not res:
                return None
            recon, stride = res
            for y in range(h):
                rb = recon[y * stride:(y + 1) * stride]
                base_px = y * w
                for x in range(w):
                    write_px(base_px + x, rb, x)
        else:
            passes = [(0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)]
            off = 0
            for x0, y0, xs, ys in passes:
                pw = (w - x0 + xs - 1) // xs if w > x0 else 0
                ph = (h - y0 + ys - 1) // ys if h > y0 else 0
                if pw <= 0 or ph <= 0:
                    continue
                pstride = (pw * bpp + 7) // 8 if bpp < 8 else pw * (bpp // 8)
                need = ph * (pstride + 1)
                res = _unfilter_scanlines(raw[off:off + need], pw, ph, bpp)
                if not res:
                    return None
                recon, _ = res
                off += need
                for py in range(ph):
                    rb = recon[py * pstride:(py + 1) * pstride]
                    dy = y0 + py * ys
                    for px in range(pw):
                        write_px(dy * w + (x0 + px * xs), rb, px)
        return w, h, bytes(out)
    except Exception:
        return None


# ---------- Non-blocking GT911 evdev touchscreen reader (0..1023 x 0..767) ----------
EV_SYN, EV_ABS, SYN_REPORT = 0x00, 0x03, 0x00
ABS_MT_SLOT, ABS_MT_POSITION_X, ABS_MT_POSITION_Y, ABS_MT_TRACKING_ID = 0x2F, 0x35, 0x36, 0x39
INPUT_EV_FMT = "llHHi"
INPUT_EV_SZ = struct.calcsize(INPUT_EV_FMT)


class EvdevTouch:
    def __init__(self, out_w=WIN_W, out_h=PANEL_H):
        self.fd = -1
        self.out_w = out_w
        self.out_h = out_h
        self.min_x, self.max_x = 0, out_w - 1
        self.min_y, self.max_y = 0, out_h - 1
        self.cur_slot = 0
        self.slots = [{"active": False, "x": 0, "y": 0} for _ in range(8)]
        self.prev_down = False
        self.prev_x = 0
        self.prev_y = 0
        self._open()

    def _ior(self, t, nr, sz):
        return (2 << 30) | (sz << 16) | (ord(t) << 8) | nr

    def _open(self):
        for p in sorted(glob.glob("/dev/input/event*")):
            fd = -1
            try:
                fd = os.open(p, os.O_RDONLY | os.O_NONBLOCK)
                nb = bytearray(128)
                fcntl.ioctl(fd, self._ior("E", 0x06, 128), nb)
                nm = nb.split(b"\x00", 1)[0].decode("utf-8", "replace").lower()
                if "touchscreen" not in nm and "goodix" not in nm:
                    os.close(fd)
                    continue
                ab = bytearray(8)
                fcntl.ioctl(fd, self._ior("E", 0x20 + EV_ABS, 8), ab)
                mask = int.from_bytes(ab, "little")
                if not ((mask >> ABS_MT_POSITION_X) & 1) or not ((mask >> ABS_MT_POSITION_Y) & 1):
                    os.close(fd)
                    continue
                ax = bytearray(24)
                fcntl.ioctl(fd, self._ior("E", 0x40 + ABS_MT_POSITION_X, 24), ax)
                _, x0, x1, _, _, _ = struct.unpack("6i", ax)
                if x1 > x0:
                    self.min_x, self.max_x = x0, x1
                ay = bytearray(24)
                fcntl.ioctl(fd, self._ior("E", 0x40 + ABS_MT_POSITION_Y, 24), ay)
                _, y0, y1, _, _, _ = struct.unpack("6i", ay)
                if y1 > y0:
                    self.min_y, self.max_y = y0, y1
                self.fd = fd
                return
            except Exception:
                if fd >= 0:
                    try:
                        os.close(fd)
                    except Exception:
                        pass

    def _norm(self, val, mn, mx, out):
        span = mx - mn + 1
        if span <= 1:
            return 0
        r = ((val - mn) * out) // span
        return max(0, min(out - 1, r))

    def poll(self):
        if self.fd < 0:
            return []
        events = []
        while True:
            try:
                buf = os.read(self.fd, INPUT_EV_SZ * 64)
            except BlockingIOError:
                break
            except Exception:
                self.close()
                break
            if not buf:
                break
            for off in range(0, len(buf) - INPUT_EV_SZ + 1, INPUT_EV_SZ):
                _, _, et, code, val = struct.unpack_from(INPUT_EV_FMT, buf, off)
                if et == EV_ABS:
                    if code == ABS_MT_SLOT:
                        self.cur_slot = val if 0 <= val < 8 else 0
                    elif code == ABS_MT_TRACKING_ID:
                        self.slots[self.cur_slot]["active"] = val >= 0
                    elif code == ABS_MT_POSITION_X:
                        self.slots[self.cur_slot]["x"] = self._norm(val, self.min_x, self.max_x, self.out_w)
                    elif code == ABS_MT_POSITION_Y:
                        self.slots[self.cur_slot]["y"] = self._norm(val, self.min_y, self.max_y, self.out_h)
                elif et == EV_SYN and code == SYN_REPORT:
                    act = next((s for s in self.slots if s["active"]), None)
                    if act and not self.prev_down:
                        self.prev_down = True
                        self.prev_x, self.prev_y = act["x"], act["y"]
                        events.append(("down", self.prev_x, self.prev_y))
                    elif act and self.prev_down:
                        if act["x"] != self.prev_x or act["y"] != self.prev_y:
                            self.prev_x, self.prev_y = act["x"], act["y"]
                            events.append(("move", self.prev_x, self.prev_y))
                    elif not act and self.prev_down:
                        self.prev_down = False
                        events.append(("up", self.prev_x, self.prev_y))
        return events

    def close(self):
        if self.fd >= 0:
            try:
                os.close(self.fd)
            except Exception:
                pass
            self.fd = -1


# ---------- Setting definitions (Global & Per-Game) ----------
GLOBAL_ITEMS = [
    ("defaultFps", "默认帧率", "Default FPS", [30, 60],
     "游戏默认目标帧率（30 或 60 FPS）。多数 RPG Maker 游戏 30 FPS 更省电且稳定，动作类或追求顺滑可选 60 FPS。",
     "Target frame rate (30 or 60 FPS). 30 is cooler/smoother on heavy maps."),
    ("displayMode", "画面显示", "Display Mode", ["fit", "cover", "integer"],
     "fit：保持原始比例居中显示；cover：拉伸铺满屏幕；integer：整数倍像素对齐（最锐利但可能有黑边）。",
     "fit: keep aspect ratio; cover: fill screen; integer: sharp integer scaling."),
    ("renderScale", "渲染缩放", "Render Scale", ["screen", "native", "0.75"],
     "screen：屏幕直绘；native：游戏原生 1:1 离屏渲染（推荐）；0.75：75% 均衡缩放。",
     "screen: screen direct; native: 1:1 offscreen (recommended); 0.75: balanced."),
    ("smooth", "平滑过滤", "Bilinear Filter", [False, True],
     "开启双线性过滤使像素边缘更柔和；关闭则保留清晰的像素锐利感。",
     "Enable bilinear smoothing; off keeps crisp pixels."),
    ("runtime", "默认运行时", "Default Runtime", ["auto", "beta", "nw"],
     "auto 优先使用高速 β 原生运行时；若个别特殊插件不兼容，可改为 nw 回退浏览器内核。",
     "auto prefers fast beta native runtime; nw falls back to NW.js."),
    ("language", "界面语言", "Language", ["auto", "zh", "en"],
     "切换启动器界面语言（跟随系统 / 简体中文 / English）。",
     "Switch launcher interface language."),
    ("act_export", "导出全部存档", "Export All Saves", None,
     "将当前所有游戏的存档打包导出到存储目录，方便备份或迁移到电脑。",
     "Export all game saves to the storage folder."),
    ("act_trim", "清理运行缓存", "Trim Cache", None,
     "清理临时解压与纹理缓存以释放空间，绝不会删除任何游戏存档。",
     "Clean temporary caches to free disk space. Never touches saves."),
    ("act_scrape_all", "补全缺失封面与信息", "Scrape Missing Covers", None,
     "后台联网刮削带 RJ/VJ/BJ 编号且缺失封面/元数据的游戏，可按 B 取消。",
     "Fetch missing covers & metadata for RJ/VJ/BJ games in background."),
    ("act_reset_all", "重置所有设置", "Reset All Settings", None,
     "恢复全部全局默认设置并清除所有单游戏覆写。游戏本体与存档会完整保留。",
     "Reset global and per-game settings. Saves are preserved."),
]

GAME_ITEMS = [
    ("fav", "收藏此游戏", "Favorite Game", [False, True],
     "加入收藏后，可在下屏顶部的 [收藏] 标签页快速找到该游戏。",
     "Pin this game in the Favorites tab."),
    ("status", "游玩状态", "Play Status", ["", "playing", "completed", "dropped"],
     "标记当前游玩进度（无 / 在玩 / 通关 / 搁置），可按状态筛选。",
     "Tag progress (none / playing / completed / dropped)."),
    ("runtime", "单游戏核心", "Game Runtime", ["default", "auto", "beta", "nw"],
     "仅针对当前游戏覆写运行核心；选 default 则跟随全局默认。",
     "Override runtime core (default / auto / beta / nw)."),
    ("renderScale", "单游戏渲染缩放", "Game Render Scale", ["default", "screen", "native", "0.75"],
     "仅针对当前游戏覆写渲染缩放（screen 直绘 / native 原生 1:1 / 0.75 均衡）。",
     "Override render scale (screen / native / 0.75)."),
    ("displayMode", "单游戏画面显示", "Game Display Mode", ["default", "fit", "cover", "integer"],
     "仅针对当前游戏覆写画面缩放模式，选 default 则跟随全局默认。",
     "Override display mode for this game only."),
    ("smooth", "单游戏平滑过滤", "Game Bilinear", ["default", False, True],
     "仅针对当前游戏覆写画面过滤方式。",
     "Override bilinear filter for this game only."),
    ("shader", "画面滤镜", "Post Shader", ["default", "off", "sharp", "lcd", "crt", "cas"],
     "为当前游戏启用轻量 GLES 后处理滤镜（sharp 像素锐化 / lcd 掌机点阵 / crt / cas 细节增强）。",
     "Apply GLES post-processing shader to this game."),
    ("act_scrape_one", "刮削封面与信息", "Scrape Cover & Info", None,
     "联网抓取当前游戏的 DLsite 封面、社团与标签信息（需目录/标题含 RJ/VJ/BJ 编号）。",
     "Fetch DLsite cover, circle and tags for this game."),
    ("act_reset_game", "重置本游戏设置", "Reset Game Settings", None,
     "清除当前游戏的全部覆写设置（恢复跟随全局），游戏存档与游玩时长完整保留。",
     "Reset overrides for this game. Saves & playtime are kept."),
]


# ---------- Dual-Screen SDL2 Launcher UI ----------
COL_BG = (16, 19, 25)
COL_CARD = (25, 30, 39)
COL_CARD2 = (32, 39, 51)
COL_BORDER = (52, 62, 80)
COL_GOLD = (242, 189, 56)
COL_GOLD_TEXT = (18, 20, 24)
COL_FAV_BAR = (245, 185, 66)
COL_FAV_BG = (58, 43, 18)
COL_TEXT = (232, 238, 247)
COL_MUTED = (142, 155, 176)
COL_ACCENT = (86, 156, 255)


class DualLauncher:
    def __init__(self):
        self.cfg = load_settings()
        self.lang = pick_lang(self.cfg)
        self.T = I18N[self.lang]
        self.meta_path = os.path.join(LIB, "library-meta.json")
        self.meta = pmz_meta.load_meta(self.meta_path, os.path.join(LIB, "state.json"))
        self.scrape = pmz_scrape.load_scrape(LIB)
        self.scrape_q = queue.Queue()
        self.scrape_thread = None
        self.scrape_cancel = threading.Event()
        self.scrape_status = ""
        self.maint_q = queue.Queue()
        self.maint_thread = None
        self.maint_status = ""
        self.sort_key = (self.meta.get("prefs") or {}).get("sort") or "recent"
        self.games = []
        self.lib_mtime = 0
        self.tabs = self._build_tabs()
        self.tab_idx = 0
        self.sel_idx = 0
        self.scroll_y = 0.0
        self.screen = "settings" if START_SETTINGS else "list"  # list | settings | gset | confirm
        self.set_idx = 0
        self.gset_idx = 0
        self.gset_gid = None
        self.confirm_msg = ""
        self.confirm_cb = None
        self.confirm_yes = False
        self.confirm_prev_screen = "settings"
        self.toast_msg = ""
        self.toast_until = 0.0
        self.running = True
        self.dirty = True
        self.win = None
        self.ren = None
        self._sdl_inited = False
        self._ttf_inited = False
        self._img_inited = False
        self._cleaned = False
        self.title_tex_cache = {}
        self.preview_gid = ""
        self.preview_list = []
        self.preview_idx = 0
        self.preview_next_at = 0.0
        self.trig_l_down = False
        self.trig_r_down = False
        self.text_cache = {}
        self.font_path = next((p for p in FONT_CANDIDATES if os.path.exists(p)), None)
        self.fonts = {}
        self.touch = EvdevTouch(WIN_W, PANEL_H)
        self.pad_down = set()
        self.back_combo_used = False
        self.controllers = {}
        self._pending_shot = None
        self.drag_active = False
        self.drag_moved = 0.0
        self.drag_start_y = 0
        self.drag_last_y = 0
        self.down_at = 0.0
        self.last_tap_idx = -1
        self.last_tap_at = 0.0

        try:
            self._init_sdl()
            self.reload_library(force=True)
        except Exception:
            self._cleanup()
            raise

    def _active_global_items(self):
        if has_nw():
            return GLOBAL_ITEMS
        out = []
        for it in GLOBAL_ITEMS:
            if it[0] == "runtime":
                out.append((it[0], it[1], it[2], ["beta"], it[4], it[5]))
            else:
                out.append(it)
        return out

    def _active_game_items(self):
        if has_nw():
            return GAME_ITEMS
        out = []
        for it in GAME_ITEMS:
            if it[0] == "runtime":
                out.append((it[0], it[1], it[2], ["default", "beta"], it[4], it[5]))
            else:
                out.append(it)
        return out

    def _open_controller(self, dev_idx):
        try:
            if not sdl2.SDL_IsGameController(dev_idx):
                return
            c = sdl2.SDL_GameControllerOpen(dev_idx)
            if not c:
                return
            joy = sdl2.SDL_GameControllerGetJoystick(c)
            iid = sdl2.SDL_JoystickInstanceID(joy) if joy else dev_idx
            self.controllers[iid] = c
        except Exception:
            pass

    def _close_controller(self, iid):
        c = self.controllers.pop(iid, None)
        if c:
            try:
                sdl2.SDL_GameControllerClose(c)
            except Exception:
                pass

    def _stop_scrape(self, timeout=0.3):
        self.scrape_cancel.set()
        t = self.scrape_thread
        if t and t.is_alive():
            t.join(timeout)

    def _cleanup(self):
        if self._cleaned:
            return
        self._cleaned = True
        self._stop_scrape(0.3)
        try:
            if self.touch:
                self.touch.close()
        except Exception:
            pass
        for tx, _, _ in list(self.text_cache.values()):
            if tx:
                sdl2.SDL_DestroyTexture(tx)
        self.text_cache.clear()
        for v in list(self.title_tex_cache.values()):
            if v and v[0]:
                sdl2.SDL_DestroyTexture(v[0])
        self.title_tex_cache.clear()
        for f in list(self.fonts.values()):
            if f:
                ttf.TTF_CloseFont(f)
        self.fonts.clear()
        for iid in list(self.controllers.keys()):
            self._close_controller(iid)
        if self.ren:
            sdl2.SDL_DestroyRenderer(self.ren)
            self.ren = None
        if self.win:
            sdl2.SDL_DestroyWindow(self.win)
            self.win = None
        if self._img_inited and sdlimg:
            try:
                sdlimg.IMG_Quit()
            except Exception:
                pass
            self._img_inited = False
        if self._ttf_inited and ttf:
            try:
                ttf.TTF_Quit()
            except Exception:
                pass
            self._ttf_inited = False
        if self._sdl_inited and sdl2:
            try:
                sdl2.SDL_Quit()
            except Exception:
                pass
            self._sdl_inited = False

    def _init_sdl(self):
        os.environ.setdefault("SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS", "1")
        os.environ.setdefault("SDL_TOUCH_MOUSE_EVENTS", "0")
        os.environ.setdefault("SDL_MOUSE_TOUCH_EVENTS", "0")
        sdl2.SDL_SetHint(b"SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS", b"1")
        sdl2.SDL_SetHint(b"SDL_TOUCH_MOUSE_EVENTS", b"0")
        sdl2.SDL_SetHint(b"SDL_MOUSE_TOUCH_EVENTS", b"0")
        sdl2.SDL_Init(sdl2.SDL_INIT_VIDEO | sdl2.SDL_INIT_GAMECONTROLLER | sdl2.SDL_INIT_EVENTS)
        self._sdl_inited = True
        ttf.TTF_Init()
        self._ttf_inited = True
        if sdlimg:
            try:
                sdlimg.IMG_Init(sdlimg.IMG_INIT_PNG | sdlimg.IMG_INIT_JPG)
                self._img_inited = True
            except Exception:
                pass
        if os.path.exists(GAMEPAD_DB):
            sdl2.SDL_GameControllerAddMappingsFromFile(GAMEPAD_DB.encode("utf-8"))
        self.win = sdl2.SDL_CreateWindow(
            b"PocketMZ DS", 0, 0, WIN_W, WIN_H, sdl2.SDL_WINDOW_SHOWN
        )
        self.ren = sdl2.SDL_CreateRenderer(
            self.win, -1, sdl2.SDL_RENDERER_ACCELERATED | sdl2.SDL_RENDERER_PRESENTVSYNC
        )
        if not self.ren:
            self.ren = sdl2.SDL_CreateRenderer(self.win, -1, sdl2.SDL_RENDERER_SOFTWARE)
        sdl2.SDL_SetRenderDrawBlendMode(self.ren, sdl2.SDL_BLENDMODE_BLEND)
        for i in range(sdl2.SDL_NumJoysticks()):
            self._open_controller(i)

    def _font(self, size):
        if size not in self.fonts and self.font_path:
            self.fonts[size] = ttf.TTF_OpenFont(self.font_path.encode("utf-8"), size)
        return self.fonts.get(size)

    def _col(self, c, a=255):
        sdl2.SDL_SetRenderDrawColor(self.ren, c[0], c[1], c[2], a)

    def _fill(self, x, y, w, h, c, a=255):
        self._col(c, a)
        r = sdl2.SDL_Rect(int(x), int(y), int(w), int(h))
        sdl2.SDL_RenderFillRect(self.ren, ctypes.byref(r))

    def _box(self, x, y, w, h, c, a=255):
        self._col(c, a)
        r = sdl2.SDL_Rect(int(x), int(y), int(w), int(h))
        sdl2.SDL_RenderDrawRect(self.ren, ctypes.byref(r))

    def _text(self, txt, x, y, size=22, color=COL_TEXT, align="left", max_w=0):
        f = self._font(size)
        if not f or not txt:
            return
        key = (txt, size, color)
        entry = self.text_cache.get(key)
        if not entry:
            if len(self.text_cache) > 400:
                for k, (tx, _, _) in list(self.text_cache.items())[:100]:
                    sdl2.SDL_DestroyTexture(tx)
                    del self.text_cache[k]
            sc = sdl2.SDL_Color(color[0], color[1], color[2], 255)
            surf = ttf.TTF_RenderUTF8_Blended(f, txt.encode("utf-8", "replace"), sc)
            if not surf:
                return
            tx = sdl2.SDL_CreateTextureFromSurface(self.ren, surf)
            tw, th = surf.contents.w, surf.contents.h
            sdl2.SDL_FreeSurface(surf)
            if not tx:
                return
            entry = (tx, tw, th)
            self.text_cache[key] = entry
        tx, tw, th = entry
        dw = min(tw, max_w) if max_w > 0 else tw
        dx = x if align == "left" else (x - dw // 2 if align == "center" else x - dw)
        src = sdl2.SDL_Rect(0, 0, dw, th)
        dst = sdl2.SDL_Rect(int(dx), int(y), int(dw), int(th))
        sdl2.SDL_RenderCopy(self.ren, tx, ctypes.byref(src), ctypes.byref(dst))

    def _wrap_text(self, txt, x, y, max_w, size=22, color=COL_TEXT, lh=30):
        cur_y = y
        for para in str(txt).split("\n"):
            line = ""
            for ch in para:
                if len((line + ch).encode("utf-8")) * (size * 0.48) > max_w and line:
                    self._text(line, x, cur_y, size, color)
                    cur_y += lh
                    line = ch
                else:
                    line += ch
            if line:
                self._text(line, x, cur_y, size, color)
                cur_y += lh

    def _build_tabs(self):
        return [
            ("all", self.T["all"]),
            ("fav", self.T["fav"]),
            ("playing", self.T["playing"]),
            ("completed", self.T["completed"]),
            ("mv", "MV"),
            ("mz", "MZ"),
        ]

    def _find_game_by_id(self, gid):
        if not gid:
            return None
        for g in self.games:
            if g.get("id") == gid:
                return g
        return None

    def _clamp_selection(self, target_gid=None):
        gs = self.current_games()
        if not gs:
            self.sel_idx = 0
            self.scroll_y = 0.0
            return
        if target_gid:
            at = next((i for i, x in enumerate(gs) if x.get("id") == target_gid), -1)
            if at >= 0:
                self.sel_idx = at
                self._ensure_visible()
                return
        self.sel_idx = max(0, min(len(gs) - 1, self.sel_idx))
        self._ensure_visible()

    def reload_library(self, force=False):
        lp = os.path.join(LIB, "library.json")
        if not os.path.exists(lp):
            return
        try:
            mt = os.stat(lp).st_mtime
        except OSError:
            return
        if not force and mt == self.lib_mtime:
            return
        d = read_json(lp, None)
        gs = d.get("games") if isinstance(d, dict) else None
        if isinstance(gs, list):
            self.lib_mtime = mt
            self.meta = pmz_meta.load_meta(self.meta_path, os.path.join(LIB, "state.json"))
            self.games = gs
            self.tabs = self._build_tabs()
            if self.tab_idx >= len(self.tabs):
                self.tab_idx = 0
            self._clamp_selection()
            self.dirty = True

    def current_games(self):
        tk = self.tabs[self.tab_idx][0]
        return pmz_meta.filter_and_sort_games(self.games, self.meta, filter_key=tk, sort_key=self.sort_key, fav_first=True)

    def _cycle_sort(self):
        cur = self.sort_key if self.sort_key in pmz_meta.SORT_VALUES else "recent"
        nxt = pmz_meta.SORT_VALUES[(pmz_meta.SORT_VALUES.index(cur) + 1) % len(pmz_meta.SORT_VALUES)]
        self.sort_key = nxt
        self.sel_idx = 0
        self.scroll_y = 0.0
        self.meta = pmz_meta.save_meta_prefs(self.meta_path, sort=nxt)
        self.set_toast(self.T["sort_" + nxt], 1.6)
        self.dirty = True

    def _toggle_fav_selected(self):
        gs = self.current_games()
        if not gs or self.sel_idx >= len(gs):
            return
        gid = gs[self.sel_idx]["id"]
        cur = pmz_meta.get_entry(self.meta, gid).get("favorite", False)
        self.meta = pmz_meta.update_game_meta(self.meta_path, gid, favorite=not cur)
        self._clamp_selection()
        self.dirty = True

    def set_toast(self, msg, sec=2.2):
        self.toast_msg = msg
        self.toast_until = time.monotonic() + sec
        self.dirty = True

    def _update_preview_list(self, g):
        gid = g.get("id", "")
        if gid == self.preview_gid:
            return
        self.preview_gid = gid
        scr_ent = (self.scrape.get("games") or {}).get(gid)
        self.preview_list = pmz_scrape.resolve_preview_images(LIB, g, scr_ent)
        self.preview_idx = 0
        self.preview_next_at = time.monotonic() + 3.5

    def _step_preview(self, delta):
        if len(self.preview_list) < 2:
            return
        self.preview_idx = (self.preview_idx + delta) % len(self.preview_list)
        self.preview_next_at = time.monotonic() + 3.5
        self.dirty = True

    def _load_tex_by_path(self, img_path):
        if img_path in self.title_tex_cache:
            val = self.title_tex_cache.pop(img_path)
            self.title_tex_cache[img_path] = val
            return val
        if len(self.title_tex_cache) >= 16:
            old_k = next(iter(self.title_tex_cache))
            old_v = self.title_tex_cache.pop(old_k)
            if old_v:
                sdl2.SDL_DestroyTexture(old_v[0])
        self.title_tex_cache[img_path] = None
        try:
            with open(img_path, "rb") as f:
                img_bytes = f.read()
        except OSError:
            return None
        if not img_bytes:
            return None
        surf = None
        if sdlimg:
            try:
                rw = sdl2.SDL_RWFromConstMem(ctypes.c_char_p(img_bytes), len(img_bytes))
                if rw:
                    surf = sdlimg.IMG_Load_RW(rw, 1)
            except Exception:
                surf = None
        if not surf:
            dec = decode_png_rgba(img_bytes)
            if not dec:
                return None
            w, h, rgba = dec
            surf = sdl2.SDL_CreateRGBSurfaceWithFormatFrom(
                ctypes.c_char_p(rgba), w, h, 32, w * 4, sdl2.SDL_PIXELFORMAT_RGBA32
            )
            if not surf:
                return None
            tx = sdl2.SDL_CreateTextureFromSurface(self.ren, surf)
            sdl2.SDL_FreeSurface(surf)
            if not tx:
                return None
            self.title_tex_cache[img_path] = (tx, w, h)
            return self.title_tex_cache[img_path]
        w, h = surf.contents.w, surf.contents.h
        tx = sdl2.SDL_CreateTextureFromSurface(self.ren, surf)
        sdl2.SDL_FreeSurface(surf)
        if not tx:
            return None
        self.title_tex_cache[img_path] = (tx, w, h)
        return self.title_tex_cache[img_path]

    def _title_tex(self, g):
        self._update_preview_list(g)
        if self.preview_list:
            idx = self.preview_idx % len(self.preview_list)
            p, _ = self.preview_list[idx]
            return self._load_tex_by_path(p)
        gid = g.get("id")
        cache_key = "fallback:" + str(gid)
        if cache_key in self.title_tex_cache:
            val = self.title_tex_cache.pop(cache_key)
            self.title_tex_cache[cache_key] = val
            return val
        if len(self.title_tex_cache) >= 16:
            old_k = next(iter(self.title_tex_cache))
            old_v = self.title_tex_cache.pop(old_k)
            if old_v:
                sdl2.SDL_DestroyTexture(old_v[0])
        self.title_tex_cache[cache_key] = None
        p, enc_key = resolve_title_image(g)
        if not p:
            return None
        img_bytes = load_image_bytes_for_game(p, enc_key)
        if not img_bytes:
            return None
        surf = None
        if sdlimg:
            try:
                rw = sdl2.SDL_RWFromConstMem(ctypes.c_char_p(img_bytes), len(img_bytes))
                if rw:
                    surf = sdlimg.IMG_Load_RW(rw, 1)
            except Exception:
                surf = None
        if not surf:
            dec = decode_png_rgba(img_bytes)
            if not dec:
                return None
            w, h, rgba = dec
            surf = sdl2.SDL_CreateRGBSurfaceWithFormatFrom(
                ctypes.c_char_p(rgba), w, h, 32, w * 4, sdl2.SDL_PIXELFORMAT_RGBA32
            )
            if not surf:
                return None
            tx = sdl2.SDL_CreateTextureFromSurface(self.ren, surf)
            sdl2.SDL_FreeSurface(surf)
            if not tx:
                return None
            self.title_tex_cache[cache_key] = (tx, w, h)
            return self.title_tex_cache[cache_key]
        w, h = surf.contents.w, surf.contents.h
        tx = sdl2.SDL_CreateTextureFromSurface(self.ren, surf)
        sdl2.SDL_FreeSurface(surf)
        if not tx:
            return None
        self.title_tex_cache[cache_key] = (tx, w, h)
        return self.title_tex_cache[cache_key]

    def _fmt_val(self, val):
        if val is True:
            return self.T["on"]
        if val is False:
            return self.T["off"]
        if val == "auto":
            return self.T["auto"]
        if val == "":
            return self.T["off"]
        if val in ("playing", "completed", "dropped"):
            return self.T[val]
        return str(val)

    def _get_setting_val(self, key, gid=None):
        if gid:
            if key == "fav":
                return pmz_meta.get_entry(self.meta, gid).get("favorite", False)
            if key == "status":
                return pmz_meta.get_entry(self.meta, gid).get("status", "")
            gcfg = load_game_cfg(gid)
            v = gcfg.get(key, "default")
            if key == "renderScale" and v != "default":
                return pmz_meta.norm_render_scale(v, allow_default=True)
            return v
        return self.cfg.get(key)

    def _start_maint(self, subcmd, status_msg, ok_msg, fail_msg):
        if self.maint_thread and self.maint_thread.is_alive():
            self.set_toast(self.T["maint_running"])
            return
        self.maint_status = status_msg
        self.dirty = True

        def worker():
            try:
                res = subprocess.run(
                    ["bash", os.path.join(HERE, "pocketmz-maint.sh"), subcmd],
                    check=False, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                )
                ok = (res.returncode == 0)
            except Exception:
                ok = False
            self.maint_q.put(("done", ok, ok_msg, fail_msg))

        self.maint_thread = threading.Thread(target=worker, daemon=True)
        self.maint_thread.start()

    def _poll_maint(self):
        changed = False
        while True:
            try:
                msg = self.maint_q.get_nowait()
            except queue.Empty:
                break
            if msg[0] == "done":
                _, ok, ok_msg, fail_msg = msg
                self.maint_status = ""
                self.set_toast(ok_msg if ok else fail_msg)
                changed = True
        if changed:
            self.dirty = True

    def _cycle_setting(self, items, idx, delta, gid=None):
        key, _, _, opts, _, _ = items[idx]
        if opts is None:
            if key == "act_export":
                self._start_maint("export-saves", self.T["working_export"], self.T["export_ok"], self.T["export_fail"])
            elif key == "act_trim":
                self._start_maint("clean-copies", self.T["working_trim"], self.T["trim_ok"], self.T["trim_fail"])
            elif key == "act_scrape_all":
                self._start_scrape(self.games, force=False)
            elif key == "act_scrape_one" and gid:
                g = self._find_game_by_id(gid)
                if g:
                    if not pmz_scrape.extract_work_code(g):
                        self.set_toast(self.T["scrape_no_code"])
                    else:
                        self._start_scrape([g], force=True)
            elif key == "act_reset_all":
                self.confirm_prev_screen = self.screen
                self.confirm_msg = self.T["reset_all_ask"]
                self.confirm_yes = False
                self.confirm_cb = lambda: (reset_all_settings(), setattr(self, "cfg", load_settings()), self.set_toast(self.T["reset_ok"]))
                self.screen = "confirm"
            elif key == "act_reset_game" and gid:
                self.confirm_prev_screen = self.screen
                self.confirm_msg = self.T["reset_game_ask"]
                self.confirm_yes = False
                self.confirm_cb = lambda: (reset_game_settings(gid), self.set_toast(self.T["reset_ok"]))
                self.screen = "confirm"
            self.dirty = True
            return
        cur = self._get_setting_val(key, gid)
        pos = opts.index(cur) if cur in opts else 0
        nxt = opts[(pos + delta) % len(opts)]
        if gid:
            if key == "fav":
                self.meta = pmz_meta.update_game_meta(self.meta_path, gid, favorite=bool(nxt))
            elif key == "status":
                self.meta = pmz_meta.update_game_meta(self.meta_path, gid, status=str(nxt))
            else:
                save_game_cfg(gid, {key: nxt})
        else:
            self.cfg[key] = nxt
            save_settings(self.cfg)
            if key == "language":
                self.lang = pick_lang(self.cfg)
                self.T = I18N[self.lang]
                self.tabs = self._build_tabs()
        self.dirty = True

    def launch_selected(self):
        if self.maint_status:
            self.set_toast(self.T["maint_running"])
            return
        gs = self.current_games()
        if not gs or self.sel_idx >= len(gs):
            return
        g = gs[self.sel_idx]
        if g.get("missing"):
            self.set_toast(self.T["missing_dir"], 3.0)
            return
        if g.get("needsConversion"):
            self.set_toast(self.T["needs_conv"], 3.0)
            return
        self._stop_scrape(0.3)
        write_json(os.path.join(LIB, "choice.json"), {"action": "play", "id": g["id"], "dir": g.get("dir")})
        self.running = False

    def exit_launcher(self):
        self._stop_scrape(0.3)
        write_json(os.path.join(LIB, "choice.json"), {"action": "exit"})
        self.running = False

    # ---------- Rendering (Top: y=0..767, Bottom: y=768..1535) ----------
    def render(self):
        self._fill(0, 0, WIN_W, WIN_H, COL_BG)
        self._render_top()
        self._render_bottom()
        if self.maint_status:
            self._fill(212, BOT_Y + 320, 600, 76, COL_CARD2, 245)
            self._box(212, BOT_Y + 320, 600, 76, COL_GOLD, 255)
            self._text(self.maint_status, WIN_W // 2, BOT_Y + 344, 24, COL_GOLD, "center", 560)
        elif self.toast_msg and time.monotonic() < self.toast_until:
            self._fill(262, BOT_Y + 30, 500, 52, COL_CARD2, 240)
            self._box(262, BOT_Y + 30, 500, 52, COL_GOLD, 255)
            self._text(self.toast_msg, WIN_W // 2, BOT_Y + 44, 22, COL_GOLD, "center")
        elif self.scrape_status and self.screen == "list":
            self._fill(WIN_W - 340, BOT_Y + 654, 320, 32, COL_CARD2, 230)
            self._box(WIN_W - 340, BOT_Y + 654, 320, 32, COL_ACCENT, 255)
            self._text(self.scrape_status, WIN_W - 180, BOT_Y + 660, 16, COL_ACCENT, "center", 304)
        if self._pending_shot:
            shot_path, shot_toast = self._pending_shot
            self._pending_shot = None
            self._capture_frame(shot_path, shot_toast)
        sdl2.SDL_RenderPresent(self.ren)
        self.dirty = False

    def _default_shot_path(self):
        ts = time.strftime("%Y%m%d-%H%M%S")
        for d in ("/run/sd2/roms/screenshots", "/data/roms/screenshots", "/tmp"):
            try:
                if os.path.isdir(d) or d == "/data/roms/screenshots":
                    os.makedirs(d, exist_ok=True)
                    return os.path.join(d, "pocketmz-launcher-%s.png" % ts)
            except OSError:
                continue
        return os.path.join("/tmp", "pocketmz-launcher-%s.png" % ts)

    def _queue_screenshot(self, out_path=None, show_toast=True):
        path = out_path or self._default_shot_path()
        self._pending_shot = (path, show_toast)
        self.dirty = True

    def _capture_frame(self, out_path, show_toast=False):
        try:
            sdl2.SDL_ClearError()
            info = sdl2.SDL_RendererInfo()
            sdl2.SDL_GetRendererInfo(self.ren, ctypes.byref(info))
            rname = info.name.decode("utf-8", "replace") if info.name else "?"
            rect = sdl2.SDL_Rect(0, 0, WIN_W, WIN_H)
            pitch = WIN_W * 4
            buf = (ctypes.c_ubyte * (pitch * WIN_H))()
            rc = sdl2.SDL_RenderReadPixels(
                self.ren,
                ctypes.byref(rect),
                sdl2.SDL_PIXELFORMAT_ABGR8888,
                ctypes.byref(buf),
                pitch,
            )
            if rc != 0:
                err = sdl2.SDL_GetError().decode("utf-8", "replace")
                raise RuntimeError("rc=%d ren=%s err=%s" % (rc, rname, err))
            raw = bytearray()
            mv = memoryview(buf)
            for y in range(WIN_H):
                raw.append(0)  # PNG filter type None
                off = y * pitch
                raw.extend(mv[off:off + pitch])
            def _chunk(tag, data):
                return (
                    struct.pack(">I", len(data))
                    + tag
                    + data
                    + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
                )
            # Color type 6 = RGBA (ABGR8888 little-endian bytes are R, G, B, A)
            ihdr = struct.pack(">IIBBBBB", WIN_W, WIN_H, 8, 6, 0, 0, 0)
            png = (
                b"\x89PNG\r\n\x1a\n"
                + _chunk(b"IHDR", ihdr)
                + _chunk(b"IDAT", zlib.compress(bytes(raw), 1))
                + _chunk(b"IEND", b"")
            )
            tmp = out_path + ".tmp"
            with open(tmp, "wb") as f:
                f.write(png)
            os.replace(tmp, out_path)
            sys.stderr.write("[ds-launcher] screenshot saved: %s (%d bytes, ren=%s)\n" % (out_path, len(png), rname))
            if show_toast:
                self.set_toast("已截图" if self.lang == "zh" else "Screenshot saved", 1.8)
        except Exception as e:
            sys.stderr.write("[ds-launcher] screenshot failed: %s\n" % e)
            if show_toast:
                self.set_toast("截图失败" if self.lang == "zh" else "Shot failed", 1.8)

    def _render_top(self):
        # Breadcrumb bar on top panel
        self._fill(0, TOP_Y, WIN_W, 56, COL_CARD)
        self._fill(0, TOP_Y + 55, WIN_W, 1, COL_BORDER)
        g_items = self._active_global_items()
        gm_items = self._active_game_items()
        if self.screen == "list":
            crumb = "%s  >  %s" % (self.T["lib"], self.tabs[self.tab_idx][1])
        elif self.screen == "settings":
            crumb = "%s  >  %s" % (self.T["global_settings"], g_items[self.set_idx][1 if self.lang == "zh" else 2])
        elif self.screen == "gset":
            gg = self._find_game_by_id(self.gset_gid)
            gtitle = (gg.get("title") if gg else None) or (self.gset_gid or "")
            crumb = "%s  >  %s  >  %s" % (self.T["game_settings"], gtitle, gm_items[self.gset_idx][1 if self.lang == "zh" else 2])
        else:
            crumb = self.T["confirm"]
        self._text(crumb, 28, TOP_Y + 15, 24, COL_GOLD, "left", WIN_W - 56)

        if self.screen in ("settings", "gset"):
            items = g_items if self.screen == "settings" else gm_items
            idx = self.set_idx if self.screen == "settings" else self.gset_idx
            gid = self.gset_gid if self.screen == "gset" else None
            key, zh_n, en_n, _, zh_d, en_d = items[idx]
            name = zh_n if self.lang == "zh" else en_n
            desc = zh_d if self.lang == "zh" else en_d
            self._fill(28, TOP_Y + 84, WIN_W - 56, 650, COL_CARD)
            self._box(28, TOP_Y + 84, WIN_W - 56, 650, COL_BORDER)
            self._text(name, 56, TOP_Y + 116, 34, COL_TEXT)
            if items[idx][3] is not None:
                val = self._fmt_val(self._get_setting_val(key, gid))
                self._fill(56, TOP_Y + 174, 320, 44, COL_CARD2)
                self._box(56, TOP_Y + 174, 320, 44, COL_GOLD)
                self._text(val, 216, TOP_Y + 184, 22, COL_GOLD, "center")
            self._fill(56, TOP_Y + 246, WIN_W - 112, 2, COL_BORDER)
            self._wrap_text(desc, 56, TOP_Y + 276, WIN_W - 112, 24, COL_TEXT, 36)
            return

        gs = self.current_games()
        if not gs or self.sel_idx >= len(gs):
            msg = self.T["no_fav"] if self.tabs[self.tab_idx][0] == "fav" else self.T["empty"]
            self._wrap_text(msg, 120, TOP_Y + 280, WIN_W - 240, 26, COL_MUTED, 40)
            return

        g = gs[self.sel_idx]
        gid = g.get("id", "")
        title = g.get("title") or gid
        eng = "MV" if detect_game_base(g).endswith("www") else str(g.get("kind") or g.get("engine") or "MZ").upper()
        ent = pmz_meta.get_entry(self.meta, gid)
        st_lbl = pmz_meta.format_status(ent.get("status", ""), self.lang)
        pt_lbl = pmz_meta.format_playtime(ent.get("playSeconds", 0), self.lang) or self.T["never_played"]
        lp_ts = int(ent.get("lastPlayedAt") or 0)
        lp_str = time.strftime("%m-%d %H:%M", time.localtime(lp_ts)) if lp_ts > 0 else self.T["never_played"]

        # Top title + fav pill + engine pill
        is_fav = bool(ent.get("favorite"))
        self._text(title, 28, TOP_Y + 68, 28, COL_TEXT, "left", WIN_W - (264 if is_fav else 180))
        if is_fav:
            self._fill(WIN_W - 216, TOP_Y + 68, 78, 34, COL_FAV_BG)
            self._box(WIN_W - 216, TOP_Y + 68, 78, 34, COL_FAV_BAR)
            self._text(self.T["fav_badge"], WIN_W - 177, TOP_Y + 73, 20, COL_FAV_BAR, "center")
        self._fill(WIN_W - 128, TOP_Y + 68, 100, 34, COL_CARD2)
        self._box(WIN_W - 128, TOP_Y + 68, 100, 34, COL_ACCENT)
        self._text(eng, WIN_W - 78, TOP_Y + 73, 20, COL_ACCENT, "center")

        # Centered preview frame (x=72, y=112, w=880, h=496)
        fx, fy, fw, fh = 72, TOP_Y + 112, WIN_W - 144, 496
        self._fill(fx, fy, fw, fh, COL_CARD)
        self._box(fx, fy, fw, fh, COL_BORDER)
        tx_info = self._title_tex(g)
        if tx_info:
            tx, tw, th = tx_info
            dx, dy, dw, dh = compute_fit_rect(tw, th, fx + 8, fy + 8, fw - 16, fh - 16)
            dst = sdl2.SDL_Rect(dx, dy, dw, dh)
            sdl2.SDL_RenderCopy(self.ren, tx, None, ctypes.byref(dst))
        else:
            self._text("RPG Maker " + eng, WIN_W // 2, fy + fh // 2 - 18, 36, COL_ACCENT, "center")
        if self.preview_list:
            pidx = self.preview_idx % len(self.preview_list)
            _, pkind = self.preview_list[pidx]
            klbl = self.T.get("pv_" + pkind, self.T["pv_cover"])
            badge = "%d/%d · %s" % (pidx + 1, len(self.preview_list), klbl)
            bw = max(112, len(badge) * 14 + 22)
            self._fill(fx + fw - bw - 12, fy + fh - 40, bw, 30, (16, 19, 25), 210)
            self._box(fx + fw - bw - 12, fy + fh - 40, bw, 30, COL_BORDER, 220)
            self._text(badge, fx + fw - 12 - bw // 2, fy + fh - 34, 16, COL_TEXT, "center", bw - 10)

        # Bottom compact metadata bar (x=28, y=624, w=968, h=124)
        by = TOP_Y + 624
        self._fill(28, by, WIN_W - 56, 124, COL_CARD)
        self._box(28, by, WIN_W - 56, 124, COL_BORDER)
        saves, backups = count_saves_and_backups(gid)
        gcfg = load_game_cfg(gid)
        ov_tags = pmz_meta.format_game_override_tags(gcfg, self.lang)
        cat = g.get("category") or self.T["all"]
        scr = (self.scrape.get("games") or {}).get(gid) or {}
        st_part = ("[%s]  " % st_lbl) if st_lbl else ""
        if scr.get("circle") or scr.get("releaseDate") or scr.get("workCode"):
            c_txt = scr.get("circle") or "-"
            r_txt = scr.get("releaseDate") or "-"
            w_txt = scr.get("workCode") or "-"
            line1 = "%s: %s  |  %s: %s  |  %s: %s" % (self.T["circle"], c_txt, self.T["release"], r_txt, self.T["code"], w_txt)
        else:
            line1 = "%s: %s  |  %s: %s" % (self.T["lib"], cat, self.T["engine"], eng)
        line2 = "%s%s: %s  |  %s: %s  |  %s: %s  |  %s: %d/%d" % (
            st_part, self.T["playtime"], pt_lbl, self.T["last_played"], lp_str,
            self.T["storage"], detect_storage_label(g.get("dir", "")),
            self.T["saves"], saves, backups
        )
        tags = scr.get("tags") or []
        parts3 = []
        if tags:
            parts3.append("%s: %s" % (self.T["tags"], " / ".join(tags[:5])))
        if ov_tags:
            parts3.append(" / ".join(ov_tags))
        self._text(line1, 50, by + 14, 20, COL_TEXT, "left", WIN_W - 100)
        self._text(line2, 50, by + 46, 20, COL_MUTED, "left", WIN_W - 100)
        if parts3:
            self._text("  |  ".join(parts3), 50, by + 78, 20, COL_ACCENT if tags else COL_GOLD, "left", WIN_W - 100)

    def _start_scrape(self, games_list, force=False):
        if self.scrape_thread and self.scrape_thread.is_alive():
            self.set_toast(self.T["scrape_running"])
            return
        targets = [g for g in (games_list or []) if pmz_scrape.extract_work_code(g)]
        if not targets:
            self.set_toast(self.T["scrape_no_code"])
            return
        self.scrape_cancel.clear()
        total = len(targets)
        self.scrape_status = self.T["scrape_prog"] % (0, total)
        self.dirty = True

        def worker():
            ok_cnt = err_cnt = done_cnt = 0
            for idx, g in enumerate(targets, 1):
                if self.scrape_cancel.is_set():
                    break
                gid = str(g.get("id") or "")
                self.scrape_q.put(("prog", idx, total, gid))
                st, ent = pmz_scrape.scrape_game(LIB, g, force=force, cancel_event=self.scrape_cancel)
                if st == "cancelled":
                    break
                done_cnt += 1
                if st == "ok":
                    ok_cnt += 1
                    self.scrape_q.put(("item", gid, ent))
                elif st in ("cached", "cooldown"):
                    if ent:
                        self.scrape_q.put(("item", gid, ent))
                else:
                    err_cnt += 1
                    if ent:
                        self.scrape_q.put(("item", gid, ent))
            self.scrape_q.put(("done", ok_cnt, err_cnt, done_cnt, self.scrape_cancel.is_set()))

        self.scrape_thread = threading.Thread(target=worker, daemon=True)
        self.scrape_thread.start()

    def _poll_scrape(self):
        changed = False
        while True:
            try:
                msg = self.scrape_q.get_nowait()
            except queue.Empty:
                break
            kind = msg[0]
            if kind == "prog":
                _, idx, total, _ = msg
                self.scrape_status = self.T["scrape_prog"] % (idx, total)
                changed = True
            elif kind == "item":
                _, gid, ent = msg
                self.scrape.setdefault("games", {})[gid] = ent
                if gid == self.preview_gid:
                    self.preview_gid = ""
                for k in list(self.title_tex_cache.keys()):
                    ks = str(k)
                    bn = os.path.basename(ks)
                    if ks == f"fallback:{gid}" or bn.startswith(f"{gid}-") or bn.startswith(f"{gid}."):
                        old_tex = self.title_tex_cache.pop(k, None)
                        if old_tex:
                            sdl2.SDL_DestroyTexture(old_tex[0])
                changed = True
            elif kind == "done":
                _, ok_cnt, err_cnt, done_cnt, cancelled = msg
                self.scrape_status = ""
                if cancelled:
                    self.set_toast(self.T["scrape_cancelled"] % done_cnt)
                else:
                    self.set_toast(self.T["scrape_done"] % (ok_cnt, err_cnt))
                changed = True
        if changed:
            self.dirty = True

    def _topbar_layout(self):
        sort_rect = (WIN_W - 176, 10, 156, 44)
        n = max(1, min(6, len(self.tabs)))
        avail_w = (WIN_W - 192) - 20
        gap = 10
        bw = max(72, (avail_w - (n - 1) * gap) // n)
        tab_rects = []
        tx = 20
        for i in range(n):
            tab_rects.append((i, tx, 10, bw, 44))
            tx += bw + gap
        return tab_rects, sort_rect

    def _render_bottom(self):
        # Top category / header bar on bottom panel
        self._fill(0, BOT_Y, WIN_W, 64, COL_CARD)
        self._fill(0, BOT_Y + 63, WIN_W, 1, COL_BORDER)
        if self.screen == "list":
            tab_rects, sort_rect = self._topbar_layout()
            for i, rx, ry, bw, bh in tab_rects:
                name = self.tabs[i][1]
                sel = (i == self.tab_idx)
                self._fill(rx, BOT_Y + ry, bw, bh, COL_GOLD if sel else COL_CARD2)
                if not sel:
                    self._box(rx, BOT_Y + ry, bw, bh, COL_BORDER)
                self._text(name, rx + bw // 2, BOT_Y + ry + 10, 20, COL_GOLD_TEXT if sel else COL_TEXT, "center", bw - 12)
            sx, sy, sw, sh = sort_rect
            self._fill(sx, BOT_Y + sy, sw, sh, COL_CARD2)
            self._box(sx, BOT_Y + sy, sw, sh, COL_ACCENT)
            s_lbl = self.T["sort_" + (self.sort_key if self.sort_key in pmz_meta.SORT_VALUES else "recent")]
            self._text(s_lbl, sx + sw // 2, BOT_Y + sy + 11, 18, COL_ACCENT, "center", sw - 12)
        else:
            title = self.T["global_settings"] if self.screen == "settings" else (self.T["game_settings"] if self.screen == "gset" else self.T["confirm"])
            self._text(title, 28, BOT_Y + 18, 24, COL_GOLD)
            if self.scrape_status:
                self._text(self.scrape_status, WIN_W - 28, BOT_Y + 20, 18, COL_ACCENT, "right", 420)

        # Middle list area: y = BOT_Y+76 .. BOT_Y+684 (height=608, 8 rows * 72px)
        list_y0 = BOT_Y + 76
        row_h = 72
        if self.screen == "list":
            gs = self.current_games()
            max_vis = 8
            max_scr = max(0, len(gs) - max_vis)
            self.scroll_y = max(0.0, min(float(max_scr), self.scroll_y))
            first = int(self.scroll_y)
            for vi in range(min(max_vis, len(gs) - first)):
                idx = first + vi
                g = gs[idx]
                gid = g.get("id", "")
                ent = pmz_meta.get_entry(self.meta, gid)
                ry = list_y0 + vi * row_h
                sel = (idx == self.sel_idx)
                self._fill(20, ry + 4, WIN_W - 40, row_h - 8, COL_GOLD if sel else COL_CARD)
                if not sel:
                    self._box(20, ry + 4, WIN_W - 40, row_h - 8, COL_BORDER)
                is_fav = bool(ent.get("favorite"))
                if is_fav:
                    if sel:
                        self._fill(21, ry + 7, 6, row_h - 14, (36, 28, 12))
                    self._fill(22, ry + 8, 4, row_h - 16, COL_FAV_BAR)

                # Right-aligned badges: [Playtime] [Status] [FAV] [MZ/MV]
                rx_cur = WIN_W - 36
                eng = str(g.get("kind") or g.get("engine") or "MZ").upper()
                ew = 56
                rx_cur -= ew
                self._fill(rx_cur, ry + 17, ew, 30, (32, 39, 51) if sel else COL_CARD2)
                self._box(rx_cur, ry + 17, ew, 30, COL_ACCENT)
                self._text(eng, rx_cur + ew // 2, ry + 21, 18, COL_ACCENT, "center", ew - 8)
                rx_cur -= 8

                if is_fav:
                    fw = 64
                    rx_cur -= fw
                    self._fill(rx_cur, ry + 17, fw, 30, COL_FAV_BG)
                    self._box(rx_cur, ry + 17, fw, 30, COL_FAV_BAR)
                    self._text(self.T["fav_badge"], rx_cur + fw // 2, ry + 21, 18, COL_FAV_BAR, "center", fw - 8)
                    rx_cur -= 8

                st_s = pmz_meta.format_status(ent.get("status", ""), self.lang)
                if st_s:
                    sw = 68
                    rx_cur -= sw
                    self._fill(rx_cur, ry + 17, sw, 30, (32, 39, 51) if sel else COL_CARD2)
                    self._box(rx_cur, ry + 17, sw, 30, COL_BORDER)
                    self._text(st_s, rx_cur + sw // 2, ry + 21, 18, COL_TEXT, "center", sw - 8)
                    rx_cur -= 8

                pt = pmz_meta.format_playtime(ent.get("playSeconds", 0), self.lang)
                if pt:
                    self._text(pt, rx_cur, ry + 22, 18, COL_GOLD_TEXT if sel else COL_MUTED, "right")
                    rx_cur -= (len(pt) * 14 + 16)

                title_max_w = max(240, rx_cur - 44)
                self._text(g.get("title") or gid, 40, ry + 20, 24, COL_GOLD_TEXT if sel else COL_TEXT, "left", title_max_w)
        elif self.screen in ("settings", "gset"):
            items = self._active_global_items() if self.screen == "settings" else self._active_game_items()
            cur_i = self.set_idx if self.screen == "settings" else self.gset_idx
            gid = self.gset_gid if self.screen == "gset" else None
            first = max(0, cur_i - 7)
            for vi in range(min(8, len(items) - first)):
                idx = first + vi
                key, zh_n, en_n, opts, _, _ = items[idx]
                ry = list_y0 + vi * row_h
                sel = (idx == cur_i)
                self._fill(20, ry + 4, WIN_W - 40, row_h - 8, COL_GOLD if sel else COL_CARD)
                if not sel:
                    self._box(20, ry + 4, WIN_W - 40, row_h - 8, COL_BORDER)
                self._text(zh_n if self.lang == "zh" else en_n, 40, ry + 20, 24, COL_GOLD_TEXT if sel else COL_TEXT, "left", 560)
                if opts is not None:
                    val = self._fmt_val(self._get_setting_val(key, gid))
                    self._fill(WIN_W - 280, ry + 12, 240, 48, (28, 34, 44) if sel else COL_CARD2)
                    self._text("<  " + val + "  >", WIN_W - 160, ry + 22, 20, COL_GOLD if sel else COL_TEXT, "center", 224)
        elif self.screen == "confirm":
            self._fill(80, BOT_Y + 140, WIN_W - 160, 320, COL_CARD)
            self._box(80, BOT_Y + 140, WIN_W - 160, 320, COL_GOLD)
            self._wrap_text(self.confirm_msg, 120, BOT_Y + 184, WIN_W - 240, 24, COL_TEXT, 36)
            for bi, (lab, yes) in enumerate([(self.T["no"], False), (self.T["yes"], True)]):
                bx = 220 + bi * 320
                sel = (self.confirm_yes == yes)
                self._fill(bx, BOT_Y + 360, 240, 64, COL_GOLD if sel else COL_CARD2)
                self._box(bx, BOT_Y + 360, 240, 64, COL_GOLD if sel else COL_BORDER)
                self._text(lab, bx + 120, BOT_Y + 378, 24, COL_GOLD_TEXT if sel else COL_TEXT, "center")

        # Bottom action bar (y = BOT_Y+692 .. BOT_Y+768)
        bar_y = BOT_Y + PANEL_H - 76
        self._fill(0, bar_y, WIN_W, 76, COL_CARD)
        self._fill(0, bar_y, WIN_W, 1, COL_BORDER)
        if self.screen == "list":
            btns = [self.T["btn_play"], self.T["btn_gset"], self.T["btn_set"], self.T["btn_exit"]]
        elif self.screen in ("settings", "gset"):
            btns = [self.T["btn_toggle"], self.T["btn_back"]]
        else:
            btns = [self.T["no"], self.T["yes"]]
        bw = (WIN_W - 32 - (len(btns) - 1) * 16) // len(btns)
        for i, btxt in enumerate(btns):
            bx = 16 + i * (bw + 16)
            self._fill(bx, bar_y + 12, bw, 52, COL_CARD2)
            self._box(bx, bar_y + 12, bw, 52, COL_BORDER)
            self._text(btxt, bx + bw // 2, bar_y + 24, 20, COL_TEXT, "center")

    # ---------- Input handling (Gamepad + GT911 Touch) ----------
    def _ensure_visible(self):
        if self.sel_idx < int(self.scroll_y):
            self.scroll_y = float(self.sel_idx)
        elif self.sel_idx >= int(self.scroll_y) + 8:
            self.scroll_y = float(self.sel_idx - 7)

    def _on_action(self, act):
        self.dirty = True
        if self.maint_status:
            return
        if self.screen == "confirm":
            if act in ("left", "right"):
                self.confirm_yes = not self.confirm_yes
            elif act == "ok":
                if self.confirm_yes and self.confirm_cb:
                    self.confirm_cb()
                self.screen = self.confirm_prev_screen or "settings"
            elif act == "back":
                self.screen = self.confirm_prev_screen or "settings"
            return

        if self.screen == "list":
            gs = self.current_games()
            if act == "up" and gs:
                self.sel_idx = (self.sel_idx - 1) % len(gs)
                self._ensure_visible()
            elif act == "down" and gs:
                self.sel_idx = (self.sel_idx + 1) % len(gs)
                self._ensure_visible()
            elif act == "prev":
                self.tab_idx = (self.tab_idx - 1) % len(self.tabs)
                self.sel_idx = 0
                self.scroll_y = 0.0
            elif act == "next":
                self.tab_idx = (self.tab_idx + 1) % len(self.tabs)
                self.sel_idx = 0
                self.scroll_y = 0.0
            elif act == "ok":
                self.launch_selected()
            elif act == "fav" and gs:
                self.sel_idx = max(0, min(len(gs) - 1, self.sel_idx))
                self.gset_gid = gs[self.sel_idx]["id"]
                self.gset_idx = 0
                self.screen = "gset"
            elif act == "toggle_fav" and gs:
                self._toggle_fav_selected()
            elif act == "sort":
                self._cycle_sort()
            elif act == "settings":
                self.set_idx = 0
                self.screen = "settings"
            elif act == "back":
                if self.scrape_thread and self.scrape_thread.is_alive():
                    self.scrape_cancel.set()
                    self.dirty = True
                    return
                self.exit_launcher()
            return

        items = self._active_global_items() if self.screen == "settings" else self._active_game_items()
        cur = self.set_idx if self.screen == "settings" else self.gset_idx
        gid = self.gset_gid if self.screen == "gset" else None
        if act == "up":
            cur = (cur - 1) % len(items)
        elif act == "down":
            cur = (cur + 1) % len(items)
        elif act in ("left", "right", "ok"):
            self._cycle_setting(items, cur, -1 if act == "left" else 1, gid)
        elif act == "back":
            prev_gid = self.gset_gid if self.screen == "gset" else None
            self.gset_gid = None
            self.screen = "list"
            self._clamp_selection(prev_gid)
        if self.screen == "settings":
            self.set_idx = cur
        elif self.screen == "gset":
            self.gset_idx = cur

    def _on_touch(self, kind, x, y):
        now = time.monotonic()
        if kind == "down":
            self.drag_active = True
            self.drag_moved = 0.0
            self.drag_start_y = y
            self.drag_last_y = y
            self.down_at = now
        elif kind == "move" and self.drag_active:
            dy = y - self.drag_last_y
            self.drag_moved += abs(dy)
            self.drag_last_y = y
            if self.screen == "list" and 76 <= y < PANEL_H - 76:
                gs = self.current_games()
                self.scroll_y = max(0.0, min(max(0, len(gs) - 8), self.scroll_y - dy / 72.0))
                self.dirty = True
        elif kind == "up" and self.drag_active:
            self.drag_active = False
            if self.drag_moved > 18 or (now - self.down_at) > 0.45:
                return
            self._handle_tap(x, y, now)

    def _handle_tap(self, x, y, now):
        self.dirty = True
        if self.maint_status:
            return
        bar_y = PANEL_H - 76
        if y >= bar_y:
            if self.screen == "list":
                bi = min(3, max(0, x // (WIN_W // 4)))
                self._on_action(["ok", "fav", "settings", "back"][bi])
            elif self.screen in ("settings", "gset"):
                self._on_action("ok" if x < WIN_W // 2 else "back")
            else:
                self.confirm_yes = (x >= WIN_W // 2)
                self._on_action("ok")
            return

        if self.screen == "confirm":
            if 360 <= y <= 424:
                if 220 <= x <= 460:
                    self.confirm_yes = False
                    self._on_action("ok")
                elif 540 <= x <= 780:
                    self.confirm_yes = True
                    self._on_action("ok")
                else:
                    self._on_action("back")
            elif not (80 <= x <= WIN_W - 80 and 140 <= y <= 460):
                self._on_action("back")
            return

        if self.screen == "list" and y < 64:
            tab_rects, sort_rect = self._topbar_layout()
            sx, sy, sw, sh = sort_rect
            if sx <= x <= sx + sw and sy <= y <= sy + sh:
                self._cycle_sort()
                return
            for i, rx, ry, bw, bh in tab_rects:
                if rx <= x <= rx + bw and ry <= y <= ry + bh:
                    self.tab_idx = i
                    self.sel_idx = 0
                    self.scroll_y = 0.0
                    return
            return

        if 76 <= y < bar_y:
            row = (y - 76) // 72
            if self.screen == "list":
                gs = self.current_games()
                idx = int(self.scroll_y) + row
                if 0 <= idx < len(gs):
                    if idx == self.sel_idx and (now - self.last_tap_at) <= 0.6 and self.last_tap_idx == idx:
                        self.launch_selected()
                    else:
                        self.sel_idx = idx
                        self.last_tap_idx = idx
                        self.last_tap_at = now
            else:
                items = self._active_global_items() if self.screen == "settings" else self._active_game_items()
                cur = self.set_idx if self.screen == "settings" else self.gset_idx
                first = max(0, cur - 7)
                idx = first + row
                if 0 <= idx < len(items):
                    if self.screen == "settings":
                        self.set_idx = idx
                    else:
                        self.gset_idx = idx
                    if x >= WIN_W - 280 or idx == cur:
                        delta = -1 if (WIN_W - 280 <= x < WIN_W - 160) else 1
                        gid = self.gset_gid if self.screen == "gset" else None
                        self._cycle_setting(items, idx, delta, gid)

    def run(self):
        ev = sdl2.SDL_Event()
        btn_map = {
            sdl2.SDL_CONTROLLER_BUTTON_DPAD_UP: "up",
            sdl2.SDL_CONTROLLER_BUTTON_DPAD_DOWN: "down",
            sdl2.SDL_CONTROLLER_BUTTON_DPAD_LEFT: "left",
            sdl2.SDL_CONTROLLER_BUTTON_DPAD_RIGHT: "right",
            sdl2.SDL_CONTROLLER_BUTTON_A: "ok",
            sdl2.SDL_CONTROLLER_BUTTON_B: "back",
            sdl2.SDL_CONTROLLER_BUTTON_X: "fav",
            sdl2.SDL_CONTROLLER_BUTTON_Y: "toggle_fav",
            sdl2.SDL_CONTROLLER_BUTTON_START: "settings",
            sdl2.SDL_CONTROLLER_BUTTON_LEFTSHOULDER: "prev",
            sdl2.SDL_CONTROLLER_BUTTON_RIGHTSHOULDER: "next",
        }
        try:
            while self.running:
                self.reload_library()
                self._poll_scrape()
                self._poll_maint()
                while sdl2.SDL_PollEvent(ctypes.byref(ev)):
                    if ev.type == sdl2.SDL_QUIT:
                        self.exit_launcher()
                    elif ev.type == sdl2.SDL_CONTROLLERDEVICEADDED:
                        self._open_controller(ev.cdevice.which)
                    elif ev.type == sdl2.SDL_CONTROLLERDEVICEREMOVED:
                        self._close_controller(ev.cdevice.which)
                    elif ev.type == sdl2.SDL_CONTROLLERBUTTONDOWN:
                        b = ev.cbutton.button
                        self.pad_down.add(b)
                        if b == sdl2.SDL_CONTROLLER_BUTTON_BACK:
                            self.back_combo_used = (sdl2.SDL_CONTROLLER_BUTTON_START in self.pad_down)
                        elif sdl2.SDL_CONTROLLER_BUTTON_BACK in self.pad_down:
                            self.back_combo_used = True
                        if (sdl2.SDL_CONTROLLER_BUTTON_BACK in self.pad_down
                                and sdl2.SDL_CONTROLLER_BUTTON_START in self.pad_down):
                            self.exit_launcher()
                        elif (b == sdl2.SDL_CONTROLLER_BUTTON_RIGHTSHOULDER
                                and sdl2.SDL_CONTROLLER_BUTTON_BACK in self.pad_down):
                            self.back_combo_used = True
                            self._queue_screenshot(show_toast=True)
                        elif b in btn_map:
                            self._on_action(btn_map[b])
                    elif ev.type == sdl2.SDL_CONTROLLERBUTTONUP:
                        b = ev.cbutton.button
                        self.pad_down.discard(b)
                        if b == sdl2.SDL_CONTROLLER_BUTTON_BACK:
                            if not self.back_combo_used and self.screen == "list":
                                self._on_action("sort")
                            self.back_combo_used = False
                    elif ev.type == sdl2.SDL_CONTROLLERAXISMOTION and self.screen == "list":
                        ax, val = ev.caxis.axis, ev.caxis.value
                        if ax == sdl2.SDL_CONTROLLER_AXIS_TRIGGERLEFT:
                            if val > 16000 and not self.trig_l_down:
                                self.trig_l_down = True
                                self._step_preview(-1)
                            elif val < 8000:
                                self.trig_l_down = False
                        elif ax == sdl2.SDL_CONTROLLER_AXIS_TRIGGERRIGHT:
                            if val > 16000 and not self.trig_r_down:
                                self.trig_r_down = True
                                self._step_preview(1)
                            elif val < 8000:
                                self.trig_r_down = False
                    elif ev.type == sdl2.SDL_KEYDOWN and not ev.key.repeat:
                        k = ev.key.keysym.sym
                        km = {
                            sdl2.SDLK_UP: "up", sdl2.SDLK_DOWN: "down",
                            sdl2.SDLK_LEFT: "left", sdl2.SDLK_RIGHT: "right",
                            sdl2.SDLK_RETURN: "ok", sdl2.SDLK_ESCAPE: "back",
                            sdl2.SDLK_x: "fav", sdl2.SDLK_TAB: "next",
                        }
                        if k == sdl2.SDLK_F12:
                            self._queue_screenshot(show_toast=True)
                        elif k in km:
                            self._on_action(km[k])
                for tk, tx, ty in self.touch.poll():
                    self._on_touch(tk, tx, ty)
                if os.path.exists("/tmp/pmz-ds-shot"):
                    try:
                        os.unlink("/tmp/pmz-ds-shot")
                    except OSError:
                        pass
                    self._queue_screenshot("/tmp/pmz-ds-shot.png", show_toast=False)
                if self.toast_msg and time.monotonic() >= self.toast_until:
                    self.toast_msg = ""
                    self.dirty = True
                if self.screen == "list" and len(self.preview_list) >= 2 and time.monotonic() >= self.preview_next_at:
                    self.preview_idx = (self.preview_idx + 1) % len(self.preview_list)
                    self.preview_next_at = time.monotonic() + 3.5
                    self.dirty = True
                if self.dirty:
                    self.render()
                sdl2.SDL_Delay(16)
        finally:
            self._cleanup()


def selftest():
    global RZ, LIB
    with tempfile.TemporaryDirectory() as tmp:
        RZ = os.path.join(tmp, "data")
        LIB = os.path.join(RZ, "launcher", "library")
        os.makedirs(LIB, exist_ok=True)
        # 1. Dual-screen geometry invariants
        assert WIN_W == 1024 and PANEL_H == 768 and WIN_H == 1536
        assert TOP_Y == 0 and BOT_Y == 768
        # 2. Settings roundtrip + reset keeping saves
        assert load_settings() == DEFAULTS
        s = load_settings()
        s["defaultFps"] = 60
        s["displayMode"] = "integer"
        assert save_settings(s)
        assert load_settings()["defaultFps"] == 60
        save_dir = os.path.join(RZ, "games", "g1", "game", "save")
        os.makedirs(save_dir, exist_ok=True)
        with open(os.path.join(save_dir, "file1.rmmzsave"), "w") as f:
            f.write("SAVE")
        save_game_cfg("g1", {"shader": "crt"})
        assert load_game_cfg("g1")["shader"] == "crt"
        reset_all_settings()
        assert load_settings() == DEFAULTS
        assert load_game_cfg("g1") == {}
        assert os.path.exists(os.path.join(save_dir, "file1.rmmzsave"))
        # 3. Storage label, PNG decode negative guard, RPGM XOR decrypt & fit rect
        assert detect_storage_label("/run/sd2/roms/rpgmaker/A") == "TF2 (/run/sd2)"
        assert detect_storage_label("/run/sd2/rpgmaker/A") == "TF2 (/run/sd2)"
        assert detect_storage_label("/data/roms/rpgmaker/A") == "TF1 (/data)"
        assert detect_storage_label("/data/rpgmaker/A") == "TF1 (/data)"
        assert decode_png_rgba(os.path.join(tmp, "missing.png")) is None
        png_hdr = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
        key_hex = "d41d8cd98f00b204e9800998ecf8427e"
        kb = bytes.fromhex(key_hex)
        enc = b"RPGMV\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00" + bytes(png_hdr[i] ^ kb[i] for i in range(16)) + b"BODY"
        assert decrypt_rpgm_bytes(enc, key_hex) == png_hdr + b"BODY"
        dx, dy, dw, dh = compute_fit_rect(816, 624, 72, 112, 880, 496)
        assert dy >= 112 and dy + dh <= 112 + 496 and dx >= 72 and dx + dw <= 72 + 880
        assert abs((dw / float(dh)) - (816 / 624.0)) < 0.02
        # 4. Indexed PLTE PNG decode
        def mk_chunk(k, d):
            return struct.pack(">I", len(d)) + k + d + struct.pack(">I", zlib.crc32(k + d) & 0xFFFFFFFF)
        ihdr = struct.pack(">IIBBBBB", 2, 1, 8, 3, 0, 0, 0)
        plte = bytes([255, 0, 0, 0, 255, 0])
        trns = bytes([128, 255])
        idat = zlib.compress(bytes([0, 0, 1]))
        plte_png = b"\x89PNG\r\n\x1a\n" + mk_chunk(b"IHDR", ihdr) + mk_chunk(b"PLTE", plte) + mk_chunk(b"tRNS", trns) + mk_chunk(b"IDAT", idat) + mk_chunk(b"IEND", b"")
        dec = decode_png_rgba(plte_png)
        assert dec == (2, 1, bytes([255, 0, 0, 128, 0, 255, 0, 255]))
    print("pocketmz-launcher-ds selftest ok")


if __name__ == "__main__":
    if SELFTEST:
        selftest()
    else:
        try:
            DualLauncher().run()
        except Exception:
            err = traceback.format_exc()
            sys.stderr.write(err)
            try:
                os.makedirs(RZ, exist_ok=True)
                with open(os.path.join(RZ, "launcher-ds-crash.log"), "w", encoding="utf-8") as cf:
                    cf.write(err)
            except Exception:
                pass
            sys.exit(1)
