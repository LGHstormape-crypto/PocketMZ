    // Logic speed (1x/2x/3x/4x), safe dialogue fast-forward, battle/survival/explore/resource cheats.
    const SPEED_OPTS = [1, 2, 3, 4];
    const DMG_OPTS = [1, 2, 5, 10, 999999];
    const MULT_OPTS = [1, 2, 5, 10];
    const MOVE_OPTS = [0, 1, 2];

    const cheats = {
        fastForward: false,
        godMode: false,
        infMp: false,
        dmgMult: 1,
        expMult: 1,
        goldMult: 1,
        noclip: false,
        moveBoost: 0,
        noEncounter: false,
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
                for (let i = 0; i < m; i++) {
                    if (isMenuBlocking() || paused || !this._scene) break;
                    if (i > 0 && typeof this.isSceneChanging === "function" && this.isSceneChanging()) break;
                    _updateScene.apply(this, arguments);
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
        if (typeof WM.updateShowFast === "function") {
            const _updateShowFast = WM.updateShowFast;
            WM.updateShowFast = function() {
                if (cheats.fastForward && !isInteractivePromptActive(this)) this._showFast = true;
                return _updateShowFast.apply(this, arguments);
            };
        } else if (typeof WM.updateMessage === "function") {
            const _updateMessage = WM.updateMessage;
            WM.updateMessage = function() {
                if (cheats.fastForward && !isInteractivePromptActive(this)) this._showFast = true;
                return _updateMessage.apply(this, arguments);
            };
        }
        if (typeof WM.isTriggered === "function") {
            const _isTriggered = WM.isTriggered;
            WM.isTriggered = function() {
                if (cheats.fastForward && this.pause && !isInteractivePromptActive(this)) return true;
                return _isTriggered.apply(this, arguments);
            };
        }
    }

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
