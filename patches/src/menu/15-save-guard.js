    // Crash-safe atomic save writes & in-memory self-healing for empty/corrupt global save index.
    const atomicWriteSave = (filePath, data, encoding) => {
        if (!fs || !path) return false;
        if (data === null || data === undefined || (typeof data === "string" && data.length === 0) ||
                (typeof Buffer !== "undefined" && Buffer.isBuffer(data) && data.length === 0)) {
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
            if (typeof fs.openSync === "function" && typeof fs.fsyncSync === "function" && typeof fs.closeSync === "function") {
                let dfd = null;
                try {
                    dfd = fs.openSync(dir, "r");
                    fs.fsyncSync(dfd);
                } catch (_) {
                } finally {
                    if (dfd !== null) { try { fs.closeSync(dfd); } catch (_) {} }
                }
            }
            const expectedNonEmpty = data !== null && data !== undefined &&
                ((typeof data === "string" && data.length > 0) || (typeof Buffer !== "undefined" && Buffer.isBuffer(data) && data.length > 0));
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

    if (fs && path && window.StorageManager) {
        const S = StorageManager;
        if (!IS_MZ && typeof S.saveToLocalFile === "function" && !S.saveToLocalFile._pmzAtomic && typeof S.localFilePath === "function") {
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
        if (IS_MZ && typeof S.fsWriteFile === "function" && !S.fsWriteFile._pmzAtomic) {
            S.fsWriteFile = function(filePath, data) {
                return atomicWriteSave(filePath, data, "utf8");
            };
            S.fsWriteFile._pmzAtomic = true;
        }
    }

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
            let st;
            try { st = fs.statSync(path.join(dir, fn)); } catch (e) { continue; }
            if (!st || !st.isFile() || !(st.size > 0)) continue;
            const ts = st.mtimeMs ? Math.floor(st.mtimeMs) : (st.mtime && st.mtime.getTime ? st.mtime.getTime() : 0);
            out[id] = {
                globalId: gid,
                title,
                characters: [],
                faces: [],
                playtime: "00:00:00",
                timestamp: ts,
            };
            count++;
        }
        return count > 0 ? out : null;
    };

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

    window.PMZ_SAVE_GUARD = { atomicWriteSave, rebuildGlobalInfoFromDisk };
