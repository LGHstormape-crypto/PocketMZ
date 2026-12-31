/*:
 * @target MZ
 * @plugindesc PocketMZ: speed fixes for specific third-party plugins (load last).
 * @author PocketMZ (GPL-3.0-only)
 *
 * @help
 * Each fix registers via registerFix({ id, engines, defaultEnabled, detect, apply }).
 * Per-game overrides in pocketmz.json:
 *   "pluginFixes": { "disable": ["fix-id"], "enable": ["fix-id"] }
 * Or via env vars: POCKETMZ_FIXES_DISABLE / POCKETMZ_FIXES_ENABLE (comma-separated).
 */

(() => {
    "use strict";

    const hasPlugin = name => Array.isArray(window.$plugins) && $plugins.some(p => p && p.name === name && p.status);
    const __pmzEnv = (window.process && window.process.env) || {};
    const __pmzEng = (window.Utils && Utils.RPGMAKER_NAME === "MV") ? "mv" : "mz";

    function __pmzParseList(val) {
        if (Array.isArray(val)) return val.map(x => String(x || "").trim().toLowerCase()).filter(Boolean);
        if (typeof val === "string") return val.split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
        return [];
    }

    function __pmzReadPluginFixesCfg() {
        const out = { disable: [], enable: [] };
        const merge = src => {
            if (!src || typeof src !== "object") return;
            if (Array.isArray(src.disable)) out.disable.push(...__pmzParseList(src.disable));
            if (Array.isArray(src.enable)) out.enable.push(...__pmzParseList(src.enable));
        };
        try {
            const req = typeof window.require === "function" ? window.require : (typeof require === "function" ? require : null);
            if (req) {
                const fs = req("fs");
                const path = req("path");
                const appDir = (typeof nw !== "undefined" && nw && nw.__dirname)
                    || (window.process && window.process.mainModule && window.process.mainModule.filename
                        ? path.dirname(window.process.mainModule.filename) : null);
                if (appDir) {
                    const cfgPath = path.join(appDir, "pocketmz.json");
                    if (fs.existsSync(cfgPath)) {
                        const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
                        if (raw && raw.pluginFixes) merge(raw.pluginFixes);
                    }
                }
            }
        } catch (_) {}
        if (globalThis.__pmzPluginFixes && typeof globalThis.__pmzPluginFixes === "object") {
            merge(globalThis.__pmzPluginFixes);
        }
        if (__pmzEnv.POCKETMZ_FIXES_DISABLE) out.disable.push(...__pmzParseList(__pmzEnv.POCKETMZ_FIXES_DISABLE));
        if (__pmzEnv.POCKETMZ_FIXES_ENABLE) out.enable.push(...__pmzParseList(__pmzEnv.POCKETMZ_FIXES_ENABLE));
        return {
            disable: new Set(out.disable),
            enable: new Set(out.enable),
        };
    }

    const __pmzFixes = [];
    const registerFix = spec => {
        if (!spec || !spec.id || typeof spec.apply !== "function") return;
        __pmzFixes.push(spec);
    };
    globalThis.__pmzRegisterFix = registerFix;
// --- module: patches/src/fixes/01-picture-color-change.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "picture-color-change",
        engines: ["mv"],
        defaultEnabled: true,
        detect: () => hasPlugin("PictureColorChange"),
        apply: () => {
    // ---- PictureColorChange (MV; picture hue / tint) ---------------------------
    //   Its Sprite_Picture#updateBitmap copies every newly shown picture into a new
    //   canvas Bitmap (so the cached image is never tinted in place), even when the
    //   picture has no hue and no tint, and drops the previous copy without freeing it.
    //   With stand-up pictures changing on every line (1600x1000 = 6 MB per copy) the
    //   copies filled the renderer's memory within two minutes. Same result here: an
    //   untinted picture shows the cached bitmap itself (no copy); a tinted one gets a
    //   copy as before, and the previous copy of that sprite is freed at once.
    if (hasPlugin("PictureColorChange") && window.Sprite_Picture && Bitmap.prototype.setTint &&
            Game_Picture.prototype.rotateHue && Utils.RPGMAKER_NAME === "MV") {
        const release = b => {
            try {
                const bt = b && (b.__baseTexture || b._baseTexture);
                if (bt) {
                    const tm = window.Graphics && Graphics._renderer && Graphics._renderer.textureManager;
                    if (tm && typeof tm.destroyTexture === "function") tm.destroyTexture(bt, false);
                    if (typeof bt.destroy === "function") bt.destroy();
                    b.__baseTexture = null;
                }
                if (b.__canvas) { b.__canvas.width = 0; b.__canvas.height = 0; b.__canvas = null; b.__context = null; }
            } catch (e) { /* not used any more anyway */ }
        };
        const dropCopy = sp => { if (sp._pmzCopy) { const c = sp._pmzCopy; sp._pmzCopy = null; if (sp.bitmap !== c) release(c); } };
        const scaleOf = src => {
            if (src && typeof src._pmzScale === "number" && src._pmzScale > 0 && src._pmzScale < 1) return src._pmzScale;
            const r = window.Graphics && Graphics._renderer && Graphics._renderer.resolution;
            return (typeof r === "number" && r > 0 && r < 0.99) ? r : 1;
        };
        Sprite_Picture.prototype.updateBitmap = function() {
            const picture = this.picture();
            const isPictureChanged = picture && picture.name() !== this._pictureName;
            // MV core
            if (picture) {
                const pictureName = picture.name();
                if (this._pictureName !== pictureName) {
                    this._pictureName = pictureName;
                    this.defaultBitmap = null;
                    this.loadBitmap();
                    dropCopy(this);
                }
                this.visible = true;
            } else {
                this._pictureName = "";
                this.defaultBitmap = null;
                this.bitmap = null;
                this.visible = false;
            }
            if (!picture) {
                this.__hue = 0;
                this.__tint = 0xFFFFFF;
                this.tint = 0xFFFFFF;
                this.defaultBitmap = null;
                dropCopy(this);
                return;
            }
            const isHueChanged = picture.hue != this.__hue;
            const isTintChanged = picture.tint != this.__tint;
            if (isHueChanged || isTintChanged || isPictureChanged) {
                this.__hue = picture.hue;
                this.__tint = picture.tint;
                const reqToken = (this._pmzColorReq = (this._pmzColorReq || 0) + 1);
                this.bitmap.addLoadListener(() => {
                    if (this._pmzColorReq !== reqToken) return;
                    if (isPictureChanged) this.defaultBitmap = this.bitmap;
                    const src = this.defaultBitmap;
                    if (!src) return;
                    const hue = this.__hue || 0;
                    const tint = this.__tint === undefined ? 0xFFFFFF : this.__tint;
                    const old = this._pmzCopy;
                    // setTint() in PictureColorChange.js is pure RGB multiplication, equivalent to PIXI Sprite.tint.
                    // Reuse src directly with GPU Sprite.tint whenever hue === 0 (0 extra Canvas, 0 getImageData).
                    if (hue === 0) {
                        this.bitmap = src;
                        this.tint = tint;
                        this._pmzCopy = null;
                        if (old && old !== src) release(old);
                        return;
                    }
                    // When rotateHue !== 0, clone at physical scale (e.g. 0.64 -> 1024x640) and preserve logical dims.
                    const k = scaleOf(src);
                    const lw = src.width | 0, lh = src.height | 0;
                    const sw = Math.max(1, Math.round(lw * k)), sh = Math.max(1, Math.round(lh * k));
                    const bitmap = new Bitmap(sw, sh);
                    bitmap.smooth = true;
                    const sImg = (src._pmzScale && src._image) ? src._image : null;
                    if (sImg && bitmap._context) {
                        bitmap._context.drawImage(sImg, 0, 0, sw, sh);
                        if (bitmap._setDirty) bitmap._setDirty();
                    } else {
                        bitmap.blt(src, 0, 0, lw, lh, 0, 0, sw, sh);
                    }
                    if (k < 1 && sw < lw && sh < lh) {
                        const actualScale = sw / lw;
                        bitmap._pmzScale = actualScale;
                        bitmap._pmzW = lw;
                        bitmap._pmzH = lh;
                        const bt = bitmap.__baseTexture || bitmap._baseTexture;
                        if (bt) {
                            bt.resolution = actualScale;
                            bt.realWidth = sw; bt.realHeight = sh;
                            bt.width = lw; bt.height = lh;
                            const _dims = bt._updateDimensions;
                            if (_dims) bt._updateDimensions = function() { _dims.apply(this, arguments); this.width = lw; this.height = lh; };
                        }
                    }
                    this.bitmap = bitmap;
                    this.tint = tint;
                    this._pmzCopy = bitmap;
                    bitmap.rotateHue(hue);
                    if (old && old !== bitmap) release(old);
                });
            }
        };
    }
        },
    });
// --- module: patches/src/fixes/02-filter-selectable-items.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "filter-selectable-items",
        engines: ["mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("FilterSelectableItems"),
        apply: () => {
    // ---- FilterSelectableItems (game data bug, same on PC) --------------------
    //   "SetSelectableItems" restricts the Select Item window to a list of item IDs.
    //   2 of its 71 uses in this game have an empty list (e.g. map 118 EV002, the
    //   persuasion that then checks for item 502), which leaves the window empty and
    //   the player stuck with "cancel". An empty list now means "no restriction".
    if (hasPlugin("FilterSelectableItems")) {
        const key = "FilterSelectableItems:SetSelectableItems";
        const orig = PluginManager._commands && PluginManager._commands[key];
        if (orig) {
            PluginManager._commands[key] = function(args) {
                let ids = [];
                try { ids = JSON.parse(args.itemIds || "[]"); } catch (e) {}
                if (!Array.isArray(ids) || ids.length === 0) {
                    return PluginManager.callCommand(this, "FilterSelectableItems", "ClearSelectableItems", {});
                }
                return orig.apply(this, arguments);
            };
        }
    }
        },
    });
// --- module: patches/src/fixes/03-artm-player-sensor.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "artm-player-sensor",
        engines: ["mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("ARTM_PlayerSensorMZ"),
        apply: () => {
    // ---- ARTM_PlayerSensorMZ -------------------------------------------------
    if (hasPlugin("ARTM_PlayerSensorMZ") && Game_CharacterBase.prototype.isMapPassableEx) {
        const P = PluginManager.parameters("ARTM_PlayerSensorMZ");
        const rawEvent = String(P.Event_Decision === undefined ? "false" : P.Event_Decision);
        const rawRegion = String(P.Region_Decision === undefined ? "[]" : P.Region_Decision).trim();
        const plain = s => s.indexOf("\\") < 0;
        if (plain(rawEvent) && (rawRegion === "" || rawRegion === "[]")) {
            const defEventDecision = rawEvent.trim().toLowerCase() === "true";
            const origPassable = Game_CharacterBase.prototype.isMapPassableEx;

            // ConvSw(): plain "true"/"1" -> 1, other strings -> 0, non-strings as they are
            const fastEventDecision = raw => {
                if (typeof raw !== "string") return parseInt(raw, 10);
                if (!plain(raw)) return undefined;
                return (raw.toLowerCase() === "true" || raw === "1") ? 1 : 0;
            };
            // ConvVb(): plain values are returned as they are
            const fastRegionDecision = raw => {
                if (typeof raw === "string" && !plain(raw)) return undefined;
                return parseInt(raw, 10);
            };

            Game_CharacterBase.prototype.isMapPassableEx = function(x, y, d) {
                const ed = fastEventDecision(this._eventDecision);
                const rd = fastRegionDecision(this._regionDecision);
                if (ed === undefined || rd === undefined) return origPassable.apply(this, arguments);
                const x2 = $gameMap.roundXWithDirection(x, d);
                const y2 = $gameMap.roundYWithDirection(y, d);
                if (!$gameMap.isPassable(x, y, d) || !$gameMap.isPassable(x2, y2, this.reverseDir(d))) {
                    return false;
                }
                if (ed === 1 || (ed === -1 && defEventDecision)) {
                    if ($gameMap.eventsXyNt(x2, y2).some(event => event.isNormalPriority())) return false;
                }
                // getRegionIds(DefRegionDecisions=[], regionDecision): [n] when n > 0
                if (rd > 0 && $gameMap.regionId(x2, y2) === rd) return false;
                return true;
            };

            // sensorFan(): the fan (this._coordinate) depends only on the event's tile, facing,
            // range and the static map; only the final "is the player inside" test depends on
            // the player. The plugin rebuilt the fan for every sensing event every frame (and
            // re-parsed parameters in every loop step). Rebuild it only when its inputs change.
            const realOk = s => s === undefined || (plain(String(s)) && isFinite(String(s)));
            const clampReal = s => Math.min(Math.max(isFinite(s) ? parseFloat(s) : 0, 0), 0.999);   // CEC_float(.., 0, 0.999)
            const fan = Game_Event.prototype.sensorFan;
            if (fan && realOk(P.Real_Range_X) && realOk(P.Real_Range_Y)) {
                const realX = clampReal(P.Real_Range_X), realY = clampReal(P.Real_Range_Y);
                const T = {   // testSensorFanDir (plugin-private table, same code)
                    "8": { "8": () => false, "2": () => false,
                           "6": (a, b, c) => { c = Math.ceil(c); return c <= a + b && c >= a - b; },
                           "4": (a, b, c) => { c = Math.floor(c); return c <= a - b && c >= a + b; } },
                    "6": { "6": () => false, "4": () => false,
                           "8": (a, b, c) => { c = Math.floor(c); return c >= a - b && c <= a + b; },
                           "2": (a, b, c) => { c = Math.ceil(c); return c >= a - b && c <= a + b; } },
                    "4": { "6": () => false, "4": () => false,
                           "8": (a, b, c) => { c = Math.floor(c); return c <= a + b && c >= a - b; },
                           "2": (a, b, c) => { c = Math.ceil(c); return c <= a + b && c >= a - b; } },
                    "2": { "8": () => false, "2": () => false,
                           "6": (a, b, c) => { c = Math.ceil(c); return c >= a - b && c <= a + b; },
                           "4": (a, b, c) => { c = Math.floor(c); return c >= a - b && c <= a + b; } }
                };
                // isSideSearch arguments after the fan loop (diagoDir reversed once)
                const SIDE = { 8: [6, 4, -1, 0], 6: [2, 8, 0, -1], 4: [8, 2, 0, 1], 2: [4, 6, 1, 0] };
                const fanKey = ev => {
                    const ed = fastEventDecision(ev._eventDecision), rd = fastRegionDecision(ev._regionDecision);
                    if (ed === undefined || rd === undefined || ed === 1 || (ed === -1 && defEventDecision)) return null;
                    const df = ev.getDirectionFixed();
                    return [ev.x, ev.y, df === -1 ? ev.direction() : df, ev.getSensorRange(), ev.getTerrainDecision(), rd,
                            $gameMap.mapId(), $gameMap.tilesetId(), $gameMap.width(), $gameMap.height()].join(",");
                };
                const fanCache = new WeakMap();   // Game_Event -> { key, coords }: kept off the event so JsonEx never saves it
                const fastFan = function() {
                    const key = fanKey(this);
                    if (key === null) return fan.apply(this, arguments);
                    const c = fanCache.get(this);
                    if (!c || c.key !== key) {
                        const r = fan.apply(this, arguments);
                        fanCache.set(this, { key, coords: this._coordinate });
                        return r;
                    }
                    const sensorRange = this.getSensorRange();
                    const df = this.getDirectionFixed();
                    const dir = df === -1 ? this.direction() : df;
                    const px = $gamePlayer._realX, py = $gamePlayer._realY;
                    const rex = this._realX, rey = this._realY;
                    const found = this.isSensorFound();
                    const pyDir = "" + $gamePlayer.direction();
                    this.setSensorRangeC(sensorRange);
                    this._coordinate = c.coords;
                    const side = SIDE[dir];
                    if (!side) return false;
                    if (this.isSideSearch(side[0], side[1], side[2], side[3])) return true;
                    const cs = c.coords, t = T[dir];
                    for (let i = 0; i < cs.length; i++) {
                        const q = cs[i];
                        if (q[2] === "Add" || q[2] === "C" || (q[0] === 0 && q[1] === 0)) continue;
                        let hx, hy;
                        if (dir === 8) {
                            hx = px <= rex + q[0] + realX && px >= rex + q[0] - realX;
                            hy = py <= rey - Math.abs(q[0]) + realY && py >= rey + q[1] - realY;
                            if (hx && hy) return true;
                            if (found && hy && t[pyDir](rex + q[0], realX, px)) return true;
                        } else if (dir === 6) {
                            hy = py >= rey + q[1] - realY && py <= rey + q[1] + realY;
                            hx = px >= rex + Math.abs(q[1]) - realX && px <= rex + q[0] + realX;
                            if (hy && hx) return true;
                            if (found && hx && t[pyDir](rey + q[1], realY, py)) return true;
                        } else if (dir === 4) {
                            hy = py <= rey + q[1] + realY && py >= rey + q[1] - realY;
                            hx = px <= rex - Math.abs(q[1]) + realX && px >= rex + q[0] - realX;
                            if (hy && hx) return true;
                            if (found && hx && t[pyDir](rey + q[1], realY, py)) return true;
                        } else {
                            hy = py >= rey + Math.abs(q[0]) - realY && py <= rey + q[1] + realY;
                            hx = px >= rex + q[0] - realX && px <= rex + q[0] + realX;
                            if (hy && hx) return true;
                            if (found && hy && t[pyDir](rex + q[0], realX, px)) return true;
                        }
                    }
                    return false;
                };
                Game_Event.prototype.sensorFan = fastFan;
                window.PMZ_FIX = Object.assign(window.PMZ_FIX || {}, { sensorFanOrig: fan, sensorFanFast: fastFan });
            }

            // isSideSearch(): same code with the two global parameters parsed once
            // (CEC() re-parsed them on every call: 93 of 128 us per sensing event per frame).
            const boolOk = s => s === undefined || plain(String(s));
            const side = Game_Event.prototype.isSideSearch;
            if (side && boolOk(P.Both_Sensor) && boolOk(P.Terrain_Decision)) {
                const pb = s => { s = String(s === undefined ? "" : s); if (s === "") return false; s = s.toUpperCase(); return s === "ON" || s === "TRUE" || s === "1"; };
                const bothSensor = pb(P.Both_Sensor), terrainDecision = pb(P.Terrain_Decision);
                const BIAS = 0.9999;
                const realX = clampReal(P.Real_Range_X), realY = clampReal(P.Real_Range_Y);
                const fastSide = function(directionR, directionL, vx, vy) {
                    const sx = this.deltaXFrom($gamePlayer._realX);
                    const sy = this.deltaYFrom($gamePlayer._realY);
                    const key = "" + $gamePlayer.direction() + vx + vy;
                    const ex = this.x, ey = this.y;
                    let biasX = [0, 0], biasY = [0, 0];
                    if (this.getSensorType() === "f") {
                        biasX = [{ "60-1": -BIAS, "40-1": -BIAS }[key] ?? 0, { "401": BIAS, "601": BIAS }[key] ?? 0];
                        biasY = [{ "210": -BIAS, "810": -BIAS }[key] ?? 0, { "8-10": BIAS, "2-10": BIAS }[key] ?? 0];
                    }
                    const bs = this.getBothSensor();
                    if ((bs === -1 && bothSensor) || bs === 1) {
                        const td = this.getTerrainDecision();
                        if (td === 1 || (td === -1 && terrainDecision)) {
                            this.setBothSensorRight(this.isMapPassableEx(ex, ey, directionR));
                            this.setBothSensorLeft(this.isMapPassableEx(ex, ey, directionL));
                        } else {
                            this.setBothSensorRight(true);
                            this.setBothSensorLeft(true);
                        }
                    } else {
                        this.setBothSensorRight(false);
                        this.setBothSensorLeft(false);
                    }
                    if (this.getBothSensorRight() &&
                        sx >= vx + biasX[0] - realX && sx <= vx + biasX[1] + realX &&
                        sy >= vy + biasY[0] - realY && sy <= vy + biasY[1] + realY) return true;
                    vx = vx === 0 ? vx : -vx;
                    vy = vy === 0 ? vy : -vy;
                    if (this.getBothSensorLeft() &&
                        sx >= vx + biasX[0] - realX && sx <= vx + biasX[1] + realX &&
                        sy >= vy + biasY[0] - realY && sy <= vy + biasY[1] + realY) return true;
                    return false;
                };
                if (realOk(P.Real_Range_X) && realOk(P.Real_Range_Y)) {
                    Game_Event.prototype.isSideSearch = fastSide;
                    window.PMZ_FIX = Object.assign(window.PMZ_FIX || {}, { isSideSearchOrig: side, isSideSearchFast: fastSide });
                }
            }
        }
    }
        },
    });
// --- module: patches/src/fixes/04-character-picture-manager.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "character-picture-manager",
        engines: ["mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("CharacterPictureManager"),
        apply: () => {
    // ---- CharacterPictureManager (triacontane, stand pictures) -----------------
    //   Every frame, for every picture layer of every shown actor, the plugin copies and
    //   reverses the layer's file list and tests each file with 10 new closures, one of
    //   them eval(file.Script), until one matches. A game with 1179 files / 1140 scripts
    //   (a battle-heavy MZ game) spent ~13 of ~29 ms per battle frame there, mostly in a.hpRate(): its mhp
    //   runs through every trait/passive-skill plugin (~35 us each) and was asked up to twice
    //   per file. Same tests here, same order and short-circuiting, the HP rate computed once
    //   per scan (it cannot change during it), no copies/closures, each script compiled
    //   once. Scripts that are not a plain expression (statements, strings, comments
    //   inside) and scripts that need the plugin's own scope still go through the plugin.
    //   Only applied when the plugin's code is the version this was written against.
    if (hasPlugin("CharacterPictureManager") && Scene_Base.prototype.updateStandPicture) {
        const EXPECT = ["!file.HpUpperLimit || file.HpUpperLimit >= a.hpRate() * 100",
            "!file.HpLowerLimit || file.HpLowerLimit <= a.hpRate() * 100", "!file.Damage || a.isDamage()",
            "!file.Action || a.isAction()", "!file.State || a.isStateAffected(file.State)",
            "!file.Weapon || a.hasWeapon($dataWeapons[file.Weapon])", "!file.Armor || a.hasArmor($dataArmors[file.Armor])",
            "!file.Note || this.findStandPictureMeta() === file.Note", "!file.Switch || $gameSwitches.value(file.Switch)",
            "!file.Script || eval(file.Script)"];
        const compile = src => {
            let s = String(src);
            if (/['"`\\]|\/\*/.test(s)) return null;          // strings / escapes / block comments
            const c = s.indexOf("//");
            if (c >= 0) s = s.slice(0, c);                     // trailing line comment
            s = s.trim().replace(/;+\s*$/, "").trim();
            if (!s || s[0] === "{" || /[;\n]/.test(s)) return null; // one expression only
            try { return new Function("a", "file", "picture", "return (" + s + ");"); } catch (e) { return null; }
        };
        const patch = P => {
            if (!P || typeof P.setFileNameIfValid !== "function" || typeof P.updatePictureFiles !== "function") return;
            const srcSet = String(P.setFileNameIfValid), srcUpd = String(P.updatePictureFiles);
            let at = 0;
            for (const e of EXPECT) { const i = srcSet.indexOf(e, at); if (i < 0) return; at = i + e.length; }
            if (!srcUpd.includes("picture.FileList.clone().reverse().some(file => this.setFileNameIfValid(file, picture))")) return;
            const origSet = P.setFileNameIfValid, origUpd = P.updatePictureFiles;
            const scripts = new Map();                         // script text -> function | null (use plugin)
            P.setFileNameIfValid = function(file, picture) {
                let fn = null;
                if (file.Script) {
                    fn = scripts.get(file.Script);
                    if (fn === undefined) { fn = compile(file.Script); scripts.set(file.Script, fn); }
                    if (fn === null) return origSet.call(this, file, picture);
                }
                picture.FileName = null;
                const a = this._actor;
                // a.hpRate() is the expensive part (mhp goes through every trait/passive plugin:
                // ~35 us on RK3566 in that game); it cannot change during one scan of the lists
                const hpr = () => this._gkdHpScan ? (this._gkdHp === undefined ? (this._gkdHp = a.hpRate() * 100) : this._gkdHp) : a.hpRate() * 100;
                if ((!file.HpUpperLimit || file.HpUpperLimit >= hpr()) &&
                    (!file.HpLowerLimit || file.HpLowerLimit <= hpr()) &&
                    (!file.Damage || a.isDamage()) &&
                    (!file.Action || a.isAction()) &&
                    (!file.State || a.isStateAffected(file.State)) &&
                    (!file.Weapon || a.hasWeapon($dataWeapons[file.Weapon])) &&
                    (!file.Armor || a.hasArmor($dataArmors[file.Armor])) &&
                    (!file.Note || this.findStandPictureMeta() === file.Note) &&
                    (!file.Switch || $gameSwitches.value(file.Switch))) {
                    if (fn) {
                        let ok;
                        try { ok = fn.call(this, a, file, picture); } catch (e) {
                            if (!(e instanceof ReferenceError)) throw e;
                            scripts.set(file.Script, null);    // needs the plugin's scope
                            return origSet.call(this, file, picture);
                        }
                        if (!ok) return false;
                    }
                    picture.FileName = file.FileName;
                    return true;
                }
                return false;
            };
            // Memo: when every file of an actor only tests HP limits, states and scripts made of
            // a.isStateAffected(n) / a.tpRate() / a.hpRate() and operators, the chosen files depend
            // on (HP rate, TP rate, states) only: if those did not change, the last result is reused.
            const memoOk = new WeakMap();
            const plainScript = src => /^[\s()0-9.<>=!&|+\-*\/;]*$/.test(String(src).replace(/\/\/[^\n]*/g, "")
                .replace(/a\.isStateAffected\(\d+\)|a\.tpRate\(\)|a\.hpRate\(\)/g, ""));
            const canMemo = pics => {
                let ok = memoOk.get(pics);
                if (ok === undefined) {
                    ok = pics.every(pic => !pic.DynamicFileName && (pic.FileList || []).every(f =>
                        !f.Damage && !f.Action && !f.Weapon && !f.Armor && !f.Note && !f.Switch &&
                        (!f.Script || (plainScript(f.Script) && compile(f.Script)))));
                    memoOk.set(pics, ok);
                }
                return ok;
            };
            P.updatePictureFiles = function() {
                const pics = this._standPictures;
                let key = null;
                this._gkdHp = undefined;
                if (canMemo(pics)) {
                    const a = this._actor;
                    this._gkdHp = a.hpRate() * 100;
                    key = this._gkdHp + "|" + a.tpRate() + "|" + a._states.join(",");
                    if (key === this._gkdKey) {
                        pics.forEach((pic, i) => { if (pic.FileList && pic.FileList.length) pic.FileName = this._gkdNames[i]; });
                        return pics;
                    }
                }
                this._gkdHpScan = true;
                try { this._standPictures.forEach(picture => {
                    if (!picture.FileList) return;
                    const list = picture.FileList;
                    for (let i = list.length - 1; i >= 0; i--) {
                        if (this.setFileNameIfValid(list[i], picture)) break;
                    }
                    if (!picture.FileName && picture.DynamicFileName) {
                        picture.FileName = this.createDynamicFileName(picture.DynamicFileName);
                    }
                }); } finally { this._gkdHpScan = false; }
                if (key !== null) { this._gkdKey = key; this._gkdNames = pics.map(pic => pic.FileName); }
                return this._standPictures;
            };
            window.PMZ_FIX = Object.assign(window.PMZ_FIX || {}, {
                cpmProto: P, cpmSetOrig: origSet, cpmUpdOrig: origUpd,
                cpmSetFast: P.setFileNameIfValid, cpmUpdFast: P.updatePictureFiles, cpmScripts: scripts, cpmCanMemo: canMemo });
        };
        let tried = false;
        const _updateStandPicture = Scene_Base.prototype.updateStandPicture;
        Scene_Base.prototype.updateStandPicture = function(actor) {
            _updateStandPicture.apply(this, arguments);
            if (!tried && this._standSprites && actor) {
                const s = this._standSprites.get(actor.actorId());
                if (s && s._pictures) { tried = true; patch(Object.getPrototypeOf(s._pictures)); }
            }
        };
    }
        },
    });
// --- module: patches/src/fixes/05-panda-resource-preload.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "panda-resource-preload",
        engines: ["mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("PANDA_ResourcePreLoad"),
        apply: () => {
    // ---- PANDA_ResourcePreLoad (MZ; preloads the audio of every event) --------
    //   Its Game_Interpreter#loadImages calls AudioManager.preloadAudio for every BGM / BGS /
    //   ME / SE an event mentions, and preloadAudio keeps each WebAudio (decoded PCM) in
    //   AudioManager._audioBuffers forever; nothing plays from there (AudioManager makes its
    //   own buffer when it plays). After a few maps and battles 126 MB of decoded music
    //   stayed in memory and the game ran out of RAM within 5 minutes. Here music (bgm/ bgs/
    //   me/) is not preloaded (read from the local file when it plays), and a sound effect is
    //   decoded once and dropped again (PocketMZ_Handheld's SE cache keeps the PCM for the
    //   plays). POCKETMZ_PRELOAD_FIX=off keeps the plugin's own behaviour.
    if (hasPlugin("PANDA_ResourcePreLoad") &&
        String((window.process && process.env && process.env.POCKETMZ_PRELOAD_FIX) || "on") !== "off") {
        if (window.AudioManager && AudioManager.preloadAudio) {
            AudioManager.preloadAudio = function(folder, name) {
                if (!name || folder !== "se/") return;
                const key = folder + name;
                const seen = this._audioBuffers || (this._audioBuffers = []);
                if (seen[key]) return;
                seen[key] = true;                                  // the plugin only checks for presence
                if (!window.PMZ_SE) return;                        // no SE cache: nothing to warm up
                const buffer = this.createBuffer(folder, name);
                buffer.addLoadListener(() => buffer.destroy());    // the cache keeps the decoded PCM
            };
        }
        if (window.Game_Interpreter && Game_Interpreter.prototype.loadImages && !Game_Interpreter.prototype.loadImages._pmzPandaCap) {
            const _pandaLoad = Game_Interpreter.prototype.loadImages;
            const cappedLoad = function() {
                if (!Array.isArray(this._list)) return;
                const origList = this._list;
                if (origList.length > 200) {
                    this._list = origList.slice(0, 200);
                    try { return _pandaLoad.apply(this, arguments); }
                    finally { this._list = origList; }
                }
                return _pandaLoad.apply(this, arguments);
            };
            cappedLoad._pmzPandaCap = true;
            Game_Interpreter.prototype.loadImages = cappedLoad;
        }
    }
        },
    });
// --- module: patches/src/fixes/06-apng-picture.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "apng-picture",
        engines: ["mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("ApngPicture"),
        apply: () => {
    // ---- ApngPicture / PixiApngAndGif (MZ; startup pre-decode OOM & canvas bloat) -
    //   1) CachePolicy=2 decodes every registered APNG at Scene_Boot (e.g. 31 files,
    //      795 frames, 485 MB raw RGBA -> >740 MB with per-frame <canvas> -> OOM).
    //      Downgrade CachePolicy=2 -> 1 (on-demand cached) before cacheStartup fires.
    //   2) PixiApngAndGif creates one <canvas> (Cairo surface) per frame via
    //      BaseTexture.from(canvas) + putImageData(). On PIXI v5 with BufferResource,
    //      intercept canvas/BaseTexture.from during decode to upload UPNG's Uint8Array
    //      directly with zero <canvas> allocation, halving memory per APNG.
    //   3) Bound _spriteCache with an off-screen LRU (<=3 sprites, <=48 MB RGBA),
    //      skip caching huge (>48 MB) APNGs, stop tickers on removeApng, and free
    //      backing buffers + tickers on destroyApng. POCKETMZ_APNG_FIX=off disables.
    if (hasPlugin("ApngPicture") && window.SceneManager && SceneManager.setupApngLoaderIfNeed &&
        String((window.process && process.env && process.env.POCKETMZ_APNG_FIX) || "on") !== "off") {
        const MAX_CACHE_COUNT = 4;
        const MAX_CACHE_BYTES = 48 * 1024 * 1024;

        const apngBytes = sp => {
            if (!sp || !sp.pixiApng || !sp.pixiApng.textures) return 0;
            let total = 0;
            const seen = new Set();
            for (const tx of sp.pixiApng.textures) {
                const bt = tx && tx.baseTexture;
                if (!bt || seen.has(bt)) continue;
                seen.add(bt);
                total += (bt.realWidth || bt.width || 0) * (bt.realHeight || bt.height || 0) * 4;
            }
            return total;
        };

        const releaseApngSprite = sp => {
            const pa = sp && sp.pixiApng;
            if (!pa) return;
            try { pa.stop(); } catch (e) {}
            if (pa.ticker && typeof pa.ticker.destroy === "function") {
                try { pa.ticker.destroy(); } catch (e) {}
            }
            const txs = pa.textures;
            if (Array.isArray(txs)) {
                const seenBt = new Set();
                const seenTx = new Set();
                for (const tx of txs) {
                    if (!tx || seenTx.has(tx)) continue;
                    seenTx.add(tx);
                    const bt = tx.baseTexture;
                    if (bt && !seenBt.has(bt)) {
                        seenBt.add(bt);
                        const res = bt.resource;
                        if (res) {
                            if (res.data) res.data = null;
                            if (res.source && res.source.tagName === "CANVAS") {
                                res.source.width = 0;
                                res.source.height = 0;
                            }
                        }
                        try { bt.destroy(); } catch (e) {}
                    }
                    try { tx.destroy(); } catch (e) {}
                }
                pa.textures = [];
            }
        };

        // 1. Zero-canvas BufferResource decode path (PIXI v5) + downsample/stride & disk cache for huge APNGs
        const HUGE_APNG_BYTES = 24 * 1024 * 1024;
        const TARGET_APNG_BYTES = 20 * 1024 * 1024;
        const APNG_MAGIC = 0x415A4D50;   // "PMZA"

        const readApngHeader = u8 => {
            if (!u8 || u8.length < 33 || u8[0] !== 0x89 || u8[1] !== 0x50 || u8[2] !== 0x4E || u8[3] !== 0x47) return null;
            let pos = 8, w = 0, h = 0, frames = 1;
            while (pos + 8 <= u8.length) {
                const len = ((u8[pos] << 24) | (u8[pos + 1] << 16) | (u8[pos + 2] << 8) | u8[pos + 3]) >>> 0;
                const c0 = u8[pos + 4], c1 = u8[pos + 5], c2 = u8[pos + 6], c3 = u8[pos + 7];
                pos += 8;
                if (pos + len > u8.length) break;
                if (c0 === 0x49 && c1 === 0x48 && c2 === 0x44 && c3 === 0x52 && len >= 8) {
                    w = ((u8[pos] << 24) | (u8[pos + 1] << 16) | (u8[pos + 2] << 8) | u8[pos + 3]) >>> 0;
                    h = ((u8[pos + 4] << 24) | (u8[pos + 5] << 16) | (u8[pos + 6] << 8) | u8[pos + 7]) >>> 0;
                } else if (c0 === 0x61 && c1 === 0x63 && c2 === 0x54 && c3 === 0x4C && len >= 4) {
                    frames = ((u8[pos] << 24) | (u8[pos + 1] << 16) | (u8[pos + 2] << 8) | u8[pos + 3]) >>> 0 || 1;
                } else if ((c0 === 0x49 && c1 === 0x44 && c2 === 0x41 && c3 === 0x54) ||
                           (c0 === 0x66 && c1 === 0x64 && c2 === 0x41 && c3 === 0x54)) {
                    break;
                }
                pos += len + 4;
            }
            return (w > 0 && h > 0) ? { w, h, frames } : null;
        };

        const chooseApngBudget = hdr => {
            const raw = hdr.w * hdr.h * 4 * hdr.frames;
            if (raw <= HUGE_APNG_BYTES) return null;
            const div = (hdr.w >= 320 || hdr.h >= 320) ? 2 : 1;
            const res = div === 2 ? 0.5 : 1;
            const dw = div === 2 ? Math.max(1, Math.ceil(hdr.w * res)) : hdr.w;
            const dh = div === 2 ? Math.max(1, Math.ceil(hdr.h * res)) : hdr.h;
            const perFrame = dw * dh * 4;
            let stride = Math.max(1, Math.ceil((perFrame * hdr.frames) / TARGET_APNG_BYTES));
            if (hdr.frames >= 48 && stride < 2) stride = 2;
            const keyCount = Math.ceil(hdr.frames / stride);
            return { div, res, dw, dh, stride, keyCount, perFrame };
        };

        const downsampleBox2x = (src, sw, sh, dw, dh) => {
            const out = new Uint8Array(dw * dh * 4);
            const sw4 = sw * 4;
            for (let y = 0; y < dh; y++) {
                const sy0 = Math.min(y * 2, sh - 1);
                const sy1 = Math.min(sy0 + 1, sh - 1);
                const r0 = sy0 * sw4, r1 = sy1 * sw4;
                let dp = y * dw * 4;
                for (let x = 0; x < dw; x++) {
                    const sx0 = Math.min(x * 2, sw - 1) * 4;
                    const sx1 = Math.min(x * 2 + 1, sw - 1) * 4;
                    const i00 = r0 + sx0, i01 = r0 + sx1, i10 = r1 + sx0, i11 = r1 + sx1;
                    out[dp]     = (src[i00]     + src[i01]     + src[i10]     + src[i11])     >> 2;
                    out[dp + 1] = (src[i00 + 1] + src[i01 + 1] + src[i10 + 1] + src[i11 + 1]) >> 2;
                    out[dp + 2] = (src[i00 + 2] + src[i01 + 2] + src[i10 + 2] + src[i11 + 2]) >> 2;
                    out[dp + 3] = (src[i00 + 3] + src[i01 + 3] + src[i10 + 3] + src[i11 + 3]) >> 2;
                    dp += 4;
                }
            }
            return out;
        };

        const apngDiskCache = (() => {
            try {
                const fs = require("fs"), path = require("path");
                const pageDir = path.dirname(process.mainModule.filename);
                const dir = path.join(pageDir, "pmz-cache", "apng");
                const keyFor = url => {
                    const raw = String(url || "").replace(/^img\//i, "");
                    let h = 2166136261;
                    for (let i = 0; i < raw.length; i++) h = Math.imul(h ^ raw.charCodeAt(i), 16777619) >>> 0;
                    const s = raw.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 48);
                    return path.join(dir, s + "_" + h.toString(16) + ".pmza");
                };
                return { fs, path, dir, keyFor };
            } catch (e) {
                return null;
            }
        })();

        if (window.PixiApngAndGif && window.PIXI && PIXI.resources && PIXI.resources.BufferResource && PIXI.BaseTexture) {
            const makeBufferBaseTexture = (u8, w, h, resolution) => {
                const res = new PIXI.resources.BufferResource(u8, { width: w, height: h });
                const bt = new PIXI.BaseTexture(res, {
                    width: w,
                    height: h,
                    resolution: resolution || 1,
                    scaleMode: PIXI.settings.SCALE_MODE,
                    format: PIXI.FORMATS.RGBA,
                    type: PIXI.TYPES.UNSIGNED_BYTE,
                    alphaMode: PIXI.ALPHA_MODES.UNPACK,
                });
                if (resolution && resolution !== 1 && typeof bt.setResolution === "function") {
                    bt.setResolution(resolution);
                }
                return bt;
            };

            const loadApngFromDiskCache = (resource, hdr, plan) => {
                if (!apngDiskCache || !resource || !resource.url) return null;
                try {
                    const p = apngDiskCache.keyFor(resource.url);
                    if (!apngDiskCache.fs.existsSync(p)) return null;
                    const buf = apngDiskCache.fs.readFileSync(p);
                    if (buf.byteLength < 40) return null;
                    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
                    if (dv.getUint32(0, true) !== APNG_MAGIC || dv.getUint32(4, true) !== 1) return null;
                    if (dv.getUint32(8, true) !== (resource.data.byteLength >>> 0)) return null;
                    if (dv.getUint32(12, true) !== hdr.w || dv.getUint32(16, true) !== hdr.h || dv.getUint32(20, true) !== hdr.frames) return null;
                    const dw = dv.getUint32(24, true), dh = dv.getUint32(28, true);
                    const stride = dv.getUint32(32, true), keyCount = dv.getUint32(36, true);
                    if (dw !== plan.dw || dh !== plan.dh || stride !== plan.stride || keyCount !== plan.keyCount) return null;
                    const delaysOff = 40;
                    const pxOff = delaysOff + hdr.frames * 4;
                    const expected = pxOff + keyCount * plan.perFrame;
                    if (buf.byteLength !== expected) return null;
                    const delayTimes = [];
                    for (let i = 0; i < hdr.frames; i++) delayTimes.push(dv.getFloat32(delaysOff + i * 4, true));
                    const keyTextures = [];
                    const rect = new PIXI.Rectangle(0, 0, hdr.w, hdr.h);
                    for (let k = 0; k < keyCount; k++) {
                        const view = new Uint8Array(buf.buffer, buf.byteOffset + pxOff + k * plan.perFrame, plan.perFrame);
                        const bt = makeBufferBaseTexture(view, dw, dh, plan.res);
                        keyTextures.push(new PIXI.Texture(bt, rect));
                    }
                    const textures = new Array(hdr.frames);
                    for (let i = 0; i < hdr.frames; i++) textures[i] = keyTextures[Math.floor(i / stride)];
                    return { delayTimes, textures };
                } catch (e) {
                    return null;
                }
            };

            const saveApngToDiskCache = (resource, hdr, plan, delayTimes, keyBuffers) => {
                if (!apngDiskCache || !resource || !resource.url || keyBuffers.length !== plan.keyCount) return;
                try {
                    const p = apngDiskCache.keyFor(resource.url);
                    const delaysOff = 40;
                    const pxOff = delaysOff + hdr.frames * 4;
                    const out = Buffer.allocUnsafe(pxOff + plan.keyCount * plan.perFrame);
                    out.writeUInt32LE(APNG_MAGIC, 0);
                    out.writeUInt32LE(1, 4);
                    out.writeUInt32LE(resource.data.byteLength >>> 0, 8);
                    out.writeUInt32LE(hdr.w >>> 0, 12);
                    out.writeUInt32LE(hdr.h >>> 0, 16);
                    out.writeUInt32LE(hdr.frames >>> 0, 20);
                    out.writeUInt32LE(plan.dw >>> 0, 24);
                    out.writeUInt32LE(plan.dh >>> 0, 28);
                    out.writeUInt32LE(plan.stride >>> 0, 32);
                    out.writeUInt32LE(plan.keyCount >>> 0, 36);
                    for (let i = 0; i < hdr.frames; i++) out.writeFloatLE(Number(delayTimes[i]) || 0, delaysOff + i * 4);
                    for (let k = 0; k < plan.keyCount; k++) Buffer.from(keyBuffers[k].buffer, keyBuffers[k].byteOffset, plan.perFrame).copy(out, pxOff + k * plan.perFrame);
                    let tmpSeq = (saveApngToDiskCache._seq || 0) + 1;
                    saveApngToDiskCache._seq = tmpSeq;
                    const tmp = p + ".tmp." + process.pid + "." + tmpSeq;
                    apngDiskCache.fs.promises.mkdir(apngDiskCache.dir, { recursive: true })
                        .then(() => apngDiskCache.fs.promises.writeFile(tmp, out))
                        .then(() => apngDiskCache.fs.promises.rename(tmp, p))
                        .catch(() => {});
                } catch (e) {}
            };

            const wrapDecode = (methodName, isGif) => {
                const orig = PixiApngAndGif.prototype[methodName];
                if (typeof orig !== "function") return;
                PixiApngAndGif.prototype[methodName] = function(resource) {
                    let hdr = null, plan = null;
                    if (!isGif && resource && resource.data) {
                        hdr = readApngHeader(new Uint8Array(resource.data));
                        plan = hdr ? chooseApngBudget(hdr) : null;
                        if (plan) {
                            const hit = loadApngFromDiskCache(resource, hdr, plan);
                            if (hit) return hit;
                        }
                    }

                    const origCreateElement = document.createElement;
                    const origFrom = PIXI.BaseTexture.from;
                    let frameIdx = 0;
                    let lastKeyBt = null;
                    const keyBuffers = plan ? [] : null;

                    document.createElement = function(tag) {
                        if (String(tag).toLowerCase() !== "canvas") {
                            return origCreateElement.apply(this, arguments);
                        }
                        const curIdx = frameIdx++;
                        const isSkip = !!(plan && (curIdx % plan.stride) !== 0 && lastKeyBt);
                        const dummy = {
                            tagName: "CANVAS",
                            width: 0,
                            height: 0,
                            _pmzApngDummy: true,
                            _pmzSkip: isSkip,
                            _bt: null,
                            _rgba: null,
                            getContext(type) {
                                if (type !== "2d") return null;
                                return {
                                    createImageData(w, h) {
                                        w = w | 0; h = h | 0;
                                        if (isSkip) return { width: w, height: h, data: { set() {} } };
                                        if (isGif) return { width: w, height: h, data: new Uint8Array(w * h * 4) };
                                        return { width: w, height: h, data: { _src: null, set(src) { this._src = src; } } };
                                    },
                                    putImageData(im) {
                                        if (isSkip) return;
                                        const raw = im && im.data && im.data._src ? im.data._src : (im && im.data);
                                        if (!raw || !raw.buffer) return;
                                        let u8 = raw instanceof Uint8Array && !(raw instanceof Uint8ClampedArray)
                                            ? raw
                                            : new Uint8Array(raw.buffer, raw.byteOffset || 0, raw.byteLength);
                                        let w = im.width | 0 || dummy.width | 0 || 1;
                                        let h = im.height | 0 || dummy.height | 0 || 1;
                                        if (plan && plan.div === 2 && w === hdr.w && h === hdr.h) {
                                            u8 = downsampleBox2x(u8, w, h, plan.dw, plan.dh);
                                            w = plan.dw;
                                            h = plan.dh;
                                        }
                                        if (keyBuffers) keyBuffers.push(u8);
                                        if (dummy._bt) {
                                            const bt = dummy._bt;
                                            bt.resource.data = u8;
                                            const resScale = plan ? plan.res : 1;
                                            if (bt.resource.width !== w || bt.resource.height !== h) {
                                                bt.resource.width = w;
                                                bt.resource.height = h;
                                                if (typeof bt.setRealSize === "function") bt.setRealSize(w, h, resScale);
                                            }
                                            bt.update();
                                        } else {
                                            dummy._rgba = u8;
                                        }
                                    }
                                };
                            }
                        };
                        return dummy;
                    };
                    // Must be a regular function (PixiApngAndGif calls `new PIXI.BaseTexture.from(r)`).
                    PIXI.BaseTexture.from = function(src) {
                        if (src && src._pmzApngDummy) {
                            if (src._pmzSkip && lastKeyBt) {
                                src._bt = lastKeyBt;
                                return lastKeyBt;
                            }
                            const w = plan ? plan.dw : (src.width | 0 || 1);
                            const h = plan ? plan.dh : (src.height | 0 || 1);
                            const bt = makeBufferBaseTexture(src._rgba || new Uint8Array(4), w, h, plan ? plan.res : 1);
                            src._bt = bt;
                            lastKeyBt = bt;
                            return bt;
                        }
                        return origFrom.apply(this, arguments);
                    };
                    let decoded;
                    try {
                        decoded = orig.apply(this, arguments);
                    } finally {
                        document.createElement = origCreateElement;
                        PIXI.BaseTexture.from = origFrom;
                    }
                    if (plan && decoded && Array.isArray(decoded.textures)) {
                        // Reuse shared PIXI.Texture objects for strided duplicate frames
                        for (let i = 0; i < decoded.textures.length; i++) {
                            const keyIdx = Math.floor(i / plan.stride) * plan.stride;
                            if (i !== keyIdx && decoded.textures[keyIdx] && decoded.textures[i] !== decoded.textures[keyIdx]) {
                                try { decoded.textures[i].destroy(false); } catch (e) {}
                                decoded.textures[i] = decoded.textures[keyIdx];
                            }
                        }
                        if (keyBuffers) saveApngToDiskCache(resource, hdr, plan, decoded.delayTimes || [], keyBuffers);
                    }
                    return decoded;
                };
            };
            wrapDecode("apngResourceToTextures", false);
            wrapDecode("gifResourceToTextures", true);
        }

        // 2. Downgrade CachePolicy=2 -> 1 and enforce bounded LRU on cached sprites
        const lruOrder = [];   // [{ loader, name, bytes }]
        let lruBytes = 0;
        const patchedLoaders = new Set();
        const isCachedApngSprite = sp => {
            if (!sp) return false;
            for (const loader of patchedLoaders) {
                const c = loader && loader._spriteCache;
                if (!c) continue;
                for (const k of Object.keys(c)) {
                    if (c[k] === sp) return true;
                }
            }
            return !!(sp.pixiApngOption && sp.pixiApngOption.CachePolicy !== 0 && sp.pixiApngOption.CachePolicy !== undefined);
        };

        const touchLru = (loader, name, sp) => {
            const bytes = apngBytes(sp);
            const idx = lruOrder.findIndex(e => e.loader === loader && e.name === name);
            if (idx >= 0) {
                lruBytes -= lruOrder[idx].bytes;
                lruOrder.splice(idx, 1);
            }
            if (bytes > MAX_CACHE_BYTES) {
                // Too large to keep cached (e.g. 170 MB cutscene): treat as uncached so destroyApng frees it
                if (sp.pixiApngOption) sp.pixiApngOption.CachePolicy = 0;
                delete loader._spriteCache[name];
                return;
            }
            lruOrder.push({ loader, name, bytes });
            lruBytes += bytes;
            while (lruOrder.length > MAX_CACHE_COUNT || lruBytes > MAX_CACHE_BYTES) {
                const evIdx = lruOrder.findIndex(e => {
                    if (e.loader === loader && e.name === name) return false;   // never self-evict before caller mounts it
                    const cached = e.loader._spriteCache && e.loader._spriteCache[e.name];
                    return !cached || !cached.parent;
                });
                if (evIdx < 0) break;   // all other cached sprites are currently mounted on screen
                const ev = lruOrder.splice(evIdx, 1)[0];
                lruBytes -= ev.bytes;
                const oldSp = ev.loader._spriteCache && ev.loader._spriteCache[ev.name];
                if (oldSp) {
                    delete ev.loader._spriteCache[ev.name];
                    releaseApngSprite(oldSp);
                }
            }
        };

        const patchLoader = loader => {
            if (!loader || loader._pmzPatched) return;
            loader._pmzPatched = true;
            patchedLoaders.add(loader);
            if (loader._cachePolicy) {
                for (const k of Object.keys(loader._cachePolicy)) {
                    if (loader._cachePolicy[k] === 2) loader._cachePolicy[k] = 1;
                }
            }
            const origCreate = loader.createSprite.bind(loader);
            loader.createSprite = function(name) {
                const cached = this._spriteCache && this._spriteCache[name];
                if (cached && (!cached.pixiApng || !Array.isArray(cached.pixiApng.textures) || cached.pixiApng.textures.length === 0)) {
                    delete this._spriteCache[name];
                    const oldIdx = lruOrder.findIndex(e => e.loader === this && e.name === name);
                    if (oldIdx >= 0) {
                        lruBytes -= lruOrder[oldIdx].bytes;
                        lruOrder.splice(oldIdx, 1);
                    }
                }
                const sp = origCreate(name);
                if (sp && this._isNeedCache(name) && this._spriteCache && this._spriteCache[name] === sp) {
                    touchLru(this, name, sp);
                }
                return sp;
            };
        };

        const origSetup = SceneManager.setupApngLoaderIfNeed;
        SceneManager.setupApngLoaderIfNeed = function() {
            const r = origSetup.apply(this, arguments);
            patchLoader(this._apngLoaderPicture);
            patchLoader(this._apngLoaderEnemy);
            patchLoader(this._apngLoaderSideEnemy);
            patchLoader(this._apngLoaderSystem);
            return r;
        };

        // 3. Stop tickers on removeApng (when actually removed from this parent) and release buffers on destroyApng
        if (Sprite.prototype.removeApng) {
            const origRemove = Sprite.prototype.removeApng;
            Sprite.prototype.removeApng = function() {
                const sp = this._apngSprite;
                if (sp && sp.pixiApng && sp.parent === this) {
                    try { sp.pixiApng.stop(); } catch (e) {}
                }
                return origRemove.apply(this, arguments);
            };
        }
        if (Sprite.prototype.destroyApng) {
            const origDestroy = Sprite.prototype.destroyApng;
            Sprite.prototype.destroyApng = function() {
                const sp = this._apngSprite;
                origDestroy.apply(this, arguments);
                if (sp) {
                    if (isCachedApngSprite(sp)) {
                        if (sp.pixiApng && typeof sp.pixiApng.stop === "function") {
                            try { sp.pixiApng.stop(); } catch (e) {}
                        }
                    } else {
                        releaseApngSprite(sp);
                    }
                }
            };
        }
    }

    // ---- ApngPicture non-APNG Sprite.prototype.update fast path (POCKETMZ_APNG_FAST=off disables) ----
    if (String((window.process && process.env && process.env.POCKETMZ_APNG_FAST) || "on").toLowerCase() !== "off" &&
        hasPlugin("ApngPicture") && window.Sprite && Sprite.prototype.update && !Sprite.prototype.update._pmzApngFast) {
        const h = window.__pmzApngHook;
        if (h && Sprite.prototype.update === h.post && typeof h.pre === "function") {
            const postFn = h.post;
            const preFn = h.pre;
            let fastUpdate;
            if (preFn === h.stock) {
                fastUpdate = function() {
                    if (this._apngSprite) return postFn.call(this);
                    const ch = this.children;
                    for (let i = 0, n = ch.length; i < n; i++) {
                        const c = ch[i];
                        if (c.update) c.update();
                    }
                };
            } else {
                fastUpdate = function() {
                    if (this._apngSprite) return postFn.call(this);
                    return preFn.call(this);
                };
            }
            fastUpdate._pmzApngFast = true;
            Sprite.prototype.update = fastUpdate;
        }
    }
        },
    });
// --- module: patches/src/fixes/07-nuun-state-icons.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "nuun-state-turn",
        engines: ["mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("NUUN_StateTurn"),
        apply: () => {
    // ---- NUUN_StateTurn + NUUN_StateIconSideBySide (14.88 MB IconSet clones) -
    //   NUUN_StateTurn.js:275 allocates `new Bitmap(this.bitmap.width, this.bitmap.height)`
    //   for `textSprite` even though updateFrame() only draws a 1-digit turn number inside
    //   (0, 0, iconWidth, iconHeight). Combined with NUUN_StateIconSideBySide (7+ slots per
    //   battler referencing IconSet 512x7616), this allocates ~200+ MB of 2D canvases and
    //   calls clear()+BaseTexture.update() every frame even when no turn changed.
    if (hasPlugin("NUUN_StateTurn") && window.Sprite_StateIcon && Sprite_StateIcon.prototype.textTurn &&
        String((window.process && process.env && process.env.POCKETMZ_STATETURN_FIX) || "on") !== "off") {
        const turnParams = PluginManager.parameters("NUUN_StateTurn") || {};
        const turnX = Number(turnParams.TurnX || 0);
        const turnY = Number(turnParams.TurnY || -4);
        const noop = () => {};

        Sprite_StateIcon.prototype.textTurn = function() {
            const sprite = new Sprite();
            this.addChild(sprite);
            this.textSprite = sprite;
            this.textSprite.x = this.x + turnX;
            this.textSprite.y = this.y + turnY;
            const w = Math.max((window.ImageManager && ImageManager.iconWidth) || 32, 32);
            const h = Math.max((window.ImageManager && ImageManager.iconHeight) || 32, 32);
            this.textSprite.bitmap = new Bitmap(w, h);
            this._pmzLastTurns = 0;   // fresh transparent bitmap is already clear
            this._pmzLastTurnColor = undefined;
        };

        const origStateIconUpdateFrame = Sprite_StateIcon.prototype.updateFrame;
        Sprite_StateIcon.prototype.updateFrame = function() {
            const ts = this.textSprite;
            const bm = ts && ts.bitmap;
            if (!bm) return origStateIconUpdateFrame.apply(this, arguments);

            const turns = this._stateBuffTurns > 0 ? this._stateBuffTurns : 0;
            const color = this._trunTextColor;
            if (turns === this._pmzLastTurns && (turns === 0 || color === this._pmzLastTurnColor)) {
                const origClear = bm.clear;
                const origDraw = bm.drawText;
                bm.clear = noop;
                bm.drawText = noop;
                try {
                    return origStateIconUpdateFrame.apply(this, arguments);
                } finally {
                    bm.clear = origClear;
                    bm.drawText = origDraw;
                }
            }
            this._pmzLastTurns = turns;
            this._pmzLastTurnColor = color;
            return origStateIconUpdateFrame.apply(this, arguments);
        };
    }
        },
    });
// --- module: patches/src/fixes/08-plugin-common-base.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "plugin-common-base",
        engines: ["mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("PluginCommonBase"),
        apply: () => {
    // ---- PluginCommonBase (per-frame getter regex churn) -----------------------
    //   PluginParam accessors call PluginManagerEx.convertVariables() on every read
    //   (e.g. ApngPicture Sprite.update reading param.FrameCount, PhantomEvent reading
    //   meta values), running 15+ RegExp passes even on static strings without escapes.
    if (hasPlugin("PluginCommonBase") && window.PluginManagerEx && PluginManagerEx.convertVariables &&
        String((window.process && process.env && process.env.POCKETMZ_PCB_FIX) || "on") !== "off") {
        const staticCache = new Map();
        const origConvertVariables = PluginManagerEx.convertVariables;
        PluginManagerEx.convertVariables = function(text, data = null) {
            if (typeof text !== "string") return text;
            if (text.indexOf("\\") < 0 && text.indexOf("\x1b") < 0) {
                if (staticCache.has(text)) return staticCache.get(text);
                if (staticCache.size >= 4096) staticCache.clear();
                let val;
                if (text === "true") val = true;
                else if (text === "false") val = false;
                else {
                    const pf = parseFloat(text);
                    val = (Number(text) === pf) ? pf : text;
                }
                staticCache.set(text, val);
                return val;
            }
            return origConvertVariables.call(this, text, data);
        };

        if (PluginManagerEx.findMetaValue) {
            const origFindMetaValue = PluginManagerEx.findMetaValue;
            PluginManagerEx.findMetaValue = function(object, nameList) {
                const meta = object && object.meta;
                if (!meta) return origFindMetaValue.call(this, object, nameList);
                if (Array.isArray(nameList)) {
                    for (let i = 0; i < nameList.length; i++) {
                        const k = nameList[i];
                        if (Object.prototype.hasOwnProperty.call(meta, k)) {
                            const raw = meta[k];
                            if (typeof raw !== "string" || (raw.indexOf("\\") < 0 && raw.indexOf("\x1b") < 0)) {
                                return this.convertVariables(raw, object);
                            }
                            return origFindMetaValue.call(this, object, nameList);
                        }
                    }
                    return undefined;
                }
                if (Object.prototype.hasOwnProperty.call(meta, nameList)) {
                    const raw = meta[nameList];
                    if (typeof raw !== "string" || (raw.indexOf("\\") < 0 && raw.indexOf("\x1b") < 0)) {
                        return this.convertVariables(raw, object);
                    }
                    return origFindMetaValue.call(this, object, nameList);
                }
                return undefined;
            };
        }

        if (String((window.process && process.env && process.env.POCKETMZ_PCB_PROXY_CACHE) || "on").toLowerCase() !== "off" &&
            typeof PluginManagerEx.createParameter === "function" &&
            typeof PluginManagerEx.findTextParamSuffixList === "function") {
            try {
                const sampleParam = PluginManagerEx.createParameter({ src: "PocketMZ_PluginFixes.js" });
                const PP = sampleParam && Object.getPrototypeOf(sampleParam);
                if (PP && typeof PP._convert === "function" && !PP._convert._pmzCached) {
                    const textSuffixCache = new Map();
                    const isTextParam = name => {
                        let hit = textSuffixCache.get(name);
                        if (hit !== undefined) return hit;
                        if (textSuffixCache.size >= 2048) textSuffixCache.clear();
                        const list = PluginManagerEx.findTextParamSuffixList();
                        hit = false;
                        for (let i = 0; i < list.length; i++) {
                            if (list[i].test ? list[i].test(name) : String(name).match(list[i])) { hit = true; break; }
                        }
                        textSuffixCache.set(name, hit);
                        return hit;
                    };
                    const origConvert = PP._convert;
                    const wrappedConvert = function(param, paramName) {
                        if ((typeof param !== "object" || param === null) &&
                            (typeof param !== "string" || (param.indexOf("\\") < 0 && param.indexOf("\x1b") < 0))) {
                            const cache = this._pmzConvCache || (this._pmzConvCache = Object.create(null));
                            const hit = cache[paramName];
                            if (hit && hit.raw === param) return hit.val;
                            const val = isTextParam(paramName) ? String(param) : PluginManagerEx.convertVariables(param);
                            cache[paramName] = { raw: param, val };
                            return val;
                        }
                        return origConvert.call(this, param, paramName);
                    };
                    wrappedConvert._pmzCached = true;
                    PP._convert = wrappedConvert;
                }
            } catch (e) {}
        }
    }
        },
    });
// --- module: patches/src/fixes/09-passive-skill.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "passive-skill-cache",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("PassiveSkill") || hasPlugin("NUUN_PassiveSkill"),
        apply: () => {
    // ---- PassiveSkill (Game_Actor.enableSkills O(N^2) concat churn) ----------
    //   PassiveSkill.js:624 runs `this._enableSkills.reduce((r, id) => r.concat([$dataSkills[id]]), [])`
    //   on every Game_Actor.traitObjects() call. Cache the resolved array between refreshes.
    //   The cache lives in a WeakMap (Game_Actor -> { ids, objs }), not on the actor: JsonEx would save it.
    if (hasPlugin("PassiveSkill") && window.Game_Actor && Game_Actor.prototype.enableSkills) {
        const origEnableSkills = Game_Actor.prototype.enableSkills;
        const passiveCache = new WeakMap();
        Game_Actor.prototype.enableSkills = function() {
            const st = passiveCache.get(this);
            if (!this._enableSkills || this._passiveRefresh || !st || st.ids !== this._enableSkills) {
                const rebuilt = origEnableSkills.call(this);
                passiveCache.set(this, { ids: this._enableSkills, objs: rebuilt });
                return rebuilt;
            }
            return st.objs.slice();
        };
    }

    // ---- NUUN_PassiveSkill (v1.5.8, MZ: two-tier WeakMap cache + shared paramPlus/traitObjects eval) ----
    if (String((window.process && process.env && process.env.POCKETMZ_NUUN_PASSIVE_CACHE) || "on").toLowerCase() !== "off" &&
        hasPlugin("NUUN_PassiveSkill") && window.Game_Actor &&
        typeof Game_Actor.prototype.getPassiveSkill === "function" &&
        typeof Game_Actor.prototype.getPassiveObject === "function" &&
        typeof Game_Actor.prototype.isPassiveSkill === "function" &&
        typeof Game_Actor.prototype.condPassiveSkill === "function" &&
        !Game_Actor.prototype.getPassiveSkill._pmzNuunCache) {
        const nuunParams = (window.PluginManager && typeof PluginManager.parameters === "function")
            ? (PluginManager.parameters("NUUN_PassiveSkill") || {}) : {};
        const condBasePassive = String(nuunParams.CondBasePassive || "false").trim().toLowerCase() === "true";

        let rawCondList = [];
        try {
            if (nuunParams.PassiveSkillConditions) {
                if (window.DataManager && typeof DataManager.nuun_structureData === "function") {
                    rawCondList = DataManager.nuun_structureData(nuunParams.PassiveSkillConditions) || [];
                } else if (typeof nuunParams.PassiveSkillConditions === "string") {
                    rawCondList = JSON.parse(nuunParams.PassiveSkillConditions) || [];
                } else if (Array.isArray(nuunParams.PassiveSkillConditions)) {
                    rawCondList = nuunParams.PassiveSkillConditions;
                }
            }
        } catch (e) { rawCondList = []; }

        const _origGetPassiveSkill = Game_Actor.prototype.getPassiveSkill;
        const _origGetPassiveObject = Game_Actor.prototype.getPassiveObject;
        const _origSkillsFn = Game_Actor.prototype.skills;
        const actorCache = new WeakMap();

        if (window.Game_Battler && Game_Battler.prototype.refresh && !Game_Battler.prototype.refresh._pmzNuunRef) {
            const _origBattlerRefresh = Game_Battler.prototype.refresh;
            const wrappedRefresh = function() {
                const st = actorCache.get(this);
                if (st) { st.refreshEpoch++; st.dynValid = false; }
                return _origBattlerRefresh.apply(this, arguments);
            };
            wrappedRefresh._pmzNuunRef = true;
            Game_Battler.prototype.refresh = wrappedRefresh;
        }

        const copyIntArr = (dst, src) => {
            dst.length = src.length;
            for (let i = 0; i < src.length; i++) dst[i] = src[i];
        };
        const sameIntArr = (a, b) => {
            if (a.length !== b.length) return false;
            for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
            return true;
        };
        const snapEquips = (dstTypes, dstIds, equips) => {
            dstTypes.length = equips.length;
            dstIds.length = equips.length;
            for (let i = 0; i < equips.length; i++) {
                const eq = equips[i];
                if (!eq) { dstTypes[i] = ""; dstIds[i] = 0; }
                else if ("_itemId" in eq) { dstTypes[i] = eq._dataClass || ""; dstIds[i] = eq._itemId || 0; }
                else { dstTypes[i] = eq.wtypeId !== undefined ? "w" : (eq.atypeId !== undefined ? "a" : "e"); dstIds[i] = eq.id || 0; }
            }
        };
        const sameEquips = (dstTypes, dstIds, equips) => {
            if (dstIds.length !== equips.length) return false;
            for (let i = 0; i < equips.length; i++) {
                const eq = equips[i];
                if (!eq) { if (dstIds[i] !== 0 || dstTypes[i] !== "") return false; }
                else if ("_itemId" in eq) {
                    if (dstIds[i] !== (eq._itemId || 0) || dstTypes[i] !== (eq._dataClass || "")) return false;
                } else {
                    const t = eq.wtypeId !== undefined ? "w" : (eq.atypeId !== undefined ? "a" : "e");
                    if (dstIds[i] !== (eq.id || 0) || dstTypes[i] !== t) return false;
                }
            }
            return true;
        };

        const analyzeDynamicDims = (actor, dynSkills) => {
            const dims = {
                hp: false, mp: false, tp: false, state: false,
                buff: false, vehicle: false, turn: false,
                varIds: [], swIds: [], unknown: false,
            };
            const varSet = new Set();
            const swSet = new Set();
            for (let i = 0; i < dynSkills.length; i++) {
                const sk = dynSkills[i];
                const condIds = typeof actor.getPassiveConditions === "function"
                    ? actor.getPassiveConditions(sk) : [];
                if (!condIds || condIds.length === 0) { dims.unknown = true; continue; }
                for (let j = 0; j < condIds.length; j++) {
                    const cid = condIds[j];
                    const entry = rawCondList[cid - 1];
                    if (!entry) { dims.unknown = true; continue; }
                    switch (entry.ParamConditions) {
                        case "HP": dims.hp = true; break;
                        case "MP": dims.mp = true; break;
                        case "TP": dims.tp = true; break;
                        case "State":
                        case "StateR": dims.state = true; break;
                        case "Buff":
                        case "BuffR":
                        case "Debuff":
                        case "DebuffR": dims.buff = true; break;
                        case "Vehicle": dims.vehicle = true; break;
                        case "Equip": break; // covered by Tier 1 equip tracking
                        case "Turn": dims.turn = true; break;
                        case "GVal": varSet.add(Number(entry.VariableId || 0)); break;
                        case "GSwc": swSet.add(Number(entry.SwitchId || 0)); break;
                        default: dims.unknown = true; break;
                    }
                }
            }
            dims.varIds = Array.from(varSet);
            dims.swIds = Array.from(swSet);
            return dims;
        };

        const getVehicleCode = () => {
            const p = window.$gamePlayer;
            if (!p) return 0;
            if (typeof p.isInBoat === "function" && p.isInBoat()) return 1;
            if (typeof p.isInShip === "function" && p.isInShip()) return 2;
            if (typeof p.isInAirship === "function" && p.isInAirship()) return 3;
            if (typeof p.isInVehicle === "function" && p.isInVehicle()) return 4;
            return 0;
        };

        const isDynMatch = (actor, st) => {
            if (!st.dynValid) return false;
            const d = st.dims;
            if (!d || d.unknown) return false;
            const snap = st.dynSnap;
            if (d.hp && (!actor._pmhp || snap.hp !== actor.hp || snap.pmhp !== actor._pmhp)) return false;
            if (d.mp && (!actor._pmmp || snap.mp !== actor.mp || snap.pmmp !== actor._pmmp)) return false;
            if (d.tp) {
                const maxTp = typeof actor.maxTp === "function" ? actor.maxTp() : 100;
                if (snap.tp !== actor.tp || snap.maxTp !== maxTp) return false;
            }
            if (d.state) {
                const curStates = actor._states || [];
                if (!sameIntArr(curStates, snap.states)) return false;
            }
            if (d.buff) {
                const curBuffs = actor._buffs || [];
                if (!sameIntArr(curBuffs, snap.buffs)) return false;
            }
            if (d.vehicle && snap.vehicle !== getVehicleCode()) return false;
            if (d.turn) {
                const turn = typeof actor.turnCount === "function" ? actor.turnCount() : 0;
                if (snap.turn !== turn) return false;
            }
            if (d.varIds.length > 0 && window.$gameVariables) {
                for (let i = 0; i < d.varIds.length; i++) {
                    if (snap.vars[i] !== $gameVariables.value(d.varIds[i])) return false;
                }
            }
            if (d.swIds.length > 0 && window.$gameSwitches) {
                for (let i = 0; i < d.swIds.length; i++) {
                    if (snap.sws[i] !== ($gameSwitches.value(d.swIds[i]) ? 1 : 0)) return false;
                }
            }
            return true;
        };

        const saveDynSnap = (actor, st) => {
            const d = st.dims;
            const snap = st.dynSnap || (st.dynSnap = {
                hp: 0, pmhp: null, mp: 0, pmmp: null, tp: 0, maxTp: 0,
                states: [], buffs: [], vehicle: 0, turn: 0, vars: [], sws: [],
            });
            if (d.hp) { snap.hp = actor.hp; snap.pmhp = actor._pmhp; }
            if (d.mp) { snap.mp = actor.mp; snap.pmmp = actor._pmmp; }
            if (d.tp) { snap.tp = actor.tp; snap.maxTp = typeof actor.maxTp === "function" ? actor.maxTp() : 100; }
            if (d.state) copyIntArr(snap.states, actor._states || []);
            if (d.buff) copyIntArr(snap.buffs, actor._buffs || []);
            if (d.vehicle) snap.vehicle = getVehicleCode();
            if (d.turn) snap.turn = typeof actor.turnCount === "function" ? actor.turnCount() : 0;
            snap.vars.length = d.varIds.length;
            for (let i = 0; i < d.varIds.length; i++) {
                snap.vars[i] = window.$gameVariables ? $gameVariables.value(d.varIds[i]) : undefined;
            }
            snap.sws.length = d.swIds.length;
            for (let i = 0; i < d.swIds.length; i++) {
                snap.sws[i] = (window.$gameSwitches && $gameSwitches.value(d.swIds[i])) ? 1 : 0;
            }
            st.dynValid = !d.unknown;
        };

        const evalActorPassives = (actor) => {
            if (actor._passiveCalc) return null;
            if (window.Imported && Imported.NUUN_ConditionsBase && condBasePassive) return null;
            let st = actorCache.get(actor);
            if (!st) {
                st = {
                    inEval: 0,
                    staticValid: false,
                    refreshEpoch: 0,
                    lastRefreshEpoch: -1,
                    actorId: 0,
                    classId: 0,
                    rawSkills: [],
                    statesForSkills: [],
                    eqTypes: [],
                    eqIds: [],
                    staticParams: [0, 0, 0, 0, 0, 0, 0, 0],
                    staticWeapons: [],
                    dynSkills: [],
                    dims: null,
                    dynValid: false,
                    dynSnap: null,
                    result: null,
                };
                actorCache.set(actor, st);
            }
            if (st.inEval > 0) return null;

            const useFastSkills = (actor.skills === _origSkillsFn &&
                Array.isArray(actor._skills) &&
                Array.isArray(actor._equips) &&
                Array.isArray(actor._states));

            let staticHit = false;
            if (st.staticValid && useFastSkills &&
                st.lastRefreshEpoch === st.refreshEpoch &&
                st.actorId === actor._actorId &&
                st.classId === actor._classId &&
                sameIntArr(actor._skills, st.rawSkills) &&
                sameEquips(st.eqTypes, st.eqIds, actor._equips) &&
                sameIntArr(actor._states, st.statesForSkills)) {
                staticHit = true;
            }

            if (!staticHit) {
                st.inEval++;
                const prevCalc = actor._passiveCalc;
                actor._passiveCalc = true;
                try {
                    const skills = actor.skills();
                    const sp = st.staticParams;
                    for (let i = 0; i < 8; i++) sp[i] = 0;
                    const sw = [];
                    const ds = [];
                    const weapons = window.$dataWeapons;
                    for (let i = 0; i < skills.length; i++) {
                        const sk = skills[i];
                        if (!sk || !actor.isPassiveSkill(sk)) continue;
                        const conds = typeof actor.getPassiveConditions === "function"
                            ? actor.getPassiveConditions(sk) : [];
                        if (!conds || conds.length === 0) {
                            const wid = typeof actor.getPassiveSkillWeapon === "function"
                                ? actor.getPassiveSkillWeapon(sk) : actor.getPassiveSkillId(sk);
                            const w = wid > 0 && weapons ? weapons[wid] : null;
                            if (w) {
                                sw.push(w);
                                if (w.params) {
                                    for (let p = 0; p < 8; p++) sp[p] += w.params[p] || 0;
                                }
                            }
                        } else {
                            ds.push(sk);
                        }
                    }
                    st.staticWeapons = sw;
                    st.dynSkills = ds;
                    st.dims = ds.length > 0 ? analyzeDynamicDims(actor, ds) : null;
                    if (useFastSkills) {
                        st.actorId = actor._actorId;
                        st.classId = actor._classId;
                        copyIntArr(st.rawSkills, actor._skills);
                        snapEquips(st.eqTypes, st.eqIds, actor._equips);
                        copyIntArr(st.statesForSkills, actor._states);
                        st.lastRefreshEpoch = st.refreshEpoch;
                        st.staticValid = true;
                    } else {
                        st.staticValid = false;
                    }
                    st.dynValid = false;
                } finally {
                    actor._passiveCalc = prevCalc;
                    st.inEval--;
                }
            }

            if (st.dynSkills.length === 0) {
                if (!st.result || !st.dynValid) {
                    st.result = { params: st.staticParams.slice(), weapons: st.staticWeapons.slice() };
                    st.dynValid = true;
                }
                return st.result;
            }

            if (isDynMatch(actor, st) && st.result) {
                return st.result;
            }

            // Evaluate dynamic passive skills once for all 8 params + weapon objects
            st.inEval++;
            const prevCalc = actor._passiveCalc;
            actor._passiveCalc = true;
            try {
                const resParams = st.staticParams.slice();
                const resWeapons = st.staticWeapons.slice();
                const weapons = window.$dataWeapons;
                const ds = st.dynSkills;
                for (let i = 0; i < ds.length; i++) {
                    const sk = ds[i];
                    if (actor.condPassiveSkill(sk)) {
                        const wid = typeof actor.getPassiveSkillWeapon === "function"
                            ? actor.getPassiveSkillWeapon(sk) : actor.getPassiveSkillId(sk);
                        const w = wid > 0 && weapons ? weapons[wid] : null;
                        if (w) {
                            resWeapons.push(w);
                            if (w.params) {
                                for (let p = 0; p < 8; p++) resParams[p] += w.params[p] || 0;
                            }
                        }
                    }
                }
                const out = { params: resParams, weapons: resWeapons };
                if (st.dims && !st.dims.unknown && !prevCalc) {
                    st.result = out;
                    saveDynSnap(actor, st);
                } else {
                    st.dynValid = false;
                }
                return out;
            } finally {
                actor._passiveCalc = prevCalc;
                st.inEval--;
            }
        };

        const wrappedGetPassiveSkill = function(paramId) {
            const res = evalActorPassives(this);
            if (!res) return _origGetPassiveSkill.call(this, paramId);
            return res.params[paramId] || 0;
        };
        wrappedGetPassiveSkill._pmzNuunCache = true;
        Game_Actor.prototype.getPassiveSkill = wrappedGetPassiveSkill;

        const wrappedGetPassiveObject = function() {
            const res = evalActorPassives(this);
            if (!res) return _origGetPassiveObject.call(this);
            return res.weapons.slice();
        };
        wrappedGetPassiveObject._pmzNuunCache = true;
        Game_Actor.prototype.getPassiveObject = wrappedGetPassiveObject;
    }
        },
    });
// --- module: patches/src/fixes/10-phantom-event.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "phantom-event",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("PhantomEvent"),
        apply: () => {
    // ---- PhantomEvent (per-frame party trait scan for every phantom event) ---
    //   Map events with <VisibleDistance> call $gameParty.findVisibleDistanceRate()
    //   for every event on every frame, re-scanning actor.traitObjects() + meta tags.
    //   Per-frame result kept in a WeakMap (Game_Party -> { fc, val }), not on $gameParty (JsonEx would save it).
    if (hasPlugin("PhantomEvent") && window.Game_Party && Game_Party.prototype.findVisibleDistanceRate) {
        const origFindVdr = Game_Party.prototype.findVisibleDistanceRate;
        const vdrCache = new WeakMap();
        Game_Party.prototype.findVisibleDistanceRate = function() {
            const fc = window.Graphics ? Graphics.frameCount : -1;
            const st = vdrCache.get(this);
            if (fc >= 0 && st && st.fc === fc) return st.val;
            const v = origFindVdr.call(this);
            vdrCache.set(this, { fc, val: v });
            return v;
        };
    }
        },
    });
// --- module: patches/src/fixes/11-ll-variable-window.js ---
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
// --- module: patches/src/fixes/12-tm-name-pop.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "tm-name-pop",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("TMNamePop"),
        apply: () => {
    // ---- TMNamePop (MV & MZ: per-map Bitmap cache + off-screen skip for Sprite_NamePop) ----
    if (String((window.process && process.env && process.env.POCKETMZ_NAMEPOP_FIX) || "on").toLowerCase() !== "off" &&
        hasPlugin("TMNamePop") && window.Sprite_Character &&
        Sprite_Character.prototype.updateNamePop && !Sprite_Character.prototype.updateNamePop._pmzNpFix) {
        const npCache = new Map();
        let npMapId = -1;
        const releaseNpBmp = b => {
            if (!b) return;
            try {
                if (typeof b.destroy === "function") {
                    b.destroy();
                } else {
                    if (b.__baseTexture) { b.__baseTexture.destroy(); b.__baseTexture = null; }
                    if (b.__canvas) { b.__canvas.width = 0; b.__canvas.height = 0; b.__canvas = null; b.__context = null; }
                }
            } catch (e) {}
        };
        const clearNpCache = () => {
            for (const b of npCache.values()) releaseNpBmp(b);
            npCache.clear();
        };
        if (window.Scene_Title && Scene_Title.prototype.create) {
            const _npTitle = Scene_Title.prototype.create;
            Scene_Title.prototype.create = function() { clearNpCache(); return _npTitle.apply(this, arguments); };
        }
        const patchNpProto = proto => {
            if (!proto || !proto.refresh || proto.refresh._pmzCached) return;
            const _origNpRefresh = proto.refresh;
            const wrappedNpRefresh = function(text, outlineColor) {
                const curMap = window.$gameMap && $gameMap.mapId ? ($gameMap.mapId() || 0) : 0;
                if (curMap !== npMapId) { clearNpCache(); npMapId = curMap; }
                const key = String(text) + "\0" + String(outlineColor || "");
                const hit = npCache.get(key);
                if (hit) { this.bitmap = hit; return; }
                const w = (window.TMPlugin && TMPlugin.NamePop && TMPlugin.NamePop.Width) || 160;
                const fs = (window.TMPlugin && TMPlugin.NamePop && TMPlugin.NamePop.FontSize) || 20;
                const ow = (window.TMPlugin && TMPlugin.NamePop && TMPlugin.NamePop.OutlineWidth) || 4;
                let bmp = this.bitmap;
                if (!bmp || bmp._pmzCachedBmp || bmp.width !== w || bmp.height !== fs + 4) {
                    bmp = new Bitmap(w, fs + 4);
                    bmp.fontSize = fs;
                    bmp.outlineWidth = ow;
                    this.bitmap = bmp;
                }
                _origNpRefresh.call(this, text, outlineColor);
                bmp._pmzCachedBmp = true;
                if (npCache.size >= 80) {
                    const oldestKey = npCache.keys().next().value;
                    const oldest = npCache.get(oldestKey);
                    npCache.delete(oldestKey);
                    if (oldest) releaseNpBmp(oldest);
                }
                npCache.set(key, bmp);
            };
            wrappedNpRefresh._pmzCached = true;
            proto.refresh = wrappedNpRefresh;
        };
        const _origUpdateNp = Sprite_Character.prototype.updateNamePop;
        const wrappedUpdateNp = function() {
            if (this._gkdOff) return;
            const r = _origUpdateNp.apply(this, arguments);
            if (this._namePopSprite) patchNpProto(Object.getPrototypeOf(this._namePopSprite));
            return r;
        };
        wrappedUpdateNp._pmzNpFix = true;
        Sprite_Character.prototype.updateNamePop = wrappedUpdateNp;
    }
        },
    });
// --- module: patches/src/fixes/13-111-input-form.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "input-form-111",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("111_InputForm"),
        apply: () => {
    // ---- 111_InputForm (MV & MZ on β: bridge HTML <input> form to native gamepad Scene_Name) ----
    if (String((window.process && process.env && process.env.POCKETMZ_INPUTFORM_FIX) || "on").toLowerCase() !== "off" &&
        hasPlugin("111_InputForm") &&
        typeof document !== "undefined" && !("selectionStart" in document.createElement("input")) &&
        window.Scene_Name && !Scene_Name.prototype._pmzIfSceneHooked) {
        const ifParam = PluginManager.parameters("111_InputForm") || {};
        const okSw = Number(ifParam["Switch ID Selected OK"] || 0);
        const resolveVarId = tok => {
            const s = String(tok || "").trim();
            const m = /^(V?)([0-9]+)$/i.exec(s);
            if (m) return m[1] ? $gameVariables.value(+m[2]) : +m[2];
            const vars = window.$dataSystem && $dataSystem.variables;
            if (vars) {
                for (let i = 1; i < vars.length; i++) if (vars[i] === s) return i;
            }
            return 0;
        };
        const parseIfArgs = raw => {
            const out = {};
            for (const part of String(raw || "").split(";")) {
                const m = /^(\w+)=(\S*)$/i.exec(part.trim());
                if (!m) continue;
                const k = m[1].toLowerCase(), v = m[2];
                if (k === "v" || k === "init_v") out[k] = resolveVarId(v);
                else if (k === "init") out[k] = v;
                else out[k] = Number(v);
            }
            return out;
        };
        let pendingIf = null;
        if (window.Game_Interpreter && Game_Interpreter.prototype.pluginCommand && !Game_Interpreter.prototype.pluginCommand._pmzIfBridge) {
            const _origPluginCmd = Game_Interpreter.prototype.pluginCommand;
            const wrappedPluginCmd = function(command, args) {
                if (command !== "InputForm") return _origPluginCmd.apply(this, arguments);
                const p = parseIfArgs(args && args[0]);
                const varId = p.v || 0;
                const actorId = p.n || 0;
                const maxLen = Math.max(1, Number(p.max) || 8);
                let initStr = "";
                if (p.init !== undefined) initStr = String(p.init);
                else if (p.init_n && $gameActors.actor(p.init_n)) initStr = $gameActors.actor(p.init_n).name();
                else if (actorId && $gameActors.actor(actorId)) initStr = $gameActors.actor(actorId).name();
                else if (p.init_v) {
                    const vv = $gameVariables.value(p.init_v);
                    if (typeof vv === "string") initStr = vv;
                } else if (varId) {
                    const vv = $gameVariables.value(varId);
                    if (typeof vv === "string") initStr = vv;
                }
                const actor = actorId > 0 ? $gameActors.actor(actorId) : null;
                if (actor) {
                    const origName = actor.name();
                    if (initStr !== origName && (p.init !== undefined || p.init_n || p.init_v)) actor.setName(initStr);
                    pendingIf = { actorId, varId, okSw, origName, varOnly: false, val: initStr };
                    SceneManager.push(Scene_Name);
                    SceneManager.prepareNextScene(actorId, maxLen);
                } else {
                    pendingIf = { actorId: 0, varId, okSw, origName: initStr, varOnly: true, val: initStr };
                    SceneManager.push(Scene_Name);
                    SceneManager.prepareNextScene(0, maxLen);
                }
            };
            wrappedPluginCmd._pmzIfBridge = true;
            Game_Interpreter.prototype.pluginCommand = wrappedPluginCmd;
        }

        const openMzInputForm = function(interpreter, args) {
            const a = args || {};
            const varId = Number(a.variables_id || 0);
            const maxLen = Math.max(1, Number(a.max_count) || 8);
            let initStr = "";
            if (a.placeholder === "$") {
                const vv = varId > 0 ? $gameVariables.value(varId) : "";
                initStr = vv == null ? "" : String(vv);
            } else if (a.placeholder !== undefined && a.placeholder !== "") {
                initStr = String(a.placeholder);
            } else if (varId > 0) {
                const vv = $gameVariables.value(varId);
                if (typeof vv === "string") initStr = vv;
            }
            if (window.Input && Input.form_mode) Input.form_mode = false;
            pendingIf = { actorId: 0, varId, okSw: Number(a.if_switch_id || okSw || 0), origName: initStr, varOnly: true, val: initStr };
            SceneManager.push(Scene_Name);
            SceneManager.prepareNextScene(0, maxLen);
        };
        if (window.PluginManager && typeof PluginManager.registerCommand === "function" && !PluginManager.registerCommand._pmzIfBridge) {
            const _origRegCmd = PluginManager.registerCommand;
            const wrappedRegCmd = function(pluginName, commandName, func) {
                if (pluginName === "111_InputForm" && commandName === "show") {
                    const pmzShow = function(args) { return openMzInputForm(this, args); };
                    pmzShow._pmzIfBridge = true;
                    return _origRegCmd.call(this, pluginName, commandName, pmzShow);
                }
                return _origRegCmd.apply(this, arguments);
            };
            wrappedRegCmd._pmzIfBridge = true;
            PluginManager.registerCommand = wrappedRegCmd;
        }
        if (window.PluginManager && PluginManager._commands &&
            typeof PluginManager._commands["111_InputForm:show"] === "function" &&
            !PluginManager._commands["111_InputForm:show"]._pmzIfBridge) {
            const pmzShow = function(args) { return openMzInputForm(this, args); };
            pmzShow._pmzIfBridge = true;
            PluginManager._commands["111_InputForm:show"] = pmzShow;
        }
        Scene_Name.prototype._pmzIfSceneHooked = true;

        const _snCreate = Scene_Name.prototype.create;
        Scene_Name.prototype.create = function() {
            if (!pendingIf || !pendingIf.varOnly) return _snCreate.apply(this, arguments);
            const dummyActor = {
                actorId: () => 0, faceName: () => "", faceIndex: () => 0,
                name: () => pendingIf.val, setName: s => { pendingIf.val = s; }
            };
            const _gaActor = $gameActors.actor;
            $gameActors.actor = function(id) { return id === 0 ? dummyActor : _gaActor.apply(this, arguments); };
            try { return _snCreate.apply(this, arguments); }
            finally { $gameActors.actor = _gaActor; }
        };

        const _snOnOk = Scene_Name.prototype.onInputOk;
        Scene_Name.prototype.onInputOk = function() {
            if (!pendingIf) return _snOnOk.apply(this, arguments);
            const cur = pendingIf;
            pendingIf = null;
            const name = this._editWindow ? this._editWindow.name() : cur.val;
            if (cur.varOnly) {
                if (cur.varId > 0) $gameVariables.setValue(cur.varId, name);
                if (cur.okSw > 0) $gameSwitches.setValue(cur.okSw, true);
                this.popScene();
                return;
            }
            const r = _snOnOk.apply(this, arguments);
            if (cur.varId > 0) $gameVariables.setValue(cur.varId, name);
            if (cur.okSw > 0) $gameSwitches.setValue(cur.okSw, true);
            return r;
        };

        const _snTerm = Scene_Name.prototype.terminate;
        Scene_Name.prototype.terminate = function() {
            if (pendingIf) {
                const cur = pendingIf;
                pendingIf = null;
                if (!cur.varOnly && cur.actorId > 0 && $gameActors.actor(cur.actorId)) {
                    $gameActors.actor(cur.actorId).setName(cur.origName);
                }
                if (cur.okSw > 0) $gameSwitches.setValue(cur.okSw, false);
            }
            return _snTerm.apply(this, arguments);
        };

        // Compact Scene_Name layout on short screens (e.g. 745x400) so all 9 rows + edit box fit
        if (window.Window_NameEdit && window.Window_NameInput) {
            const WNE = Window_NameEdit.prototype;
            const _wneInit = WNE.initialize, _wneWh = WNE.windowHeight, _wneFw = WNE.faceWidth;
            const _wnePad = WNE.standardPadding, _wneLh = WNE.lineHeight, _wneIr = WNE.itemRect;
            const compact = () => !!pendingIf && Graphics.boxHeight < 560;
            WNE.windowHeight = function() { return compact() ? 64 : _wneWh.call(this); };
            WNE.faceWidth = function() { return compact() ? 0 : _wneFw.call(this); };
            WNE.standardPadding = function() { return compact() ? 10 : _wnePad.call(this); };
            WNE.lineHeight = function() { return compact() ? 28 : _wneLh.call(this); };
            WNE.initialize = function(actor, maxLength) {
                const r = _wneInit.apply(this, arguments);
                if (compact()) { this.y = 8; this.refresh(); }
                return r;
            };
            WNE.itemRect = function(index) {
                const r = _wneIr.call(this, index);
                if (compact()) r.y = Math.max(0, Math.floor((this.contentsHeight() - r.height) / 2));
                return r;
            };
            const WNI = Window_NameInput.prototype;
            const _wniInit = WNI.initialize, _wniPad = WNI.standardPadding;
            const _wniFs = WNI.standardFontSize, _wniLh = WNI.lineHeight;
            WNI.standardPadding = function() { return compact() ? 10 : _wniPad.call(this); };
            WNI.standardFontSize = function() { return compact() ? 20 : _wniFs.call(this); };
            WNI.lineHeight = function() { return compact() ? Math.max(24, Math.floor((Graphics.boxHeight - 104) / 9)) : _wniLh.call(this); };
            WNI.initialize = function(editWindow) {
                const r = _wniInit.apply(this, arguments);
                if (compact() && editWindow) {
                    this.y = editWindow.y + editWindow.height + 6;
                    this.refresh();
                    this.updateCursor();
                }
                return r;
            };
        }
    }
        },
    });
// --- module: patches/src/fixes/14-ftkr-ex-message-window2.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "ftkr-ex-message-window2",
        engines: ["mv"],
        defaultEnabled: true,
        detect: () => hasPlugin("FTKR_ExMessageWindow2"),
        apply: () => {
    // ---- FTKR_ExMessageWindow2 (MV: skip closed-idle Window_MessageEx updates) ----
    if (Utils.RPGMAKER_NAME === "MV" &&
        String((window.process && process.env && process.env.POCKETMZ_FTKR_MSG_FIX) || "on").toLowerCase() !== "off" &&
        hasPlugin("FTKR_ExMessageWindow2") &&
        window.Window_MessageEx && Window_MessageEx.prototype.update &&
        !Window_MessageEx.prototype.update._pmzFtkrSkip) {
        const _wmExUpdate = Window_MessageEx.prototype.update;
        const wrappedWmExUpdate = function() {
            if (this.openness === 0 && !this._opening && !this._closing &&
                !this._textState && !this._waitCount &&
                this._gameMessage && !this._gameMessage.isBusy()) {
                return;
            }
            return _wmExUpdate.apply(this, arguments);
        };
        wrappedWmExUpdate._pmzFtkrSkip = true;
        Window_MessageEx.prototype.update = wrappedWmExUpdate;
    }
        },
    });
// --- module: patches/src/fixes/15-dtext-picture.js ---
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
// --- module: patches/src/fixes/16-generic-ime.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "generic-ime",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => !!(window.SceneManager && window.Scene_Name && window.$gameActors),
        apply: () => {
    // ---- Generic <input>/<textarea> IME bridge -> native gamepad Scene_Name ----
    if (String((window.process && process.env && process.env.POCKETMZ_GENERIC_IME) || "on").toLowerCase() !== "off" &&
        window.SceneManager && window.Scene_Name && window.$gameActors) {
        let pendingIme = null;
        if (!Scene_Name.prototype._pmzImeWrapped) {
            Scene_Name.prototype._pmzImeWrapped = true;
            const _snCreate = Scene_Name.prototype.create;
            Scene_Name.prototype.create = function() {
                if (!pendingIme) return _snCreate.apply(this, arguments);
                const dummyActor = {
                    actorId: () => 0, faceName: () => "", faceIndex: () => 0,
                    name: () => pendingIme.val, setName: s => { pendingIme.val = String(s || ""); }
                };
                const _gaActor = $gameActors.actor;
                $gameActors.actor = function(id) { return id === 0 ? dummyActor : _gaActor.apply(this, arguments); };
                try { return _snCreate.apply(this, arguments); }
                finally { $gameActors.actor = _gaActor; }
            };
            let savedFormMode = false;
            const _snStart = Scene_Name.prototype.start;
            Scene_Name.prototype.start = function() {
                if (pendingIme && window.Input && Input.form_mode) {
                    savedFormMode = true;
                    Input.form_mode = false;
                }
                return _snStart.apply(this, arguments);
            };
            const _snUpdate = Scene_Name.prototype.update;
            Scene_Name.prototype.update = function() {
                if (pendingIme && window.Input && Input.form_mode) {
                    savedFormMode = true;
                    Input.form_mode = false;
                }
                return _snUpdate.apply(this, arguments);
            };
            const _snOnOk = Scene_Name.prototype.onInputOk;
            Scene_Name.prototype.onInputOk = function() {
                if (!pendingIme) return _snOnOk.apply(this, arguments);
                const cur = pendingIme;
                pendingIme = null;
                savedFormMode = false;
                const name = this._editWindow ? this._editWindow.name() : cur.val;
                cur.el.value = name;
                const dispatch = (type, extra) => {
                    const ev = Object.assign({
                        type,
                        target: cur.el,
                        currentTarget: cur.el,
                        bubbles: true,
                        cancelable: true,
                        defaultPrevented: false,
                        _stop: false,
                        _stopProp: false,
                        preventDefault() { this.defaultPrevented = true; },
                        stopPropagation() { this._stopProp = true; },
                        stopImmediatePropagation() { this._stop = true; this._stopProp = true; },
                    }, extra);
                    if (typeof cur.el.dispatchEvent === "function") {
                        cur.el.dispatchEvent(ev);
                    }
                    return ev;
                };
                dispatch("input", {});
                dispatch("change", {});
                const kdEv = dispatch("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
                dispatch("keypress", { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
                dispatch("keyup", { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
                if (kdEv && !kdEv._stopProp && !kdEv.defaultPrevented && cur.el.parentNode && Array.isArray(cur.el.parentNode.children)) {
                    const sub = cur.el.parentNode.children.find(c =>
                        c && (c.tagName === "INPUT" || c.tagName === "BUTTON") &&
                        String(c.type || "").toLowerCase() === "submit" &&
                        typeof c.click === "function"
                    );
                    if (sub) sub.click();
                }
                this.popScene();
                if (typeof cur.el.blur === "function") cur.el.blur();
            };
            const _snTerm = Scene_Name.prototype.terminate;
            Scene_Name.prototype.terminate = function() {
                if (pendingIme) {
                    const cur = pendingIme;
                    pendingIme = null;
                    if (savedFormMode && window.Input) Input.form_mode = true;
                    savedFormMode = false;
                    if (typeof cur.el.blur === "function") cur.el.blur();
                }
                return _snTerm.apply(this, arguments);
            };
            if (window.Window_NameEdit && window.Window_NameInput) {
                const compact = () => !!pendingIme && window.Graphics && Graphics.boxHeight < 560;
                const WNE = Window_NameEdit.prototype;
                const _wneInit = WNE.initialize, _wneWh = WNE.windowHeight, _wneFw = WNE.faceWidth;
                const _wnePad = WNE.standardPadding, _wneLh = WNE.lineHeight, _wneIr = WNE.itemRect;
                WNE.windowHeight = function() { return compact() ? 64 : _wneWh.call(this); };
                WNE.faceWidth = function() { return compact() ? 0 : _wneFw.call(this); };
                WNE.standardPadding = function() { return compact() ? 10 : _wnePad.call(this); };
                WNE.lineHeight = function() { return compact() ? 28 : _wneLh.call(this); };
                WNE.initialize = function() {
                    const r = _wneInit.apply(this, arguments);
                    if (compact()) { this.y = 8; this.refresh(); }
                    return r;
                };
                WNE.itemRect = function(index) {
                    const r = _wneIr.call(this, index);
                    if (compact()) r.y = Math.max(0, Math.floor((this.contentsHeight() - r.height) / 2));
                    return r;
                };
                const WNI = Window_NameInput.prototype;
                const _wniInit = WNI.initialize, _wniPad = WNI.standardPadding;
                const _wniFs = WNI.standardFontSize, _wniLh = WNI.lineHeight;
                WNI.standardPadding = function() { return compact() ? 10 : _wniPad.call(this); };
                WNI.standardFontSize = function() { return compact() ? 20 : _wniFs.call(this); };
                WNI.lineHeight = function() { return compact() ? Math.max(24, Math.floor((Graphics.boxHeight - 104) / 9)) : _wniLh.call(this); };
                WNI.initialize = function(editWindow) {
                    const r = _wniInit.apply(this, arguments);
                    if (compact() && editWindow) {
                        this.y = editWindow.y + editWindow.height + 6;
                        this.refresh();
                        this.updateCursor();
                    }
                    return r;
                };
            }
        }
        window.__pmzOpenIme = function(el) {
            if (!el || !window.SceneManager || !window.Scene_Name || !window.$gameActors) return false;
            if (pendingIme || SceneManager._scene instanceof Scene_Name) return false;
            const initVal = String(el.value || "");
            const maxLen = el.maxLength > 0 ? Math.min(32, Math.max(1, Number(el.maxLength))) : 16;
            pendingIme = { el, val: initVal };
            SceneManager.push(Scene_Name);
            SceneManager.prepareNextScene(0, maxLen);
            return true;
        };
    }
        },
    });
// --- module: patches/src/fixes/17-mz-visual-throttle.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "mz-visual-throttle",
        engines: ["mz"],
        defaultEnabled: true,
        detect: () => !!(window.SoR_MiniMap || hasPlugin("MessageSkip")),
        apply: () => {
    // ---- MZ visual throttle (SoR_MiniMap 15Hz + MessageSkip early exit) ----
    if (String((window.process && process.env && process.env.POCKETMZ_MZ_VISUAL_THROTTLE) || "on").toLowerCase() !== "off") {
        if (window.SoR_MiniMap && SoR_MiniMap.prototype.updateMinimap &&
            !SoR_MiniMap.prototype.updateMinimap._pmzMmThrottle) {
            const _origUpdateMinimap = SoR_MiniMap.prototype.updateMinimap;
            const wrappedMm = function() {
                const mapId = window.$gameMap ? $gameMap.mapId() : 0;
                const reset = !!(window.$gameTemp && $gameTemp.ForceAutoMapReset);
                if (!reset && this._pmzMmMapId === mapId) {
                    if (window.__pmzRenderTick === false) return;
                    const now = performance.now();
                    if (this._pmzMmAt && now - this._pmzMmAt < 66) return;
                    this._pmzMmAt = now;
                } else {
                    this._pmzMmMapId = mapId;
                    this._pmzMmAt = performance.now();
                }
                return _origUpdateMinimap.call(this);
            };
            wrappedMm._pmzMmThrottle = true;
            SoR_MiniMap.prototype.updateMinimap = wrappedMm;
        }

        if (hasPlugin("MessageSkip") && window.Game_Interpreter && Game_Interpreter.prototype.isNeedClearSkip &&
            !Game_Interpreter.prototype.isNeedClearSkip._pmzSkipFast) {
            const _origNeedClear = Game_Interpreter.prototype.isNeedClearSkip;
            const wrappedNeedClear = function() {
                if (this._depth !== 0) return false;
                if (window.$gameMessage && !$gameMessage._skipFlg && !$gameMessage._autoFlg) return false;
                if (window.$gameMap && this !== $gameMap._interpreter && $gameMap.isEventRunning()) return false;
                return _origNeedClear.call(this);
            };
            wrappedNeedClear._pmzSkipFast = true;
            Game_Interpreter.prototype.isNeedClearSkip = wrappedNeedClear;
        }
    }
        },
    });
// --- module: patches/src/fixes/18-maplight-sort-cache.js ---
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
// --- module: patches/src/fixes/19-sor-minimap-opt.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "sor-minimap-ev-index",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => !!(window.Game_Map && !Game_Map.prototype._pmzFindEv),
        apply: () => {
    // ---- SoR_MiniMap O(1) event lookup index by _eventId (POCKETMZ_SOR_MINIMAP_FIX=off disables) ----
    // The index lives in a module-level WeakMap (Game_Map -> { m, src, len }), never on $gameMap itself (JsonEx would save it).
    if (String((window.process && process.env && process.env.POCKETMZ_SOR_MINIMAP_FIX) || "on").toLowerCase() !== "off" &&
        window.Game_Map && !Game_Map.prototype._pmzFindEv) {

        const GM = Game_Map.prototype;
        const evByIdState = new WeakMap();
        const rebuildEvById = map => {
            const src = map._events;
            const m = new Map();
            if (src) {
                for (let i = 0, n = src.length; i < n; i++) {
                    const ev = src[i];
                    if (ev && ev._eventId !== undefined) m.set(ev._eventId, ev);
                }
            }
            evByIdState.set(map, { m, src, len: src ? src.length : 0 });
            return m;
        };

        GM._pmzFindEv = function(eid) {
            const src = this._events;
            if (!src) return undefined;
            const len = src.length;
            const st = evByIdState.get(this);
            const m = (st && st.src === src && st.len === len) ? st.m : rebuildEvById(this);
            const ev = m.get(eid);
            if (ev !== undefined) return ev;
            if (typeof eid === "string") {
                const n = Number(eid);
                if (Number.isFinite(n) && String(n) === eid) return m.get(n);
            }
            return undefined;
        };

        for (const k of ["setup", "setupEvents", "refresh"]) {
            const orig = GM[k];
            if (typeof orig === "function") {
                GM[k] = function() {
                    evByIdState.delete(this);
                    return orig.apply(this, arguments);
                };
            }
        }
    }
        },
    });
// --- module: patches/src/fixes/20-mog-party-hud.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "mog-party-hud",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("MOG_PartyHud"),
        apply: () => {
    // ---- MOG_PartyHud refreshHud state sync (POCKETMZ_MOG_PARTYHUD_FIX=off disables) ----
    if (String((window.process && process.env && process.env.POCKETMZ_MOG_PARTYHUD_FIX) || "on").toLowerCase() !== "off" &&
        hasPlugin("MOG_PartyHud") && window.PartyHud && PartyHud.prototype.refreshHud &&
        !PartyHud.prototype.refreshHud._pmzFixed) {

        const PH = PartyHud.prototype;
        const _origRefreshHud = PH.refreshHud;
        const wrappedRefreshHud = function() {
            const r = _origRefreshHud.apply(this, arguments);
            const a = this._actor;
            if (a) {
                if (this._hp) { this._hp[0] = a.hp; this._hp[1] = a.mhp; }
                else { this._hp = [a.hp, a.mhp]; }
                if (this._mp) { this._mp[0] = a.mp; this._mp[1] = a.mmp; }
                else { this._mp = [a.mp, a.mmp]; }
                if (this._tp) { this._tp[0] = a.tp; }
                else { this._tp = [a.tp]; }
                this._lv = a.level;
                this._actorId = a._actorId;
            }
            return r;
        };
        wrappedRefreshHud._pmzFixed = true;
        PH.refreshHud = wrappedRefreshHud;

        if (typeof PH.needRefreshHud === "function" && !PH.needRefreshHud._pmzFixed) {
            const _origNeedRefresh = PH.needRefreshHud;
            const wrappedNeedRefresh = function() {
                if (_origNeedRefresh.call(this)) return true;
                if (this._actor && this._tp && this._tp[0] !== this._actor.tp) return true;
                return false;
            };
            wrappedNeedRefresh._pmzFixed = true;
            PH.needRefreshHud = wrappedNeedRefresh;
        }
    }
        },
    });
// --- module: patches/src/fixes/21-filter-opt.js ---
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
// --- module: patches/src/fixes/22-filtercontroller-ibs.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "filtercontroller-ibs",
        engines: ["mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("FilterControllerMZ") || hasPlugin("InterventionBattleSystem"),
        apply: () => {
    // ---- FilterControllerMZ: restore Tilemap.Layer batch render when unfiltered + empty updateTKMfilters early exit ----
    if (String((window.process && process.env && process.env.POCKETMZ_FILTER_CTRL_OPT) || "on").toLowerCase() !== "off" &&
        hasPlugin("FilterControllerMZ")) {
        if (window.Tilemap && Tilemap.Layer && Tilemap.Layer.prototype &&
            typeof Tilemap.Layer.prototype._render === "function" &&
            typeof Tilemap.Layer.prototype.render === "function" &&
            !Tilemap.Layer.prototype.render._pmzLayerRenderOpt) {
            const _fcLayerRender = Tilemap.Layer.prototype.render;
            const wrappedLayerRender = function(renderer) {
                if (!this.visible || this.worldAlpha <= 0 || !this.renderable) return;
                if ((!this.filters || this.filters.length === 0) &&
                    !this._mask &&
                    (!this.children || this.children.length === 0) &&
                    typeof this._render === "function") {
                    return this._render(renderer);
                }
                return _fcLayerRender.call(this, renderer);
            };
            wrappedLayerRender._pmzLayerRenderOpt = true;
            Tilemap.Layer.prototype.render = wrappedLayerRender;
        }

        const wrapEmptyTkmFilters = proto => {
            if (!proto || typeof proto.updateTKMfilters !== "function" || proto.updateTKMfilters._pmzTkmEmptySkip) return;
            const _origUpdTkm = proto.updateTKMfilters;
            const wrappedUpdTkm = function() {
                const sceneArr = this._TKMFilters;
                const mapArr = window.$gameMap && $gameMap._filterConArr;
                if ((!sceneArr || sceneArr.length === 0) && (!mapArr || mapArr.length === 0)) {
                    return;
                }
                return _origUpdTkm.apply(this, arguments);
            };
            wrappedUpdTkm._pmzTkmEmptySkip = true;
            proto.updateTKMfilters = wrappedUpdTkm;
        };
        if (window.Scene_Map) wrapEmptyTkmFilters(Scene_Map.prototype);
        if (window.Scene_Battle) wrapEmptyTkmFilters(Scene_Battle.prototype);
    }

    // ---- InterventionBattleSystem: dirty-checked redraw for Sprite_CmdGauge & Window_CmdHeader ----
    if (String((window.process && process.env && process.env.POCKETMZ_IBS_DIRTY_OPT) || "on").toLowerCase() !== "off" &&
        hasPlugin("InterventionBattleSystem") &&
        window.Scene_Battle && Scene_Battle.prototype &&
        typeof Scene_Battle.prototype.create === "function" &&
        !Scene_Battle.prototype.create._pmzIbsDirty) {
        const patchCmdGaugeProto = proto => {
            if (!proto || typeof proto.update !== "function" || typeof proto._redraw !== "function") return;
            if (!proto.update._pmzIbsGaugeUpd) {
                const _origUpd = proto.update;
                const wrappedUpd = function() {
                    this._pmzInIbsGaugeUpd = true;
                    try {
                        return _origUpd.apply(this, arguments);
                    } finally {
                        this._pmzInIbsGaugeUpd = false;
                    }
                };
                wrappedUpd._pmzIbsGaugeUpd = true;
                proto.update = wrappedUpd;
            }
            if (!proto._redraw._pmzIbsGaugeRedraw) {
                const _origRedraw = proto._redraw;
                const wrappedRedraw = function() {
                    const bm = window.BattleManager;
                    const val = (bm && bm._cmdGauge) || 0;
                    const act = bm && bm._cmdActive ? 1 : 0;
                    if (this._pmzInIbsGaugeUpd &&
                        this._pmzIbsGaugeBmp === this.bitmap &&
                        this._pmzIbsGaugeVal === val &&
                        this._pmzIbsGaugeAct === act) {
                        return;
                    }
                    const r = _origRedraw.apply(this, arguments);
                    this._pmzIbsGaugeBmp = this.bitmap;
                    this._pmzIbsGaugeVal = val;
                    this._pmzIbsGaugeAct = act;
                    return r;
                };
                wrappedRedraw._pmzIbsGaugeRedraw = true;
                proto._redraw = wrappedRedraw;
            }
        };

        const patchCmdHeaderProto = proto => {
            if (!proto || typeof proto.update !== "function" || typeof proto.refresh !== "function") return;
            if (!proto.update._pmzIbsHdrUpd) {
                const _origUpd = proto.update;
                const wrappedUpd = function() {
                    this._pmzInIbsHdrUpd = true;
                    try {
                        return _origUpd.apply(this, arguments);
                    } finally {
                        this._pmzInIbsHdrUpd = false;
                    }
                };
                wrappedUpd._pmzIbsHdrUpd = true;
                proto.update = wrappedUpd;
            }
            if (!proto.refresh._pmzIbsHdrRef) {
                const _origRef = proto.refresh;
                const wrappedRef = function() {
                    const bm = window.BattleManager;
                    const val = (bm && bm._cmdGauge) || 0;
                    if (this._pmzInIbsHdrUpd &&
                        this._pmzIbsHdrCnt === this.contents &&
                        this._pmzIbsHdrVal === val) {
                        return;
                    }
                    const r = _origRef.apply(this, arguments);
                    this._pmzIbsHdrCnt = this.contents;
                    this._pmzIbsHdrVal = val;
                    return r;
                };
                wrappedRef._pmzIbsHdrRef = true;
                proto.refresh = wrappedRef;
            }
        };

        if (window.Sprite_CmdGauge && Sprite_CmdGauge.prototype) patchCmdGaugeProto(Sprite_CmdGauge.prototype);
        if (window.Window_CmdHeader && Window_CmdHeader.prototype) patchCmdHeaderProto(Window_CmdHeader.prototype);

        const _origSbCreate = Scene_Battle.prototype.create;
        const wrappedSbCreate = function() {
            const r = _origSbCreate.apply(this, arguments);
            if (this._cmdGaugeSprite) patchCmdGaugeProto(Object.getPrototypeOf(this._cmdGaugeSprite));
            if (this._cmdHeader) patchCmdHeaderProto(Object.getPrototypeOf(this._cmdHeader));
            return r;
        };
        wrappedSbCreate._pmzIbsDirty = true;
        Scene_Battle.prototype.create = wrappedSbCreate;
    }
        },
    });
// --- module: patches/src/fixes/23-party-traits-cache.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "darkplasma-party-traits",
        engines: ["mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("DarkPlasma_ItemWithPartyTraits"),
        apply: () => {
    // ---- DarkPlasma_ItemWithPartyTraits (v1.0.x: pre-indexed partyTraits cache) ----
    // Original plugin hooks Game_Actor.traitObjects() -> traitObjectsByItem() -> $gameParty.itemsWithPartyTrait()
    // -> $gameParty.allItems(), rebuilding items()+weapons()+armors() via Object.keys().map().filter() on every call.
    // POCKETMZ_PARTY_TRAITS_CACHE=off disables.
    if (String((window.process && process.env && process.env.POCKETMZ_PARTY_TRAITS_CACHE) || "on").toLowerCase() !== "off" &&
        hasPlugin("DarkPlasma_ItemWithPartyTraits") &&
        window.Game_Party && Game_Party.prototype &&
        typeof Game_Party.prototype.itemsWithPartyTrait === "function" &&
        window.Game_Actor && Game_Actor.prototype &&
        typeof Game_Actor.prototype.traitObjectsByItem === "function" &&
        !Game_Party.prototype.itemsWithPartyTrait._pmzPartyTraitsCache) {

        const _origItemsWithPartyTrait = Game_Party.prototype.itemsWithPartyTrait;
        const _origTraitObjectsByItem = Game_Actor.prototype.traitObjectsByItem;
        const hasOwn = Object.prototype.hasOwnProperty;
        const partyCache = new WeakMap();

        let _idxVer = 0;
        let _idxItems = null;
        let _idxWeapons = null;
        let _idxArmors = null;
        let _tracked = [];

        const scanDb = (arr, kind, out) => {
            if (!Array.isArray(arr)) return;
            for (let i = 1, n = arr.length; i < n; i++) {
                const obj = arr[i];
                if (!obj || !obj.meta || !obj.meta.partyTraits) continue;
                const t = String(obj.meta.partyTraits).split("/");
                out.push({
                    kind,
                    id: obj.id || i,
                    obj,
                    targetType: t[0],
                    targetId: Number(t[1]),
                });
            }
        };

        const ensureIndex = () => {
            const dI = window.$dataItems || null;
            const dW = window.$dataWeapons || null;
            const dA = window.$dataArmors || null;
            if (dI === _idxItems && dW === _idxWeapons && dA === _idxArmors && _idxVer > 0) return;
            const next = [];
            scanDb(dI, 0, next);
            scanDb(dW, 1, next);
            scanDb(dA, 2, next);
            _idxItems = dI;
            _idxWeapons = dW;
            _idxArmors = dA;
            _tracked = next;
            _idxVer++;
        };

        if (window.DataManager && typeof DataManager.onLoad === "function" && !DataManager.onLoad._pmzPartyTraitsOnLoad) {
            const _origOnLoad = DataManager.onLoad;
            const wrappedOnLoad = function(object) {
                if (object === window.$dataItems || object === window.$dataWeapons || object === window.$dataArmors) {
                    _idxVer = 0;
                    _idxItems = _idxWeapons = _idxArmors = null;
                }
                return _origOnLoad.apply(this, arguments);
            };
            wrappedOnLoad._pmzPartyTraitsOnLoad = true;
            DataManager.onLoad = wrappedOnLoad;
        }

        const resolveTarget = entry => {
            const id = entry.targetId;
            let target;
            switch (entry.targetType) {
                case "actor": target = window.$dataActors && $dataActors[id]; break;
                case "class": target = window.$dataClasses && $dataClasses[id]; break;
                case "weapon": target = window.$dataWeapons && $dataWeapons[id]; break;
                case "armor": target = window.$dataArmors && $dataArmors[id]; break;
                case "state": target = window.$dataStates && $dataStates[id]; break;
                default: return undefined;
            }
            return target && typeof target === "object" && "traits" in target ? target : undefined;
        };

        const evalParty = party => {
            if (!party || !party._items || !party._weapons || !party._armors) return null;
            ensureIndex();
            const n = _tracked.length;
            const dAc = window.$dataActors || null;
            const dCl = window.$dataClasses || null;
            const dWp = window.$dataWeapons || null;
            const dAr = window.$dataArmors || null;
            const dSt = window.$dataStates || null;

            let st = partyCache.get(party);
            if (st && st.idxVer === _idxVer &&
                st.itemsObj === party._items && st.weaponsObj === party._weapons && st.armorsObj === party._armors &&
                st.dAc === dAc && st.dCl === dCl && st.dWp === dWp && st.dAr === dAr && st.dSt === dSt) {
                if (n === 0) return st;
                let dirty = false;
                const held = st.held;
                for (let k = 0; k < n; k++) {
                    const e = _tracked[k];
                    const dict = e.kind === 0 ? party._items : (e.kind === 1 ? party._weapons : party._armors);
                    const nowHeld = !!(dict && hasOwn.call(dict, e.id));
                    if (nowHeld !== held[k]) {
                        dirty = true;
                        break;
                    }
                }
                if (!dirty) return st;
            }

            const held = new Array(n);
            const items = [];
            const targets = [];
            for (let k = 0; k < n; k++) {
                const e = _tracked[k];
                const dict = e.kind === 0 ? party._items : (e.kind === 1 ? party._weapons : party._armors);
                const nowHeld = !!(dict && hasOwn.call(dict, e.id));
                held[k] = nowHeld;
                if (nowHeld) {
                    items.push(e.obj);
                    const t = resolveTarget(e);
                    if (t) targets.push(t);
                }
            }
            st = {
                idxVer: _idxVer,
                itemsObj: party._items,
                weaponsObj: party._weapons,
                armorsObj: party._armors,
                dAc, dCl, dWp, dAr, dSt,
                held,
                items,
                targets,
            };
            partyCache.set(party, st);
            return st;
        };

        const wrappedItemsWithPartyTrait = function() {
            const st = evalParty(this);
            if (!st) return _origItemsWithPartyTrait.apply(this, arguments);
            return st.items.slice();
        };
        wrappedItemsWithPartyTrait._pmzPartyTraitsCache = true;
        Game_Party.prototype.itemsWithPartyTrait = wrappedItemsWithPartyTrait;

        const wrappedTraitObjectsByItem = function() {
            const party = window.$gameParty;
            if (!party || party.itemsWithPartyTrait !== wrappedItemsWithPartyTrait) {
                return _origTraitObjectsByItem.apply(this, arguments);
            }
            const st = evalParty(party);
            if (!st) return _origTraitObjectsByItem.apply(this, arguments);
            return st.targets.slice();
        };
        wrappedTraitObjectsByItem._pmzPartyTraitsCache = true;
        Game_Actor.prototype.traitObjectsByItem = wrappedTraitObjectsByItem;
    }
        },
    });
// --- module: patches/src/fixes/24-nrp-stateex-cache.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "nrp-stateex-cache",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("NRP_StateEX"),
        apply: () => {
    // ---- NRP_StateEX: per-battler statesEx() cache with epoch + _states + _statesEx invalidation ----
    // POCKETMZ_NRP_STATEEX_CACHE=off disables.
    if (String((window.process && process.env && process.env.POCKETMZ_NRP_STATEEX_CACHE) || "on").toLowerCase() !== "off" &&
        hasPlugin("NRP_StateEX") &&
        window.Game_BattlerBase && Game_BattlerBase.prototype &&
        typeof Game_BattlerBase.prototype.statesEx === "function" &&
        typeof Game_BattlerBase.prototype.getStateEx === "function" &&
        !Game_BattlerBase.prototype.statesEx._pmzNrpStateExCache) {

        const GBB = Game_BattlerBase.prototype;
        const _origStatesEx = GBB.statesEx;
        const battlerCache = new WeakMap();

        const bumpEpoch = battler => {
            if (!battler || typeof battler !== "object") return;
            let st = battlerCache.get(battler);
            if (!st) {
                st = { epoch: 1, builtEpoch: -1, statesExRef: null, ids: null, list: null };
                battlerCache.set(battler, st);
            } else {
                st.epoch++;
            }
        };

        const wrapMutator = methodName => {
            const orig = GBB[methodName];
            if (typeof orig !== "function" || orig._pmzNrpStateExMutator) return;
            const wrapped = function() {
                try {
                    return orig.apply(this, arguments);
                } finally {
                    bumpEpoch(this);
                }
            };
            wrapped._pmzNrpStateExMutator = true;
            GBB[methodName] = wrapped;
        };

        wrapMutator("clearStates");
        wrapMutator("eraseState");
        wrapMutator("addNewState");

        const wrappedStatesEx = function() {
            const states = this._states;
            if (!Array.isArray(states) || states.length === 0) {
                return [];
            }
            const n = states.length;
            const sxRef = this._statesEx;
            let st = battlerCache.get(this);
            if (st && st.builtEpoch === st.epoch && st.statesExRef === sxRef &&
                st.ids && st.ids.length === n) {
                const ids = st.ids;
                let same = true;
                for (let i = 0; i < n; i++) {
                    if (ids[i] !== states[i]) {
                        same = false;
                        break;
                    }
                }
                if (same) {
                    return st.list.slice();
                }
            }

            if (typeof this.getStateEx !== "function") {
                return _origStatesEx.apply(this, arguments);
            }

            const ids = new Array(n);
            const list = [];
            for (let i = 0; i < n; i++) {
                const id = states[i];
                ids[i] = id;
                const stateEx = this.getStateEx(id);
                if (stateEx) {
                    list.push(stateEx);
                }
            }

            if (!st) {
                st = { epoch: 0, builtEpoch: 0, statesExRef: this._statesEx, ids, list };
                battlerCache.set(this, st);
            } else {
                st.builtEpoch = st.epoch;
                st.statesExRef = this._statesEx;
                st.ids = ids;
                st.list = list;
            }
            return list.slice();
        };
        wrappedStatesEx._pmzNrpStateExCache = true;
        GBB.statesEx = wrappedStatesEx;
    }
        },
    });
// --- module: patches/src/fixes/25-battle-gauge-opt.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "battle-gauge-opt",
        engines: ["mz"],
        defaultEnabled: true,
        detect: () => !!(window.Sprite_Gauge && Sprite_Gauge.prototype.redraw),
        apply: () => {
    // ---- Battle Gauge & LL_ExGaugeDrawing optimization (de-eval + offscreen text layer + time pixel dirty check) ----
    // POCKETMZ_GAUGE_OPT=off disables.
    if (String((window.process && process.env && process.env.POCKETMZ_GAUGE_OPT) || "on").toLowerCase() !== "off" &&
        window.Sprite_Gauge && Sprite_Gauge.prototype &&
        typeof Sprite_Gauge.prototype.redraw === "function" &&
        !Sprite_Gauge.prototype.redraw._pmzGaugeOpt) {

        const SG = Sprite_Gauge.prototype;

        const isStaticBoolStr = val => {
            if (typeof val === "boolean") return true;
            if (val === undefined || val === null || val === "") return true;
            const s = String(val).trim().toLowerCase();
            return s === "true" || s === "false" || s === "1" || s === "0";
        };

        const parseBoolVal = (val, defVal) => {
            if (typeof val === "boolean") return val;
            if (val === undefined || val === null || val === "") return defVal;
            const s = String(val).trim().toLowerCase();
            if (s === "true" || s === "1") return true;
            if (s === "false" || s === "0") return false;
            try { return Boolean(eval(val)); } catch (_) { return defVal; }
        };

        // ---- 1. LL_ExGaugeDrawing static parameter pre-parsing (zero per-frame eval) ----
        let llTypeHidden = null;
        if (hasPlugin("LL_ExGaugeDrawing") && window.PluginManager && typeof PluginManager.parameters === "function") {
            const llParams = PluginManager.parameters("LL_ExGaugeDrawing") || {};
            const parseJsonSetting = (raw, fallback) => {
                if (raw && typeof raw === "object") return raw;
                if (typeof raw === "string" && raw) {
                    try {
                        const parsed = JSON.parse(raw);
                        if (parsed && typeof parsed === "object") return parsed;
                    } catch (_) {}
                }
                return fallback;
            };
            const normalizeSetting = (obj, defMaxVal) => {
                const rawHidden = obj.gaugeHidden !== undefined ? obj.gaugeHidden : "false";
                const rawMax = obj.maxValueEnable !== undefined ? obj.maxValueEnable : (defMaxVal ? "true" : "false");
                const hiddenStatic = isStaticBoolStr(rawHidden);
                const maxStatic = isStaticBoolStr(rawMax);
                return {
                    color1: String(obj.gaugeColor1 || "#fff"),
                    color2: String(obj.gaugeColor2 || "#fff"),
                    alertColor1: String(obj.gaugeAlertColor1 || "#ff2020"),
                    alertColor2: String(obj.gaugeAlertColor2 || "#ff784c"),
                    lowRate: (Number(obj.lowPercentage) || 0) / 100,
                    lowAlert: String(obj.lowAlert || "none"),
                    gaugeX: Number(obj.gaugeX) || 0,
                    gaugeHidden: hiddenStatic ? parseBoolVal(rawHidden, false) : false,
                    gaugeHiddenRaw: hiddenStatic ? null : rawHidden,
                    maxValueEnable: maxStatic ? parseBoolVal(rawMax || "true", true) : true,
                    maxValueEnableRaw: maxStatic ? null : rawMax,
                };
            };

            const solidGradation = parseBoolVal(llParams.solidGradation, true);
            const valueAdjustY = Number(llParams.valueAdjustY || 0);
            const maxValueWidth = Number(llParams.maxValueWidth || 32);
            const maxValueAdjustY = Number(llParams.maxValueAdjustY || 2);
            const maxValueFontSize = Number(llParams.maxValueFontSize || -14);

            const defHp = { gaugeColor1: "#ff784c", gaugeColor2: "#ffffa0", lowPercentage: "25", gaugeAlertColor1: "#ff2020", gaugeAlertColor2: "#ff784c", lowAlert: "battle", maxValueEnable: "true", gaugeX: "24", gaugeHidden: "false" };
            const defMp = { gaugeColor1: "#4080c0", gaugeColor2: "#99ccff", lowPercentage: "25", gaugeAlertColor1: "#ff2020", gaugeAlertColor2: "#ff784c", lowAlert: "none", maxValueEnable: "true", gaugeX: "24", gaugeHidden: "false" };
            const defTp = { gaugeColor1: "#00a040", gaugeColor2: "#80ff80", lowPercentage: "0", gaugeAlertColor1: "#ff2020", gaugeAlertColor2: "#ff784c", lowAlert: "none", maxValueEnable: "false", gaugeX: "24", gaugeHidden: "false" };
            const defTime = { gaugeColor1: "#a060e0", gaugeColor2: "#ccc0ff", lowPercentage: "0", gaugeAlertColor1: "#ff2020", gaugeAlertColor2: "#ff784c", lowAlert: "none", maxValueEnable: "false", gaugeX: "0", gaugeHidden: "false" };
            const defNorm = { gaugeColor1: "#fff", gaugeColor2: "#fff", lowPercentage: "0", gaugeAlertColor1: "#ff2020", gaugeAlertColor2: "#ff784c", lowAlert: "none", maxValueEnable: "false", gaugeX: "0", gaugeHidden: "false" };

            const cfgHp = normalizeSetting(parseJsonSetting(llParams.hpGauge, defHp), true);
            const cfgMp = normalizeSetting(parseJsonSetting(llParams.mpGauge, defMp), true);
            const cfgTp = normalizeSetting(parseJsonSetting(llParams.tpGauge, defTp), false);
            const cfgTime = normalizeSetting(parseJsonSetting(llParams.timeGauge, defTime), false);
            const cfgNorm = normalizeSetting(defNorm, false);

            const getCfgByType = statusType => {
                switch (statusType) {
                    case "hp": return cfgHp;
                    case "mp": return cfgMp;
                    case "tp": return cfgTp;
                    case "time": return cfgTime;
                    default: return cfgNorm;
                }
            };

            const isCfgHidden = cfg => {
                if (cfg.gaugeHiddenRaw === null) return cfg.gaugeHidden;
                try { return Boolean(eval(cfg.gaugeHiddenRaw)); } catch (_) { return false; }
            };

            llTypeHidden = statusType => {
                if (statusType !== "hp" && statusType !== "mp" && statusType !== "tp" && statusType !== "time") {
                    return false;
                }
                return isCfgHidden(getCfgByType(statusType));
            };

            const rawSettingsCache = new WeakMap();
            const getRawMeta = raw => {
                if (!raw || typeof raw !== "object") return cfgNorm;
                let meta = rawSettingsCache.get(raw);
                if (!meta) {
                    meta = normalizeSetting(raw, true);
                    rawSettingsCache.set(raw, meta);
                }
                return meta;
            };

            const isBlendZero = sprite => {
                const bc = sprite._blendColor;
                return bc && bc[0] === 0 && bc[1] === 0 && bc[2] === 0 && bc[3] === 0;
            };

            if (!SG.gaugeX._pmzLlOpt) {
                const fn = function() { return getCfgByType(this._statusType).gaugeX; };
                fn._pmzLlOpt = true;
                SG.gaugeX = fn;
            }
            if (!SG.gaugeColor1._pmzLlOpt) {
                const fn = function() {
                    const cfg = getCfgByType(this._statusType);
                    return this.gaugeRate() < cfg.lowRate ? cfg.alertColor1 : cfg.color1;
                };
                fn._pmzLlOpt = true;
                SG.gaugeColor1 = fn;
            }
            if (!SG.gaugeColor2._pmzLlOpt) {
                const fn = function() {
                    const cfg = getCfgByType(this._statusType);
                    return this.gaugeRate() < cfg.lowRate ? cfg.alertColor2 : cfg.color2;
                };
                fn._pmzLlOpt = true;
                SG.gaugeColor2 = fn;
            }
            if (!SG.drawGaugeRect._pmzLlOpt) {
                const fn = function(x, y, width, height) {
                    const st = this._statusType;
                    if (st === "hp" || st === "mp" || st === "tp" || st === "time") {
                        if (isCfgHidden(getCfgByType(st))) return;
                    }
                    const rate = this.gaugeRate();
                    const fillW = Math.floor((width - 2) * rate);
                    const fillH = height - 2;
                    const color0 = this.gaugeOutlineColor();
                    const color0b = this.gaugeBackColor();
                    const color1 = this.gaugeColor1();
                    const color2 = this.gaugeColor2();
                    this.bitmap.fillRect(x, y, width, height, color0);
                    this.bitmap.fillRect(x + 1, y + 1, width - 2, height - 2, color0b);
                    this.bitmap.gradientFillRect(x + 1, y + 1, fillW, fillH, color1, color2, false);
                    if (solidGradation) {
                        this.bitmap.gradientFillRect(x + 1, y + 1, fillW, fillH / 3, "rgba(255, 255, 255, 0.1)", "rgba(255, 255, 255, 0.7)", true);
                        this.bitmap.gradientFillRect(x + 1, y + fillH / 3 + 1, fillW, fillH / 2, "rgba(0, 0, 0, 0.2)", "rgba(0, 0, 0, 0)", true);
                    }
                };
                fn._pmzLlOpt = true;
                SG.drawGaugeRect = fn;
            }
            if (typeof SG.updateLowAlert === "function" && !SG.updateLowAlert._pmzLlOpt) {
                const fn = function(gaugeSettings) {
                    const meta = getRawMeta(gaugeSettings);
                    const mode = meta.lowAlert;
                    if (mode === "none") return;
                    if (mode === "always" || (mode === "battle" && window.$gameParty && $gameParty.inBattle())) {
                        if (this._battler && !this._battler.isDead() && this.gaugeRate() < meta.lowRate) {
                            if (this._flashingCount % 30 < 15) {
                                this.setBlendColor([255, 92, 92, 92]);
                            } else if (!isBlendZero(this)) {
                                this.setBlendColor([0, 0, 0, 0]);
                            }
                        } else if (!isBlendZero(this)) {
                            this.setBlendColor([0, 0, 0, 0]);
                        }
                    }
                };
                fn._pmzLlOpt = true;
                SG.updateLowAlert = fn;
            }
            if (typeof SG.updateFlashing === "function" && !SG.updateFlashing._pmzLlOpt) {
                const fn = function() {
                    this._flashingCount++;
                    if (this._statusType === "time") {
                        if (this._battler && this._battler.isInputting()) {
                            if (this._flashingCount % 30 < 15) {
                                this.setBlendColor(this.flashingColor1());
                            } else {
                                this.setBlendColor(this.flashingColor2());
                            }
                            return;
                        } else if (!isBlendZero(this)) {
                            this.setBlendColor([0, 0, 0, 0]);
                        }
                    }
                    this.updateLowAlert(getCfgByType(this._statusType));
                };
                fn._pmzLlOpt = true;
                SG.updateFlashing = fn;
            }
            if (typeof SG.drawValueWithMax === "function" && !SG.drawValueWithMax._pmzLlOpt) {
                const fn = function(gaugeSettings) {
                    const meta = getRawMeta(gaugeSettings);
                    const currentValue = this.currentValue();
                    const maxValue = this.currentMaxValue();
                    const width = this.bitmapWidth();
                    const height = this.textHeight();
                    this.setupValueFont();
                    const maxEn = meta.maxValueEnableRaw === null
                        ? meta.maxValueEnable
                        : parseBoolVal(meta.maxValueEnableRaw, true);
                    if (maxEn) {
                        this.bitmap.drawText(currentValue + "/", maxValueWidth * -1, valueAdjustY, width, height, "right");
                        this.bitmap.fontSize = $gameSystem.mainFontSize() + maxValueFontSize;
                        this.bitmap.drawText(maxValue, 0, maxValueAdjustY, width, height, "right");
                        this.bitmap.fontSize = this.valueFontSize();
                    } else {
                        this.bitmap.drawText(currentValue, 0, valueAdjustY, width, height, "right");
                    }
                };
                fn._pmzLlOpt = true;
                SG.drawValueWithMax = fn;
            }
        }

        // ---- 2 & 3. Text layer offscreen cache, measureLabelWidth cache, time subpixel dirty check & single upload ----
        const mnkrHideGauge = hasPlugin("MNKR_HideParamMZ") &&
            window.PluginManager && typeof PluginManager.parameters === "function" &&
            PluginManager.parameters("MNKR_HideParamMZ").gauge !== "true";

        // Cache measureLabelWidth when bitmapWidth()/gaugeX() relies on stock MZ measurement
        if (typeof SG.measureLabelWidth === "function" && !SG.measureLabelWidth._pmzGaugeMeasureCache) {
            const _origMeasureLabelWidth = SG.measureLabelWidth;
            let _mlwKey = "";
            let _mlwVal = 0;
            const wrappedMeasure = function() {
                const tm = window.TextManager;
                const bmp = this.bitmap;
                if (!tm || !bmp || typeof bmp.measureTextWidth !== "function") {
                    return _origMeasureLabelWidth.apply(this, arguments);
                }
                const face = this.labelFontFace();
                const size = this.labelFontSize();
                const outW = this.labelOutlineWidth();
                const s1 = tm.hpA || "";
                const s2 = tm.mpA || "";
                const s3 = tm.tpA || "";
                const key = face + "|" + size + "|" + outW + "|" + s1 + "|" + s2 + "|" + s3;
                if (key === _mlwKey) return _mlwVal;
                const val = _origMeasureLabelWidth.apply(this, arguments);
                _mlwKey = key;
                _mlwVal = val;
                return val;
            };
            wrappedMeasure._pmzGaugeMeasureCache = true;
            SG.measureLabelWidth = wrappedMeasure;
        }

        const createOffscreenTextBitmap = (w, h) => {
            const doc = window.document;
            if (!doc || typeof doc.createElement !== "function" || !window.Bitmap || !Bitmap.prototype) return null;
            const cv = doc.createElement("canvas");
            if (!cv || typeof cv.getContext !== "function") return null;
            const ctx = cv.getContext("2d");
            if (!ctx) return null;
            cv.width = w;
            cv.height = h;
            const bmp = Object.create(Bitmap.prototype);
            bmp._canvas = cv;
            bmp._context = ctx;
            bmp._image = null;
            bmp._url = "";
            bmp._paintOpacity = 255;
            bmp._smooth = false;
            bmp._loadingState = "none";
            bmp._loadListeners = [];
            bmp._baseTexture = { update() {}, destroy() {} };
            bmp.fontFace = "sans-serif";
            bmp.fontSize = 16;
            bmp.fontBold = false;
            bmp.fontItalic = false;
            bmp.textColor = "#ffffff";
            bmp.outlineColor = "rgba(0, 0, 0, 0.5)";
            bmp.outlineWidth = 3;
            return bmp;
        };

        const releaseTextLayer = sprite => {
            if (!sprite) return;
            const tb = sprite._pmzGaugeTextBmp;
            if (tb) {
                const cv = tb._canvas;
                if (cv) {
                    cv.width = 0;
                    cv.height = 0;
                }
                tb._canvas = null;
                tb._context = null;
                tb._baseTexture = null;
                sprite._pmzGaugeTextBmp = null;
            }
            sprite._pmzGaugeTextKey = null;
            sprite._pmzTimeBmp = null;
            sprite._pmzTimeKey = null;
        };

        const permShowEnemyHp = new WeakSet();
        const getEnemyMaskState = sprite => {
            if (typeof sprite.drawMaskValue !== "function") return "";
            const tor = window.Torigoya && Torigoya.EnemyHpBar && Torigoya.EnemyHpBar.parameter;
            const drawLbl = tor ? (tor.customizeDrawLabel ? 1 : 0) : 1;
            const maskStr = tor ? String(tor.customizeMaskHpValue || "") : "";
            const battler = sprite._battler;
            if (!battler) return drawLbl + "|1|" + maskStr + "|" + (sprite._masked ? 1 : 0);
            if (permShowEnemyHp.has(battler)) return drawLbl + "|1|" + maskStr + "|" + (sprite._masked ? 1 : 0);
            let shown = 1;
            const enemy = typeof battler.enemy === "function" ? battler.enemy() : null;
            const code = enemy && enemy.meta ? (enemy.meta.hpShowCondition || enemy.meta["HP表示条件"] || "") : "";
            if (code) {
                const a = battler;
                const clean = String(code).trim().replace(/&lt;/g, "<").replace(/&gt;/g, ">");
                shown = 0;
                try {
                    if (eval(clean)) {
                        shown = 1;
                        if (enemy.meta.hpShowPermanently || enemy.meta["HP表示状態継続"]) {
                            permShowEnemyHp.add(a);
                        }
                    }
                } catch (_) {
                    shown = 0;
                }
            } else if (typeof sprite.isShowHpValue === "function") {
                try { shown = sprite.isShowHpValue() ? 1 : 0; } catch (_) {}
            } else if (sprite._masked !== undefined) {
                shown = sprite._masked ? 0 : 1;
            }
            return drawLbl + "|" + shown + "|" + maskStr;
        };

        if (typeof SG.setup === "function" && !SG.setup._pmzGaugeSetupReset) {
            const _origSetup = SG.setup;
            const wrappedSetup = function() {
                this._pmzTimeBmp = null;
                this._pmzTimeKey = null;
                this._pmzGaugeTextKey = null;
                return _origSetup.apply(this, arguments);
            };
            wrappedSetup._pmzGaugeSetupReset = true;
            SG.setup = wrappedSetup;
        }

        if (typeof SG.destroy === "function" && !SG.destroy._pmzGaugeDestroy) {
            const _origDestroy = SG.destroy;
            const wrappedDestroy = function() {
                releaseTextLayer(this);
                return _origDestroy.apply(this, arguments);
            };
            wrappedDestroy._pmzGaugeDestroy = true;
            SG.destroy = wrappedDestroy;
        }

        const _origRedraw = SG.redraw;
        const wrappedRedraw = function() {
            if (mnkrHideGauge) return;
            const mainBmp = this.bitmap;
            if (!mainBmp) return _origRedraw.apply(this, arguments);
            const bw = mainBmp.width | 0;
            const bh = mainBmp.height | 0;
            if (bw <= 0 || bh <= 0) return _origRedraw.apply(this, arguments);

            const statusType = this._statusType;
            const currentValue = this.currentValue();

            // ③ TPB "time" gauge subpixel dirty check + single baseTexture.update()
            if (statusType === "time") {
                let timeKey;
                if (isNaN(currentValue)) {
                    timeKey = "nan|" + bw + "x" + bh;
                } else if (llTypeHidden && llTypeHidden("time")) {
                    timeKey = "hid|" + bw + "x" + bh;
                } else {
                    const gx = this.gaugeX();
                    const gh = this.gaugeHeight();
                    const gw = this.bitmapWidth() - gx;
                    const gy = this.textHeight() - gh;
                    const fillW = Math.floor((gw - 2) * this.gaugeRate());
                    const c0 = typeof this.gaugeOutlineColor === "function" ? this.gaugeOutlineColor() : "";
                    const c0b = this.gaugeBackColor();
                    const c1 = this.gaugeColor1();
                    const c2 = this.gaugeColor2();
                    timeKey = "1|" + bw + "x" + bh + "|" + gx + "," + gy + "," + gw + "," + gh + "|" +
                        fillW + "|" + c0 + "|" + c0b + "|" + c1 + "|" + c2;
                }
                if (this._pmzTimeBmp === mainBmp && this._pmzTimeKey === timeKey) {
                    return;
                }
                const bt = mainBmp._baseTexture || mainBmp.baseTexture;
                let origBtUpdate = null;
                let hadOwnBtUpdate = false;
                if (bt && typeof bt.update === "function") {
                    hadOwnBtUpdate = Object.prototype.hasOwnProperty.call(bt, "update");
                    origBtUpdate = bt.update;
                    bt.update = function() {};
                }
                try {
                    _origRedraw.apply(this, arguments);
                } finally {
                    if (bt && origBtUpdate) {
                        if (hadOwnBtUpdate) bt.update = origBtUpdate;
                        else delete bt.update;
                        origBtUpdate.call(bt);
                    }
                }
                this._pmzTimeBmp = mainBmp;
                this._pmzTimeKey = timeKey;
                return;
            }

            // ② HP/MP/TP offscreen text layer cache + single baseTexture.update()
            if (!mainBmp.context || typeof mainBmp.clearRect !== "function" ||
                typeof mainBmp.context.drawImage !== "function") {
                return _origRedraw.apply(this, arguments);
            }

            this._pmzTimeBmp = null;
            this._pmzTimeKey = null;

            if (isNaN(currentValue)) {
                mainBmp.clear();
                return;
            }

            let textBmp = this._pmzGaugeTextBmp;
            if (!textBmp || !textBmp._canvas || !textBmp._context) {
                textBmp = createOffscreenTextBitmap(bw, bh);
                if (!textBmp) return _origRedraw.apply(this, arguments);
                this._pmzGaugeTextBmp = textBmp;
                this._pmzGaugeTextKey = null;
            } else if (textBmp._canvas.width !== bw || textBmp._canvas.height !== bh) {
                textBmp._canvas.width = bw;
                textBmp._canvas.height = bh;
                this._pmzGaugeTextKey = null;
            }
            if (typeof textBmp.drawText !== "function") {
                return _origRedraw.apply(this, arguments);
            }
            textBmp._isMessageShadow = mainBmp._isMessageShadow;

            const valid = this.isValid();
            const label = this.label();
            const maxVal = this.currentMaxValue();
            const lFace = this.labelFontFace();
            const lSize = this.labelFontSize();
            const lCol = this.labelColor();
            const lOutCol = this.labelOutlineColor();
            const lOutW = this.labelOutlineWidth();
            const lOp = typeof this.labelOpacity === "function" ? this.labelOpacity() : 255;
            const vFace = valid ? this.valueFontFace() : "";
            const vSize = valid ? this.valueFontSize() : 0;
            const vCol = valid ? this.valueColor() : "";
            const vOutCol = valid ? this.valueOutlineColor() : "";
            const vOutW = valid ? this.valueOutlineWidth() : 0;
            const msgShadow = mainBmp._isMessageShadow ? 1 : 0;
            const enemyMask = getEnemyMaskState(this);
            const textKey = statusType + "|" + bw + "x" + bh + "|" + (valid ? 1 : 0) + "|" +
                label + "|" + currentValue + "|" + maxVal + "|" +
                lFace + "|" + lSize + "|" + lCol + "|" + lOutCol + "|" + lOutW + "|" + lOp + "|" +
                vFace + "|" + vSize + "|" + vCol + "|" + vOutCol + "|" + vOutW + "|" +
                msgShadow + "|" + enemyMask;

            if (this._pmzGaugeTextKey !== textKey) {
                textBmp._context.clearRect(0, 0, bw, bh);
                this.bitmap = textBmp;
                try {
                    this.drawLabel();
                    if (valid) {
                        this.drawValue();
                    }
                } finally {
                    this.bitmap = mainBmp;
                }
                this._pmzGaugeTextKey = textKey;
            }

            const bt = mainBmp._baseTexture || mainBmp.baseTexture;
            let origBtUpdate = null;
            let hadOwnBtUpdate = false;
            if (bt && typeof bt.update === "function") {
                hadOwnBtUpdate = Object.prototype.hasOwnProperty.call(bt, "update");
                origBtUpdate = bt.update;
                bt.update = function() {};
            }
            try {
                mainBmp.clear();
                this.drawGauge();
                const mainCtx = mainBmp.context;
                mainCtx.save();
                mainCtx.globalAlpha = 1;
                mainCtx.globalCompositeOperation = "source-over";
                mainCtx.drawImage(textBmp._canvas, 0, 0);
                mainCtx.restore();
            } finally {
                if (bt && origBtUpdate) {
                    if (hadOwnBtUpdate) bt.update = origBtUpdate;
                    else delete bt.update;
                    origBtUpdate.call(bt);
                }
            }
        };
        wrappedRedraw._pmzGaugeOpt = true;
        SG.redraw = wrappedRedraw;
    }
        },
    });
// --- module: patches/src/fixes/26-ll-standing-picture.js ---
    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "ll-standing-picture",
        engines: ["mv", "mz"],
        defaultEnabled: true,
        detect: () => hasPlugin("LL_StandingPictureMV") || hasPlugin("LL_StandingPicture"),
        apply: () => {
    // ---- 26. LL_StandingPictureMV / LL_StandingPicture: skip Scene_Boot mass preload ----
    // LL_StandingPictureMV loads every sPictures entry (up to hundreds of encrypted PNGs)
    // inside Scene_Boot.loadSystemImages, causing 600+ concurrent XHRs and OOM on 1 GB devices.
    // On-demand ImageManager.loadPicture() when a picture is actually shown still runs normally.
    const llBootPreload = typeof window !== "undefined" && window.process && process.env && process.env.POCKETMZ_LL_BOOT_PRELOAD === "1";
    if ((hasPlugin("LL_StandingPictureMV") || hasPlugin("LL_StandingPicture")) && !llBootPreload) {
        const llPicSet = new Set();
        const addLlName = v => {
            if (typeof v !== "string") return;
            const s = v.trim();
            if (s) llPicSet.add(s);
        };
        const parseLlPictures = raw => {
            if (!raw) return;
            let arr = raw;
            if (typeof arr === "string") {
                try { arr = JSON.parse(arr); } catch (_) { return; }
            }
            if (!Array.isArray(arr)) return;
            for (const item of arr) {
                let obj = item;
                if (typeof obj === "string") {
                    try { obj = JSON.parse(obj); } catch (_) { addLlName(obj); continue; }
                }
                if (obj && typeof obj === "object") {
                    addLlName(obj.imageName);
                    addLlName(obj.fileName);
                    addLlName(obj.pictureName);
                    addLlName(obj.image);
                }
            }
        };
        const inspectParams = p => {
            if (!p || typeof p !== "object") return;
            p.bootCachePictures = "false";
            p.catheBootPicture = "false";
            for (const pk of Object.keys(p)) {
                if (/^sPictures/i.test(pk)) parseLlPictures(p[pk]);
            }
        };
        if (window.PluginManager && PluginManager._parameters) {
            for (const k of Object.keys(PluginManager._parameters)) {
                if (/^ll_standingpicture(?:mv)?$/i.test(k)) inspectParams(PluginManager._parameters[k]);
            }
        }
        if (Array.isArray(window.$plugins)) {
            for (const pl of window.$plugins) {
                if (pl && /^ll_standingpicture(?:mv)?$/i.test(pl.name || "")) inspectParams(pl.parameters);
            }
        }
        const makeEmptyBmp = () => {
            if (window.ImageManager) {
                if (ImageManager._emptyBitmap) return ImageManager._emptyBitmap;
                if (typeof ImageManager.loadEmptyBitmap === "function") return ImageManager.loadEmptyBitmap();
            }
            if (window.Bitmap) return new Bitmap(1, 1);
            return null;
        };
        // Some MZ versions capture the flag before this patch loads. Prefer the
        // exact bulk loader. A closure-private ExStandingPicture needs the
        // filename fallback used by MV. Never bypass the chained boot method.
        const hooks = [];
        const wrapBootLoad = (holder, key, label) => {
            if (!holder || typeof holder[key] !== "function" || holder[key]._pmzLlGuarded) return;
            const orig = holder[key];
            const guarded = function() {
                const ex = typeof ExStandingPicture !== "undefined" ? ExStandingPicture : window.ExStandingPicture;
                if (key === "onDatabaseLoaded" && ex && typeof ex.cachePictures === "function") {
                    const cache = ex.cachePictures;
                    const skip = () => {};
                    try { ex.cachePictures = skip; } catch (_) {}
                    if (ex.cachePictures === skip) {
                        try { return orig.apply(this, arguments); }
                        finally { ex.cachePictures = cache; }
                    }
                }
                if (!window.ImageManager || typeof ImageManager.loadPicture !== "function" || !llPicSet.size) {
                    return orig.apply(this, arguments);
                }
                const origLoadPic = ImageManager.loadPicture;
                const filter = function(filename) {
                    if (typeof filename === "string" && llPicSet.has(filename.trim())) {
                        const empty = makeEmptyBmp();
                        if (empty) return empty;
                    }
                    return origLoadPic.apply(this, arguments);
                };
                try { ImageManager.loadPicture = filter; } catch (_) { return orig.apply(this, arguments); }
                try { return orig.apply(this, arguments); }
                finally { ImageManager.loadPicture = origLoadPic; }
            };
            guarded._pmzLlGuarded = true;
            try { holder[key] = guarded; } catch (_) { return; }
            if (holder[key] === guarded) hooks.push(label + "." + key);
        };
        if (window.Scene_Boot) {
            wrapBootLoad(Scene_Boot, "loadSystemImages", "Scene_Boot");
            wrapBootLoad(Scene_Boot.prototype, "loadSystemImages", "Scene_Boot.prototype");
            wrapBootLoad(Scene_Boot.prototype, "onDatabaseLoaded", "Scene_Boot.prototype");
        }
        if (hooks.length && typeof console !== "undefined" && console.log) {
            const plugin = hasPlugin("LL_StandingPictureMV") ? "LL_StandingPictureMV" : "LL_StandingPicture";
            console.log("PocketMZ_PluginFixes: " + plugin + " boot guards installed: " + hooks.join(", ") + " pictures=" + llPicSet.size);
        }
    }
        },
    });

    const __pmzCfg = __pmzReadPluginFixesCfg();
    const __pmzReport = { engine: __pmzEng, applied: [], skipped: [], disabled: [], failed: [] };
    for (const spec of __pmzFixes) {
        const id = String(spec.id).toLowerCase();
        const engines = Array.isArray(spec.engines) ? spec.engines : ["mv", "mz"];
        if (!engines.includes(__pmzEng)) {
            __pmzReport.skipped.push(id);
            continue;
        }
        let enabled;
        if (__pmzCfg.disable.has(id)) {
            __pmzReport.disabled.push(id);
            continue;
        } else if (__pmzCfg.enable.has(id)) {
            enabled = true;
        } else {
            enabled = spec.defaultEnabled !== false;
        }
        if (!enabled) {
            __pmzReport.disabled.push(id);
            continue;
        }
        let okDetect = true;
        if (typeof spec.detect === "function") {
            try {
                okDetect = !!spec.detect();
            } catch (err) {
                __pmzReport.failed.push({ id, stage: "detect", error: String(err && err.message ? err.message : err) });
                try { console.error("[PMZ-FIXES] detect failed:", id, err && err.stack ? err.stack : err); } catch (_) {}
                continue;
            }
        }
        if (!okDetect) {
            __pmzReport.skipped.push(id);
            continue;
        }
        try {
            spec.apply();
            __pmzReport.applied.push(id);
        } catch (err) {
            __pmzReport.failed.push({ id, stage: "apply", error: String(err && err.message ? err.message : err) });
            try { console.error("[PMZ-FIXES] apply failed:", id, err && err.stack ? err.stack : err); } catch (_) {}
        }
    }
    globalThis.__pmzFixReport = Object.freeze({
        engine: __pmzReport.engine,
        applied: Object.freeze(__pmzReport.applied.slice()),
        skipped: Object.freeze(__pmzReport.skipped.slice()),
        disabled: Object.freeze(__pmzReport.disabled.slice()),
        failed: Object.freeze(__pmzReport.failed.slice()),
    });
    try {
        console.log("[PMZ-FIXES] engine=" + __pmzReport.engine
            + " applied=" + __pmzReport.applied.length
            + " skipped=" + __pmzReport.skipped.length
            + " disabled=" + __pmzReport.disabled.length
            + " failed=" + __pmzReport.failed.length
            + " ids=[" + __pmzReport.applied.join(",") + "]");
    } catch (_) {}
})();
