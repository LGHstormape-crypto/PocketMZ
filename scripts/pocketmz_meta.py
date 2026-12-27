#!/usr/bin/env python3
"""Cross-platform launcher metadata, filtering/sorting, playtime & per-game config adapter."""

import argparse
import contextlib
import json
import os
import sys
import time

try:
    import fcntl
except ImportError:
    fcntl = None

META_VERSION = 1
MIN_SESSION_SEC = 5
MAX_SESSION_SEC = 86400

STATUS_VALUES = ("", "playing", "completed", "dropped")
FILTER_VALUES = ("all", "fav", "playing", "completed", "mv", "mz")
SORT_VALUES = ("recent", "name", "playtime")
RENDER_SCALE_VALUES = ("screen", "native", "0.75")


def _fsync_dir(dir_path):
    try:
        dfd = os.open(dir_path, os.O_RDONLY)
        try:
            os.fsync(dfd)
        finally:
            os.close(dfd)
    except OSError:
        pass


def atomic_write_json(path, obj):
    """Write JSON atomically via temp file + fsync + os.replace + parent dir fsync."""
    parent = os.path.dirname(os.path.abspath(path))
    os.makedirs(parent, exist_ok=True)
    tmp = "%s.tmp.%d" % (path, os.getpid())
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False, indent=2)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
        _fsync_dir(parent)
        return True
    except OSError:
        try:
            if os.path.exists(tmp):
                os.unlink(tmp)
        except OSError:
            pass
        raise


@contextlib.contextmanager
def _file_lock(meta_path):
    if fcntl is None:
        yield
        return
    parent = os.path.dirname(os.path.abspath(meta_path))
    os.makedirs(parent, exist_ok=True)
    lock_path = meta_path + ".lock"
    fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o666)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


def _read_json(path, default=None):
    try:
        with open(path, "r", encoding="utf-8-sig") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def _empty_entry():
    return {
        "favorite": False,
        "status": "",
        "playSeconds": 0,
        "lastPlayedAt": 0,
        "launchCount": 0,
    }


def _norm_entry(raw):
    e = _empty_entry()
    if not isinstance(raw, dict):
        return e
    e["favorite"] = bool(raw.get("favorite", False))
    st = str(raw.get("status") or "")
    e["status"] = st if st in STATUS_VALUES else ""
    try:
        ps = int(raw.get("playSeconds", 0) or 0)
        e["playSeconds"] = ps if ps > 0 else 0
    except (TypeError, ValueError):
        e["playSeconds"] = 0
    try:
        lp = int(raw.get("lastPlayedAt", 0) or 0)
        e["lastPlayedAt"] = lp if lp > 0 else 0
    except (TypeError, ValueError):
        e["lastPlayedAt"] = 0
    try:
        lc = int(raw.get("launchCount", 0) or 0)
        e["launchCount"] = lc if lc > 0 else 0
    except (TypeError, ValueError):
        e["launchCount"] = 0
    return e


def _norm_meta(raw):
    out = {"version": META_VERSION, "games": {}, "prefs": {}}
    if not isinstance(raw, dict):
        return out
    games = raw.get("games")
    if isinstance(games, dict):
        for gid, ent in games.items():
            if gid:
                out["games"][str(gid)] = _norm_entry(ent)
    prefs = raw.get("prefs")
    if isinstance(prefs, dict):
        sk = prefs.get("sort")
        if sk in SORT_VALUES:
            out["prefs"]["sort"] = sk
        fk = prefs.get("filter")
        if fk in FILTER_VALUES:
            out["prefs"]["filter"] = fk
    return out


def _migrate_legacy_state(meta, legacy_state_path):
    if not legacy_state_path or not os.path.isfile(legacy_state_path):
        return False
    st = _read_json(legacy_state_path)
    if not isinstance(st, dict):
        return False
    legacy_ids = set()
    for key in ("favs", "favorites"):
        vals = st.get(key)
        if isinstance(vals, (list, tuple)):
            for gid in vals:
                if gid:
                    legacy_ids.add(str(gid))
    changed = False
    for gid in legacy_ids:
        ent = meta["games"].get(gid)
        if ent is None:
            ent = _empty_entry()
            ent["favorite"] = True
            meta["games"][gid] = ent
            changed = True
        elif not ent.get("favorite"):
            ent["favorite"] = True
            changed = True
    return changed


def load_meta(meta_path, legacy_state_path=None):
    """Load library-meta.json, migrating legacy state.json favorites idempotently."""
    raw = _read_json(meta_path)
    existed = isinstance(raw, dict)
    meta = _norm_meta(raw)
    if legacy_state_path is None:
        legacy_state_path = os.path.join(os.path.dirname(os.path.abspath(meta_path)), "state.json")
    migrated = _migrate_legacy_state(meta, legacy_state_path)
    if (not existed and meta["games"]) or migrated:
        try:
            with _file_lock(meta_path):
                cur_raw = _read_json(meta_path)
                cur = _norm_meta(cur_raw)
                if _migrate_legacy_state(cur, legacy_state_path) or not isinstance(cur_raw, dict):
                    atomic_write_json(meta_path, cur)
                return cur
        except OSError:
            pass
    return meta


def save_meta(meta_path, meta):
    norm = _norm_meta(meta)
    try:
        with _file_lock(meta_path):
            atomic_write_json(meta_path, norm)
        return True
    except OSError:
        return False


def update_game_meta(meta_path, gid, **fields):
    gid = str(gid)
    with _file_lock(meta_path):
        meta = _norm_meta(_read_json(meta_path))
        ent = meta["games"].get(gid) or _empty_entry()
        if "favorite" in fields and fields["favorite"] is not None:
            ent["favorite"] = bool(fields["favorite"])
        if "status" in fields and fields["status"] is not None:
            st = str(fields["status"])
            if st in STATUS_VALUES:
                ent["status"] = st
        meta["games"][gid] = ent
        atomic_write_json(meta_path, meta)
        return meta


def save_meta_prefs(meta_path, **prefs):
    with _file_lock(meta_path):
        meta = _norm_meta(_read_json(meta_path))
        if "sort" in prefs and prefs["sort"] in SORT_VALUES:
            meta["prefs"]["sort"] = prefs["sort"]
        if "filter" in prefs and prefs["filter"] in FILTER_VALUES:
            meta["prefs"]["filter"] = prefs["filter"]
        atomic_write_json(meta_path, meta)
        return meta


def record_play_session(meta_path, gid, delta_sec, ended_at=None):
    """Accumulate valid session playtime (5s..86400s) atomically under lock."""
    gid = str(gid)
    try:
        dt = int(delta_sec)
    except (TypeError, ValueError):
        return load_meta(meta_path)
    if dt < MIN_SESSION_SEC or dt > MAX_SESSION_SEC:
        return load_meta(meta_path)
    ts = int(ended_at) if ended_at is not None else int(time.time())
    if ts < 0:
        ts = 0
    with _file_lock(meta_path):
        meta = _norm_meta(_read_json(meta_path))
        ent = meta["games"].get(gid) or _empty_entry()
        ent["playSeconds"] = int(ent.get("playSeconds", 0)) + dt
        ent["launchCount"] = int(ent.get("launchCount", 0)) + 1
        if ts > int(ent.get("lastPlayedAt", 0)):
            ent["lastPlayedAt"] = ts
        meta["games"][gid] = ent
        atomic_write_json(meta_path, meta)
        return meta


def get_entry(meta, gid):
    games = (meta or {}).get("games") or {}
    return games.get(str(gid)) or _empty_entry()


def format_playtime(seconds, lang="zh"):
    try:
        sec = int(seconds or 0)
    except (TypeError, ValueError):
        sec = 0
    if sec <= 0:
        return ""
    if sec < 60:
        return "<1分" if lang == "zh" else "<1m"
    if sec < 3600:
        m = sec // 60
        return ("%d分" % m) if lang == "zh" else ("%dm" % m)
    h = sec / 3600.0
    return ("%.1f时" % h) if lang == "zh" else ("%.1fh" % h)


def format_status(status, lang="zh"):
    if lang == "zh":
        return {"playing": "在玩", "completed": "通关", "dropped": "搁置"}.get(status, "")
    return {"playing": "Playing", "completed": "Cleared", "dropped": "Dropped"}.get(status, "")


def format_game_override_tags(cfg, lang="zh"):
    """Map core user-facing pocketmz.json overrides to concise localized tags.

    Intentionally hides internal/in-game fields (backupTarget, autoMsgDelayMs,
    autoMsgDynamic, skipStopOnChoice, skipToggleKey, autoToggleKey,
    touchSensitivity, stickDeadzone, cursorSpeed, etc.).
    """
    if not isinstance(cfg, dict) or not cfg:
        return []
    is_zh = (lang != "en")
    tags = []
    rt = cfg.get("runtime")
    if rt == "nw":
        tags.append("NW核心" if is_zh else "NW")
    elif rt == "beta":
        tags.append("Beta核心" if is_zh else "Beta")
    rs = cfg.get("renderScale")
    if rs == "native":
        tags.append("原生画质" if is_zh else "Native")
    elif rs == "0.75":
        tags.append("0.75画质" if is_zh else "0.75x")
    dm = cfg.get("displayMode")
    if dm == "cover":
        tags.append("铺满显示" if is_zh else "Cover")
    elif dm == "integer":
        tags.append("整数倍" if is_zh else "Integer")
    if isinstance(cfg.get("smooth"), bool):
        if cfg["smooth"]:
            tags.append("平滑" if is_zh else "Smooth")
        else:
            tags.append("锐利" if is_zh else "Sharp")
    sh = cfg.get("shader")
    if sh in ("sharp", "lcd", "crt", "cas"):
        sh_map_zh = {"sharp": "锐化滤镜", "lcd": "LCD滤镜", "crt": "CRT滤镜", "cas": "CAS滤镜"}
        tags.append(sh_map_zh[sh] if is_zh else sh.upper())
    km = cfg.get("keyMap")
    if isinstance(km, dict) and len(km) > 0:
        tags.append("已改键位" if is_zh else "Keys")
    pf = cfg.get("pluginFixes")
    if isinstance(pf, dict) and ((isinstance(pf.get("disable"), list) and len(pf["disable"]) > 0)
                                 or (isinstance(pf.get("enable"), list) and len(pf["enable"]) > 0)):
        tags.append("已调补丁" if is_zh else "Fixes")
    return tags


def filter_and_sort_games(games, meta, filter_key="all", sort_key="recent", fav_first=True):
    """Pure filter & sort over library games + meta."""
    fk = filter_key if filter_key in FILTER_VALUES else "all"
    sk = sort_key if sort_key in SORT_VALUES else "recent"
    meta_games = (meta or {}).get("games") or {}

    filtered = []
    for g in (games or []):
        gid = str(g.get("id") or "")
        ent = meta_games.get(gid) or _empty_entry()
        kind = str(g.get("kind") or g.get("engine") or "").strip().lower()
        if fk == "fav" and not ent.get("favorite"):
            continue
        elif fk == "playing" and ent.get("status") != "playing":
            continue
        elif fk == "completed" and ent.get("status") != "completed":
            continue
        elif fk == "mv" and kind != "mv":
            continue
        elif fk == "mz" and kind != "mz":
            continue
        filtered.append(g)

    def _name_key(g):
        return str(g.get("title") or g.get("name") or g.get("id") or "").lower()

    def _last_played(g, ent):
        lp = int(ent.get("lastPlayedAt") or 0)
        if lp > 0:
            return lp
        try:
            return int(float(g.get("lastPlayed") or 0))
        except (TypeError, ValueError):
            return 0

    def _sort_key(g):
        gid = str(g.get("id") or "")
        ent = meta_games.get(gid) or _empty_entry()
        fav_rank = 0 if (fav_first and fk != "fav" and ent.get("favorite")) else 1
        nm = _name_key(g)
        lp = _last_played(g, ent)
        ps = int(ent.get("playSeconds") or 0)
        if sk == "name":
            return (fav_rank, nm)
        if sk == "playtime":
            return (fav_rank, -ps, -lp, nm)
        # recent
        return (fav_rank, -lp, nm)

    return sorted(filtered, key=_sort_key)


def norm_render_scale(val, allow_default=False):
    if allow_default and (val is None or val == "default"):
        return "default"
    if val in ("native", "off"):
        return "native"
    if val == "0.75":
        return "0.75"
    if val in ("screen", "auto"):
        return "screen"
    return "default" if allow_default else "screen"


def game_config_path(rz, gid):
    return os.path.join(rz, "games", str(gid), "game", "pocketmz.json")


def load_game_config(rz, gid):
    d = _read_json(game_config_path(rz, gid), {})
    return d if isinstance(d, dict) else {}


def save_game_config(rz, gid, patch):
    """Merge patch into existing pocketmz.json preserving all unknown/in-game keys."""
    p = game_config_path(rz, gid)
    with _file_lock(p):
        cur = load_game_config(rz, gid)
        for k, v in (patch or {}).items():
            if v is None or v == "default":
                cur.pop(k, None)
            elif k == "renderScale":
                cur[k] = norm_render_scale(v, allow_default=False)
            else:
                cur[k] = v
        if not cur:
            try:
                if os.path.exists(p):
                    os.unlink(p)
            except OSError:
                pass
            return {}
        atomic_write_json(p, cur)
        return cur


def _main(argv=None):
    ap = argparse.ArgumentParser(prog="pocketmz_meta.py")
    sub = ap.add_subparsers(dest="cmd", required=True)
    rec = sub.add_parser("record")
    rec.add_argument("--meta", required=True)
    rec.add_argument("--id", required=True)
    rec.add_argument("--sec", required=True, type=int)
    rec.add_argument("--ended-at", type=int, default=None)
    args = ap.parse_args(argv)
    if args.cmd == "record":
        record_play_session(args.meta, args.id, args.sec, ended_at=args.ended_at)
    return 0


if __name__ == "__main__":
    sys.exit(_main())
