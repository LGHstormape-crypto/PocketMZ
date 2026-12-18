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
