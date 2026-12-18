    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "darkplasma-party-traits",
        engines: ["mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("DarkPlasma_ItemWithPartyTraits"),
        apply: () => {
    // ---- DarkPlasma_ItemWithPartyTraits (v1.0.x: pre-indexed partyTraits cache) ----
    // Original plugin hooks Game_Actor.traitObjects() -> traitObjectsByItem() -> $gameParty.itemsWithPartyTrait()
    // -> $gameParty.allItems(), rebuilding items()+weapons()+armors() via Object.keys().map().filter() on every call.
    // POCKETMZ_PARTY_TRAITS_CACHE=off disables.
    if (String((window.process && process.env && process.env.POCKETMZ_PARTY_TRAITS_CACHE) || "on").toLowerCase() !== "off" &&
        hasPlugin("DarkPlasma_ItemWithPartyTraits") &&
        window.Game_Party && Game_Party.prototype &&
        typeof Game_Party.prototype.itemsWithPartyTrait === "function" &&
        window.Game_Actor && Game_Actor.prototype &&
        typeof Game_Actor.prototype.traitObjectsByItem === "function" &&
        !Game_Party.prototype.itemsWithPartyTrait._pmzPartyTraitsCache) {

        const _origItemsWithPartyTrait = Game_Party.prototype.itemsWithPartyTrait;
        const _origTraitObjectsByItem = Game_Actor.prototype.traitObjectsByItem;
        const hasOwn = Object.prototype.hasOwnProperty;
        const partyCache = new WeakMap();

        let _idxVer = 0;
        let _idxItems = null;
        let _idxWeapons = null;
        let _idxArmors = null;
        let _tracked = [];

        const scanDb = (arr, kind, out) => {
            if (!Array.isArray(arr)) return;
            for (let i = 1, n = arr.length; i < n; i++) {
                const obj = arr[i];
                if (!obj || !obj.meta || !obj.meta.partyTraits) continue;
                const t = String(obj.meta.partyTraits).split("/");
                out.push({
                    kind,
                    id: obj.id || i,
                    obj,
                    targetType: t[0],
                    targetId: Number(t[1]),
                });
            }
        };

        const ensureIndex = () => {
            const dI = window.$dataItems || null;
            const dW = window.$dataWeapons || null;
            const dA = window.$dataArmors || null;
            if (dI === _idxItems && dW === _idxWeapons && dA === _idxArmors && _idxVer > 0) return;
            const next = [];
            scanDb(dI, 0, next);
            scanDb(dW, 1, next);
            scanDb(dA, 2, next);
            _idxItems = dI;
            _idxWeapons = dW;
            _idxArmors = dA;
            _tracked = next;
            _idxVer++;
        };

        if (window.DataManager && typeof DataManager.onLoad === "function" && !DataManager.onLoad._pmzPartyTraitsOnLoad) {
            const _origOnLoad = DataManager.onLoad;
            const wrappedOnLoad = function(object) {
                if (object === window.$dataItems || object === window.$dataWeapons || object === window.$dataArmors) {
                    _idxVer = 0;
                    _idxItems = _idxWeapons = _idxArmors = null;
                }
                return _origOnLoad.apply(this, arguments);
            };
            wrappedOnLoad._pmzPartyTraitsOnLoad = true;
            DataManager.onLoad = wrappedOnLoad;
        }

        const resolveTarget = entry => {
            const id = entry.targetId;
            let target;
            switch (entry.targetType) {
                case "actor": target = window.$dataActors && $dataActors[id]; break;
                case "class": target = window.$dataClasses && $dataClasses[id]; break;
                case "weapon": target = window.$dataWeapons && $dataWeapons[id]; break;
                case "armor": target = window.$dataArmors && $dataArmors[id]; break;
                case "state": target = window.$dataStates && $dataStates[id]; break;
                default: return undefined;
            }
            return target && typeof target === "object" && "traits" in target ? target : undefined;
        };

        const evalParty = party => {
            if (!party || !party._items || !party._weapons || !party._armors) return null;
            ensureIndex();
            const n = _tracked.length;
            const dAc = window.$dataActors || null;
            const dCl = window.$dataClasses || null;
            const dWp = window.$dataWeapons || null;
            const dAr = window.$dataArmors || null;
            const dSt = window.$dataStates || null;

            let st = partyCache.get(party);
            if (st && st.idxVer === _idxVer &&
                st.itemsObj === party._items && st.weaponsObj === party._weapons && st.armorsObj === party._armors &&
                st.dAc === dAc && st.dCl === dCl && st.dWp === dWp && st.dAr === dAr && st.dSt === dSt) {
                if (n === 0) return st;
                let dirty = false;
                const held = st.held;
                for (let k = 0; k < n; k++) {
                    const e = _tracked[k];
                    const dict = e.kind === 0 ? party._items : (e.kind === 1 ? party._weapons : party._armors);
                    const nowHeld = !!(dict && hasOwn.call(dict, e.id));
                    if (nowHeld !== held[k]) {
                        dirty = true;
                        break;
                    }
                }
                if (!dirty) return st;
            }

            const held = new Array(n);
            const items = [];
            const targets = [];
            for (let k = 0; k < n; k++) {
                const e = _tracked[k];
                const dict = e.kind === 0 ? party._items : (e.kind === 1 ? party._weapons : party._armors);
                const nowHeld = !!(dict && hasOwn.call(dict, e.id));
                held[k] = nowHeld;
                if (nowHeld) {
                    items.push(e.obj);
                    const t = resolveTarget(e);
                    if (t) targets.push(t);
                }
            }
            st = {
                idxVer: _idxVer,
                itemsObj: party._items,
                weaponsObj: party._weapons,
                armorsObj: party._armors,
                dAc, dCl, dWp, dAr, dSt,
                held,
                items,
                targets,
            };
            partyCache.set(party, st);
            return st;
        };

        const wrappedItemsWithPartyTrait = function() {
            const st = evalParty(this);
            if (!st) return _origItemsWithPartyTrait.apply(this, arguments);
            return st.items.slice();
        };
        wrappedItemsWithPartyTrait._pmzPartyTraitsCache = true;
        Game_Party.prototype.itemsWithPartyTrait = wrappedItemsWithPartyTrait;

        const wrappedTraitObjectsByItem = function() {
            const party = window.$gameParty;
            if (!party || party.itemsWithPartyTrait !== wrappedItemsWithPartyTrait) {
                return _origTraitObjectsByItem.apply(this, arguments);
            }
            const st = evalParty(party);
            if (!st) return _origTraitObjectsByItem.apply(this, arguments);
            return st.targets.slice();
        };
        wrappedTraitObjectsByItem._pmzPartyTraitsCache = true;
        Game_Actor.prototype.traitObjectsByItem = wrappedTraitObjectsByItem;
    }
        },
    });
