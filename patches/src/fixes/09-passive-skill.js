    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "passive-skill-cache",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("PassiveSkill") || hasPlugin("NUUN_PassiveSkill"),
        apply: () => {
    // ---- PassiveSkill (Game_Actor.enableSkills O(N^2) concat churn) ----------
    //   PassiveSkill.js:624 runs `this._enableSkills.reduce((r, id) => r.concat([$dataSkills[id]]), [])`
    //   on every Game_Actor.traitObjects() call. Cache the resolved array between refreshes.
    //   The cache lives in a WeakMap (Game_Actor -> { ids, objs }), not on the actor: JsonEx would save it.
    if (hasPlugin("PassiveSkill") && window.Game_Actor && Game_Actor.prototype.enableSkills) {
        const origEnableSkills = Game_Actor.prototype.enableSkills;
        const passiveCache = new WeakMap();
        Game_Actor.prototype.enableSkills = function() {
            const st = passiveCache.get(this);
            if (!this._enableSkills || this._passiveRefresh || !st || st.ids !== this._enableSkills) {
                const rebuilt = origEnableSkills.call(this);
                passiveCache.set(this, { ids: this._enableSkills, objs: rebuilt });
                return rebuilt;
            }
            return st.objs.slice();
        };
    }

    // ---- NUUN_PassiveSkill (v1.5.8, MZ: two-tier WeakMap cache + shared paramPlus/traitObjects eval) ----
    if (String((window.process && process.env && process.env.POCKETMZ_NUUN_PASSIVE_CACHE) || "on").toLowerCase() !== "off" &&
        hasPlugin("NUUN_PassiveSkill") && window.Game_Actor &&
        typeof Game_Actor.prototype.getPassiveSkill === "function" &&
        typeof Game_Actor.prototype.getPassiveObject === "function" &&
        typeof Game_Actor.prototype.isPassiveSkill === "function" &&
        typeof Game_Actor.prototype.condPassiveSkill === "function" &&
        !Game_Actor.prototype.getPassiveSkill._pmzNuunCache) {
        const nuunParams = (window.PluginManager && typeof PluginManager.parameters === "function")
            ? (PluginManager.parameters("NUUN_PassiveSkill") || {}) : {};
        const condBasePassive = String(nuunParams.CondBasePassive || "false").trim().toLowerCase() === "true";

        let rawCondList = [];
        try {
            if (nuunParams.PassiveSkillConditions) {
                if (window.DataManager && typeof DataManager.nuun_structureData === "function") {
                    rawCondList = DataManager.nuun_structureData(nuunParams.PassiveSkillConditions) || [];
                } else if (typeof nuunParams.PassiveSkillConditions === "string") {
                    rawCondList = JSON.parse(nuunParams.PassiveSkillConditions) || [];
                } else if (Array.isArray(nuunParams.PassiveSkillConditions)) {
                    rawCondList = nuunParams.PassiveSkillConditions;
                }
            }
        } catch (e) { rawCondList = []; }

        const _origGetPassiveSkill = Game_Actor.prototype.getPassiveSkill;
        const _origGetPassiveObject = Game_Actor.prototype.getPassiveObject;
        const _origSkillsFn = Game_Actor.prototype.skills;
        const actorCache = new WeakMap();

        if (window.Game_Battler && Game_Battler.prototype.refresh && !Game_Battler.prototype.refresh._pmzNuunRef) {
            const _origBattlerRefresh = Game_Battler.prototype.refresh;
            const wrappedRefresh = function() {
                const st = actorCache.get(this);
                if (st) { st.refreshEpoch++; st.dynValid = false; }
                return _origBattlerRefresh.apply(this, arguments);
            };
            wrappedRefresh._pmzNuunRef = true;
            Game_Battler.prototype.refresh = wrappedRefresh;
        }

        const copyIntArr = (dst, src) => {
            dst.length = src.length;
            for (let i = 0; i < src.length; i++) dst[i] = src[i];
        };
        const sameIntArr = (a, b) => {
            if (a.length !== b.length) return false;
            for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
            return true;
        };
        const snapEquips = (dstTypes, dstIds, equips) => {
            dstTypes.length = equips.length;
            dstIds.length = equips.length;
            for (let i = 0; i < equips.length; i++) {
                const eq = equips[i];
                if (!eq) { dstTypes[i] = ""; dstIds[i] = 0; }
                else if ("_itemId" in eq) { dstTypes[i] = eq._dataClass || ""; dstIds[i] = eq._itemId || 0; }
                else { dstTypes[i] = eq.wtypeId !== undefined ? "w" : (eq.atypeId !== undefined ? "a" : "e"); dstIds[i] = eq.id || 0; }
            }
        };
        const sameEquips = (dstTypes, dstIds, equips) => {
            if (dstIds.length !== equips.length) return false;
            for (let i = 0; i < equips.length; i++) {
                const eq = equips[i];
                if (!eq) { if (dstIds[i] !== 0 || dstTypes[i] !== "") return false; }
                else if ("_itemId" in eq) {
                    if (dstIds[i] !== (eq._itemId || 0) || dstTypes[i] !== (eq._dataClass || "")) return false;
                } else {
                    const t = eq.wtypeId !== undefined ? "w" : (eq.atypeId !== undefined ? "a" : "e");
                    if (dstIds[i] !== (eq.id || 0) || dstTypes[i] !== t) return false;
                }
            }
            return true;
        };

        const analyzeDynamicDims = (actor, dynSkills) => {
            const dims = {
                hp: false, mp: false, tp: false, state: false,
                buff: false, vehicle: false, turn: false,
                varIds: [], swIds: [], unknown: false,
            };
            const varSet = new Set();
            const swSet = new Set();
            for (let i = 0; i < dynSkills.length; i++) {
                const sk = dynSkills[i];
                const condIds = typeof actor.getPassiveConditions === "function"
                    ? actor.getPassiveConditions(sk) : [];
                if (!condIds || condIds.length === 0) { dims.unknown = true; continue; }
                for (let j = 0; j < condIds.length; j++) {
                    const cid = condIds[j];
                    const entry = rawCondList[cid - 1];
                    if (!entry) { dims.unknown = true; continue; }
                    switch (entry.ParamConditions) {
                        case "HP": dims.hp = true; break;
                        case "MP": dims.mp = true; break;
                        case "TP": dims.tp = true; break;
                        case "State":
                        case "StateR": dims.state = true; break;
                        case "Buff":
                        case "BuffR":
                        case "Debuff":
                        case "DebuffR": dims.buff = true; break;
                        case "Vehicle": dims.vehicle = true; break;
                        case "Equip": break; // covered by Tier 1 equip tracking
                        case "Turn": dims.turn = true; break;
                        case "GVal": varSet.add(Number(entry.VariableId || 0)); break;
                        case "GSwc": swSet.add(Number(entry.SwitchId || 0)); break;
                        default: dims.unknown = true; break;
                    }
                }
            }
            dims.varIds = Array.from(varSet);
            dims.swIds = Array.from(swSet);
            return dims;
        };

        const getVehicleCode = () => {
            const p = window.$gamePlayer;
            if (!p) return 0;
            if (typeof p.isInBoat === "function" && p.isInBoat()) return 1;
            if (typeof p.isInShip === "function" && p.isInShip()) return 2;
            if (typeof p.isInAirship === "function" && p.isInAirship()) return 3;
            if (typeof p.isInVehicle === "function" && p.isInVehicle()) return 4;
            return 0;
        };

        const isDynMatch = (actor, st) => {
            if (!st.dynValid) return false;
            const d = st.dims;
            if (!d || d.unknown) return false;
            const snap = st.dynSnap;
            if (d.hp && (!actor._pmhp || snap.hp !== actor.hp || snap.pmhp !== actor._pmhp)) return false;
            if (d.mp && (!actor._pmmp || snap.mp !== actor.mp || snap.pmmp !== actor._pmmp)) return false;
            if (d.tp) {
                const maxTp = typeof actor.maxTp === "function" ? actor.maxTp() : 100;
                if (snap.tp !== actor.tp || snap.maxTp !== maxTp) return false;
            }
            if (d.state) {
                const curStates = actor._states || [];
                if (!sameIntArr(curStates, snap.states)) return false;
            }
            if (d.buff) {
                const curBuffs = actor._buffs || [];
                if (!sameIntArr(curBuffs, snap.buffs)) return false;
            }
            if (d.vehicle && snap.vehicle !== getVehicleCode()) return false;
            if (d.turn) {
                const turn = typeof actor.turnCount === "function" ? actor.turnCount() : 0;
                if (snap.turn !== turn) return false;
            }
            if (d.varIds.length > 0 && window.$gameVariables) {
                for (let i = 0; i < d.varIds.length; i++) {
                    if (snap.vars[i] !== $gameVariables.value(d.varIds[i])) return false;
                }
            }
            if (d.swIds.length > 0 && window.$gameSwitches) {
                for (let i = 0; i < d.swIds.length; i++) {
                    if (snap.sws[i] !== ($gameSwitches.value(d.swIds[i]) ? 1 : 0)) return false;
                }
            }
            return true;
        };

        const saveDynSnap = (actor, st) => {
            const d = st.dims;
            const snap = st.dynSnap || (st.dynSnap = {
                hp: 0, pmhp: null, mp: 0, pmmp: null, tp: 0, maxTp: 0,
                states: [], buffs: [], vehicle: 0, turn: 0, vars: [], sws: [],
            });
            if (d.hp) { snap.hp = actor.hp; snap.pmhp = actor._pmhp; }
            if (d.mp) { snap.mp = actor.mp; snap.pmmp = actor._pmmp; }
            if (d.tp) { snap.tp = actor.tp; snap.maxTp = typeof actor.maxTp === "function" ? actor.maxTp() : 100; }
            if (d.state) copyIntArr(snap.states, actor._states || []);
            if (d.buff) copyIntArr(snap.buffs, actor._buffs || []);
            if (d.vehicle) snap.vehicle = getVehicleCode();
            if (d.turn) snap.turn = typeof actor.turnCount === "function" ? actor.turnCount() : 0;
            snap.vars.length = d.varIds.length;
            for (let i = 0; i < d.varIds.length; i++) {
                snap.vars[i] = window.$gameVariables ? $gameVariables.value(d.varIds[i]) : undefined;
            }
            snap.sws.length = d.swIds.length;
            for (let i = 0; i < d.swIds.length; i++) {
                snap.sws[i] = (window.$gameSwitches && $gameSwitches.value(d.swIds[i])) ? 1 : 0;
            }
            st.dynValid = !d.unknown;
        };

        const evalActorPassives = (actor) => {
            if (actor._passiveCalc) return null;
            if (window.Imported && Imported.NUUN_ConditionsBase && condBasePassive) return null;
            let st = actorCache.get(actor);
            if (!st) {
                st = {
                    inEval: 0,
                    staticValid: false,
                    refreshEpoch: 0,
                    lastRefreshEpoch: -1,
                    actorId: 0,
                    classId: 0,
                    rawSkills: [],
                    statesForSkills: [],
                    eqTypes: [],
                    eqIds: [],
                    staticParams: [0, 0, 0, 0, 0, 0, 0, 0],
                    staticWeapons: [],
                    dynSkills: [],
                    dims: null,
                    dynValid: false,
                    dynSnap: null,
                    result: null,
                };
                actorCache.set(actor, st);
            }
            if (st.inEval > 0) return null;

            const useFastSkills = (actor.skills === _origSkillsFn &&
                Array.isArray(actor._skills) &&
                Array.isArray(actor._equips) &&
                Array.isArray(actor._states));

            let staticHit = false;
            if (st.staticValid && useFastSkills &&
                st.lastRefreshEpoch === st.refreshEpoch &&
                st.actorId === actor._actorId &&
                st.classId === actor._classId &&
                sameIntArr(actor._skills, st.rawSkills) &&
                sameEquips(st.eqTypes, st.eqIds, actor._equips) &&
                sameIntArr(actor._states, st.statesForSkills)) {
                staticHit = true;
            }

            if (!staticHit) {
                st.inEval++;
                const prevCalc = actor._passiveCalc;
                actor._passiveCalc = true;
                try {
                    const skills = actor.skills();
                    const sp = st.staticParams;
                    for (let i = 0; i < 8; i++) sp[i] = 0;
                    const sw = [];
                    const ds = [];
                    const weapons = window.$dataWeapons;
                    for (let i = 0; i < skills.length; i++) {
                        const sk = skills[i];
                        if (!sk || !actor.isPassiveSkill(sk)) continue;
                        const conds = typeof actor.getPassiveConditions === "function"
                            ? actor.getPassiveConditions(sk) : [];
                        if (!conds || conds.length === 0) {
                            const wid = typeof actor.getPassiveSkillWeapon === "function"
                                ? actor.getPassiveSkillWeapon(sk) : actor.getPassiveSkillId(sk);
                            const w = wid > 0 && weapons ? weapons[wid] : null;
                            if (w) {
                                sw.push(w);
                                if (w.params) {
                                    for (let p = 0; p < 8; p++) sp[p] += w.params[p] || 0;
                                }
                            }
                        } else {
                            ds.push(sk);
                        }
                    }
                    st.staticWeapons = sw;
                    st.dynSkills = ds;
                    st.dims = ds.length > 0 ? analyzeDynamicDims(actor, ds) : null;
                    if (useFastSkills) {
                        st.actorId = actor._actorId;
                        st.classId = actor._classId;
                        copyIntArr(st.rawSkills, actor._skills);
                        snapEquips(st.eqTypes, st.eqIds, actor._equips);
                        copyIntArr(st.statesForSkills, actor._states);
                        st.lastRefreshEpoch = st.refreshEpoch;
                        st.staticValid = true;
                    } else {
                        st.staticValid = false;
                    }
                    st.dynValid = false;
                } finally {
                    actor._passiveCalc = prevCalc;
                    st.inEval--;
                }
            }

            if (st.dynSkills.length === 0) {
                if (!st.result || !st.dynValid) {
                    st.result = { params: st.staticParams.slice(), weapons: st.staticWeapons.slice() };
                    st.dynValid = true;
                }
                return st.result;
            }

            if (isDynMatch(actor, st) && st.result) {
                return st.result;
            }

            // Evaluate dynamic passive skills once for all 8 params + weapon objects
            st.inEval++;
            const prevCalc = actor._passiveCalc;
            actor._passiveCalc = true;
            try {
                const resParams = st.staticParams.slice();
                const resWeapons = st.staticWeapons.slice();
                const weapons = window.$dataWeapons;
                const ds = st.dynSkills;
                for (let i = 0; i < ds.length; i++) {
                    const sk = ds[i];
                    if (actor.condPassiveSkill(sk)) {
                        const wid = typeof actor.getPassiveSkillWeapon === "function"
                            ? actor.getPassiveSkillWeapon(sk) : actor.getPassiveSkillId(sk);
                        const w = wid > 0 && weapons ? weapons[wid] : null;
                        if (w) {
                            resWeapons.push(w);
                            if (w.params) {
                                for (let p = 0; p < 8; p++) resParams[p] += w.params[p] || 0;
                            }
                        }
                    }
                }
                const out = { params: resParams, weapons: resWeapons };
                if (st.dims && !st.dims.unknown && !prevCalc) {
                    st.result = out;
                    saveDynSnap(actor, st);
                } else {
                    st.dynValid = false;
                }
                return out;
            } finally {
                actor._passiveCalc = prevCalc;
                st.inEval--;
            }
        };

        const wrappedGetPassiveSkill = function(paramId) {
            const res = evalActorPassives(this);
            if (!res) return _origGetPassiveSkill.call(this, paramId);
            return res.params[paramId] || 0;
        };
        wrappedGetPassiveSkill._pmzNuunCache = true;
        Game_Actor.prototype.getPassiveSkill = wrappedGetPassiveSkill;

        const wrappedGetPassiveObject = function() {
            const res = evalActorPassives(this);
            if (!res) return _origGetPassiveObject.call(this);
            return res.weapons.slice();
        };
        wrappedGetPassiveObject._pmzNuunCache = true;
        Game_Actor.prototype.getPassiveObject = wrappedGetPassiveObject;
    }
        },
    });
