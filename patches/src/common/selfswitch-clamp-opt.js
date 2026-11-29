    // Game_SelfSwitches zero-alloc mirror + Number.prototype.clamp strict ternary (shared MV/MZ)
    // The mirror lives in a module-level WeakMap (Game_SelfSwitches -> { tree, extra, data }): nothing is attached to
    // $gameSelfSwitches, so JsonEx never saves it, and a loaded save (fresh object, replaced _data) rebuilds it lazily.
    if (String((window.process && process.env && process.env.POCKETMZ_SELFSWITCH_CACHE) || "on").toLowerCase() !== "off" &&
        window.Game_SelfSwitches && Game_SelfSwitches.prototype.value && !Game_SelfSwitches.prototype.value._pmzSsCache) {

        const GSS = Game_SelfSwitches.prototype;
        const _origClear = GSS.clear;
        const _origValue = GSS.value;
        const _origSetValue = GSS.setValue;
        const _origOnChange = GSS.onChange;
        const ssState = new WeakMap();   // Game_SelfSwitches -> { tree: Map, extra: boolean, data: object|null }

        const parseNormPart = s => {
            const n = Number(s);
            return (Number.isInteger(n) && String(n) === s) ? n : s;
        };

        const parseStringKey = s => {
            const p1 = s.indexOf(",");
            if (p1 <= 0) return null;
            const p2 = s.indexOf(",", p1 + 1);
            if (p2 <= p1 + 1 || s.indexOf(",", p2 + 1) >= 0) return null;
            return [parseNormPart(s.slice(0, p1)), parseNormPart(s.slice(p1 + 1, p2)), s.slice(p2 + 1)];
        };

        const setTreeEntry = (tree, k0, k1, k2, on) => {
            if (on) {
                let m = tree.get(k0);
                if (!m) { m = new Map(); tree.set(k0, m); }
                let ch = m.get(k1);
                if (!ch) { ch = Object.create(null); m.set(k1, ch); }
                ch[k2] = true;
            } else {
                const m = tree.get(k0);
                if (!m) return;
                const ch = m.get(k1);
                if (ch) delete ch[k2];
            }
        };

        const rebuild = self => {
            const tree = new Map();
            let extra = false;
            const data = self._data;
            if (data) {
                const keys = Object.keys(data);
                for (let i = 0, n = keys.length; i < n; i++) {
                    const raw = keys[i];
                    if (!data[raw]) continue;
                    const parsed = parseStringKey(raw);
                    if (parsed) {
                        setTreeEntry(tree, parsed[0], parsed[1], parsed[2], true);
                    } else {
                        extra = true;
                    }
                }
            }
            const st = { tree, extra, data };
            ssState.set(self, st);
            return st;
        };

        // current mirror, rebuilt when it is missing or _data was replaced / mutated behind our back
        const stateOf = self => {
            const st = ssState.get(self);
            return (st && st.data === self._data) ? st : rebuild(self);
        };

        GSS._pmzRebuildTree = function() { rebuild(this); };

        GSS.clear = function() {
            const r = _origClear.apply(this, arguments);
            ssState.set(this, { tree: new Map(), extra: false, data: this._data });
            return r;
        };

        let _inSetValue = false;
        GSS.onChange = function() {
            if (!_inSetValue) ssState.delete(this);   // somebody changed _data directly and notified: rebuild on next read
            return _origOnChange.apply(this, arguments);
        };

        const wrappedValue = function(key) {
            if (Array.isArray(key) && key.length === 3) {
                const st = stateOf(this);
                const m = st.tree.get(key[0]);
                const ch = m && m.get(key[1]);
                if (ch && ch[key[2]]) return true;
                return st.extra ? _origValue.call(this, key) : false;
            }
            return _origValue.call(this, key);
        };
        wrappedValue._pmzSsCache = true;
        GSS.value = wrappedValue;

        GSS.value3 = function(mapId, eventId, ch) {
            const m = stateOf(this).tree.get(mapId);
            const ev = m && m.get(eventId);
            return !!(ev && ev[ch]);
        };

        GSS.setValue = function(key, value) {
            const st = stateOf(this);
            const prevIn = _inSetValue;
            _inSetValue = true;
            try {
                if (Array.isArray(key) && key.length === 3) {
                    setTreeEntry(st.tree, key[0], key[1], key[2], !!value);
                } else if (typeof key === "string") {
                    const parsed = parseStringKey(key);
                    if (parsed) setTreeEntry(st.tree, parsed[0], parsed[1], parsed[2], !!value);
                    else if (value) st.extra = true;
                } else if (value) {
                    st.extra = true;
                }
                return _origSetValue.call(this, key, value);
            } finally {
                _inSetValue = prevIn;
            }
        };
    }

    if (String((window.process && process.env && process.env.POCKETMZ_CLAMP_OPT) || "on").toLowerCase() !== "off" &&
        Number.prototype.clamp && !Number.prototype.clamp._pmzFast) {
        const fastClamp = function(min, max) {
            "use strict";
            const x = +this;
            const lo = +min;
            const hi = +max;
            if (lo <= hi) {
                return x < lo ? lo : (x > hi ? hi : x);
            }
            return Math.min(Math.max(x, lo), hi);
        };
        fastClamp._pmzFast = true;
        Number.prototype.clamp = fastClamp;
    }
