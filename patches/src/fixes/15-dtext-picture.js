    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "dtext-picture",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("DTextPicture"),
        apply: () => {
    // ---- DTextPicture (MV & MZ: deterministic key + LRU Bitmap cache + canvas release) ----
    if (String((window.process && process.env && process.env.POCKETMZ_DTEXT_FIX) || "on").toLowerCase() !== "off" &&
        hasPlugin("DTextPicture") &&
        window.Game_Picture && window.Sprite_Picture &&
        Sprite_Picture.prototype.makeDynamicBitmap &&
        !Sprite_Picture.prototype.makeDynamicBitmap._pmzDTextFix) {
        const dtParams = (window.PluginManager && typeof PluginManager.parameters === "function")
            ? PluginManager.parameters("DTextPicture") : null;
        const dtWidthVar = dtParams ? Number(dtParams.widthVariable || 0) : 0;
        const dtHeightVar = dtParams ? Number(dtParams.heightVariable || 0) : 0;
        const dtextKey = (info, renderedText) => "pmz_dt:" + [
            renderedText !== undefined && renderedText !== null ? renderedText : info.value,
            info.size || 0, info.align || 0,
            info.color || "", info.font || "", info.windowFrame ? 1 : 0,
            info.lineHeight || 0, info.gradationLeft || 0, info.gradationRight || 0,
            info.pictureWidth || 0, info.pictureHeight || 0, info.vertical ? 1 : 0
        ].join("\x1f");
        const hasCanvas = b => !!(b && ((b.__canvas && b.__canvas.width > 0) || (b._canvas && b._canvas.width > 0)));
        const releaseBmp = b => {
            if (!b || b._url || (!b.__canvas && !b._canvas)) return;
            try {
                if (typeof b.destroy === "function") {
                    b.destroy();
                } else {
                    if (b.__baseTexture) { b.__baseTexture.destroy(); b.__baseTexture = null; }
                    if (b.__canvas) {
                        b.__canvas.width = 0; b.__canvas.height = 0;
                        b.__canvas = null; b.__context = null;
                    }
                }
            } catch (e) {}
        };
        const sceneUsesBmp = (sc, bmp) => {
            const pc = sc && sc._spriteset && sc._spriteset._pictureContainer;
            const ch = pc && pc.children;
            if (!ch) return false;
            for (let i = 0; i < ch.length; i++) {
                if (ch[i] && ch[i].bitmap === bmp) return true;
            }
            return false;
        };
        const isBmpInUse = bmp => {
            try {
                const sm = window.SceneManager;
                if (!sm) return false;
                if (sceneUsesBmp(sm._scene, bmp)) return true;
                if (Array.isArray(sm._stack)) {
                    for (let i = 0; i < sm._stack.length; i++) {
                        if (sceneUsesBmp(sm._stack[i], bmp)) return true;
                    }
                }
            } catch (e) {}
            return false;
        };

        const HAS_ESCAPE = /\\|\x1b/;
        const resolveRenderedDText = (pic, info) => {
            if (pic && typeof pic.getDText === "function") {
                try {
                    const t = pic.getDText();
                    if (t !== undefined && t !== null) return { text: String(t), dynamic: false };
                } catch (_) {}
            }
            if (pic && typeof pic._dTextValue === "string") {
                return { text: pic._dTextValue, dynamic: false };
            }
            const raw = info && info.value !== undefined && info.value !== null ? String(info.value) : "";
            if (!HAS_ESCAPE.test(raw)) return { text: raw, dynamic: false };
            try {
                let hw = window.SceneManager && typeof SceneManager.getHiddenWindow === "function"
                    ? SceneManager.getHiddenWindow() : null;
                if (!hw && window.Window_Base && Window_Base.prototype && typeof Window_Base.prototype.convertEscapeCharacters === "function") {
                    hw = Window_Base.prototype;
                }
                if (hw && typeof hw.convertEscapeCharacters === "function") {
                    const expanded = String(hw.convertEscapeCharacters(raw));
                    if (expanded !== raw || !/\\(?:[VNPG]\[\d+\]|G)/i.test(expanded)) {
                        return { text: expanded, dynamic: false };
                    }
                }
            } catch (_) {}
            return { text: raw, dynamic: true };
        };

        const _gpShow = Game_Picture.prototype.show;
        Game_Picture.prototype.show = function() {
            const r = _gpShow.apply(this, arguments);
            if (this.dTextInfo) {
                const res = resolveRenderedDText(this, this.dTextInfo);
                if (!res.dynamic) this._name = dtextKey(this.dTextInfo, res.text);
            }
            return r;
        };
        if (Game_Picture.prototype.updateDTextVariable) {
            const _gpUpdDt = Game_Picture.prototype.updateDTextVariable;
            Game_Picture.prototype.updateDTextVariable = function() {
                const r = _gpUpdDt.apply(this, arguments);
                if (this.dTextInfo) {
                    const res = resolveRenderedDText(this, this.dTextInfo);
                    if (!res.dynamic) this._name = dtextKey(this.dTextInfo, res.text);
                }
                return r;
            };
        }
        if (Game_Picture.prototype.updateDText) {
            const _gpUpdDtMz = Game_Picture.prototype.updateDText;
            Game_Picture.prototype.updateDText = function() {
                const r = _gpUpdDtMz.apply(this, arguments);
                if (this.dTextInfo) {
                    const res = resolveRenderedDText(this, this.dTextInfo);
                    if (!res.dynamic) this._name = dtextKey(this.dTextInfo, res.text);
                }
                return r;
            };
        }

        const MAX_CACHE = 24;
        const cache = new Map();
        const _makeDyn = Sprite_Picture.prototype.makeDynamicBitmap;
        const wrappedMakeDyn = function() {
            const old = this.bitmap;
            if (old && old._pmzDText && !old._pmzDTextCached) releaseBmp(old);
            const info = this.dTextInfo;
            if (!info) return _makeDyn.apply(this, arguments);
            const pic = typeof this.picture === "function" ? this.picture() : null;
            const res = resolveRenderedDText(pic, info);
            if (res.dynamic) {
                const r = _makeDyn.apply(this, arguments);
                if (hasCanvas(this.bitmap)) {
                    this.bitmap._pmzDText = true;
                    this.bitmap._pmzDTextCached = false;
                }
                return r;
            }
            const key = dtextKey(info, res.text);
            const cached = cache.get(key);
            if (cached && hasCanvas(cached)) {
                cache.delete(key);
                cache.set(key, cached);
                this.bitmap = cached;
                if (dtWidthVar && window.$gameVariables) $gameVariables.setValue(dtWidthVar, cached.width);
                if (dtHeightVar && window.$gameVariables) $gameVariables.setValue(dtHeightVar, cached.height);
                if (typeof this.setColorTone === "function") this.setColorTone([0, 0, 0, 0]);
                else this._colorTone = [0, 0, 0, 0];
                if (this._frameWindow && this.removeFrameWindow) this.removeFrameWindow();
                if (info.windowFrame && this.makeFrameWindow) {
                    const hasHidden = !!(window.SceneManager && typeof SceneManager.getHiddenWindow === "function");
                    if (hasHidden) {
                        this.hiddenWindow = SceneManager.getHiddenWindow();
                        if (this.hiddenWindow && typeof this.hiddenWindow.resetFontSettings === "function") {
                            this.hiddenWindow.resetFontSettings(info);
                        }
                    }
                    const scaleX = pic ? pic.scaleX() / 100 : 1;
                    const scaleY = pic ? pic.scaleY() / 100 : 1;
                    this.makeFrameWindow(cached.width * scaleX, cached.height * scaleY);
                    if (hasHidden) this.hiddenWindow = null;
                }
                return;
            }
            if (cached) cache.delete(key);
            const r = _makeDyn.apply(this, arguments);
            if (hasCanvas(this.bitmap)) {
                this.bitmap._pmzDText = true;
                this.bitmap._pmzDTextCached = true;
                cache.set(key, this.bitmap);
                while (cache.size > MAX_CACHE) {
                    const firstKey = cache.keys().next().value;
                    const evicted = cache.get(firstKey);
                    cache.delete(firstKey);
                    if (evicted) {
                        evicted._pmzDTextCached = false;
                        if (!isBmpInUse(evicted)) releaseBmp(evicted);
                    }
                }
            }
            return r;
        };
        wrappedMakeDyn._pmzDTextFix = true;
        Sprite_Picture.prototype.makeDynamicBitmap = wrappedMakeDyn;

        if (window.Scene_Base && Scene_Base.prototype.terminate) {
            const _sbTermDt = Scene_Base.prototype.terminate;
            Scene_Base.prototype.terminate = function() {
                const r = _sbTermDt.apply(this, arguments);
                for (const [k, bmp] of Array.from(cache.entries())) {
                    if (!bmp) { cache.delete(k); continue; }
                    if (isBmpInUse(bmp)) continue;
                    bmp._pmzDTextCached = false;
                    releaseBmp(bmp);
                    cache.delete(k);
                }
                return r;
            };
        }
    }
        },
    });
