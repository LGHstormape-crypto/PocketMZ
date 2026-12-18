    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "battle-gauge-opt",
        engines: ["mz"],
        defaultEnabled: true,
        detect: () => !!(window.Sprite_Gauge && Sprite_Gauge.prototype.redraw),
        apply: () => {
    // ---- Battle Gauge & LL_ExGaugeDrawing optimization (de-eval + offscreen text layer + time pixel dirty check) ----
    // POCKETMZ_GAUGE_OPT=off disables.
    if (String((window.process && process.env && process.env.POCKETMZ_GAUGE_OPT) || "on").toLowerCase() !== "off" &&
        window.Sprite_Gauge && Sprite_Gauge.prototype &&
        typeof Sprite_Gauge.prototype.redraw === "function" &&
        !Sprite_Gauge.prototype.redraw._pmzGaugeOpt) {

        const SG = Sprite_Gauge.prototype;

        const isStaticBoolStr = val => {
            if (typeof val === "boolean") return true;
            if (val === undefined || val === null || val === "") return true;
            const s = String(val).trim().toLowerCase();
            return s === "true" || s === "false" || s === "1" || s === "0";
        };

        const parseBoolVal = (val, defVal) => {
            if (typeof val === "boolean") return val;
            if (val === undefined || val === null || val === "") return defVal;
            const s = String(val).trim().toLowerCase();
            if (s === "true" || s === "1") return true;
            if (s === "false" || s === "0") return false;
            try { return Boolean(eval(val)); } catch (_) { return defVal; }
        };

        // ---- 1. LL_ExGaugeDrawing static parameter pre-parsing (zero per-frame eval) ----
        let llTypeHidden = null;
        if (hasPlugin("LL_ExGaugeDrawing") && window.PluginManager && typeof PluginManager.parameters === "function") {
            const llParams = PluginManager.parameters("LL_ExGaugeDrawing") || {};
            const parseJsonSetting = (raw, fallback) => {
                if (raw && typeof raw === "object") return raw;
                if (typeof raw === "string" && raw) {
                    try {
                        const parsed = JSON.parse(raw);
                        if (parsed && typeof parsed === "object") return parsed;
                    } catch (_) {}
                }
                return fallback;
            };
            const normalizeSetting = (obj, defMaxVal) => {
                const rawHidden = obj.gaugeHidden !== undefined ? obj.gaugeHidden : "false";
                const rawMax = obj.maxValueEnable !== undefined ? obj.maxValueEnable : (defMaxVal ? "true" : "false");
                const hiddenStatic = isStaticBoolStr(rawHidden);
                const maxStatic = isStaticBoolStr(rawMax);
                return {
                    color1: String(obj.gaugeColor1 || "#fff"),
                    color2: String(obj.gaugeColor2 || "#fff"),
                    alertColor1: String(obj.gaugeAlertColor1 || "#ff2020"),
                    alertColor2: String(obj.gaugeAlertColor2 || "#ff784c"),
                    lowRate: (Number(obj.lowPercentage) || 0) / 100,
                    lowAlert: String(obj.lowAlert || "none"),
                    gaugeX: Number(obj.gaugeX) || 0,
                    gaugeHidden: hiddenStatic ? parseBoolVal(rawHidden, false) : false,
                    gaugeHiddenRaw: hiddenStatic ? null : rawHidden,
                    maxValueEnable: maxStatic ? parseBoolVal(rawMax || "true", true) : true,
                    maxValueEnableRaw: maxStatic ? null : rawMax,
                };
            };

            const solidGradation = parseBoolVal(llParams.solidGradation, true);
            const valueAdjustY = Number(llParams.valueAdjustY || 0);
            const maxValueWidth = Number(llParams.maxValueWidth || 32);
            const maxValueAdjustY = Number(llParams.maxValueAdjustY || 2);
            const maxValueFontSize = Number(llParams.maxValueFontSize || -14);

            const defHp = { gaugeColor1: "#ff784c", gaugeColor2: "#ffffa0", lowPercentage: "25", gaugeAlertColor1: "#ff2020", gaugeAlertColor2: "#ff784c", lowAlert: "battle", maxValueEnable: "true", gaugeX: "24", gaugeHidden: "false" };
            const defMp = { gaugeColor1: "#4080c0", gaugeColor2: "#99ccff", lowPercentage: "25", gaugeAlertColor1: "#ff2020", gaugeAlertColor2: "#ff784c", lowAlert: "none", maxValueEnable: "true", gaugeX: "24", gaugeHidden: "false" };
            const defTp = { gaugeColor1: "#00a040", gaugeColor2: "#80ff80", lowPercentage: "0", gaugeAlertColor1: "#ff2020", gaugeAlertColor2: "#ff784c", lowAlert: "none", maxValueEnable: "false", gaugeX: "24", gaugeHidden: "false" };
            const defTime = { gaugeColor1: "#a060e0", gaugeColor2: "#ccc0ff", lowPercentage: "0", gaugeAlertColor1: "#ff2020", gaugeAlertColor2: "#ff784c", lowAlert: "none", maxValueEnable: "false", gaugeX: "0", gaugeHidden: "false" };
            const defNorm = { gaugeColor1: "#fff", gaugeColor2: "#fff", lowPercentage: "0", gaugeAlertColor1: "#ff2020", gaugeAlertColor2: "#ff784c", lowAlert: "none", maxValueEnable: "false", gaugeX: "0", gaugeHidden: "false" };

            const cfgHp = normalizeSetting(parseJsonSetting(llParams.hpGauge, defHp), true);
            const cfgMp = normalizeSetting(parseJsonSetting(llParams.mpGauge, defMp), true);
            const cfgTp = normalizeSetting(parseJsonSetting(llParams.tpGauge, defTp), false);
            const cfgTime = normalizeSetting(parseJsonSetting(llParams.timeGauge, defTime), false);
            const cfgNorm = normalizeSetting(defNorm, false);

            const getCfgByType = statusType => {
                switch (statusType) {
                    case "hp": return cfgHp;
                    case "mp": return cfgMp;
                    case "tp": return cfgTp;
                    case "time": return cfgTime;
                    default: return cfgNorm;
                }
            };

            const isCfgHidden = cfg => {
                if (cfg.gaugeHiddenRaw === null) return cfg.gaugeHidden;
                try { return Boolean(eval(cfg.gaugeHiddenRaw)); } catch (_) { return false; }
            };

            llTypeHidden = statusType => {
                if (statusType !== "hp" && statusType !== "mp" && statusType !== "tp" && statusType !== "time") {
                    return false;
                }
                return isCfgHidden(getCfgByType(statusType));
            };

            const rawSettingsCache = new WeakMap();
            const getRawMeta = raw => {
                if (!raw || typeof raw !== "object") return cfgNorm;
                let meta = rawSettingsCache.get(raw);
                if (!meta) {
                    meta = normalizeSetting(raw, true);
                    rawSettingsCache.set(raw, meta);
                }
                return meta;
            };

            const isBlendZero = sprite => {
                const bc = sprite._blendColor;
                return bc && bc[0] === 0 && bc[1] === 0 && bc[2] === 0 && bc[3] === 0;
            };

            if (!SG.gaugeX._pmzLlOpt) {
                const fn = function() { return getCfgByType(this._statusType).gaugeX; };
                fn._pmzLlOpt = true;
                SG.gaugeX = fn;
            }
            if (!SG.gaugeColor1._pmzLlOpt) {
                const fn = function() {
                    const cfg = getCfgByType(this._statusType);
                    return this.gaugeRate() < cfg.lowRate ? cfg.alertColor1 : cfg.color1;
                };
                fn._pmzLlOpt = true;
                SG.gaugeColor1 = fn;
            }
            if (!SG.gaugeColor2._pmzLlOpt) {
                const fn = function() {
                    const cfg = getCfgByType(this._statusType);
                    return this.gaugeRate() < cfg.lowRate ? cfg.alertColor2 : cfg.color2;
                };
                fn._pmzLlOpt = true;
                SG.gaugeColor2 = fn;
            }
            if (!SG.drawGaugeRect._pmzLlOpt) {
                const fn = function(x, y, width, height) {
                    const st = this._statusType;
                    if (st === "hp" || st === "mp" || st === "tp" || st === "time") {
                        if (isCfgHidden(getCfgByType(st))) return;
                    }
                    const rate = this.gaugeRate();
                    const fillW = Math.floor((width - 2) * rate);
                    const fillH = height - 2;
                    const color0 = this.gaugeOutlineColor();
                    const color0b = this.gaugeBackColor();
                    const color1 = this.gaugeColor1();
                    const color2 = this.gaugeColor2();
                    this.bitmap.fillRect(x, y, width, height, color0);
                    this.bitmap.fillRect(x + 1, y + 1, width - 2, height - 2, color0b);
                    this.bitmap.gradientFillRect(x + 1, y + 1, fillW, fillH, color1, color2, false);
                    if (solidGradation) {
                        this.bitmap.gradientFillRect(x + 1, y + 1, fillW, fillH / 3, "rgba(255, 255, 255, 0.1)", "rgba(255, 255, 255, 0.7)", true);
                        this.bitmap.gradientFillRect(x + 1, y + fillH / 3 + 1, fillW, fillH / 2, "rgba(0, 0, 0, 0.2)", "rgba(0, 0, 0, 0)", true);
                    }
                };
                fn._pmzLlOpt = true;
                SG.drawGaugeRect = fn;
            }
            if (typeof SG.updateLowAlert === "function" && !SG.updateLowAlert._pmzLlOpt) {
                const fn = function(gaugeSettings) {
                    const meta = getRawMeta(gaugeSettings);
                    const mode = meta.lowAlert;
                    if (mode === "none") return;
                    if (mode === "always" || (mode === "battle" && window.$gameParty && $gameParty.inBattle())) {
                        if (this._battler && !this._battler.isDead() && this.gaugeRate() < meta.lowRate) {
                            if (this._flashingCount % 30 < 15) {
                                this.setBlendColor([255, 92, 92, 92]);
                            } else if (!isBlendZero(this)) {
                                this.setBlendColor([0, 0, 0, 0]);
                            }
                        } else if (!isBlendZero(this)) {
                            this.setBlendColor([0, 0, 0, 0]);
                        }
                    }
                };
                fn._pmzLlOpt = true;
                SG.updateLowAlert = fn;
            }
            if (typeof SG.updateFlashing === "function" && !SG.updateFlashing._pmzLlOpt) {
                const fn = function() {
                    this._flashingCount++;
                    if (this._statusType === "time") {
                        if (this._battler && this._battler.isInputting()) {
                            if (this._flashingCount % 30 < 15) {
                                this.setBlendColor(this.flashingColor1());
                            } else {
                                this.setBlendColor(this.flashingColor2());
                            }
                            return;
                        } else if (!isBlendZero(this)) {
                            this.setBlendColor([0, 0, 0, 0]);
                        }
                    }
                    this.updateLowAlert(getCfgByType(this._statusType));
                };
                fn._pmzLlOpt = true;
                SG.updateFlashing = fn;
            }
            if (typeof SG.drawValueWithMax === "function" && !SG.drawValueWithMax._pmzLlOpt) {
                const fn = function(gaugeSettings) {
                    const meta = getRawMeta(gaugeSettings);
                    const currentValue = this.currentValue();
                    const maxValue = this.currentMaxValue();
                    const width = this.bitmapWidth();
                    const height = this.textHeight();
                    this.setupValueFont();
                    const maxEn = meta.maxValueEnableRaw === null
                        ? meta.maxValueEnable
                        : parseBoolVal(meta.maxValueEnableRaw, true);
                    if (maxEn) {
                        this.bitmap.drawText(currentValue + "/", maxValueWidth * -1, valueAdjustY, width, height, "right");
                        this.bitmap.fontSize = $gameSystem.mainFontSize() + maxValueFontSize;
                        this.bitmap.drawText(maxValue, 0, maxValueAdjustY, width, height, "right");
                        this.bitmap.fontSize = this.valueFontSize();
                    } else {
                        this.bitmap.drawText(currentValue, 0, valueAdjustY, width, height, "right");
                    }
                };
                fn._pmzLlOpt = true;
                SG.drawValueWithMax = fn;
            }
        }

        // ---- 2 & 3. Text layer offscreen cache, measureLabelWidth cache, time subpixel dirty check & single upload ----
        const mnkrHideGauge = hasPlugin("MNKR_HideParamMZ") &&
            window.PluginManager && typeof PluginManager.parameters === "function" &&
            PluginManager.parameters("MNKR_HideParamMZ").gauge !== "true";

        // Cache measureLabelWidth when bitmapWidth()/gaugeX() relies on stock MZ measurement
        if (typeof SG.measureLabelWidth === "function" && !SG.measureLabelWidth._pmzGaugeMeasureCache) {
            const _origMeasureLabelWidth = SG.measureLabelWidth;
            let _mlwKey = "";
            let _mlwVal = 0;
            const wrappedMeasure = function() {
                const tm = window.TextManager;
                const bmp = this.bitmap;
                if (!tm || !bmp || typeof bmp.measureTextWidth !== "function") {
                    return _origMeasureLabelWidth.apply(this, arguments);
                }
                const face = this.labelFontFace();
                const size = this.labelFontSize();
                const outW = this.labelOutlineWidth();
                const s1 = tm.hpA || "";
                const s2 = tm.mpA || "";
                const s3 = tm.tpA || "";
                const key = face + "|" + size + "|" + outW + "|" + s1 + "|" + s2 + "|" + s3;
                if (key === _mlwKey) return _mlwVal;
                const val = _origMeasureLabelWidth.apply(this, arguments);
                _mlwKey = key;
                _mlwVal = val;
                return val;
            };
            wrappedMeasure._pmzGaugeMeasureCache = true;
            SG.measureLabelWidth = wrappedMeasure;
        }

        const createOffscreenTextBitmap = (w, h) => {
            const doc = window.document;
            if (!doc || typeof doc.createElement !== "function" || !window.Bitmap || !Bitmap.prototype) return null;
            const cv = doc.createElement("canvas");
            if (!cv || typeof cv.getContext !== "function") return null;
            const ctx = cv.getContext("2d");
            if (!ctx) return null;
            cv.width = w;
            cv.height = h;
            const bmp = Object.create(Bitmap.prototype);
            bmp._canvas = cv;
            bmp._context = ctx;
            bmp._image = null;
            bmp._url = "";
            bmp._paintOpacity = 255;
            bmp._smooth = false;
            bmp._loadingState = "none";
            bmp._loadListeners = [];
            bmp._baseTexture = { update() {}, destroy() {} };
            bmp.fontFace = "sans-serif";
            bmp.fontSize = 16;
            bmp.fontBold = false;
            bmp.fontItalic = false;
            bmp.textColor = "#ffffff";
            bmp.outlineColor = "rgba(0, 0, 0, 0.5)";
            bmp.outlineWidth = 3;
            return bmp;
        };

        const releaseTextLayer = sprite => {
            if (!sprite) return;
            const tb = sprite._pmzGaugeTextBmp;
            if (tb) {
                const cv = tb._canvas;
                if (cv) {
                    cv.width = 0;
                    cv.height = 0;
                }
                tb._canvas = null;
                tb._context = null;
                tb._baseTexture = null;
                sprite._pmzGaugeTextBmp = null;
            }
            sprite._pmzGaugeTextKey = null;
            sprite._pmzTimeBmp = null;
            sprite._pmzTimeKey = null;
        };

        const permShowEnemyHp = new WeakSet();
        const getEnemyMaskState = sprite => {
            if (typeof sprite.drawMaskValue !== "function") return "";
            const tor = window.Torigoya && Torigoya.EnemyHpBar && Torigoya.EnemyHpBar.parameter;
            const drawLbl = tor ? (tor.customizeDrawLabel ? 1 : 0) : 1;
            const maskStr = tor ? String(tor.customizeMaskHpValue || "") : "";
            const battler = sprite._battler;
            if (!battler) return drawLbl + "|1|" + maskStr + "|" + (sprite._masked ? 1 : 0);
            if (permShowEnemyHp.has(battler)) return drawLbl + "|1|" + maskStr + "|" + (sprite._masked ? 1 : 0);
            let shown = 1;
            const enemy = typeof battler.enemy === "function" ? battler.enemy() : null;
            const code = enemy && enemy.meta ? (enemy.meta.hpShowCondition || enemy.meta["HP表示条件"] || "") : "";
            if (code) {
                const a = battler;
                const clean = String(code).trim().replace(/&lt;/g, "<").replace(/&gt;/g, ">");
                shown = 0;
                try {
                    if (eval(clean)) {
                        shown = 1;
                        if (enemy.meta.hpShowPermanently || enemy.meta["HP表示状態継続"]) {
                            permShowEnemyHp.add(a);
                        }
                    }
                } catch (_) {
                    shown = 0;
                }
            } else if (typeof sprite.isShowHpValue === "function") {
                try { shown = sprite.isShowHpValue() ? 1 : 0; } catch (_) {}
            } else if (sprite._masked !== undefined) {
                shown = sprite._masked ? 0 : 1;
            }
            return drawLbl + "|" + shown + "|" + maskStr;
        };

        if (typeof SG.setup === "function" && !SG.setup._pmzGaugeSetupReset) {
            const _origSetup = SG.setup;
            const wrappedSetup = function() {
                this._pmzTimeBmp = null;
                this._pmzTimeKey = null;
                this._pmzGaugeTextKey = null;
                return _origSetup.apply(this, arguments);
            };
            wrappedSetup._pmzGaugeSetupReset = true;
            SG.setup = wrappedSetup;
        }

        if (typeof SG.destroy === "function" && !SG.destroy._pmzGaugeDestroy) {
            const _origDestroy = SG.destroy;
            const wrappedDestroy = function() {
                releaseTextLayer(this);
                return _origDestroy.apply(this, arguments);
            };
            wrappedDestroy._pmzGaugeDestroy = true;
            SG.destroy = wrappedDestroy;
        }

        const _origRedraw = SG.redraw;
        const wrappedRedraw = function() {
            if (mnkrHideGauge) return;
            const mainBmp = this.bitmap;
            if (!mainBmp) return _origRedraw.apply(this, arguments);
            const bw = mainBmp.width | 0;
            const bh = mainBmp.height | 0;
            if (bw <= 0 || bh <= 0) return _origRedraw.apply(this, arguments);

            const statusType = this._statusType;
            const currentValue = this.currentValue();

            // ③ TPB "time" gauge subpixel dirty check + single baseTexture.update()
            if (statusType === "time") {
                let timeKey;
                if (isNaN(currentValue)) {
                    timeKey = "nan|" + bw + "x" + bh;
                } else if (llTypeHidden && llTypeHidden("time")) {
                    timeKey = "hid|" + bw + "x" + bh;
                } else {
                    const gx = this.gaugeX();
                    const gh = this.gaugeHeight();
                    const gw = this.bitmapWidth() - gx;
                    const gy = this.textHeight() - gh;
                    const fillW = Math.floor((gw - 2) * this.gaugeRate());
                    const c0 = typeof this.gaugeOutlineColor === "function" ? this.gaugeOutlineColor() : "";
                    const c0b = this.gaugeBackColor();
                    const c1 = this.gaugeColor1();
                    const c2 = this.gaugeColor2();
                    timeKey = "1|" + bw + "x" + bh + "|" + gx + "," + gy + "," + gw + "," + gh + "|" +
                        fillW + "|" + c0 + "|" + c0b + "|" + c1 + "|" + c2;
                }
                if (this._pmzTimeBmp === mainBmp && this._pmzTimeKey === timeKey) {
                    return;
                }
                const bt = mainBmp._baseTexture || mainBmp.baseTexture;
                let origBtUpdate = null;
                let hadOwnBtUpdate = false;
                if (bt && typeof bt.update === "function") {
                    hadOwnBtUpdate = Object.prototype.hasOwnProperty.call(bt, "update");
                    origBtUpdate = bt.update;
                    bt.update = function() {};
                }
                try {
                    _origRedraw.apply(this, arguments);
                } finally {
                    if (bt && origBtUpdate) {
                        if (hadOwnBtUpdate) bt.update = origBtUpdate;
                        else delete bt.update;
                        origBtUpdate.call(bt);
                    }
                }
                this._pmzTimeBmp = mainBmp;
                this._pmzTimeKey = timeKey;
                return;
            }

            // ② HP/MP/TP offscreen text layer cache + single baseTexture.update()
            if (!mainBmp.context || typeof mainBmp.clearRect !== "function" ||
                typeof mainBmp.context.drawImage !== "function") {
                return _origRedraw.apply(this, arguments);
            }

            this._pmzTimeBmp = null;
            this._pmzTimeKey = null;

            if (isNaN(currentValue)) {
                mainBmp.clear();
                return;
            }

            let textBmp = this._pmzGaugeTextBmp;
            if (!textBmp || !textBmp._canvas || !textBmp._context) {
                textBmp = createOffscreenTextBitmap(bw, bh);
                if (!textBmp) return _origRedraw.apply(this, arguments);
                this._pmzGaugeTextBmp = textBmp;
                this._pmzGaugeTextKey = null;
            } else if (textBmp._canvas.width !== bw || textBmp._canvas.height !== bh) {
                textBmp._canvas.width = bw;
                textBmp._canvas.height = bh;
                this._pmzGaugeTextKey = null;
            }
            if (typeof textBmp.drawText !== "function") {
                return _origRedraw.apply(this, arguments);
            }
            textBmp._isMessageShadow = mainBmp._isMessageShadow;

            const valid = this.isValid();
            const label = this.label();
            const maxVal = this.currentMaxValue();
            const lFace = this.labelFontFace();
            const lSize = this.labelFontSize();
            const lCol = this.labelColor();
            const lOutCol = this.labelOutlineColor();
            const lOutW = this.labelOutlineWidth();
            const lOp = typeof this.labelOpacity === "function" ? this.labelOpacity() : 255;
            const vFace = valid ? this.valueFontFace() : "";
            const vSize = valid ? this.valueFontSize() : 0;
            const vCol = valid ? this.valueColor() : "";
            const vOutCol = valid ? this.valueOutlineColor() : "";
            const vOutW = valid ? this.valueOutlineWidth() : 0;
            const msgShadow = mainBmp._isMessageShadow ? 1 : 0;
            const enemyMask = getEnemyMaskState(this);
            const textKey = statusType + "|" + bw + "x" + bh + "|" + (valid ? 1 : 0) + "|" +
                label + "|" + currentValue + "|" + maxVal + "|" +
                lFace + "|" + lSize + "|" + lCol + "|" + lOutCol + "|" + lOutW + "|" + lOp + "|" +
                vFace + "|" + vSize + "|" + vCol + "|" + vOutCol + "|" + vOutW + "|" +
                msgShadow + "|" + enemyMask;

            if (this._pmzGaugeTextKey !== textKey) {
                textBmp._context.clearRect(0, 0, bw, bh);
                this.bitmap = textBmp;
                try {
                    this.drawLabel();
                    if (valid) {
                        this.drawValue();
                    }
                } finally {
                    this.bitmap = mainBmp;
                }
                this._pmzGaugeTextKey = textKey;
            }

            const bt = mainBmp._baseTexture || mainBmp.baseTexture;
            let origBtUpdate = null;
            let hadOwnBtUpdate = false;
            if (bt && typeof bt.update === "function") {
                hadOwnBtUpdate = Object.prototype.hasOwnProperty.call(bt, "update");
                origBtUpdate = bt.update;
                bt.update = function() {};
            }
            try {
                mainBmp.clear();
                this.drawGauge();
                const mainCtx = mainBmp.context;
                mainCtx.save();
                mainCtx.globalAlpha = 1;
                mainCtx.globalCompositeOperation = "source-over";
                mainCtx.drawImage(textBmp._canvas, 0, 0);
                mainCtx.restore();
            } finally {
                if (bt && origBtUpdate) {
                    if (hadOwnBtUpdate) bt.update = origBtUpdate;
                    else delete bt.update;
                    origBtUpdate.call(bt);
                }
            }
        };
        wrappedRedraw._pmzGaugeOpt = true;
        SG.redraw = wrappedRedraw;
    }
        },
    });
