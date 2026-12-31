    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "filter-opt",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => !!(window.PIXI && ((PIXI.filters && PIXI.filters.AdvancedBloomFilter) || (PIXI.Container && PIXI.Container.prototype.renderAdvanced && PIXI.filters && PIXI.filters.AlphaFilter))),
        apply: () => {
    // ---- AdvancedBloomFilter internal compression (POCKETMZ_BLOOM_OPT=off disables) ----
    if (String((window.process && process.env && process.env.POCKETMZ_BLOOM_OPT) || "on").toLowerCase() !== "off" &&
        window.PIXI && PIXI.filters && PIXI.filters.AdvancedBloomFilter &&
        PIXI.filters.AdvancedBloomFilter.prototype.apply &&
        !PIXI.filters.AdvancedBloomFilter.prototype.apply._pmzBloomOpt) {

        const AB = PIXI.filters.AdvancedBloomFilter.prototype;
        const _origBloomApply = AB.apply;

        const destroyPool = pool => {
            if (!pool) return;
            for (const entry of pool.list) {
                if (entry && entry.rt) {
                    try { entry.rt.destroy(true); } catch (e) {}
                }
            }
            pool.list.length = 0;
        };

        const borrowSubRt = (filterSys, t, subRes) => {
            let pool = filterSys._pmzBloomPool;
            if (!pool) {
                pool = filterSys._pmzBloomPool = { key: "", list: [] };
                if (typeof filterSys.emptyPool === "function" && !filterSys.emptyPool._pmzBloomHook) {
                    const origEmpty = filterSys.emptyPool;
                    const wrappedEmpty = function() {
                        destroyPool(this._pmzBloomPool);
                        return origEmpty.apply(this, arguments);
                    };
                    wrappedEmpty._pmzBloomHook = true;
                    filterSys.emptyPool = wrappedEmpty;
                }
            }
            const bt = t.baseTexture;
            const w = bt ? bt.width : t.width;
            const h = bt ? bt.height : t.height;
            const key = w + "x" + h + "@" + subRes;
            if (pool.key !== key) {
                destroyPool(pool);
                pool.key = key;
            }
            for (let i = 0; i < pool.list.length; i++) {
                const slot = pool.list[i];
                if (!slot.inUse) {
                    slot.inUse = true;
                    slot.rt.filterFrame = t.filterFrame;
                    return slot.rt;
                }
            }
            const rt = PIXI.RenderTexture.create({ width: w, height: h, resolution: subRes });
            rt.filterFrame = t.filterFrame;
            pool.list.push({ rt, inUse: true });
            return rt;
        };

        const releaseSubRt = (filterSys, rt) => {
            const pool = filterSys._pmzBloomPool;
            if (!pool) return false;
            for (let i = 0; i < pool.list.length; i++) {
                if (pool.list[i].rt === rt) {
                    rt.filterFrame = null;
                    pool.list[i].inUse = false;
                    return true;
                }
            }
            return false;
        };

        const wrappedBloomApply = function(filterManager, input, output, clearMode, currentState) {
            if (!this._extractFilter || !this._blurFilter || !input || !filterManager) {
                return _origBloomApply.apply(this, arguments);
            }
            const mainRes = (filterManager.renderer && filterManager.renderer.resolution) || input.resolution || 1;
            const subRes = Math.max(0.125, Math.min(input.resolution || mainRes, mainRes * 0.5));
            this._extractFilter.resolution = subRes;
            this._blurFilter.resolution = subRes;
            if (this._blurFilter.quality > 2) {
                this._blurFilter.quality = 2;
            }

            const iRt = borrowSubRt(filterManager, input, subRes);
            const lRt = borrowSubRt(filterManager, input, subRes);
            const origGet = filterManager.getFilterTexture;
            const origRet = filterManager.returnFilterTexture;
            filterManager.getFilterTexture = function(inp, res) {
                if (!inp && (res === undefined || res === subRes)) {
                    return borrowSubRt(filterManager, input, subRes);
                }
                return origGet.apply(this, arguments);
            };
            filterManager.returnFilterTexture = function(rt) {
                if (releaseSubRt(filterManager, rt)) return;
                return origRet.apply(this, arguments);
            };
            try {
                this._extractFilter.apply(filterManager, input, iRt, 1, currentState);
                this._blurFilter.apply(filterManager, iRt, lRt, 1, currentState);
            } finally {
                filterManager.getFilterTexture = origGet;
                filterManager.returnFilterTexture = origRet;
                releaseSubRt(filterManager, iRt);
            }
            this.uniforms.bloomScale = this.bloomScale;
            this.uniforms.brightness = this.brightness;
            this.uniforms.bloomTexture = lRt;
            filterManager.applyFilter(this, input, output, clearMode);
            releaseSubRt(filterManager, lRt);
        };
        wrappedBloomApply._pmzBloomOpt = true;
        AB.apply = wrappedBloomApply;
    }

    // ---- AlphaFilter redundant FBO skip (POCKETMZ_ALPHAFILTER_SKIP=off disables) ----
    if (String((window.process && process.env && process.env.POCKETMZ_ALPHAFILTER_SKIP) || "on").toLowerCase() !== "off" &&
        window.PIXI && PIXI.Container && PIXI.Container.prototype.renderAdvanced &&
        PIXI.filters && PIXI.filters.AlphaFilter &&
        !PIXI.Container.prototype.renderAdvanced._pmzAlphaSkip) {

        const AlphaFilterCls = PIXI.filters.AlphaFilter;
        const NORMAL = PIXI.BLEND_MODES ? PIXI.BLEND_MODES.NORMAL : 0;
        const _origRenderAdvanced = PIXI.Container.prototype.renderAdvanced;

        const plainBlend = c => {
            if (c.blendMode !== undefined && c.blendMode !== NORMAL) return false;
            const ch = c.children;
            if (ch) {
                for (let i = 0; i < ch.length; i++) {
                    if (ch[i].visible && !plainBlend(ch[i])) return false;
                }
            }
            return true;
        };

        const hasVisibleChild = ch => {
            if (!ch || !ch.length) return false;
            for (let i = 0, n = ch.length; i < n; i++) {
                const c = ch[i];
                if (c && c.visible && c.renderable !== false && (c.worldAlpha === undefined || c.worldAlpha > 0)) return true;
            }
            return false;
        };

        const wrappedRenderAdvanced = function(renderer) {
            const filters = this.filters;
            if (!this._mask && filters && filters.length > 0) {
                let af = null, count = 0;
                for (let i = 0; i < filters.length; i++) {
                    const flt = filters[i];
                    if (flt && flt.enabled) {
                        if (++count > 1) break;
                        af = flt;
                    }
                }
                if (count === 1 && af instanceof AlphaFilterCls &&
                    (af.blendMode === undefined || af.blendMode === NORMAL) &&
                    (!af.state || af.state.blendMode === NORMAL)) {
                    const emptyTex = !(this._texture && this._texture.valid && (!PIXI.Texture || this._texture !== PIXI.Texture.EMPTY));
                    if (emptyTex && !hasVisibleChild(this.children)) {
                        return;
                    }
                    if (!this.filterArea &&
                        (this.worldAlpha >= 0.998 || !this.children || this.children.length === 0) &&
                        Math.abs(af.alpha - 1) <= 0.002 &&
                        plainBlend(this)) {
                        this._render(renderer);
                        const ch = this.children;
                        for (let i = 0, j = ch.length; i < j; i++) {
                            ch[i].render(renderer);
                        }
                        return;
                    }
                }
            }
            return _origRenderAdvanced.call(this, renderer);
        };
        wrappedRenderAdvanced._pmzAlphaSkip = true;
        PIXI.Container.prototype.renderAdvanced = wrappedRenderAdvanced;
    }
        },
    });
