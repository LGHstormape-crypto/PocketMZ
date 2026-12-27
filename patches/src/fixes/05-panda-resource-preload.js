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
