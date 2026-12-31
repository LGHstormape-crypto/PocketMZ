    // 2. Input
    Input._updateGamepadState = function() {};

    // 4. Image cache budget
    const IMAGE_BUDGET_PX = (() => {
        // Cache limits count pixels, not the RGBA backing store's bytes.
        const unit = 1024 * 1024;
        try {
            if (window.process && process.env && process.env.PMZ_DUAL_SCREEN === "1") return 8 * unit;
            if (typeof require === "function" && /^SwapTotal:\s+0\s+kB/m.test(require("fs").readFileSync("/proc/meminfo", "utf8"))) {
                return 8 * unit;
            }
        } catch (_) {}
        return 16 * unit;
    })();
    const lastUse = new Map();
    let useTick = 0;
    const _loadBitmapFromUrl = ImageManager.loadBitmapFromUrl;
    ImageManager.loadBitmapFromUrl = function(url) {
        lastUse.set(url, ++useTick);
        return _loadBitmapFromUrl.call(this, url);
    };

    const bitmapPixels = bitmap => (bitmap && bitmap.isReady() ? bitmap.width * bitmap.height : 0);

    // Never drop what the current map needs: menus and battles return to it, and reloading
    // tilesets / standing pictures from the SD card took 0.7-5 s each when closing a menu.
    const imageUrl = (folder, name) => "img/" + folder + "/" + Utils.encodeURI(name) + ".png";
    const collectLiveBitmaps = () => {
        const live = new Set();
        const seen = new Set();
        const walk = node => {
            if (!node || typeof node !== "object" || seen.has(node)) return;
            seen.add(node);
            if (node.bitmap) live.add(node.bitmap);
            if (node.defaultBitmap) live.add(node.defaultBitmap);
            if (node._bitmap1) live.add(node._bitmap1);
            if (node._bitmap2) live.add(node._bitmap2);
            if (node._windowskin) live.add(node._windowskin);
            if (node.texture && node.texture.baseTexture) live.add(node.texture.baseTexture);
            if (Array.isArray(node._bitmaps)) {
                for (const bm of node._bitmaps) if (bm) live.add(bm);
            }
            if (node._prevSprite) walk(node._prevSprite);
            if (Array.isArray(node._cellSprites)) for (const cell of node._cellSprites) walk(cell);
            if (node._bitmap) live.add(node._bitmap);
            if (node._backBitmap) live.add(node._backBitmap);
            if (Array.isArray(node.bitmaps)) {
                for (const bm of node.bitmaps) if (bm) live.add(bm);
            }
            if (Array.isArray(node.children)) {
                for (const ch of node.children) walk(ch);
            }
        };
        try {
            const sm = window.SceneManager;
            if (sm) {
                walk(sm._scene);
                walk(sm._nextScene);
                walk(sm._previousScene);
                if (sm._backgroundBitmap) live.add(sm._backgroundBitmap);
                if (Array.isArray(sm._stack)) {
                    for (const sc of sm._stack) walk(sc);
                }
            }
        } catch (e) { return null; } // Incomplete live set: skip this trim.
        return live;
    };
    const protectedUrls = () => {
        const set = new Set();
        try {
            if (window.$gameMap && $gameMap.mapId() > 0) {
                const tileset = $gameMap.tileset();
                if (tileset) for (const n of tileset.tilesetNames) if (n) set.add(imageUrl("tilesets", n));
                if ($gameMap.parallaxName()) set.add(imageUrl("parallaxes", $gameMap.parallaxName()));
                const chars = [$gamePlayer, ...$gamePlayer.followers()._data, ...$gameMap.events()];
                for (const c of chars) if (c && c.characterName()) set.add(imageUrl("characters", c.characterName()));
            }
            if (window.$gameScreen && Array.isArray($gameScreen._pictures)) {
                for (const pic of $gameScreen._pictures) {
                    const nm = pic && typeof pic.name === "function" ? pic.name() : (pic && pic._name);
                    if (nm) set.add(imageUrl("pictures", nm));
                }
            }
            const sm = window.SceneManager;
            const inBattle = !!(window.Scene_Battle && sm && (
                sm._nextScene instanceof Scene_Battle ||
                (!sm._nextScene && sm._scene instanceof Scene_Battle) ||
                (Array.isArray(sm._stack) && sm._stack.some(sc => sc === Scene_Battle || sc instanceof Scene_Battle))
            ));
            if (inBattle && window.$gameMap) {
                if (typeof $gameMap.battleback1Name === "function" && $gameMap.battleback1Name()) {
                    set.add(imageUrl("battlebacks1", $gameMap.battleback1Name()));
                }
                if (typeof $gameMap.battleback2Name === "function" && $gameMap.battleback2Name()) {
                    set.add(imageUrl("battlebacks2", $gameMap.battleback2Name()));
                }
            }
            if (inBattle && window.$gameTroop && typeof $gameTroop.members === "function") {
                for (const en of $gameTroop.members()) {
                    if (en && typeof en.battlerName === "function" && en.battlerName()) {
                        set.add(imageUrl("enemies", en.battlerName()));
                        set.add(imageUrl("sv_enemies", en.battlerName()));
                    }
                }
            }
            if (window.$gameParty) {
                for (const a of $gameParty.members()) {
                    if (a.faceName()) set.add(imageUrl("faces", a.faceName()));
                    if (a.characterName()) set.add(imageUrl("characters", a.characterName()));
                    if (typeof a.battlerName === "function" && a.battlerName()) set.add(imageUrl("sv_actors", a.battlerName()));
                }
            }
        } catch (e) { return null; }
        return set;
    };

    ImageManager.gkdTrimCache = function(budget = IMAGE_BUDGET_PX) {
        const cache = this._cache;
        const urls = Object.keys(cache);
        let total = 0;
        for (const url of urls) total += cache[url] ? bitmapPixels(cache[url]) : 0;
        if (total <= budget) return 0;
        const target = budget * 0.7;
        const keep = protectedUrls();
        const live = collectLiveBitmaps();
        if (!keep || !live) return 0;
        // Cache aliases, system assets and scene sprites may share the same
        // bitmap, native image or PIXI base texture. Protect all such owners.
        const seen = new Set();
        for (const b of Object.values(this._system || {})) if (b) live.add(b);
        if (this._emptyBitmap) live.add(this._emptyBitmap);
        for (const url of urls) {
            const b = cache[url];
            if (!b) continue;
            if (keep.has(url) || /(^|\/)img\/system\//i.test(url) || b._reservationId ||
                !b.isReady() || (b._loadListeners && b._loadListeners.length)) live.add(b);
            for (const r of [b, b._image, b._baseTexture]) {
                if (!r) continue;
                if (seen.has(r)) live.add(r);
                seen.add(r);
            }
        }
        for (const b of Array.from(live)) {
            if (b._image) live.add(b._image);
            if (b._baseTexture) live.add(b._baseTexture);
        }
        urls.sort((a, b) => (lastUse.get(a) || 0) - (lastUse.get(b) || 0));
        let dropped = 0;
        for (const url of urls) {
            if (total <= target) break;
            const bitmap = cache[url];
            if (!bitmap) { delete cache[url]; lastUse.delete(url); continue; }
            const image = bitmap._image, base = bitmap._baseTexture;
            if (live.has(bitmap) || live.has(image) || live.has(base)) continue;
            total -= bitmapPixels(bitmap);
            delete cache[url];
            lastUse.delete(url);
            dropped++;
            try {
                if (image && typeof image._releasePix === "function") image._releasePix();
            } catch (_) {}
            // MZ Bitmap.destroy owns the base texture. Do not destroy it twice.
            if (!bitmap.destroyed && !bitmap._destroyed && !(base && (base.destroyed || base._destroyed))) {
                try {
                    if (typeof bitmap.destroy === "function") bitmap.destroy();
                    else if (base && typeof base.destroy === "function") base.destroy();
                } catch (_) {}
            }
        }
        return dropped;
    };

    // Collect detached JS wrappers and any remaining native buffers after a scene change.
    let gcPending = false;
    const runGc = () => {
        gcPending = false;
        if (typeof window.gc === "function") window.gc();
    };
    const _Scene_Base_create = Scene_Base.prototype.create;
    Scene_Base.prototype.create = function() {
        // Filter render targets are pooled per size and never released (34 pooled after
        // a few battles); between scenes none are in use, so drop them.
        try {
            const pool = Graphics.app && Graphics.app.renderer.filter.texturePool;
            if (pool) pool.clear(true);
        } catch (e) {}
        if (ImageManager.gkdTrimCache() > 0 && !gcPending) {
            gcPending = true;
            setTimeout(runGc, 500); // after the old scene's sprites are gone
        }
        _Scene_Base_create.call(this);
    };
    // Long stays in one scene (maps): check the budget every 60 s as well.
    setInterval(() => {
        const scene = window.SceneManager && SceneManager._scene;
        if (scene && !SceneManager.isSceneChanging() && ImageManager.gkdTrimCache() > 0) runGc();
    }, 60000);

    // 5. PIXI texture GC
    const _createPixiApp = Graphics._createPixiApp;
    Graphics._createPixiApp = function() {
        _createPixiApp.call(this);
        const gc = this._app && this._app.renderer && this._app.renderer.textureGC;
        if (gc) {
            gc.maxIdle = TEXTURE_GC_MAX_IDLE;
            gc.checkCountMax = 300;
        }
    };

    // 6. ColorFilter: enabled only when it changes something
    const isNeutral = u => {
        const t = u.colorTone, b = u.blendColor;
        return (Number(u.hue) || 0) % 360 === 0 &&
            (!t || (!t[0] && !t[1] && !t[2] && !t[3])) &&
            (!b || !b[3]) &&
            (u.brightness === undefined || Number(u.brightness) >= 255);
    };
    Object.defineProperty(ColorFilter.prototype, "enabled", {
        configurable: true,
        get() { return this._gkdEnabled !== false && !(this.uniforms && isNeutral(this.uniforms)); },
        set(value) { this._gkdEnabled = value; }
    });
