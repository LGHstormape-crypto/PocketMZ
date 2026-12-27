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
        const wrapBootLoad = (holder, key) => {
            if (!holder || typeof holder[key] !== "function" || holder[key]._pmzLlGuarded) return;
            const orig = holder[key];
            holder[key] = function() {
                if (!window.ImageManager || typeof ImageManager.loadPicture !== "function" || llPicSet.size === 0) {
                    return orig.apply(this, arguments);
                }
                const origLoadPic = ImageManager.loadPicture;
                ImageManager.loadPicture = function(filename) {
                    const keyName = typeof filename === "string" ? filename.trim() : "";
                    if (keyName && llPicSet.has(keyName)) {
                        const empty = makeEmptyBmp();
                        if (empty) return empty;
                    }
                    return origLoadPic.apply(this, arguments);
                };
                try {
                    return orig.apply(this, arguments);
                } finally {
                    ImageManager.loadPicture = origLoadPic;
                }
            };
            holder[key]._pmzLlGuarded = true;
        };
        if (window.Scene_Boot) {
            wrapBootLoad(Scene_Boot, "loadSystemImages");
            wrapBootLoad(Scene_Boot.prototype, "loadSystemImages");
        }
        if (typeof console !== "undefined" && console.log) {
            console.log("PocketMZ_PluginFixes: LL_StandingPictureMV Scene_Boot preload disabled");
        }
    }
        },
    });
