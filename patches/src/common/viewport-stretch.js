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
