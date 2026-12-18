    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "phantom-event",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("PhantomEvent"),
        apply: () => {
    // ---- PhantomEvent (per-frame party trait scan for every phantom event) ---
    //   Map events with <VisibleDistance> call $gameParty.findVisibleDistanceRate()
    //   for every event on every frame, re-scanning actor.traitObjects() + meta tags.
    //   Per-frame result kept in a WeakMap (Game_Party -> { fc, val }), not on $gameParty (JsonEx would save it).
    if (hasPlugin("PhantomEvent") && window.Game_Party && Game_Party.prototype.findVisibleDistanceRate) {
        const origFindVdr = Game_Party.prototype.findVisibleDistanceRate;
        const vdrCache = new WeakMap();
        Game_Party.prototype.findVisibleDistanceRate = function() {
            const fc = window.Graphics ? Graphics.frameCount : -1;
            const st = vdrCache.get(this);
            if (fc >= 0 && st && st.fc === fc) return st.val;
            const v = origFindVdr.call(this);
            vdrCache.set(this, { fc, val: v });
            return v;
        };
    }
        },
    });
