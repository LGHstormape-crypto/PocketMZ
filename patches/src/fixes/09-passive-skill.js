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
