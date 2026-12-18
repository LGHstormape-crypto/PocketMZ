/*:
 * @target MZ
 * @plugindesc PocketMZ: speed fixes for specific third-party plugins (load last).
 * @author PocketMZ (GPL-3.0-only)
 *
 * @help
 * Each fix registers via registerFix({ id, engines, defaultEnabled, detect, apply }).
 * Per-game overrides in pocketmz.json:
 *   "pluginFixes": { "disable": ["fix-id"], "enable": ["fix-id"] }
 * Or via env vars: POCKETMZ_FIXES_DISABLE / POCKETMZ_FIXES_ENABLE (comma-separated).
 */

(() => {
    "use strict";

    const hasPlugin = name => Array.isArray(window.$plugins) && $plugins.some(p => p && p.name === name && p.status);
    const __pmzEnv = (window.process && window.process.env) || {};
    const __pmzEng = (window.Utils && Utils.RPGMAKER_NAME === "MV") ? "mv" : "mz";

    function __pmzParseList(val) {
        if (Array.isArray(val)) return val.map(x => String(x || "").trim().toLowerCase()).filter(Boolean);
        if (typeof val === "string") return val.split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
        return [];
    }

    function __pmzReadPluginFixesCfg() {
        const out = { disable: [], enable: [] };
        const merge = src => {
            if (!src || typeof src !== "object") return;
            if (Array.isArray(src.disable)) out.disable.push(...__pmzParseList(src.disable));
            if (Array.isArray(src.enable)) out.enable.push(...__pmzParseList(src.enable));
        };
        try {
            const req = typeof window.require === "function" ? window.require : (typeof require === "function" ? require : null);
            if (req) {
                const fs = req("fs");
                const path = req("path");
                const appDir = (typeof nw !== "undefined" && nw && nw.__dirname)
                    || (window.process && window.process.mainModule && window.process.mainModule.filename
                        ? path.dirname(window.process.mainModule.filename) : null);
                if (appDir) {
                    const cfgPath = path.join(appDir, "pocketmz.json");
                    if (fs.existsSync(cfgPath)) {
                        const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
                        if (raw && raw.pluginFixes) merge(raw.pluginFixes);
                    }
                }
            }
        } catch (_) {}
        if (globalThis.__pmzPluginFixes && typeof globalThis.__pmzPluginFixes === "object") {
            merge(globalThis.__pmzPluginFixes);
        }
        if (__pmzEnv.POCKETMZ_FIXES_DISABLE) out.disable.push(...__pmzParseList(__pmzEnv.POCKETMZ_FIXES_DISABLE));
        if (__pmzEnv.POCKETMZ_FIXES_ENABLE) out.enable.push(...__pmzParseList(__pmzEnv.POCKETMZ_FIXES_ENABLE));
        return {
            disable: new Set(out.disable),
            enable: new Set(out.enable),
        };
    }

    const __pmzFixes = [];
    const registerFix = spec => {
        if (!spec || !spec.id || typeof spec.apply !== "function") return;
        __pmzFixes.push(spec);
    };
    globalThis.__pmzRegisterFix = registerFix;
