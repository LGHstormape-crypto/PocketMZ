    // Game_Map.prototype.events() array cache (shared MV/MZ, POCKETMZ_EVENTS_CACHE=off disables).
    // The cache lives in a module-level WeakMap: nothing is attached to $gameMap, so JsonEx never writes it into a save.
    if (String((window.process && process.env && process.env.POCKETMZ_EVENTS_CACHE) || "on").toLowerCase() !== "off" &&
        window.Game_Map && Game_Map.prototype.events && !Game_Map.prototype.events._pmzCached) {
        const GM = Game_Map.prototype;
        const _gmEvents = GM.events;
        const evCacheState = new WeakMap();   // Game_Map -> { cache, src, len }
        const wrappedEvents = function() {
            const src = this._events;
            if (!src) return _gmEvents.call(this);
            const len = src.length;
            const st = evCacheState.get(this);
            if (st && st.src === src && st.len === len) {
                return st.cache.slice();
            }
            const out = [];
            for (let i = 0; i < len; i++) {
                const ev = src[i];
                if (ev) out.push(ev);
            }
            evCacheState.set(this, { cache: out, src, len });
            return out.slice();
        };
        wrappedEvents._pmzCached = true;
        GM.events = wrappedEvents;

        for (const k of ["setup", "setupEvents", "refresh"]) {
            const fn = GM[k];
            if (typeof fn === "function") {
                GM[k] = function() {
                    evCacheState.delete(this);
                    return fn.apply(this, arguments);
                };
            }
        }
    }
