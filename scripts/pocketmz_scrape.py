#!/usr/bin/env python3
"""Cross-platform offline/online cover & metadata scraper for PocketMZ (pure stdlib)."""

import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.realpath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import pocketmz_meta as pmz_meta

SCRAPE_VERSION = 1
MAX_COVER_BYTES = 2 * 1024 * 1024
MAX_SAMPLES = 5
MAX_SCREENSHOTS = 6
REQUEST_TIMEOUT = 6.0
RATE_LIMIT_SEC = 0.5
COOLDOWN_NOT_FOUND_SEC = 7 * 86400
COOLDOWN_NET_ERR_SEC = 3600
USER_AGENT = "Mozilla/5.0 (compatible; PocketMZ-Scraper/1.0)"

WORK_CODE_RE = re.compile(r"(?<![A-Za-z0-9])((?:RJ|VJ|BJ)\d{6,8})(?!\d)", re.IGNORECASE)
IMAGE_EXTS = ("png", "jpg", "jpeg", "webp")

_last_req_at = 0.0


def extract_work_code(game):
    """Extract RJ/VJ/BJ work code from game dir, id, or title."""
    if not isinstance(game, dict):
        return ""
    gdir = str(game.get("dir") or "")
    candidates = [
        os.path.basename(gdir.rstrip("/\\")),
        gdir,
        str(game.get("id") or ""),
        str(game.get("title") or game.get("name") or ""),
    ]
    for text in candidates:
        if not text:
            continue
        m = WORK_CODE_RE.search(text)
        if m:
            return m.group(1).upper()
    return ""


def detect_image_ext(data):
    """Validate image magic bytes and return canonical extension or None."""
    if not isinstance(data, (bytes, bytearray)) or len(data) < 12:
        return None
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if data[:3] == b"\xff\xd8\xff":
        return "jpg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def scrape_path(lib_dir):
    return os.path.join(lib_dir, "library-scrape.json")


def _empty_scrape_entry():
    return {
        "workCode": "",
        "officialTitle": "",
        "circle": "",
        "tags": [],
        "releaseDate": "",
        "coverFile": "",
        "sampleFiles": [],
        "source": "",
        "fetchedAt": 0,
        "cooldownUntil": 0,
        "lastError": "",
    }


def _norm_scrape_entry(raw):
    e = _empty_scrape_entry()
    if not isinstance(raw, dict):
        return e
    for k in ("workCode", "officialTitle", "circle", "releaseDate", "coverFile", "source", "lastError"):
        v = raw.get(k)
        e[k] = str(v).strip() if v is not None else ""
    tags = raw.get("tags")
    if isinstance(tags, list):
        seen = set()
        out = []
        for t in tags:
            ts = str(t or "").strip()
            if ts and ts not in seen:
                seen.add(ts)
                out.append(ts)
        e["tags"] = out
    sf = raw.get("sampleFiles")
    if isinstance(sf, list):
        seen_s = set()
        out_s = []
        for f in sf:
            fs = str(f or "").strip()
            if fs and fs not in seen_s:
                seen_s.add(fs)
                out_s.append(fs)
        e["sampleFiles"] = out_s[:MAX_SAMPLES]
    for k in ("fetchedAt", "cooldownUntil"):
        try:
            n = int(raw.get(k) or 0)
            e[k] = n if n > 0 else 0
        except (TypeError, ValueError):
            e[k] = 0
    return e


def _norm_scrape(raw):
    out = {"version": SCRAPE_VERSION, "games": {}}
    if not isinstance(raw, dict):
        return out
    gs = raw.get("games")
    if isinstance(gs, dict):
        for gid, ent in gs.items():
            if gid:
                out["games"][str(gid)] = _norm_scrape_entry(ent)
    return out


def load_scrape(lib_dir):
    p = scrape_path(lib_dir)
    return _norm_scrape(pmz_meta._read_json(p))


def save_scrape(lib_dir, data):
    p = scrape_path(lib_dir)
    norm = _norm_scrape(data)
    with pmz_meta._file_lock(p):
        pmz_meta.atomic_write_json(p, norm)
    return norm


def update_scrape_entry(lib_dir, gid, entry):
    p = scrape_path(lib_dir)
    gid = str(gid)
    with pmz_meta._file_lock(p):
        cur = _norm_scrape(pmz_meta._read_json(p))
        cur["games"][gid] = _norm_scrape_entry(entry)
        pmz_meta.atomic_write_json(p, cur)
        return cur


def _nonempty_file(p):
    try:
        return bool(p) and os.path.isfile(p) and os.path.getsize(p) > 0
    except OSError:
        return False


def _find_plain_game_cover(game):
    gdir = str(game.get("dir") or "")
    if not gdir or not os.path.isdir(gdir):
        return None
    www = os.path.join(gdir, "www")
    base = www if os.path.isdir(www) else gdir
    tdir = os.path.join(base, "img", "titles1")
    if os.path.isdir(tdir):
        sys_p = os.path.join(base, "data", "System.json")
        sys_d = pmz_meta._read_json(sys_p)
        t1 = str((sys_d or {}).get("title1Name") or "").strip() if isinstance(sys_d, dict) else ""
        if t1:
            for ext in (".png", ".jpg", ".jpeg", ".webp"):
                cand = os.path.join(tdir, t1 + ext)
                if _nonempty_file(cand):
                    return cand
        try:
            for fn in sorted(os.listdir(tdir)):
                if fn.lower().endswith((".png", ".jpg", ".jpeg", ".webp")):
                    cand = os.path.join(tdir, fn)
                    if _nonempty_file(cand):
                        return cand
        except OSError:
            pass
    idir = os.path.join(base, "icon")
    if os.path.isdir(idir):
        for fn in ("icon.png", "icon.jpg", "icon.jpeg"):
            cand = os.path.join(idir, fn)
            if _nonempty_file(cand):
                return cand
    return None


def default_screenshot_dirs(lib_dir=None):
    cands = []
    env_roms = os.environ.get("POCKETMZ_ROMS")
    if env_roms:
        cands.append(os.path.join(env_roms, "screenshots"))
    cands.extend([
        "/run/sd2/roms/screenshots",
        "/data/roms/screenshots",
        "/storage/roms/screenshots",
    ])
    if lib_dir:
        rz = os.path.dirname(os.path.dirname(os.path.abspath(lib_dir)))
        cands.append(os.path.join(rz, "screenshots"))
    out = []
    seen = set()
    for p in cands:
        if not p or not os.path.isdir(p):
            continue
        rp = os.path.realpath(p)
        if rp not in seen:
            seen.add(rp)
            out.append(p)
    return out


def _find_game_screenshots(gid, screenshot_dirs):
    if not gid or not screenshot_dirs:
        return []
    raw_gid = str(gid)
    safe_gid = re.sub(r"[^A-Za-z0-9._\-\u0080-\uffff]", "_", raw_gid)
    # Match pocketmz-hotkeys.py naming: strips /\\:*?"<>| and truncates to 40 chars
    hk_safe = "".join(c for c in raw_gid if c not in '/\\:*?"<>|').strip()[:40]
    prefixes = tuple({p + "-" for p in (raw_gid, safe_gid, hk_safe) if p})
    found = []
    for d in screenshot_dirs:
        if not d or not os.path.isdir(d):
            continue
        try:
            for fn in os.listdir(d):
                low = fn.lower()
                if not low.endswith((".png", ".jpg", ".jpeg", ".webp")):
                    continue
                if any(fn.startswith(pf) for pf in prefixes):
                    fp = os.path.join(d, fn)
                    if _nonempty_file(fp):
                        try:
                            mt = os.path.getmtime(fp)
                        except OSError:
                            mt = 0.0
                        found.append((mt, fp))
        except OSError:
            pass
    found.sort(key=lambda x: -x[0])
    return [fp for _, fp in found[:MAX_SCREENSHOTS]]


def resolve_preview_images(lib_dir, game, scrape_entry=None, screenshot_dirs=None):
    """Return deduplicated ordered list of (path, kind) for carousel preview.

    kind in ("custom", "cover", "sample", "screenshot", "title").
    """
    if not isinstance(game, dict):
        return []
    gid = str(game.get("id") or "")
    covers_dir = os.path.join(lib_dir, "covers") if lib_dir else ""
    out = []
    seen = set()

    def _add(p, kind):
        if not _nonempty_file(p):
            return
        rp = os.path.realpath(p)
        if rp not in seen:
            seen.add(rp)
            out.append((p, kind))

    if covers_dir and gid:
        # 1. Manual custom cover
        for ext in IMAGE_EXTS:
            _add(os.path.join(covers_dir, "%s.custom.%s" % (gid, ext)), "custom")
        # 2. Online scraped main cover
        cf = str((scrape_entry or {}).get("coverFile") or "").strip()
        if cf and os.path.basename(cf) == cf and cf not in (".", ".."):
            _add(os.path.join(covers_dir, cf), "cover")
        for ext in ("jpg", "png", "webp", "jpeg"):
            _add(os.path.join(covers_dir, "%s.scrape.%s" % (gid, ext)), "cover")
        # 3. Online scraped sample images
        sfs = (scrape_entry or {}).get("sampleFiles") or []
        for sf in sfs:
            sfs_name = str(sf or "").strip()
            if sfs_name and os.path.basename(sfs_name) == sfs_name and sfs_name not in (".", ".."):
                _add(os.path.join(covers_dir, sfs_name), "sample")
        for i in range(1, MAX_SAMPLES + 1):
            for ext in ("jpg", "png", "webp", "jpeg"):
                _add(os.path.join(covers_dir, "%s.sample%d.%s" % (gid, i, ext)), "sample")

    # 4. Player screenshots (newest first, up to 6)
    dirs = screenshot_dirs if screenshot_dirs is not None else default_screenshot_dirs(lib_dir)
    for sp in _find_game_screenshots(gid, dirs):
        _add(sp, "screenshot")

    # 5. Offline extracted primary title image ONLY (at most 1; NEVER cover2 / -2.png / titles2 / pictures)
    title_added = False
    if covers_dir and gid:
        c1 = str(game.get("cover1") or "").strip()
        if c1 and os.path.basename(c1) == c1 and c1 not in (".", "..") and not re.search(r"-[2-9]\d*\.(?:png|jpg|jpeg|webp)$", c1, re.IGNORECASE):
            cand = os.path.join(covers_dir, c1)
            if _nonempty_file(cand):
                _add(cand, "title")
                title_added = True
        if not title_added:
            cand = os.path.join(covers_dir, "%s-1.png" % gid)
            if _nonempty_file(cand):
                _add(cand, "title")
                title_added = True
    if not title_added:
        plain = _find_plain_game_cover(game)
        if plain:
            _add(plain, "title")
    return out


def resolve_cover_path(lib_dir, game, scrape_entry=None):
    """Resolve best cover path: custom > scrape > covers/-1.png > plain img/titles1."""
    if not isinstance(game, dict):
        return None
    gid = str(game.get("id") or "")
    covers_dir = os.path.join(lib_dir, "covers") if lib_dir else ""
    if covers_dir and gid:
        # 1. Manual custom cover
        for ext in IMAGE_EXTS:
            cand = os.path.join(covers_dir, "%s.custom.%s" % (gid, ext))
            if _nonempty_file(cand):
                return cand
        # 2. Online scraped cover
        cf = str((scrape_entry or {}).get("coverFile") or "").strip()
        if cf and os.path.basename(cf) == cf and cf not in (".", ".."):
            cand = os.path.join(covers_dir, cf)
            if _nonempty_file(cand):
                return cand
        for ext in ("jpg", "png", "webp", "jpeg"):
            cand = os.path.join(covers_dir, "%s.scrape.%s" % (gid, ext))
            if _nonempty_file(cand):
                return cand
        # 3. Offline extracted title1 from pocketmz-library.py
        c1 = str(game.get("cover1") or "").strip()
        if c1 and os.path.basename(c1) == c1 and c1 not in (".", ".."):
            cand = os.path.join(covers_dir, c1)
            if _nonempty_file(cand):
                return cand
        cand = os.path.join(covers_dir, "%s-1.png" % gid)
        if _nonempty_file(cand):
            return cand
    # 4. Unencrypted img/titles1 or icon
    return _find_plain_game_cover(game)


def _atomic_write_bytes(path, data):
    parent = os.path.dirname(os.path.abspath(path))
    os.makedirs(parent, exist_ok=True)
    tmp = "%s.tmp.%d" % (path, os.getpid())
    try:
        with open(tmp, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
        pmz_meta._fsync_dir(parent)
    except OSError:
        try:
            if os.path.exists(tmp):
                os.unlink(tmp)
        except OSError:
            pass
        raise


def _remove_old_scrape_covers(covers_dir, gid, keep_name="", prefix_mid=".scrape."):
    if not os.path.isdir(covers_dir):
        return
    prefix = "%s%s" % (gid, prefix_mid)
    try:
        for fn in os.listdir(covers_dir):
            if fn.startswith(prefix) and fn != keep_name:
                try:
                    os.unlink(os.path.join(covers_dir, fn))
                except OSError:
                    pass
    except OSError:
        pass


def _domains_for_code(code):
    if code.startswith("VJ"):
        return ("pro", "maniax")
    if code.startswith("BJ"):
        return ("books", "maniax")
    return ("maniax", "home")


class ScrapeCancelled(Exception):
    """Raised internally when cancel_event is triggered during HTTP/backoff."""


def _rate_limit(cancel_event=None):
    global _last_req_at
    now = time.monotonic()
    wait = RATE_LIMIT_SEC - (now - _last_req_at)
    if wait > 0:
        if cancel_event is not None:
            if cancel_event.wait(wait):
                raise ScrapeCancelled()
        else:
            time.sleep(wait)
    if cancel_event is not None and cancel_event.is_set():
        raise ScrapeCancelled()
    _last_req_at = time.monotonic()


def _http_get(url, opener=None, max_bytes=MAX_COVER_BYTES, cancel_event=None):
    """HTTP GET with rate limit, 6s timeout, and up to 2 retries on transient errors."""
    last_err = None
    for attempt in range(3):
        if cancel_event is not None and cancel_event.is_set():
            raise ScrapeCancelled()
        _rate_limit(cancel_event=cancel_event)
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            if opener is not None:
                resp = opener(req, timeout=REQUEST_TIMEOUT)
            else:
                resp = urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT)
            with resp:
                data = resp.read(max_bytes + 1)
                if len(data) > max_bytes:
                    raise ValueError("response too large (> %d bytes)" % max_bytes)
                return data
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                raise
            last_err = e
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as e:
            last_err = e
        if attempt < 2:
            delay = 1.0 * (2 ** attempt)
            if cancel_event is not None:
                if cancel_event.wait(delay):
                    raise ScrapeCancelled()
            else:
                time.sleep(delay)
    raise last_err


def _normalize_image_url(u):
    s = str(u or "").strip()
    if not s:
        return ""
    if s.startswith("//"):
        return "https:" + s
    if s.startswith("http://"):
        return "https://" + s[7:]
    return s


def _parse_dlsite_product(item, code):
    title = str(item.get("work_name") or "").strip()
    circle = str(item.get("maker_name") or "").strip()
    reg = str(item.get("regist_date") or "").strip()
    release_date = reg[:10] if len(reg) >= 10 else reg
    tags = []
    seen = set()
    for g in (item.get("genres") or []):
        name = str((g or {}).get("name") or "").strip() if isinstance(g, dict) else ""
        if name and name not in seen:
            seen.add(name)
            tags.append(name)
    img_obj = item.get("image_main")
    img_url = _normalize_image_url(img_obj.get("url") if isinstance(img_obj, dict) else "")
    sample_urls = []
    seen_u = set()
    for s in (item.get("image_samples") or []):
        su = _normalize_image_url(s.get("url") if isinstance(s, dict) else s)
        if su and su not in seen_u:
            seen_u.add(su)
            sample_urls.append(su)
            if len(sample_urls) >= MAX_SAMPLES:
                break
    return {
        "workCode": code,
        "officialTitle": title,
        "circle": circle,
        "tags": tags,
        "releaseDate": release_date,
        "imgUrl": img_url,
        "sampleUrls": sample_urls,
    }


def scrape_game(lib_dir, game, force=False, opener=None, now_ts=None, resize_fn=None, cancel_event=None):
    """Scrape single game metadata & cover from DLsite. Returns (status, entry)."""
    gid = str(game.get("id") or "")
    code = extract_work_code(game)
    if not code:
        return "no_code", None

    now = int(now_ts if now_ts is not None else time.time())
    cur_data = load_scrape(lib_dir)
    existing = cur_data["games"].get(gid) or _empty_scrape_entry()

    if cancel_event is not None and cancel_event.is_set():
        return "cancelled", existing

    covers_dir = os.path.join(lib_dir, "covers")
    existing_cf = str(existing.get("coverFile") or "").strip()
    has_cover = bool(existing_cf and os.path.basename(existing_cf) == existing_cf) and _nonempty_file(os.path.join(covers_dir, existing_cf))
    if not force:
        if existing.get("cooldownUntil", 0) > now:
            return "cooldown", existing
        if existing.get("fetchedAt", 0) > 0 and has_cover:
            return "cached", existing

    product = None
    saw_not_found = False
    last_err = ""
    for dom in _domains_for_code(code):
        if cancel_event is not None and cancel_event.is_set():
            return "cancelled", existing
        api_url = "https://www.dlsite.com/%s/api/=/product.json?workno=%s" % (dom, code)
        try:
            raw = _http_get(api_url, opener=opener, max_bytes=512 * 1024, cancel_event=cancel_event)
            arr = json.loads(raw.decode("utf-8"))
            if isinstance(arr, list) and arr and isinstance(arr[0], dict):
                product = _parse_dlsite_product(arr[0], code)
                break
            saw_not_found = True
            last_err = "empty_product"
        except ScrapeCancelled:
            return "cancelled", existing
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                saw_not_found = True
                last_err = "http_%d" % e.code
                continue
            last_err = "http_%d" % e.code
        except Exception as e:
            last_err = str(e) or "network_error"

    if product is None:
        cd = COOLDOWN_NOT_FOUND_SEC if saw_not_found else COOLDOWN_NET_ERR_SEC
        ent = dict(existing)
        ent["workCode"] = code
        ent["cooldownUntil"] = now + cd
        ent["lastError"] = last_err
        update_scrape_entry(lib_dir, gid, ent)
        return ("not_found" if saw_not_found else "error"), ent

    cover_file = existing_cf if (existing_cf and os.path.basename(existing_cf) == existing_cf) else ""
    img_url = product.get("imgUrl") or ""
    if img_url:
        if cancel_event is not None and cancel_event.is_set():
            return "cancelled", existing
        try:
            img_bytes = _http_get(img_url, opener=opener, max_bytes=MAX_COVER_BYTES, cancel_event=cancel_event)
            ext = detect_image_ext(img_bytes)
            if ext is None:
                raise ValueError("invalid_image_magic")
            if resize_fn is not None:
                new_bytes, new_ext = resize_fn(img_bytes, ext)
                if new_bytes and new_ext:
                    img_bytes, ext = new_bytes, new_ext
            cover_file = "%s.scrape.%s" % (gid, ext)
            os.makedirs(covers_dir, exist_ok=True)
            _atomic_write_bytes(os.path.join(covers_dir, cover_file), img_bytes)
            _remove_old_scrape_covers(covers_dir, gid, keep_name=cover_file)
        except ScrapeCancelled:
            return "cancelled", existing
        except urllib.error.HTTPError as e:
            last_err = "cover_http_%d" % e.code
        except Exception as e:
            last_err = "cover_%s" % (str(e) or "err")

    sample_files = []
    for idx, su in enumerate(product.get("sampleUrls") or [], 1):
        if cancel_event is not None and cancel_event.is_set():
            break
        try:
            s_bytes = _http_get(su, opener=opener, max_bytes=MAX_COVER_BYTES, cancel_event=cancel_event)
            s_ext = detect_image_ext(s_bytes)
            if s_ext is None:
                continue
            if resize_fn is not None:
                nb, ne = resize_fn(s_bytes, s_ext)
                if nb and ne:
                    s_bytes, s_ext = nb, ne
            sf_name = "%s.sample%d.%s" % (gid, idx, s_ext)
            os.makedirs(covers_dir, exist_ok=True)
            _atomic_write_bytes(os.path.join(covers_dir, sf_name), s_bytes)
            _remove_old_scrape_covers(covers_dir, gid, keep_name=sf_name, prefix_mid=".sample%d." % idx)
            sample_files.append(sf_name)
        except ScrapeCancelled:
            break
        except Exception:
            continue

    ent = {
        "workCode": code,
        "officialTitle": product["officialTitle"],
        "circle": product["circle"],
        "tags": product["tags"],
        "releaseDate": product["releaseDate"],
        "coverFile": cover_file,
        "sampleFiles": sample_files,
        "source": "dlsite",
        "fetchedAt": now,
        "cooldownUntil": 0,
        "lastError": last_err,
    }
    update_scrape_entry(lib_dir, gid, ent)
    return "ok", ent


def prune_orphan_covers(lib_dir, valid_ids):
    """Remove orphaned .scrape.* covers and metadata entries; NEVER touch .custom.*."""
    valid = {str(x) for x in (valid_ids or [])}
    covers_dir = os.path.join(lib_dir, "covers")
    removed_files = 0
    if os.path.isdir(covers_dir):
        try:
            for fn in os.listdir(covers_dir):
                if ".custom." in fn:
                    continue
                if ".scrape." in fn:
                    gid = fn.split(".scrape.", 1)[0]
                elif re.search(r"\.sample\d+\.", fn):
                    gid = re.split(r"\.sample\d+\.", fn, maxsplit=1)[0]
                else:
                    continue
                if gid not in valid:
                    try:
                        os.unlink(os.path.join(covers_dir, fn))
                        removed_files += 1
                    except OSError:
                        pass
        except OSError:
            pass
    p = scrape_path(lib_dir)
    removed_entries = 0
    if os.path.isfile(p):
        with pmz_meta._file_lock(p):
            cur = _norm_scrape(pmz_meta._read_json(p))
            stale = [gid for gid in cur["games"] if gid not in valid]
            if stale:
                for gid in stale:
                    del cur["games"][gid]
                pmz_meta.atomic_write_json(p, cur)
                removed_entries = len(stale)
    return removed_files, removed_entries
