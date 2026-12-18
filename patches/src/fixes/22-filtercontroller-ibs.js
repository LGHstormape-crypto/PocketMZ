    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "filtercontroller-ibs",
        engines: ["mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("FilterControllerMZ") || hasPlugin("InterventionBattleSystem"),
        apply: () => {
    // ---- FilterControllerMZ: restore Tilemap.Layer batch render when unfiltered + empty updateTKMfilters early exit ----
    if (String((window.process && process.env && process.env.POCKETMZ_FILTER_CTRL_OPT) || "on").toLowerCase() !== "off" &&
        hasPlugin("FilterControllerMZ")) {
        if (window.Tilemap && Tilemap.Layer && Tilemap.Layer.prototype &&
            typeof Tilemap.Layer.prototype._render === "function" &&
            typeof Tilemap.Layer.prototype.render === "function" &&
            !Tilemap.Layer.prototype.render._pmzLayerRenderOpt) {
            const _fcLayerRender = Tilemap.Layer.prototype.render;
            const wrappedLayerRender = function(renderer) {
                if (!this.visible || this.worldAlpha <= 0 || !this.renderable) return;
                if ((!this.filters || this.filters.length === 0) &&
                    !this._mask &&
                    (!this.children || this.children.length === 0) &&
                    typeof this._render === "function") {
                    return this._render(renderer);
                }
                return _fcLayerRender.call(this, renderer);
            };
            wrappedLayerRender._pmzLayerRenderOpt = true;
            Tilemap.Layer.prototype.render = wrappedLayerRender;
        }

        const wrapEmptyTkmFilters = proto => {
            if (!proto || typeof proto.updateTKMfilters !== "function" || proto.updateTKMfilters._pmzTkmEmptySkip) return;
            const _origUpdTkm = proto.updateTKMfilters;
            const wrappedUpdTkm = function() {
                const sceneArr = this._TKMFilters;
                const mapArr = window.$gameMap && $gameMap._filterConArr;
                if ((!sceneArr || sceneArr.length === 0) && (!mapArr || mapArr.length === 0)) {
                    return;
                }
                return _origUpdTkm.apply(this, arguments);
            };
            wrappedUpdTkm._pmzTkmEmptySkip = true;
            proto.updateTKMfilters = wrappedUpdTkm;
        };
        if (window.Scene_Map) wrapEmptyTkmFilters(Scene_Map.prototype);
        if (window.Scene_Battle) wrapEmptyTkmFilters(Scene_Battle.prototype);
    }

    // ---- InterventionBattleSystem: dirty-checked redraw for Sprite_CmdGauge & Window_CmdHeader ----
    if (String((window.process && process.env && process.env.POCKETMZ_IBS_DIRTY_OPT) || "on").toLowerCase() !== "off" &&
        hasPlugin("InterventionBattleSystem") &&
        window.Scene_Battle && Scene_Battle.prototype &&
        typeof Scene_Battle.prototype.create === "function" &&
        !Scene_Battle.prototype.create._pmzIbsDirty) {
        const patchCmdGaugeProto = proto => {
            if (!proto || typeof proto.update !== "function" || typeof proto._redraw !== "function") return;
            if (!proto.update._pmzIbsGaugeUpd) {
                const _origUpd = proto.update;
                const wrappedUpd = function() {
                    this._pmzInIbsGaugeUpd = true;
                    try {
                        return _origUpd.apply(this, arguments);
                    } finally {
                        this._pmzInIbsGaugeUpd = false;
                    }
                };
                wrappedUpd._pmzIbsGaugeUpd = true;
                proto.update = wrappedUpd;
            }
            if (!proto._redraw._pmzIbsGaugeRedraw) {
                const _origRedraw = proto._redraw;
                const wrappedRedraw = function() {
                    const bm = window.BattleManager;
                    const val = (bm && bm._cmdGauge) || 0;
                    const act = bm && bm._cmdActive ? 1 : 0;
                    if (this._pmzInIbsGaugeUpd &&
                        this._pmzIbsGaugeBmp === this.bitmap &&
                        this._pmzIbsGaugeVal === val &&
                        this._pmzIbsGaugeAct === act) {
                        return;
                    }
                    const r = _origRedraw.apply(this, arguments);
                    this._pmzIbsGaugeBmp = this.bitmap;
                    this._pmzIbsGaugeVal = val;
                    this._pmzIbsGaugeAct = act;
                    return r;
                };
                wrappedRedraw._pmzIbsGaugeRedraw = true;
                proto._redraw = wrappedRedraw;
            }
        };

        const patchCmdHeaderProto = proto => {
            if (!proto || typeof proto.update !== "function" || typeof proto.refresh !== "function") return;
            if (!proto.update._pmzIbsHdrUpd) {
                const _origUpd = proto.update;
                const wrappedUpd = function() {
                    this._pmzInIbsHdrUpd = true;
                    try {
                        return _origUpd.apply(this, arguments);
                    } finally {
                        this._pmzInIbsHdrUpd = false;
                    }
                };
                wrappedUpd._pmzIbsHdrUpd = true;
                proto.update = wrappedUpd;
            }
            if (!proto.refresh._pmzIbsHdrRef) {
                const _origRef = proto.refresh;
                const wrappedRef = function() {
                    const bm = window.BattleManager;
                    const val = (bm && bm._cmdGauge) || 0;
                    if (this._pmzInIbsHdrUpd &&
                        this._pmzIbsHdrCnt === this.contents &&
                        this._pmzIbsHdrVal === val) {
                        return;
                    }
                    const r = _origRef.apply(this, arguments);
                    this._pmzIbsHdrCnt = this.contents;
                    this._pmzIbsHdrVal = val;
                    return r;
                };
                wrappedRef._pmzIbsHdrRef = true;
                proto.refresh = wrappedRef;
            }
        };

        if (window.Sprite_CmdGauge && Sprite_CmdGauge.prototype) patchCmdGaugeProto(Sprite_CmdGauge.prototype);
        if (window.Window_CmdHeader && Window_CmdHeader.prototype) patchCmdHeaderProto(Window_CmdHeader.prototype);

        const _origSbCreate = Scene_Battle.prototype.create;
        const wrappedSbCreate = function() {
            const r = _origSbCreate.apply(this, arguments);
            if (this._cmdGaugeSprite) patchCmdGaugeProto(Object.getPrototypeOf(this._cmdGaugeSprite));
            if (this._cmdHeader) patchCmdHeaderProto(Object.getPrototypeOf(this._cmdHeader));
            return r;
        };
        wrappedSbCreate._pmzIbsDirty = true;
        Scene_Battle.prototype.create = wrappedSbCreate;
    }
        },
    });
