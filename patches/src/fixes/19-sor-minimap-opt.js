    // ---- SoR_MiniMap O(1) event lookup index by _eventId (POCKETMZ_SOR_MINIMAP_FIX=off disables) ----
    if (String((window.process && process.env && process.env.POCKETMZ_SOR_MINIMAP_FIX) || "on").toLowerCase() !== "off" &&
        window.Game_Map && !Game_Map.prototype._pmzFindEv) {

        const GM = Game_Map.prototype;
        const rebuildEvById = map => {
            const src = map._events;
            const m = new Map();
            if (src) {
                for (let i = 0, n = src.length; i < n; i++) {
                    const ev = src[i];
                    if (ev && ev._eventId !== undefined) m.set(ev._eventId, ev);
                }
            }
            map._pmzEvById = m;
            map._pmzEvByIdSrc = src;
            map._pmzEvByIdLen = src ? src.length : 0;
            return m;
        };

        GM._pmzFindEv = function(eid) {
            const src = this._events;
            if (!src) return undefined;
            const len = src.length;
            let m = this._pmzEvById;
            if (!m || this._pmzEvByIdSrc !== src || this._pmzEvByIdLen !== len) {
                m = rebuildEvById(this);
            }
            let ev = m.get(eid);
            if (ev !== undefined) return ev;
            if (typeof eid === "string") {
                const n = Number(eid);
                if (Number.isFinite(n) && String(n) === eid) return m.get(n);
            }
            return undefined;
        };

        for (const k of ["setup", "setupEvents", "refresh"]) {
            const orig = GM[k];
            if (typeof orig === "function") {
                GM[k] = function() {
                    this._pmzEvById = null;
                    return orig.apply(this, arguments);
                };
            }
        }
    }
