    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "sor-minimap-ev-index",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => !!(window.Game_Map && !Game_Map.prototype._pmzFindEv),
        apply: () => {
    // ---- SoR_MiniMap O(1) event lookup index by _eventId (POCKETMZ_SOR_MINIMAP_FIX=off disables) ----
    // The index lives in a module-level WeakMap (Game_Map -> { m, src, len }), never on $gameMap itself (JsonEx would save it).
    if (String((window.process && process.env && process.env.POCKETMZ_SOR_MINIMAP_FIX) || "on").toLowerCase() !== "off" &&
        window.Game_Map && !Game_Map.prototype._pmzFindEv) {

        const GM = Game_Map.prototype;
        const evByIdState = new WeakMap();
        const rebuildEvById = map => {
            const src = map._events;
            const m = new Map();
            if (src) {
                for (let i = 0, n = src.length; i < n; i++) {
                    const ev = src[i];
                    if (ev && ev._eventId !== undefined) m.set(ev._eventId, ev);
                }
            }
            evByIdState.set(map, { m, src, len: src ? src.length : 0 });
            return m;
        };

        GM._pmzFindEv = function(eid) {
            const src = this._events;
            if (!src) return undefined;
            const len = src.length;
            const st = evByIdState.get(this);
            const m = (st && st.src === src && st.len === len) ? st.m : rebuildEvById(this);
            const ev = m.get(eid);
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
                    evByIdState.delete(this);
                    return orig.apply(this, arguments);
                };
            }
        }
    }
        },
    });
