    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "ll-variable-window",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => ["LL_VariableWindow","LL_VariableWindowMV","LL_VariableWindowMV2","LL_VariableWindowMV3"].some(hasPlugin),
        apply: () => {
    // ---- LL_VariableWindow (MZ) & LL_VariableWindowMV / MV2 / MV3 (MV) ----
    //   1. Avoid 4x full-screen Window bitmaps on Scene_Map init (Rectangle on MZ, w/h on MV)
    //   2. Dirty-check Window_ExVariableWindow.update() -> refresh() to avoid per-frame clear()+drawText()
    if (String((window.process && process.env && process.env.POCKETMZ_LLVAR_FIX) || "on").toLowerCase() !== "off" &&
        (hasPlugin("LL_VariableWindow") || hasPlugin("LL_VariableWindowMV") ||
         hasPlugin("LL_VariableWindowMV2") || hasPlugin("LL_VariableWindowMV3")) &&
        window.Window_Base && Window_Base.prototype.initialize &&
        !Window_Base.prototype.initialize._pmzLlVarFix) {
        const readStr = (fn, def) => {
            try { return typeof fn === "function" ? String(fn()) : def; } catch (e) { return def; }
        };
        const patchVarWindowProto = proto => {
            if (!proto || typeof proto.update !== "function" || typeof proto.refresh !== "function") return;
            if (!proto.update._pmzLlVarUpd) {
                const _origUpd = proto.update;
                const wrappedUpd = function() {
                    this._pmzInVarUpd = true;
                    try {
                        return _origUpd.apply(this, arguments);
                    } finally {
                        this._pmzInVarUpd = false;
                    }
                };
                wrappedUpd._pmzLlVarUpd = true;
                proto.update = wrappedUpd;
            }
            if (!proto.refresh._pmzLlVarRef) {
                const _origRef = proto.refresh;
                const wrappedRef = function() {
                    if (!this._pmzInVarUpd) {
                        this._pmzVarInKey = null;
                        return _origRef.apply(this, arguments);
                    }
                    const vis = this.visible ? 1 : 0;
                    const id = this._windowId;
                    let varId = null;
                    try { varId = typeof this.getVariableId === "function" ? this.getVariableId() : null; } catch (e) { varId = null; }
                    let swId = null;
                    try { swId = typeof this.getSwitchId === "function" ? this.getSwitchId() : null; } catch (e) { swId = null; }
                    const swVal = (swId && window.$gameSwitches && typeof $gameSwitches.value === "function")
                        ? ($gameSwitches.value(swId) ? 1 : 0) : "";
                    const bw = (window.Graphics && Graphics.boxWidth) || 0;
                    const bh = (window.Graphics && Graphics.boxHeight) || 0;
                    let inKey = null;
                    if (!varId) {
                        inKey = "0|" + vis + "|" + id + "|" + swId + ":" + swVal;
                    } else {
                        const varName = (window.$dataSystem && $dataSystem.variables) ? String($dataSystem.variables[varId] || "") : "";
                        if (varName.indexOf("\\") < 0 && varName.indexOf("\x1b") < 0) {
                            let valRaw = "";
                            if (window.$gameVariables && typeof $gameVariables.value === "function") {
                                valRaw = $gameVariables.value(varId);
                            }
                            const valStr = (typeof valRaw === "object" && valRaw !== null) ? "" : String(valRaw);
                            if (typeof valRaw !== "object" || valRaw === null) {
                                const gx = readStr(() => this.getX(), "");
                                const gy = readStr(() => this.getY(), "");
                                const gw = readStr(() => this.windowWidth(), "");
                                const gh = readStr(() => this.windowHeight(), "");
                                const glw = readStr(() => this.labelWidth(), "");
                                inKey = "1|" + vis + "|" + id + "|" + varId + "|" + swId + ":" + swVal + "|" +
                                    varName + "|" + valStr + "|" + gx + "," + gy + "|" + gw + "x" + gh + "|" + glw + "|" + bw + "x" + bh;
                            }
                        }
                    }
                    if (inKey !== null && this._pmzVarInKey === inKey &&
                        this._pmzVarOutX === this.x && this._pmzVarOutY === this.y &&
                        this._pmzVarOutW === this.width && this._pmzVarOutH === this.height &&
                        this._pmzVarContents === this.contents) {
                        return;
                    }
                    const r = _origRef.apply(this, arguments);
                    this._pmzVarInKey = inKey;
                    this._pmzVarOutX = this.x;
                    this._pmzVarOutY = this.y;
                    this._pmzVarOutW = this.width;
                    this._pmzVarOutH = this.height;
                    this._pmzVarContents = this.contents;
                    return r;
                };
                wrappedRef._pmzLlVarRef = true;
                proto.refresh = wrappedRef;
            }
        };

        const _llWbInit = Window_Base.prototype.initialize;
        const wrappedLlWbInit = function() {
            if (this.constructor && this.constructor.name === "Window_ExVariableWindow") {
                patchVarWindowProto(Object.getPrototypeOf(this));
                if (arguments.length >= 1 && arguments[0] && typeof arguments[0] === "object" &&
                    "width" in arguments[0] && "height" in arguments[0]) {
                    const rect = arguments[0];
                    if (window.Graphics && rect.width === Graphics.boxWidth && rect.height === Graphics.boxHeight &&
                        typeof this.fittingHeight === "function") {
                        const fh = this.fittingHeight(1);
                        arguments[0] = typeof window.Rectangle === "function"
                            ? new window.Rectangle(rect.x || 0, rect.y || 0, rect.width, fh)
                            : { x: rect.x || 0, y: rect.y || 0, width: rect.width, height: fh };
                    }
                } else if (arguments.length >= 4 && window.Graphics &&
                    arguments[2] === Graphics.boxWidth && arguments[3] === Graphics.boxHeight &&
                    typeof this.fittingHeight === "function") {
                    arguments[3] = this.fittingHeight(1);
                }
            }
            return _llWbInit.apply(this, arguments);
        };
        wrappedLlWbInit._pmzLlVarFix = true;
        Window_Base.prototype.initialize = wrappedLlWbInit;
    }
        },
    });
