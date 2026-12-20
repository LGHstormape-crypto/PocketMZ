"""Static compatibility scanner and pocketmz.manifest.json writer."""

import datetime
import json
import os
import re

from .decrypt import _atomic_write_json, find_web_root

PLUGIN_LIST_RE = re.compile(r"var\s+\$plugins\s*=\s*(\[.*?\]);", re.S)

HIGH_RISK_PATTERNS = (
    ("child_process", "Uses Node child_process"),
    ("nw.Window", "Uses NW.js Window API"),
    ("XMLHttpRequest", "Uses XHR (check sync requests)"),
    ("<iframe", "Embeds iframe"),
    ("<video", "Uses HTML5 video"),
)

KNOWN_FIX_PLUGINS = frozenset({
    "PictureColorChange", "FilterSelectableItems", "ARTM_PlayerSensorMZ",
    "CharacterPictureManager", "PANDA_ResourcePreLoad", "ApngPicture",
    "NUUN_StateTurn", "PluginCommonBase", "PassiveSkill", "NUUN_PassiveSkill",
    "PhantomEvent", "LL_VariableWindow", "LL_VariableWindowMV",
    "LL_VariableWindowMV2", "LL_VariableWindowMV3", "TMNamePop",
    "111_InputForm", "FTKR_ExMessageWindow2", "DTextPicture", "MessageSkip",
    "MPP_MapLight", "SoR_MiniMap", "MOG_PartyHud", "FilterControllerMZ",
    "InterventionBattleSystem", "DarkPlasma_ItemWithPartyTraits",
    "NRP_StateEX", "LL_ExGaugeDrawing", "LL_StandingPictureMV",
    "LL_StandingPicture",
})


def _scan_plugins(web_root):
    pjs = os.path.join(web_root, "js", "plugins.js")
    enabled = []
    risks = []
    matched_fixes = []
    if not os.path.isfile(pjs):
        return {"enabledCount": 0, "matchedFixes": [], "risks": []}
    try:
        txt = open(pjs, "r", encoding="utf-8-sig", errors="replace").read()
        m = PLUGIN_LIST_RE.search(txt)
        if m:
            for p in json.loads(m.group(1)):
                if isinstance(p, dict) and p.get("status") and p.get("name"):
                    nm = str(p["name"])
                    enabled.append(nm)
                    if nm in KNOWN_FIX_PLUGINS:
                        matched_fixes.append(nm)
    except Exception:
        pass

    pdir = os.path.join(web_root, "js", "plugins")
    for nm in enabled:
        fp = os.path.join(pdir, nm + ".js")
        if not os.path.isfile(fp):
            risks.append({"plugin": nm, "reason": "plugin file missing"})
            continue
        try:
            body = open(fp, "r", encoding="utf-8-sig", errors="replace").read(256 * 1024)
            for pat, desc in HIGH_RISK_PATTERNS:
                if pat in body:
                    risks.append({"plugin": nm, "reason": desc})
        except OSError:
            pass

    return {
        "enabledCount": len(enabled),
        "matchedFixes": matched_fixes,
        "risks": risks,
    }


def build_manifest(game_dir, stats, converter_version="1.0"):
    web_root, engine = find_web_root(game_dir)
    plugins_info = _scan_plugins(web_root)
    dec = stats.get("decrypt") or {}
    cc = stats.get("caseCheck") or {}
    missing = list(cc.get("missing") or [])
    warnings = []
    for k in ("decrypt", "caseCheck", "imageScale"):
        warnings.extend((stats.get(k) or {}).get("warnings") or [])

    reasons = []
    rating = "green"
    rec_runtime = "beta"
    rec_scale = "screen"

    has_unresolved_enc = (dec.get("imagesFailed", 0) > 0 or dec.get("audioFailed", 0) > 0)
    hard_risk = any("child_process" in r["reason"] or "plugin file missing" in r["reason"] for r in plugins_info["risks"])
    if has_unresolved_enc or hard_risk:
        rating = "red"
        rec_runtime = "nw"
        if has_unresolved_enc:
            reasons.append("Unresolved encrypted assets remain")
        if hard_risk:
            reasons.append("High-risk plugin dependency detected")
    elif missing or cc.get("caseConflicts") or plugins_info["risks"]:
        rating = "yellow"
        if missing:
            reasons.append("%d missing asset reference(s)" % len(missing))
        if cc.get("caseConflicts"):
            reasons.append("%d case conflict(s)" % len(cc["caseConflicts"]))
        if plugins_info["risks"]:
            reasons.append("%d plugin API warning(s)" % len(plugins_info["risks"]))

    if plugins_info["enabledCount"] >= 20:
        rec_scale = "native"
        reasons.append("Many plugins enabled; native 1:1 scale recommended")

    return {
        "version": 1,
        "engine": engine,
        "convertedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "converterVersion": converter_version,
        "stats": stats,
        "plugins": plugins_info,
        "missingAssets": missing,
        "warnings": warnings,
        "rating": rating,
        "recommended": {
            "runtime": rec_runtime,
            "renderScale": rec_scale,
            "reasons": reasons,
        },
    }


def write_manifest(game_dir, manifest_obj):
    out_path = os.path.join(game_dir, "pocketmz.manifest.json")
    _atomic_write_json(out_path, manifest_obj)
    return out_path
