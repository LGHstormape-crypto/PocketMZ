    // Event page dependency index (shared MV/MZ, POCKETMZ_EVENT_DEP_INDEX=off disables)
    // Skips $gameMap.requestRefresh() when a switch/variable change cannot affect any map event page or common event trigger.
    if (String((window.process && process.env && process.env.POCKETMZ_EVENT_DEP_INDEX) || "on").toLowerCase() !== "off" &&
        window.Game_Map && window.Game_Event && Game_Event.prototype.meetsConditions &&
        window.Game_Switches && Game_Switches.prototype.setValue &&
        window.Game_Variables && Game_Variables.prototype.setValue &&
        !Game_Map.prototype.requestRefresh._pmzDepIndex) {

        const stripComments = fn => String(fn || "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
        const isStandardMeets = fn => {
            if (typeof fn !== "function") return false;
            const s = stripComments(fn);
            if (/\.(?:call|apply)\s*\(/.test(s)) return false;
            return s.includes("switch1Valid") && s.includes("switch2Valid") &&
                s.includes("variableValid") && s.includes("selfSwitchValid") &&
                s.includes("itemValid") && s.includes("actorValid") && s.length <= 1600;
        };
        const isStandardEventRefresh = fn => {
            if (fn === undefined) return true;
            if (typeof fn !== "function") return false;
            const s = stripComments(fn);
            if (/\.(?:call|apply)\s*\(/.test(s)) return false;
            return s.includes("findProperPageIndex") && s.includes("setupPage") && s.length <= 600;
        };
        const isVanillaVarSet = fn => {
            if (typeof fn !== "function") return false;
            const s = stripComments(fn);
            if (/\.(?:call|apply)\s*\(/.test(s) || s.length > 450) return false;
            return s.includes("this._data") && s.includes("onChange");
        };

        let _depKind = 0; // 0: none, 1: switch, 2: variable
        let _depId = 0;
        let _depNoop = false;

        // Index state lives in a module-level WeakMap (Game_Map -> { ok, sw, vr, evLen }): nothing is attached to
        // $gameMap, so JsonEx never saves it and a save written by an older patch version cannot revive a stale {}.
        const depState = new WeakMap();

        const rebuildIndex = map => {
            depState.set(map, { ok: false, sw: null, vr: null, evLen: 0 });
            try {
                if (!isStandardMeets(Game_Event.prototype.meetsConditions) ||
                    !isStandardEventRefresh(Game_Event.prototype.refresh)) return false;
                const sw = new Set();
                const vr = new Set();
                const evs = map._events;
                if (evs) {
                    for (let i = 0, n = evs.length; i < n; i++) {
                        const ev = evs[i];
                        if (!ev || typeof ev.event !== "function") continue;
                        const data = ev.event();
                        const pages = data && data.pages;
                        if (!pages) continue;
                        for (let p = 0, pn = pages.length; p < pn; p++) {
                            const c = pages[p] && pages[p].conditions;
                            if (!c) continue;
                            if (c.switch1Valid && c.switch1Id > 0) sw.add(c.switch1Id);
                            if (c.switch2Valid && c.switch2Id > 0) sw.add(c.switch2Id);
                            if (c.variableValid && c.variableId > 0) vr.add(c.variableId);
                        }
                    }
                }
                const ce = window.$dataCommonEvents;
                if (ce) {
                    for (let i = 1, n = ce.length; i < n; i++) {
                        const c = ce[i];
                        if (c && c.trigger > 0 && c.switchId > 0) sw.add(c.switchId);
                    }
                }
                depState.set(map, { ok: true, sw, vr, evLen: evs ? evs.length : 0 });
                return true;
            } catch (e) {
                depState.set(map, { ok: false, sw: null, vr: null, evLen: 0 });
                return false;
            }
        };

        const GM = Game_Map.prototype;
        const _origSetupEvents = GM.setupEvents;
        GM.setupEvents = function() {
            const r = _origSetupEvents.call(this);
            rebuildIndex(this);
            return r;
        };

        const _origReqRefresh = GM.requestRefresh;
        const wrappedReqRefresh = function() {
            if (_depNoop) return;
            if (_depKind !== 0 && this._events) {
                // a map restored from a save has no index yet (setupEvents did not run): build it on first use
                let st = depState.get(this);
                if (!st) { rebuildIndex(this); st = depState.get(this); }
                if (st && st.ok) {
                    if (this._events.length !== st.evLen) {
                        rebuildIndex(this);
                        return _origReqRefresh.call(this);
                    }
                    if (_depKind === 1 && !st.sw.has(_depId)) return;
                    if (_depKind === 2 && !st.vr.has(_depId)) return;
                }
            }
            return _origReqRefresh.call(this);
        };
        wrappedReqRefresh._pmzDepIndex = true;
        GM.requestRefresh = wrappedReqRefresh;

        const _origSwSet = Game_Switches.prototype.setValue;
        Game_Switches.prototype.setValue = function(switchId, value) {
            const pk = _depKind, pid = _depId, pn = _depNoop;
            _depKind = 1; _depId = switchId; _depNoop = false;
            try {
                return _origSwSet.call(this, switchId, value);
            } finally {
                _depKind = pk; _depId = pid; _depNoop = pn;
            }
        };

        const _origVarSet = Game_Variables.prototype.setValue;
        const _vanillaVarSet = isVanillaVarSet(_origVarSet);
        const _floorsNum = String(_origVarSet).includes("Math.floor");
        Game_Variables.prototype.setValue = function(variableId, value) {
            let unchanged = false;
            if (variableId > 0 && window.$dataSystem && variableId < $dataSystem.variables.length) {
                const nv = (_floorsNum && typeof value === "number") ? Math.floor(value) : value;
                if (this._data && this._data[variableId] === nv && !(typeof nv === "number" && nv !== nv)) {
                    if (_vanillaVarSet) return;
                    unchanged = true;
                }
            }
            const pk = _depKind, pid = _depId, pn = _depNoop;
            _depKind = 2; _depId = variableId; _depNoop = unchanged;
            try {
                return _origVarSet.call(this, variableId, value);
            } finally {
                _depKind = pk; _depId = pid; _depNoop = pn;
            }
        };
    }

    // Strip legacy enumerable _pmz* / _gkd* cache keys deserialized from older saves (e.g. file0.rmmzsave).
    // Kept outside the POCKETMZ_EVENT_DEP_INDEX toggle so it remains active even in compat mode or when off.
    if (window.DataManager && DataManager.extractSaveContents && !DataManager.extractSaveContents._pmzClean) {
        const _origExtract = DataManager.extractSaveContents;
        const stripPmz = obj => {
            if (!obj || typeof obj !== "object") return;
            const keys = Object.keys(obj);
            for (let i = 0; i < keys.length; i++) {
                const k = keys[i];
                if (k.startsWith("_pmz") || k === "_gkdFan") delete obj[k];
            }
        };
        const wrappedExtract = function(contents) {
            const r = _origExtract.apply(this, arguments);
            if (contents && typeof contents === "object") {
                const ck = Object.keys(contents);
                for (let i = 0; i < ck.length; i++) stripPmz(contents[ck[i]]);
            }
            stripPmz(window.$gameMap);
            stripPmz(window.$gameSelfSwitches);
            stripPmz(window.$gameParty);
            stripPmz(window.$gameActors);
            if (window.$gameMap && $gameMap._events) {
                for (let i = 0; i < $gameMap._events.length; i++) stripPmz($gameMap._events[i]);
            }
            if (window.$gameActors && $gameActors._data) {
                for (let i = 0; i < $gameActors._data.length; i++) stripPmz($gameActors._data[i]);
            }
            return r;
        };
        wrappedExtract._pmzClean = true;
        DataManager.extractSaveContents = wrappedExtract;
    }
