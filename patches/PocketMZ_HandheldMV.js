/*:
 * @target MV
 * @plugindesc PocketMZ handheld (RPG Maker MV): gamepad via gptokeyb, light audio, 30/60 fps option, off-screen sprites (load last).
 * @author PocketMZ (GPL-3.0-only)
 *
 * @help
 * MV counterpart of PocketMZ_Handheld.js (that one is MZ only). Written against the MV 1.6 core
 * scripts (rpgtkoolmv/corescript); every part checks that what it changes exists.
 * - Gamepad: gptokeyb turns the pad into keys; the browser Gamepad API is ignored (no double input).
 * - Audio: AudioContext at 24 kHz, "playback" latency (less CPU and decoded-PCM memory).
 * - Options: frame rate 30 / 60 (default 30). At 30 only every other frame is drawn; game logic
 *   stays at 60, so the game runs at full speed.
 * - Off-screen event sprites are not drawn; their animation is updated every 15th frame.
 * MV's own image cache (ImageCache.limit, 10 Mpx) and texture GC are kept as they are.
 */
(() => {
    "use strict";
    if (!window.Utils || Utils.RPGMAKER_NAME !== "MV") return;

    if (window.process && process.env && process.env.POCKETMZ_COMPAT_MODE === "1") {
        for (const k of [
            "POCKETMZ_MAP_REFRESH_GUARD", "POCKETMZ_CLOSED_WIN_SKIP", "POCKETMZ_EMPTY_CHAR_SKIP",
            "POCKETMZ_EMPTY_PIC_SKIP", "POCKETMZ_TONEFILTER_FIX", "POCKETMZ_WIN_SCALE",
            "POCKETMZ_TILE_ATLAS", "POCKETMZ_SKIPBRANCH_CACHE",
            "POCKETMZ_EVENTS_CACHE", "POCKETMZ_EVENT_DEP_INDEX", "POCKETMZ_MZ_VISUAL_THROTTLE",
            "POCKETMZ_PCB_PROXY_CACHE", "POCKETMZ_MAPLIGHT_CACHE",
            "POCKETMZ_SOR_MINIMAP_FIX", "POCKETMZ_SELFSWITCH_CACHE", "POCKETMZ_CLAMP_OPT", "POCKETMZ_APNG_FAST",
            "POCKETMZ_MOG_PARTYHUD_FIX", "POCKETMZ_BLOOM_OPT", "POCKETMZ_ALPHAFILTER_SKIP"
        ]) {
            if (!process.env[k]) process.env[k] = "off";
        }
    }

    const AUDIO_SAMPLE_RATE = 24000;

    // 0. No page scrollbars (elements sized for a PC window can overflow the 640x480 screen)
// --- module: patches/src/common/viewport-stretch.js ---
    // No page scrollbars: the game is one canvas sized to the screen, but other elements sized
    // for a PC window (e.g. an error screen plugin's 1152 px error box) overflow the 640x480
    // screen and the browser shows scrollbars over the game.
    const noScroll = () => {
        for (const el of [document.documentElement, document.body]) if (el) el.style.overflow = "hidden";
    };
    noScroll();
    window.addEventListener("load", noScroll);
    // The game window is fullscreen. Plugins that fit a PC window to the game size
    // (YEP_CoreEngine: window.moveBy + window.resizeBy at start) would take it out of
    // fullscreen under sway and leave it tiled next to ES at half the screen.
    for (const k of ["resizeBy", "resizeTo", "moveBy", "moveTo"]) {
        try { window[k] = function() {}; } catch (e) {}
    }
    // Always fit the game to the screen: the engines stretch only under NW.js or on phones, so in
    // a plain browser (WPE WebKit) the canvas stayed at game size, cropped, and render scale was 1.
    if (window.Graphics) {
        Graphics._defaultStretchMode = function() { return true; };
        Graphics._stretchEnabled = true;
    }
    const pmzNormDisp = m => (m === "cover" || m === "integer" ? m : "fit");
    const pmzComputeDisplayRect = (winW, winH, gw, gh, mode) => {
        winW = Math.max(1, Number(winW) || 640);
        winH = Math.max(1, Number(winH) || 480);
        gw = Math.max(1, Number(gw) || winW);
        gh = Math.max(1, Number(gh) || winH);
        const m = pmzNormDisp(mode);
        if (m === "cover") {
            return {
                mode: "cover", effectiveMode: "cover", k: 0,
                w: winW, h: winH, left: 0, top: 0,
                realScale: Math.max(winW / gw, winH / gh), pixelated: false,
            };
        }
        if (m === "integer") {
            const k = Math.floor(Math.min(winW / gw, winH / gh));
            if (k >= 1) {
                const w = gw * k, h = gh * k;
                return {
                    mode: "integer", effectiveMode: "integer", k,
                    w, h, left: Math.round((winW - w) / 2), top: Math.round((winH - h) / 2),
                    realScale: k, pixelated: true,
                };
            }
        }
        const s = Math.min(winW / gw, winH / gh);
        const w = Math.round(gw * s), h = Math.round(gh * s);
        return {
            mode: m, effectiveMode: "fit", k: 0,
            w, h, left: Math.round((winW - w) / 2), top: Math.round((winH - h) / 2),
            realScale: s, pixelated: false,
        };
    };
    const penvDisp = (window.process && process.env) || {};
    let pmzDisplayMode = pmzNormDisp(penvDisp.POCKETMZ_ES_DISPLAY_MODE || penvDisp.POCKETMZ_DISPLAY_MODE || "fit");
    window.PMZ_computeDisplayRect = pmzComputeDisplayRect;
    if (window.Graphics && !Graphics._pmzDisplayPatched) {
        Graphics._pmzDisplayPatched = true;
        const _origCenter = Graphics._centerElement;
        const winSize = g => {
            const w = (g._stretchWidth ? g._stretchWidth() : 0) || window.innerWidth || 640;
            const h = (g._stretchHeight ? g._stretchHeight() : 0) || window.innerHeight || 480;
            return [Math.max(1, w), Math.max(1, h)];
        };
        Graphics._updateRealScale = function() {
            if (!this._isStretchMode || this._isStretchMode()) {
                const [winW, winH] = winSize(this);
                const r = pmzComputeDisplayRect(winW, winH, this._width, this._height, pmzDisplayMode);
                this._realScale = r.realScale;
            } else {
                this._realScale = 1;
            }
        };
        Graphics._centerElement = function(element) {
            if (element !== this._canvas) {
                if (_origCenter) return _origCenter.call(this, element);
                return;
            }
            const [winW, winH] = winSize(this);
            const r = pmzComputeDisplayRect(winW, winH, this._width, this._height, pmzDisplayMode);
            if (document.body && document.body.style) document.body.style.overflow = "hidden";
            element.style.position = "absolute";
            element.style.margin = "0";
            element.style.left = r.left + "px";
            element.style.top = r.top + "px";
            element.style.right = "auto";
            element.style.bottom = "auto";
            element.style.width = r.w + "px";
            element.style.height = r.h + "px";
            element.style.imageRendering = r.pixelated ? "pixelated" : (window.PMZ_SMOOTH === false ? "pixelated" : "auto");
        };
        Graphics.pageToCanvasX = function(x) {
            if (!this._canvas) return 0;
            const rect = this._canvas.getBoundingClientRect ? this._canvas.getBoundingClientRect() : null;
            const left = rect ? rect.left : (this._canvas.offsetLeft || 0);
            const w = (rect && rect.width) ? rect.width : (parseFloat(this._canvas.style && this._canvas.style.width) || this._canvas.offsetWidth || this._width || 1);
            return Math.round((x - left) * (this._width / Math.max(1, w)));
        };
        Graphics.pageToCanvasY = function(y) {
            if (!this._canvas) return 0;
            const rect = this._canvas.getBoundingClientRect ? this._canvas.getBoundingClientRect() : null;
            const top = rect ? rect.top : (this._canvas.offsetTop || 0);
            const h = (rect && rect.height) ? rect.height : (parseFloat(this._canvas.style && this._canvas.style.height) || this._canvas.offsetHeight || this._height || 1);
            return Math.round((y - top) * (this._height / Math.max(1, h)));
        };
    }
    const _prevApplyDisplayMode = typeof window.PMZ_applyDisplayMode === "function" ? window.PMZ_applyDisplayMode : null;
    window.PMZ_applyDisplayMode = function(mode) {
        pmzDisplayMode = pmzNormDisp(mode);
        if (_prevApplyDisplayMode) _prevApplyDisplayMode(pmzDisplayMode);
        if (window.Graphics && typeof Graphics._updateAllElements === "function") {
            Graphics._updateAllElements();
        }
        window.PMZ_FORCE_REDRAW = true;
        return pmzDisplayMode;
    };
    // Start sends Escape again (cancel / menu); quitting is F2 + Start (pocketmz-hotkeys.py ->
    // PocketMZ_Menu.js). End stays an alias of Escape for button maps made while Start sent End.
    if (window.Input && Input.keyMapper) Input.keyMapper[35] = "escape";
// --- module: patches/src/handheld-mv/10-input-audio-fps.js ---
    // 1. Gamepad
    if (window.Input && Input._updateGamepadState) Input._updateGamepadState = function() {};

    // 2. Audio
    if (window.WebAudio && WebAudio._createContext) {
        WebAudio._createContext = function() {
            try {
                const AC = window.AudioContext || window.webkitAudioContext;
                this._context = new AC({ sampleRate: AUDIO_SAMPLE_RATE, latencyHint: "playback" });
            } catch (e) {
                try { this._context = new (window.AudioContext || window.webkitAudioContext)(); }
                catch (e2) { this._context = null; }
            }
        };
    }

    // 3. Frame rate option
    const FPS_KEY = "gkdFrameRate";
    const fpsLabel = () => {
        const loc = String((window.$dataSystem && $dataSystem.locale) || "ja");
        return loc.startsWith("ja") ? "画面フレームレート" : loc.startsWith("zh") ? "画面帧率" : "Frame Rate";
    };
    // default for games whose config has no choice yet: PocketMZ settings (POCKETMZ_DEFAULT_FPS)
    // ES explicit override (POCKETMZ_ES_FPS) forces runtime fps without overwriting saved config.
    const DEFAULT_FPS = window.process && process.env && process.env.POCKETMZ_DEFAULT_FPS === "60" ? 60 : 30;
    const ES_FPS = window.process && process.env && (process.env.POCKETMZ_ES_FPS === "60" ? 60 : process.env.POCKETMZ_ES_FPS === "30" ? 30 : 0);
    ConfigManager[FPS_KEY] = ES_FPS || DEFAULT_FPS;
    const _makeData = ConfigManager.makeData;
    ConfigManager.makeData = function() {
        const config = _makeData.call(this);
        config[FPS_KEY] = (ES_FPS && !this._gkdUserChangedFps && this._gkdSavedFrameRate) ? this._gkdSavedFrameRate : this[FPS_KEY];
        return config;
    };
    const _applyData = ConfigManager.applyData;
    ConfigManager.applyData = function(config) {
        _applyData.call(this, config);
        const savedFps = config[FPS_KEY] === 60 ? 60 : config[FPS_KEY] === 30 ? 30 : DEFAULT_FPS;
        this._gkdSavedFrameRate = savedFps;
        this[FPS_KEY] = ES_FPS || savedFps;
    };
    if (window.Window_Options && Window_Options.prototype.addGeneralOptions) {
        const W = Window_Options.prototype;
        const _add = W.addGeneralOptions;
        W.addGeneralOptions = function() { _add.call(this); this.addCommand(fpsLabel(), FPS_KEY); };
        const _status = W.statusText;
        W.statusText = function(i) { return this.commandSymbol(i) === FPS_KEY ? String(ConfigManager[FPS_KEY]) : _status.call(this, i); };
        const toggle = function() {
            ConfigManager[FPS_KEY] = ConfigManager[FPS_KEY] === 60 ? 30 : 60;
            ConfigManager._gkdUserChangedFps = true;
            ConfigManager._gkdSavedFrameRate = ConfigManager[FPS_KEY];
            this.redrawItem(this.findSymbol(FPS_KEY));
            SoundManager.playCursor();
        };
        for (const k of ["processOk", "cursorRight", "cursorLeft"]) {
            const f = W[k];
            W[k] = function() { if (this.commandSymbol(this.index()) === FPS_KEY) toggle.call(this); else f.apply(this, arguments); };
        }
    }
    // MV draws every requestAnimationFrame (Graphics.render, with its own skipping when slow).
    // At 30: skip by time (not parity), keeping frameCount and the FPS meter consistent.
    if (window.Graphics && Graphics.render) {
        const _render = Graphics.render;
        let last = 0;
        Graphics.render = function(stage) {
            if (ConfigManager[FPS_KEY] !== 60) {
                const now = performance.now();
                if (now - last < 1000 / 30 - 6) { this.frameCount++; this._rendered = false; return; }
                last = now;
            }
            _render.call(this, stage);
        };
    }

    // 4. Off-screen & empty-graphic character sprites (same as PocketMZ_Handheld.js section 9)
    const CULL_X = 200, CULL_TOP = 192, CULL_BOTTOM = 400, CULL_REFRESH = 15;
    const EMPTY_CHAR_SKIP = String((window.process && process.env && process.env.POCKETMZ_EMPTY_CHAR_SKIP) || "on").toLowerCase() !== "off";
    if (window.Sprite_Character) {
        const _update = Sprite_Character.prototype.update;
        Sprite_Character.prototype.update = function() {
            const c = this._character;
            if (c) {
                if (EMPTY_CHAR_SKIP && this._characterName === "" && !this._tileId &&
                    !c._animationId && !c._balloonId &&
                    (!this._animationSprites || this._animationSprites.length === 0) &&
                    !this._balloonSprite && (!this.children || this.children.length === 0) &&
                    c.characterName && !c.characterName() && !c.tileId()) {
                    if (!this._gkdEmpty) { this._gkdEmpty = true; this._gkdEmptySkip = CULL_REFRESH - ((this.spriteId || 0) % CULL_REFRESH); }
                    this.visible = false;
                    if (--this._gkdEmptySkip <= 0) {
                        this._gkdEmptySkip = CULL_REFRESH;
                        _update.call(this);
                        if (!c.characterName() && !c.tileId()) this.visible = false;
                    }
                    return;
                }
                this._gkdEmpty = false;
                if (c.screenX) {
                    const x = c.screenX();
                    let off = x < -CULL_X || x > Graphics.width + CULL_X;
                    if (!off) {
                        const y = c.screenY();
                        off = y < -CULL_TOP || y > Graphics.height + CULL_BOTTOM;
                    }
                    if (off) {
                        if (!this._gkdOff) { this._gkdOff = true; this._gkdSkip = CULL_REFRESH - ((this.spriteId || 0) % CULL_REFRESH); }
                        if (--this._gkdSkip <= 0) {
                            this._gkdSkip = CULL_REFRESH;
                            _update.call(this);
                        }
                        this.visible = false;
                        return;
                    }
                    this._gkdOff = false;
                }
            }
            _update.call(this);
        };
    }

    // 5. Render at screen size (same idea as PocketMZ_Handheld.js section 12, for PIXI v4).
    //    MV draws at the game's own size (e.g. 1080x720) and the browser scales the canvas down
    //    to the 640x480 screen. Here the renderer gets resolution = the display scale, so the
    //    WebGL buffer is already screen-sized. Game coordinates are unchanged.
    //    POCKETMZ_RENDER_SCALE (games/<id>/env or the settings): "off" = full size, a number = fixed.
    const RS_ENV = String((window.process && process.env && (process.env.POCKETMZ_ES_RENDER_SCALE || process.env.POCKETMZ_RENDER_SCALE)) || "auto");
    const fixed = parseFloat(RS_ENV);
    const getScaleMode = () => {
        const gm = globalThis.__pmzRenderScaleMode;
        if (gm === "native" || gm === "0.75" || gm === "screen") return gm;
        if (RS_ENV === "native" || RS_ENV === "0.75") return RS_ENV;
        return "screen";
    };
    const renderScale = g => {
        const mode = getScaleMode();
        if (mode === "native") return 1;
        if (mode === "0.75") return 0.75;
        if (RS_ENV === "off" || RS_ENV === "1") return 1;
        const s = isFinite(fixed) ? fixed : g._realScale;
        return Math.min(1, Math.max(0.25, Math.round((s || 1) * 1000) / 1000));
    };
    const webgl = R => R && R.rootRenderTarget && R.gl;
    const patchFilters = R => {
        const FM = R && R.filterManager && Object.getPrototypeOf(R.filterManager);
        if (!FM || !FM.pushFilter || FM._pmzPatched) return;
        FM._pmzPatched = true;
        if (FM.freePotRenderTarget) FM.freePotRenderTarget = function(rt) {
            const w = Math.round(rt.size.width * rt.resolution), h = Math.round(rt.size.height * rt.resolution);
            const key = (w & 0xFFFF) << 16 | h & 0xFFFF;
            (this.pool[key] || (this.pool[key] = [])).push(rt);
        };
        const _push = FM.pushFilter;
        FM.pushFilter = function(target, filters) {
            const r = this.renderer.resolution;
            if (r < 1 && filters) for (let i = 0; i < filters.length; i++) {
                if (filters[i] && filters[i].resolution > r) filters[i].resolution = r;
            }
            return _push.apply(this, arguments);
        };
    };
    Graphics._updateRenderer = function() {
        const R = this._renderer;
        if (!R) return;
        patchFilters(R);
        if (webgl(R)) {
            const r = renderScale(this);
            if (R.resolution !== r) {
                R.resolution = r;
                R.rootRenderTarget.resolution = r;
                R.rootRenderTarget.size.width = -1;
            }
        }
        R.resize(this._width, this._height);
    };
    Graphics._updateCanvas = function() {
        const R = this._renderer, r = webgl(R) ? R.resolution : renderScale(this);
        this._canvas.width = Math.round(this._width * r);
        this._canvas.height = Math.round(this._height * r);
        this._canvas.style.zIndex = 1;
        this._centerElement(this._canvas);
    };
    const rebuildActiveWindows = () => {
        try {
            const sm = window.SceneManager;
            const sc = sm && sm._scene;
            if (!sc || !window.Window) return;
            const want = typeof window._pmzWinScale === "function" ? window._pmzWinScale() : 0;
            const seen = new Set();
            const walk = (node, depth) => {
                if (!node || typeof node !== "object" || seen.has(node) || depth > 12) return;
                seen.add(node);
                if (node instanceof Window) {
                    const ccs = node.contents ? (node.contents._pmzCS || 0) : want;
                    const bcs = node._windowBackSprite && node._windowBackSprite.bitmap ? (node._windowBackSprite.bitmap._pmzCS || 0) : want;
                    const fcs = node._windowFrameSprite && node._windowFrameSprite.bitmap ? (node._windowFrameSprite.bitmap._pmzCS || 0) : want;
                    if (ccs !== want && typeof node.createContents === "function") {
                        try {
                            node.createContents();
                            if (typeof node.refresh === "function") node.refresh();
                        } catch (_) {}
                    }
                    if ((ccs !== want || bcs !== want || fcs !== want) && typeof node._refreshAllParts === "function") {
                        try { node._refreshAllParts(); } catch (_) {}
                    }
                }
                const ch = node.children;
                if (Array.isArray(ch)) for (let i = 0; i < ch.length; i++) walk(ch[i], depth + 1);
            };
            walk(sc, 0);
        } catch (_) {}
    };
    window.PMZ_applyRenderScale = mode => {
        globalThis.__pmzRenderScaleMode = (mode === "native" || mode === "0.75") ? mode : "screen";
        if (typeof window.PMZ_applyRenderScaleHost === "function") window.PMZ_applyRenderScaleHost(globalThis.__pmzRenderScaleMode);
        try { if (typeof Graphics._updateAllElements === "function") Graphics._updateAllElements(); } catch (e) {}
        rebuildActiveWindows();
    };
    const _render = Graphics.render;
    let rsTick = 0;
    Graphics.render = function(stage) {
        if (++rsTick >= 30) {
            rsTick = 0;
            const R = this._renderer;
            if (webgl(R) && (this._realScale > 0 || getScaleMode() !== "screen") && R.resolution !== renderScale(this)) this._updateAllElements();
        }
        return _render.call(this, stage);
    };
// --- module: patches/src/handheld-mv/20-img-scale.js ---
    // 6. Large images kept at screen resolution (same idea as PocketMZ_Handheld.js section 17).
    //    MV decodes an image when it is first used (Bitmap#decode) and draws from _image, making a
    //    full-size canvas only when something draws into the bitmap. Large pictures / title
    //    images are drawn into a canvas at the display scale at decode time; the PIXI v4 texture
    //    keeps the game size (width/height) with realWidth/realHeight = the small canvas.
    //    Parallaxes and battlebacks (TilingSprite) are left as they are.
    //    POCKETMZ_IMG_SCALE: "off", or a factor on the display scale.
    //    The downscaled images are also kept in pmz-cache/ next to index.html (see IMG_CACHE below):
    //    the next time the small PNG is requested instead of the original (no full-size decode).
    //    POCKETMZ_IMG_CACHE=off disables that; window.PMZ_IMG.prebuild(dirs, onProgress) fills it.
    const IMG_ENV = String((window.process && process.env && process.env.POCKETMZ_IMG_SCALE) || "auto");
    const IMG_DIRS = /img\/(pictures|titles1|titles2|enemies|sv_enemies|faces)\//;
    const IMG_MIN_PIXELS = 400 * 300;
    if (IMG_ENV !== "off" && RS_ENV !== "off" && window.Bitmap && Bitmap.prototype.decode && window.PIXI) {
        const factor = isFinite(parseFloat(IMG_ENV)) ? parseFloat(IMG_ENV) : 1;
        const imgScale = () => Math.round(Math.min(1, (Graphics._realScale || 1) * factor) * 1000) / 1000;
        const PMZ_IMG = window.PMZ_IMG = { count: 0, saved: 0, upscaled: 0, cacheHits: 0, cacheSaved: 0, cacheBytes: 0, cacheOff: "" };
        const B = Bitmap.prototype;
        const small = b => b._pmzScale && !b.__canvas && b._image;
        // engine side of the cache: which file is read for a url, how a bitmap is loaded / released
        // (an encrypted image is img/..../name.rpgmvp: Decrypter.extToEncryptExt)
        const ENG = {
            isEnc: url => !!(window.Decrypter && Decrypter.hasEncryptedImages && !Decrypter.checkImgIgnore(url)),
            encFile: full => Decrypter.extToEncryptExt(full),
            encExt: ".rpgmvp",
            defaultDirs: ["pictures", "titles1", "titles2", "enemies", "sv_enemies", "faces"],
            load: (dir, base) => Bitmap.load("img/" + dir + "/" + base + ".png"),
            release: b => {
                try {
                    if (b.__baseTexture) { b.__baseTexture.destroy(); b.__baseTexture = null; }
                    const im = b._image;
                    if (im) {
                        if (im.tagName === "IMG") im.src = "";
                        if (im.tagName === "CANVAS" || im.tagName === "IMG") im.width = im.height = 0;
                    }
                    b._image = null;
                    if (b.__canvas) { b.__canvas.width = b.__canvas.height = 0; b.__canvas = null; b.__context = null; }
                } catch (e) { /* gone anyway */ }
            }
        };
        // Persistent cache of the downscaled images: <page dir>/pmz-cache/<url path>.pmz-<W>x<H>-<w>x<h>-<size>-<mtime>.png
        // (page dir = folder of index.html; W x H original, w x h cached, size / mtime of the source file).
        // A changed source or display scale gives another name, so stale files are just not used.
        // Nothing is ever written outside pmz-cache, and only after IMG_CACHE.prepare() has checked that
        // pmz-cache is a real directory inside the thin copy (the asset folders there link to the original game).
        // POCKETMZ_IMG_CACHE=off disables reading and writing.
        const IMG_CACHE = (() => {
            const C = { fs: null, path: null, pageDir: "", root: "", read: false, write: false, ready: false, checked: false,
                        dirs: new Map(), stats: new Map(), bad: new Set(), queued: new Set(), queue: [], busy: false,
                        // no-op defaults: the cache is off (POCKETMZ_IMG_CACHE=off, or no Node fs in a plain browser)
                        prepare: () => false, lookup: () => null, save: () => {}, idle: () => Promise.resolve(),
                        dims: () => { throw new Error("no image cache"); } };
            const off = why => { C.write = false; C.queue.length = 0; if (!PMZ_IMG.cacheOff) PMZ_IMG.cacheOff = why; };
            try {
                if (String((window.process && process.env && process.env.POCKETMZ_IMG_CACHE) || "on").toLowerCase() === "off") {
                    PMZ_IMG.cacheOff = "POCKETMZ_IMG_CACHE=off";
                    return C;
                }
                C.fs = require("fs"); C.path = require("path");
                C.rfs = (window.require && window.require("fs")) || C.fs;
                C.pageDir = C.path.dirname(process.mainModule.filename);
                C.root = C.path.join(C.pageDir, "pmz-cache");
                C.read = C.write = true;
            } catch (e) { PMZ_IMG.cacheOff = "no node fs: " + (e && e.message); return C; }
            const rfs = C.rfs || C.fs;

            const inside = (p, base) => p.startsWith(base + C.path.sep);
            const srcFile = full => ENG.isEnc(full) ? ENG.encFile(full) : full;
            const relOf = url => {
                let p;
                try { p = decodeURIComponent(String(url)); } catch (e) { return null; }
                if (!/^img\/[^?#\\:]+\.png$/i.test(p)) return null;
                const segs = p.split("/");
                if (segs.some(sg => !sg || sg === "." || sg === "..")) return null;
                return { full: p, dir: segs.slice(0, -1).join("/"), file: segs[segs.length - 1] };
            };
            const srcStat = rel => {
                if (C.stats.has(rel.full)) return C.stats.get(rel.full);
                let r = null;
                try {
                    const st = rfs.statSync(C.path.join(C.pageDir, srcFile(rel.full)));
                    if (st.isFile()) r = { size: st.size, mtime: Math.round(st.mtimeMs) };
                } catch (e) { /* source missing */ }
                C.stats.set(rel.full, r);
                return r;
            };
            const listing = dir => {
                let l = C.dirs.get(dir);
                if (!l) {
                    try { l = C.fs.readdirSync(C.path.join(C.root, dir)); } catch (e) { l = []; }
                    C.dirs.set(dir, l);
                }
                return l;
            };

            // The write checks (once, before the first write): the page dir is not a symlink and lies
            // inside the thin copy root (nw.__dirname), pmz-cache is a real directory made directly in
            // it and its real path stays inside the page dir.
            C.prepare = () => {
                if (C.ready) return true;
                if (!C.write || C.checked) return false;
                C.checked = true;
                try {
                    const fs = C.fs;
                    let pageSt = null;
                    try { pageSt = fs.lstatSync(C.pageDir); } catch (e) {}
                    if (!pageSt) { fs.mkdirSync(C.pageDir, { recursive: true }); pageSt = fs.lstatSync(C.pageDir); }
                    if (pageSt.isSymbolicLink()) throw new Error("page dir is a symlink");
                    const pageReal = fs.realpathSync(C.pageDir);
                    if (typeof nw === "undefined" || !nw.__dirname) throw new Error("no nw.__dirname");
                    const nwReal = fs.realpathSync(nw.__dirname);
                    if (pageReal !== nwReal && !inside(pageReal, nwReal)) throw new Error("page dir is outside the app dir");
                    let st = null;
                    try { st = fs.lstatSync(C.root); } catch (e) { /* not there yet */ }
                    if (!st) fs.mkdirSync(C.root);
                    else if (!st.isDirectory()) throw new Error("pmz-cache is not a real directory");
                    if (!inside(fs.realpathSync(C.root), pageReal)) throw new Error("pmz-cache resolves outside the page dir");
                    C.ready = true;
                } catch (e) { off("write disabled: " + (e && e.message)); }
                return C.ready;
            };
            // sub folders of pmz-cache, one level at a time, never through a symlink
            const ensureDir = relDir => {
                let cur = C.root;
                for (const seg of relDir.split("/")) {
                    cur = C.path.join(cur, seg);
                    let st = null;
                    try { st = C.fs.lstatSync(cur); } catch (e) { /* new */ }
                    if (!st) C.fs.mkdirSync(cur);
                    else if (!st.isDirectory()) throw new Error("not a real directory: " + seg);
                }
                if (!inside(C.fs.realpathSync(cur), C.fs.realpathSync(C.root))) throw new Error("outside pmz-cache");
                return cur;
            };

            // cache entry for this url at the current display scale, or null
            C.lookup = url => {
                try {
                    if (!C.read || window.PMZ_IMG_OFF || C.bad.has(url)) return null;
                    const s = imgScale();
                    if (s > 0.9) return null;
                    const rel = relOf(url);
                    const src = rel && srcStat(rel);
                    if (!src) return null;
                    const prefix = rel.file + ".pmz-";
                    for (const n of listing(rel.dir)) {
                        if (!n.startsWith(prefix)) continue;
                        const m = /^(\d+)x(\d+)-(\d+)x(\d+)-(\d+)-(\d+)\.png$/.exec(n.slice(prefix.length));
                        if (!m || +m[5] !== src.size || +m[6] !== src.mtime) continue;
                        const W = +m[1], H = +m[2], sw = +m[3], sh = +m[4];
                        if (W * H < IMG_MIN_PIXELS || sw !== Math.max(1, Math.round(W * s)) || sh !== Math.max(1, Math.round(H * s))) continue;
                        return { W, H, sw, sh, src: ["pmz-cache"].concat(rel.dir.split("/"), [n]).map(encodeURIComponent).join("/") };
                    }
                } catch (e) { /* no cache */ }
                return null;
            };

            // save queue: one file at a time, started from setTimeout
            const fail = (e, tmp) => {
                off("write failed: " + (e && e.message));
                try { C.fs.unlinkSync(tmp); } catch (e2) { /* nothing to remove */ }
            };
            const encodeJobCanvas = (job, onBlob) => {
                const cv = job.canvas;
                if (cv && cv._pix && cv._pix.data && cv._pix.width === job.sw && cv._pix.height === job.sh) {
                    const tc = document.createElement("canvas");
                    tc.width = job.sw; tc.height = job.sh;
                    const tctx = tc.getContext && tc.getContext("2d");
                    if (!tctx || typeof tctx.createImageData !== "function" || typeof tctx.putImageData !== "function") {
                        tc.width = 0; tc.height = 0;
                        return onBlob(null);
                    }
                    const id = tctx.createImageData(job.sw, job.sh);
                    id.data.set(cv._pix.data);
                    tctx.putImageData(id, 0, 0);
                    tc.toBlob(blob => { tc.width = 0; tc.height = 0; onBlob(blob); }, "image/png");
                    return;
                }
                if (!cv || cv.width !== job.sw || cv.height !== job.sh) return onBlob(null);
                cv.toBlob(onBlob, "image/png");
            };
            const run = job => {
                const done = () => { C.queued.delete(job.key); C.busy = false; pump(); };
                try {
                    if (!C.prepare()) return done();
                    encodeJobCanvas(job, blob => {
                        if (!blob) return done();
                        blob.arrayBuffer().then(ab => {
                            const buf = Buffer.from(ab);
                            if (!buf || buf.length === 0) return done();
                            const fin = C.path.join(ensureDir(job.rel.dir), job.name), tmp = fin + ".tmp";
                            if (C.fs.existsSync(fin)) return done();
                            C.fs.writeFile(tmp, buf, e1 => {
                                if (e1) { fail(e1, tmp); return done(); }
                                C.fs.rename(tmp, fin, e2 => {
                                    if (e2) fail(e2, tmp);
                                    else {
                                        PMZ_IMG.cacheSaved++; PMZ_IMG.cacheBytes += buf.length;
                                        listing(job.rel.dir).push(job.name);
                                    }
                                    done();
                                });
                            });
                        }).catch(e => { off("write failed: " + (e && e.message)); done(); });
                    });
                } catch (e) { off("write failed: " + (e && e.message)); done(); }
            };
            const pump = () => {
                if (C.busy || !C.queue.length) return;
                C.busy = true;
                setTimeout(() => run(C.queue.shift()), 100);
            };
            // queue the freshly made small canvas or _pix IMG of this url (w x h = original size)
            C.save = (url, w, h, canvas) => {
                try {
                    if (!C.write || window.PMZ_IMG_OFF || !canvas) return false;
                    const sw = (canvas._pix && canvas._pix.width) || canvas.width;
                    const sh = (canvas._pix && canvas._pix.height) || canvas.height;
                    if (!(sw > 0 && sh > 0)) return false;
                    const rel = relOf(url);
                    const src = rel && srcStat(rel);
                    if (!src) return false;
                    const name = `${rel.file}.pmz-${w}x${h}-${sw}x${sh}-${src.size}-${src.mtime}.png`;
                    const key = rel.dir + "/" + name;
                    if (C.queued.has(key) || listing(rel.dir).includes(name)) return false;
                    C.queued.add(key);
                    C.queue.push({ rel, name, key, canvas, sw, sh });
                    pump();
                    return true;
                } catch (e) { off("write failed: " + (e && e.message)); return false; }
            };
            C.idle = () => new Promise(res => { const t = () => (C.busy || C.queue.length) ? setTimeout(t, 50) : res(); t(); });
            // size of a source image from its PNG header (the 16 byte header and the encrypted first
            // 16 bytes come before IHDR width / height), without decoding anything
            C.dims = url => {
                const rel = relOf(url);
                if (!rel) return null;
                const enc = ENG.isEnc(rel.full);
                let fp = C.path.join(C.pageDir, srcFile(rel.full));
                if (rfs !== C.fs && typeof rfs.realpathSync === "function") {
                    try { fp = rfs.realpathSync(fp); } catch (e) {}
                }
                const fd = rfs.openSync(fp, "r");
                try {
                    const b = Buffer.alloc(40), o = enc ? 32 : 16;
                    if (rfs.readSync(fd, b, 0, 40, 0) < o + 8) return null;
                    const w = b.readUInt32BE(o), h = b.readUInt32BE(o + 4);
                    return w > 0 && h > 0 && w < 65536 && h < 65536 ? { w, h } : null;
                } finally { rfs.closeSync(fd); }
            };
            return C;
        })();

        // One-time "precompile": load every large image of these img folders, one at a time, and let
        // the normal path write the cache files. Resolves {total, built, skipped, failed, error}.
        PMZ_IMG.prebuild = (dirs, onProgress) => new Promise(resolve => {
            const res = { total: 0, built: 0, skipped: 0, failed: 0, error: "" };
            const list = [];
            let i = 0;
            const report = file => {
                try { if (onProgress) onProgress({ done: i, total: res.total, file, built: res.built, skipped: res.skipped, failed: res.failed }); }
                catch (e) { /* the caller's problem */ }
            };
            const finish = err => { if (err) res.error = err; resolve(res); };
            try {
                if (!IMG_CACHE.read || window.PMZ_IMG_OFF) return finish(PMZ_IMG.cacheOff || "image scaling is off");
                if (imgScale() > 0.9) return finish("display scale too large to need a cache");
                if (!IMG_CACHE.prepare()) return finish(PMZ_IMG.cacheOff || "cache is not writable");
                for (let d of (dirs && dirs.length ? dirs : ENG.defaultDirs)) {
                    d = String(d).replace(/^img\//, "").replace(/\/+$/, "");
                    if (!/^[\w-]+$/.test(d)) continue;
                    let names = [];
                    try { names = (IMG_CACHE.rfs || IMG_CACHE.fs).readdirSync(IMG_CACHE.path.join(IMG_CACHE.pageDir, "img", d)); } catch (e) { continue; }
                    for (const n of names.sort()) {
                        const ext = ENG.isEnc("img/" + d + "/" + n.replace(/\.[^.]*$/, ".png")) ? ENG.encExt : ".png";
                        if (!n.toLowerCase().endsWith(ext.toLowerCase())) continue;
                        list.push({ dir: d, base: n.slice(0, n.length - ext.length) });
                    }
                }
            } catch (e) { return finish("prebuild: " + (e && e.message)); }
            res.total = list.length;
            const step = it => new Promise(done => {
                try {
                    const url = "img/" + it.dir + "/" + it.base + ".png";
                    let d = null;
                    try { d = IMG_CACHE.dims(url); } catch (e) { /* unknown: try loading it */ }
                    if (IMG_CACHE.lookup(url) || (d && d.w * d.h < IMG_MIN_PIXELS)) { res.skipped++; return done(); }
                    const saved0 = PMZ_IMG.cacheSaved, bmp = ENG.load(it.dir, it.base);
                    let n = 0;
                    const poll = () => {
                        const st = bmp._loadingState;
                        if (st === "loaded") {
                            // the save needs the small canvas: release the bitmap only after the queue is empty
                            IMG_CACHE.idle().then(() => {
                                if (PMZ_IMG.cacheSaved > saved0) res.built++; else res.skipped++;
                                ENG.release(bmp); done();
                            });
                        } else if (st === "error" || ++n > 600) {
                            res.failed++; ENG.release(bmp); done();
                        } else setTimeout(poll, 50);
                    };
                    poll();
                } catch (e) { res.failed++; done(); }
            });
            const next = () => {
                if (i >= list.length) return finish("");
                if (!IMG_CACHE.write) return finish(PMZ_IMG.cacheOff || "writing disabled");
                const it = list[i++];
                step(it).then(() => { report(it.dir + "/" + it.base); setTimeout(next, 0); });
            };
            next();
        });

        // small pixel-backed image = img drawn at w x h, then temp canvas is immediately released
        const drawSmall = (img, w, h) => {
            const c = document.createElement("canvas");
            c.width = w; c.height = h;
            const ctx = c.getContext("2d");
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = "high";
            ctx.drawImage(img, 0, 0, w, h);
            let out = null;
            try {
                if (typeof ctx.getImageData === "function" && typeof Image === "function") {
                    const id = ctx.getImageData(0, 0, w, h);
                    if (id && id.data) {
                        const rgba = new Uint8Array(id.data.buffer, id.data.byteOffset || 0, id.data.byteLength);
                        const im = new Image();
                        im._src = (img && img._src) ? img._src : "pmz://scaled";
                        im.width = im.naturalWidth = w;
                        im.height = im.naturalHeight = h;
                        im.complete = true;
                        im._pix = { width: w, height: h, data: rgba };
                        out = im;
                    }
                }
            } catch (e) { out = null; }
            if (out) {
                c.width = 0; c.height = 0;
                return out;
            }
            return c;
        };
        // the bitmap now shows canvas c; its texture keeps the game size w x h
        const adopt = (b, c, w, h) => {
            b._image = c;
            b._pmzScale = c.width / w; b._pmzW = w; b._pmzH = h;
            b._loadingState = "loaded";
            if (window.PMZ_SMOOTH !== undefined) b._smooth = !!window.PMZ_SMOOTH;
            const bt = new PIXI.BaseTexture(c, b._smooth ? PIXI.SCALE_MODES.LINEAR : PIXI.SCALE_MODES.NEAREST, b._pmzScale);
            bt.mipmap = false;
            bt.realWidth = c.width; bt.realHeight = c.height;
            bt.width = w; bt.height = h;
            // keep the game size whenever PIXI recomputes it (realWidth / resolution rounds:
            // 101 px at 0.4 -> 40 -> 100, and frames of the full size would not fit)
            const _dims = bt._updateDimensions;
            if (_dims) bt._updateDimensions = function() { _dims.apply(this, arguments); this.width = w; this.height = h; };
            b.__baseTexture = bt;
            PMZ_IMG.count++; PMZ_IMG.saved += w * h - c.width * c.height;
            b._setDirty();
            b._callLoadListeners();
        };
        // Menu background snapshots at the render scale (as PocketMZ_Handheld.js section 17). MV
        // renders the stage into a game-size canvas (1600x1000 in a large game) and then blurs every
        // pixel of it on the CPU: ~0.5 s per menu open. Here the render texture has the renderer's
        // resolution, the small read-back becomes a downscaled bitmap of the game size, and blur()
        // works on that small canvas.
        const _snap = Bitmap.snap;
        if (_snap) Bitmap.snap = function(stage) {
            const R = Graphics._renderer, r = R && R.resolution;
            if (!stage || !R || !(r < 0.99) || !R.extract || !Graphics.isWebGL() || window.PMZ_IMG_OFF) return _snap.apply(this, arguments);
            let c = null, rt = null;
            try {
                const w = Graphics.width, h = Graphics.height;
                rt = PIXI.RenderTexture.create(w, h, undefined, r);
                R.render(stage, rt);
                stage.worldTransform.identity();
                c = R.extract.canvas(rt);
                rt.destroy(true);
                rt = null;
                const bitmap = new Bitmap(1, 1);
                if (bitmap.__canvas) { bitmap.__canvas.width = 0; bitmap.__canvas.height = 0; }
                bitmap.__canvas = null; bitmap.__context = null; bitmap.__baseTexture = null;
                adopt(bitmap, c, w, h);
                PMZ_IMG.snaps = (PMZ_IMG.snaps || 0) + 1;
                return bitmap;
            } catch (e) {
                if (rt) { try { rt.destroy(true); } catch (e2) {} }
                if (c) { c.width = c.height = 0; }
                return _snap.apply(this, arguments);
            }
        };
        const _blurSmall = B.blur;
        if (_blurSmall) B.blur = function() {
            if (!small(this)) return _blurSmall.apply(this, arguments);
            const c = this._image;
            const sw = c.width | 0, sh = c.height | 0;
            if (!(sw > 0 && sh > 0)) return;
            const t = document.createElement("canvas");
            t.width = sw; t.height = sh;
            const tc = t.getContext("2d");
            tc.filter = "blur(" + Math.max(0.5, Math.round(2 * this._pmzScale * 10) / 10) + "px)";   // MV: ~2 px at full size
            tc.drawImage(c, 0, 0);
            if (c.tagName === "CANVAS") {
                const cc = c.getContext("2d");
                cc.clearRect(0, 0, sw, sh);
                cc.drawImage(t, 0, 0);
            } else if (c._pix && typeof tc.getImageData === "function") {
                try {
                    const id = tc.getImageData(0, 0, sw, sh);
                    if (id && id.data) {
                        c._pix = { width: sw, height: sh, data: new Uint8Array(id.data.buffer, id.data.byteOffset || 0, id.data.byteLength) };
                    }
                } catch (e) {}
            }
            t.width = t.height = 0;
            if (this.__baseTexture) this.__baseTexture.update();
            this._setDirty();
        };
        PMZ_IMG.adopt = adopt;
        // a cached small PNG is requested instead of the original (plain file: no Decrypter);
        // _url stays the original url
        const _requestImage = B._requestImage;
        B._requestImage = function(url) {
            const hit = IMG_CACHE.lookup(url);
            this._pmzHit = hit;
            if (!hit) return _requestImage.apply(this, arguments);
            if (this._decodeAfterRequest && !this._loader) {
                this._loader = ResourceHandler.createLoader(url, this._requestImage.bind(this, url), this._onError.bind(this));
            }
            const img = this._image = new Image();
            this._url = url;
            this._loadingState = "requesting";
            // an unreadable cache file is not used again: the retry / next request takes the original
            img.addEventListener("error", this._pmzBadListener = () => IMG_CACHE.bad.add(url));
            img.addEventListener("load", this._loadListener = Bitmap.prototype._onLoad.bind(this));
            img.addEventListener("error", this._errorListener = this._loader || Bitmap.prototype._onError.bind(this));
            img.src = hit.src;
        };
        // last image errors with their state, for diagnosis (PMZ_IMG.errLog)
        const _onError = B._onError;
        if (_onError) B._onError = function() {
            try {
                const log = PMZ_IMG.errLog || (PMZ_IMG.errLog = []);
                log.push({ url: this._url, state: this._loadingState, hit: !!this._pmzHit, bad: IMG_CACHE.bad.has(this._url),
                           src: String(this._image && this._image.src || "").slice(0, 80), t: Math.round(performance.now()) });
                if (log.length > 20) log.shift();
            } catch (e) { /* diagnostics only */ }
            return _onError.apply(this, arguments);
        };
        const canScaleOnLoad = (b, img) => {
            if (!b || !img || img.tagName !== "IMG" || window.PMZ_IMG_OFF) return false;
            const url = b._url || "";
            if (!url || url.indexOf("img/system/") === 0 || !IMG_DIRS.test(url)) return false;
            if (b._pmzHit) return true;
            if (small(b)) return false;
            const w = img.width | 0, h = img.height | 0, s = imgScale();
            return s <= 0.9 && w * h >= IMG_MIN_PIXELS;
        };
        const _onLoad = B._onLoad;
        if (_onLoad) {
            B._onLoad = function() {
                this._pmzInOnLoad = true;
                try {
                    return _onLoad.apply(this, arguments);
                } finally {
                    this._pmzInOnLoad = false;
                }
            };
        }
        const _renewCanvas = B._renewCanvas;
        if (_renewCanvas) {
            B._renewCanvas = function() {
                const c = this.__canvas;
                if (c && (c.width | 0) <= 1 && (c.height | 0) <= 1 && canScaleOnLoad(this, this._image)) {
                    c.width = 0; c.height = 0;
                    if (this.__baseTexture && this.__baseTexture.source === c) this.__baseTexture = null;
                    this.__canvas = null;
                    this.__context = null;
                    return;
                }
                return _renewCanvas.apply(this, arguments);
            };
        }
        const _decode = B.decode;
        B.decode = function() {
            const st = this._loadingState, img = this._image, hit = this._pmzHit;
            if (hit && st === "requestCompleted" && img && img.tagName === "IMG") {
                this._pmzHit = null;
                if (this._pmzBadListener) img.removeEventListener("error", this._pmzBadListener);
                this._pmzBadListener = null;
                img.onload = img.onerror = null;
                if (this.__canvas || img.width !== hit.sw || img.height !== hit.sh) {
                    img.src = "";
                    IMG_CACHE.bad.add(this._url);
                    this._image = null;
                    this._loadingState = "purged";
                    this._decodeAfterRequest = true;
                    return this._requestImage(this._url);
                }
                adopt(this, img, hit.W, hit.H);
                PMZ_IMG.cacheHits++;
                return;
            }
            const w = img && img.width, h = img && img.height, s = imgScale();
            if ((st !== "requestCompleted" && st !== "decryptCompleted") || this.__canvas || !img || img.tagName !== "IMG" ||
                s > 0.9 || w * h < IMG_MIN_PIXELS || !IMG_DIRS.test(this._url || "") || window.PMZ_IMG_OFF) {
                return _decode.apply(this, arguments);
            }
            let c;
            try {
                c = drawSmall(img, Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s)));
            } catch (e) {
                return _decode.apply(this, arguments);
            }
            // the full-size image goes back to MV's pool of reusable <img> elements
            img.src = ""; img.onload = img.onerror = null;
            if (Bitmap._reuseImages) Bitmap._reuseImages.push(img);
            if (c && (c.tagName === "CANVAS" || (c._pix && c._pix.data))) IMG_CACHE.save(this._url, w, h, c);
            adopt(this, c, w, h);
        };
        for (const [prop, key] of [["width", "_pmzW"], ["height", "_pmzH"]]) {
            const d = Object.getOwnPropertyDescriptor(B, prop);
            Object.defineProperty(B, prop, {
                get: function() { return small(this) ? this[key] : d.get.call(this); },
                configurable: true
            });
        }
        // something draws into the bitmap: a full-size canvas again (upscaled from the small one, no second downscale),
        // and release the source _image._pix so it is never held twice in both pix and cv.
        const releaseImgPix = im => {
            if (!im) return;
            if (typeof im._releasePix === "function") im._releasePix();
            else {
                im._pix = null;
                if (im.tagName === "IMG") { im.onload = im.onerror = null; im.src = ""; }
            }
        };
        const _createCanvas = B._createCanvas;
        B._createCanvas = function(width, height) {
            if (!small(this)) {
                const r = _createCanvas.apply(this, arguments);
                const url = this._url || "";
                if (this.__canvas && this._image && this._image._pix && url.indexOf("img/system/") !== 0 &&
                        this.__baseTexture && this.__baseTexture.source === this.__canvas) {
                    releaseImgPix(this._image);
                }
                return r;
            }
            const c = this._image, w = this._pmzW, h = this._pmzH;
            this._image = null; this._pmzScale = 0;
            this.__canvas = document.createElement("canvas");
            this.__context = this.__canvas.getContext("2d");
            this.__canvas.width = w; this.__canvas.height = h;
            this.__context.imageSmoothingEnabled = true;
            this.__context.drawImage(c, 0, 0, w, h);
            releaseImgPix(c);
            if (c.tagName === "CANVAS" || c.tagName === "IMG") c.width = c.height = 0;
            const bt = this.__baseTexture;
            if (bt) {
                bt.source = this.__canvas;
                bt.resolution = 1;
                bt.realWidth = w; bt.realHeight = h;
                if (bt._updateDimensions) bt._updateDimensions();
                else { bt.width = w; bt.height = h; }
            } else {
                this._createBaseTexture(this.__canvas);
            }
            PMZ_IMG.upscaled++;
            this._setDirty();
        };
        const mapBlt = (orig, srcProp) => function(source, sx, sy, sw, sh, dx, dy, dw, dh) {
            if (!source || !small(source)) return orig.apply(this, arguments);
            const k = source._pmzScale;
            dw = dw || sw; dh = dh || sh;
            if (sx >= 0 && sy >= 0 && sw > 0 && sh > 0 && dw > 0 && dh > 0 &&
                    sx + sw <= source.width && sy + sh <= source.height) {
                this._context.globalCompositeOperation = "source-over";
                this._context.drawImage(source._image, sx * k, sy * k, sw * k, sh * k, dx, dy, dw, dh);
                this._setDirty();
            }
        };
        B.blt = mapBlt(B.blt);
        if (B.bltImage) B.bltImage = mapBlt(B.bltImage);
        const pixel = (b, x, y) => {
            const im = b._image;
            const px = Math.max(0, Math.min(im.width - 1, Math.floor(x * b._pmzScale)));
            const py = Math.max(0, Math.min(im.height - 1, Math.floor(y * b._pmzScale)));
            if (typeof im.getContext === "function") return im.getContext("2d").getImageData(px, py, 1, 1).data;
            if (im._pix && im._pix.data) {
                const i = (py * im._pix.width + px) * 4;
                return im._pix.data.subarray(i, i + 4);
            }
            const tc = document.createElement("canvas");
            tc.width = 1; tc.height = 1;
            const tctx = tc.getContext("2d");
            tctx.drawImage(im, px, py, 1, 1, 0, 0, 1, 1);
            return tctx.getImageData(0, 0, 1, 1).data;
        };
        const _getPixel = B.getPixel, _getAlpha = B.getAlphaPixel;
        B.getPixel = function(x, y) {
            if (!small(this)) return _getPixel.apply(this, arguments);
            const d = pixel(this, x, y);
            return "#" + [0, 1, 2].map(i => d[i].toString(16).padZero(2)).join("");
        };
        B.getAlphaPixel = function(x, y) {
            return small(this) ? pixel(this, x, y)[3] : _getAlpha.apply(this, arguments);
        };
    }
// --- module: patches/src/handheld-mv/30-windows-gc.js ---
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
// --- module: patches/src/common/gc-scheduler.js ---
    // 18. Full GC after scene changes and when memory runs low. Dropped canvases, images and decoded
    //     audio (WebAudio buffers: 20-50 MB per BGM at 24 kHz) live outside the small JS heap, so V8
    //     rarely collects their owners on its own: in an MZ game decoded audio grew to 153 MB and
    //     images to 95 MB within 10 minutes of maps and battles, most of it garbage. With
    //     --expose-gc (pocketmz-run.sh) a full GC runs ~0.5 s after each scene change (at most every
    //     8 s; scene changes are loading pauses anyway) and when MemAvailable drops below 300 MB
    //     (checked every 15 s, at most every 20 s). POCKETMZ_GC=off disables it.
    if (typeof window.gc === "function" && window.SceneManager && SceneManager.changeScene &&
        String((window.process && process.env && process.env.POCKETMZ_GC) || "on") !== "off") {
        let lastGc = 0;
        const gcNow = minGap => {
            const t = performance.now();
            if (t - lastGc < minGap) return;
            lastGc = t;
            try { window.gc(); } catch (e) { /* gc not available after all */ }
            window.PMZ_GC_COUNT = (window.PMZ_GC_COUNT || 0) + 1;
        };
        const fsGc = window.require ? (() => { try { return require("fs"); } catch (e) { return null; } })() : null;
        const readAvailKB = () => {
            if (!fsGc) return Infinity;
            try {
                const m = /MemAvailable:\s+(\d+)/.exec(fsGc.readFileSync("/proc/meminfo", "utf8"));
                return m ? +m[1] : Infinity;
            } catch (e) { return Infinity; }
        };
        const shouldGcAfterScene = () => {
            if (readAvailKB() < 350 * 1024) return true;
            try {
                const mu = window.process && typeof process.memoryUsage === "function" ? process.memoryUsage() : null;
                if (mu && mu.heapUsed > 140 * 1048576) return true;
            } catch (e) {}
            return false;
        };
        const _changeSceneGc = SceneManager.changeScene;
        SceneManager.changeScene = function() {
            const old = this._scene;
            const r = _changeSceneGc.apply(this, arguments);
            if (this._scene && this._scene !== old) setTimeout(() => { if (shouldGcAfterScene()) gcNow(8000); }, 500);
            return r;
        };
        if (fsGc) setInterval(() => {
            if (readAvailKB() < 300 * 1024) gcNow(20000);
        }, 15000);
    }
// --- module: patches/src/common/se-cache.js ---
    // Decoded sound effects reused (24 MB LRU for audio/se/ <= 10 s).
    // Supports both MZ (_startLoading/_onDecode) and MV (_load/_onLoad); POCKETMZ_SE_CACHE=off disables it.
    if (window.WebAudio &&
        String((window.process && process.env && process.env.POCKETMZ_SE_CACHE) || "on") !== "off") {
        const W = WebAudio.prototype;
        const SE = new Map(), SE_MAX = 24 << 20;
        const PMZ_SE = window.PMZ_SE = { hits: 0, stored: 0, bytes: 0, size: () => SE.size };
        const isSe = url => /(^|\/)audio\/se\//.test(String(url || ""));
        const bytesOf = b => b.length * b.numberOfChannels * 4;
        const evictSe = () => {
            for (const [k, v] of SE) {
                if (PMZ_SE.bytes <= SE_MAX) break;
                SE.delete(k); PMZ_SE.bytes -= bytesOf(v.buffer);
            }
        };
        if (W._startLoading && W._onDecode) {
            const _startLoading = W._startLoading;
            W._startLoading = function() {
                const hit = isSe(this._url) && SE.get(this._url);
                if (!hit || !WebAudio._context) return _startLoading.apply(this, arguments);
                SE.delete(this._url); SE.set(this._url, hit);
                this._isError = false;
                this._isLoaded = true;
                this._sampleRate = hit.sampleRate; this._loopStart = hit.loopStart; this._loopLength = hit.loopLength;
                this._lastUpdateTime = WebAudio._currentTime() - 0.5;
                PMZ_SE.hits++;
                Promise.resolve().then(() => {
                    if (this._url === hit.url && this._buffers && !this._buffers.length) this._onDecode(hit.buffer);
                });
            };
            const _onDecode = W._onDecode;
            W._onDecode = function(buffer) {
                if (buffer && this._isLoaded && isSe(this._url) && !this._shouldUseDecoder() &&
                    buffer.duration <= 10 && !SE.has(this._url)) {
                    SE.set(this._url, { url: this._url, buffer, sampleRate: this._sampleRate,
                                        loopStart: this._loopStart, loopLength: this._loopLength });
                    PMZ_SE.bytes += bytesOf(buffer); PMZ_SE.stored++;
                    evictSe();
                }
                return _onDecode.apply(this, arguments);
            };
        } else if (W._load && W._onLoad) {
            const _load = W._load;
            W._load = function(url) {
                const hit = isSe(this._url) && SE.get(this._url);
                if (!hit || !WebAudio._context) return _load.apply(this, arguments);
                SE.delete(this._url); SE.set(this._url, hit);
                PMZ_SE.hits++;
                Promise.resolve().then(() => {
                    if (this._url !== hit.url || this._buffer) return;
                    this._buffer = hit.buffer;
                    this._totalTime = hit.totalTime;
                    this._sampleRate = hit.sampleRate;
                    this._loopStart = hit.loopStart;
                    this._loopLength = hit.loopLength;
                    this._onLoad();
                });
            };
            const _onLoad = W._onLoad;
            W._onLoad = function() {
                const b = this._buffer;
                if (b && isSe(this._url) && b.duration <= 10 && !SE.has(this._url)) {
                    SE.set(this._url, { url: this._url, buffer: b, totalTime: this._totalTime, sampleRate: this._sampleRate,
                                        loopStart: this._loopStart, loopLength: this._loopLength });
                    PMZ_SE.bytes += bytesOf(b); PMZ_SE.stored++;
                    evictSe();
                }
                return _onLoad.apply(this, arguments);
            };
        }
    }
// --- module: patches/src/common/map-json-cache.js ---
    // 20. The current map's JSON text kept. Scene_Map#create loads the map file again every time
    //     the map scene comes back (after the menu, a battle, a shop): a 2 MB map with 137 events
    //     took 250-540 ms to read in an MV game (1.5 s cold) before parsing. The text of the last
    //     loaded map stays in memory, and loading the same map again parses that text and runs
    //     the engine's own onLoad (plugins' load hooks included), like a fresh load without the
    //     file read. POCKETMZ_MAP_CACHE=off disables it.
    if (window.DataManager && DataManager.loadDataFile && DataManager.onLoad &&
        String((window.process && process.env && process.env.POCKETMZ_MAP_CACHE) || "on") !== "off") {
        const MAP_TEXT = window.PMZ_MAP_TEXT = { src: "", text: "", hits: 0 };
        const _loadDataFile = DataManager.loadDataFile;
        const stripC = fn => String(fn || "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
        const isVanillaLoadDataFile = fn => {
            if (typeof fn !== "function") return false;
            const s = stripC(fn);
            if (/\.(?:call|apply)\s*\(/.test(s) || s.length > 900) return false;
            return s.includes("XMLHttpRequest") && s.includes("data/") && s.includes(".open(") && s.includes(".send(");
        };
        const isVanillaOnXhrLoad = fn => {
            if (typeof fn !== "function") return true;
            const s = stripC(fn);
            if (/\.(?:call|apply)\s*\(/.test(s) || s.length > 500) return false;
            return s.includes("JSON.parse") && s.includes("onLoad");
        };
        const _vanillaLoad = isVanillaLoadDataFile(_loadDataFile);
        const canFastHit = () => !MAP_TEXT.off && _vanillaLoad && isVanillaOnXhrLoad(DataManager.onXhrLoad);
        DataManager.loadDataFile = function(name, src) {
            if (name !== "$dataMap") return _loadDataFile.apply(this, arguments);
            if (canFastHit() && MAP_TEXT.src === src && MAP_TEXT.text) {
                const text = MAP_TEXT.text;
                window[name] = null;
                MAP_TEXT.hits++;
                setTimeout(() => {            // asynchronous like the file load
                    let data;
                    try { data = JSON.parse(text); } catch (e) {
                        // not plain JSON (a data plugin transforms it): load normally from now on
                        MAP_TEXT.src = ""; MAP_TEXT.text = ""; MAP_TEXT.off = true;
                        return _loadDataFile.call(DataManager, name, src);
                    }
                    window[name] = data;
                    DataManager.onLoad(window[name]);
                }, 0);
                return;
            }
            if (!canFastHit()) return _loadDataFile.apply(this, arguments);
            // read through the engine; keep only the matching text response for "data/" + src
            const _open = XMLHttpRequest.prototype.open;
            const _send = XMLHttpRequest.prototype.send;
            const expectSuffix = "data/" + String(src || "");
            XMLHttpRequest.prototype.open = function(method, url) {
                this._pmzReqUrl = String(url || "");
                return _open.apply(this, arguments);
            };
            XMLHttpRequest.prototype.send = function() {
                this.addEventListener("load", () => {
                    if (this.status < 400 && !MAP_TEXT.off &&
                        (!this.responseType || this.responseType === "text") &&
                        typeof this._pmzReqUrl === "string" &&
                        this._pmzReqUrl.replace(/\\/g, "/").split("?")[0].endsWith(expectSuffix) &&
                        typeof this.responseText === "string") {
                        MAP_TEXT.src = src;
                        MAP_TEXT.text = this.responseText;
                    }
                });
                return _send.apply(this, arguments);
            };
            try { return _loadDataFile.apply(this, arguments); }
            finally { XMLHttpRequest.prototype.open = _open; XMLHttpRequest.prototype.send = _send; }
        };
    }
// --- module: patches/src/common/map-events-cache.js ---
    // Game_Map.prototype.events() array cache (shared MV/MZ, POCKETMZ_EVENTS_CACHE=off disables).
    // The cache lives in a module-level WeakMap: nothing is attached to $gameMap, so JsonEx never writes it into a save.
    if (String((window.process && process.env && process.env.POCKETMZ_EVENTS_CACHE) || "on").toLowerCase() !== "off" &&
        window.Game_Map && Game_Map.prototype.events && !Game_Map.prototype.events._pmzCached) {
        const GM = Game_Map.prototype;
        const _gmEvents = GM.events;
        const evCacheState = new WeakMap();   // Game_Map -> { cache, src, len }
        const wrappedEvents = function() {
            const src = this._events;
            if (!src) return _gmEvents.call(this);
            const len = src.length;
            const st = evCacheState.get(this);
            if (st && st.src === src && st.len === len) {
                return st.cache.slice();
            }
            const out = [];
            for (let i = 0; i < len; i++) {
                const ev = src[i];
                if (ev) out.push(ev);
            }
            evCacheState.set(this, { cache: out, src, len });
            return out.slice();
        };
        wrappedEvents._pmzCached = true;
        GM.events = wrappedEvents;

        for (const k of ["setup", "setupEvents", "refresh"]) {
            const fn = GM[k];
            if (typeof fn === "function") {
                GM[k] = function() {
                    evCacheState.delete(this);
                    return fn.apply(this, arguments);
                };
            }
        }
    }
// --- module: patches/src/common/event-dep-index.js ---
    // Event page dependency index (shared MV/MZ, POCKETMZ_EVENT_DEP_INDEX=off disables)
    // Skips $gameMap.requestRefresh() when a switch/variable change cannot affect any map event page or common event trigger.
    if (String((window.process && process.env && process.env.POCKETMZ_EVENT_DEP_INDEX) || "on").toLowerCase() !== "off" &&
        window.Game_Map && window.Game_Event && Game_Event.prototype.meetsConditions &&
        window.Game_Switches && Game_Switches.prototype.setValue &&
        window.Game_Variables && Game_Variables.prototype.setValue &&
        !Game_Map.prototype.requestRefresh._pmzDepIndex) {

        const stripComments = fn => String(fn || "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
        const isStandardMeets = fn => {
            if (typeof fn !== "function") return false;
            const s = stripComments(fn);
            if (/\.(?:call|apply)\s*\(/.test(s)) return false;
            return s.includes("switch1Valid") && s.includes("switch2Valid") &&
                s.includes("variableValid") && s.includes("selfSwitchValid") &&
                s.includes("itemValid") && s.includes("actorValid") && s.length <= 1600;
        };
        const isStandardEventRefresh = fn => {
            if (fn === undefined) return true;
            if (typeof fn !== "function") return false;
            const s = stripComments(fn);
            if (/\.(?:call|apply)\s*\(/.test(s)) return false;
            return s.includes("findProperPageIndex") && s.includes("setupPage") && s.length <= 600;
        };
        const isVanillaVarSet = fn => {
            if (typeof fn !== "function") return false;
            const s = stripComments(fn);
            if (/\.(?:call|apply)\s*\(/.test(s) || s.length > 450) return false;
            return s.includes("this._data") && s.includes("onChange");
        };

        let _depKind = 0; // 0: none, 1: switch, 2: variable
        let _depId = 0;
        let _depNoop = false;

        // Index state lives in a module-level WeakMap (Game_Map -> { ok, sw, vr, evLen }): nothing is attached to
        // $gameMap, so JsonEx never saves it and a save written by an older patch version cannot revive a stale {}.
        const depState = new WeakMap();

        const rebuildIndex = map => {
            depState.set(map, { ok: false, sw: null, vr: null, evLen: 0 });
            try {
                if (!isStandardMeets(Game_Event.prototype.meetsConditions) ||
                    !isStandardEventRefresh(Game_Event.prototype.refresh)) return false;
                const sw = new Set();
                const vr = new Set();
                const evs = map._events;
                if (evs) {
                    for (let i = 0, n = evs.length; i < n; i++) {
                        const ev = evs[i];
                        if (!ev || typeof ev.event !== "function") continue;
                        const data = ev.event();
                        const pages = data && data.pages;
                        if (!pages) continue;
                        for (let p = 0, pn = pages.length; p < pn; p++) {
                            const c = pages[p] && pages[p].conditions;
                            if (!c) continue;
                            if (c.switch1Valid && c.switch1Id > 0) sw.add(c.switch1Id);
                            if (c.switch2Valid && c.switch2Id > 0) sw.add(c.switch2Id);
                            if (c.variableValid && c.variableId > 0) vr.add(c.variableId);
                        }
                    }
                }
                const ce = window.$dataCommonEvents;
                if (ce) {
                    for (let i = 1, n = ce.length; i < n; i++) {
                        const c = ce[i];
                        if (c && c.trigger > 0 && c.switchId > 0) sw.add(c.switchId);
                    }
                }
                depState.set(map, { ok: true, sw, vr, evLen: evs ? evs.length : 0 });
                return true;
            } catch (e) {
                depState.set(map, { ok: false, sw: null, vr: null, evLen: 0 });
                return false;
            }
        };

        const GM = Game_Map.prototype;
        const _origSetupEvents = GM.setupEvents;
        GM.setupEvents = function() {
            const r = _origSetupEvents.call(this);
            rebuildIndex(this);
            return r;
        };

        const _origReqRefresh = GM.requestRefresh;
        const wrappedReqRefresh = function() {
            if (_depNoop) return;
            if (_depKind !== 0 && this._events) {
                // a map restored from a save has no index yet (setupEvents did not run): build it on first use
                let st = depState.get(this);
                if (!st) { rebuildIndex(this); st = depState.get(this); }
                if (st && st.ok) {
                    if (this._events.length !== st.evLen) {
                        rebuildIndex(this);
                        return _origReqRefresh.call(this);
                    }
                    if (_depKind === 1 && !st.sw.has(_depId)) return;
                    if (_depKind === 2 && !st.vr.has(_depId)) return;
                }
            }
            return _origReqRefresh.call(this);
        };
        wrappedReqRefresh._pmzDepIndex = true;
        GM.requestRefresh = wrappedReqRefresh;

        const _origSwSet = Game_Switches.prototype.setValue;
        Game_Switches.prototype.setValue = function(switchId, value) {
            const pk = _depKind, pid = _depId, pn = _depNoop;
            _depKind = 1; _depId = switchId; _depNoop = false;
            try {
                return _origSwSet.call(this, switchId, value);
            } finally {
                _depKind = pk; _depId = pid; _depNoop = pn;
            }
        };

        const _origVarSet = Game_Variables.prototype.setValue;
        const _vanillaVarSet = isVanillaVarSet(_origVarSet);
        const _floorsNum = String(_origVarSet).includes("Math.floor");
        Game_Variables.prototype.setValue = function(variableId, value) {
            let unchanged = false;
            if (variableId > 0 && window.$dataSystem && variableId < $dataSystem.variables.length) {
                const nv = (_floorsNum && typeof value === "number") ? Math.floor(value) : value;
                if (this._data && this._data[variableId] === nv && !(typeof nv === "number" && nv !== nv)) {
                    if (_vanillaVarSet) return;
                    unchanged = true;
                }
            }
            const pk = _depKind, pid = _depId, pn = _depNoop;
            _depKind = 2; _depId = variableId; _depNoop = unchanged;
            try {
                return _origVarSet.call(this, variableId, value);
            } finally {
                _depKind = pk; _depId = pid; _depNoop = pn;
            }
        };
    }

    // Strip legacy enumerable _pmz* / _gkd* cache keys deserialized from older saves (e.g. file0.rmmzsave).
    // Kept outside the POCKETMZ_EVENT_DEP_INDEX toggle so it remains active even in compat mode or when off.
    if (window.DataManager && DataManager.extractSaveContents && !DataManager.extractSaveContents._pmzClean) {
        const _origExtract = DataManager.extractSaveContents;
        const stripPmz = obj => {
            if (!obj || typeof obj !== "object") return;
            const keys = Object.keys(obj);
            for (let i = 0; i < keys.length; i++) {
                const k = keys[i];
                if (k.startsWith("_pmz") || k === "_gkdFan") delete obj[k];
            }
        };
        const wrappedExtract = function(contents) {
            const r = _origExtract.apply(this, arguments);
            if (contents && typeof contents === "object") {
                const ck = Object.keys(contents);
                for (let i = 0; i < ck.length; i++) stripPmz(contents[ck[i]]);
            }
            stripPmz(window.$gameMap);
            stripPmz(window.$gameSelfSwitches);
            stripPmz(window.$gameParty);
            stripPmz(window.$gameActors);
            if (window.$gameMap && $gameMap._events) {
                for (let i = 0; i < $gameMap._events.length; i++) stripPmz($gameMap._events[i]);
            }
            if (window.$gameActors && $gameActors._data) {
                for (let i = 0; i < $gameActors._data.length; i++) stripPmz($gameActors._data[i]);
            }
            return r;
        };
        wrappedExtract._pmzClean = true;
        DataManager.extractSaveContents = wrappedExtract;
    }
// --- module: patches/src/common/selfswitch-clamp-opt.js ---
    // Game_SelfSwitches zero-alloc mirror + Number.prototype.clamp strict ternary (shared MV/MZ)
    // The mirror lives in a module-level WeakMap (Game_SelfSwitches -> { tree, extra, data }): nothing is attached to
    // $gameSelfSwitches, so JsonEx never saves it, and a loaded save (fresh object, replaced _data) rebuilds it lazily.
    if (String((window.process && process.env && process.env.POCKETMZ_SELFSWITCH_CACHE) || "on").toLowerCase() !== "off" &&
        window.Game_SelfSwitches && Game_SelfSwitches.prototype.value && !Game_SelfSwitches.prototype.value._pmzSsCache) {

        const GSS = Game_SelfSwitches.prototype;
        const _origClear = GSS.clear;
        const _origValue = GSS.value;
        const _origSetValue = GSS.setValue;
        const _origOnChange = GSS.onChange;
        const ssState = new WeakMap();   // Game_SelfSwitches -> { tree: Map, extra: boolean, data: object|null }

        const parseNormPart = s => {
            const n = Number(s);
            return (Number.isInteger(n) && String(n) === s) ? n : s;
        };

        const parseStringKey = s => {
            const p1 = s.indexOf(",");
            if (p1 <= 0) return null;
            const p2 = s.indexOf(",", p1 + 1);
            if (p2 <= p1 + 1 || s.indexOf(",", p2 + 1) >= 0) return null;
            return [parseNormPart(s.slice(0, p1)), parseNormPart(s.slice(p1 + 1, p2)), s.slice(p2 + 1)];
        };

        const setTreeEntry = (tree, k0, k1, k2, on) => {
            if (on) {
                let m = tree.get(k0);
                if (!m) { m = new Map(); tree.set(k0, m); }
                let ch = m.get(k1);
                if (!ch) { ch = Object.create(null); m.set(k1, ch); }
                ch[k2] = true;
            } else {
                const m = tree.get(k0);
                if (!m) return;
                const ch = m.get(k1);
                if (ch) delete ch[k2];
            }
        };

        const rebuild = self => {
            const tree = new Map();
            let extra = false;
            const data = self._data;
            if (data) {
                const keys = Object.keys(data);
                for (let i = 0, n = keys.length; i < n; i++) {
                    const raw = keys[i];
                    if (!data[raw]) continue;
                    const parsed = parseStringKey(raw);
                    if (parsed) {
                        setTreeEntry(tree, parsed[0], parsed[1], parsed[2], true);
                    } else {
                        extra = true;
                    }
                }
            }
            const st = { tree, extra, data };
            ssState.set(self, st);
            return st;
        };

        // current mirror, rebuilt when it is missing or _data was replaced / mutated behind our back
        const stateOf = self => {
            const st = ssState.get(self);
            return (st && st.data === self._data) ? st : rebuild(self);
        };

        GSS._pmzRebuildTree = function() { rebuild(this); };

        GSS.clear = function() {
            const r = _origClear.apply(this, arguments);
            ssState.set(this, { tree: new Map(), extra: false, data: this._data });
            return r;
        };

        let _inSetValue = false;
        GSS.onChange = function() {
            if (!_inSetValue) ssState.delete(this);   // somebody changed _data directly and notified: rebuild on next read
            return _origOnChange.apply(this, arguments);
        };

        const wrappedValue = function(key) {
            if (Array.isArray(key) && key.length === 3) {
                const st = stateOf(this);
                const m = st.tree.get(key[0]);
                const ch = m && m.get(key[1]);
                if (ch && ch[key[2]]) return true;
                return st.extra ? _origValue.call(this, key) : false;
            }
            return _origValue.call(this, key);
        };
        wrappedValue._pmzSsCache = true;
        GSS.value = wrappedValue;

        GSS.value3 = function(mapId, eventId, ch) {
            const m = stateOf(this).tree.get(mapId);
            const ev = m && m.get(eventId);
            return !!(ev && ev[ch]);
        };

        GSS.setValue = function(key, value) {
            const st = stateOf(this);
            const prevIn = _inSetValue;
            _inSetValue = true;
            try {
                if (Array.isArray(key) && key.length === 3) {
                    setTreeEntry(st.tree, key[0], key[1], key[2], !!value);
                } else if (typeof key === "string") {
                    const parsed = parseStringKey(key);
                    if (parsed) setTreeEntry(st.tree, parsed[0], parsed[1], parsed[2], !!value);
                    else if (value) st.extra = true;
                } else if (value) {
                    st.extra = true;
                }
                return _origSetValue.call(this, key, value);
            } finally {
                _inSetValue = prevIn;
            }
        };
    }

    if (String((window.process && process.env && process.env.POCKETMZ_CLAMP_OPT) || "on").toLowerCase() !== "off" &&
        Number.prototype.clamp && !Number.prototype.clamp._pmzFast) {
        const fastClamp = function(min, max) {
            "use strict";
            const x = +this;
            const lo = +min;
            const hi = +max;
            if (lo <= hi) {
                return x < lo ? lo : (x > hi ? hi : x);
            }
            return Math.min(Math.max(x, lo), hi);
        };
        fastClamp._pmzFast = true;
        Number.prototype.clamp = fastClamp;
    }
// --- module: patches/src/handheld-mv/40-window-scale-tilemap.js ---
    // 9. Window bitmaps drawn at the display scale (as PocketMZ_Handheld.js section 17, MV 1.6's
    //    lazy Bitmap: __canvas / __context / __baseTexture). A 1600x1000 game makes window-size
    //    canvases for the contents, the back and the frame of every window and draws text into
    //    them at full size; the 640x480 screen shows 16% of those pixels. Bitmaps created inside
    //    Window_Base#createContents and Window#_refreshBack / _refreshFrame get a canvas of
    //    (w x h) * render scale with the context scaled by the same factor, so every 2D call keeps
    //    game coordinates; the texture keeps the game size (resolution = scale). Per-pixel tone /
    //    hue changes work on the real canvas pixels; getPixel is mapped; blur (and anything else
    //    that needs full-size pixels) gets a full-size canvas first.
    //    POCKETMZ_WIN_SCALE=off disables it; window.PMZ_WIN_OFF = true for A/B in a running game.
    const WIN_ENV = String((window.process && process.env && process.env.POCKETMZ_WIN_SCALE) || "auto");
    const lazyCanvas = Object.getOwnPropertyDescriptor(Bitmap.prototype, "_canvas");
    if (WIN_ENV !== "off" && RS_ENV !== "off" && window.Window_Base && window.Window && lazyCanvas && lazyCanvas.get &&
        Bitmap.prototype._createBaseTexture && PIXI.BaseTexture) {
        const B = Bitmap.prototype;
        const ST = window.PMZ_IMG || (window.PMZ_IMG = {});
        let depth = 0;
        const winScale = () => {
            const R = Graphics._renderer, r = R && R.resolution;
            return r && r <= 0.9 && !window.PMZ_WIN_OFF ? r : 0;
        };
        window._pmzWinScale = winScale;
        const scaled = b => b._pmzCS && b.__canvas && !b._pmzRaw;
        const pinTexture = (b, bt) => {   // game-size texture whatever PIXI recomputes
            if (!bt || bt._pmzPinned) return;
            bt._pmzPinned = true;
            const _dims = bt._updateDimensions;
            if (_dims) bt._updateDimensions = function() {
                _dims.apply(this, arguments);
                if (b._pmzCS) { this.width = b._pmzW; this.height = b._pmzH; }
            };
        };
        const syncTexture = b => {
            const bt = b.__baseTexture, c = b.__canvas;
            if (!bt || !c) return;
            bt.resolution = b._pmzCS || 1;
            bt.realWidth = c.width; bt.realHeight = c.height;
            if (bt._updateDimensions) bt._updateDimensions();
            else { bt.width = b._pmzCS ? b._pmzW : c.width; bt.height = b._pmzCS ? b._pmzH : c.height; }
        };
        const sizeCanvas = (b, w, h) => {
            const k = b._pmzCS, c = b.__canvas;
            b._pmzW = w; b._pmzH = h;
            c.width = Math.max(1, Math.ceil(w * k));
            c.height = Math.max(1, Math.ceil(h * k));
            b.__context.setTransform(k, 0, 0, k, 0, 0);   // reset by every size change
            syncTexture(b);
            b._setDirty();
        };
        const _createCanvas = B._createCanvas;
        B._createCanvas = function(width, height) {
            const k = depth > 0 && !this._image && width > 0 && height > 0 ? winScale() : 0;
            if (!k) { this._pmzCS = 0; return _createCanvas.apply(this, arguments); }
            _createCanvas.call(this, 1, 1);
            this._pmzCS = k;
            sizeCanvas(this, width, height);
            ST.winCount = (ST.winCount || 0) + 1;
            ST.winSaved = (ST.winSaved || 0) + width * height - this.__canvas.width * this.__canvas.height;
        };
        const _createBaseTexture = B._createBaseTexture;
        B._createBaseTexture = function(source) {
            const r = _createBaseTexture.apply(this, arguments);
            if (this._pmzCS && source === this.__canvas) { pinTexture(this, this.__baseTexture); syncTexture(this); }
            return r;
        };
        const unscale = b => {   // back to a full-size canvas, same texture object
            if (!b._pmzCS || !b.__canvas) return;
            const w = b._pmzW, h = b._pmzH, old = b.__canvas;
            const c = document.createElement("canvas");
            c.width = w; c.height = h;
            const ctx = c.getContext("2d");
            ctx.imageSmoothingEnabled = true;
            ctx.drawImage(old, 0, 0, w, h);
            b._pmzCS = 0;
            b.__canvas = c; b.__context = ctx;
            const bt = b.__baseTexture;
            if (bt) { bt.source = c; syncTexture(b); }
            old.width = old.height = 0;
            b._setDirty();
            ST.winUnscaled = (ST.winUnscaled || 0) + 1;
        };
        const counted = fn => function() {
            depth++;
            try { return fn.apply(this, arguments); } finally { depth--; }
        };
        Window_Base.prototype.createContents = counted(Window_Base.prototype.createContents);
        for (const fn of ["_refreshBack", "_refreshFrame"]) {
            if (Window.prototype[fn]) Window.prototype[fn] = counted(Window.prototype[fn]);
        }
        for (const [prop, key] of [["width", "_pmzW"], ["height", "_pmzH"]]) {
            const d = Object.getOwnPropertyDescriptor(B, prop);
            Object.defineProperty(B, prop, {
                get: function() { return scaled(this) && this.isReady() ? this[key] : d.get.call(this); },
                configurable: true
            });
        }
        const _resize = B.resize;
        B.resize = function(width, height) {
            if (!scaled(this)) return _resize.apply(this, arguments);
            sizeCanvas(this, Math.max(width || 0, 1), Math.max(height || 0, 1));
        };
        const _blt = B.blt;
        B.blt = function(source, sx, sy, sw, sh, dx, dy, dw, dh) {
            if (source && scaled(source)) {
                const k = source._pmzCS;
                dw = dw || sw; dh = dh || sh;
                if (sx >= 0 && sy >= 0 && sw > 0 && sh > 0 && dw > 0 && dh > 0 &&
                    sx + sw <= source.width && sy + sh <= source.height) {
                    this._context.globalCompositeOperation = "source-over";
                    this._context.drawImage(source.__canvas, sx * k, sy * k, sw * k, sh * k, dx, dy, dw, dh);
                    this._setDirty();
                }
                return;
            }
            return _blt.apply(this, arguments);
        };
        // whole-canvas pixel passes: run on the real canvas pixels (width/height = canvas size)
        for (const fn of ["adjustTone", "rotateHue"]) {
            const orig = B[fn];
            if (!orig) continue;
            B[fn] = function() {
                if (!scaled(this)) return orig.apply(this, arguments);
                this._pmzRaw = true;
                try { return orig.apply(this, arguments); } finally { this._pmzRaw = false; }
            };
        }
        const cpixel = (b, x, y) => b.__context.getImageData(
            Math.min(b.__canvas.width - 1, Math.floor(x * b._pmzCS)), Math.min(b.__canvas.height - 1, Math.floor(y * b._pmzCS)), 1, 1).data;
        const _getPixel = B.getPixel, _getAlpha = B.getAlphaPixel;
        B.getPixel = function(x, y) {
            if (!scaled(this)) return _getPixel.apply(this, arguments);
            const d = cpixel(this, x, y);
            return "#" + [0, 1, 2].map(i => d[i].toString(16).padZero(2)).join("");
        };
        B.getAlphaPixel = function(x, y) {
            return scaled(this) ? cpixel(this, x, y)[3] : _getAlpha.apply(this, arguments);
        };
        if (B.blur) {
            const _blur = B.blur;
            B.blur = function() { unscale(this); return _blur.apply(this, arguments); };
        }
        ST.unscaleWindow = unscale;
    }

    // 8. Smooth scaling (bilinear vs nearest-neighbor), driven by ES / PocketMZ Settings / F2 menu.
    if (window.PIXI && PIXI.glCore && PIXI.glCore.GLTexture && PIXI.glCore.GLTexture.prototype.upload) {
        const _glUpload = PIXI.glCore.GLTexture.prototype.upload;
        PIXI.glCore.GLTexture.prototype.upload = function(source) {
            if (!source) return;
            return _glUpload.apply(this, arguments);
        };
    }
    if (window.Bitmap && window.PIXI) {
        const updateGlTex = (gl, bt, on) => {
            if (!gl || !bt) return;
            const mag = on ? gl.LINEAR : gl.NEAREST;
            const min = bt.mipmap ? (on ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST_MIPMAP_LINEAR) : mag;
            const prev = gl.getParameter(gl.TEXTURE_BINDING_2D);
            const touchGt = gt => {
                if (!gt) return;
                if (typeof gt.enableLinearScaling === "function" && typeof gt.enableNearestScaling === "function") {
                    if (on) gt.enableLinearScaling(); else gt.enableNearestScaling();
                    return;
                }
                const raw = gt.texture || gt;
                if (raw) {
                    gl.bindTexture(gl.TEXTURE_2D, raw);
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mag);
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
                }
            };
            if (bt._glTextures) for (const id of Object.keys(bt._glTextures)) touchGt(bt._glTextures[id]);
            if (bt._glRenderTargets) for (const id of Object.keys(bt._glRenderTargets)) {
                const rt = bt._glRenderTargets[id];
                if (rt && rt.texture) touchGt(rt.texture);
            }
            if (prev !== undefined) gl.bindTexture(gl.TEXTURE_2D, prev);
        };
        const bInit = Bitmap.prototype.initialize;
        Bitmap.prototype.initialize = function() {
            bInit.apply(this, arguments);
            if (window.PMZ_SMOOTH !== undefined) {
                this._smooth = !!window.PMZ_SMOOTH;
                if (this.__baseTexture) {
                    this.__baseTexture.scaleMode = this._smooth ? PIXI.SCALE_MODES.LINEAR : PIXI.SCALE_MODES.NEAREST;
                }
            }
        };
        const smDesc = Object.getOwnPropertyDescriptor(Bitmap.prototype, "smooth");
        if (smDesc && smDesc.set) {
            Object.defineProperty(Bitmap.prototype, "smooth", {
                get: smDesc.get,
                set: function(v) {
                    const eff = window.PMZ_SMOOTH !== undefined ? !!window.PMZ_SMOOTH : !!v;
                    smDesc.set.call(this, eff);
                },
                configurable: true
            });
        }
        window.PMZ_applySmooth = function(on) {
            on = !!on;
            window.PMZ_SMOOTH = on;
            const mode = on ? PIXI.SCALE_MODES.LINEAR : PIXI.SCALE_MODES.NEAREST;
            if (PIXI.settings) PIXI.settings.SCALE_MODE = mode;
            else if (PIXI.SCALE_MODES && "DEFAULT" in PIXI.SCALE_MODES) PIXI.SCALE_MODES.DEFAULT = mode;
            if (PIXI.tilemap && PIXI.tilemap.TileRenderer) PIXI.tilemap.TileRenderer.SCALE_MODE = mode;
            if (window.Graphics && Graphics._canvas && Graphics._canvas.style) {
                Graphics._canvas.style.imageRendering = on ? "auto" : "pixelated";
            }
            const R = window.Graphics && Graphics._renderer;
            const gl = R && R.gl;
            const seen = new Set();
            const touchBt = bt => {
                if (!bt || seen.has(bt)) return;
                seen.add(bt);
                bt.scaleMode = mode;
                updateGlTex(gl, bt, on);
            };
            const ic = window.ImageManager && ImageManager._imageCache && ImageManager._imageCache._items;
            if (ic) {
                for (const k of Object.keys(ic)) {
                    const entry = ic[k], bmp = entry && entry.bitmap;
                    if (bmp) { bmp._smooth = on; touchBt(bmp.__baseTexture); }
                }
            }
            const btc = PIXI.utils && PIXI.utils.BaseTextureCache;
            if (btc) for (const k of Object.keys(btc)) touchBt(btc[k]);
            if (R && R.textureManager && R.textureManager._managedTextures) {
                for (const bt of R.textureManager._managedTextures) touchBt(bt);
            }
            if (R && R.plugins && R.plugins.tilemap && R.plugins.tilemap.glTextures) {
                for (const rt of R.plugins.tilemap.glTextures) if (rt) touchBt(rt.baseTexture || rt);
            }
            window.PMZ_FORCE_REDRAW = true;
            if (window.PMZ_MENU && PMZ_MENU.state && PMZ_MENU.state().open && R && window.SceneManager && SceneManager._scene) {
                try { R.render(SceneManager._scene); } catch (e) {}
            }
        };
        const smEnv = String((window.process && process.env && process.env.POCKETMZ_SMOOTH) || "").toLowerCase();
        if (smEnv === "1" || smEnv === "true" || smEnv === "on") window.PMZ_applySmooth(true);
        else if (smEnv === "0" || smEnv === "false" || smEnv === "off") window.PMZ_applySmooth(false);
    }

    // 13. Mali fp16 precision fix for pixi-tilemap: MV's 2048x2048 tile atlas uses shiftU/V=1024
    //     and aFrame inset eps=0.5 (e.g. 1071.5). Under PIXI v4's default mediump (fp16 on Mali),
    //     values >1024 have ULP=1.0 so 1071.5 rounds up to 1072.0 (adjacent tile/transparent edge),
    //     producing 1px dark vertical seams at tile borders (especially visible with NEAREST/smooth=0).
    //     Prefix starts with "precision" so PIXI v4 setPrecision() does not prepend mediump after it.
    if (window.PIXI && PIXI.tilemap && PIXI.tilemap.shaderGenerator &&
        PIXI.tilemap.shaderGenerator.generateFragmentSrc && !PIXI.tilemap.shaderGenerator._pmzHighp) {
        const sg = PIXI.tilemap.shaderGenerator;
        sg._pmzHighp = true;
        const _genFrag = sg.generateFragmentSrc;
        sg.generateFragmentSrc = function(maxTextures, fragmentSrc) {
            const src = _genFrag.call(this, maxTextures, fragmentSrc);
            if (typeof src === "string" && !src.includes("GL_FRAGMENT_PRECISION_HIGH")) {
                return "precision mediump float;\n#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#endif\n" + src;
            }
            return src;
        };
    }
// --- module: patches/src/common/skip-branch.js ---
    // 25. Game_Interpreter.skipBranch jump table (avoid linear re-scan of long event lists)
    if (String((window.process && process.env && process.env.POCKETMZ_SKIPBRANCH_CACHE) || "on").toLowerCase() !== "off" &&
        window.Game_Interpreter && Game_Interpreter.prototype.skipBranch &&
        !Game_Interpreter.prototype.skipBranch._pmzCached) {
        const origSkip = Game_Interpreter.prototype.skipBranch;
        if (String(origSkip).includes("this._list[this._index + 1]")) {
            const branchCache = new WeakMap();
            const wrapped = function() {
                const list = this._list;
                if (!list || !list.length) return origSkip.call(this);
                let entry = branchCache.get(list);
                if (!entry || entry.len !== list.length) {
                    entry = { len: list.length, map: new Map() };
                    branchCache.set(list, entry);
                }
                const indent = this._indent | 0;
                const key = (this._index << 8) | (indent & 0xff);
                const cached = entry.map.get(key);
                if (cached !== undefined && cached >= this._index && cached < list.length &&
                    (cached + 1 >= list.length || list[cached + 1].indent <= indent)) {
                    this._index = cached;
                    return;
                }
                origSkip.call(this);
                entry.map.set(key, this._index);
            };
            wrapped._pmzCached = true;
            Game_Interpreter.prototype.skipBranch = wrapped;
        }
    }
// --- module: patches/src/handheld-mv/50-reqimg-render.js ---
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
                b.width === w && b.height === h &&
                (b._pmzCS || 0) === (typeof window._pmzWinScale === "function" ? window._pmzWinScale() : 0)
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
                const reuseDraw = (typeof _mvWinVanilla !== "undefined" && _mvWinVanilla[fn]) ? _reuseDrawers[fn] : null;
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
        const _gsSrc = String(_gsSet || "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
        const _vanillaGsSet = !/\.(?:call|apply)\s*\(/.test(_gsSrc) && _gsSrc.includes("this._data") && _gsSrc.includes("onChange") && _gsSrc.length <= 450;
        let _gsNoopSuppress = false;
        if (!_vanillaGsSet && window.Game_Map && Game_Map.prototype.requestRefresh && !Game_Map.prototype.requestRefresh._pmzSwNoop) {
            const _gmRr = Game_Map.prototype.requestRefresh;
            const _wrapRr = function() {
                if (_gsNoopSuppress) return;
                return _gmRr.apply(this, arguments);
            };
            _wrapRr._pmzSwNoop = true;
            Game_Map.prototype.requestRefresh = _wrapRr;
        }
        const wrappedGsSet = function(switchId, value) {
            let unchanged = false;
            if (switchId > 0 && window.$dataSystem && switchId < $dataSystem.switches.length &&
                Boolean(this._data[switchId]) === Boolean(value)) {
                if (_vanillaGsSet) return;
                unchanged = true;
            }
            const prevSup = _gsNoopSuppress;
            _gsNoopSuppress = unchanged;
            try {
                return _gsSet.call(this, switchId, value);
            } finally {
                _gsNoopSuppress = prevSup;
            }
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
})();
