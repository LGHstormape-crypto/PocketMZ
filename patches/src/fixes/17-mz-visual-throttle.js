    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "mz-visual-throttle",
        engines: ["mz"],
        defaultEnabled: true,
        detect: () => !!(window.SoR_MiniMap || hasPlugin("MessageSkip")),
        apply: () => {
    // ---- MZ visual throttle (SoR_MiniMap 15Hz + MessageSkip early exit) ----
    if (String((window.process && process.env && process.env.POCKETMZ_MZ_VISUAL_THROTTLE) || "on").toLowerCase() !== "off") {
        if (window.SoR_MiniMap && SoR_MiniMap.prototype.updateMinimap &&
            !SoR_MiniMap.prototype.updateMinimap._pmzMmThrottle) {
            const _origUpdateMinimap = SoR_MiniMap.prototype.updateMinimap;
            const wrappedMm = function() {
                const mapId = window.$gameMap ? $gameMap.mapId() : 0;
                const reset = !!(window.$gameTemp && $gameTemp.ForceAutoMapReset);
                if (!reset && this._pmzMmMapId === mapId) {
                    if (window.__pmzRenderTick === false) return;
                    const now = performance.now();
                    if (this._pmzMmAt && now - this._pmzMmAt < 66) return;
                    this._pmzMmAt = now;
                } else {
                    this._pmzMmMapId = mapId;
                    this._pmzMmAt = performance.now();
                }
                return _origUpdateMinimap.call(this);
            };
            wrappedMm._pmzMmThrottle = true;
            SoR_MiniMap.prototype.updateMinimap = wrappedMm;
        }

        if (hasPlugin("MessageSkip") && window.Game_Interpreter && Game_Interpreter.prototype.isNeedClearSkip &&
            !Game_Interpreter.prototype.isNeedClearSkip._pmzSkipFast) {
            const _origNeedClear = Game_Interpreter.prototype.isNeedClearSkip;
            const wrappedNeedClear = function() {
                if (this._depth !== 0) return false;
                if (window.$gameMessage && !$gameMessage._skipFlg && !$gameMessage._autoFlg) return false;
                if (window.$gameMap && this !== $gameMap._interpreter && $gameMap.isEventRunning()) return false;
                return _origNeedClear.call(this);
            };
            wrappedNeedClear._pmzSkipFast = true;
            Game_Interpreter.prototype.isNeedClearSkip = wrappedNeedClear;
        }
    }
        },
    });
