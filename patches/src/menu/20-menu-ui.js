    const GP_ORDER = ["back", "start", "a", "b", "x", "y", "l1", "r1", "l2", "r2", "l3", "r3", "up", "down", "left", "right",
        "left_analog_up", "left_analog_down", "left_analog_left", "left_analog_right",
        "right_analog_up", "right_analog_down", "right_analog_left", "right_analog_right"];
    const GP_DEFAULT = { back: "shift", start: "esc", a: "enter", b: "esc", x: "d", y: "shift", l1: "pageup", r1: "pagedown",
        l2: "s", r2: "a", l3: "mouse_right", r3: "mouse_left", up: "up", down: "down", left: "left", right: "right",
        left_analog_up: "up", left_analog_down: "down", left_analog_left: "left", left_analog_right: "right" };
    const DIRS = ["up", "down", "left", "right"];
    const EDIT = ["a", "b", "x", "y", "l1", "r1", "l2", "r2", "l3", "r3", "back", "start"];   // back = Select
    const BTN_LABEL = { back: "Select", start: "Start" };
    const KEY_CHOICES = ["enter", "esc", "shift", "pageup", "pagedown", "ctrl", "tab", "space", "q", "w", "e", "h", "a", "s", "d", "z", "x", "c", "1", "2", "3", "4", "f5", "mouse_left", "mouse_right", "nothing"];
    const KEY_NAME = { enter: "Enter", esc: "Esc", shift: "Shift", pageup: "PageUp", pagedown: "PageDown", space: "Space",
        tab: "Tab", ctrl: "Ctrl", f5: "F5", mouse_left: "", mouse_right: "", nothing: "" };
    const keyLabel = v => {
        const name = v in KEY_NAME ? KEY_NAME[v] : v.length === 1 ? v.toUpperCase() : v;
        const meaning = L.km[v];
        return name && meaning ? name + " (" + meaning + ")" : (name || meaning || v);
    };
    // value of a key in the browser's KeyboardEvent.key (lower case)
    const DOM_KEY = { enter: "enter", esc: "escape", shift: "shift", pageup: "pageup", pagedown: "pagedown", space: " ", tab: "tab", ctrl: "control", f5: "f5" };
    const domKey = v => DOM_KEY[v] || v;

    const TOUCH_SENS_OPTS = [0.6, 0.8, 1.0, 1.2, 1.5, 2.0];
    const STICK_DZ_OPTS = [0.15, 0.25, 0.35];
    const CURSOR_SPD_OPTS = [0.6, 0.8, 1.0, 1.2, 1.5, 2.0];
    const gmap = Object.assign({}, GP_DEFAULT, { stick: "mouse", mouseSpeed: "normal" });
    const parseGptk = text => {
        const m = {};
        for (const line of String(text).split(/\r?\n/)) {
            if (/^\s*[#;]/.test(line)) continue;
            const r = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
            if (r) m[r[1].toLowerCase()] = r[2].toLowerCase();
        }
        const noKey = v => v === '\\"' || v === '"' || v === "" || v === "nothing";
        for (const id of EDIT) if (id in m) gmap[id] = noKey(m[id]) ? "nothing" : m[id];
        const s = m.right_analog_up;
        if (s !== undefined) gmap.stick = s.startsWith("mouse_movement") ? "mouse" : noKey(s) ? "none" : DIRS.includes(s) ? "arrows" : "mouse";
        const ds = parseFloat(m.deadzone_scale);
        if (isFinite(ds) && ds > 0) gmap.mouseSpeed = ds <= 4.5 ? "slow" : ds >= 8 ? "fast" : "normal";
    };
    const loadGptk = () => { try { if (GPTK && fs.existsSync(GPTK)) parseGptk(fs.readFileSync(GPTK, "utf8")); } catch (e) {} };
    const applyKeyMapToGmap = () => {
        if (!set.keyMap || typeof set.keyMap !== "object") return;
        for (const id of EDIT) {
            if (Object.prototype.hasOwnProperty.call(set.keyMap, id) && typeof set.keyMap[id] === "string") {
                gmap[id] = set.keyMap[id];
            }
        }
    };
    const syncInputCfg = () => {
        if (typeof globalThis.__pmzApplyInputConfig === "function") {
            try {
                globalThis.__pmzApplyInputConfig({
                    keyMap: set.keyMap || {},
                    touchSensitivity: Number(set.touchSensitivity) || 1.0,
                    stickDeadzone: Number(set.stickDeadzone) || 0.25,
                    cursorSpeed: Number(set.cursorSpeed) || 1.0,
                });
            } catch (_) {}
        }
    };
    const MOUSE_SPEED_CFG = { slow: [4, 8192], normal: [6, 5400], fast: [9, 3600] };
    const serializeGptk = () => {
        const out = [];
        for (const name of GP_ORDER) {
            let v;
            if (name.startsWith("right_analog_")) {
                const d = name.slice(13);
                v = gmap.stick === "none" ? "nothing" : gmap.stick === "arrows" ? d : "mouse_movement_" + d;
            } else v = EDIT.includes(name) ? gmap[name] : GP_DEFAULT[name];
            out.push(name + " = " + (v === "nothing" ? '\\"' : v));
        }
        const sp = MOUSE_SPEED_CFG[gmap.mouseSpeed] || MOUSE_SPEED_CFG.normal;
        out.push("deadzone_mode = scaled_radial", "deadzone = 7200", "deadzone_scale = " + sp[0], "mouse_scale = " + sp[1]);
        return out.join("\n") + "\n";
    };
    const writeGptk = () => {
        if (!GPTK || !fs || !path) return;
        try { writeFileAtomic(GPTK, serializeGptk(), false); } catch (e) {}
    };
    loadGptk();
    applyKeyMapToGmap();
    syncInputCfg();
    const resolveMsgConflictForBtn = (id, val) => {
        if (id !== "l2" && id !== "r2") return;
        if (!val || val === "nothing" || val === GP_DEFAULT[id]) return;
        const alt = id === "l2" ? "select+l2" : "select+r2";
        const btnLbl = id.toUpperCase();
        if (set.autoToggleKey === id) {
            set.autoToggleKey = (set.skipToggleKey !== alt) ? alt : "off";
            save("autoToggleKey");
            toast(L.kmConflictMigrated(btnLbl, msgKeyLabel(set.autoToggleKey)));
        } else if (set.skipToggleKey === id) {
            set.skipToggleKey = (set.autoToggleKey !== alt) ? alt : "off";
            save("skipToggleKey");
            toast(L.kmConflictMigrated(btnLbl, msgKeyLabel(set.skipToggleKey)));
        }
    };
    const setButtonMapping = (id, val) => {
        gmap[id] = val;
        if (!set.keyMap || typeof set.keyMap !== "object") set.keyMap = {};
        if (val === GP_DEFAULT[id]) delete set.keyMap[id];
        else set.keyMap[id] = val;
        save("keyMap");
        resolveMsgConflictForBtn(id, val);
        writeGptk();
        syncInputCfg();
    };
    const resetGptk = () => {
        Object.assign(gmap, GP_DEFAULT, { stick: "mouse", mouseSpeed: "normal" });
        set.keyMap = {};
        set.touchSensitivity = 1.0;
        set.stickDeadzone = 0.25;
        set.cursorSpeed = 1.0;
        save("keyMap");
        save("touchSensitivity");
        save("stickDeadzone");
        save("cursorSpeed");
        try { if (GPTK && fs.existsSync(GPTK)) fs.unlinkSync(GPTK); } catch (e) {}
        syncInputCfg();
    };
    const isJpPreset = () => !!(set.keyMap && set.keyMap.a === "esc" && set.keyMap.b === "enter");
    const toggleKmPreset = () => {
        if (!set.keyMap || typeof set.keyMap !== "object") set.keyMap = {};
        if (isJpPreset()) {
            delete set.keyMap.a;
            delete set.keyMap.b;
            gmap.a = GP_DEFAULT.a;
            gmap.b = GP_DEFAULT.b;
        } else {
            set.keyMap.a = "esc";
            set.keyMap.b = "enter";
            gmap.a = "esc";
            gmap.b = "enter";
        }
        save("keyMap");
        writeGptk();
        syncInputCfg();
    };
    const cycleKey = (id, d) => {
        const opts = KEY_CHOICES;
        const i = opts.indexOf(gmap[id]);
        const next = opts[i < 0 ? (d > 0 ? 0 : opts.length - 1) : (i + d + opts.length) % opts.length];
        setButtonMapping(id, next);
    };
    const cycleStick = d => {
        const o = ["mouse", "arrows", "none"];
        gmap.stick = o[(o.indexOf(gmap.stick) + d + 3) % 3];
        writeGptk();
    };
    const cycleMouseSpeed = d => {
        const o = ["slow", "normal", "fast"];
        gmap.mouseSpeed = o[(o.indexOf(gmap.mouseSpeed) + d + 3) % 3];
        writeGptk();
    };

    // pages: main | cheats | numpad | vars | switches | items | favs | actors | actorParams | backups | backupDetail | msgAssist | keymap | keymapPick | askQuit | askRestore | askDelete | askReset | msg | prebuild
    let layer = null, sel = 0, page = "main", askYes = false, bsel = 0, bpage = 0, bdsel = 0, msel = 0, ksel = 0, kmpage = 0, pickBtnId = "a", kpsel = 0, kppage = 0, csel = 0, cheatTab = 0, backups = [], pick = null, message = "";
    const msgModeLabel = () => msgMode === "auto" ? L.msgAuto : msgMode === "skip" ? L.msgSkip : L.msgOff;
    const msgDelayLabel = () => {
        const d = MSG_DELAY_OPTS.includes(Number(set.autoMsgDelayMs)) ? Number(set.autoMsgDelayMs) : 1500;
        return (L.autoMsgDelayLabels && L.autoMsgDelayLabels[d]) || (d + "ms");
    };
    const msgKeyLabel = v => {
        if (v === "off") return L.off;
        if (v === "select+r1") return "Select+R1";
        if (v === "select+r2") return "Select+R2";
        if (v === "select+l2") return "Select+L2";
        if (v === "l2") return "L2";
        return "R2";
    };
    const cycleMsgKey = (cur, other, d) => {
        const len = MSG_KEY_OPTS.length;
        let idx = MSG_KEY_OPTS.indexOf(cur);
        if (idx < 0) idx = 0;
        for (let step = 0; step < len; step++) {
            idx = (idx + (d || 1) + len) % len;
            const cand = MSG_KEY_OPTS[idx];
            if (cand === "off" || cand !== other) return cand;
        }
        return "off";
    };
    const msgAssistItems = () => [
        { k: "msgMode", label: L.msgMode, v: msgModeLabel() },
        { k: "autoMsgDelay", label: L.autoMsgDelay, v: msgDelayLabel() },
        { k: "autoMsgDynamic", label: L.autoMsgDynamic, v: set.autoMsgDynamic ? L.on : L.off },
        { k: "skipStopOnChoice", label: L.skipStopOnChoice, v: set.skipStopOnChoice ? L.on : L.off },
        { k: "skipToggleKey", label: L.skipToggleKey, v: msgKeyLabel(set.skipToggleKey) },
        { k: "autoToggleKey", label: L.autoToggleKey, v: msgKeyLabel(set.autoToggleKey) },
    ];
    let msgBadge = null;
    const syncMsgBadge = () => {
        const showBadge = (msgMode === "auto" || msgMode === "skip") && !open;
        if (!showBadge) {
            if (msgBadge) { msgBadge.hidden = true; msgBadge.textContent = ""; }
            return;
        }
        if (!msgBadge && document && document.body) {
            msgBadge = document.createElement("div");
            msgBadge.id = "pmzMsgBadge";
            msgBadge.style.cssText = "position:fixed;right:8px;top:8px;z-index:35;padding:2px 8px;font:bold 12px monospace,sans-serif;color:#fff;background:rgba(0,0,0,0.55);border-radius:4px;pointer-events:none";
            document.body.appendChild(msgBadge);
        }
        if (msgBadge) {
            msgBadge.textContent = msgMode === "auto" ? "[AUTO]" : "[SKIP]";
            msgBadge.hidden = false;
        }
    };
    onMsgModeChange = () => { syncMsgBadge(); };
    let r1Held = false, numStr = "", numCur = 0, numCfg = null;
    let esel = 0, epage = 0, varFilter = "common", swFilter = "all", itemCat = 0, selActorIdx = 0, actorBackPage = "actors";
    const PAGE_SIZE = 8;
    const COMMON_VAR_RE = /金|円|所持|マネー|money|gold|coin|point|pt|好感|親愛|信頼|愛|体力|スタミナ|hp|mp|lv|exp|経験/i;

    const getGameKey = () => {
        const dir = APPDIR ? (path ? path.basename(APPDIR) : String(APPDIR).split(/[\\/]/).filter(Boolean).pop() || "") : (penv.POCKETMZ_GAME_DIR || "");
        const title = (window.$dataSystem && $dataSystem.gameTitle) ? String($dataSystem.gameTitle) : "";
        const raw = dir + "|" + title;
        if (!raw || raw === "|") return "default";
        let h = 2166136261;
        for (let i = 0; i < raw.length; i++) { h ^= raw.charCodeAt(i); h = Math.imul(h, 16777619); }
        return (dir || "game") + "#" + (h >>> 0).toString(36);
    };
    const getGameFavs = () => {
        if (!set.favorites || typeof set.favorites !== "object" || Array.isArray(set.favorites)) set.favorites = {};
        const gk = getGameKey();
        if (!Array.isArray(set.favorites[gk])) set.favorites[gk] = [];
        return set.favorites[gk];
    };
    const saveFavs = () => { save("favorites"); };
    const favEntryKey = f => {
        if (!f) return "";
        if (f.type === "var") return "v:" + f.id;
        if (f.type === "sw") return "s:" + f.id;
        if (f.type === "item") return "i:" + (f.cat | 0) + ":" + f.id;
        if (f.type === "actor") return "a:" + f.id;
        if (f.type === "page") return "p:" + f.editor + ":" + (f.cat | 0) + ":" + (f.view || "") + ":" + (f.page | 0);
        return "";
    };
    const isFaved = f => {
        const fk = favEntryKey(f);
        return !!fk && getGameFavs().some(x => favEntryKey(x) === fk);
    };
    const toggleFavObj = f => {
        const fk = favEntryKey(f);
        if (!fk) return false;
        const arr = getGameFavs();
        const idx = arr.findIndex(x => favEntryKey(x) === fk);
        if (idx >= 0) {
            arr.splice(idx, 1);
            saveFavs();
            toast(L.favRemoved);
            return false;
        }
        arr.push(f);
        saveFavs();
        toast(L.favAdded);
        return true;
    };

    const isPagePrevKey = k => k === "PageUp" || (gmap.l1 && gmap.l1 !== "nothing" && String(k).toLowerCase() === domKey(gmap.l1));
    const isPageNextKey = k => k === "PageDown" || (gmap.r1 && gmap.r1 !== "nothing" && String(k).toLowerCase() === domKey(gmap.r1));
    const isXKey = k => String(k).toLowerCase() === "x" || (gmap.x && gmap.x !== "nothing" && String(k).toLowerCase() === domKey(gmap.x));
    const isYKey = k => String(k).toLowerCase() === "y" || (gmap.y && gmap.y !== "nothing" && String(k).toLowerCase() === domKey(gmap.y));

    let pageRepTimer = null, pageRepInterval = null, pageRepFastTimer = null, pageRepDir = 0, pageRepKey = "";
    const stopPageRepeat = () => {
        if (pageRepTimer) { clearTimeout(pageRepTimer); pageRepTimer = null; }
        if (pageRepInterval) { clearInterval(pageRepInterval); pageRepInterval = null; }
        if (pageRepFastTimer) { clearTimeout(pageRepFastTimer); pageRepFastTimer = null; }
        pageRepDir = 0; pageRepKey = "";
    };
    const NUM_KEYS = () => [
        { k: "1", t: "1" }, { k: "2", t: "2" }, { k: "3", t: "3" }, { k: "4", t: "4" }, { k: "5", t: "5" }, { k: "x10k", t: L.num10k, act: true },
        { k: "6", t: "6" }, { k: "7", t: "7" }, { k: "8", t: "8" }, { k: "9", t: "9" }, { k: "0", t: "0" }, { k: "00", t: "00" },
        { k: "x100m", t: L.num100m, act: true }, { k: "back", t: L.numBack, act: true }, { k: "clear", t: L.numClear, act: true },
        { k: "add", t: L.numAdd, act: true }, { k: "set", t: L.numSet, act: true }, { k: "cancel", t: L.numCancel, act: true },
    ];
    const numMax = () => (numCfg && numCfg.maxVal > 0) ? numCfg.maxVal : GOLD_CAP;
    const numValue = () => {
        if (!numStr) return 0;
        const n = Number(numStr);
        const cap = numMax();
        return isFinite(n) ? Math.min(cap, Math.max(0, Math.floor(n))) : cap;
    };
    const openNumpad = cfg => {
        stopPageRepeat();
        numCfg = cfg || null;
        numStr = "";
        numCur = 0;
        page = "numpad";
    };
    const numPress = k => {
        const back = (numCfg && numCfg.backPage) || "cheats";
        const cap = numMax();
        if (k === "cancel") { page = back; return; }
        if (k === "clear") { numStr = ""; return; }
        if (k === "back") { numStr = numStr.slice(0, -1); return; }
        if (k === "add") {
            const v = numValue();
            if (numCfg && typeof numCfg.onAdd === "function") numCfg.onAdd(v);
            else addGold(v);
            page = back;
            return;
        }
        if (k === "set") {
            const v = numValue();
            if (numCfg && typeof numCfg.onSet === "function") numCfg.onSet(v);
            else setGold(v);
            page = back;
            return;
        }
        if (k === "x10k" || k === "x100m") {
            const mul = k === "x10k" ? 10000 : 100000000;
            const cur = numValue();
            const next = Math.min(cap, (cur > 0 ? cur : 1) * mul);
            numStr = String(next);
            return;
        }
        const cand = (numStr === "0" ? "" : numStr) + k;
        if (cand.length <= 12) {
            const n = Number(cand);
            numStr = n > cap ? String(cap) : cand.replace(/^0+(?=\d)/, "");
        }
    };
    const items = () => [
        { k: "resume", label: L.resume },
        ...(set.showCheats ? [{ k: "cheats", label: L.cheats }] : []),
        { k: "fps", label: L.fps, v: (ConfigManager.gkdFrameRate === 60 ? 60 : 30) + " fps" },
        { k: "speed", label: L.speed, v: "×" + speed },
        { k: "showFps", label: L.showFps, v: set.showFps ? L.on : L.off },
        { k: "volume", label: L.volume, v: set.volume + "%" },
        { k: "runtime", label: L.runtime, v: rtName(rtEff()) },
        { k: "scale", label: L.scale, v: set.renderScale === "native" ? L.scaleNative : set.renderScale === "0.75" ? L.scale75 : L.scaleScreen },
        { k: "dispMode", label: L.dispMode, v: dispLabel(set.displayMode) },
        { k: "smooth", label: L.smooth, v: smoothEff() ? L.on : L.off },
        { k: "shader", label: L.shader, v: shaderLabel(set.shader) },
        { k: "compatMode", label: L.compatMode + L.next, v: set.compatMode ? L.on : L.off },
        { k: "autosave", label: L.autosave, v: set.autosave ? L.on : L.off },
        { k: "stopES", label: L.stopEs + L.next, v: set.stopES ? L.on : L.off },
        ...(globalThis.__pmzVmouse ? [{ k: "vmouse", label: L.vmouse, v: globalThis.__pmzVmouse.get() ? L.on : L.off }] : []),
        { k: "showCheats", label: L.showCheats, v: set.showCheats ? L.on : L.off },
        ...(IS_DS ? [
            { k: "dsQuickBar", label: L.dsQuickBar, v: set.dsQuickBar ? L.on : L.off },
            { k: "dsLiveSplit", label: L.dsLiveSplit, v: set.dsLiveSplit ? L.on : L.off },
        ] : []),
        { k: "keymap", label: L.keymap },
        ...(window.PMZ_IMG && PMZ_IMG.prebuild ? [{ k: "prebuild", label: L.prebuild }] : []),
        { k: "backups", label: L.backups },
        { k: "msgMode", label: L.msgMode, v: msgModeLabel() },
        { k: "msgAssist", label: L.msgAssist },
        { k: "quit", label: L.quit }
    ];
    const cheatItems = () => {
        const head = { k: "_tab", label: L.cheatTab, v: L.cheatTabs[cheatTab] };
        if (cheatTab === 0) return [
            head,
            { k: "customGold", label: L.customGold, act: true },
            { k: "favs", label: L.favs + " (" + getGameFavs().length + ")", act: true },
            { k: "varEdit", label: L.varEdit, act: true },
            { k: "swEdit", label: L.swEdit, act: true },
            { k: "itemEdit", label: L.itemEdit, act: true },
            { k: "actorEdit", label: L.actorEdit, act: true },
            { k: "gold10k", label: L.gold10k, act: true },
            { k: "lv1", label: L.lv1, act: true },
            { k: "items10", label: L.items10, act: true },
        ];
        if (cheatTab === 1) return [
            head,
            { k: "speed", label: L.speed, v: "×" + speed },
            { k: "msgMode", label: L.msgMode, v: msgModeLabel() },
        ];
        if (cheatTab === 2) return [
            head,
            { k: "fullHeal", label: L.fullHeal, act: true },
            { k: "godMode", label: L.godMode, v: cheats.godMode ? L.on : L.off },
            { k: "infMp", label: L.infMp, v: cheats.infMp ? L.on : L.off },
            { k: "dmgMult", label: L.dmgMult, v: cheats.dmgMult >= 999999 ? L.oneHit : "×" + cheats.dmgMult },
            { k: "expMult", label: L.expMult, v: "×" + cheats.expMult },
            { k: "goldMult", label: L.goldMult, v: "×" + cheats.goldMult },
        ];
        return [
            head,
            { k: "noclip", label: L.noclip, v: cheats.noclip ? L.on : L.off },
            { k: "moveBoost", label: L.moveBoost, v: cheats.moveBoost ? "+" + cheats.moveBoost : L.moveNormal },
            { k: "noEncounter", label: L.noEncounter, v: cheats.noEncounter ? L.on : L.off },
            { k: "forceSave", label: L.forceSave, act: true },
            { k: "openDebug", label: L.openDebug, act: true },
        ];
    };
    // key mapping & sensitivity page: reset first (anti-lockout), then preset/sensitivity, then 12 buttons + stick
    const keyItems = () => [
        { k: "reset", label: L.reset },
        { k: "_preset", label: L.kmPreset, v: isJpPreset() ? L.kmPresetJp : L.kmPresetDef },
        ...(IS_DS ? [{ k: "touchSens", label: L.touchSens, v: (Number(set.touchSensitivity) || 1.0).toFixed(1) + "x" }] : []),
        { k: "stickDz", label: L.stickDz, v: Math.round((Number(set.stickDeadzone) || 0.25) * 100) + "%" },
        { k: "cursorSpd", label: L.cursorSpd, v: (Number(set.cursorSpeed) || 1.0).toFixed(1) + "x" },
        ...EDIT.map(id => ({ k: id, label: BTN_LABEL[id] || id.toUpperCase(), v: keyLabel(gmap[id]), isBtn: true })),
        { k: "stick", label: L.stick, v: gmap.stick === "mouse" ? L.stickMouse : gmap.stick === "arrows" ? L.stickArrows : L.none },
    ];
    const pagedKeyItems = () => {
        const all = keyItems();
        const cap = 9;
        const totalPages = Math.max(1, Math.ceil(all.length / cap));
        if (kmpage >= totalPages) kmpage = totalPages - 1;
        if (kmpage < 0) kmpage = 0;
        const rows = all.slice(kmpage * cap, (kmpage + 1) * cap);
        return { rows, totalPages, curPage: kmpage };
    };
    const pagedKeyPickItems = () => {
        const cap = 9;
        const totalPages = Math.max(1, Math.ceil(KEY_CHOICES.length / cap));
        if (kppage >= totalPages) kppage = totalPages - 1;
        if (kppage < 0) kppage = 0;
        const rows = KEY_CHOICES.slice(kppage * cap, (kppage + 1) * cap).map(choice => {
            const cur = gmap[pickBtnId] === choice;
            return { k: choice, label: (cur ? "[*] " : "") + keyLabel(choice), isChoice: true };
        });
        return { rows, totalPages, curPage: kppage };
    };
    const fixedItems = () => [
        { label: L.dpad, v: L.arrows },
        { label: L.select + " / " + L.start, v: L.f2Note }
    ];
    const varEntries = () => {
        const names = (window.$dataSystem && $dataSystem.variables) || [];
        const all = [];
        for (let i = 1; i < names.length; i++) {
            const nm = String(names[i] || "").trim();
            if (!nm) continue;
            if (varFilter === "common" && !COMMON_VAR_RE.test(nm)) continue;
            all.push({ id: i, name: nm });
        }
        return all;
    };
    const swEntries = () => {
        const names = (window.$dataSystem && $dataSystem.switches) || [];
        const all = [];
        for (let i = 1; i < names.length; i++) {
            const nm = String(names[i] || "").trim();
            if (!nm) continue;
            const on = window.$gameSwitches && typeof $gameSwitches.value === "function" ? !!$gameSwitches.value(i) : false;
            if (swFilter === "on" && !on) continue;
            all.push({ id: i, name: nm, on });
        }
        return all;
    };
    const itemEntries = () => {
        const src = itemCat === 0 ? window.$dataItems : itemCat === 1 ? window.$dataWeapons : window.$dataArmors;
        const all = [];
        if (!Array.isArray(src)) return all;
        for (let i = 1; i < src.length; i++) {
            const it = src[i];
            if (!it || !it.name || !String(it.name).trim()) continue;
            all.push({ id: i, item: it, name: String(it.name).trim() });
        }
        return all;
    };
    const currentPageBookmark = totalPages => {
        if (page === "vars") {
            const vTag = varFilter === "common" ? L.varTabCommon : L.varTabAll;
            return { type: "page", editor: "vars", view: varFilter, page: epage + 1, label: L.varEdit.split(" ")[0] + " (" + vTag + ") · P" + (epage + 1) };
        }
        if (page === "switches") {
            const sTag = swFilter === "all" ? L.swTabAll : L.swTabOn;
            return { type: "page", editor: "switches", view: swFilter, page: epage + 1, label: L.swEdit + " (" + sTag + ") · P" + (epage + 1) };
        }
        if (page === "items") {
            const cTag = L.itemCats[itemCat] || "";
            return { type: "page", editor: "items", cat: itemCat, page: epage + 1, label: cTag + " · P" + (epage + 1) };
        }
        return null;
    };
    const rowToFavObj = (it, totalPages) => {
        if (!it) return null;
        if (it.k === "var") return { type: "var", id: it.id, label: "#" + it.id + " " + it.name };
        if (it.k === "sw") return { type: "sw", id: it.id, label: "#" + it.id + " " + it.name };
        if (it.k === "item") return { type: "item", id: it.id, cat: itemCat, label: (L.itemCats[itemCat] || "") + " #" + it.id + " " + it.name };
        if (it.k === "actor") return { type: "actor", id: it.actorId || (it.idx + 1), idx: it.idx, label: it.rawLabel || it.label };
        if (it.k === "_filter" || it.k === "_cat" || it.k === "_page") return currentPageBookmark(totalPages);
        if (it.k === "fav" && it.favObj) return it.favObj;
        return null;
    };
    const pagedMenuItems = () => {
        if (page === "vars") {
            const all = varEntries();
            const totalPages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
            if (epage >= totalPages) epage = totalPages - 1;
            if (epage < 0) epage = 0;
            const slice = all.slice(epage * PAGE_SIZE, (epage + 1) * PAGE_SIZE);
            const bmFav = isFaved(currentPageBookmark(totalPages));
            const rows = [
                { k: "_filter", label: L.filterLabel, v: varFilter === "common" ? L.varTabCommon : L.varTabAll },
                { k: "_page", label: (bmFav ? "★ " : "") + L.pageLabel, v: L.pageJumpHint(epage + 1, totalPages), isPageRow: true, fav: bmFav },
            ];
            if (!slice.length) rows.push({ k: "_empty", label: L.noMatch, dim: true });
            for (const x of slice) {
                const val = window.$gameVariables && typeof $gameVariables.value === "function" ? $gameVariables.value(x.id) : 0;
                const fv = isFaved({ type: "var", id: x.id });
                rows.push({ k: "var", id: x.id, name: x.name, label: (fv ? "★ " : "") + "#" + x.id + " " + x.name, v: String(val), act: true, fav: fv });
            }
            return { rows, totalPages };
        }
        if (page === "switches") {
            const all = swEntries();
            const totalPages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
            if (epage >= totalPages) epage = totalPages - 1;
            if (epage < 0) epage = 0;
            const slice = all.slice(epage * PAGE_SIZE, (epage + 1) * PAGE_SIZE);
            const bmFav = isFaved(currentPageBookmark(totalPages));
            const rows = [
                { k: "_filter", label: L.filterLabel, v: swFilter === "all" ? L.swTabAll : L.swTabOn },
                { k: "_page", label: (bmFav ? "★ " : "") + L.pageLabel, v: L.pageJumpHint(epage + 1, totalPages), isPageRow: true, fav: bmFav },
            ];
            if (!slice.length) rows.push({ k: "_empty", label: L.noMatch, dim: true });
            for (const x of slice) {
                const fv = isFaved({ type: "sw", id: x.id });
                rows.push({ k: "sw", id: x.id, name: x.name, label: (fv ? "★ " : "") + "#" + x.id + " " + x.name, v: x.on ? L.on : L.off, act: true, fav: fv });
            }
            return { rows, totalPages };
        }
        if (page === "items") {
            const all = itemEntries();
            const totalPages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
            if (epage >= totalPages) epage = totalPages - 1;
            if (epage < 0) epage = 0;
            const slice = all.slice(epage * PAGE_SIZE, (epage + 1) * PAGE_SIZE);
            const bmFav = isFaved(currentPageBookmark(totalPages));
            const rows = [
                { k: "_cat", label: L.catLabel, v: L.itemCats[itemCat] },
                { k: "_page", label: (bmFav ? "★ " : "") + L.pageLabel, v: L.pageJumpHint(epage + 1, totalPages), isPageRow: true, fav: bmFav },
            ];
            if (!slice.length) rows.push({ k: "_empty", label: L.noMatch, dim: true });
            for (const x of slice) {
                const qty = window.$gameParty && typeof $gameParty.numItems === "function" ? $gameParty.numItems(x.item) : 0;
                const fv = isFaved({ type: "item", id: x.id, cat: itemCat });
                rows.push({ k: "item", item: x.item, id: x.id, name: x.name, label: (fv ? "★ " : "") + "#" + x.id + " " + x.name, v: "×" + qty, act: true, fav: fv });
            }
            return { rows, totalPages };
        }
        if (page === "favs") {
            const all = getGameFavs();
            const totalPages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
            if (epage >= totalPages) epage = totalPages - 1;
            if (epage < 0) epage = 0;
            const slice = all.slice(epage * PAGE_SIZE, (epage + 1) * PAGE_SIZE);
            const rows = [
                { k: "_page", label: L.pageLabel, v: L.pageJumpHint(epage + 1, totalPages), isPageRow: true },
            ];
            if (!slice.length) rows.push({ k: "_empty", label: L.favEmpty, dim: true });
            for (const f of slice) {
                let vText = "";
                if (f.type === "var") {
                    vText = String(window.$gameVariables && typeof $gameVariables.value === "function" ? $gameVariables.value(f.id) : 0);
                } else if (f.type === "sw") {
                    vText = (window.$gameSwitches && typeof $gameSwitches.value === "function" && $gameSwitches.value(f.id)) ? L.on : L.off;
                } else if (f.type === "item") {
                    const src = f.cat === 1 ? window.$dataWeapons : f.cat === 2 ? window.$dataArmors : window.$dataItems;
                    const itemObj = Array.isArray(src) ? src[f.id] : null;
                    const qty = itemObj && window.$gameParty && typeof $gameParty.numItems === "function" ? $gameParty.numItems(itemObj) : 0;
                    vText = "×" + qty;
                } else if (f.type === "actor") {
                    const mem = getPartyMembers();
                    const a = mem.find(m => (typeof m.actorId === "function" ? m.actorId() : m._actorId) === f.id) || mem[f.idx || 0];
                    vText = a ? ("Lv." + (a.level | 0)) : "-";
                } else if (f.type === "page") {
                    vText = "P" + f.page;
                }
                rows.push({ k: "fav", favObj: f, label: "★ " + f.label, v: vText, act: true, fav: true });
            }
            return { rows, totalPages };
        }
        if (page === "actors") {
            const mem = getPartyMembers();
            const rows = mem.length
                ? mem.map((a, i) => {
                    const aid = typeof a.actorId === "function" ? a.actorId() : (a._actorId || (i + 1));
                    const rawName = typeof a.name === "function" ? a.name() : (a._name || ("Actor " + (i + 1)));
                    const fv = isFaved({ type: "actor", id: aid });
                    return { k: "actor", idx: i, actorId: aid, rawLabel: rawName, label: (fv ? "★ " : "") + rawName, v: "Lv." + (a.level | 0), act: true, fav: fv };
                })
                : [{ k: "_empty", label: L.cheatNoParty, dim: true }];
            return { rows, totalPages: 1 };
        }
        // page === "actorParams"
        const mem = getPartyMembers();
        const a = mem[selActorIdx] || mem[0];
        if (!a) return { rows: [{ k: "_empty", label: L.cheatNoParty, dim: true }], totalPages: 1 };
        const rows = [{ k: "lv", label: L.actorLv, v: String(a.level | 0), act: true }];
        for (let pid = 0; pid < 8; pid++) {
            const pv = typeof a.param === "function" ? a.param(pid) : 0;
            rows.push({ k: "param", pid, label: L.params[pid] || ("P" + pid), v: String(pv), act: true });
        }
        return { rows, totalPages: 1 };
    };
    const isPagedView = () => page === "vars" || page === "switches" || page === "items" || page === "favs";
    const openJumpPageNumpad = () => {
        if (!isPagedView()) return false;
        const { totalPages } = pagedMenuItems();
        openNumpad({
            title: L.jumpPageTitle(totalPages),
            currentLabel: L.curPageLabel(epage + 1, totalPages),
            maxVal: totalPages,
            allowZero: false,
            backPage: page,
            onAdd: v => { epage = Math.max(1, Math.min(totalPages, v | 0)) - 1; },
            onSet: v => { epage = Math.max(1, Math.min(totalPages, v | 0)) - 1; },
        });
        draw();
        return true;
    };
    const toggleRowFav = idx => {
        if (page !== "vars" && page !== "switches" && page !== "items" && page !== "actors" && page !== "favs") return false;
        const { rows, totalPages } = pagedMenuItems();
        const it = rows[idx];
        const obj = rowToFavObj(it, totalPages);
        if (!obj) return false;
        toggleFavObj(obj);
        draw();
        return true;
    };
    const stepPage = d => {
        if (isPagedView()) {
            const { totalPages } = pagedMenuItems();
            epage = (epage + d + totalPages) % totalPages;
            draw();
            return true;
        }
        if (page === "keymap") {
            const { totalPages } = pagedKeyItems();
            if (totalPages > 1) { kmpage = (kmpage + d + totalPages) % totalPages; draw(); return true; }
            return false;
        }
        if (page === "keymapPick") {
            const { totalPages } = pagedKeyPickItems();
            if (totalPages > 1) { kppage = (kppage + d + totalPages) % totalPages; draw(); return true; }
            return false;
        }
        if (page === "backups") {
            const isMulti = !!(BACKUP_SLOTS.length > 1 && resolveActiveSlot());
            const pageCap = isMulti ? 7 : 8;
            const totalPages = Math.max(1, Math.ceil(backups.length / pageCap));
            if (totalPages > 1) { bpage = (bpage + d + totalPages) % totalPages; draw(); return true; }
            return false;
        }
        if (page === "cheats") {
            cheatTab = (cheatTab + (d < 0 ? 3 : 1)) % 4;
            csel = 0;
            draw();
            return true;
        }
        stopPageRepeat();
        return false;
    };
    const startPageRepeat = (dir, keyTag) => {
        const tag = keyTag || "";
        if (pageRepDir === dir && pageRepKey === tag && (pageRepTimer || pageRepInterval)) return false;
        stopPageRepeat();
        if (!stepPage(dir)) return false;
        pageRepDir = dir;
        pageRepKey = tag;
        pageRepTimer = setTimeout(() => {
            pageRepTimer = null;
            pageRepInterval = setInterval(() => {
                if (!open || (isLiveSplitActive() && liveSplitFocus === "game")) { stopPageRepeat(); return; }
                stepPage(dir);
            }, 110);
            pageRepFastTimer = setTimeout(() => {
                pageRepFastTimer = null;
                if (!pageRepInterval) return;
                clearInterval(pageRepInterval);
                pageRepInterval = setInterval(() => {
                    if (!open || (isLiveSplitActive() && liveSplitFocus === "game")) { stopPageRepeat(); return; }
                    stepPage(dir);
                }, 60);
            }, 850);
        }, 350);
        return true;
    };
    const executeFav = f => {
        if (!f) return;
        if (f.type === "var") {
            const names = (window.$dataSystem && $dataSystem.variables) || [];
            const nm = String(names[f.id] || f.label || ("#" + f.id));
            const cv = window.$gameVariables && typeof $gameVariables.value === "function" ? $gameVariables.value(f.id) : 0;
            openNumpad({ title: "#" + f.id + " " + nm, currentLabel: L.curVal + formatComma(cv), maxVal: GOLD_CAP, allowZero: true, backPage: "favs", onAdd: v => addVariable(f.id, v), onSet: v => setVariable(f.id, v) });
        } else if (f.type === "sw") {
            toggleSwitch(f.id);
        } else if (f.type === "item") {
            const src = f.cat === 1 ? window.$dataWeapons : f.cat === 2 ? window.$dataArmors : window.$dataItems;
            const itemObj = Array.isArray(src) ? src[f.id] : null;
            if (!itemObj) return;
            const cq = window.$gameParty && typeof $gameParty.numItems === "function" ? $gameParty.numItems(itemObj) : 0;
            const mx = window.$gameParty && typeof $gameParty.maxItems === "function" ? (Number($gameParty.maxItems(itemObj)) || 9999) : 9999;
            openNumpad({ title: "#" + f.id + " " + (itemObj.name || f.label), currentLabel: L.curQty + formatComma(cq), maxVal: mx, allowZero: true, backPage: "favs", onAdd: v => addItemCount(itemObj, v), onSet: v => setItemCount(itemObj, v) });
        } else if (f.type === "actor") {
            const mem = getPartyMembers();
            const found = mem.findIndex(m => (typeof m.actorId === "function" ? m.actorId() : m._actorId) === f.id);
            selActorIdx = found >= 0 ? found : Math.min(Math.max(0, f.idx | 0), Math.max(0, mem.length - 1));
            actorBackPage = "favs";
            esel = 0;
            page = "actorParams";
        } else if (f.type === "page") {
            if (f.editor === "vars") { if (f.view) varFilter = f.view; page = "vars"; }
            else if (f.editor === "switches") { if (f.view) swFilter = f.view; page = "switches"; }
            else if (f.editor === "items") { if (f.cat !== undefined) itemCat = f.cat | 0; page = "items"; }
            epage = Math.max(0, (f.page | 0) - 1);
            esel = 0;
        }
    };
    const row = (box, label, on, value, cls, idx, opts) => {
        const r = document.createElement("div"); r.className = "row" + (on ? " sel" : "") + (cls ? " " + cls : "");
        if (idx !== undefined) {
            if (!r.dataset) r.dataset = {};
            r.dataset.idx = String(idx);
            if (opts && opts.isPageRow) r.dataset.pageRow = "1";
            if (opts && typeof opts.fav === "boolean") r.dataset.fav = opts.fav ? "1" : "0";
            r.onclick = e => {
                if (e && e.stopPropagation) e.stopPropagation();
                if (!open) return;
                if (page === "main") sel = idx;
                else if (page === "cheats") csel = idx;
                else if (page === "vars" || page === "switches" || page === "items" || page === "favs" || page === "actors" || page === "actorParams") esel = idx;
                else if (page === "keymap") ksel = idx;
                else if (page === "keymapPick") kpsel = idx;
                else if (page === "backups") bsel = idx;
                else if (page === "backupDetail") bdsel = idx;
                else if (page === "msgAssist") msel = idx;
                else if (page === "askQuit" || page === "askRestore" || page === "askDelete" || page === "askReset") askYes = idx === 1;
                if (opts && opts.isPageRow) { openJumpPageNumpad(); return; }
                onKey({ key: "Enter", type: "keydown", preventDefault() {}, stopImmediatePropagation() {} });
            };
        }
        const a = document.createElement("span"); a.textContent = label; r.appendChild(a);
        if (value !== undefined) { const b = document.createElement("span"); b.className = "v"; b.textContent = value; r.appendChild(b); }
        if (idx !== undefined && opts && typeof opts.fav === "boolean") {
            const fb = document.createElement("span");
            fb.className = "fav-btn" + (opts.fav ? " on" : "");
            if (!fb.dataset) fb.dataset = {};
            fb.dataset.favIdx = String(idx);
            fb.textContent = opts.fav ? "★" : "☆";
            fb.onclick = e => {
                if (e && e.stopPropagation) e.stopPropagation();
                if (!open) return;
                toggleRowFav(idx);
            };
            r.appendChild(fb);
        }
        box.appendChild(r);
    };
    const renderPagerBar = (box, h, curPage, totalPages) => {
        if (!totalPages || totalPages <= 1) return;
        h.textContent = h.textContent + "  ·  " + L.pageBadge(curPage + 1, totalPages);
        const bar = document.createElement("div");
        bar.className = "pmz-pager";
        if (!bar.dataset) bar.dataset = {};
        bar.dataset.curPage = String(curPage);
        bar.dataset.totalPages = String(totalPages);
        const hasPrev = curPage > 0;
        const hasNext = curPage < totalPages - 1;
        const prevBtn = document.createElement("div");
        prevBtn.className = "pmz-pbtn" + (hasPrev ? "" : " dim");
        if (!prevBtn.dataset) prevBtn.dataset = {};
        prevBtn.dataset.pdir = "-1";
        prevBtn.textContent = L.pagerPrev;
        prevBtn.onclick = e => {
            if (e && e.stopPropagation) e.stopPropagation();
            if (!open || !hasPrev) return;
            stepPage(-1);
        };
        const ind = document.createElement("div");
        ind.className = "pmz-pind";
        ind.textContent = L.pagerCenter(curPage + 1, totalPages);
        const nextBtn = document.createElement("div");
        nextBtn.className = "pmz-pbtn" + (hasNext ? "" : " dim");
        if (!nextBtn.dataset) nextBtn.dataset = {};
        nextBtn.dataset.pdir = "1";
        nextBtn.textContent = L.pagerNext;
        nextBtn.onclick = e => {
            if (e && e.stopPropagation) e.stopPropagation();
            if (!open || !hasNext) return;
            stepPage(1);
        };
        bar.appendChild(prevBtn);
        bar.appendChild(ind);
        bar.appendChild(nextBtn);
        box.appendChild(bar);
    };
    const say = (box, t, cls) => { const q = document.createElement("div"); q.className = cls || "ask"; q.textContent = t; box.appendChild(q); };
    const draw = () => {
        try {
            drawImpl();
        } catch (err) {
            try { console.error("[PMZ_MENU] draw error:", err && err.stack ? err.stack : err); } catch (_) {}
            try { if (open && page !== "main") { page = "main"; drawImpl(); } } catch (_) { try { hide(); } catch (_2) {} }
        }
    };
    const drawImpl = () => {
        if (!layer) return;
        const box = layer.firstChild;
        box.textContent = "";
        const h = document.createElement("h1");
        h.textContent = page === "prebuild" ? L.prebuild
            : page === "numpad" ? ((numCfg && numCfg.title) || L.customGold)
            : page === "vars" ? L.varEdit
            : page === "switches" ? L.swEdit
            : page === "items" ? L.itemEdit
            : page === "favs" ? L.favs
            : page === "actors" || page === "actorParams" ? L.actorEdit
            : page === "cheats" ? L.cheats
            : page === "backups" || page === "backupDetail" || page === "askRestore" || page === "askDelete" ? L.backups
            : page === "msgAssist" ? L.msgAssist
            : page === "keymapPick" ? L.kmPickTitle(BTN_LABEL[pickBtnId] || String(pickBtnId).toUpperCase())
            : page === "keymap" || page === "askReset" ? L.keymap
            : L.title;
        box.appendChild(h);
        const snapTagOf = b => {
            const base = b.type === "manual" ? L.snapTagManual
                : b.type === "pre-cheat" ? L.snapTagPreCheat
                : b.type === "before-restore" ? L.snapTagBeforeRestore
                : L.snapTagAuto;
            return base + (b.locked ? L.snapTagLock : "");
        };
        const backupRows = () => {
            const curSlot = resolveActiveSlot();
            const hasSlots = !!(BACKUP_SLOTS.length >= 1 && curSlot);
            const isMulti = !!(BACKUP_SLOTS.length > 1 && curSlot);
            const roTag = curSlot && curSlot.readOnly ? (ui.startsWith("ja") || ui.startsWith("en") ? " [RO]" : " [只读]") : "";
            const rows = [];
            if (isMulti) {
                rows.push({
                    k: "_switchVol",
                    label: L.snapSwitchVol,
                    v: curSlot.label + roTag + " (" + (curSlot.isSameAsSave ? L.snapModeSame : L.snapModeOther) + ")",
                });
            }
            rows.push({ k: "_create", label: L.snapCreate, act: true });
            const pageCap = isMulti ? 7 : 8;
            const totalPages = Math.max(1, Math.ceil(backups.length / pageCap));
            if (bpage >= totalPages) bpage = totalPages - 1;
            if (bpage < 0) bpage = 0;
            const slice = backups.slice(bpage * pageCap, (bpage + 1) * pageCap);
            slice.forEach(b => {
                rows.push({
                    k: "backup",
                    label: snapTagOf(b) + " " + b.label,
                    v: b.summary || L.files(b.files),
                    act: true,
                    backup: b,
                });
            });
            return { rows, totalPages, curPage: bpage, curSlot, hasSlots, isMulti };
        };
        if (page === "askQuit" || page === "askRestore" || page === "askDelete" || page === "askReset") {
            const prompt = page === "askQuit" ? (canAutoSaveNow() ? L.quitAskAuto : L.quitAsk)
                : page === "askReset" ? L.resetAsk
                : page === "askDelete" ? L.snapDelAsk(pick ? pick.label : "")
                : L.restoreAsk(pick ? pick.label : "");
            const yesLabel = page === "askQuit" ? L.yes
                : page === "askReset" ? L.resetYes
                : page === "askDelete" ? L.snapDelYes
                : L.restore;
            say(box, prompt);
            row(box, L.no, !askYes, undefined, undefined, 0);
            row(box, yesLabel, askYes, undefined, undefined, 1);
        } else if (page === "msg") {
            say(box, message);
            row(box, L.ok, true, undefined, undefined, 0);
        } else if (page === "prebuild") {
            say(box, L.prebuildNote, "note");
            say(box, prebuild.text);
            if (prebuild.done) row(box, L.ok, true, undefined, undefined, 0);
        } else if (page === "backups") {
            const { rows, totalPages, curPage, curSlot, hasSlots } = backupRows();
            if (hasSlots && curSlot) {
                const roTag = curSlot.readOnly ? (ui.startsWith("ja") || ui.startsWith("en") ? " [RO]" : " [只读]") : "";
                say(box, L.snapVolLine(SAVE_VOL_LABEL || "save", curSlot.label + roTag, !curSlot.isSameAsSave, curSlot.freeMB), "note");
                if (curSlot.hostPath) say(box, curSlot.hostPath, "note");
            } else if (HOST_SAVE_DIR) {
                say(box, L.snapHostSave + HOST_SAVE_DIR, "note");
            }
            if (bsel >= rows.length) bsel = rows.length - 1;
            if (bsel < 0) bsel = 0;
            rows.forEach((it, i) => row(box, it.label, i === bsel, it.v, undefined, i));
            if (!backups.length) say(box, L.noBackups, "note");
            renderPagerBar(box, h, curPage, totalPages);
        } else if (page === "backupDetail") {
            const infoText = pick ? (snapTagOf(pick) + " " + pick.label + " · " + (pick.summary || L.files(pick.files))) : "";
            say(box, infoText);
            const otherSlot = otherBackupSlot();
            const dlen = otherSlot ? 4 : 3;
            if (bdsel >= dlen) bdsel = dlen - 1;
            row(box, L.snapDetailRestore, bdsel === 0, undefined, undefined, 0);
            row(box, pick && pick.locked ? L.snapDetailUnlock : L.snapDetailLock, bdsel === 1, undefined, undefined, 1);
            row(box, L.snapDetailDelete, bdsel === 2, undefined, pick && pick.locked ? "dim" : undefined, 2);
            if (otherSlot) row(box, L.snapCopyTo(otherSlot.label), bdsel === 3, undefined, undefined, 3);
        } else if (page === "numpad") {
            const curG = window.$gameParty && typeof $gameParty.gold === "function" ? $gameParty.gold() : (window.$gameParty ? $gameParty._gold : 0);
            const cur = document.createElement("div"); cur.className = "numcur";
            cur.textContent = (numCfg && numCfg.currentLabel) ? numCfg.currentLabel : (L.curGold + formatComma(curG));
            box.appendChild(cur);
            const disp = document.createElement("div"); disp.className = "numdisp"; disp.textContent = formatComma(numValue()); box.appendChild(disp);
            const grid = document.createElement("div"); grid.className = "numgrid"; box.appendChild(grid);
            NUM_KEYS().forEach((nk, i) => {
                const btn = document.createElement("div");
                btn.className = "numbtn" + (nk.act ? " act" : "") + (i === numCur ? " sel" : "");
                if (!btn.dataset) btn.dataset = {};
                btn.dataset.nidx = String(i);
                btn.textContent = nk.t;
                btn.onclick = e => {
                    if (e && e.stopPropagation) e.stopPropagation();
                    if (!open || page !== "numpad") return;
                    numCur = i;
                    numPress(nk.k);
                    draw();
                };
                grid.appendChild(btn);
            });
        } else if (page === "vars" || page === "switches" || page === "items" || page === "favs" || page === "actors" || page === "actorParams") {
            const list = document.createElement("div"); list.className = "list"; box.appendChild(list);
            const { rows, totalPages } = pagedMenuItems();
            if (esel >= rows.length) esel = rows.length - 1;
            if (esel < 0) esel = 0;
            rows.forEach((it, i) => row(list, it.label, i === esel, it.v !== undefined ? (it.act ? it.v : "‹ " + it.v + " ›") : undefined, it.dim ? "dim" : undefined, i, it));
            const s = list.querySelector(".row.sel");
            if (esel === 0) list.scrollTop = 0;
            else if (s && s.scrollIntoView) s.scrollIntoView({ block: "nearest" });
            if (page !== "actorParams") renderPagerBar(box, h, epage, totalPages);
        } else if (page === "cheats") {
            const list = document.createElement("div"); list.className = "list"; box.appendChild(list);
            const clist = cheatItems();
            if (csel >= clist.length) csel = clist.length - 1;
            clist.forEach((it, i) => row(list, it.label, i === csel, it.v !== undefined ? "‹ " + it.v + " ›" : undefined, undefined, i));
            const s = list.querySelector(".row.sel");
            if (csel === 0) list.scrollTop = 0;
            else if (s && s.scrollIntoView) s.scrollIntoView({ block: "nearest" });
        } else if (page === "msgAssist") {
            msgAssistItems().forEach((it, i) => row(box, it.label, i === msel, "‹ " + it.v + " ›", undefined, i));
        } else if (page === "keymap") {
            const { rows, totalPages, curPage } = pagedKeyItems();
            if (ksel >= rows.length) ksel = rows.length - 1;
            if (ksel < 0) ksel = 0;
            rows.forEach((it, i) => row(box, it.label, i === ksel, it.v !== undefined ? "‹ " + it.v + " ›" : undefined, undefined, i));
            say(box, L.kmReservedNote, "note");
            renderPagerBar(box, h, curPage, totalPages);
        } else if (page === "keymapPick") {
            const { rows, totalPages, curPage } = pagedKeyPickItems();
            if (kpsel >= rows.length) kpsel = rows.length - 1;
            if (kpsel < 0) kpsel = 0;
            rows.forEach((it, i) => row(box, it.label, i === kpsel, it.v !== undefined ? "‹ " + it.v + " ›" : undefined, undefined, i));
            say(box, L.kmReservedNote, "note");
            renderPagerBar(box, h, curPage, totalPages);
        } else {
            const list = document.createElement("div"); list.className = "list"; box.appendChild(list);   // compact rows: the main page has too many rows for 480 px otherwise
            items().forEach((it, i) => row(list, it.label, i === sel, it.v !== undefined ? "‹ " + it.v + " ›" : undefined, undefined, i));
            const n = rtNote(); if (n) say(box, n, "note");
            const s = list.querySelector(".row.sel");
            if (sel === 0) list.scrollTop = 0;
            else if (s && s.scrollIntoView) s.scrollIntoView({ block: "nearest" });
        }
        const k = document.createElement("div"); k.className = "keys";
        k.textContent = page === "numpad" ? L.numKeys : page === "favs" ? L.favsKeys : (page === "vars" || page === "switches" || page === "items") ? L.pagedKeys : L.keys;
        box.appendChild(k);
    };
    const syncLiveSplit = () => {
        const active = isLiveSplitActive();
        globalThis.__pmzLiveSplit = {
            active,
            focus: liveSplitFocus,
            showCheats: !!set.showCheats,
            dsQuickBar: !!set.dsQuickBar,
            dsLiveSplit: !!set.dsLiveSplit,
            focusBanner: liveSplitFocus === "game" ? L.dsFocusGame : L.dsFocusCheat,
            closeLabel: L.dsCloseSplit,
        };
    };
    syncLiveSplit();
    const setLiveSplitFocus = f => {
        if (!isLiveSplitActive()) return false;
        liveSplitFocus = f === "game" ? "game" : "cheat";
        if (liveSplitFocus === "game") stopPageRepeat();
        syncLiveSplit();
        try { if (typeof globalThis.__pmzReleaseInputKeys === "function") globalThis.__pmzReleaseInputKeys(); } catch (_) {}
        if (window.Input && typeof Input.clear === "function") Input.clear();
        if (window.TouchInput && typeof TouchInput.clear === "function") TouchInput.clear();
        draw();
        return true;
    };
    const toggleLiveSplitFocus = () => setLiveSplitFocus(liveSplitFocus === "game" ? "cheat" : "game");
    const exitLiveSplit = () => {
        stopPageRepeat();
        liveSplitActive = false;
        liveSplitFocus = "cheat";
        hide();
        syncLiveSplit();
    };
    const show = () => {
        if (!layer) {
            document.head.appendChild(css);
            layer = document.createElement("div"); layer.id = "pmzMenu";
            layer.appendChild(document.createElement("div")).className = "box";
            if (layer.addEventListener) layer.addEventListener("click", e => {
                if (!open) return;
                if (e.target === layer) {
                    if (isLiveSplitActive()) { setLiveSplitFocus("game"); return; }
                    if (page === "main") hide();
                    else { page = page === "numpad" ? "cheats" : (page === "askRestore" || page === "askDelete") ? "backupDetail" : page === "backupDetail" ? "backups" : page === "keymapPick" ? "keymap" : page === "askReset" ? "keymap" : "main"; draw(); }
                    return;
                }
                const nbtn = e.target && e.target.closest ? e.target.closest(".numbtn") : null;
                if (page === "numpad" && nbtn && nbtn.dataset && nbtn.dataset.nidx !== undefined) {
                    const nidx = parseInt(nbtn.dataset.nidx, 10);
                    if (isFinite(nidx)) { numCur = nidx; numPress(NUM_KEYS()[nidx].k); draw(); }
                    return;
                }
                const pbtn = e.target && e.target.closest ? e.target.closest(".pmz-pbtn") : null;
                if (pbtn && pbtn.dataset && pbtn.dataset.pdir !== undefined) {
                    if (!String(pbtn.className || "").includes("dim")) {
                        stepPage(parseInt(pbtn.dataset.pdir, 10) || 1);
                    }
                    return;
                }
                const el = e.target && e.target.closest ? e.target.closest(".row") : null;
                if (!el || el.dataset.idx === undefined) return;
                const idx = parseInt(el.dataset.idx, 10);
                if (!isFinite(idx)) return;
                if (page === "main") sel = idx;
                else if (page === "cheats") csel = idx;
                else if (page === "vars" || page === "switches" || page === "items" || page === "favs" || page === "actors" || page === "actorParams") esel = idx;
                else if (page === "keymap") ksel = idx;
                else if (page === "keymapPick") kpsel = idx;
                else if (page === "backups") bsel = idx;
                else if (page === "backupDetail") bdsel = idx;
                else if (page === "msgAssist") msel = idx;
                else if (page === "askQuit" || page === "askRestore" || page === "askDelete" || page === "askReset") askYes = idx === 1;
                onKey({ key: "Enter", type: "keydown", preventDefault() {}, stopImmediatePropagation() {} });
            });
            document.body.appendChild(layer);
        }
        if (typeof globalThis.__pmzReleaseInputKeys === "function") { try { globalThis.__pmzReleaseInputKeys(); } catch (_) {} }
        open = true; sel = 0; page = "main"; liveSplitActive = false; liveSplitFocus = "cheat"; layer.hidden = false; r1Held = false; syncLiveSplit(); syncMsgBadge(); draw();
        if (window.Input) Input.clear();
    };
    let hinted = false, autoLoaded = false, autoTries = 0;
    const jumpToCleanTitle = () => {
        autoLoaded = true;
        paused = false;
        try { if (window.AudioManager && typeof AudioManager.stopAll === "function") AudioManager.stopAll(); } catch (_) {}
        if (window.SceneManager && Array.isArray(SceneManager._stack)) SceneManager._stack.length = 0;
        if (window.SceneManager && window.Scene_Title && typeof SceneManager.goto === "function") {
            SceneManager.goto(Scene_Title);
        }
    };
    let pendingTitleAfterRestore = false;
    const hide = () => {
        stopPageRepeat();
        open = false;
        liveSplitActive = false;
        liveSplitFocus = "cheat";
        syncLiveSplit();
        syncMsgBadge();
        if (layer) layer.hidden = true;
        if (window.Input) Input.clear();
        if (pendingTitleAfterRestore) {
            pendingTitleAfterRestore = false;
            jumpToCleanTitle();
        }
    };
    const cycleOpt = (arr, cur, d) => {
        const i = arr.indexOf(cur);
        return arr[(i < 0 ? 0 : i + (d || 1) + arr.length) % arr.length];
    };
    const change = (k, d) => {
        if (k === "fps") { ConfigManager.gkdFrameRate = ConfigManager.gkdFrameRate === 60 ? 30 : 60; ConfigManager._gkdUserChangedFps = true; ConfigManager._gkdSavedFrameRate = ConfigManager.gkdFrameRate; try { ConfigManager.save(); } catch (e) {} }
        else if (k === "speed") speed = cycleOpt(SPEED_OPTS, speed, d);
        else if (k === "showFps") { set.showFps = !set.showFps; save("showFps"); fpsTick(); }
        else if (k === "volume") { set.volume = Math.max(0, Math.min(100, set.volume + (d || 1) * 10)); applyVolume(); save("volume"); }
        else if (k === "scale") { set.renderScale = cycleOpt(RS_OPTS, normRenderScale(set.renderScale), d); globalThis.__pmzRenderScaleMode = set.renderScale; save("renderScale"); if (typeof window.PMZ_applyRenderScale === "function") window.PMZ_applyRenderScale(set.renderScale); }
        else if (k === "dispMode") { set.displayMode = DISP_OPTS[(DISP_OPTS.indexOf(set.displayMode) + (d || 1) + DISP_OPTS.length) % DISP_OPTS.length]; save("displayMode"); if (typeof window.PMZ_applyDisplayMode === "function") window.PMZ_applyDisplayMode(set.displayMode); }
        else if (k === "smooth") { set.smooth = !smoothEff(); save("smooth"); if (typeof window.PMZ_applySmooth === "function") window.PMZ_applySmooth(set.smooth); }
        else if (k === "shader") { set.shader = SHADER_OPTS[(SHADER_OPTS.indexOf(set.shader) + (d || 1) + SHADER_OPTS.length) % SHADER_OPTS.length]; save("shader"); if (typeof window.PMZ_applyShader === "function") window.PMZ_applyShader(set.shader); }
        else if (k === "compatMode") { set.compatMode = !set.compatMode; save("compatMode"); }
        else if (k === "autosave") { set.autosave = !set.autosave; save("autosave"); }
        else if (k === "stopES") { set.stopES = !set.stopES; save("stopES"); }
        else if (k === "runtime" && HAS_NW) { set.runtime = RT_OPTS[(RT_OPTS.indexOf(rtEff()) + (d || 1) + RT_OPTS.length) % RT_OPTS.length]; rtChanged = true; save("runtime"); }
        else if (k === "vmouse" && globalThis.__pmzVmouse) { globalThis.__pmzVmouse.toggle(); }
        else if (k === "showCheats") { set.showCheats = !set.showCheats; save("showCheats"); if (!set.showCheats) { liveSplitActive = false; } syncLiveSplit(); }
        else if (k === "dsQuickBar" && IS_DS) { set.dsQuickBar = !set.dsQuickBar; save("dsQuickBar"); syncLiveSplit(); }
        else if (k === "dsLiveSplit" && IS_DS) { set.dsLiveSplit = !set.dsLiveSplit; save("dsLiveSplit"); }
        else if (k === "msgMode") {
            const idx = MSG_MODE_ORDER.indexOf(msgMode);
            setMsgMode(MSG_MODE_ORDER[(idx + (d || 1) + MSG_MODE_ORDER.length) % MSG_MODE_ORDER.length]);
        } else if (k === "autoMsgDelay") {
            const cur = MSG_DELAY_OPTS.includes(Number(set.autoMsgDelayMs)) ? Number(set.autoMsgDelayMs) : 1500;
            set.autoMsgDelayMs = cycleOpt(MSG_DELAY_OPTS, cur, d);
            save("autoMsgDelayMs");
        } else if (k === "autoMsgDynamic") {
            set.autoMsgDynamic = !set.autoMsgDynamic;
            save("autoMsgDynamic");
        } else if (k === "skipStopOnChoice") {
            set.skipStopOnChoice = !set.skipStopOnChoice;
            save("skipStopOnChoice");
        } else if (k === "skipToggleKey") {
            set.skipToggleKey = cycleMsgKey(set.skipToggleKey, set.autoToggleKey, d);
            save("skipToggleKey");
        } else if (k === "autoToggleKey") {
            set.autoToggleKey = cycleMsgKey(set.autoToggleKey, set.skipToggleKey, d);
            save("autoToggleKey");
        }
    };
    const cheatChange = (k, d, isSubmit) => {
        if (k === "_tab") { cheatTab = (cheatTab + (d || 1) + 4) % 4; csel = 0; }
        else if (k === "speed") speed = cycleOpt(SPEED_OPTS, speed, d);
        else if (k === "msgMode") change("msgMode", d);
        else if (k === "fastForward") cheats.fastForward = !cheats.fastForward;
        else if (k === "godMode") cheats.godMode = !cheats.godMode;
        else if (k === "infMp") cheats.infMp = !cheats.infMp;
        else if (k === "dmgMult") cheats.dmgMult = cycleOpt(DMG_OPTS, cheats.dmgMult, d);
        else if (k === "expMult") cheats.expMult = cycleOpt(MULT_OPTS, cheats.expMult, d);
        else if (k === "goldMult") cheats.goldMult = cycleOpt(MULT_OPTS, cheats.goldMult, d);
        else if (k === "noclip") cheats.noclip = !cheats.noclip;
        else if (k === "moveBoost") cheats.moveBoost = cycleOpt(MOVE_OPTS, cheats.moveBoost, d);
        else if (k === "noEncounter") cheats.noEncounter = !cheats.noEncounter;
        else if (isSubmit) {
            if (k === "fullHeal") fullHeal();
            else if (k === "customGold") {
                const curG = window.$gameParty && typeof $gameParty.gold === "function" ? $gameParty.gold() : (window.$gameParty ? $gameParty._gold : 0);
                openNumpad({ title: L.customGold, currentLabel: L.curGold + formatComma(curG), maxVal: GOLD_CAP, backPage: "cheats", onAdd: v => addGold(v), onSet: v => setGold(v) });
            }
            else if (k === "favs") { epage = 0; esel = 0; page = "favs"; }
            else if (k === "varEdit") { epage = 0; esel = 0; page = "vars"; }
            else if (k === "swEdit") { epage = 0; esel = 0; page = "switches"; }
            else if (k === "itemEdit") { epage = 0; esel = 0; page = "items"; }
            else if (k === "actorEdit") { epage = 0; esel = 0; actorBackPage = "actors"; page = "actors"; }
            else if (k === "forceSave") { if (forceSave()) { hide(); return true; } }
            else if (k === "openDebug") { if (openDebug()) { hide(); return true; } }
            else if (k === "gold10k") addGold(10000);
            else if (k === "gold100k") addGold(100000);
            else if (k === "goldMax") addGold(999999, true);
            else if (k === "lv1") addPartyLevel(1);
            else if (k === "lv5") addPartyLevel(5);
            else if (k === "items10") grantConsumables(10);
            else if (k === "equips1") grantEquips(1);
        }
        return false;
    };
    // one-time image precompile (PMZ_IMG.prebuild from PocketMZ_Handheld / HandheldMV): runs while
    // the menu is open (the game is paused), progress shown on its page
    const prebuild = { text: "", done: true };
    const startPrebuild = () => {
        if (!prebuild.done) return;
        prebuild.done = false; prebuild.text = L.prebuildRun("");
        PMZ_IMG.prebuild(undefined, p => {
            prebuild.text = L.prebuildRun(p.done + " / " + p.total);
            if (open && page === "prebuild") draw();
        }).then(r => {
            prebuild.done = true;
            prebuild.text = r.error && !r.total ? L.prebuildNone : L.prebuildDone(r);
            if (open && page === "prebuild") draw();
        }, () => { prebuild.done = true; prebuild.text = L.prebuildDone({ built: 0, skipped: 0, failed: 1 }); });
    };
    const isOk = k => k === "Enter" || k === " ";
    const onKey = e => {
        try {
            onKeyImpl(e);
        } catch (err) {
            try { console.error("[PMZ_MENU] onKey error:", err && err.stack ? err.stack : err); } catch (_) {}
            try { if (open) hide(); } catch (_) {}
        }
    };
    const onKeyImpl = e => {
        const k = e.key === "End" ? "Escape" : e.key;   // Start sends End
        if (!open) return;   // opened with Select + X (or F2 + F1 in handheld hotkey mode)
        if (isLiveSplitActive() && liveSplitFocus === "game") return;
        e.preventDefault(); e.stopImmediatePropagation();
        if (e.type !== "keydown") return;
        if (f2Held) return;   // guard against gptokeyb sending Enter when F2 is released right after F2 + F1
        if (page === "askQuit" || page === "askRestore" || page === "askDelete" || page === "askReset") {
            const back = page === "askQuit" ? "main" : page === "askReset" ? "keymap" : "backupDetail";
            if (k.startsWith("Arrow")) askYes = !askYes;
            else if (k === "Escape") page = back;
            else if (isOk(k)) {
                if (!askYes) page = back;
                else if (page === "askQuit") { quitGame(); }
                else if (page === "askReset") { resetGptk(); page = "keymap"; }
                else if (page === "askDelete") {
                    try {
                        deleteBackup(pick);
                        backups = listBackups();
                        bpage = 0;
                        bsel = 0;
                        message = L.snapDeleted;
                    } catch (err) {
                        message = L.failed + ((err && err.message) || err);
                    }
                    pick = null;
                    page = "msg";
                } else {
                    try { restoreBackup(pick); backups = listBackups(); message = L.restored; pick = "restored"; pendingTitleAfterRestore = true; }
                    catch (err) { message = L.failed + ((err && err.message) || err); pick = null; }
                    page = "msg";
                }
            }
            draw(); return;
        }
        if (page === "msg") {
            if (isOk(k) || k === "Escape") {
                if (pick === "restored") { pick = null; hide(); return; }
                page = "backups";
            }
            draw(); return;
        }
        if (page === "prebuild") {
            if (prebuild.done && (isOk(k) || k === "Escape")) page = "main";
            draw(); return;
        }
        if (page === "backupDetail") {
            const otherSlot = otherBackupSlot();
            const dlen = otherSlot ? 4 : 3;
            if (k === "ArrowUp") bdsel = (bdsel + dlen - 1) % dlen;
            else if (k === "ArrowDown") bdsel = (bdsel + 1) % dlen;
            else if (k === "Escape") page = "backups";
            else if (isOk(k) && pick) {
                if (bdsel === 0) { page = "askRestore"; askYes = false; }
                else if (bdsel === 1) {
                    try {
                        setBackupLocked(pick, !pick.locked);
                        backups = listBackups();
                        const updated = backups.find(x => x.name === pick.name);
                        if (updated) pick = updated;
                        toast(pick.locked ? L.snapLockedMsg : L.snapUnlockedMsg);
                    } catch (err) {
                        message = L.failed + ((err && err.message) || err);
                        page = "msg";
                    }
                } else if (bdsel === 2) {
                    if (pick.locked) {
                        toast(L.snapLockedNoDel);
                    } else {
                        page = "askDelete";
                        askYes = false;
                    }
                } else if (bdsel === 3 && otherSlot) {
                    try {
                        copyBackupToSlot(pick, otherSlot);
                        toast(L.snapCopiedTo(otherSlot.label));
                    } catch (err) {
                        message = L.failed + ((err && err.message) || err);
                        page = "msg";
                    }
                }
            }
            draw(); return;
        }
        if (page === "backups") {
            const curSlot = resolveActiveSlot();
            const isMulti = !!(BACKUP_SLOTS.length > 1 && curSlot);
            const pageCap = isMulti ? 7 : 8;
            const totalPages = Math.max(1, Math.ceil(backups.length / pageCap));
            if (bpage >= totalPages) bpage = totalPages - 1;
            const bkRows = [];
            if (isMulti) bkRows.push({ k: "_switchVol" });
            bkRows.push({ k: "_create" });
            backups.slice(bpage * pageCap, (bpage + 1) * pageCap).forEach(b => bkRows.push({ k: "backup", backup: b }));
            const rowsLen = bkRows.length;
            if (bsel >= rowsLen) bsel = Math.max(0, rowsLen - 1);
            const curRow = bkRows[bsel];
            if (k === "ArrowUp" && rowsLen) bsel = (bsel + rowsLen - 1) % rowsLen;
            else if (k === "ArrowDown" && rowsLen) bsel = (bsel + 1) % rowsLen;
            else if (isPagePrevKey(k) || isPageNextKey(k)) {
                if (totalPages > 1) {
                    bpage = (bpage + (isPagePrevKey(k) ? totalPages - 1 : 1)) % totalPages;
                }
            }
            else if (k === "ArrowLeft" || k === "ArrowRight") {
                if (curRow && curRow.k === "_switchVol") {
                    cycleBackupSlot();
                    save();
                    try { backups = listBackups(); } catch (_) { backups = []; }
                    bpage = 0;
                }
            }
            else if (k === "Escape") {
                if (isLiveSplitActive()) { setLiveSplitFocus("game"); return; }
                page = "main";
            }
            else if (isOk(k) && curRow) {
                if (curRow.k === "_switchVol") {
                    cycleBackupSlot();
                    save();
                    try { backups = listBackups(); } catch (_) { backups = []; }
                    bpage = 0;
                } else if (curRow.k === "_create") {
                    try {
                        createBackupSnapshot("manual", true);
                        backups = listBackups();
                        bpage = 0;
                        bsel = backups.length ? (isMulti ? 2 : 1) : (isMulti ? 1 : 0);
                        toast(L.snapCreated);
                    } catch (err) {
                        message = L.failed + ((err && err.message) || err);
                        page = "msg";
                    }
                } else if (curRow.k === "backup" && curRow.backup) {
                    pick = curRow.backup;
                    bdsel = 0;
                    page = "backupDetail";
                }
            }
            draw(); return;
        }
        if (page === "numpad") {
            const keys = NUM_KEYS();
            if (k === "ArrowLeft") numCur = (numCur + keys.length - 1) % keys.length;
            else if (k === "ArrowRight") numCur = (numCur + 1) % keys.length;
            else if (k === "ArrowUp") numCur = (numCur + keys.length - 6) % keys.length;
            else if (k === "ArrowDown") numCur = (numCur + 6) % keys.length;
            else if (k === "Escape") page = (numCfg && numCfg.backPage) || "cheats";
            else if (isOk(k)) numPress(keys[numCur].k);
            draw(); return;
        }
        if (page === "vars" || page === "switches" || page === "items" || page === "favs" || page === "actors" || page === "actorParams") {
            const { rows, totalPages } = pagedMenuItems();
            const actDir = d => {
                const it = rows[esel];
                if (!it) return;
                if (it.k === "_filter") {
                    if (page === "vars") varFilter = varFilter === "common" ? "all" : "common";
                    else if (page === "switches") swFilter = swFilter === "all" ? "on" : "all";
                    epage = 0;
                } else if (it.k === "_cat") {
                    itemCat = (itemCat + d + 3) % 3;
                    epage = 0;
                } else if (it.k === "_page") {
                    if (!e.repeat) startPageRepeat(d, String(k).toLowerCase());
                }
            };
            if (k === "ArrowUp") esel = (esel + rows.length - 1) % rows.length;
            else if (k === "ArrowDown") esel = (esel + 1) % rows.length;
            else if (isPagePrevKey(k) || isPageNextKey(k)) {
                if (!e.repeat) startPageRepeat(isPagePrevKey(k) ? -1 : 1, String(k).toLowerCase());
                return;
            }
            else if (isXKey(k) && isPagedView()) {
                openJumpPageNumpad();
                return;
            }
            else if (isYKey(k) && page !== "actorParams") {
                toggleRowFav(esel);
                return;
            }
            else if (k === "ArrowLeft" || k === "ArrowRight") actDir(k === "ArrowLeft" ? -1 : 1);
            else if (k === "Escape") {
                stopPageRepeat();
                if (page === "actorParams") { page = actorBackPage || "actors"; actorBackPage = "actors"; }
                else page = "cheats";
                esel = 0;
            }
            else if (isOk(k)) {
                const it = rows[esel];
                if (it) {
                    if (it.k === "_filter" || it.k === "_cat") actDir(1);
                    else if (it.k === "_page") { openJumpPageNumpad(); return; }
                    else if (it.k === "fav") executeFav(it.favObj);
                    else if (it.k === "var") {
                        const cv = window.$gameVariables && typeof $gameVariables.value === "function" ? $gameVariables.value(it.id) : 0;
                        openNumpad({ title: "#" + it.id + " " + it.name, currentLabel: L.curVal + formatComma(cv), maxVal: GOLD_CAP, allowZero: true, backPage: "vars", onAdd: v => addVariable(it.id, v), onSet: v => setVariable(it.id, v) });
                    } else if (it.k === "sw") {
                        toggleSwitch(it.id);
                    } else if (it.k === "item") {
                        const cq = window.$gameParty && typeof $gameParty.numItems === "function" ? $gameParty.numItems(it.item) : 0;
                        const mx = window.$gameParty && typeof $gameParty.maxItems === "function" ? (Number($gameParty.maxItems(it.item)) || 9999) : 9999;
                        openNumpad({ title: "#" + it.id + " " + it.name, currentLabel: L.curQty + formatComma(cq), maxVal: mx, allowZero: true, backPage: "items", onAdd: v => addItemCount(it.item, v), onSet: v => setItemCount(it.item, v) });
                    } else if (it.k === "actor") {
                        selActorIdx = it.idx; actorBackPage = "actors"; esel = 0; page = "actorParams";
                    } else if (it.k === "lv") {
                        const mem = getPartyMembers();
                        const a = mem[selActorIdx] || mem[0];
                        if (a) {
                            const maxLv = typeof a.maxLevel === "function" ? (a.maxLevel() | 0) : 99;
                            openNumpad({ title: L.actorLv, currentLabel: L.curVal + (a.level | 0), maxVal: maxLv > 0 ? maxLv : 99, allowZero: false, backPage: "actorParams", onAdd: v => setActorLevel(a, (a.level | 0) + v), onSet: v => setActorLevel(a, v) });
                        }
                    } else if (it.k === "param") {
                        const mem = getPartyMembers();
                        const a = mem[selActorIdx] || mem[0];
                        if (a) {
                            const pv = typeof a.param === "function" ? a.param(it.pid) : 0;
                            openNumpad({ title: it.label, currentLabel: L.curVal + formatComma(pv), maxVal: 9999999, allowZero: it.pid > 1, backPage: "actorParams", onAdd: v => addActorParam(a, it.pid, v), onSet: v => setActorParam(a, it.pid, v) });
                        }
                    }
                }
            }
            draw(); return;
        }
        if (page === "cheats") {
            const list = cheatItems();
            if (k === "ArrowUp") csel = (csel + list.length - 1) % list.length;
            else if (k === "ArrowDown") csel = (csel + 1) % list.length;
            else if (isPagePrevKey(k) || isPageNextKey(k)) { cheatTab = (cheatTab + (isPagePrevKey(k) ? 3 : 1)) % 4; csel = 0; }
            else if (k === "ArrowLeft" || k === "ArrowRight") {
                const it = list[csel];
                if (it && !it.act) cheatChange(it.k, k === "ArrowLeft" ? -1 : 1, false);
            }
            else if (k === "Escape") {
                if (isLiveSplitActive()) { setLiveSplitFocus("game"); return; }
                page = "main";
            }
            else if (isOk(k)) {
                const it = list[csel];
                if (it && cheatChange(it.k, 1, true)) return;
            }
            draw(); return;
        }
        if (page === "msgAssist") {
            const list = msgAssistItems();
            if (k === "ArrowUp") msel = (msel + list.length - 1) % list.length;
            else if (k === "ArrowDown") msel = (msel + 1) % list.length;
            else if (k === "ArrowLeft" || k === "ArrowRight") change(list[msel].k, k === "ArrowLeft" ? -1 : 1);
            else if (k === "Escape") page = "main";
            else if (isOk(k)) change(list[msel].k, 1);
            draw(); return;
        }
        if (page === "keymap") {
            const { rows, totalPages } = pagedKeyItems();
            if (ksel >= rows.length) ksel = Math.max(0, rows.length - 1);
            const cur = rows[ksel];
            const act = d => {
                if (!cur) return;
                const id = cur.k;
                if (id === "_preset") { toggleKmPreset(); return; }
                if (id === "touchSens") {
                    const c = TOUCH_SENS_OPTS.includes(Number(set.touchSensitivity)) ? Number(set.touchSensitivity) : 1.0;
                    set.touchSensitivity = cycleOpt(TOUCH_SENS_OPTS, c, d);
                    save("touchSensitivity"); syncInputCfg(); return;
                }
                if (id === "stickDz") {
                    const c = STICK_DZ_OPTS.includes(Number(set.stickDeadzone)) ? Number(set.stickDeadzone) : 0.25;
                    set.stickDeadzone = cycleOpt(STICK_DZ_OPTS, c, d);
                    save("stickDeadzone"); syncInputCfg(); return;
                }
                if (id === "cursorSpd") {
                    const c = CURSOR_SPD_OPTS.includes(Number(set.cursorSpeed)) ? Number(set.cursorSpeed) : 1.0;
                    set.cursorSpeed = cycleOpt(CURSOR_SPD_OPTS, c, d);
                    save("cursorSpeed"); syncInputCfg(); return;
                }
                if (id === "stick") cycleStick(d);
                else if (id !== "reset") cycleKey(id, d);
            };
            if (k === "ArrowUp") ksel = (ksel + rows.length - 1) % rows.length;
            else if (k === "ArrowDown") ksel = (ksel + 1) % rows.length;
            else if (isPagePrevKey(k) || isPageNextKey(k)) {
                if (totalPages > 1) kmpage = (kmpage + (isPagePrevKey(k) ? totalPages - 1 : 1)) % totalPages;
            }
            else if (k === "ArrowLeft") act(-1);
            else if (k === "ArrowRight") act(1);
            else if (k === "Escape") {
                if (isLiveSplitActive()) { setLiveSplitFocus("game"); return; }
                page = "main";
            }
            else if (isOk(k) && cur) {
                if (cur.k === "reset") { page = "askReset"; askYes = false; }
                else if (cur.isBtn) { pickBtnId = cur.k; kppage = 0; kpsel = 0; page = "keymapPick"; }
                else act(1);
            }
            draw(); return;
        }
        if (page === "keymapPick") {
            const { rows, totalPages } = pagedKeyPickItems();
            if (kpsel >= rows.length) kpsel = Math.max(0, rows.length - 1);
            const cur = rows[kpsel];
            if (k === "ArrowUp") kpsel = (kpsel + rows.length - 1) % rows.length;
            else if (k === "ArrowDown") kpsel = (kpsel + 1) % rows.length;
            else if (isPagePrevKey(k) || isPageNextKey(k)) {
                if (totalPages > 1) kppage = (kppage + (isPagePrevKey(k) ? totalPages - 1 : 1)) % totalPages;
            }
            else if (k === "Escape") page = "keymap";
            else if (isOk(k) && cur) {
                if (cur.isChoice) { setButtonMapping(pickBtnId, cur.k); page = "keymap"; }
            }
            draw(); return;
        }
        const list = items();
        if (k === "ArrowUp") sel = (sel + list.length - 1) % list.length;
        else if (k === "ArrowDown") sel = (sel + 1) % list.length;
        else if (k === "ArrowLeft" || k === "ArrowRight") change(list[sel].k, k === "ArrowLeft" ? -1 : 1);
        else if (k === "Escape") { hide(); return; }
        else if (isOk(k)) {
            const it = list[sel].k;
            if (it === "resume") { hide(); return; }
            if (it === "quit") { page = "askQuit"; askYes = false; }
            else if (it === "cheats") { csel = 0; page = "cheats"; if (IS_DS && set.showCheats && set.dsLiveSplit) { liveSplitActive = true; liveSplitFocus = "cheat"; } syncLiveSplit(); }
            else if (it === "keymap") { ksel = 0; kmpage = 0; page = "keymap"; }
            else if (it === "prebuild") { startPrebuild(); page = "prebuild"; }
            else if (it === "backups") { try { backups = listBackups(); } catch (err) { backups = []; } bpage = 0; bsel = 0; page = "backups"; }
            else if (it === "msgAssist") { msel = 0; page = "msgAssist"; }
            else change(it, 1);
        }
        draw();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", e => {
        if (pageRepKey && String(e.key).toLowerCase() === pageRepKey) stopPageRepeat();
        if (!open || (isLiveSplitActive() && liveSplitFocus === "game")) { stopPageRepeat(); if (String(e.key).toLowerCase() === domKey(gmap.r1)) r1Held = false; return; }
        e.preventDefault(); e.stopImmediatePropagation();
    }, true);
    window.addEventListener("blur", () => { r1Held = false; stopPageRepeat(); });

    // one hint on the title screen + auto-load latest save when autosave is enabled
    const startAutoLoad = () => {
        if (!set.autosave || autoLoaded || !fs || !window.DataManager || !window.JsonEx) return;
        if (IS_MZ && DataManager.isGlobalInfoLoaded && !DataManager.isGlobalInfoLoaded()) {
            if (autoTries++ < 20) setTimeout(startAutoLoad, 100);
            return;
        }
        autoLoaded = true;
        let autoData = null;
        try {
            const f = autoSaveFile();
            if (f && fs.existsSync(f)) autoData = JsonEx.parse(fs.readFileSync(f, "utf8"));
        } catch (e) { autoData = null; }
        const ginfo = IS_MZ ? DataManager._globalInfo : (DataManager.loadGlobalInfo ? DataManager.loadGlobalInfo() : null);
        let latestId = 0, latestTime = 0;
        try {
            if (DataManager.latestSavefileId) latestId = DataManager.latestSavefileId() || 0;
            if (latestId > 0 && ginfo && ginfo[latestId]) latestTime = ginfo[latestId].timestamp || 0;
        } catch (e) { latestId = 0; latestTime = 0; }
        const autoTime = (autoData && autoData.contents && Number(autoData.time)) || 0;
        const enterMap = () => {
            if (window.AudioManager && AudioManager.stopAll) AudioManager.stopAll();
            if (window.$gamePlayer && window.$gameMap) {
                $gamePlayer.reserveTransfer($gameMap.mapId(), $gamePlayer.x, $gamePlayer.y);
                if ($gamePlayer.requestMapReload) $gamePlayer.requestMapReload();
            }
            SceneManager.goto(Scene_Map);
            if (window.$gameSystem && $gameSystem.onAfterLoad) $gameSystem.onAfterLoad();
            toast(L.autoLoaded);
        };
        if (autoData && autoData.contents && autoTime >= latestTime) {
            try {
                DataManager.createGameObjects();
                DataManager.extractSaveContents(autoData.contents);
                if (DataManager.correctDataErrors) DataManager.correctDataErrors();
                enterMap();
                return;
            } catch (e) { console.error("PocketMZ autoload", e); }
        }
        if (latestId > 0 && DataManager.loadGame) {
            try {
                const r = DataManager.loadGame(latestId);
                if (r && typeof r.then === "function") r.then(enterMap, e => console.error("PocketMZ autoload slot", e));
                else if (r) enterMap();
            } catch (e) { console.error("PocketMZ autoload slot", e); }
        }
    };
    const _titleStart = Scene_Title.prototype.start;
    Scene_Title.prototype.start = function() {
        _titleStart.apply(this, arguments);
        if (!hinted) {
            hinted = true;
            const h = document.createElement("div"); h.id = "pmzHint"; h.textContent = L.hint;
            document.body.appendChild(h);
            setTimeout(() => h.remove(), 5000);
        }
        startAutoLoad();
    };
    // Universal Port combos: Select + X toggles the PocketMZ menu, Select + Start quits.
    // On β, beta/pmzrun.js invokes PMZ_MENU.command("menu") directly; on NW.js, poll W3C Gamepad API.
    // When POCKETMZ_HANDHELD_HOTKEYS=1 (internal handheld mode), also connect to pocketmz-hotkeys.py on 127.0.0.1:9334.
    const VM_KEY = HANDHELD_HOTKEYS ? "F2+B" : "Select+L1";
    const HK = ui.startsWith("ja") ? { pause: "一時停止", resume: "再開", slowOn: "スロー：オン", slowOff: "スロー：オフ", ff: "早送り", shot: "スクリーンショット保存", shotFail: "スクリーンショット失敗", vol: "音量 ", vmouseOn: "仮想マウス：オン (" + VM_KEY + ")", vmouseOff: "仮想マウス：オフ" }
        : ui.startsWith("en") ? { pause: "Paused", resume: "Resumed", slowOn: "Slow motion: on", slowOff: "Slow motion: off", ff: "Fast forward", shot: "Screenshot saved", shotFail: "Screenshot failed", vol: "Volume ", vmouseOn: "Virtual mouse: On (" + VM_KEY + ")", vmouseOff: "Virtual mouse: Off" }
        : { pause: "暂停", resume: "继续", slowOn: "慢动作：开", slowOff: "慢动作：关", ff: "快进", shot: "截图已保存", shotFail: "截图失败", vol: "音量 ", vmouseOn: "虚拟鼠标模式：开 (" + VM_KEY + ")", vmouseOff: "虚拟鼠标模式：关" };
    const canPush = () => !!(window.SceneManager && SceneManager._scene && !SceneManager.isSceneChanging() && !sceneIs("Scene_Boot"));
    const hkLog = [];
    const command = line => {
        if (HANDHELD_HOTKEYS) {
            hkLog.push(line);
            if (hkLog.length > 40) hkLog.shift();
        }
        const [cmd, arg] = String(line || "").split(" ");
        if (cmd === "f2") {
            if (!HANDHELD_HOTKEYS) return;
            clearTimeout(f2Timer);
            if (arg === "1") { f2Held = true; if (window.Input) Input.clear(); }
            else f2Timer = setTimeout(() => { f2Held = false; }, 250);
            return;
        }
        if (cmd === "menu") { if (open) hide(); else show(); return; }
        if (cmd === "vmouse") {
            if (arg === undefined && globalThis.__pmzVmouse && typeof globalThis.__pmzVmouse.toggle === "function") {
                globalThis.__pmzVmouse.toggle();
                return;
            }
            toast(arg === "1" ? HK.vmouseOn : HK.vmouseOff);
            return;
        }
        if (cmd === "quit") { quitGame(); return; }
        if (cmd === "title") { if (!open && canPush() && !sceneIs("Scene_Title")) jumpToCleanTitle(); return; }
        if (!HANDHELD_HOTKEYS) return;
        if (cmd === "ff0") { ff = false; return; }
        if (cmd === "shot") { toast(arg ? HK.shot : HK.shotFail); return; }
        if (open) return;                                   // the rest only while playing
        if (cmd === "pause") { paused = !paused; toast(paused ? HK.pause : HK.resume); }
        else if (cmd === "slow") { slow = !slow; toast(slow ? HK.slowOn : HK.slowOff); }
        else if (cmd === "ff1" || cmd === "ff") { ff = true; toast(HK.ff); }
        else if (cmd === "fps") { set.showFps = !set.showFps; save("showFps"); fpsTick(); }
        else if (cmd === "vol+" || cmd === "vol_up" || cmd === "vol-" || cmd === "vol_down") {
            const delta = (cmd === "vol+" || cmd === "vol_up") ? 10 : -10;
            set.volume = Math.max(0, Math.min(100, set.volume + delta));
            applyVolume(); save("volume"); toast(HK.vol + set.volume + "%");
        }
        else if (cmd === "save") { if (canPush() && sceneIs("Scene_Map") && (!window.$gameParty || !$gameParty.inBattle())) { paused = false; SceneManager.push(Scene_Save); } }
        else if (cmd === "load") { if (canPush() && !sceneIs("Scene_Load")) { paused = false; SceneManager.push(Scene_Load); } }
    };
    if (HANDHELD_HOTKEYS && net) {
        let buf = "";
        const connect = () => {
            const sock = net.connect(9334, "127.0.0.1");
            sock.setEncoding("utf8");
            sock.on("data", d => {
                buf += d;
                let i;
                while ((i = buf.indexOf("\n")) >= 0) {
                    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
                    if (line) try { command(line); } catch (e) { console.error("PocketMZ hotkey", line, e); }
                }
            });
            sock.on("error", () => {});
            sock.on("close", () => { f2Held = false; buf = ""; const t = setTimeout(connect, 2000); if (t && t.unref) t.unref(); });
        };
        connect();
    }
    if (HANDHELD_HOTKEYS) {
        // F2 held: the game gets no keys (key-ups pass, so nothing stays pressed)
        window.addEventListener("keydown", e => {
            if (f2Held && !open) { e.preventDefault(); e.stopImmediatePropagation(); }
        }, true);
    }
    if (!HANDHELD_HOTKEYS && !window.pmz && navigator && typeof navigator.getGamepads === "function") {
        let prevMenuCombo = false, prevQuitCombo = false, prevTitleCombo = false;
        let prevSkipKey = false, prevAutoKey = false;
        const isW3CBtn = (g, idx) => !!(g && g.buttons && g.buttons[idx] && (g.buttons[idx].pressed || g.buttons[idx].value > 0.5));
        const matchW3CKey = (g, k) => {
            if (!k || k === "off") return false;
            const selBtn = isW3CBtn(g, 8);
            if (k === "r2") return !selBtn && isW3CBtn(g, 7);
            if (k === "l2") return !selBtn && isW3CBtn(g, 6);
            if (k === "select+r1") return selBtn && isW3CBtn(g, 5);
            if (k === "select+r2") return selBtn && isW3CBtn(g, 7);
            if (k === "select+l2") return selBtn && isW3CBtn(g, 6);
            return false;
        };
        setInterval(() => {
            let pads;
            try { pads = navigator.getGamepads(); } catch (e) { return; }
            if (!pads) return;
            let menuCombo = false, quitCombo = false, titleCombo = false;
            let skipNow = false, autoNow = false;
            for (let i = 0; i < pads.length; i++) {
                const g = pads[i];
                if (!g || !g.buttons || g.buttons.length < 10) continue;
                if (!open) {
                    if (matchW3CKey(g, set.skipToggleKey)) skipNow = true;
                    if (matchW3CKey(g, set.autoToggleKey)) autoNow = true;
                }
                const selBtn = !!(g.buttons[8] && g.buttons[8].pressed);
                if (!selBtn) continue;
                if (g.buttons[9] && g.buttons[9].pressed) quitCombo = true;
                if (g.buttons[2] && g.buttons[2].pressed) menuCombo = true;
                if (g.buttons[3] && g.buttons[3].pressed) titleCombo = true;
            }
            if (quitCombo && !prevQuitCombo) {
                if (window.Input) Input.clear();
                quitGame();
            } else if (menuCombo && !prevMenuCombo) {
                if (window.Input) Input.clear();
                command("menu");
            } else if (titleCombo && !prevTitleCombo) {
                if (window.Input) Input.clear();
                command("title");
            } else if (!open) {
                if (skipNow && !prevSkipKey) toggleSkipMode(true);
                else if (autoNow && !prevAutoKey) toggleAutoMode(true);
            }
            prevQuitCombo = quitCombo;
            prevMenuCombo = menuCombo;
            prevTitleCombo = titleCombo;
            prevSkipKey = skipNow;
            prevAutoKey = autoNow;
        }, 80);
    }

    const touchRowInGameFocus = idx => {
        if (!open) return false;
        if (page === "cheats") {
            const list = cheatItems();
            const it = list[idx];
            if (!it) return false;
            csel = idx;
            const instantKeys = new Set(["speed", "msgMode", "fullHeal", "godMode", "infMp", "dmgMult", "expMult", "goldMult", "noclip", "moveBoost", "noEncounter", "gold10k", "gold100k", "goldMax", "lv1", "lv5", "items10", "equips1"]);
            if (instantKeys.has(it.k)) {
                cheatChange(it.k, 1, !!it.act);
                draw();
                return true;
            }
            setLiveSplitFocus("cheat");
            cheatChange(it.k, 1, !!it.act);
            draw();
            return true;
        }
        if (page === "switches") {
            const { rows } = pagedMenuItems();
            const it = rows[idx];
            if (!it) return false;
            esel = idx;
            if (it.k === "sw") {
                toggleSwitch(it.id);
                draw();
                return true;
            }
        }
        setLiveSplitFocus("cheat");
        if (page === "vars" || page === "switches" || page === "items" || page === "favs" || page === "actors" || page === "actorParams") esel = idx;
        onKey({ key: "Enter", type: "keydown", preventDefault() {}, stopImmediatePropagation() {} });
        return true;
    };

    window.PMZ_MENU = { show, hide, settings: set, command, setLiveSplitFocus, toggleLiveSplitFocus, exitLiveSplit, touchRowInGameFocus, toggleRowFav, openJumpPage: openJumpPageNumpad, stepPage, startPageRepeat, stopPageRepeat, getGameKey, numpad: { press: numPress, open: openNumpad, tapIndex: i => { const ks = NUM_KEYS(); if (i >= 0 && i < ks.length) { numCur = i; numPress(ks[i].k); draw(); return true; } return false; }, value: numValue, clear: () => { numStr = ""; } }, state: () => ({ open, paused, slow, ff, f2Held, speed, page, cheatTab, esel, epage, varFilter, swFilter, itemCat, numStr, numCur, favCount: getGameFavs().length, gameKey: getGameKey(), liveSplitActive: isLiveSplitActive(), liveSplitFocus, isDS: IS_DS, handheldHotkeys: HANDHELD_HOTKEYS, log: hkLog.join(",") }) };
})();
