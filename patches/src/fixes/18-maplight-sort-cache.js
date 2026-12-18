    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "maplight-sort-cache",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => !!(window.Tilemap && (hasPlugin("MPP_MapLight") || Tilemap.prototype._sortChildren)),
        apply: () => {
    // ---- MPP_MapLight lossless skip/tint/cache + Tilemap._sortChildren dirty check ----
    // (POCKETMZ_MAPLIGHT_OPT=off or POCKETMZ_MAPLIGHT_CACHE=off disables)
    const _mlOptEnv = String((window.process && process.env && (process.env.POCKETMZ_MAPLIGHT_OPT || process.env.POCKETMZ_MAPLIGHT_CACHE)) || "on").toLowerCase();
    const _mlCacheEnv = String((window.process && process.env && process.env.POCKETMZ_MAPLIGHT_CACHE) || "on").toLowerCase();
    if (_mlOptEnv !== "off" && _mlCacheEnv !== "off" && window.Tilemap) {

        const TM = Tilemap.prototype;
        if (hasPlugin("MPP_MapLight") && typeof TM._paintDarknessLayer === "function" && !TM._paintDarknessLayer._pmzMlCache) {
            const MAX_GRAD_CACHE = 64;
            const _gradCache = new Map();
            let _solidBaseTex = null;
            let _solidBaseTexChecked = false;
            let _inPaintDarkDepth = 0;
            let _cachedDarkSize = 0;

            const getDarknessSize = tilemap => {
                if (tilemap && tilemap._pmzDarkSize > 0) return tilemap._pmzDarkSize;
                if (_cachedDarkSize > 0) return _cachedDarkSize;
                let s = 3;
                try {
                    if (window.PluginManager && typeof PluginManager.parameters === "function") {
                        const p = PluginManager.parameters("MPP_MapLight");
                        const v = p && Number(p["Darkness Size"]);
                        if (v > 0 && isFinite(v)) s = v;
                    }
                } catch (_) {}
                _cachedDarkSize = s;
                return s;
            };

            const hasActiveLights = lights => {
                if (!lights || lights.length === 0) return false;
                for (let i = 0, n = lights.length; i < n; i++) {
                    const l = lights[i];
                    if (l && l.alpha > 0) return true;
                }
                return false;
            };

            const cssColorToRgb24 = color => {
                if (typeof color !== "string") return null;
                const s = color.trim().toLowerCase();
                if (s === "black") return 0x000000;
                if (s === "white") return 0xFFFFFF;
                if (s[0] === "#") {
                    const hex = s.slice(1);
                    if (hex.length === 3 && /^[0-9a-f]{3}$/.test(hex)) {
                        const r = parseInt(hex[0] + hex[0], 16);
                        const g = parseInt(hex[1] + hex[1], 16);
                        const b = parseInt(hex[2] + hex[2], 16);
                        return (r << 16) | (g << 8) | b;
                    }
                    if (hex.length === 6 && /^[0-9a-f]{6}$/.test(hex)) {
                        return parseInt(hex, 16);
                    }
                    return null;
                }
                let m = /^rgb\(\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*\)$/.exec(s);
                if (m) {
                    const r = Math.max(0, Math.min(255, +m[1]));
                    const g = Math.max(0, Math.min(255, +m[2]));
                    const b = Math.max(0, Math.min(255, +m[3]));
                    return (r << 16) | (g << 8) | b;
                }
                m = /^rgba\(\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*([\d.]+)\s*\)$/.exec(s);
                if (m) {
                    const a = +m[4];
                    if (!(a >= 0.999)) return null;
                    const r = Math.max(0, Math.min(255, +m[1]));
                    const g = Math.max(0, Math.min(255, +m[2]));
                    const b = Math.max(0, Math.min(255, +m[3]));
                    return (r << 16) | (g << 8) | b;
                }
                return null;
            };

            const getSolidBaseTex = () => {
                if (_solidBaseTexChecked) return _solidBaseTex;
                _solidBaseTexChecked = true;
                try {
                    const doc = window.document;
                    if (doc && typeof doc.createElement === "function" && window.PIXI && PIXI.BaseTexture) {
                        const cv = doc.createElement("canvas");
                        if (cv && typeof cv.getContext === "function") {
                            cv.width = 1;
                            cv.height = 1;
                            const ctx = cv.getContext("2d");
                            if (ctx) {
                                ctx.fillStyle = "#ffffff";
                                ctx.fillRect(0, 0, 1, 1);
                                _solidBaseTex = typeof PIXI.BaseTexture.from === "function"
                                    ? PIXI.BaseTexture.from(cv)
                                    : new PIXI.BaseTexture(cv);
                                if (_solidBaseTex && !(_solidBaseTex.width > 0)) {
                                    _solidBaseTex.width = 1;
                                    _solidBaseTex.height = 1;
                                }
                                return _solidBaseTex;
                            }
                        }
                    }
                } catch (_) {}
                try {
                    if (typeof Bitmap === "function") {
                        const b = new Bitmap(1, 1);
                        if (typeof b.fillAll === "function") b.fillAll("#ffffff");
                        else if (b.context) {
                            b.context.fillStyle = "#ffffff";
                            b.context.fillRect(0, 0, 1, 1);
                        }
                        const bt = b.baseTexture || b._baseTexture;
                        if (bt) {
                            if (typeof bt.update === "function") bt.update();
                            _solidBaseTex = bt;
                            return _solidBaseTex;
                        }
                    }
                } catch (_) {}
                try {
                    if (window.PIXI && PIXI.Texture && PIXI.Texture.WHITE) {
                        _solidBaseTex = PIXI.Texture.WHITE.baseTexture || PIXI.Texture.WHITE;
                    }
                } catch (_) {}
                return _solidBaseTex;
            };

            const getSolidTexFor = dl => {
                if (dl._pmzSolidTex) return dl._pmzSolidTex;
                const bt = getSolidBaseTex();
                if (!bt) return null;
                if (window.PIXI && typeof PIXI.Texture === "function") {
                    const tex = new PIXI.Texture(bt);
                    if (!(tex.width > 0)) tex.width = bt.width || 1;
                    if (!(tex.height > 0)) tex.height = bt.height || 1;
                    dl._pmzSolidTex = tex;
                } else {
                    dl._pmzSolidTex = bt;
                }
                return dl._pmzSolidTex;
            };

            const isDarknessLayerCompatible = dl => {
                if (!dl || dl._pmzSolidIncompatible) return false;
                if (!dl.bitmap || !dl.texture || !dl.scale || typeof dl.scale.set !== "function") return false;
                if (typeof dl.tint !== "number") return false;
                if (dl.filters && dl.filters.length > 0) return false;
                if (hasPlugin("MPP_MapLight_Op2")) return false;
                return true;
            };

            const exitSolidMode = dl => {
                if (!dl || !dl._pmzSolidActive) return;
                dl.texture = dl._pmzOrigTex;
                dl.tint = dl._pmzOrigTint;
                if (dl.scale && typeof dl.scale.set === "function") {
                    dl.scale.set(dl._pmzOrigScaleX, dl._pmzOrigScaleY);
                }
                dl._pmzSolidActive = false;
                dl._pmzSolidForBmp = null;
            };

            const enterSolidMode = (dl, color24) => {
                if (dl._pmzSolidActive && dl.bitmap === dl._pmzSolidForBmp) {
                    if (dl.tint !== color24) dl.tint = color24;
                    return true;
                }
                if (dl._pmzSolidActive) exitSolidMode(dl);
                const solidTex = getSolidTexFor(dl);
                if (!solidTex) return false;
                if (typeof dl._refresh === "function" && !dl._pmzRefreshGuarded) {
                    const _origRefresh = dl._refresh;
                    dl._refresh = function() {
                        if (this._pmzSolidActive) exitSolidMode(this);
                        return _origRefresh.apply(this, arguments);
                    };
                    dl._pmzRefreshGuarded = true;
                }
                dl._pmzOrigTex = dl.texture;
                dl._pmzOrigTint = dl.tint;
                dl._pmzOrigScaleX = dl.scale.x;
                dl._pmzOrigScaleY = dl.scale.y;
                dl._pmzSolidForBmp = dl.bitmap;
                const tw = solidTex.width || 1;
                const th = solidTex.height || 1;
                dl.texture = solidTex;
                dl.scale.set((dl.bitmap.width * dl._pmzOrigScaleX) / tw, (dl.bitmap.height * dl._pmzOrigScaleY) / th);
                dl.tint = color24;
                dl._pmzSolidActive = true;
                return true;
            };

            const getGradEntry = (rgb, dr) => {
                const key = rgb + "|" + dr;
                const hit = _gradCache.get(key);
                if (hit) {
                    _gradCache.delete(key);
                    _gradCache.set(key, hit);
                    return hit;
                }
                const doc = window.document;
                if (!doc || typeof doc.createElement !== "function") return null;
                const ir = Math.ceil(dr);
                const pad = 1;
                const cx = ir + pad;
                const cy = ir + pad;
                const dim = cx * 2;
                const cv = doc.createElement("canvas");
                if (!cv || typeof cv.getContext !== "function") return null;
                cv.width = dim;
                cv.height = dim;
                const ctx = cv.getContext("2d");
                if (!ctx || typeof ctx.createRadialGradient !== "function") return null;
                const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, dr);
                grad.addColorStop(0, "rgba(" + rgb + ",1)");
                grad.addColorStop(1, "rgba(" + rgb + ",0)");
                ctx.fillStyle = grad;
                ctx.beginPath();
                ctx.arc(cx, cy, dr, 0, Math.PI * 2, false);
                ctx.fill();
                if (_gradCache.size >= MAX_GRAD_CACHE) {
                    const oldestKey = _gradCache.keys().next().value;
                    const oldest = _gradCache.get(oldestKey);
                    _gradCache.delete(oldestKey);
                    if (oldest && oldest.canvas) {
                        oldest.canvas.width = 0;
                        oldest.canvas.height = 0;
                    }
                }
                const entry = { canvas: cv, cx, cy };
                _gradCache.set(key, entry);
                return entry;
            };

            const ensureDarknessLayerPatched = tilemap => {
                const dl = tilemap && tilemap._darknessLayer;
                if (!dl) return;
                const proto = Object.getPrototypeOf(dl);
                if (proto && typeof proto.paintNormalMapLight === "function" && !proto.paintNormalMapLight._pmzGradCache) {
                    const _origPaintNormal = proto.paintNormalMapLight;
                    const wrappedPaintNormal = function(x, y, rgb, r, alpha) {
                        const size = this._pmzDarkSize || getDarknessSize(null);
                        const dr = r * size;
                        if (!(dr > 0) || !(alpha > 0)) return;
                        const bitmap = this.bitmap;
                        const context = bitmap && bitmap.context;
                        const entry = context && typeof context.drawImage === "function" ? getGradEntry(rgb, dr) : null;
                        if (!entry) return _origPaintNormal.call(this, x, y, rgb, r, alpha);
                        const dx = x * size;
                        const dy = y * size;
                        context.globalAlpha = alpha;
                        context.globalCompositeOperation = "lighter";
                        context.drawImage(entry.canvas, dx - entry.cx, dy - entry.cy);
                        context.globalAlpha = 1;
                        if (_inPaintDarkDepth === 0) {
                            const bt = bitmap._baseTexture || bitmap.baseTexture;
                            if (bt && typeof bt.update === "function") bt.update();
                        }
                    };
                    wrappedPaintNormal._pmzGradCache = true;
                    proto.paintNormalMapLight = wrappedPaintNormal;
                }
            };

            const suppressBtUpdate = bmp => {
                const bt = bmp && (bmp._baseTexture || bmp.baseTexture);
                if (!bt || typeof bt.update !== "function") return null;
                const hasOwn = Object.prototype.hasOwnProperty.call(bt, "update");
                const orig = bt.update;
                bt.update = function() {};
                return () => {
                    if (hasOwn) bt.update = orig;
                    else delete bt.update;
                    orig.call(bt);
                };
            };

            // 1. Reduce allMapLights() + updateLayerLights() overhead on 0/1 lights
            if (window.Game_Map && Game_Map.prototype) {
                const GM = Game_Map.prototype;
                const _origPlayerAllLights = window.Game_Player && Game_Player.prototype && Game_Player.prototype.allMapLights;
                const collectLights = (map, out) => {
                    out.length = 0;
                    const dict = map._mapLights;
                    if (dict) {
                        for (const k in dict) {
                            if (Object.prototype.hasOwnProperty.call(dict, k) && dict[k]) out.push(dict[k]);
                        }
                    }
                    const pl = window.$gamePlayer;
                    if (pl) {
                        if (_origPlayerAllLights && pl.allMapLights === _origPlayerAllLights) {
                            if (pl._charLight) out.push(pl._charLight);
                            if (pl._frontLight) out.push(pl._frontLight);
                        } else if (typeof pl.allMapLights === "function") {
                            const arr = pl.allMapLights();
                            for (let i = 0; i < arr.length; i++) if (arr[i]) out.push(arr[i]);
                        } else {
                            if (pl._charLight) out.push(pl._charLight);
                            if (pl._frontLight) out.push(pl._frontLight);
                        }
                    }
                    return out;
                };

                if (typeof GM.allMapLights === "function" && !GM.allMapLights._pmzOpt) {
                    const wrappedAllMapLights = function() {
                        return collectLights(this, []);
                    };
                    wrappedAllMapLights._pmzOpt = true;
                    GM.allMapLights = wrappedAllMapLights;

                    if (typeof GM.updateMapLights === "function" && !GM.updateMapLights._pmzOpt) {
                        const wrappedUpdateMapLights = function() {
                            const arr = this.allMapLights === wrappedAllMapLights
                                ? collectLights(this, this._pmzMapLightBuf || (this._pmzMapLightBuf = []))
                                : this.allMapLights();
                            for (let i = 0, n = arr.length; i < n; i++) arr[i].update();
                        };
                        wrappedUpdateMapLights._pmzOpt = true;
                        GM.updateMapLights = wrappedUpdateMapLights;
                    }

                    if (typeof TM.updateLayerLights === "function" && !TM.updateLayerLights._pmzOpt) {
                        const _origUpdateLayerLights = TM.updateLayerLights;
                        let _lightCtor = null;
                        const wrappedUpdateLayerLights = function() {
                            const map = window.$gameMap;
                            if (!map) return;
                            const allLayerLights = this._layerLights;
                            if (!allLayerLights) return _origUpdateLayerLights.apply(this, arguments);
                            const allMapLights = map.allMapLights === wrappedAllMapLights
                                ? collectLights(map, this._pmzLayerLightBuf || (this._pmzLayerLightBuf = []))
                                : map.allMapLights();
                            const nMap = allMapLights.length;
                            const nLayer = allLayerLights.length;
                            if (nMap === 0 && nLayer === 0) return;
                            if (nLayer > 0 && !_lightCtor && allLayerLights[0] && allLayerLights[0].constructor) {
                                _lightCtor = allLayerLights[0].constructor;
                            }
                            if (nMap > nLayer && !_lightCtor) {
                                const prevAll = map.allMapLights;
                                if (map.allMapLights === wrappedAllMapLights) {
                                    map.allMapLights = () => allMapLights;
                                }
                                try {
                                    _origUpdateLayerLights.apply(this, arguments);
                                } finally {
                                    if (map.allMapLights !== prevAll) map.allMapLights = prevAll;
                                }
                                if (allLayerLights.length > 0 && allLayerLights[0] && allLayerLights[0].constructor) {
                                    _lightCtor = allLayerLights[0].constructor;
                                }
                                return;
                            }
                            if (nMap > 1) {
                                let sorted = true;
                                let prevZ = allMapLights[0].layerZ();
                                for (let i = 1; i < nMap; i++) {
                                    const z = allMapLights[i].layerZ();
                                    if (z < prevZ) { sorted = false; break; }
                                    prevZ = z;
                                }
                                if (!sorted) allMapLights.sort((a, b) => a.layerZ() - b.layerZ());
                            }
                            const max = nMap > nLayer ? nMap : nLayer;
                            for (let i = 0; i < max; i++) {
                                const mapLight = allMapLights[i];
                                let layerLight = allLayerLights[i];
                                if (!layerLight) {
                                    layerLight = new _lightCtor();
                                    allLayerLights.push(layerLight);
                                }
                                if (mapLight) layerLight.setMapLight(mapLight, i);
                                else layerLight.clear();
                                layerLight.update();
                            }
                        };
                        wrappedUpdateLayerLights._pmzOpt = true;
                        TM.updateLayerLights = wrappedUpdateLayerLights;
                    }
                }
            }

            // 2. Wrap lifecycle hooks so solid mode stays synchronized cleanly
            if (typeof TM.createDarknessBitmap === "function" && !TM.createDarknessBitmap._pmzOpt) {
                const _origCreateBmp = TM.createDarknessBitmap;
                const wrappedCreateBmp = function() {
                    if (this._darknessLayer && this._darknessLayer._pmzSolidActive) {
                        exitSolidMode(this._darknessLayer);
                    }
                    const r = _origCreateBmp.apply(this, arguments);
                    const s = this.tileWidth && this._darknessLayer && this._darknessLayer.scale && this._darknessLayer.scale.x
                        ? Math.round(this.tileWidth / this._darknessLayer.scale.x)
                        : getDarknessSize(this);
                    if (s > 0 && isFinite(s)) {
                        this._pmzDarkSize = s;
                        if (this._darknessLayer) this._darknessLayer._pmzDarkSize = s;
                        if (this._additiveLayer) this._additiveLayer._pmzDarkSize = s;
                    }
                    this._pmzMlSig = null;
                    return r;
                };
                wrappedCreateBmp._pmzOpt = true;
                TM.createDarknessBitmap = wrappedCreateBmp;
            }

            if (typeof TM.destroyDarknessBitmap === "function" && !TM.destroyDarknessBitmap._pmzOpt) {
                const _origDestroyBmp = TM.destroyDarknessBitmap;
                const wrappedDestroyBmp = function() {
                    if (this._darknessLayer && this._darknessLayer._pmzSolidActive) {
                        exitSolidMode(this._darknessLayer);
                    }
                    return _origDestroyBmp.apply(this, arguments);
                };
                wrappedDestroyBmp._pmzOpt = true;
                TM.destroyDarknessBitmap = wrappedDestroyBmp;
            }

            if (typeof TM._createDarknessLayer === "function" && !TM._createDarknessLayer._pmzOpt) {
                const _origCreateLayers = TM._createDarknessLayer;
                const wrappedCreateLayers = function() {
                    const r = _origCreateLayers.apply(this, arguments);
                    ensureDarknessLayerPatched(this);
                    return r;
                };
                wrappedCreateLayers._pmzOpt = true;
                TM._createDarknessLayer = wrappedCreateLayers;
            }

            if (typeof TM._moveDarkness === "function" && !TM._moveDarkness._pmzOpt) {
                const _origMoveDark = TM._moveDarkness;
                const wrappedMoveDark = function(x, y) {
                    const r = _origMoveDark.apply(this, arguments);
                    ensureDarknessLayerPatched(this);
                    const lights = this._layerLights;
                    const hasLit = hasActiveLights(lights);
                    const al = this._additiveLayer;
                    if (al) al.visible = hasLit;
                    const dl = this._darknessLayer;
                    if (dl) {
                        if (!hasLit && dl.opacity > 0 && window.$gameMap && typeof $gameMap.darknessColor === "function") {
                            const c24 = cssColorToRgb24($gameMap.darknessColor());
                            if (c24 !== null && isDarknessLayerCompatible(dl)) {
                                enterSolidMode(dl, c24);
                            } else {
                                exitSolidMode(dl);
                            }
                        } else {
                            exitSolidMode(dl);
                        }
                    }
                    if (hasLit && !this._pmzMlPrevLit) {
                        this._pmzMlSig = null;
                        this._pmzMlCool = 0;
                        this._pmzMlMiss = 0;
                    }
                    this._pmzMlPrevLit = hasLit;
                    return r;
                };
                wrappedMoveDark._pmzOpt = true;
                TM._moveDarkness = wrappedMoveDark;
            }

            // 3. Wrap _paintDarknessLayer: skip solid mode, skip _additiveLayer when unlit,
            //    omit ox/oy + cooldown on 0-light fallback, commit single baseTexture.update()
            const _origPaintDark = TM._paintDarknessLayer;
            const wrappedPaintDark = function(startX, startY) {
                ensureDarknessLayerPatched(this);
                const dl = this._darknessLayer;
                const lights = this._layerLights;
                const hasLit = hasActiveLights(lights);
                const al = this._additiveLayer;
                if (al) al.visible = hasLit;

                if (dl && dl._pmzSolidActive && !hasLit) {
                    return;
                }

                const db = dl && dl.bitmap;
                const ab = al && al.bitmap;
                if (!this._needsRepaint && db && lights && window.$gameMap) {
                    const mapId = $gameMap.mapId ? $gameMap.mapId() : 0;
                    if (this._pmzMlMapId !== mapId) {
                        this._pmzMlMapId = mapId;
                        this._pmzMlMiss = 0;
                        this._pmzMlCool = 0;
                        this._pmzMlSig = null;
                    }
                    const dc = $gameMap.darknessColor();
                    if (!hasLit) {
                        const sig0 = "0|" + dc + "|" + db.width + "x" + db.height;
                        if (this._pmzMlSig === sig0 && this._pmzMlDb === db) {
                            this._pmzMlMiss = 0;
                            this._pmzMlCool = 0;
                            return;
                        }
                        this._pmzMlSig = sig0;
                        this._pmzMlDb = db;
                        this._pmzMlAb = null;
                        this._pmzMlMiss = 0;
                        this._pmzMlCool = 0;
                    } else if (this._pmzMlCool > 0) {
                        this._pmzMlCool--;
                        this._pmzMlSig = null;
                    } else {
                        const ox = this.origin ? this.origin.x : 0;
                        const oy = this.origin ? this.origin.y : 0;
                        let sig = "1|" + startX + "|" + startY + "|" + ox + "|" + oy + "|" + dc + "|" + db.width + "x" + db.height + "|" + (ab ? ab.width + "x" + ab.height : "");
                        for (let i = 0, n = lights.length; i < n; i++) {
                            const l = lights[i];
                            if (!l || !(l.alpha > 0)) continue;
                            sig += ";" + l.x + "," + l.y + "," + l.rgb + "," + (l.isFront && l.isFront() ? 1 : 0) + "," + l.angle + "," + l.radius + "," + l.alpha;
                        }
                        if (this._pmzMlSig === sig && this._pmzMlDb === db && this._pmzMlAb === ab) {
                            this._pmzMlMiss = 0;
                            this._pmzMlCool = 0;
                            return;
                        }
                        if (this._pmzMlSig !== null && this._pmzMlSig !== undefined && ++this._pmzMlMiss >= 3) {
                            this._pmzMlCool = 60;
                            this._pmzMlSig = null;
                        } else {
                            this._pmzMlSig = sig;
                            this._pmzMlDb = db;
                            this._pmzMlAb = ab;
                        }
                    }
                } else {
                    this._pmzMlSig = null;
                }

                const restoreDb = suppressBtUpdate(db);
                const restoreAb = hasLit ? suppressBtUpdate(ab) : null;
                const savedAl = !hasLit && al ? al : null;
                if (savedAl) this._additiveLayer = null;
                _inPaintDarkDepth++;
                try {
                    return _origPaintDark.call(this, startX, startY);
                } finally {
                    _inPaintDarkDepth--;
                    if (savedAl) this._additiveLayer = savedAl;
                    if (restoreDb) restoreDb();
                    if (restoreAb) restoreAb();
                }
            };
            wrappedPaintDark._pmzMlCache = true;
            TM._paintDarknessLayer = wrappedPaintDark;
        }

        if (typeof TM._sortChildren === "function" && typeof TM._compareChildOrder === "function" && !TM._sortChildren._pmzSortCache) {
            const _origCmp = TM._compareChildOrder;
            const _origSort = TM._sortChildren;
            const wrappedSort = function() {
                const ch = this.children;
                if (!ch || ch.length <= 1) return;
                const cmp = this._compareChildOrder;
                if (cmp === _origCmp) {
                    let sorted = true;
                    let prev = ch[0];
                    for (let i = 1, n = ch.length; i < n; i++) {
                        const cur = ch[i];
                        if (prev.z > cur.z || (prev.z === cur.z && (prev.y > cur.y || (prev.y === cur.y && prev.spriteId > cur.spriteId)))) {
                            sorted = false;
                            break;
                        }
                        prev = cur;
                    }
                    if (sorted) return;
                } else {
                    let sorted = true;
                    for (let i = 1, n = ch.length; i < n; i++) {
                        if (cmp.call(this, ch[i - 1], ch[i]) > 0) { sorted = false; break; }
                    }
                    if (sorted) return;
                }
                if (!this._pmzBoundCmp) this._pmzBoundCmp = cmp.bind(this);
                ch.sort(this._pmzBoundCmp);
            };
            wrappedSort._pmzSortCache = true;
            TM._sortChildren = wrappedSort;
            void _origSort;
        }
    }
        },
    });
