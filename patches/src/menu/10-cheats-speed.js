    // Logic speed (1x/2x/3x/4x), safe dialogue fast-forward, battle/survival/explore/resource cheats.
    const SPEED_OPTS = [1, 2, 3, 4];
    const DMG_OPTS = [1, 2, 5, 10, 999999];
    const MULT_OPTS = [1, 2, 5, 10];
    const MOVE_OPTS = [0, 1, 2];

    const cheats = {
        godMode: false,
        infMp: false,
        dmgMult: 1,
        oneHit: false,
        expMult: 1,
        goldMult: 1,
        noclip: false,
        moveBoost: 0,
        noEncounter: false,
    };
    let msgMode = "off"; // runtime only ("off" | "auto" | "skip"), never persisted
    const MSG_MODE_ORDER = ["off", "auto", "skip"];
    const MSG_DELAY_OPTS = [800, 1500, 2500, 4000];
    const MSG_KEY_OPTS = ["r2", "l2", "select+r1", "select+r2", "select+l2", "off"];
    const normMsgKey = (v, fb) => MSG_KEY_OPTS.includes(v) ? v : fb;
    set.skipToggleKey = normMsgKey(set.skipToggleKey, "r2");
    set.autoToggleKey = normMsgKey(set.autoToggleKey, "l2");
    if (set.skipToggleKey !== "off" && set.skipToggleKey === set.autoToggleKey) {
        set.autoToggleKey = MSG_KEY_OPTS.find(k => k !== set.skipToggleKey && k !== "off") || "off";
    }
    let onMsgModeChange = null;
    const setMsgMode = m => {
        const next = (m === "auto" || m === "skip") ? m : "off";
        if (msgMode !== next) {
            msgMode = next;
            if (typeof onMsgModeChange === "function") {
                try { onMsgModeChange(msgMode); } catch (_) {}
            }
        }
        return msgMode;
    };
    const cycleMsgMode = () => {
        const idx = MSG_MODE_ORDER.indexOf(msgMode);
        return setMsgMode(MSG_MODE_ORDER[(idx + 1) % MSG_MODE_ORDER.length]);
    };
    const toggleSkipMode = withToast => {
        const next = setMsgMode(msgMode === "skip" ? "off" : "skip");
        if (withToast && typeof toast === "function") {
            toast(next === "skip" ? L.msgSwitchedSkip : L.msgSwitchedOff);
        }
        return next;
    };
    const toggleAutoMode = withToast => {
        const next = setMsgMode(msgMode === "auto" ? "off" : "auto");
        if (withToast && typeof toast === "function") {
            toast(next === "auto" ? L.msgSwitchedAuto : L.msgSwitchedOff);
        }
        return next;
    };
    Object.defineProperty(cheats, "fastForward", {
        enumerable: true,
        configurable: true,
        get() { return msgMode === "skip"; },
        set(v) { setMsgMode(v ? "skip" : "off"); },
    });
    const stripMessageCodes = raw => {
        if (!raw) return "";
        return String(raw)
            .replace(/\x1b[A-Za-z]+\[[^\]]*\]/g, "")
            .replace(/\x1b[\.\|\^\$\!\>\<\{\}\\]/g, "")
            .replace(/\\[A-Za-z]+\[[^\]]*\]/g, "")
            .replace(/\\[\.\|\^\$\!\>\<\{\}\\]/g, "")
            .replace(/\s+/g, "");
    };
    const isMenuOpenNow = () => !!(window.PMZ_MENU && typeof PMZ_MENU.state === "function" && PMZ_MENU.state().open);
    const isNonDialogSceneNow = () => {
        const s = window.SceneManager && SceneManager._scene;
        if (!s) return false;
        if (window.Scene_Name && s instanceof window.Scene_Name) return true;
        if (window.Scene_MenuBase && s instanceof window.Scene_MenuBase) return true;
        return false;
    };

    // Logic-only speed: multiplies update steps while keeping renderScene 1x per frame.
    if (window.SceneManager) {
        if (IS_MZ && typeof SceneManager.determineRepeatNumber === "function") {
            const _repeat = SceneManager.determineRepeatNumber;
            SceneManager.determineRepeatNumber = function() {
                const n = _repeat.apply(this, arguments);
                if (isMenuBlocking() || paused) return 0;
                if (!this._scene) return n;
                if (slow && (slowTick ^= 1)) return 0;
                const m = ff ? FF_SPEED : speed;
                return m > 1 && n > 0 ? n * m : n;
            };
            if (typeof SceneManager.updateScene === "function") {
                const _mzUpdateScene = SceneManager.updateScene;
                SceneManager.updateScene = function() {
                    if (isMenuBlocking() || paused || !this._scene) return;
                    return _mzUpdateScene.apply(this, arguments);
                };
            }
        } else if (typeof SceneManager.updateScene === "function") {
            const _updateScene = SceneManager.updateScene;
            SceneManager.updateScene = function() {
                if (isMenuBlocking() || paused || !this._scene) return;
                if (slow && (slowTick ^= 1)) return;
                const m = ff ? FF_SPEED : speed;
                const _in = window.Input;
                const _tin = window.TouchInput;
                const _origIT = (m > 1 && _in && typeof _in.isTriggered === "function") ? _in.isTriggered : null;
                const _origIR = (m > 1 && _in && typeof _in.isRepeated === "function") ? _in.isRepeated : null;
                const _origTIT = (m > 1 && _tin && typeof _tin.isTriggered === "function") ? _tin.isTriggered : null;
                const _origTIR = (m > 1 && _tin && typeof _tin.isRepeated === "function") ? _tin.isRepeated : null;
                const _origTIC = (m > 1 && _tin && typeof _tin.isCancelled === "function") ? _tin.isCancelled : null;
                const _origTIL = (m > 1 && _tin && typeof _tin.isReleased === "function") ? _tin.isReleased : null;
                const _origTIK = (m > 1 && _tin && typeof _tin.isClicked === "function") ? _tin.isClicked : null;
                try {
                    for (let i = 0; i < m; i++) {
                        if (isMenuBlocking() || paused || !this._scene) break;
                        if (i > 0 && typeof this.isSceneChanging === "function" && this.isSceneChanging()) break;
                        if (i === 1) {
                            if (_origIT) _in.isTriggered = () => false;
                            if (_origIR) _in.isRepeated = () => false;
                            if (_origTIT) _tin.isTriggered = () => false;
                            if (_origTIR) _tin.isRepeated = () => false;
                            if (_origTIC) _tin.isCancelled = () => false;
                            if (_origTIL) _tin.isReleased = () => false;
                            if (_origTIK) _tin.isClicked = () => false;
                        }
                        _updateScene.apply(this, arguments);
                    }
                } finally {
                    if (_origIT) _in.isTriggered = _origIT;
                    if (_origIR) _in.isRepeated = _origIR;
                    if (_origTIT) _tin.isTriggered = _origTIT;
                    if (_origTIR) _tin.isRepeated = _origTIR;
                    if (_origTIC) _tin.isCancelled = _origTIC;
                    if (_origTIL) _tin.isReleased = _origTIL;
                    if (_origTIK) _tin.isClicked = _origTIK;
                }
            };
            if (typeof SceneManager.updateInputData === "function") {
                const _updateInput = SceneManager.updateInputData;
                SceneManager.updateInputData = function() {
                    if (isMenuBlocking() || paused) return;
                    return _updateInput.apply(this, arguments);
                };
            }
        }
    }

    // Safe dialogue fast-forward: skips typewriter & advances normal messages, stops on interactive prompts.
    const isInteractivePromptActive = win => {
        if (win) {
            if (win._choiceWindow && win._choiceWindow.active) return true;
            if (win._numberWindow && win._numberWindow.active) return true;
            if (win._itemWindow && win._itemWindow.active) return true;
        }
        const sc = window.SceneManager && SceneManager._scene;
        const mw = sc && sc._messageWindow;
        if (mw) {
            if (mw._choiceWindow && mw._choiceWindow.active) return true;
            if (mw._numberWindow && mw._numberWindow.active) return true;
            if (mw._itemWindow && mw._itemWindow.active) return true;
        }
        if (window.$gameMessage) {
            if (typeof $gameMessage.isChoice === "function" && $gameMessage.isChoice()) return true;
            if (typeof $gameMessage.isNumberInput === "function" && $gameMessage.isNumberInput()) return true;
            if (typeof $gameMessage.isItemChoice === "function" && $gameMessage.isItemChoice()) return true;
        }
        return false;
    };
    if (window.Window_Message && Window_Message.prototype) {
        const WM = Window_Message.prototype;
        if (typeof WM.startMessage === "function" && !WM.startMessage._pmzMsgAssist) {
            const _startMessage = WM.startMessage;
            WM.startMessage = function() {
                const res = _startMessage.apply(this, arguments);
                let txt = "";
                try {
                    if (window.$gameMessage && typeof $gameMessage.allText === "function") txt = $gameMessage.allText();
                } catch (_) {}
                this._pmzCharCount = stripMessageCodes(txt).length;
                this._pmzAutoElapsedMs = 0;
                this._pmzAutoLastTs = 0;
                this._pmzSkipWaitFrames = 0;
                return res;
            };
            WM.startMessage._pmzMsgAssist = true;
        }
        if (typeof WM.updateShowFast === "function" && !WM.updateShowFast._pmzMsgAssist) {
            const _updateShowFast = WM.updateShowFast;
            WM.updateShowFast = function() {
                if (msgMode === "skip" && !isInteractivePromptActive(this) && !isMenuOpenNow() && !isNonDialogSceneNow()) {
                    this._showFast = true;
                    this._lineShowFast = true;
                    this._waitCount = 0;
                }
                return _updateShowFast.apply(this, arguments);
            };
            WM.updateShowFast._pmzMsgAssist = true;
        } else if (typeof WM.updateMessage === "function" && !WM.updateMessage._pmzMsgAssist) {
            const _updateMessage = WM.updateMessage;
            WM.updateMessage = function() {
                if (msgMode === "skip" && !isInteractivePromptActive(this) && !isMenuOpenNow() && !isNonDialogSceneNow()) {
                    this._showFast = true;
                    this._lineShowFast = true;
                    this._waitCount = 0;
                }
                return _updateMessage.apply(this, arguments);
            };
            WM.updateMessage._pmzMsgAssist = true;
        }
        if (typeof WM.updateWait === "function" && !WM.updateWait._pmzMsgAssist) {
            const _updateWait = WM.updateWait;
            WM.updateWait = function() {
                if (msgMode === "skip" && !isInteractivePromptActive(this) && !isMenuOpenNow() && !isNonDialogSceneNow()) {
                    this._waitCount = 0;
                    return false;
                }
                return _updateWait.apply(this, arguments);
            };
            WM.updateWait._pmzMsgAssist = true;
        }
        if (typeof WM.isTriggered === "function" && !WM.isTriggered._pmzMsgAssist) {
            const _isTriggered = WM.isTriggered;
            WM.isTriggered = function() {
                if (msgMode === "skip" && this.pause && !isInteractivePromptActive(this) && !isMenuOpenNow() && !isNonDialogSceneNow()) {
                    return true;
                }
                return _isTriggered.apply(this, arguments);
            };
            WM.isTriggered._pmzMsgAssist = true;
        }
        if (typeof WM.updateInput === "function" && !WM.updateInput._pmzMsgAssist) {
            const _updateInput = WM.updateInput;
            WM.updateInput = function() {
                if (msgMode === "skip" && window.Input && typeof Input.isTriggered === "function" && Input.isTriggered("cancel")) {
                    setMsgMode("off");
                    this._pmzSkipWaitFrames = 0;
                    return _updateInput.apply(this, arguments);
                }
                if (isMenuOpenNow() || isNonDialogSceneNow()) {
                    if (msgMode === "skip" && isMenuOpenNow()) setMsgMode("off");
                    if (msgMode === "auto") this._pmzAutoLastTs = 0;
                    this._pmzSkipWaitFrames = 0;
                    return _updateInput.apply(this, arguments);
                }
                if (isInteractivePromptActive(this)) {
                    this._pmzAutoElapsedMs = 0;
                    this._pmzAutoLastTs = 0;
                    this._pmzSkipWaitFrames = 0;
                    const isChoice = !!((window.$gameMessage && typeof $gameMessage.isChoice === "function" && $gameMessage.isChoice()) ||
                        (this._choiceWindow && this._choiceWindow.active) ||
                        (this._choiceListWindow && this._choiceListWindow.active));
                    if (msgMode === "skip" && set.skipStopOnChoice && isChoice) {
                        setMsgMode("off");
                        if (typeof toast === "function") toast(L.msgSkipStoppedChoice);
                    }
                    return _updateInput.apply(this, arguments);
                }
                const handled = _updateInput.apply(this, arguments);
                if (this.pause) {
                    if (msgMode === "skip") {
                        this._pmzSkipWaitFrames = (this._pmzSkipWaitFrames || 0) + 1;
                        if (this._pmzSkipWaitFrames >= 2) {
                            this._pmzSkipWaitFrames = 0;
                            this.pause = false;
                            if (!this._textState && typeof this.terminateMessage === "function") {
                                this.terminateMessage();
                            }
                            return true;
                        }
                    } else if (msgMode === "auto") {
                        const now = Date.now();
                        if (!Number.isFinite(this._pmzAutoLastTs) || this._pmzAutoLastTs <= 0) {
                            this._pmzAutoLastTs = now;
                        } else {
                            if (Number.isFinite(now) && now > this._pmzAutoLastTs) {
                                this._pmzAutoElapsedMs = (Number.isFinite(this._pmzAutoElapsedMs) ? this._pmzAutoElapsedMs : 0) + (now - this._pmzAutoLastTs);
                            }
                            this._pmzAutoLastTs = now;
                        }
                        const rawDelay = Number(set.autoMsgDelayMs);
                        const base = MSG_DELAY_OPTS.includes(rawDelay) ? rawDelay : 1500;
                        const charCount = Number.isFinite(this._pmzCharCount) && this._pmzCharCount > 0 ? this._pmzCharCount : 0;
                        const dyn = set.autoMsgDynamic ? (charCount * 35) : 0;
                        const target = Math.min(5000, Math.max(0, base + dyn));
                        if (Number.isFinite(this._pmzAutoElapsedMs) && this._pmzAutoElapsedMs >= target) {
                            this._pmzAutoElapsedMs = 0;
                            this._pmzAutoLastTs = 0;
                            this.pause = false;
                            if (!this._textState && typeof this.terminateMessage === "function") {
                                this.terminateMessage();
                            }
                            return true;
                        }
                    }
                    return handled;
                }
                this._pmzAutoElapsedMs = 0;
                this._pmzAutoLastTs = 0;
                this._pmzSkipWaitFrames = 0;
                return handled;
            };
            WM.updateInput._pmzMsgAssist = true;
        }
    }
    window.PMZ_MSG_ASSIST = {
        getMode: () => msgMode,
        setMode: setMsgMode,
        cycleMode: cycleMsgMode,
        toggleSkip: toggleSkipMode,
        toggleAuto: toggleAutoMode,
        stripMessageCodes,
        getConfig: () => ({
            autoMsgDelayMs: MSG_DELAY_OPTS.includes(Number(set.autoMsgDelayMs)) ? Number(set.autoMsgDelayMs) : 1500,
            autoMsgDynamic: !!set.autoMsgDynamic,
            skipStopOnChoice: !!set.skipStopOnChoice,
            skipToggleKey: normMsgKey(set.skipToggleKey, "r2"),
            autoToggleKey: normMsgKey(set.autoToggleKey, "l2"),
        }),
    };

    // Battle & survival hooks
    if (window.Game_Battler && Game_Battler.prototype) {
        const GB = Game_Battler.prototype;
        if (typeof GB.gainHp === "function") {
            const _gainHp = GB.gainHp;
            GB.gainHp = function(value) {
                if (cheats.godMode && this.isActor && this.isActor() && value < 0) value = 0;
                return _gainHp.call(this, value);
            };
        }
        if (typeof GB.addState === "function") {
            const _addState = GB.addState;
            GB.addState = function(stateId) {
                if (cheats.godMode && this.isActor && this.isActor() &&
                        typeof this.deathStateId === "function" && stateId === this.deathStateId()) {
                    return;
                }
                return _addState.apply(this, arguments);
            };
        }
        if (typeof GB.gainMp === "function") {
            const _gainMp = GB.gainMp;
            GB.gainMp = function(value) {
                if (cheats.infMp && this.isActor && this.isActor() && value < 0) value = 0;
                return _gainMp.call(this, value);
            };
        }
    }
    if (window.Game_BattlerBase && Game_BattlerBase.prototype && typeof Game_BattlerBase.prototype.paySkillCost === "function") {
        const _paySkillCost = Game_BattlerBase.prototype.paySkillCost;
        Game_BattlerBase.prototype.paySkillCost = function(skill) {
            if (cheats.infMp && this.isActor && this.isActor()) {
                const prevMp = this._mp;
                const r = _paySkillCost.apply(this, arguments);
                if (this._mp < prevMp) this._mp = prevMp;
                return r;
            }
            return _paySkillCost.apply(this, arguments);
        };
    }
    if (window.Game_Action && Game_Action.prototype && typeof Game_Action.prototype.executeDamage === "function") {
        const _executeDamage = Game_Action.prototype.executeDamage;
        Game_Action.prototype.executeDamage = function(target, value) {
            if (cheats.dmgMult !== 1 && value > 0 && this.subject && this.subject() &&
                    this.subject().isActor && this.subject().isActor() &&
                    target && target.isEnemy && target.isEnemy()) {
                value = cheats.dmgMult === 999999 ? Math.max(value, target.hp || 999999) : Math.round(value * cheats.dmgMult);
            }
            return _executeDamage.call(this, target, value);
        };
    }
    if (window.Game_Troop && Game_Troop.prototype) {
        if (typeof Game_Troop.prototype.expTotal === "function") {
            const _expTotal = Game_Troop.prototype.expTotal;
            Game_Troop.prototype.expTotal = function() {
                const r = _expTotal.apply(this, arguments);
                return cheats.expMult > 1 ? Math.round(r * cheats.expMult) : r;
            };
        }
        if (typeof Game_Troop.prototype.goldTotal === "function") {
            const _goldTotal = Game_Troop.prototype.goldTotal;
            Game_Troop.prototype.goldTotal = function() {
                const r = _goldTotal.apply(this, arguments);
                return cheats.goldMult > 1 ? Math.round(r * cheats.goldMult) : r;
            };
        }
    }

    // Exploration & anti-stuck hooks
    if (window.Game_Player && Game_Player.prototype) {
        const GP = Game_Player.prototype;
        if (typeof GP.isThrough === "function") {
            const _isThrough = GP.isThrough;
            GP.isThrough = function() {
                if (cheats.noclip) return true;
                return _isThrough.apply(this, arguments);
            };
        }
        if (typeof GP.realMoveSpeed === "function") {
            const _realMoveSpeed = GP.realMoveSpeed;
            GP.realMoveSpeed = function() {
                const base = _realMoveSpeed.apply(this, arguments);
                return cheats.moveBoost > 0 ? Math.min(6, base + cheats.moveBoost) : base;
            };
        }
        if (typeof GP.canEncounter === "function") {
            const _canEncounter = GP.canEncounter;
            GP.canEncounter = function() {
                if (cheats.noEncounter) return false;
                return _canEncounter.apply(this, arguments);
            };
        }
    }

    // Cheat actions
    const fullHeal = () => {
        if (!window.$gameParty || typeof $gameParty.members !== "function") { toast(L.cheatNoParty); return false; }
        for (const m of $gameParty.members()) {
            if (!m) continue;
            if (typeof m.recoverAll === "function") m.recoverAll();
            else {
                if (typeof m.clearStates === "function") m.clearStates();
                if (typeof m.setHp === "function") m.setHp(m.mhp);
                if (typeof m.setMp === "function") m.setMp(m.mmp);
            }
            if (typeof m.setTp === "function") m.setTp(typeof m.maxTp === "function" ? m.maxTp() : 100);
        }
        toast(L.cheatDone);
        return true;
    };
    const forceSave = () => {
        if (!sceneIs("Scene_Map") || (window.$gameParty && $gameParty.inBattle && $gameParty.inBattle()) || typeof window.Scene_Save === "undefined") {
            toast(L.cheatMapOnly);
            return false;
        }
        triggerPreCheatSnapshot();
        if (typeof hide === "function") hide();
        SceneManager.push(Scene_Save);
        return true;
    };
    const openDebug = () => {
        if (!window.$gameSwitches || !window.$gameVariables || typeof window.Scene_Debug === "undefined" || !window.SceneManager || !SceneManager._scene) {
            toast(L.cheatNoDebug);
            return false;
        }
        triggerPreCheatSnapshot();
        if (typeof hide === "function") hide();
        SceneManager.push(Scene_Debug);
        return true;
    };
    const GOLD_CAP = 999999999999;
    const formatComma = n => String(Math.max(0, Math.floor(Number(n) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    const safePreCheat = () => { try { triggerPreCheatSnapshot(); } catch (e) {} };
    let pmzCustomMaxGold = 0;
    const ensureMaxGold = targetGold => {
        if (!(targetGold > 0) || !window.Game_Party || !Game_Party.prototype) return;
        const curCap = window.$gameParty && typeof $gameParty.maxGold === "function" ? ($gameParty.maxGold() || 0) : 0;
        if (targetGold <= curCap && targetGold <= pmzCustomMaxGold) return;
        pmzCustomMaxGold = Math.min(GOLD_CAP, Math.max(pmzCustomMaxGold, Math.floor(targetGold)));
        if (typeof Game_Party.prototype.maxGold === "function" && !Game_Party.prototype.maxGold._pmzMaxGold) {
            const _origMaxGold = Game_Party.prototype.maxGold;
            const wrapped = function() {
                const orig = _origMaxGold.apply(this, arguments);
                return Math.max(Number(orig) || 0, pmzCustomMaxGold);
            };
            wrapped._pmzMaxGold = true;
            Game_Party.prototype.maxGold = wrapped;
        }
    };
    const refreshSceneWindows = () => {
        try {
            const sc = window.SceneManager && SceneManager._scene;
            if (!sc) return;
            const seen = new Set();
            const tryRefresh = w => {
                if (!w || seen.has(w)) return;
                seen.add(w);
                if (typeof w.refresh === "function") { try { w.refresh(); } catch (e) {} }
            };
            for (const k of ["_goldWindow", "_statusWindow", "_itemWindow", "_commandWindow", "_helpWindow"]) {
                if (sc[k]) tryRefresh(sc[k]);
            }
            const wl = sc._windowLayer && sc._windowLayer.children;
            if (Array.isArray(wl)) wl.forEach(tryRefresh);
            if (Array.isArray(sc.children)) sc.children.forEach(tryRefresh);
        } catch (e) {}
    };
    const applyGoldTarget = (target, toastText) => {
        const clamped = Math.max(0, Math.min(GOLD_CAP, Math.floor(Number(target) || 0)));
        ensureMaxGold(clamped);
        const cur = typeof $gameParty.gold === "function" ? (Number($gameParty.gold()) || 0) : (Number($gameParty._gold) || 0);
        if (typeof $gameParty.gainGold === "function") {
            $gameParty.gainGold(clamped - cur);
        }
        const after = typeof $gameParty.gold === "function" ? (Number($gameParty.gold()) || 0) : (Number($gameParty._gold) || 0);
        if (after !== clamped && "$gameParty" in window && typeof $gameParty._gold === "number") {
            $gameParty._gold = clamped;
        }
        refreshSceneWindows();
        toast(toastText || L.cheatDone);
        return true;
    };
    const addGold = (amt, setMax) => {
        if (!window.$gameParty || (typeof $gameParty.gainGold !== "function" && typeof $gameParty._gold !== "number")) { toast(L.cheatNoParty); return false; }
        safePreCheat();
        const cur = typeof $gameParty.gold === "function" ? (Number($gameParty.gold()) || 0) : (Number($gameParty._gold) || 0);
        const target = setMax ? Math.max(cur, 999999) : cur + (Number(amt) || 0);
        const delta = Math.max(0, Math.min(GOLD_CAP, Math.floor(target)) - cur);
        return applyGoldTarget(target, amt > 0 && !setMax ? L.goldAdded(formatComma(delta)) : L.cheatDone);
    };
    const setGold = amt => {
        if (!window.$gameParty || (typeof $gameParty.gainGold !== "function" && typeof $gameParty._gold !== "number")) { toast(L.cheatNoParty); return false; }
        safePreCheat();
        const target = Math.max(0, Math.min(GOLD_CAP, Math.floor(Number(amt) || 0)));
        return applyGoldTarget(target, L.goldSet(formatComma(target)));
    };
    const getPartyMembers = () => {
        if (!window.$gameParty) return [];
        const m = typeof $gameParty.members === "function" ? $gameParty.members() : null;
        if (Array.isArray(m) && m.length) return m;
        const all = typeof $gameParty.allMembers === "function" ? $gameParty.allMembers() : null;
        return Array.isArray(all) ? all : [];
    };
    const addPartyLevel = delta => {
        const list = getPartyMembers();
        if (!list.length) { toast(L.cheatNoParty); return false; }
        safePreCheat();
        for (const a of list) {
            if (!a || typeof a.changeLevel !== "function") continue;
            const maxLv = typeof a.maxLevel === "function" ? (a.maxLevel() | 0) : 99;
            const nextLv = Math.max(1, Math.min(maxLv > 0 ? maxLv : 99, (a.level | 0) + delta));
            a.changeLevel(nextLv, false);
        }
        refreshSceneWindows();
        toast(L.cheatDone);
        return true;
    };
    const grantConsumables = qty => {
        if (!window.$gameParty || typeof $gameParty.gainItem !== "function" || !Array.isArray(window.$dataItems)) { toast(L.cheatNoParty); return 0; }
        safePreCheat();
        let n = 0;
        for (let i = 1; i < $dataItems.length; i++) {
            const it = $dataItems[i];
            if (!it || !it.name || !String(it.name).trim()) continue;
            if (it.itypeId !== undefined && it.itypeId !== 1) continue;
            $gameParty.gainItem(it, qty);
            n++;
        }
        refreshSceneWindows();
        toast(L.cheatDone);
        return n;
    };
    const grantEquips = qty => {
        if (!window.$gameParty || typeof $gameParty.gainItem !== "function") { toast(L.cheatNoParty); return 0; }
        safePreCheat();
        let n = 0;
        for (const list of [window.$dataWeapons, window.$dataArmors]) {
            if (!Array.isArray(list)) continue;
            for (let i = 1; i < list.length; i++) {
                const it = list[i];
                if (!it || !it.name || !String(it.name).trim()) continue;
                $gameParty.gainItem(it, qty);
                n++;
            }
        }
        refreshSceneWindows();
        toast(L.cheatDone);
        return n;
    };

    const refreshMapAndWindows = () => {
        try { if (window.$gameMap && typeof $gameMap.requestRefresh === "function") $gameMap.requestRefresh(); } catch (e) {}
        refreshSceneWindows();
    };
    const setVariable = (id, val) => {
        if (!window.$gameVariables || typeof $gameVariables.setValue !== "function") { toast(L.cheatNoDebug); return false; }
        safePreCheat();
        const next = Math.max(0, Math.min(GOLD_CAP, Math.floor(Number(val) || 0)));
        $gameVariables.setValue(id, next);
        refreshMapAndWindows();
        toast(L.cheatDone);
        return true;
    };
    const addVariable = (id, delta) => {
        if (!window.$gameVariables || typeof $gameVariables.value !== "function") { toast(L.cheatNoDebug); return false; }
        const cur = Number($gameVariables.value(id)) || 0;
        return setVariable(id, cur + (Number(delta) || 0));
    };
    const toggleSwitch = id => {
        if (!window.$gameSwitches || typeof $gameSwitches.setValue !== "function") { toast(L.cheatNoDebug); return false; }
        safePreCheat();
        const cur = typeof $gameSwitches.value === "function" ? !!$gameSwitches.value(id) : false;
        $gameSwitches.setValue(id, !cur);
        refreshMapAndWindows();
        toast(L.cheatDone);
        return true;
    };
    const setItemCount = (item, qty) => {
        if (!window.$gameParty || typeof $gameParty.gainItem !== "function" || !item) { toast(L.cheatNoParty); return false; }
        safePreCheat();
        const maxQty = typeof $gameParty.maxItems === "function" ? (Number($gameParty.maxItems(item)) || 9999) : 9999;
        const cap = Math.max(1, Math.min(999999, maxQty));
        const cur = typeof $gameParty.numItems === "function" ? (Number($gameParty.numItems(item)) || 0) : 0;
        const target = Math.max(0, Math.min(cap, Math.floor(Number(qty) || 0)));
        const diff = target - cur;
        if (diff !== 0) $gameParty.gainItem(item, diff, false);
        refreshMapAndWindows();
        toast(L.cheatDone);
        return true;
    };
    const addItemCount = (item, delta) => {
        if (!window.$gameParty || !item) { toast(L.cheatNoParty); return false; }
        const cur = typeof $gameParty.numItems === "function" ? (Number($gameParty.numItems(item)) || 0) : 0;
        return setItemCount(item, cur + (Number(delta) || 0));
    };
    const setActorLevel = (actor, lv) => {
        if (!actor || typeof actor.changeLevel !== "function") { toast(L.cheatNoParty); return false; }
        safePreCheat();
        const maxLv = typeof actor.maxLevel === "function" ? (actor.maxLevel() | 0) : 99;
        const next = Math.max(1, Math.min(maxLv > 0 ? maxLv : 99, Math.floor(Number(lv) || 1)));
        actor.changeLevel(next, false);
        refreshMapAndWindows();
        toast(L.cheatDone);
        return true;
    };
    const setActorParam = (actor, paramId, val) => {
        if (!actor || typeof actor.addParam !== "function") { toast(L.cheatNoParty); return false; }
        safePreCheat();
        const cur = typeof actor.param === "function" ? (Number(actor.param(paramId)) || 0) : 0;
        const target = Math.max(paramId <= 1 ? 1 : 0, Math.min(9999999, Math.floor(Number(val) || 0)));
        const diff = target - cur;
        if (diff !== 0) actor.addParam(paramId, diff);
        if (paramId === 0 && typeof actor.setHp === "function" && actor.hp > target) actor.setHp(target);
        if (paramId === 1 && typeof actor.setMp === "function" && actor.mp > target) actor.setMp(target);
        refreshMapAndWindows();
        toast(L.cheatDone);
        return true;
    };
    const addActorParam = (actor, paramId, delta) => {
        if (!actor) { toast(L.cheatNoParty); return false; }
        const cur = typeof actor.param === "function" ? (Number(actor.param(paramId)) || 0) : 0;
        return setActorParam(actor, paramId, cur + (Number(delta) || 0));
    };

    window.PMZ_CHEATS = {
        state: cheats,
        actions: {
            fullHeal, forceSave, openDebug, addGold, setGold, addPartyLevel, grantConsumables, grantEquips,
            setVariable, addVariable, toggleSwitch, setItemCount, addItemCount, setActorLevel, setActorParam, addActorParam,
            getPartyMembers, refreshMapAndWindows,
        },
        triggerPreCheatSnapshot,
        isPreCheatDone: () => preCheatSnapDone,
        setSpeed: v => { if (SPEED_OPTS.includes(v)) speed = v; },
        getSpeed: () => speed,
        _onPreCheat: null,
    };
