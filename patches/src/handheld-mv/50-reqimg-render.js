    // 15. Game_Interpreter.requestImages deduplication per map/cache generation
    if (String((window.process && process.env && process.env.POCKETMZ_REQIMG_CACHE) || "on").toLowerCase() !== "off" &&
        window.Game_Interpreter && typeof Game_Interpreter.requestImages === "function" &&
        !Game_Interpreter.requestImages._pmzDedup) {
        let reqImgGen = 0;
        const reqSeen = new WeakMap();
        if (window.ImageManager && ImageManager.clear) {
            const _mvClear = ImageManager.clear;
            ImageManager.clear = function() {
                reqImgGen++;
                return _mvClear.apply(this, arguments);
            };
        }
        if (window.Scene_Map && Scene_Map.prototype.create) {
            const _mvMapCreate = Scene_Map.prototype.create;
            Scene_Map.prototype.create = function() {
                reqImgGen++;
                return _mvMapCreate.apply(this, arguments);
            };
        }
        const _origReqImages = Game_Interpreter.requestImages;
        const wrappedReq = function(list, commonList) {
            if (!commonList && Array.isArray(list) && list.length > 0) {
                if (reqSeen.get(list) === reqImgGen) return;
                reqSeen.set(list, reqImgGen);
            }
            return _origReqImages.apply(this, arguments);
        };
        wrappedReq._pmzDedup = true;
        Game_Interpreter.requestImages = wrappedReq;
    }

    // 16. WindowLayer.renderWebGL skip when empty, and direct-render bypass when open windows don't overlap
    if (String((window.process && process.env && process.env.POCKETMZ_WINLAYER_SKIP) || "on").toLowerCase() !== "off" &&
        window.WindowLayer && WindowLayer.prototype.renderWebGL &&
        !WindowLayer.prototype.renderWebGL._pmzSkip) {
        const _wlRender = WindowLayer.prototype.renderWebGL;
        const _wlOpenWins = [];
        const _wlNonWins = [];
        const wrappedWl = function(renderer) {
            if (!this.visible || !this.renderable || this.worldAlpha <= 0 || !this.children || this.children.length === 0) return;
            const ch = this.children;
            _wlOpenWins.length = 0;
            _wlNonWins.length = 0;
            for (let i = 0, n = ch.length; i < n; i++) {
                const c = ch[i];
                if (!c || !c.visible || !c.renderable || c.alpha <= 0) continue;
                if (c._isWindow) {
                    if (c.openness > 0 && c.width > 0 && c.height > 0) _wlOpenWins.push(c);
                } else {
                    _wlNonWins.push(c);
                }
            }
            const nOpen = _wlOpenWins.length, nNon = _wlNonWins.length;
            if (nOpen === 0 && nNon === 0) return;
            const flt = this.filters;
            const defaultVoidOnly = !flt || flt.length === 0 ||
                (flt.length === 1 && (flt[0] === this._voidFilter ||
                    (window.PIXI && PIXI.filters && PIXI.filters.VoidFilter && flt[0] instanceof PIXI.filters.VoidFilter)));
            if (defaultVoidOnly) {
                let overlaps = false;
                for (let i = 0; i < nOpen && !overlaps; i++) {
                    const a = _wlOpenWins[i];
                    for (let j = i + 1; j < nOpen; j++) {
                        const b = _wlOpenWins[j];
                        if (a.x < b.x + b.width && a.x + a.width > b.x &&
                            a.y < b.y + b.height && a.y + a.height > b.y) {
                            overlaps = true;
                            break;
                        }
                    }
                }
                if (!overlaps) {
                    for (let i = 0; i < nOpen; i++) _wlOpenWins[i].renderWebGL(renderer);
                    for (let j = 0; j < nNon; j++) _wlNonWins[j].renderWebGL(renderer);
                    _wlOpenWins.length = 0;
                    _wlNonWins.length = 0;
                    return;
                }
            }
            _wlOpenWins.length = 0;
            _wlNonWins.length = 0;
            return _wlRender.call(this, renderer);
        };
        wrappedWl._pmzSkip = true;
        wrappedWl._pmzDirect = true;
        WindowLayer.prototype.renderWebGL = wrappedWl;
    }

    // 17. Fix PIXI v4 GLFramebuffer.destroy stencil renderbuffer leak + empty filter pool on scene change
    if (window.PIXI && PIXI.glCore && PIXI.glCore.GLFramebuffer && PIXI.glCore.GLFramebuffer.prototype.destroy &&
        !PIXI.glCore.GLFramebuffer.prototype.destroy._pmzStencilFix) {
        const _fbDestroy = PIXI.glCore.GLFramebuffer.prototype.destroy;
        if (!String(_fbDestroy).includes("deleteRenderbuffer")) {
            const wrappedFbDestroy = function() {
                if (this.gl && this.stencil) {
                    try { this.gl.deleteRenderbuffer(this.stencil); } catch (e) {}
                    this.stencil = null;
                }
                return _fbDestroy.call(this);
            };
            wrappedFbDestroy._pmzStencilFix = true;
            PIXI.glCore.GLFramebuffer.prototype.destroy = wrappedFbDestroy;
        }
    }
    if (window.Scene_Base && Scene_Base.prototype.create && !Scene_Base.prototype.create._pmzPoolClean) {
        const _mvSceneCreate = Scene_Base.prototype.create;
        const wrappedSceneCreate = function() {
            try {
                const fm = window.Graphics && Graphics._renderer && Graphics._renderer.filterManager;
                if (fm && typeof fm.emptyPool === "function") fm.emptyPool();
            } catch (e) {}
            return _mvSceneCreate.apply(this, arguments);
        };
        wrappedSceneCreate._pmzPoolClean = true;
        Scene_Base.prototype.create = wrappedSceneCreate;
    }

    // 18. Fix upstream pixi-tilemap getVb typo (sets lastAccessTime while checkLeaks reads lastTimeAccess)
    if (window.PIXI && PIXI.tilemap && PIXI.tilemap.TileRenderer && PIXI.tilemap.TileRenderer.prototype.getVb &&
        !PIXI.tilemap.TileRenderer.prototype.getVb._pmzLeakFix) {
        const _getVb = PIXI.tilemap.TileRenderer.prototype.getVb;
        if (String(_getVb).includes("lastAccessTime")) {
            const wrappedGetVb = function(id) {
                const vb = _getVb.call(this, id);
                if (vb) vb.lastTimeAccess = vb.lastAccessTime || Date.now();
                return vb;
            };
            wrappedGetVb._pmzLeakFix = true;
            PIXI.tilemap.TileRenderer.prototype.getVb = wrappedGetVb;
        }
    }

    // 19. Window dirty-check + immediate Cairo canvas release on refresh and Scene_Base.terminate
    if (String((window.process && process.env && process.env.POCKETMZ_WIN_CLEANUP) || "on").toLowerCase() !== "off" &&
        window.Window && Window.prototype) {
        const releaseOwnBmp = b => {
            if (!b || b._url || !b.__canvas) return;
            try {
                if (b.__baseTexture) { b.__baseTexture.destroy(); b.__baseTexture = null; }
                b.__canvas.width = 0; b.__canvas.height = 0;
                b.__canvas = null; b.__context = null;
            } catch (e) {}
        };
        const WP = Window.prototype;
        if (!WP._pmzDirtyPatched) {
            WP._pmzDirtyPatched = true;
            for (const prop of ["width", "height", "padding"]) {
                const desc = Object.getOwnPropertyDescriptor(WP, prop);
                if (!desc || !desc.set || !desc.get) continue;
                const priv = "_" + prop;
                Object.defineProperty(WP, prop, {
                    get: desc.get,
                    set: function(v) {
                        if (this[priv] === v && this._windowBackSprite && this._windowBackSprite.bitmap) return;
                        desc.set.call(this, v);
                    },
                    configurable: true
                });
            }
            const canReuseWinBmp = (b, w, h) => !!(
                w > 0 && h > 0 && b && b instanceof Bitmap && !b._url && b.__canvas &&
                (!b.__baseTexture || !b.__baseTexture._destroyed) &&
                b.width === w && b.height === h
            );
            const _reuseDrawers = {
                _refreshBack: function(old) {
                    const m = this._margin;
                    const w = this._width - m * 2;
                    const h = this._height - m * 2;
                    if (!canReuseWinBmp(old, w, h)) return false;
                    const spr = this._windowBackSprite;
                    old.clear();
                    spr.setFrame(0, 0, w, h);
                    spr.move(m, m);
                    if (this._windowskin) {
                        const p = 96;
                        old.blt(this._windowskin, 0, 0, p, p, 0, 0, w, h);
                        for (let y = 0; y < h; y += p) {
                            for (let x = 0; x < w; x += p) {
                                old.blt(this._windowskin, 0, p, p, p, x, y, p, p);
                            }
                        }
                        const tone = this._colorTone;
                        if (tone) old.adjustTone(tone[0], tone[1], tone[2]);
                    }
                    return true;
                },
                _refreshFrame: function(old) {
                    const w = this._width;
                    const h = this._height;
                    if (!canReuseWinBmp(old, w, h)) return false;
                    const spr = this._windowFrameSprite;
                    old.clear();
                    spr.setFrame(0, 0, w, h);
                    if (this._windowskin) {
                        const m = 24, skin = this._windowskin, p = 96, q = 96;
                        old.blt(skin, p + m, 0, p - m * 2, m, m, 0, w - m * 2, m);
                        old.blt(skin, p + m, q - m, p - m * 2, m, m, h - m, w - m * 2, m);
                        old.blt(skin, p, m, m, p - m * 2, 0, m, m, h - m * 2);
                        old.blt(skin, p + q - m, m, m, p - m * 2, w - m, m, m, h - m * 2);
                        old.blt(skin, p, 0, m, m, 0, 0, m, m);
                        old.blt(skin, p + q - m, 0, m, m, w - m, 0, m, m);
                        old.blt(skin, p, q - m, m, m, 0, h - m, m, m);
                        old.blt(skin, p + q - m, q - m, m, m, w - m, h - m, m, m);
                    }
                    return true;
                },
                _refreshCursor: function(old) {
                    const pad = this._padding;
                    const x = this._cursorRect.x + pad - this.origin.x;
                    const y = this._cursorRect.y + pad - this.origin.y;
                    const w = this._cursorRect.width;
                    const h = this._cursorRect.height;
                    const x2 = Math.max(x, pad);
                    const y2 = Math.max(y, pad);
                    const ox = x - x2;
                    const oy = y - y2;
                    const w2 = Math.min(w, this._width - pad - x2);
                    const h2 = Math.min(h, this._height - pad - y2);
                    if (!canReuseWinBmp(old, w2, h2)) return false;
                    const spr = this._windowCursorSprite;
                    old.clear();
                    spr.setFrame(0, 0, w2, h2);
                    spr.move(x2, y2);
                    if (w > 0 && h > 0 && this._windowskin) {
                        const m = 4, skin = this._windowskin, p = 96, q = 48;
                        old.blt(skin, p + m, p + m, q - m * 2, q - m * 2, ox + m, oy + m, w - m * 2, h - m * 2);
                        old.blt(skin, p + m, p, q - m * 2, m, ox + m, oy, w - m * 2, m);
                        old.blt(skin, p + m, p + q - m, q - m * 2, m, ox + m, oy + h - m, w - m * 2, m);
                        old.blt(skin, p, p + m, m, q - m * 2, ox, oy + m, m, h - m * 2);
                        old.blt(skin, p + q - m, p + m, m, q - m * 2, ox + w - m, oy + m, m, h - m * 2);
                        old.blt(skin, p, p, m, m, ox, oy, m, m);
                        old.blt(skin, p + q - m, p, m, m, ox + w - m, oy, m, m);
                        old.blt(skin, p, p + q - m, m, m, ox, oy + h - m, m, m);
                        old.blt(skin, p + q - m, p + q - m, m, m, ox + w - m, oy + h - m, m, m);
                    }
                    return true;
                }
            };
            for (const [fn, sprKey] of [
                ["_refreshBack", "_windowBackSprite"],
                ["_refreshFrame", "_windowFrameSprite"],
                ["_refreshCursor", "_windowCursorSprite"]
            ]) {
                const orig = WP[fn];
                const reuseDraw = _reuseDrawers[fn];
                if (!orig) continue;
                WP[fn] = function() {
                    const spr = this[sprKey];
                    const old = spr && spr.bitmap;
                    if (reuseDraw && reuseDraw.call(this, old)) return;
                    const r = orig.apply(this, arguments);
                    const cur = spr && spr.bitmap;
                    if (old && old !== cur) releaseOwnBmp(old);
                    return r;
                };
            }
            if (window.Window_Base && Window_Base.prototype.createContents) {
                const _cc = Window_Base.prototype.createContents;
                Window_Base.prototype.createContents = function() {
                    const old = this.contents;
                    const r = _cc.apply(this, arguments);
                    if (old && old !== this.contents) releaseOwnBmp(old);
                    return r;
                };
            }
        }
        if (window.Scene_Base && Scene_Base.prototype.terminate && !Scene_Base.prototype.terminate._pmzWinClean) {
            const _mvTerm = Scene_Base.prototype.terminate;
            const freeWinTree = (node, depth) => {
                if (!node || depth > 12) return;
                if (node instanceof Window) {
                    for (const k of ["_windowBackSprite", "_windowFrameSprite", "_windowCursorSprite"]) {
                        const sp = node[k];
                        if (sp && sp.bitmap) { releaseOwnBmp(sp.bitmap); sp.bitmap = null; }
                    }
                    if (node._windowContentsSprite && node._windowContentsSprite.bitmap) {
                        releaseOwnBmp(node._windowContentsSprite.bitmap);
                        node._windowContentsSprite.bitmap = null;
                    }
                }
                const ch = node.children;
                if (ch) for (let i = 0; i < ch.length; i++) freeWinTree(ch[i], depth + 1);
            };
            const wrappedTerm = function() {
                const r = _mvTerm.apply(this, arguments);
                try { freeWinTree(this, 0); } catch (e) {}
                return r;
            };
            wrappedTerm._pmzWinClean = true;
            Scene_Base.prototype.terminate = wrappedTerm;
        }
    }

    // 20. Neutral ToneFilter bypass (skip full-screen FBO pass when screen tone is [0,0,0,0])
    if (String((window.process && process.env && process.env.POCKETMZ_TONEFILTER_FIX) || "on").toLowerCase() !== "off" &&
        window.ToneFilter && ToneFilter.prototype && window.Spriteset_Base &&
        Spriteset_Base.prototype.updateWebGLToneChanger && !Spriteset_Base.prototype.updateWebGLToneChanger._pmzToneFix) {
        const TFP = ToneFilter.prototype;
        const _tfReset = TFP.reset;
        if (_tfReset) {
            TFP.reset = function() {
                this.enabled = false;
                return _tfReset.apply(this, arguments);
            };
        }
        const _tfTone = TFP.adjustTone;
        if (_tfTone) {
            TFP.adjustTone = function(r, g, b) {
                if (r || g || b) this.enabled = true;
                return _tfTone.apply(this, arguments);
            };
        }
        const _tfSat = TFP.adjustSaturation;
        if (_tfSat) {
            TFP.adjustSaturation = function(value) {
                if (value) this.enabled = true;
                return _tfSat.apply(this, arguments);
            };
        }
        const _tfHue = TFP.adjustHue;
        if (_tfHue) {
            TFP.adjustHue = function(value) {
                if (value) this.enabled = true;
                return _tfHue.apply(this, arguments);
            };
        }
        const _sbCreateTc = Spriteset_Base.prototype.createWebGLToneChanger;
        if (_sbCreateTc) {
            Spriteset_Base.prototype.createWebGLToneChanger = function() {
                const r = _sbCreateTc.apply(this, arguments);
                if (this._toneFilter) {
                    const t = this._tone;
                    this._toneFilter.enabled = !!(t && (t[0] || t[1] || t[2] || t[3]));
                }
                return r;
            };
        }
        const _sbUpdateTc = Spriteset_Base.prototype.updateWebGLToneChanger;
        const wrappedUpdateTc = function() {
            const r = _sbUpdateTc.call(this);
            if (this._toneFilter) {
                const t = this._tone;
                this._toneFilter.enabled = !!(t && (t[0] || t[1] || t[2] || t[3]));
            }
            return r;
        };
        wrappedUpdateTc._pmzToneFix = true;
        Spriteset_Base.prototype.updateWebGLToneChanger = wrappedUpdateTc;
    }

    // 21. Empty Sprite_Picture fast-path skip
    if (String((window.process && process.env && process.env.POCKETMZ_EMPTY_PIC_SKIP) || "on").toLowerCase() !== "off" &&
        window.Sprite_Picture && Sprite_Picture.prototype.update &&
        !Sprite_Picture.prototype.update._pmzEmptyPicSkip) {
        const _spUpdate = Sprite_Picture.prototype.update;
        const wrappedSpUpdate = function() {
            if (!this.visible && !this._pictureName && !this.bitmap && !this.picture() &&
                !this._frameWindow && (!this.children || this.children.length === 0)) {
                return;
            }
            return _spUpdate.call(this);
        };
        wrappedSpUpdate._pmzEmptyPicSkip = true;
        Sprite_Picture.prototype.update = wrappedSpUpdate;
    }

    // 22. No-op $gameMap.requestRefresh() guard for Game_Switches / Game_Party.gainItem
    if (String((window.process && process.env && process.env.POCKETMZ_MAP_REFRESH_GUARD) || "on").toLowerCase() !== "off" &&
        window.Game_Switches && Game_Switches.prototype.setValue &&
        window.Game_Party && Game_Party.prototype.gainItem &&
        !Game_Party.prototype.gainItem._pmzNoopGuard) {
        const _gsSet = Game_Switches.prototype.setValue;
        const wrappedGsSet = function(switchId, value) {
            if (switchId > 0 && window.$dataSystem && switchId < $dataSystem.switches.length &&
                Boolean(this._data[switchId]) === Boolean(value)) {
                return;
            }
            return _gsSet.call(this, switchId, value);
        };
        wrappedGsSet._pmzNoopGuard = true;
        Game_Switches.prototype.setValue = wrappedGsSet;

        const _gpGain = Game_Party.prototype.gainItem;
        const wrappedGpGain = function(item, amount, includeEquip) {
            if (item && typeof this.itemContainer === "function") {
                const container = this.itemContainer(item);
                if (container) {
                    const last = this.numItems(item);
                    const raw = last + amount;
                    const next = raw.clamp(0, this.maxItems(item));
                    if (next === last && !(includeEquip && raw < 0)) return;
                }
            }
            return _gpGain.call(this, item, amount, includeEquip);
        };
        wrappedGpGain._pmzNoopGuard = true;
        Game_Party.prototype.gainItem = wrappedGpGain;
    }

    // 23. Closed-idle Window / Window_Selectable update skip
    if (String((window.process && process.env && process.env.POCKETMZ_CLOSED_WIN_SKIP) || "on").toLowerCase() !== "off" &&
        window.Window && Window.prototype.update && !Window.prototype.update._pmzClosedSkip) {
        const spriteUp = window.Sprite && Sprite.prototype.update;
        const contUp = window.PIXI && PIXI.Container && PIXI.Container.prototype.update;
        const _wUpdate = Window.prototype.update;
        const wrappedWUpdate = function() {
            if (this.openness !== 0 || this._opening || this._closing || this.active) {
                return _wUpdate.call(this);
            }
            const ch = this.children;
            if (ch) {
                for (let i = 0, n = ch.length; i < n; i++) {
                    const c = ch[i];
                    const u = c && c.update;
                    if (u && u !== spriteUp && u !== contUp) c.update();
                }
            }
        };
        wrappedWUpdate._pmzClosedSkip = true;
        Window.prototype.update = wrappedWUpdate;

        if (window.Window_Selectable && Window_Selectable.prototype.update &&
            window.Window_Base && Window_Base.prototype.update) {
            const _wsUpdate = Window_Selectable.prototype.update;
            const wrappedWsUpdate = function() {
                if (this.openness === 0 && !this._opening && !this._closing && !this.active) {
                    return Window_Base.prototype.update.call(this);
                }
                return _wsUpdate.call(this);
            };
            wrappedWsUpdate._pmzClosedSkip = true;
            Window_Selectable.prototype.update = wrappedWsUpdate;
        }
    }

    // 24. Window_Message fast-forward text batching (_showFast / _lineShowFast)
    if (String((window.process && process.env && process.env.POCKETMZ_MSG_BATCH) || "on").toLowerCase() !== "off" &&
        window.Window_Base && window.Window_Message &&
        Window_Base.prototype && Window_Message.prototype &&
        typeof Window_Message.prototype.processCharacter === "function" &&
        !Window_Message.prototype.processCharacter._pmzMsgBatch) {
        const hasOwn = Object.prototype.hasOwnProperty;
        const wmProto = Window_Message.prototype;
        const wbProto = Window_Base.prototype;
        const _vanillaPnc = wbProto.processNormalCharacter;
        const isVanillaPnc = function(fn) {
            if (typeof fn !== "function") return false;
            const src = Function.prototype.toString.call(fn).replace(/\s+/g, " ").trim();
            return /^function\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\{\s*var\s+([A-Za-z_$][\w$]*)\s*=\s*\1\.text\[\1\.index\+\+\]\s*;\s*var\s+([A-Za-z_$][\w$]*)\s*=\s*this\.textWidth\(\2\)\s*;\s*this\.contents\.drawText\(\2\s*,\s*\1\.x\s*,\s*\1\.y\s*,\s*\3\s*\*\s*2\s*,\s*\1\.height\)\s*;\s*\1\.x\s*\+=\s*\3\s*;?\s*\}$/.test(src);
        };
        if (!hasOwn.call(wmProto, "processNormalCharacter") &&
            !hasOwn.call(wmProto, "processCharacter") &&
            wmProto.processNormalCharacter === _vanillaPnc &&
            isVanillaPnc(_vanillaPnc)) {
            const _origProcessCharacter = wmProto.processCharacter;
            const wrappedProcessCharacter = function(textState) {
                if ((this._showFast || this._lineShowFast) &&
                    this.contents && textState && typeof textState.text === "string" &&
                    this.processNormalCharacter === _vanillaPnc &&
                    wbProto.processNormalCharacter === _vanillaPnc &&
                    !hasOwn.call(wmProto, "processNormalCharacter") &&
                    typeof this.textWidth === "function" &&
                    typeof this.contents.drawText === "function") {
                    const text = textState.text;
                    const len = text.length;
                    const start = textState.index;
                    let end = start;
                    while (end < len && text.charCodeAt(end) >= 0x20) {
                        end++;
                    }
                    if (end - start >= 2) {
                        const run = text.slice(start, end);
                        const w = this.textWidth(run);
                        this.contents.drawText(run, textState.x, textState.y, Math.ceil(w * 2), textState.height);
                        textState.x += w;
                        textState.index = end;
                        return;
                    }
                }
                return _origProcessCharacter.call(this, textState);
            };
            wrappedProcessCharacter._pmzMsgBatch = true;
            wmProto.processCharacter = wrappedProcessCharacter;
        }
    }

    // 25. StorageManager.backup direct file copy in local mode (avoid LZString roundtrip)
    if (String((window.process && process.env && process.env.POCKETMZ_BACKUP_COPY) || "on").toLowerCase() !== "off" &&
        window.StorageManager && typeof StorageManager.backup === "function" &&
        !StorageManager.backup._pmzCopy) {
        const _origBackup = StorageManager.backup;
        const wrappedBackup = function(savefileId) {
            if (this.exists && !this.exists(savefileId)) return;
            if (this.isLocalMode && this.isLocalMode() &&
                typeof this.localFilePath === "function" &&
                typeof this.localFileDirectoryPath === "function") {
                try {
                    const fs = typeof require === "function" ? require("fs") : null;
                    const src = this.localFilePath(savefileId);
                    if (fs && src && fs.existsSync(src)) {
                        const dir = this.localFileDirectoryPath();
                        if (dir && !fs.existsSync(dir)) {
                            fs.mkdirSync(dir, { recursive: true });
                        }
                        const dst = src + ".bak";
                        if (typeof fs.copyFileSync === "function") {
                            fs.copyFileSync(src, dst);
                        } else {
                            fs.writeFileSync(dst, fs.readFileSync(src));
                        }
                        return;
                    }
                } catch (e) {}
            }
            return _origBackup.apply(this, arguments);
        };
        wrappedBackup._pmzCopy = true;
        StorageManager.backup = wrappedBackup;
    }
