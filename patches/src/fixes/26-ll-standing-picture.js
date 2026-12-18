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
        if (window.PluginManager && PluginManager._parameters) {
            for (const k of Object.keys(PluginManager._parameters)) {
                if (/^ll_standingpicture(?:mv)?$/i.test(k)) {
                    const p = PluginManager._parameters[k];
                    if (p && typeof p === "object") p.catheBootPicture = "false";
                }
            }
        }
        const wrapBootLoad = (holder, key) => {
            if (!holder || typeof holder[key] !== "function" || holder[key]._pmzLlGuarded) return;
            const orig = holder[key];
            holder[key] = function() {
                if (!window.ImageManager || typeof ImageManager.loadPicture !== "function") {
                    return orig.apply(this, arguments);
                }
                const origLoadPic = ImageManager.loadPicture;
                ImageManager.loadPicture = function() {
                    return {
                        isReady: () => true,
                        isError: () => false,
                        width: 0,
                        height: 0,
                        addLoadListener: fn => { if (typeof fn === "function") fn(this); },
                    };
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
