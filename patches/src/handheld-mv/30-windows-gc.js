    // Record whether MV Window#_refresh* methods are vanilla before any PocketMZ wrapper touches them.
    const _mvWinVanilla = {};
    if (window.Window && Window.prototype) {
        const _stripC = f => String(f || "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
        const _chkMvWin = (f, sprKey, reqs, maxLen) => {
            if (typeof f !== "function") return false;
            const s = _stripC(f);
            if (/\.(?:call|apply)\s*\(/.test(s) || s.length > maxLen) return false;
            if (!s.includes(sprKey) || !s.includes("new Bitmap") || !s.includes("setFrame")) return false;
            if (s.includes(".blt(")) return reqs.every(k => s.includes(k));
            return s.length <= 350 && !s.includes("ImageManager");
        };
        _mvWinVanilla._refreshBack = _chkMvWin(Window.prototype._refreshBack, "_windowBackSprite", ["_margin", "96"], 1100);
        _mvWinVanilla._refreshFrame = _chkMvWin(Window.prototype._refreshFrame, "_windowFrameSprite", ["24", "96"], 1400);
        _mvWinVanilla._refreshCursor = _chkMvWin(Window.prototype._refreshCursor, "_windowCursorSprite", ["_cursorRect", "96", "48"], 1700);
    }

    // 7. Window contents freed when replaced. MV's Window_Base#createContents makes a new Bitmap
    //    (a canvas the size of the window) and drops the old one without freeing it; MZ destroys
    //    it first. Message / name-box plugins recreate contents for every message, and the old
    //    canvases (software bitmaps in the renderer, outside the JS heap) piled up until a GC:
    //    up to 244 canvases / 170 MB alive in a voiced MV game. The old canvas is released at once.
    if (window.Window_Base && Window_Base.prototype.createContents) {
        const release = b => {
            try {
                if (b.__baseTexture) { b.__baseTexture.destroy(); b.__baseTexture = null; }
                if (b.__canvas) { b.__canvas.width = 0; b.__canvas.height = 0; b.__canvas = null; b.__context = null; }
                // a downscaled snapshot (section 6) keeps its pixels in a small canvas or IMG as _image
                if (b._pmzScale && b._image) {
                    if (b._image.tagName === "IMG") b._image.src = "";
                    if (b._image.tagName === "CANVAS" || b._image.tagName === "IMG") { b._image.width = 0; b._image.height = 0; }
                    b._image = null;
                }
            } catch (e) { /* the window keeps working with its new contents */ }
        };
        // Window#_refreshBack / _refreshFrame make a new window-sized Bitmap for the back and the
        // frame every time the size or padding changes (message-window placement plugins do it
        // for every message); the previous ones are released the same way.
        for (const [fn, spr] of [["_refreshBack", "_windowBackSprite"], ["_refreshFrame", "_windowFrameSprite"]]) {
            const orig = window.Window && Window.prototype[fn];
            if (!orig) continue;
            Window.prototype[fn] = function() {
                const old = this[spr] && this[spr].bitmap;
                const r = orig.apply(this, arguments);
                if (old && this[spr] && old !== this[spr].bitmap && old instanceof Bitmap && !old._url) release(old);
                return r;
            };
        }
        const _createContents = Window_Base.prototype.createContents;
        Window_Base.prototype.createContents = function() {
            const old = this.contents;
            const r = _createContents.apply(this, arguments);
            if (old && old !== this.contents && old instanceof Bitmap && !old._url) release(old);
            return r;
        };
        // Windows of the scene that ended: MV never destroys a scene, so the contents / back /
        // frame canvases of every menu window stayed alive until a GC (the GC does not see canvas
        // memory): +14 sets of window canvases after 18 menu opens in the MV bench, RAM + swap
        // full after a few minutes of menus in a voiced 1600x1000 game. Released once the next
        // scene is created; windows a plugin carries over into the new scene are kept, and so
        // are bitmaps loaded from files (_url) and the menu background snapshot.
        if (SceneManager.changeScene) {
            const windowsIn = (root, out) => {
                const seen = new Set();
                const walk = (o, d) => {
                    if (!o || seen.has(o) || d > 8) return;
                    seen.add(o);
                    if (o instanceof Window) out.add(o);
                    if (o.children) for (const c of o.children) walk(c, d + 1);
                };
                walk(root, 0);
                return out;
            };
            const own = b => b && b instanceof Bitmap && !b._url && b !== SceneManager._backgroundBitmap;
            // the previous menu background snapshot (game-size canvas, blurred) when a new one is taken
            if (SceneManager.snapForBackground) {
                const _snapBg = SceneManager.snapForBackground;
                SceneManager.snapForBackground = function() {
                    const prev = this._backgroundBitmap;
                    const r = _snapBg.apply(this, arguments);
                    if (prev && prev !== this._backgroundBitmap && prev instanceof Bitmap && !prev._url &&
                        !window.PMZ_SCENE_RELEASE_OFF) release(prev);
                    return r;
                };
            }
            const _changeScene = SceneManager.changeScene;
            SceneManager.changeScene = function() {
                const old = this._scene;
                const r = _changeScene.apply(this, arguments);
                if (old && this._scene && this._scene !== old && !window.PMZ_SCENE_RELEASE_OFF) {
                    try {
                        if (window.Graphics && Graphics._renderer && Graphics._renderer._lastObjectRendered === old) {
                            Graphics._renderer._lastObjectRendered = null;
                        }
                        const keep = windowsIn(this._scene, new Set());
                        for (const w of windowsIn(old, new Set())) {
                            if (keep.has(w)) continue;
                            for (const b of [w.contents, w._windowBackSprite && w._windowBackSprite.bitmap,
                                             w._windowFrameSprite && w._windowFrameSprite.bitmap,
                                             w._windowCursorSprite && w._windowCursorSprite.bitmap]) {
                                if (own(b)) release(b);
                            }
                        }
                    } catch (e) { /* the new scene runs anyway */ }
                }
                return r;
            };
        }
    }

    // 8. PIXI texture GC sooner (same as PocketMZ_Handheld.js section 5). GPU memory is system
    //    RAM here (panfrost buffers count as shared memory of the game); PIXI v4 keeps the texture
    //    of a bitmap nobody draws any more for 3600 frames. Old windows, menu backgrounds and
    //    pictures of the previous scenes. MV 1.6 Graphics._createRenderer overwrites maxIdle = 1
    //    after creating _renderer, which evicts any texture idle >= 2 frames every 301 frames and
    //    triggers cyclic texImage2D re-upload spikes; keep it at TEX_GC_MAX_IDLE (~15 s) instead.
    {
        const _texGcRaw = window.process && process.env && process.env.POCKETMZ_TEX_GC_IDLE;
        const _texGcDefault = (window.process && process.env && process.env.PMZ_DUAL_SCREEN === "1") ? 450 : 900;
        const _texGcParsed = (_texGcRaw !== undefined && _texGcRaw !== "") ? parseInt(_texGcRaw, 10) : _texGcDefault;
        const TEX_GC_MAX_IDLE = (Number.isFinite(_texGcParsed) && _texGcParsed >= 0) ? _texGcParsed : _texGcDefault;
        const TEX_GC_CHECK_COUNT = 300;
        if (window.PIXI && PIXI.settings && "GC_MAX_IDLE" in PIXI.settings) {
            PIXI.settings.GC_MAX_IDLE = TEX_GC_MAX_IDLE;           // frames (~15 s)
            PIXI.settings.GC_MAX_CHECK_COUNT = TEX_GC_CHECK_COUNT;
        }
        const applyTexGcSettings = function(renderer) {
            const gc = renderer && renderer.textureGC;
            if (gc) {
                gc.maxIdle = TEX_GC_MAX_IDLE;
                gc.checkCountMax = TEX_GC_CHECK_COUNT;
            }
        };
        if (window.Graphics) {
            if (Graphics._renderer) {
                applyTexGcSettings(Graphics._renderer);
            }
            if (typeof Graphics._createRenderer === "function" && !Graphics._createRenderer._pmzTexGc) {
                const _origCreateRenderer = Graphics._createRenderer;
                const wrappedCreateRenderer = function() {
                    const r = _origCreateRenderer.apply(this, arguments);
                    applyTexGcSettings((this && this._renderer) || r);
                    return r;
                };
                wrappedCreateRenderer._pmzTexGc = true;
                Graphics._createRenderer = wrappedCreateRenderer;
            }
        }
    }

    // 8b. MV ImageManager.gkdTrimCache (for MEMGUARD image cache trimming on MV 1.4- & 1.5+).
    const isLowMemOrSwapless = () => {
        try {
            const env = window.process && process.env;
            if (env && env.PMZ_DUAL_SCREEN === "1") return true;
            if (typeof require === "function") {
                const fs = require("fs");
                const mi = fs.readFileSync("/proc/meminfo", "utf8");
                const mTot = /^MemTotal:\s+(\d+)\s+kB/m.exec(mi);
                if (mTot && Number(mTot[1]) <= 1280 * 1024) return true;
                if (/^SwapTotal:\s+0\s+kB/m.test(mi)) return true;
            }
        } catch (e) {}
        return false;
    };
    let mvSharedIsBusy = null, mvSharedCollectLiveBitmaps = null, mvSharedEvictPixiCaches = null;
    if (window.ImageManager && typeof ImageManager.gkdTrimCache !== "function") {
        const mvLastUse = new Map();
        let mvUseTick = 0;
        if (typeof ImageManager.loadBitmap === "function") {
            const _origLoadBitmap = ImageManager.loadBitmap;
            ImageManager.loadBitmap = function(folder, filename) {
                if (filename) mvLastUse.set("img/" + folder + "/" + encodeURIComponent(filename) + ".png", ++mvUseTick);
                return _origLoadBitmap.apply(this, arguments);
            };
        }
        const mvIsBusy = b => !b || b._loadingState === "loading" || b._loadingState === "requesting" || (typeof b.isReady === "function" && !b.isReady());
        const mvBitmapPixels = b => (!mvIsBusy(b) ? ((b.width | 0) * (b.height | 0)) : 0);
        const mvCollectLiveBitmaps = () => {
            const live = new Set();
            try {
                const sm = window.SceneManager;
                if (sm && sm._backgroundBitmap) live.add(sm._backgroundBitmap);
                const visited = new Set();
                const addBmp = b => { if (b && typeof b === "object") live.add(b); };
                const walk = (node, depth) => {
                    if (!node || typeof node !== "object" || depth > 24 || visited.has(node)) return;
                    visited.add(node);
                    addBmp(node.bitmap);
                    addBmp(node.defaultBitmap);
                    addBmp(node._bitmap1);
                    addBmp(node._bitmap2);
                    if (Array.isArray(node._bitmaps)) {
                        for (const bm of node._bitmaps) addBmp(bm);
                    }
                    if (Array.isArray(node._cellSprites)) {
                        for (const cs of node._cellSprites) if (cs) walk(cs, depth + 1);
                    }
                    if (node._prevSprite) walk(node._prevSprite, depth + 1);
                    addBmp(node.windowskin);
                    addBmp(node._windowskin);
                    addBmp(node.contents);
                    if (node._windowBackSprite) addBmp(node._windowBackSprite.bitmap);
                    if (node._windowFrameSprite) addBmp(node._windowFrameSprite.bitmap);
                    if (node._windowContentsSprite) addBmp(node._windowContentsSprite.bitmap);
                    if (node._windowCursorSprite) addBmp(node._windowCursorSprite.bitmap);
                    if (node._downArrowSprite) addBmp(node._downArrowSprite.bitmap);
                    if (node._upArrowSprite) addBmp(node._upArrowSprite.bitmap);
                    if (node._pauseSignSprite) addBmp(node._pauseSignSprite.bitmap);
                    if (Array.isArray(node.children)) {
                        for (const ch of node.children) walk(ch, depth + 1);
                    }
                };
                if (sm) {
                    if (sm._scene) walk(sm._scene, 0);
                    if (sm._nextScene) walk(sm._nextScene, 0);
                    if (Array.isArray(sm._stack)) {
                        for (const sc of sm._stack) if (sc) walk(sc, 0);
                    }
                }
            } catch (e) {}
            return live;
        };
        const mvProtectedUrls = () => {
            const set = new Set();
            try {
                const enc = s => (window.Utils && typeof Utils.encodeURI === "function") ? Utils.encodeURI(s) : encodeURIComponent(s);
                const mk = (dir, name) => "img/" + dir + "/" + enc(name) + ".png";
                const addPic = name => {
                    if (!name) return;
                    set.add("img/pictures/" + name + ".png");
                    set.add(mk("pictures", name));
                };
                if (window.$gameMap && typeof $gameMap.mapId === "function" && $gameMap.mapId() > 0) {
                    const ts = typeof $gameMap.tileset === "function" ? $gameMap.tileset() : null;
                    if (ts && Array.isArray(ts.tilesetNames)) {
                        for (const n of ts.tilesetNames) if (n) set.add(mk("tilesets", n));
                    }
                    if (typeof $gameMap.parallaxName === "function" && $gameMap.parallaxName()) {
                        set.add(mk("parallaxes", $gameMap.parallaxName()));
                    }
                    const chars = [];
                    if (window.$gamePlayer) {
                        chars.push($gamePlayer);
                        if (typeof $gamePlayer.followers === "function" && $gamePlayer.followers() && Array.isArray($gamePlayer.followers()._data)) {
                            chars.push(...$gamePlayer.followers()._data);
                        }
                    }
                    if (typeof $gameMap.events === "function") chars.push(...$gameMap.events());
                    for (const c of chars) {
                        if (c && typeof c.characterName === "function" && c.characterName()) set.add(mk("characters", c.characterName()));
                    }
                }
                if (window.$gameParty && typeof $gameParty.members === "function") {
                    for (const a of $gameParty.members()) {
                        if (a && typeof a.faceName === "function" && a.faceName()) set.add(mk("faces", a.faceName()));
                        if (a && typeof a.characterName === "function" && a.characterName()) set.add(mk("characters", a.characterName()));
                    }
                }
                if (window.$gameScreen && Array.isArray($gameScreen._pictures)) {
                    for (const p of $gameScreen._pictures) {
                        if (!p) continue;
                        const op = typeof p.opacity === "function" ? p.opacity() : (p._opacity | 0);
                        const dur = p._duration | 0;
                        const tgt = p._targetOpacity | 0;
                        if (!(op > 0 || (dur > 0 && tgt > 0))) continue;
                        const name = typeof p.name === "function" ? p.name() : p._name;
                        if (name) addPic(name);
                    }
                }
            } catch (e) {}
            return set;
        };
        const mvEvictPixiCaches = (key, b) => {
            try {
                const u = window.PIXI && PIXI.utils;
                if (!u) return;
                const tc = u.TextureCache;
                const btc = u.BaseTextureCache;
                const cand = [];
                if (typeof key === "string" && key) {
                    cand.push(key);
                    const colonIdx = key.indexOf(":");
                    if (colonIdx > 0) cand.push(key.slice(0, colonIdx));
                }
                if (b && typeof b._url === "string" && b._url) cand.push(b._url);
                for (const c of cand) {
                    if (tc && tc[c]) delete tc[c];
                    if (btc && btc[c]) delete btc[c];
                }
            } catch (e) {}
            try {
                const tm = window.Graphics && Graphics._renderer && Graphics._renderer.textureManager;
                const bt = b && (b._baseTexture || b.__baseTexture);
                if (tm && bt && typeof tm.destroyTexture === "function") {
                    tm.destroyTexture(bt, false);
                }
            } catch (e) {}
        };
        mvSharedIsBusy = mvIsBusy;
        mvSharedCollectLiveBitmaps = mvCollectLiveBitmaps;
        mvSharedEvictPixiCaches = mvEvictPixiCaches;
        const mvSweepOrphanTextures = (liveBitmaps, isUrlProtected) => {
            let orphanDropped = 0;
            try {
                const tm = window.Graphics && Graphics._renderer && Graphics._renderer.textureManager;
                const managed = tm && Array.isArray(tm._managedTextures) ? tm._managedTextures : null;
                if (!managed || typeof tm.destroyTexture !== "function") return 0;
                const keepBts = new Set();
                const addBmpBt = b => {
                    if (!b || typeof b !== "object") return;
                    if (b._baseTexture) keepBts.add(b._baseTexture);
                    if (b.__baseTexture) keepBts.add(b.__baseTexture);
                };
                if (liveBitmaps) for (const b of liveBitmaps) addBmpBt(b);
                const ic = ImageManager._imageCache;
                if (ic && ic._items && typeof ic._items === "object") {
                    for (const k of Object.keys(ic._items)) addBmpBt(ic._items[k] && ic._items[k].bitmap);
                }
                if (ImageManager._cache && typeof ImageManager._cache === "object") {
                    for (const u of Object.keys(ImageManager._cache)) addBmpBt(ImageManager._cache[u]);
                }
                const u = window.PIXI && PIXI.utils;
                const tc = u && u.TextureCache;
                const btc = u && u.BaseTextureCache;
                for (const bt of managed.slice()) {
                    if (!bt || keepBts.has(bt)) continue;
                    const src = bt.source;
                    if (!src || src.tagName !== "IMG" || src.complete === false) continue;
                    if (!src._pix && ((src.width | 0) * (src.height | 0) < 400 * 300)) continue;
                    const srcUrl = String(src._src || bt.imageUrl || "");
                    if (srcUrl.indexOf("img/system/") === 0 || srcUrl.indexOf("img/tilesets/") === 0) continue;
                    if (srcUrl && isUrlProtected(srcUrl, null)) continue;
                    const ids = [];
                    if (srcUrl) ids.push(srcUrl);
                    if (bt.imageUrl && bt.imageUrl !== srcUrl) ids.push(bt.imageUrl);
                    if (Array.isArray(bt.textureCacheIds)) {
                        for (const id of bt.textureCacheIds) if (id) ids.push(id);
                    }
                    for (const id of ids) {
                        if (tc && tc[id]) delete tc[id];
                        if (btc && btc[id]) delete btc[id];
                    }
                    try { tm.destroyTexture(bt, false); } catch (e) {}
                    orphanDropped++;
                }
            } catch (e) {}
            return orphanDropped;
        };
        ImageManager.gkdTrimCache = function(budget) {
            ImageManager._pmzOrphanDrop = 0;
            const maxPx = (typeof budget === "number" && budget >= 0) ? budget : (6 * 1024 * 1024);
            const target = maxPx * 0.7;
            const liveBitmaps = mvCollectLiveBitmaps();
            const keep = mvProtectedUrls();
            const isUrlProtected = (key, b) => {
                if (typeof key === "string" && key.indexOf("img/system/") === 0) return true;
                if (b && typeof b._url === "string" && b._url.indexOf("img/system/") === 0) return true;
                if (keep.has(key)) return true;
                if (b && b._url && keep.has(b._url)) return true;
                for (const u of keep) if (typeof key === "string" && key.indexOf(u) === 0) return true;
                return false;
            };
            let dropped = 0;
            const ic = this._imageCache;
            if (ic && ic._items && typeof ic._items === "object") {
                const items = ic._items;
                const keys = Object.keys(items);
                let total = 0;
                for (const k of keys) total += mvBitmapPixels(items[k] && items[k].bitmap);
                if (total > maxPx) {
                    keys.sort((a, b) => ((items[a] && items[a].touch) || 0) - ((items[b] && items[b].touch) || 0));
                    for (const k of keys) {
                        if (total <= target) break;
                        const item = items[k];
                        const b = item && item.bitmap;
                        if (mvIsBusy(b)) continue;
                        if (liveBitmaps.has(b)) continue;
                        if (item.reservationId) continue;
                        if (typeof b.isReserved === "function" && b.isReserved()) continue;
                        if (isUrlProtected(k, b)) continue;
                        total -= mvBitmapPixels(b);
                        delete items[k];
                        mvEvictPixiCaches(k, b);
                        dropped++;
                    }
                }
            } else if (this._cache && typeof this._cache === "object") {
                const cache = this._cache;
                const urls = Object.keys(cache);
                let total = 0;
                for (const u of urls) total += mvBitmapPixels(cache[u]);
                if (total > maxPx) {
                    urls.sort((a, b) => (mvLastUse.get(a) || 0) - (mvLastUse.get(b) || 0));
                    for (const u of urls) {
                        if (total <= target) break;
                        const b = cache[u];
                        if (mvIsBusy(b)) continue;
                        if (liveBitmaps.has(b)) continue;
                        if (typeof b.isReserved === "function" && b.isReserved()) continue;
                        if (isUrlProtected(u, b)) continue;
                        total -= mvBitmapPixels(b);
                        delete cache[u];
                        mvLastUse.delete(u);
                        mvEvictPixiCaches(u, b);
                        dropped++;
                    }
                }
            }
            ImageManager._pmzOrphanDrop = mvSweepOrphanTextures(liveBitmaps, isUrlProtected);
            return dropped;
        };
    }

    // 8c. Unconditional PIXI cache cleanup on _truncateCache eviction + adaptive ImageCache.limit cap on low-memory/swapless devices.
    if (window.ImageCache) {
        const lowMem = isLowMemOrSwapless();
        const rawMpx = window.process && process.env && process.env.POCKETMZ_MV_CACHE_LIMIT_MPX;
        const parsedMpx = (rawMpx !== undefined && rawMpx !== "") ? parseFloat(rawMpx) : 10;
        const maxLimitPx = (Number.isFinite(parsedMpx) && parsedMpx > 0) ? Math.round(parsedMpx * 1000 * 1000) : (10 * 1000 * 1000);
        const clampImageCacheLimit = () => {
            if (!lowMem) return;
            if ((Number(ImageCache.limit) || 0) > maxLimitPx || !ImageCache.limit) {
                ImageCache.limit = maxLimitPx;
            }
        };
        clampImageCacheLimit();
        if (ImageCache.prototype && typeof ImageCache.prototype._truncateCache === "function" && !ImageCache.prototype._truncateCache._pmzCapped) {
            const _origTruncate = ImageCache.prototype._truncateCache;
            const wrappedTruncate = function() {
                clampImageCacheLimit();
                const items = this && this._items;
                let before = null;
                if (items && typeof items === "object") {
                    before = [];
                    for (const k of Object.keys(items)) before.push([k, items[k]]);
                }
                const r = _origTruncate.apply(this, arguments);
                if (before && before.length > 0) {
                    const evicted = [];
                    for (let i = 0; i < before.length; i++) {
                        const k = before[i][0], it = before[i][1];
                        if (items[k] !== it) evicted.push([k, it]);
                    }
                    if (evicted.length > 0) {
                        const liveBitmaps = mvSharedCollectLiveBitmaps ? mvSharedCollectLiveBitmaps() : null;
                        for (let i = 0; i < evicted.length; i++) {
                            const k = evicted[i][0], it = evicted[i][1];
                            const b = it && it.bitmap;
                            if (!b || (mvSharedIsBusy && mvSharedIsBusy(b)) || (liveBitmaps && liveBitmaps.has(b))) continue;
                            const url = (typeof b._url === "string" && b._url) ? b._url : (typeof k === "string" ? k : "");
                            if (url.indexOf("img/system/") === 0) continue;
                            if (mvSharedEvictPixiCaches) mvSharedEvictPixiCaches(k, b);
                        }
                    }
                }
                return r;
            };
            wrappedTruncate._pmzCapped = true;
            ImageCache.prototype._truncateCache = wrappedTruncate;
        }
        if (lowMem) {
            if (window.PluginManager && typeof PluginManager.setup === "function" && !PluginManager.setup._pmzCapped) {
                const _origPmSetup = PluginManager.setup;
                const wrappedPmSetup = function() {
                    const r = _origPmSetup.apply(this, arguments);
                    clampImageCacheLimit();
                    return r;
                };
                wrappedPmSetup._pmzCapped = true;
                PluginManager.setup = wrappedPmSetup;
            }
            if (window.Bitmap && Bitmap.prototype && typeof Bitmap.prototype._onLoad === "function" && !Bitmap.prototype._onLoad._pmzTruncOnLoad) {
                const _origOnLoad = Bitmap.prototype._onLoad;
                let truncBusy = false;
                const wrappedOnLoad = function() {
                    if (this._pmzPixPurged) this._pmzPixPurged = false;
                    const r = _origOnLoad.apply(this, arguments);
                    if (!truncBusy && (this.width | 0) > 0 && (this.height | 0) > 0 &&
                            window.ImageManager && ImageManager._imageCache &&
                            typeof ImageManager._imageCache._truncateCache === "function") {
                        truncBusy = true;
                        try { ImageManager._imageCache._truncateCache(); } catch (e) {} finally { truncBusy = false; }
                    }
                    return r;
                };
                wrappedOnLoad._pmzTruncOnLoad = true;
                Bitmap.prototype._onLoad = wrappedOnLoad;
            }
        }
    }

    // 8d. Direct _pix pixel read (when no __canvas) and scaled-canvas coordinate mapping (when __canvas is scaled).
    if (window.Bitmap && Bitmap.prototype) {
        const B = Bitmap.prototype;
        const readDirectPix = (bmp, x, y) => {
            if (!bmp) return null;
            if (!bmp.__canvas && bmp._image && bmp._image._pix && bmp._image._pix.data) {
                if (bmp._pmzPixPurged) bmp._pmzPixPurged = false;
                const pix = bmp._image._pix;
                const w = pix.width | 0, h = pix.height | 0;
                if (w <= 0 || h <= 0) return { oob: true, r: 0, g: 0, b: 0, a: 0 };
                const scale = (typeof bmp._pmzScale === "number" && bmp._pmzScale > 0) ? bmp._pmzScale
                    : ((typeof bmp._gkdScale === "number" && bmp._gkdScale > 0) ? bmp._gkdScale : 1);
                const px = Math.floor(x * scale), py = Math.floor(y * scale);
                if (px < 0 || py < 0 || px >= w || py >= h) return { oob: true, r: 0, g: 0, b: 0, a: 0 };
                const idx = (py * w + px) * 4;
                const d = pix.data;
                return { oob: false, r: d[idx] | 0, g: d[idx + 1] | 0, b: d[idx + 2] | 0, a: d[idx + 3] | 0 };
            }
            if (bmp.__canvas && bmp.__context && typeof bmp.__context.getImageData === "function") {
                const cw = bmp.__canvas.width | 0, ch = bmp.__canvas.height | 0;
                const lw = bmp.width | 0, lh = bmp.height | 0;
                if (cw > 0 && ch > 0 && lw > 0 && lh > 0 && (cw !== lw || ch !== lh)) {
                    const px = Math.max(0, Math.min(cw - 1, Math.floor(x * (cw / lw))));
                    const py = Math.max(0, Math.min(ch - 1, Math.floor(y * (ch / lh))));
                    const d = bmp.__context.getImageData(px, py, 1, 1).data;
                    return { oob: false, r: d[0] | 0, g: d[1] | 0, b: d[2] | 0, a: d[3] | 0 };
                }
            }
            if (!bmp.__canvas && (!bmp._image || !bmp._image._pix || (typeof bmp.isReady === "function" && !bmp.isReady()))) {
                if (bmp._pmzPixPurged === true && (typeof bmp.isReady !== "function" || bmp.isReady())) {
                    const lw = bmp.width | 0, lh = bmp.height | 0;
                    const ix = Math.floor(x), iy = Math.floor(y);
                    if (lw > 0 && lh > 0 && ix >= 0 && iy >= 0 && ix < lw && iy < lh) {
                        return { oob: false, r: 0, g: 0, b: 0, a: 255 };
                    }
                }
                return { oob: true, r: 0, g: 0, b: 0, a: 0 };
            }
            return null;
        };
        if (typeof B.getAlphaPixel === "function" && !B.getAlphaPixel._pmzDirect) {
            const _origGetAlpha = B.getAlphaPixel;
            const wrappedGetAlpha = function(x, y) {
                const p = readDirectPix(this, x, y);
                if (p) return p.a;
                return _origGetAlpha.apply(this, arguments);
            };
            wrappedGetAlpha._pmzDirect = true;
            B.getAlphaPixel = wrappedGetAlpha;
        }
        if (typeof B.getPixel === "function" && !B.getPixel._pmzDirect) {
            const _origGetPixel = B.getPixel;
            const toHex = n => (n < 16 ? "0" : "") + (n & 255).toString(16);
            const wrappedGetPixel = function(x, y) {
                const p = readDirectPix(this, x, y);
                if (p) return "#" + toHex(p.r) + toHex(p.g) + toHex(p.b);
                return _origGetPixel.apply(this, arguments);
            };
            wrappedGetPixel._pmzDirect = true;
            B.getPixel = wrappedGetPixel;
        }
    }
