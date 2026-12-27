    // Crash-safe atomic save writes & in-memory self-healing for empty/corrupt global save index.
    const atomicWriteSave = (filePath, data, encoding) => {
        if (!fs || !path) return false;
        const expectedNonEmpty = data !== null && data !== undefined &&
            ((typeof data === "string" && data.length > 0) || (typeof Buffer !== "undefined" && Buffer.isBuffer(data) && data.length > 0));
        if (typeof writeFileAtomic === "function") {
            const payload = (typeof Buffer !== "undefined" && Buffer.isBuffer(data)) ? data
                : (typeof Buffer !== "undefined" ? Buffer.from(String(data === null || data === undefined ? "" : data), encoding || "utf8") : String(data === null || data === undefined ? "" : data));
            writeFileAtomic(filePath, payload, false);
            if (expectedNonEmpty && typeof fs.statSync === "function") {
                const st = fs.statSync(filePath);
                if (!st || st.size === 0) {
                    throw new Error("PMZ_SAVE_GUARD: post-write verification failed (0-byte save): " + filePath);
                }
            }
            return true;
        }
        if (!expectedNonEmpty) {
            let hasNonEmpty = false;
            try {
                if (fs.existsSync(filePath) && fs.statSync(filePath).size > 0) hasNonEmpty = true;
            } catch (e) {}
            if (hasNonEmpty) {
                throw new Error("PMZ_SAVE_GUARD: refused to overwrite non-empty save with empty data: " + filePath);
            }
        }
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const tmp = filePath + ".pmz.tmp";
        let fd = null;
        try {
            if (typeof fs.openSync === "function" && typeof fs.writeSync === "function" && typeof fs.closeSync === "function") {
                const buf = (typeof Buffer !== "undefined" && Buffer.isBuffer(data)) ? data
                    : (typeof Buffer !== "undefined" ? Buffer.from(String(data), encoding || "utf8") : String(data));
                fd = fs.openSync(tmp, "w");
                if (typeof Buffer !== "undefined" && Buffer.isBuffer(buf)) {
                    let off = 0;
                    while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off);
                } else {
                    fs.writeSync(fd, buf);
                }
                if (typeof fs.fsyncSync === "function") fs.fsyncSync(fd);
                fs.closeSync(fd);
                fd = null;
            } else {
                fs.writeFileSync(tmp, data, encoding || "utf8");
            }
            fs.renameSync(tmp, filePath);
            if (typeof fsyncDirSafe === "function") {
                fsyncDirSafe(dir);
            } else if (typeof fs.openSync === "function" && typeof fs.fsyncSync === "function" && typeof fs.closeSync === "function") {
                let dfd = null;
                try {
                    dfd = fs.openSync(dir, "r");
                    fs.fsyncSync(dfd);
                } catch (_) {
                } finally {
                    if (dfd !== null) { try { fs.closeSync(dfd); } catch (_) {} }
                }
            }
            if (expectedNonEmpty && typeof fs.statSync === "function") {
                const st = fs.statSync(filePath);
                if (!st || st.size === 0) {
                    throw new Error("PMZ_SAVE_GUARD: post-write verification failed (0-byte save): " + filePath);
                }
            }
            return true;
        } catch (err) {
            if (fd !== null) { try { fs.closeSync(fd); } catch (e) {} }
            try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) {}
            throw err;
        }
    };

    const healOrphanedMzBackups = () => {
        if (!fs || !path) return 0;
        const dir = saveDir();
        if (!dir || !fs.existsSync(dir)) return 0;
        let entries;
        try { entries = fs.readdirSync(dir); } catch (_) { return 0; }
        let healed = 0;
        for (const fn of entries) {
            const m = /^(.+\.rmmzsave)_$/i.exec(fn);
            if (!m) continue;
            const bakPath = path.join(dir, fn);
            const livePath = path.join(dir, m[1]);
            try {
                const bakSt = fs.statSync(bakPath);
                if (!bakSt || !bakSt.isFile() || !(bakSt.size > 0)) continue;
                let liveOk = false;
                if (fs.existsSync(livePath)) {
                    const liveSt = fs.statSync(livePath);
                    if (liveSt && liveSt.isFile() && liveSt.size > 0) liveOk = true;
                }
                if (!liveOk) {
                    fs.renameSync(bakPath, livePath);
                    fsyncDirSafe(dir);
                    healed++;
                }
            } catch (_) {}
        }
        return healed;
    };
    if (IS_MZ) healOrphanedMzBackups();

    if (fs && path && window.StorageManager) {
        const S = StorageManager;
        if (!IS_MZ) {
            if (typeof S.saveToLocalFile === "function" && !S.saveToLocalFile._pmzAtomic && typeof S.localFilePath === "function") {
                const _origSaveLocal = S.saveToLocalFile;
                S.saveToLocalFile = function(savefileId, json) {
                    if (typeof S.isLocalMode === "function" && !S.isLocalMode()) {
                        return _origSaveLocal.apply(this, arguments);
                    }
                    if (!window.LZString || typeof LZString.compressToBase64 !== "function") {
                        return _origSaveLocal.apply(this, arguments);
                    }
                    const compressed = LZString.compressToBase64(json);
                    return atomicWriteSave(this.localFilePath(savefileId), compressed, "utf8");
                };
                S.saveToLocalFile._pmzAtomic = true;
            }
            const wrapMvBackupNoop = (name, retVal) => {
                const orig = S[name];
                if (typeof orig === "function" && orig._pmzSafe) return;
                S[name] = function() {
                    if (typeof S.isLocalMode === "function" && S.isLocalMode()) return retVal;
                    return typeof orig === "function" ? orig.apply(this, arguments) : retVal;
                };
                S[name]._pmzSafe = true;
            };
            wrapMvBackupNoop("backup", undefined);
            wrapMvBackupNoop("cleanBackup", undefined);
            wrapMvBackupNoop("restoreBackup", undefined);
            wrapMvBackupNoop("backupExists", false);
        }
        if (IS_MZ && typeof S.fsWriteFile === "function" && !S.fsWriteFile._pmzAtomic) {
            S.fsWriteFile = function(filePath, data) {
                return atomicWriteSave(filePath, data, "utf8");
            };
            S.fsWriteFile._pmzAtomic = true;
        }
        if (IS_MZ && typeof S.saveToLocalFile === "function" && !S.saveToLocalFile._pmzAtomic && typeof S.filePath === "function") {
            S.saveToLocalFile = function(saveName, zip) {
                const filePath = this.filePath(saveName);
                return new Promise((resolve, reject) => {
                    try {
                        atomicWriteSave(filePath, zip, "utf8");
                        resolve();
                    } catch (e) {
                        reject(e);
                    }
                });
            };
            S.saveToLocalFile._pmzAtomic = true;
        }
    }

    if (!IS_MZ && window.DataManager && typeof DataManager.saveGame === "function" &&
        typeof DataManager.saveGameWithoutRescue === "function" && !DataManager.saveGame._pmzSafe) {
        const _origSaveGame = DataManager.saveGame;
        DataManager.saveGame = function(savefileId) {
            if (window.StorageManager && typeof StorageManager.isLocalMode === "function" && StorageManager.isLocalMode()) {
                try {
                    return this.saveGameWithoutRescue(savefileId);
                } catch (e) {
                    console.error(e);
                    return false;
                }
            }
            return _origSaveGame.apply(this, arguments);
        };
        DataManager.saveGame._pmzSafe = true;
    }

    const formatPlaytime = frames => {
        const n = Number(frames);
        if (!Number.isFinite(n) || n < 0) return "00:00:00";
        const totalSec = Math.floor(n / 60);
        const hh = Math.floor(totalSec / 3600);
        const mm = Math.floor((totalSec % 3600) / 60);
        const ss = totalSec % 60;
        const p = v => String(v).padStart(2, "0");
        return p(hh) + ":" + p(mm) + ":" + p(ss);
    };
    const validateSaveFile = filePath => {
        if (!fs) return { ok: false, reason: "no-fs" };
        let raw;
        try {
            raw = fs.readFileSync(filePath, "utf8");
        } catch (e) {
            return { ok: false, reason: "read-error" };
        }
        if (!raw || raw.length === 0) return { ok: false, reason: "empty" };
        let text = null;
        try {
            if (!IS_MZ) {
                if (window.LZString && typeof window.LZString.decompressFromBase64 === "function") {
                    text = window.LZString.decompressFromBase64(raw);
                } else {
                    text = raw;
                }
            } else {
                if (window.pako && typeof window.pako.inflate === "function") {
                    text = window.pako.inflate(raw, { to: "string" });
                } else {
                    const zlib = window.require ? require("zlib") : (typeof require === "function" ? require("zlib") : null);
                    if (zlib && typeof zlib.inflateSync === "function") {
                        text = zlib.inflateSync(Buffer.from(raw, "latin1")).toString("utf8");
                    }
                }
            }
        } catch (e) {
            return { ok: false, reason: "corrupt" };
        }
        if (!text || typeof text !== "string" || text.length === 0) {
            return { ok: false, reason: "corrupt" };
        }
        let obj;
        try {
            obj = JSON.parse(text);
        } catch (e) {
            return { ok: false, reason: "corrupt" };
        }
        if (!obj || typeof obj !== "object" || Array.isArray(obj) || !obj.system || !obj.party || !obj.player) {
            return { ok: false, reason: "invalid-structure" };
        }
        return { ok: true, data: obj, playtime: formatPlaytime(obj.system._framesOnSave) };
    };

    const isEmptyGlobalInfo = info => !Array.isArray(info) || info.every(x => !x);
    const rebuildGlobalInfoFromDisk = globalId => {
        if (!fs || !path) return null;
        const dir = saveDir();
        if (!dir || !fs.existsSync(dir)) return null;
        let entries;
        try { entries = fs.readdirSync(dir); } catch (e) { return null; }
        const re = IS_MZ ? /^file(\d+)\.rmmzsave$/i : /^file(\d+)\.rpgsave$/i;
        const out = [null];
        let count = 0;
        const minId = IS_MZ ? 0 : 1;
        const title = (window.$dataSystem && $dataSystem.gameTitle) ? String($dataSystem.gameTitle) : "";
        const gid = globalId !== undefined ? globalId : (window.DataManager ? DataManager._globalId : "RPGMV");
        for (const fn of entries) {
            const m = re.exec(fn);
            if (!m) continue;
            const id = parseInt(m[1], 10);
            if (!isFinite(id) || id < minId) continue;
            const full = path.join(dir, fn);
            let st;
            try { st = fs.statSync(full); } catch (e) { continue; }
            if (!st || !st.isFile() || !(st.size > 0)) continue;
            const check = validateSaveFile(full);
            if (!check.ok) continue;
            const ts = st.mtimeMs ? Math.floor(st.mtimeMs) : (st.mtime && st.mtime.getTime ? st.mtime.getTime() : 0);
            out[id] = {
                globalId: gid,
                title,
                characters: [],
                faces: [],
                playtime: check.playtime || "00:00:00",
                timestamp: ts,
            };
            count++;
        }
        return count > 0 ? out : null;
    };

    if (window.DataManager && typeof DataManager.extractSaveContents === "function" && !DataManager.extractSaveContents._pmzGuard) {
        const _extractSaveContents = DataManager.extractSaveContents;
        DataManager.extractSaveContents = function(contents) {
            if (!contents || typeof contents !== "object" || !contents.system || !contents.party ||
                !contents.player || !contents.switches || !contents.variables) {
                throw new Error("PMZ_SAVE_GUARD: save file is corrupt or cross-linked");
            }
            return _extractSaveContents.apply(this, arguments);
        };
        DataManager.extractSaveContents._pmzGuard = true;
    }

    if (window.DataManager && typeof DataManager.loadGlobalInfo === "function") {
        const _loadGlobalInfo = DataManager.loadGlobalInfo;
        if (IS_MZ) {
            DataManager.loadGlobalInfo = function() {
                const self = this;
                let r;
                try { r = _loadGlobalInfo.apply(this, arguments); } catch (e) { r = Promise.reject(e); }
                if (r && typeof r.then === "function") {
                    return r.then(val => {
                        if (isEmptyGlobalInfo(self._globalInfo)) {
                            const healed = rebuildGlobalInfoFromDisk(self._globalId);
                            if (healed) { self._globalInfo = healed; return healed; }
                        }
                        return val;
                    }, () => {
                        if (isEmptyGlobalInfo(self._globalInfo)) {
                            const healed = rebuildGlobalInfoFromDisk(self._globalId);
                            if (healed) { self._globalInfo = healed; return healed; }
                        }
                        self._globalInfo = self._globalInfo || [];
                        return self._globalInfo;
                    });
                }
                if (isEmptyGlobalInfo(this._globalInfo)) {
                    const healed = rebuildGlobalInfoFromDisk(this._globalId);
                    if (healed) this._globalInfo = healed;
                }
                return r;
            };
        } else {
            DataManager.loadGlobalInfo = function() {
                let info = null;
                try { info = _loadGlobalInfo.apply(this, arguments); } catch (e) { info = null; }
                if (isEmptyGlobalInfo(info)) {
                    const healed = rebuildGlobalInfoFromDisk(this._globalId);
                    if (healed) {
                        this._globalInfo = healed;
                        return healed;
                    }
                }
                return info;
            };
        }
    }

    window.PMZ_SAVE_GUARD = { atomicWriteSave, rebuildGlobalInfoFromDisk, validateSaveFile, healOrphanedMzBackups };
