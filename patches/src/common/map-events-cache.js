    // Game_Map.prototype.events() array cache (shared MV/MZ, POCKETMZ_EVENTS_CACHE=off disables)
    if (String((window.process && process.env && process.env.POCKETMZ_EVENTS_CACHE) || "on").toLowerCase() !== "off" &&
        window.Game_Map && Game_Map.prototype.events && !Game_Map.prototype.events._pmzCached) {
        const GM = Game_Map.prototype;
        const _gmEvents = GM.events;
        const wrappedEvents = function() {
            const src = this._events;
            if (!src) return _gmEvents.call(this);
            const len = src.length;
            if (this._pmzEventsCache && this._pmzEventsSrc === src && this._pmzEventsLen === len) {
                return this._pmzEventsCache;
            }
            const out = [];
            for (let i = 0; i < len; i++) {
                const ev = src[i];
                if (ev) out.push(ev);
            }
            this._pmzEventsCache = out;
            this._pmzEventsSrc = src;
            this._pmzEventsLen = len;
            return out;
        };
        wrappedEvents._pmzCached = true;
        GM.events = wrappedEvents;

        for (const k of ["setup", "setupEvents", "refresh"]) {
            const fn = GM[k];
            if (typeof fn === "function") {
                GM[k] = function() {
                    this._pmzEventsCache = null;
                    return fn.apply(this, arguments);
                };
            }
        }
    }
