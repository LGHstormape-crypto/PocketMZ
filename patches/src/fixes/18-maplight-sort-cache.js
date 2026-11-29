    // ---- MPP_MapLight static skip + Tilemap._sortChildren dirty check (POCKETMZ_MAPLIGHT_CACHE=off disables) ----
    if (String((window.process && process.env && process.env.POCKETMZ_MAPLIGHT_CACHE) || "on").toLowerCase() !== "off" &&
        window.Tilemap) {

        const TM = Tilemap.prototype;
        if (hasPlugin("MPP_MapLight") && typeof TM._paintDarknessLayer === "function" && !TM._paintDarknessLayer._pmzMlCache) {
            const _origPaintDark = TM._paintDarknessLayer;
            const wrappedPaintDark = function(startX, startY) {
                const dl = this._darknessLayer;
                const db = dl && dl.bitmap;
                const al = this._additiveLayer;
                const ab = al && al.bitmap;
                const lights = this._layerLights;
                if (!this._needsRepaint && db && lights && window.$gameMap) {
                    const mapId = $gameMap.mapId ? $gameMap.mapId() : 0;
                    if (this._pmzMlMapId !== mapId) {
                        this._pmzMlMapId = mapId;
                        this._pmzMlMiss = 0;
                        this._pmzMlCool = 0;
                        this._pmzMlSig = null;
                    }
                    if (this._pmzMlCool > 0) {
                        this._pmzMlCool--;
                        this._pmzMlSig = null;
                        return _origPaintDark.call(this, startX, startY);
                    }
                    const ox = this.origin ? this.origin.x : 0;
                    const oy = this.origin ? this.origin.y : 0;
                    const dc = $gameMap.darknessColor();
                    let sig = startX + "|" + startY + "|" + ox + "|" + oy + "|" + dc + "|" + db.width + "x" + db.height + "|" + (ab ? ab.width + "x" + ab.height : "");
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
                } else {
                    this._pmzMlSig = null;
                }
                return _origPaintDark.call(this, startX, startY);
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
