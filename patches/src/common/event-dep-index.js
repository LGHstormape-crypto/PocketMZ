    // Event page dependency index (shared MV/MZ, POCKETMZ_EVENT_DEP_INDEX=off disables)
    // Skips $gameMap.requestRefresh() when a switch/variable change cannot affect any map event page or common event trigger.
    if (String((window.process && process.env && process.env.POCKETMZ_EVENT_DEP_INDEX) || "on").toLowerCase() !== "off" &&
        window.Game_Map && window.Game_Event && Game_Event.prototype.meetsConditions &&
        window.Game_Switches && Game_Switches.prototype.setValue &&
        window.Game_Variables && Game_Variables.prototype.setValue &&
        !Game_Map.prototype.requestRefresh._pmzDepIndex) {

        const _origMeets = Game_Event.prototype.meetsConditions;
        const isStandardMeets = fn => {
            if (fn === _origMeets) return true;
            const s = String(fn);
            return s.includes("switch1Valid") && s.includes("switch2Valid") &&
                s.includes("variableValid") && s.includes("selfSwitchValid") &&
                s.includes("itemValid") && s.includes("actorValid") && s.length <= 1600;
        };

        let _depKind = 0; // 0: none, 1: switch, 2: variable
        let _depId = 0;

        const GM = Game_Map.prototype;
        const _origSetupEvents = GM.setupEvents;
        GM.setupEvents = function() {
            this._pmzDepOk = false;
            const r = _origSetupEvents.call(this);
            try {
                if (!isStandardMeets(Game_Event.prototype.meetsConditions)) return r;
                const sw = new Set();
                const vr = new Set();
                const evs = this._events;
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
                this._pmzDepSw = sw;
                this._pmzDepVr = vr;
                this._pmzDepEvLen = evs ? evs.length : 0;
                this._pmzDepOk = true;
            } catch (e) {
                this._pmzDepOk = false;
            }
            return r;
        };

        const _origReqRefresh = GM.requestRefresh;
        const wrappedReqRefresh = function() {
            if (_depKind !== 0 && this._pmzDepOk && this._events && this._events.length === this._pmzDepEvLen) {
                if (_depKind === 1 && !this._pmzDepSw.has(_depId)) return;
                if (_depKind === 2 && !this._pmzDepVr.has(_depId)) return;
            }
            return _origReqRefresh.call(this);
        };
        wrappedReqRefresh._pmzDepIndex = true;
        GM.requestRefresh = wrappedReqRefresh;

        const _origSwSet = Game_Switches.prototype.setValue;
        Game_Switches.prototype.setValue = function(switchId, value) {
            const pk = _depKind, pid = _depId;
            _depKind = 1; _depId = switchId;
            try {
                return _origSwSet.call(this, switchId, value);
            } finally {
                _depKind = pk; _depId = pid;
            }
        };

        const _origVarSet = Game_Variables.prototype.setValue;
        Game_Variables.prototype.setValue = function(variableId, value) {
            if (variableId > 0 && window.$dataSystem && variableId < $dataSystem.variables.length) {
                let nv = value;
                if (typeof nv === "number") nv = Math.floor(nv);
                if (this._data && this._data[variableId] === nv) return;
            }
            const pk = _depKind, pid = _depId;
            _depKind = 2; _depId = variableId;
            try {
                return _origVarSet.call(this, variableId, value);
            } finally {
                _depKind = pk; _depId = pid;
            }
        };
    }
