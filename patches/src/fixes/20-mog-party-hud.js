    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "mog-party-hud",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("MOG_PartyHud"),
        apply: () => {
    // ---- MOG_PartyHud refreshHud state sync (POCKETMZ_MOG_PARTYHUD_FIX=off disables) ----
    if (String((window.process && process.env && process.env.POCKETMZ_MOG_PARTYHUD_FIX) || "on").toLowerCase() !== "off" &&
        hasPlugin("MOG_PartyHud") && window.PartyHud && PartyHud.prototype.refreshHud &&
        !PartyHud.prototype.refreshHud._pmzFixed) {

        const PH = PartyHud.prototype;
        const _origRefreshHud = PH.refreshHud;
        const wrappedRefreshHud = function() {
            const r = _origRefreshHud.apply(this, arguments);
            const a = this._actor;
            if (a) {
                if (this._hp) { this._hp[0] = a.hp; this._hp[1] = a.mhp; }
                else { this._hp = [a.hp, a.mhp]; }
                if (this._mp) { this._mp[0] = a.mp; this._mp[1] = a.mmp; }
                else { this._mp = [a.mp, a.mmp]; }
                if (this._tp) { this._tp[0] = a.tp; }
                else { this._tp = [a.tp]; }
                this._lv = a.level;
                this._actorId = a._actorId;
            }
            return r;
        };
        wrappedRefreshHud._pmzFixed = true;
        PH.refreshHud = wrappedRefreshHud;

        if (typeof PH.needRefreshHud === "function" && !PH.needRefreshHud._pmzFixed) {
            const _origNeedRefresh = PH.needRefreshHud;
            const wrappedNeedRefresh = function() {
                if (_origNeedRefresh.call(this)) return true;
                if (this._actor && this._tp && this._tp[0] !== this._actor.tp) return true;
                return false;
            };
            wrappedNeedRefresh._pmzFixed = true;
            PH.needRefreshHud = wrappedNeedRefresh;
        }
    }
        },
    });
