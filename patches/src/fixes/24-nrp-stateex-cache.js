    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "nrp-stateex-cache",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("NRP_StateEX"),
        apply: () => {
    // ---- NRP_StateEX: per-battler statesEx() cache with epoch + _states + _statesEx invalidation ----
    // POCKETMZ_NRP_STATEEX_CACHE=off disables.
    if (String((window.process && process.env && process.env.POCKETMZ_NRP_STATEEX_CACHE) || "on").toLowerCase() !== "off" &&
        hasPlugin("NRP_StateEX") &&
        window.Game_BattlerBase && Game_BattlerBase.prototype &&
        typeof Game_BattlerBase.prototype.statesEx === "function" &&
        typeof Game_BattlerBase.prototype.getStateEx === "function" &&
        !Game_BattlerBase.prototype.statesEx._pmzNrpStateExCache) {

        const GBB = Game_BattlerBase.prototype;
        const _origStatesEx = GBB.statesEx;
        const battlerCache = new WeakMap();

        const bumpEpoch = battler => {
            if (!battler || typeof battler !== "object") return;
            let st = battlerCache.get(battler);
            if (!st) {
                st = { epoch: 1, builtEpoch: -1, statesExRef: null, ids: null, list: null };
                battlerCache.set(battler, st);
            } else {
                st.epoch++;
            }
        };

        const wrapMutator = methodName => {
            const orig = GBB[methodName];
            if (typeof orig !== "function" || orig._pmzNrpStateExMutator) return;
            const wrapped = function() {
                try {
                    return orig.apply(this, arguments);
                } finally {
                    bumpEpoch(this);
                }
            };
            wrapped._pmzNrpStateExMutator = true;
            GBB[methodName] = wrapped;
        };

        wrapMutator("clearStates");
        wrapMutator("eraseState");
        wrapMutator("addNewState");

        const wrappedStatesEx = function() {
            const states = this._states;
            if (!Array.isArray(states) || states.length === 0) {
                return [];
            }
            const n = states.length;
            const sxRef = this._statesEx;
            let st = battlerCache.get(this);
            if (st && st.builtEpoch === st.epoch && st.statesExRef === sxRef &&
                st.ids && st.ids.length === n) {
                const ids = st.ids;
                let same = true;
                for (let i = 0; i < n; i++) {
                    if (ids[i] !== states[i]) {
                        same = false;
                        break;
                    }
                }
                if (same) {
                    return st.list.slice();
                }
            }

            if (typeof this.getStateEx !== "function") {
                return _origStatesEx.apply(this, arguments);
            }

            const ids = new Array(n);
            const list = [];
            for (let i = 0; i < n; i++) {
                const id = states[i];
                ids[i] = id;
                const stateEx = this.getStateEx(id);
                if (stateEx) {
                    list.push(stateEx);
                }
            }

            if (!st) {
                st = { epoch: 0, builtEpoch: 0, statesExRef: this._statesEx, ids, list };
                battlerCache.set(this, st);
            } else {
                st.builtEpoch = st.epoch;
                st.statesExRef = this._statesEx;
                st.ids = ids;
                st.list = list;
            }
            return list.slice();
        };
        wrappedStatesEx._pmzNrpStateExCache = true;
        GBB.statesEx = wrappedStatesEx;
    }
        },
    });
