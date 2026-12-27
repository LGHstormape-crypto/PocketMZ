"""Linux case-sensitivity asset reference auditor & safe two-step renamer."""

import json
import os
import re

from .decrypt import find_web_root
from .winpath import win_long_path

IMG_EXTS = (".png", ".jpg", ".jpeg", ".webp")
AUDIO_EXTS = (".ogg", ".m4a", ".wav", ".mp3")
IMG_ALL_EXTS = IMG_EXTS + (".rpgmvp", ".png_")
AUDIO_ALL_EXTS = AUDIO_EXTS + (".rpgmvo", ".ogg_", ".rpgmvm", ".m4a_")

PLUGIN_LIST_RE = re.compile(r"var\s+\$plugins\s*=\s*(\[.*?\]);", re.S)
EXPLICIT_MEDIA_RE = re.compile(r"^(img|audio)/([A-Za-z0-9_]+)/([^\s\"'<>|*?\\]+)$", re.I)

# Standard RPG Maker MV/MZ JSON keys referencing img/<folder>/<name> or audio/<folder>/<name>
# Note: battlerName is routed contextually (Actors -> sv_actors; Enemies -> sv_enemies if optSideView else enemies).
IMG_FIELD_FOLDERS = {
    "characterName": "characters",
    "faceName": "faces",
    "tilesetNames": "tilesets",
    "title1Name": "titles1",
    "title2Name": "titles2",
    "battleback1Name": "battlebacks1",
    "battleback2Name": "battlebacks2",
    "parallaxName": "parallaxes",
    "animation1Name": "animations",
    "animation2Name": "animations",
}
AUDIO_FIELD_DIRS = ("bgm", "bgs", "me", "se")


def _build_disk_map(web_root):
    """Build exact-case and lower-case maps of files under img/, audio/, js/plugins/."""
    exact = set()
    by_lower = {}  # lower_rel -> list of real_rel
    lp_root = win_long_path(web_root)
    for sub in ("img", "audio", os.path.join("js", "plugins")):
        base = os.path.join(lp_root, sub)
        if not os.path.isdir(base):
            continue
        for root, _, files in os.walk(base):
            for fn in files:
                rel = os.path.relpath(os.path.join(root, fn), lp_root).replace("\\", "/")
                exact.add(rel)
                by_lower.setdefault(rel.lower(), []).append(rel)
    return exact, by_lower


def _collect_refs_from_obj(obj, refs, parent_key="", file_key="", opt_side_view=False):
    if isinstance(obj, dict):
        # Audio objects: { name, pan, pitch, volume }
        if parent_key in ("bgm", "bgs", "me", "se", "titleBgm", "battleBgm", "victoryMe", "defeatMe", "gameoverMe", "ship", "boat", "airship"):
            nm = obj.get("name")
            if isinstance(nm, str) and nm:
                if parent_key == "se" or parent_key.endswith("Se"):
                    folder = "se"
                elif "Me" in parent_key or parent_key == "me":
                    folder = "me"
                elif "bgs" in parent_key.lower():
                    folder = "bgs"
                else:
                    folder = "bgm"
                refs.add(("audio", folder, nm))
        for k, v in obj.items():
            if k == "battlerName":
                if isinstance(v, str) and v:
                    if file_key == "actors.json":
                        refs.add(("img", "sv_actors", v))
                    elif opt_side_view:
                        refs.add(("img_fb", ("sv_enemies", "enemies"), v))
                    else:
                        refs.add(("img", "enemies", v))
            elif k in IMG_FIELD_FOLDERS:
                folder = IMG_FIELD_FOLDERS[k]
                if isinstance(v, str) and v:
                    refs.add(("img", folder, v))
                elif isinstance(v, list):
                    for item in v:
                        if isinstance(item, str) and item:
                            refs.add(("img", folder, item))
            elif k == "sounds" and isinstance(v, list):
                for s in v:
                    if isinstance(s, dict) and isinstance(s.get("name"), str) and s["name"]:
                        refs.add(("audio", "se", s["name"]))
            else:
                _collect_refs_from_obj(v, refs, k, file_key=file_key, opt_side_view=opt_side_view)
    elif isinstance(obj, list):
        # Event command lists
        for item in obj:
            if isinstance(item, dict) and isinstance(item.get("code"), int) and isinstance(item.get("parameters"), list):
                code = item["code"]
                params = item["parameters"]
                if code == 231 and len(params) >= 2 and isinstance(params[1], str) and params[1]:
                    refs.add(("img", "pictures", params[1]))
                elif code in (241, 245, 249, 250) and params and isinstance(params[0], dict):
                    nm = params[0].get("name")
                    if isinstance(nm, str) and nm:
                        folder = {241: "bgm", 245: "bgs", 249: "me", 250: "se"}[code]
                        refs.add(("audio", folder, nm))
                elif code in (132, 133, 139) and params and isinstance(params[0], dict):
                    nm = params[0].get("name")
                    if isinstance(nm, str) and nm:
                        folder = "bgm" if code == 132 else "me"
                        refs.add(("audio", folder, nm))
                elif code == 140 and len(params) >= 2 and isinstance(params[1], dict):
                    nm = params[1].get("name")
                    if isinstance(nm, str) and nm:
                        refs.add(("audio", "bgm", nm))
                elif code == 283:
                    if len(params) >= 1 and isinstance(params[0], str) and params[0]:
                        refs.add(("img", "battlebacks1", params[0]))
                    if len(params) >= 2 and isinstance(params[1], str) and params[1]:
                        refs.add(("img", "battlebacks2", params[1]))
                elif code == 284 and len(params) >= 1 and isinstance(params[0], str) and params[0]:
                    refs.add(("img", "parallaxes", params[0]))
                elif code == 322:
                    if len(params) >= 2 and isinstance(params[1], str) and params[1]:
                        refs.add(("img", "characters", params[1]))
                    if len(params) >= 4 and isinstance(params[3], str) and params[3]:
                        refs.add(("img", "faces", params[3]))
                    if len(params) >= 6 and isinstance(params[5], str) and params[5]:
                        refs.add(("img", "sv_actors", params[5]))
                elif code == 205 and len(params) >= 2 and isinstance(params[1], dict):
                    mr_list = params[1].get("list")
                    if isinstance(mr_list, list):
                        for sub in mr_list:
                            if not isinstance(sub, dict):
                                continue
                            sc = sub.get("code")
                            sp = sub.get("parameters")
                            if not isinstance(sp, list) or not sp:
                                continue
                            if sc == 41 and isinstance(sp[0], str) and sp[0]:
                                refs.add(("img", "characters", sp[0]))
                            elif sc == 44 and isinstance(sp[0], dict):
                                nm = sp[0].get("name")
                                if isinstance(nm, str) and nm:
                                    refs.add(("audio", "se", nm))
            _collect_refs_from_obj(item, refs, parent_key, file_key=file_key, opt_side_view=opt_side_view)


def _walk_plugin_param_strings(val, out_strings, depth=0):
    if depth > 8:
        return
    if isinstance(val, dict):
        for v in val.values():
            _walk_plugin_param_strings(v, out_strings, depth + 1)
    elif isinstance(val, list):
        for v in val:
            _walk_plugin_param_strings(v, out_strings, depth + 1)
    elif isinstance(val, str):
        s = val.strip()
        if not s:
            return
        if (s[0] == "[" and s[-1] == "]") or (s[0] == "{" and s[-1] == "}"):
            try:
                parsed = json.loads(s)
                _walk_plugin_param_strings(parsed, out_strings, depth + 1)
                return
            except ValueError:
                pass
        out_strings.append(s)


def _collect_plugin_refs(web_root):
    """Return (plugin_script_refs, plugin_param_strings) from enabled plugins."""
    out = set()
    param_strings = []
    pjs = os.path.join(web_root, "js", "plugins.js")
    lp_pjs = win_long_path(pjs)
    if not os.path.isfile(lp_pjs):
        return out, param_strings
    try:
        with open(lp_pjs, "r", encoding="utf-8-sig", errors="replace") as f:
            txt = f.read()
        m = PLUGIN_LIST_RE.search(txt)
        if not m:
            return out, param_strings
        arr = json.loads(m.group(1))
        for p in arr:
            if isinstance(p, dict) and p.get("status") and p.get("name"):
                out.add(("plugin", "js/plugins", str(p["name"])))
                params = p.get("parameters")
                if isinstance(params, dict):
                    _walk_plugin_param_strings(params, param_strings)
    except Exception:
        pass
    return out, param_strings


def _build_media_stem_index(by_lower):
    """Map lowercased media stem (relative to img/<folder>/ or audio/<folder>/) -> list of (prefix, real_rel, ext)."""
    stem_idx = {}
    for low_rel, reals in by_lower.items():
        if not (low_rel.startswith("img/") or low_rel.startswith("audio/")):
            continue
        parts = low_rel.split("/", 2)
        if len(parts) < 3:
            continue
        kind, folder, rest = parts[0], parts[1], parts[2]
        exts = IMG_ALL_EXTS if kind == "img" else AUDIO_ALL_EXTS
        for ext in exts:
            if rest.endswith(ext):
                stem_low = rest[: len(rest) - len(ext)]
                if stem_low:
                    prefix = "%s/%s/" % (kind, folder)
                    for r in reals:
                        stem_idx.setdefault(stem_low, []).append((prefix, r, ext))
                break
    return stem_idx


def _safe_rename_entry(parent_dir, cur_name, want_name):
    """Two-step case-only rename with rollback on step-2 failure."""
    src = os.path.join(parent_dir, cur_name)
    dst = os.path.join(parent_dir, want_name)
    lp_src = win_long_path(src)
    lp_dst = win_long_path(dst)
    if cur_name == want_name:
        return
    # Avoid silently clobbering a distinct existing entry on case-sensitive FS
    if cur_name.lower() != want_name.lower() and os.path.exists(lp_dst):
        raise FileExistsError("target already exists: %s" % dst)
    if os.path.exists(lp_dst):
        same = False
        try:
            same = os.path.samefile(lp_src, lp_dst)
        except OSError:
            same = False
        if not same:
            raise FileExistsError("distinct case-colliding target exists: %s" % dst)
    tmp = src + ".~pmzc"
    seq = 1
    while os.path.exists(win_long_path(tmp)):
        tmp = "%s.~pmzc%d" % (src, seq)
        seq += 1
    lp_tmp = win_long_path(tmp)
    os.rename(lp_src, lp_tmp)
    try:
        os.rename(lp_tmp, lp_dst)
    except OSError:
        if os.path.exists(lp_tmp) and not os.path.exists(lp_src):
            try:
                os.rename(lp_tmp, lp_src)
            except OSError:
                pass
        raise


def _two_step_rename(web_root, real_rel, target_rel):
    """Rename mismatched parent directories and leaf file step-by-step with rollback."""
    real_parts = real_rel.replace("\\", "/").split("/")
    target_parts = target_rel.replace("\\", "/").split("/")
    if len(real_parts) != len(target_parts):
        src = os.path.join(web_root, *real_parts)
        dst = os.path.join(web_root, *target_parts)
        lp_src = win_long_path(src)
        lp_dst = win_long_path(dst)
        os.makedirs(win_long_path(os.path.dirname(dst)), exist_ok=True)
        if os.path.exists(lp_dst):
            same = False
            try:
                same = os.path.samefile(lp_src, lp_dst)
            except OSError:
                same = False
            if not same:
                raise FileExistsError("distinct target exists: %s" % dst)
        os.replace(lp_src, lp_dst)
        return
    cur_dir = web_root
    for i in range(len(real_parts)):
        rp = real_parts[i]
        tp = target_parts[i]
        if rp != tp and rp.lower() == tp.lower():
            # Verify actual on-disk casing (a prior item may have already renamed this dir)
            actual = rp
            try:
                entries = os.listdir(win_long_path(cur_dir))
                if tp in entries:
                    actual = tp
                elif rp in entries:
                    actual = rp
                else:
                    hit = next((e for e in entries if e.lower() == tp.lower()), rp)
                    actual = hit
            except OSError:
                pass
            if actual != tp:
                # On case-sensitive FS, don't rename a dir onto an already-existing sibling dir
                if i < len(real_parts) - 1:
                    try:
                        entries = os.listdir(win_long_path(cur_dir))
                    except OSError:
                        entries = []
                    if tp in entries and tp != actual:
                        raise FileExistsError("directory case collision: %s vs %s" % (os.path.join(cur_dir, actual), os.path.join(cur_dir, tp)))
                _safe_rename_entry(cur_dir, actual, tp)
        cur_dir = os.path.join(cur_dir, tp)


def check_and_fix_case(game_dir, fix=True, dry_run=False):
    """Audit data/*.json & js/plugins.js references against exact disk casing."""
    web_root, _ = find_web_root(game_dir)
    exact, by_lower = _build_disk_map(web_root)
    refs = set()
    data_dir = os.path.join(web_root, "data")
    lp_data_dir = win_long_path(data_dir)
    opt_side_view = False
    if os.path.isdir(lp_data_dir):
        sys_p = win_long_path(os.path.join(data_dir, "System.json"))
        if os.path.isfile(sys_p):
            try:
                with open(sys_p, "r", encoding="utf-8-sig") as sf:
                    sys_obj = json.load(sf)
                if isinstance(sys_obj, dict):
                    opt_side_view = bool(sys_obj.get("optSideView"))
            except Exception:
                pass
        for fn in os.listdir(lp_data_dir):
            if not fn.lower().endswith(".json"):
                continue
            p = win_long_path(os.path.join(data_dir, fn))
            try:
                with open(p, "r", encoding="utf-8-sig") as jf:
                    obj = json.load(jf)
                _collect_refs_from_obj(obj, refs, file_key=fn.lower(), opt_side_view=opt_side_view)
            except Exception:
                continue
    plugin_refs, param_strings = _collect_plugin_refs(web_root)
    refs |= plugin_refs

    exact_cnt = 0
    mismatches = []
    missing = []
    conflicts = []
    fixed = 0
    warnings = []
    desired_by_real = {}  # real_rel -> set of desired target_rel

    def _cands_for(kind, folder, name):
        if kind == "img":
            return ["img/%s/%s%s" % (folder, name, ext) for ext in IMG_ALL_EXTS]
        if kind == "audio":
            return ["audio/%s/%s%s" % (folder, name, ext) for ext in AUDIO_ALL_EXTS]
        return ["js/plugins/%s.js" % name]

    for kind, folder, name in sorted(refs):
        if kind == "img_fb":
            folders_to_try = folder
            cands = []
            for f_sub in folders_to_try:
                cands.extend(_cands_for("img", f_sub, name))
            miss_label = "img/%s/%s" % (folders_to_try[0], name)
        else:
            cands = _cands_for(kind, folder, name)
            miss_label = "%s/%s/%s" % (kind, folder, name)

        exact_hit = next((c for c in cands if c in exact), None)
        if exact_hit is not None:
            exact_cnt += 1
            desired_by_real.setdefault(exact_hit, set()).add(exact_hit)
            continue

        hit_real = None
        hit_target = None
        for c in cands:
            matches = by_lower.get(c.lower())
            if matches:
                hit_real = matches[0]
                hit_target = c
                break

        if hit_real is not None:
            mismatches.append({"ref": hit_target, "disk": hit_real})
            desired_by_real.setdefault(hit_real, set()).add(hit_target)
        else:
            missing.append(miss_label)

    # Conservative plugin parameter alignment (NEVER report unmatched text as missing)
    if param_strings:
        stem_idx = _build_media_stem_index(by_lower)
        seen_param = set()
        for raw_s in param_strings:
            if raw_s in seen_param or len(raw_s) > 160 or "\n" in raw_s or "\r" in raw_s:
                continue
            seen_param.add(raw_s)
            norm_s = raw_s.replace("\\", "/").lstrip("/")
            m_exp = EXPLICIT_MEDIA_RE.match(norm_s)
            if m_exp:
                k_exp = m_exp.group(1).lower()
                f_exp = m_exp.group(2)
                rest_exp = m_exp.group(3)
                exts = IMG_ALL_EXTS if k_exp == "img" else AUDIO_ALL_EXTS
                low_rest = rest_exp.lower()
                if any(low_rest.endswith(e) for e in exts):
                    cands = ["%s/%s/%s" % (k_exp, f_exp, rest_exp)]
                else:
                    cands = ["%s/%s/%s%s" % (k_exp, f_exp, rest_exp, e) for e in exts]
                if any(c in exact for c in cands):
                    exact_hit = next(c for c in cands if c in exact)
                    desired_by_real.setdefault(exact_hit, set()).add(exact_hit)
                    continue
                for c in cands:
                    matches = by_lower.get(c.lower())
                    if matches and len(matches) == 1:
                        real_hit = matches[0]
                        if real_hit != c:
                            mismatches.append({"ref": c, "disk": real_hit})
                        desired_by_real.setdefault(real_hit, set()).add(c)
                        break
                continue
            # Bare asset stem: conservative, require unique case-insensitive hit on disk
            if any(ch in norm_s for ch in (":", "<", ">", '"', "|", "?", "*", "\t")):
                continue
            stem_cand = norm_s
            for e in IMG_ALL_EXTS + AUDIO_ALL_EXTS:
                if stem_cand.lower().endswith(e):
                    stem_cand = stem_cand[: len(stem_cand) - len(e)]
                    break
            if not stem_cand or stem_cand.startswith("."):
                continue
            hits = stem_idx.get(stem_cand.lower())
            if hits and len(hits) == 1:
                prefix, real_rel, ext = hits[0]
                target_rel = prefix + stem_cand + ext
                if target_rel in exact:
                    desired_by_real.setdefault(target_rel, set()).add(target_rel)
                elif target_rel.lower() == real_rel.lower():
                    if real_rel != target_rel:
                        mismatches.append({"ref": target_rel, "disk": real_rel})
                    desired_by_real.setdefault(real_rel, set()).add(target_rel)

    for real_rel, targets in sorted(desired_by_real.items()):
        if len(targets) > 1:
            conflicts.append({"disk": real_rel, "refs": sorted(targets)})
            warnings.append("case_conflict: %s referenced as %s" % (real_rel, ", ".join(sorted(targets))))
            continue
        target_rel = next(iter(targets))
        if target_rel == real_rel:
            continue
        if fix and not dry_run:
            try:
                _two_step_rename(web_root, real_rel, target_rel)
                fixed += 1
            except OSError as e:
                warnings.append("case_rename_failed: %s -> %s (%s)" % (real_rel, target_rel, e))

    return {
        "exact": exact_cnt,
        "caseMismatch": len(mismatches),
        "caseFixed": fixed,
        "caseConflicts": conflicts,
        "missing": missing,
        "mismatches": mismatches,
        "warnings": warnings,
    }
