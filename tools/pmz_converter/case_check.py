"""Linux case-sensitivity asset reference auditor & safe two-step renamer."""

import json
import os
import re

from .decrypt import find_web_root

IMG_EXTS = (".png", ".jpg", ".jpeg", ".webp")
AUDIO_EXTS = (".ogg", ".m4a", ".wav", ".mp3")

PLUGIN_LIST_RE = re.compile(r"var\s+\$plugins\s*=\s*(\[.*?\]);", re.S)

# Standard RPG Maker MV/MZ JSON keys referencing img/<folder>/<name> or audio/<folder>/<name>
IMG_FIELD_FOLDERS = {
    "characterName": "characters",
    "faceName": "faces",
    "battlerName": "enemies",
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
    for sub in ("img", "audio", os.path.join("js", "plugins")):
        base = os.path.join(web_root, sub)
        if not os.path.isdir(base):
            continue
        for root, _, files in os.walk(base):
            for fn in files:
                rel = os.path.relpath(os.path.join(root, fn), web_root).replace("\\", "/")
                exact.add(rel)
                by_lower.setdefault(rel.lower(), []).append(rel)
    return exact, by_lower


def _collect_refs_from_obj(obj, refs, parent_key=""):
    if isinstance(obj, dict):
        # Audio objects: { name, pan, pitch, volume }
        if parent_key in ("bgm", "bgs", "me", "se", "titleBgm", "battleBgm", "victoryMe", "defeatMe", "gameoverMe", "ship", "boat", "airship"):
            nm = obj.get("name")
            if isinstance(nm, str) and nm:
                folder = "me" if "Me" in parent_key else ("bgs" if "bgs" in parent_key.lower() else "bgm")
                refs.add(("audio", folder, nm))
        for k, v in obj.items():
            if k in IMG_FIELD_FOLDERS:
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
                _collect_refs_from_obj(v, refs, k)
    elif isinstance(obj, list):
        # Event command lists: code 231 (show picture), 241/245/249/250 (bgm/bgs/me/se)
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
            _collect_refs_from_obj(item, refs, parent_key)


def _collect_plugin_refs(web_root):
    out = set()
    pjs = os.path.join(web_root, "js", "plugins.js")
    if not os.path.isfile(pjs):
        return out
    try:
        txt = open(pjs, "r", encoding="utf-8-sig", errors="replace").read()
        m = PLUGIN_LIST_RE.search(txt)
        if not m:
            return out
        arr = json.loads(m.group(1))
        for p in arr:
            if isinstance(p, dict) and p.get("status") and p.get("name"):
                out.add(("plugin", "js/plugins", str(p["name"])))
    except Exception:
        pass
    return out


def _two_step_rename(web_root, real_rel, target_rel):
    src = os.path.join(web_root, real_rel.replace("/", os.sep))
    dst = os.path.join(web_root, target_rel.replace("/", os.sep))
    tmp = src + ".__pmz_case_tmp__"
    os.rename(src, tmp)
    os.rename(tmp, dst)


def check_and_fix_case(game_dir, fix=True, dry_run=False):
    """Audit data/*.json & js/plugins.js references against exact disk casing."""
    web_root, _ = find_web_root(game_dir)
    exact, by_lower = _build_disk_map(web_root)
    refs = set()
    data_dir = os.path.join(web_root, "data")
    if os.path.isdir(data_dir):
        for fn in os.listdir(data_dir):
            if not fn.lower().endswith(".json"):
                continue
            p = os.path.join(data_dir, fn)
            try:
                obj = json.load(open(p, "r", encoding="utf-8-sig"))
                _collect_refs_from_obj(obj, refs)
            except Exception:
                continue
    refs |= _collect_plugin_refs(web_root)

    exact_cnt = 0
    mismatches = []
    missing = []
    conflicts = []
    fixed = 0
    warnings = []
    desired_by_real = {}  # real_rel -> set of desired target_rel

    for kind, folder, name in sorted(refs):
        if kind == "img":
            cands = ["img/%s/%s%s" % (folder, name, ext) for ext in IMG_EXTS]
            # Also accept still-encrypted files when auditing
            cands += ["img/%s/%s%s" % (folder, name, ext) for ext in (".rpgmvp", ".png_")]
        elif kind == "audio":
            cands = ["audio/%s/%s%s" % (folder, name, ext) for ext in AUDIO_EXTS]
            cands += ["audio/%s/%s%s" % (folder, name, ext) for ext in (".rpgmvo", ".ogg_", ".rpgmvm", ".m4a_")]
        else:
            cands = ["js/plugins/%s.js" % name]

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
            missing.append("%s/%s/%s" % (kind, folder, name))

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
