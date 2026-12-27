#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""PocketMZ: build the game list for the menu (runs on the handheld, system python3).

Usage: pocketmz-library.py [out dir]      default /storage/pocketmz/launcher/library
Writes <out>/library.json and title-screen covers <out>/covers/<id>-1.png / -2.png (title1 and
title2 images, decrypted when the game encrypts its images). Game folders are only read.

Games: folders under /storage/roms/rpgmaker and /storage/roms/easyrpg (up to 4 levels) with
index.html + js/rmmz_core.js (MZ) or package.json + www/index.html + www/js/rpg_core.js (MV).
Category: a first-level folder that holds 2 or more games (e.g. rpgmaker/RPG/...); a folder that
only wraps one game is not a category. Folders with index.html but no js/ next to a large
Game.exe are listed as "needs conversion" (scripts packed into the exe; convert on a PC).
id: DLsite code in the path (RJ/VJ/BJ + 6-8 digits), else folder name + md5 of the path (the
same as pocketmz-scan.sh, so saves in /storage/pocketmz/games/<id>/ match).
"""
import glob, hashlib, json, os, re, sys, time, urllib.request

RZ = os.environ.get("POCKETMZ_DATA", "/storage/pocketmz")   # data dir (games/<id>/run.log)
LAUNCH_DIR = os.environ.get("POCKETMZ_RPGMZ_DIR", os.path.join(os.environ.get("POCKETMZ_ROMS") or "/storage/roms", "rpgmz"))
ES_CFG_GLOBS = (
    "/storage/.config/emulationstation/es_systems.cfg",
    "/storage/.config/emulationstation/es_systems_*.cfg",
    "/usr/config/emulationstation/es_systems*.cfg",
    "/etc/emulationstation/es_systems*.cfg",
)


def _dir_key(path):
    """Stable directory identity key: (st_dev, st_ino), falling back to normalized realpath."""
    try:
        st = os.stat(path)
        if st.st_ino:
            return ("ino", st.st_dev, st.st_ino)
    except OSError:
        pass
    return ("path", os.path.normcase(os.path.realpath(path)))


def _canonical_root(path):
    """Resolve symlinks and restore the actual on-disk case of the leaf directory."""
    rp = os.path.realpath(path)
    parent, leaf = os.path.split(rp)
    if not parent or not leaf:
        return rp
    try:
        st = os.stat(rp)
        entries = os.listdir(parent)
    except OSError:
        return rp
    if leaf in entries:
        return rp
    low = leaf.lower()
    matches = []
    for name in entries:
        if name.lower() != low:
            continue
        cand = os.path.join(parent, name)
        try:
            cst = os.stat(cand)
            if (cst.st_dev, cst.st_ino) == (st.st_dev, st.st_ino):
                matches.append(cand)
        except OSError:
            pass
    if matches:
        matches.sort(key=lambda c: (0 if os.path.basename(c) == low else 1, os.path.basename(c)))
        return matches[0]
    return rp


def dedup_roots(roots):
    """Deduplicate (kind, root_dir) pairs by (st_dev, st_ino) while preserving priority."""
    out = []
    idx_by_key = {}
    for kind, root in roots:
        if not root or not os.path.isdir(root):
            continue
        canon = _canonical_root(root)
        key = _dir_key(canon)
        if key in idx_by_key:
            pos = idx_by_key[key]
            prev_kind, prev_root = out[pos]
            if prev_kind == kind and os.path.basename(canon).islower() and not os.path.basename(prev_root).islower():
                out[pos] = (kind, canon)
            continue
        idx_by_key[key] = len(out)
        out.append((kind, canon))
    return out


BANANA_ROM_BASES = (
    "/run/sd2/roms",
    "/data/roms",
    "/run/sd2",
    "/data",
)


def _is_bananaos():
    v = os.environ.get("PMZ_BANANAOS", "").strip().lower()
    if v in ("1", "true", "yes"):
        return True
    if v in ("0", "false", "no"):
        return False
    return (
        os.environ.get("PMZ_DUAL_SCREEN", "").strip() == "1"
        or os.path.isfile("/etc/banana/board")
        or os.path.isdir("/run/banana")
    )


def _detect_roots():
    base = os.environ.get("POCKETMZ_ROMS", "").strip()
    cands = []
    if _is_bananaos():
        if base and base not in BANANA_ROM_BASES:
            cands.append(base)
        cands.extend(BANANA_ROM_BASES)
    elif base:
        cands.append(base)
    cands += [
        "/storage/roms",
        "/userdata/roms",
        "/mnt/union/ROMS",
        "/mnt/sdcard/ROMS",
        "/mnt/sdcard/Roms",
        "/mnt/sdcard/roms",
        "/mnt/mmc/ROMS",
        "/mnt/mmc/Roms",
        "/mnt/mmc/roms",
        "/roms",
        "/roms2",
    ]
    raw = []
    targets = {"rpgmaker": "rpgmaker", "easyrpg": "easyrpg"}
    for b in cands:
        if not b or not os.path.isdir(b):
            continue
        try:
            entries = sorted(os.listdir(b), key=lambda s: (0 if s.islower() else 1, s))
        except OSError:
            continue
        seen_kinds = set()
        for name in entries:
            kind = targets.get(name.lower())
            if not kind or kind in seen_kinds:
                continue
            p = os.path.join(b, name)
            if os.path.isdir(p):
                seen_kinds.add(kind)
                raw.append((kind, p))
    return dedup_roots(raw) or [("rpgmaker", "/storage/roms/rpgmaker"), ("easyrpg", "/storage/roms/easyrpg")]


ROOTS = _detect_roots()
FORCE_SCAN = "--force" in sys.argv[1:]
_POS_ARGS = [a for a in sys.argv[1:] if not a.startswith("-")]
OUT = _POS_ARGS[0] if _POS_ARGS else os.path.join(RZ, "launcher", "library")
WORK_CODE_RE = re.compile(r"(?<![A-Za-z0-9])((?:RJ|VJ|BJ)\d{6,8})(?!\d)", re.IGNORECASE)
SKIP = {"img", "audio", "movies", "effects", "fonts", "save", "locales", "swiftshader", "data", "js", "css", "icon",
        # asset folders of RPG Maker 2000/2003 games (EasyRPG) living in the same roms folders
        "Backdrop", "Battle", "Battle2", "BattleCharSet", "BattleWeapon", "CharSet", "ChipSet", "FaceSet",
        "Frame", "GameOver", "Monster", "Movie", "Music", "Panorama", "Picture", "Sound", "System",
        "System2", "Title"}
MV_HEADER_LEN = 16


def game_id(path):
    p = os.path.normpath(str(path or "")).rstrip("/\\")
    base = os.path.basename(p)
    if base.lower() in ("www", "game"):
        parent = os.path.basename(os.path.dirname(p))
        if parent:
            base = parent
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f\x7f]', "_", base)
    name = name.lstrip(" ").rstrip(" .")
    if not name:
        return "game"
    raw = name.encode("utf-8")
    if len(raw) > 180:
        h = hashlib.sha1(raw).hexdigest()[:8]
        out = []
        b = 0
        for ch in name:
            cb = len(ch.encode("utf-8"))
            if b + cb > 171:
                break
            out.append(ch)
            b += cb
        prefix = "".join(out).rstrip(" .") or "game"
        name = f"{prefix}_{h}"
    return name


def walk_games(top, max_depth):
    """(game dir, web dir, kind) for every game in top and below, at most max_depth levels down."""
    found = []
    base = top.rstrip(os.sep).count(os.sep)
    for d, dirs, files in os.walk(top):
        depth = d.rstrip(os.sep).count(os.sep) - base
        dirs[:] = [x for x in dirs if x not in SKIP and not x.startswith(".")] if depth < max_depth else []
        if "index.html" not in files:
            continue
        if os.path.isfile(os.path.join(d, "js", "rmmz_core.js")):
            found.append((d, d, "MZ"))
            dirs[:] = []
        elif os.path.basename(d) == "www" and os.path.isfile(os.path.join(d, "js", "rpg_core.js")) \
                and os.path.isfile(os.path.join(os.path.dirname(d), "package.json")):
            found.append((os.path.dirname(d), d, "MV"))
            dirs[:] = []
        elif not os.path.isdir(os.path.join(d, "js")):
            exe = os.path.join(d, "Game.exe")
            if os.path.isfile(exe) and os.path.getsize(exe) > 20 * 1024 * 1024:
                found.append((d, d, "packed"))
    return found


def _clamp_gid_bytes(prefix, suffix):
    raw = (prefix + suffix).encode("utf-8")
    if len(raw) <= 180:
        return prefix + suffix
    budget = max(1, 180 - len(suffix.encode("utf-8")))
    out = []
    b = 0
    for ch in prefix:
        cb = len(ch.encode("utf-8"))
        if b + cb > budget:
            break
        out.append(ch)
        b += cb
    trimmed = "".join(out).rstrip(" .") or "game"
    return trimmed + suffix


def disambiguate_game_id(base_gid, canon_gdir, root, used_gids):
    """Keep base_gid for the first directory (100% legacy save compatibility); disambiguate collisions."""
    if base_gid not in used_gids:
        used_gids.add(base_gid)
        return base_gid
    m = WORK_CODE_RE.search(str(canon_gdir or ""))
    if m:
        code = m.group(1).upper()
        cand = _clamp_gid_bytes(base_gid, "_" + code)
        if cand not in used_gids:
            used_gids.add(cand)
            return cand
    try:
        rel = os.path.relpath(canon_gdir, root).replace("\\", "/")
    except ValueError:
        rel = str(canon_gdir or "").replace("\\", "/")
    h = hashlib.sha1(rel.encode("utf-8", "surrogateescape")).hexdigest()[:6]
    cand = _clamp_gid_bytes(base_gid, "_" + h)
    n = 2
    while cand in used_gids:
        cand = _clamp_gid_bytes(base_gid, f"_{h}_{n}")
        n += 1
    used_gids.add(cand)
    return cand


def _tree_mtime_sig(top, max_depth=3):
    """Deterministic fingerprint of non-SKIP directory mtimes up to max_depth."""
    h = hashlib.sha1()
    base = top.rstrip(os.sep).count(os.sep)
    for d, dirs, _ in os.walk(top):
        depth = d.rstrip(os.sep).count(os.sep) - base
        dirs[:] = sorted(x for x in dirs if x not in SKIP and not x.startswith(".")) if depth < max_depth else []
        try:
            st = os.stat(d)
            mt = getattr(st, "st_mtime_ns", int(st.st_mtime * 1e9))
        except OSError:
            mt = 0
        rel = os.path.relpath(d, top).replace("\\", "/")
        h.update(f"{rel}:{mt}\n".encode("utf-8", "surrogateescape"))
    return h.hexdigest()[:16]


def _cached_game_entry_valid(g):
    if not isinstance(g, (list, tuple)) or not g or not os.path.isdir(g[0]):
        return False
    kind = g[2] if len(g) > 2 else ""
    if kind == "packed":
        gdir = g[0]
        if os.path.isfile(os.path.join(gdir, "js", "rmmz_core.js")) or os.path.isfile(os.path.join(gdir, "www", "js", "rpg_core.js")):
            return False
    return True


def find_games(root, cache, new_cache, force=False):
    """Games below root (at most 4 levels). Walking big game folders on the exFAT card is slow
    (~13 s after a game pushed the directory cache out), so the result per first-level folder is
    cached by its non-SKIP directory tree mtime fingerprint."""
    found = []
    try:
        entries = sorted(os.scandir(root), key=lambda e: e.name)
    except OSError:
        return found
    for e in entries:
        if e.name.startswith(".") or e.name in SKIP or not e.is_dir():
            continue
        try:
            mtime = e.stat().st_mtime
        except OSError:
            continue
        sig = _tree_mtime_sig(e.path, 3)
        c = None if force else cache.get(e.path)
        if c and c.get("mtime") == mtime and c.get("sig") == sig and all(_cached_game_entry_valid(g) for g in c.get("found") or []):
            sub = [tuple(g) for g in c["found"]]
        else:
            sub = walk_games(e.path, 3)
        new_cache[e.path] = {"mtime": mtime, "sig": sig, "found": [list(g) for g in sub]}
        found.extend(sub)
    return found


def read_json(path):
    try:
        with open(path, encoding="utf-8-sig") as f:
            return json.load(f)
    except Exception:
        return None


def decrypt(data, key_hex):
    """RPG Maker MV/MZ image: 16 byte header, then the first 16 bytes XOR the key."""
    if not data[:5] == b"RPGMV":
        return data
    body = bytearray(data[MV_HEADER_LEN:])
    key = bytes.fromhex(key_hex)
    for i in range(min(16, len(body))):
        body[i] ^= key[i % len(key)]
    return bytes(body)


def cover(web, system, name, folder, out_file):
    """Copy img/<folder>/<name> (decrypted) to out_file when it is missing or older.

    If folder == 'titles1' and name is empty/missing, falls back to at most 1 image in titles1/.
    """
    img = os.path.join(web, "img", folder)
    if not os.path.isdir(img):
        return None
    src = None
    if name:
        for ext in (".png", ".png_", ".rpgmvp"):
            cand = os.path.join(img, name + ext)
            if os.path.isfile(cand):
                src = cand
                break
    if not src and folder == "titles1":
        try:
            for fn in sorted(os.listdir(img)):
                if fn.lower().endswith((".png", ".png_", ".rpgmvp")):
                    cand = os.path.join(img, fn)
                    if os.path.isfile(cand):
                        src = cand
                        break
        except OSError:
            return None
    if not src:
        return None
    try:
        if not os.path.isfile(out_file) or os.path.getmtime(out_file) < os.path.getmtime(src):
            with open(src, "rb") as f:
                data = f.read()
            if not src.endswith(".png"):
                key = (system or {}).get("encryptionKey") or ""
                if not re.fullmatch(r"[0-9a-fA-F]{32}", key):
                    return None
                data = decrypt(data, key)
            if not data.startswith(b"\x89PNG"):
                return None
            tmp = out_file + ".tmp"
            with open(tmp, "wb") as f:
                f.write(data)
            os.replace(tmp, out_file)
        return os.path.basename(out_file)
    except OSError:
        return None


def _handheld_hotkeys_enabled():
    if os.environ.get("POCKETMZ_HANDHELD_HOTKEYS", "").strip() == "1":
        return True
    return os.path.isfile(os.path.join(RZ, ".handheld-hotkeys"))


def _es_rpgmz_enabled(launch_dir, cfg_globs=None):
    if os.path.isdir(launch_dir):
        return True
    for pattern in (cfg_globs or ES_CFG_GLOBS):
        for cfg in glob.glob(pattern):
            try:
                with open(cfg, "r", encoding="utf-8", errors="ignore") as f:
                    if "<name>rpgmz</name>" in f.read():
                        return True
            except OSError:
                pass
    return False


def _should_sync_rpgmz(launch_dir=None, cfg_globs=None):
    target = launch_dir if launch_dir is not None else LAUNCH_DIR
    return _handheld_hotkeys_enabled() and _es_rpgmz_enabled(target, cfg_globs=cfg_globs)


def _safe_rpgmz_name(title, gid):
    s = re.sub(r'[/\\:*?"<>|]', "", title or "")
    s = re.sub(r" +", " ", s).lstrip(". ").strip()
    s = s[:80].strip()
    return s or gid


def _parse_rpgmz(fpath):
    gdir, gid = "", ""
    try:
        with open(fpath, "r", encoding="utf-8", errors="replace") as lf:
            for ln in lf:
                ln = ln.strip()
                if ln.startswith("dir="):
                    gdir = ln[4:]
                elif ln.startswith("id="):
                    gid = ln[3:]
    except OSError:
        pass
    return gdir, gid


def _reload_es():
    try:
        with urllib.request.urlopen("http://127.0.0.1:1234/reloadgames", timeout=1.5):
            pass
    except Exception:
        pass


def _write_rpgmz(fpath, kind, title, gdir, gid, runner_path):
    content = (
        f"# RPG Maker {kind}: {title} - started by {runner_path}. Exit: F2+Start.\n"
        f"dir={gdir}\n"
        f"id={gid}\n"
    )
    tmp = fpath + ".tmp"
    with open(tmp, "wb") as f:
        f.write(content.encode("utf-8"))
    os.replace(tmp, fpath)


def sync_rpgmz_launchers(games, launch_dir=None, cfg_globs=None, runner_path=None):
    """Sync /storage/roms/rpgmz/*.rpgmz for GKD handheld ES mode; no-op for external Port mode."""
    target = launch_dir if launch_dir is not None else LAUNCH_DIR
    if not _should_sync_rpgmz(target, cfg_globs=cfg_globs):
        return None
    try:
        os.makedirs(target, exist_ok=True)
    except OSError:
        return None

    runner = runner_path or os.path.join(RZ, "pocketmz-run.sh")
    runnable = [g for g in games if g.get("kind") in ("MV", "MZ") and g.get("dir") and g.get("id")]
    wanted_by_key = {}
    for g in runnable:
        wanted_by_key[_dir_key(g["dir"])] = g

    added = updated = removed = 0
    matched_keys = set()
    used_names = set()

    for fn in sorted(os.listdir(target)):
        if not fn.endswith(".rpgmz"):
            continue
        fpath = os.path.join(target, fn)
        if not os.path.isfile(fpath):
            continue
        raw_dir, raw_id = _parse_rpgmz(fpath)
        if not raw_dir or not os.path.isdir(raw_dir):
            try:
                os.unlink(fpath)
                removed += 1
            except OSError:
                pass
            continue
        fkey = _dir_key(raw_dir)
        if fkey in matched_keys:
            try:
                os.unlink(fpath)
                removed += 1
            except OSError:
                pass
            continue
        g = wanted_by_key.get(fkey)
        if not g:
            used_names.add(fn)
            continue
        matched_keys.add(fkey)
        used_names.add(fn)
        if raw_dir == g["dir"] and raw_id == g["id"]:
            continue
        try:
            _write_rpgmz(fpath, g["kind"], g["title"], g["dir"], g["id"], runner)
            updated += 1
        except OSError:
            pass

    for g in runnable:
        gkey = _dir_key(g["dir"])
        if gkey in matched_keys:
            continue
        base = _safe_rpgmz_name(g["title"], g["id"])
        fn = base + ".rpgmz"
        if fn in used_names or os.path.exists(os.path.join(target, fn)):
            fn = f"{base} ({g['id']}).rpgmz"
            if fn in used_names or os.path.exists(os.path.join(target, fn)):
                fn = f"{g['id']}.rpgmz"
        fpath = os.path.join(target, fn)
        try:
            _write_rpgmz(fpath, g["kind"], g["title"], g["dir"], g["id"], runner)
            added += 1
            matched_keys.add(gkey)
            used_names.add(fn)
        except OSError:
            pass

    if added or updated or removed:
        _reload_es()
    return (added, updated, removed)


def main():
    os.makedirs(os.path.join(OUT, "covers"), exist_ok=True)
    cache_file = os.path.join(OUT, "scan-cache.json")
    raw_cache = read_json(cache_file) or {}
    cache = {} if FORCE_SCAN else (raw_cache.get("entries") if raw_cache.get("id_schema") == 2 and isinstance(raw_cache.get("entries"), dict) else {})
    new_cache = {}
    games, seen_paths, seen_keys, used_gids = [], set(), set(), set()
    for root_name, root in dedup_roots(ROOTS):
        if not os.path.isdir(root):
            continue
        found = find_games(root, cache, new_cache, force=FORCE_SCAN)
        # categories: first-level folders holding 2+ games
        first = {}
        for gdir, _, _ in found:
            rel = os.path.relpath(gdir, root).split(os.sep)
            if len(rel) > 1 and rel[0] not in (".", ".."):
                first[rel[0]] = first.get(rel[0], 0) + 1
        for gdir, web, kind in found:
            if gdir in seen_paths:
                continue
            canon_gdir = _canonical_root(gdir)
            gkey = _dir_key(canon_gdir)
            if canon_gdir in seen_paths or gkey in seen_keys:
                continue
            seen_paths.add(gdir)
            seen_paths.add(canon_gdir)
            seen_keys.add(gkey)
            gid = disambiguate_game_id(game_id(canon_gdir), canon_gdir, root, used_gids)
            rel = os.path.relpath(gdir, root).split(os.sep)
            category = rel[0] if len(rel) > 1 and rel[0] not in (".", "..") and first.get(rel[0], 0) >= 2 else ""
            system = read_json(os.path.join(web, "data", "System.json")) if kind != "packed" else None
            title = ((system or {}).get("gameTitle") or "").split(" | ")[0].strip() or os.path.basename(canon_gdir)
            adv = (system or {}).get("advanced") or {}
            log = os.path.join(RZ, "games", gid, "run.log")
            entry = {
                "id": gid, "title": title, "kind": kind, "dir": canon_gdir, "root": root_name,
                "category": category, "folder": os.path.basename(canon_gdir),
                "locale": (system or {}).get("locale", ""),
                "width": adv.get("screenWidth") or (816 if kind == "MZ" else 816),
                "height": adv.get("screenHeight") or 624,
                "lastPlayed": int(os.path.getmtime(log)) if os.path.isfile(log) else 0,
                "needsConversion": kind == "packed",
            }
            if system:
                entry["cover1"] = cover(web, system, system.get("title1Name"), "titles1",
                                        os.path.join(OUT, "covers", gid + "-1.png"))
                entry["cover2"] = None
            mf_path = os.path.join(canon_gdir, "pocketmz.manifest.json")
            if os.path.isfile(mf_path):
                mf = read_json(mf_path)
                if isinstance(mf, dict):
                    entry["converted"] = True
                    if mf.get("rating") in ("green", "yellow", "red"):
                        entry["rating"] = mf["rating"]
                    if isinstance(mf.get("recommended"), dict):
                        entry["recommended"] = {
                            "runtime": mf["recommended"].get("runtime"),
                            "renderScale": mf["recommended"].get("renderScale"),
                        }
            games.append(entry)
    sync_res = sync_rpgmz_launchers(games)
    # Also surface stale .rpgmz launchers whose original game folder is gone (only in ES .rpgmz sync mode)
    launch_dir = LAUNCH_DIR
    seen_ids = {g["id"] for g in games}
    seen_titles = {g["title"] for g in games if g.get("title")}
    seen_folders = set()
    for g in games:
        if g.get("folder"):
            seen_folders.add(g["folder"])
        if g.get("dir"):
            seen_folders.add(os.path.basename(os.path.normpath(g["dir"]).rstrip("/\\")))
    if sync_res is not None and os.path.isdir(launch_dir):
        for fn in sorted(os.listdir(launch_dir)):
            if not fn.endswith(".rpgmz"):
                continue
            fpath = os.path.join(launch_dir, fn)
            if not os.path.isfile(fpath):
                continue
            gdir, gid = _parse_rpgmz(fpath)
            if gdir and os.path.isdir(gdir):
                continue
            if not gid:
                gid = game_id(gdir) if gdir else os.path.splitext(fn)[0]
            stem = os.path.splitext(fn)[0]
            gfolder = os.path.basename(os.path.normpath(gdir).rstrip("/\\")) if gdir else ""
            if gid in seen_ids or stem in seen_titles or (gfolder and gfolder in seen_folders):
                continue
            seen_ids.add(gid)
            log = os.path.join(RZ, "games", gid, "run.log")
            games.append({
                "id": gid, "title": stem, "kind": "missing",
                "dir": gdir, "launcher": fpath, "root": "rpgmz", "category": "",
                "folder": os.path.basename(gdir) if gdir else fn, "locale": "",
                "width": 0, "height": 0,
                "lastPlayed": int(os.path.getmtime(log)) if os.path.isfile(log) else 0,
                "needsConversion": False, "missing": True,
            })
    games.sort(key=lambda g: (g["category"], g["title"]))
    lib_file = os.path.join(OUT, "library.json")
    old = read_json(lib_file)
    if not (old and old.get("id_schema") == 2 and old.get("games") == games):     # unchanged: no rewrite (the menu reloads on change)
        data = {"id_schema": 2, "generated": int(time.time()), "games": games}
        tmp = lib_file + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
        os.replace(tmp, lib_file)
    try:
        with open(cache_file + ".tmp", "w", encoding="utf-8") as f:
            json.dump({"id_schema": 2, "entries": new_cache}, f, ensure_ascii=False)
        os.replace(cache_file + ".tmp", cache_file)
    except OSError:
        pass
    if sync_res is not None:
        print("%d games (rpgmz +%d ~%d -%d)" % (len(games), sync_res[0], sync_res[1], sync_res[2]))
    else:
        print("%d games" % len(games))


if __name__ == "__main__":
    main()
