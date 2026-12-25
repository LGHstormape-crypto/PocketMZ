#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const REPO = path.resolve(__dirname, '..');
const MENU_SRC = fs.readFileSync(path.join(REPO, 'patches', 'PocketMZ_Menu.js'), 'utf8');
const memguard = require(path.join(REPO, 'beta', 'pmzrt', 'memguard.js'));

function makeEl(tag) {
    return {
        tagName: String(tag || 'div').toUpperCase(),
        style: { cssText: '' },
        children: [],
        appendChild(c) { this.children.push(c); return c; },
        get firstChild() { return this.children[0]; },
        addEventListener() {},
        remove() {},
    };
}

function createSaveSandbox(opts) {
    const isMZ = !!(opts && opts.isMZ);
    const tmpApp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-save-guard-'));
    const saveDir = path.join(tmpApp, isMZ ? 'save' : 'www/save') + path.sep;
    fs.mkdirSync(saveDir, { recursive: true });

    const fsHooks = opts && opts.fsHooks ? opts.fsHooks : {};
    const wrappedFs = Object.assign({}, fs, fsHooks);

    const zlib = require('zlib');
    const StorageManager = isMZ ? {
        isLocalMode: () => true,
        fileDirectoryPath: () => saveDir,
        filePath: name => path.join(saveDir, name + '.rmmzsave'),
        fsWriteFile: (p, d) => wrappedFs.writeFileSync(p, d, 'utf8'),
        saveToLocalFile: (name, zip) => Promise.resolve(wrappedFs.writeFileSync(path.join(saveDir, name + '.rmmzsave'), zip, 'utf8')),
    } : {
        isLocalMode: () => true,
        localFileDirectoryPath: () => saveDir,
        localFilePath: id => path.join(saveDir, id === 0 ? 'config.rpgsave' : id < 0 ? 'global.rpgsave' : `file${id}.rpgsave`),
        saveToLocalFile: (id, json) => wrappedFs.writeFileSync(StorageManager.localFilePath(id), 'RAW:' + json, 'utf8'),
        backup: () => { throw new Error('native MV backup must be neutralized'); },
        restoreBackup: () => { throw new Error('native MV restoreBackup must be neutralized'); },
        cleanBackup: () => { throw new Error('native MV cleanBackup must be neutralized'); },
        backupExists: () => true,
        remove: id => { wrappedFs.unlinkSync(StorageManager.localFilePath(id)); },
    };

    const DataManager = {
        _globalId: isMZ ? 'RMZ_TEST' : 'RMV_TEST',
        _globalInfo: null,
        saveGameWithoutRescue(id) {
            StorageManager.saveToLocalFile(id, JSON.stringify({ system: { _framesOnSave: 60 }, party: {}, player: {} }));
            return true;
        },
        saveGame(id) {
            try {
                StorageManager.backup(id);
                return this.saveGameWithoutRescue(id);
            } catch (e) {
                StorageManager.remove(id);
                StorageManager.restoreBackup(id);
                return false;
            }
        },
        extractSaveContents(contents) {
            this._lastExtracted = contents;
        },
        loadGlobalInfo() {
            if (isMZ) {
                const gpath = path.join(saveDir, 'global.rmmzsave');
                if (!fs.existsSync(gpath) || fs.statSync(gpath).size === 0) {
                    return Promise.reject(new Error('empty global'));
                }
                this._globalInfo = JSON.parse(fs.readFileSync(gpath, 'utf8'));
                return Promise.resolve(this._globalInfo);
            }
            const gpath = path.join(saveDir, 'global.rpgsave');
            if (!fs.existsSync(gpath) || fs.statSync(gpath).size === 0) return [];
            return JSON.parse(fs.readFileSync(gpath, 'utf8'));
        },
    };

    function Scene_Title() {}
    Scene_Title.prototype.start = function() {};

    const sandbox = {
        console,
        Buffer,
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        process: {
            env: {
                POCKETMZ_APPDIR: tmpApp,
                POCKETMZ_SAVEDIR: saveDir,
                POCKETMZ_HANDHELD_HOTKEYS: '0',
                LANG: 'zh_CN.UTF-8',
            },
            exit() {},
        },
        require(id) {
            if (id === 'fs') return wrappedFs;
            if (id === 'path') return path;
            if (id === 'zlib') return zlib;
            return null;
        },
        navigator: { language: 'zh-CN' },
        document: { head: makeEl('head'), body: makeEl('body'), createElement: makeEl },
        ConfigManager: { gkdFrameRate: 60, save() {} },
        AudioManager: { _volume: 100 },
        Input: { clear() {} },
        LZString: {
            compressToBase64: s => 'LZ:' + s,
            decompressFromBase64: s => (typeof s === 'string' && s.startsWith('LZ:')) ? s.slice(3) : null,
        },
        $dataSystem: { gameTitle: 'TestGameTitle' },
        StorageManager,
        DataManager,
        Scene_Title,
        Utils: { RPGMAKER_NAME: isMZ ? 'MZ' : 'MV' },
        addEventListener() {},
        removeEventListener() {},
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(MENU_SRC, sandbox, { filename: 'PocketMZ_Menu.js' });

    return {
        sandbox,
        saveDir,
        cleanup: () => fs.rmSync(tmpApp, { recursive: true, force: true }),
    };
}

function testAtomicWriteMVAndRefuseEmpty() {
    const ops = [];
    const ctx = createSaveSandbox({
        isMZ: false,
        fsHooks: {
            openSync(p, flags) { ops.push(['open', path.basename(p)]); return fs.openSync(p, flags); },
            fsyncSync(fd) { ops.push(['fsync']); return fs.fsyncSync(fd); },
            renameSync(a, b) { ops.push(['rename', path.basename(a), path.basename(b)]); return fs.renameSync(a, b); },
        },
    });
    try {
        const { StorageManager } = ctx.sandbox;
        const target = StorageManager.localFilePath(1);
        StorageManager.saveToLocalFile(1, '{"hp":100}');
        assert.strictEqual(fs.readFileSync(target, 'utf8'), 'LZ:{"hp":100}');
        assert.ok(!fs.existsSync(target + '.pmz.tmp'), '.pmz.tmp must not remain after atomic write');
        assert.deepStrictEqual(ops, [
            ['open', 'file1.rpgsave.pmz.tmp'],
            ['fsync'],
            ['rename', 'file1.rpgsave.pmz.tmp', 'file1.rpgsave'],
            ['open', 'save'],
            ['fsync'],
        ]);

        // Empty write must NOT truncate existing non-empty file
        assert.throws(() => ctx.sandbox.PMZ_SAVE_GUARD.atomicWriteSave(target, ''), /refused to overwrite/);
        assert.strictEqual(fs.readFileSync(target, 'utf8'), 'LZ:{"hp":100}');
    } finally {
        ctx.cleanup();
    }
}

function testAtomicWriteFailureCleansTmp() {
    const ctx = createSaveSandbox({
        isMZ: true,
        fsHooks: {
            renameSync() { throw new Error('simulated EIO on rename'); },
        },
    });
    try {
        const { StorageManager } = ctx.sandbox;
        const target = path.join(ctx.saveDir, 'file0.rmmzsave');
        fs.writeFileSync(target, 'ORIGINAL_GOOD_SAVE', 'utf8');

        assert.throws(() => StorageManager.fsWriteFile(target, 'NEW_SAVE_DATA'), /simulated EIO/);
        assert.strictEqual(fs.readFileSync(target, 'utf8'), 'ORIGINAL_GOOD_SAVE', 'original save must stay intact');
        assert.ok(!fs.existsSync(target + '.pmz.tmp'), 'failed write must clean .pmz.tmp');

        // Also verify memguard.atomicWriteFileSync directly
        assert.throws(() => memguard.atomicWriteFileSync(fs, target, ''), /refused to overwrite/);
        assert.strictEqual(fs.readFileSync(target, 'utf8'), 'ORIGINAL_GOOD_SAVE');
    } finally {
        ctx.cleanup();
    }
}

function testGlobalInfoHealMV() {
    const ctx = createSaveSandbox({ isMZ: false });
    try {
        const { DataManager, StorageManager } = ctx.sandbox;
        const validPayload = 'LZ:' + JSON.stringify({ system: { _framesOnSave: 3660 }, party: {}, player: {}, switches: {}, variables: {} });
        fs.writeFileSync(path.join(ctx.saveDir, 'global.rpgsave'), ''); // 0-byte corrupt global
        fs.writeFileSync(path.join(ctx.saveDir, 'config.rpgsave'), 'LZ:{"bgmVolume":80}'); // non-slot file
        fs.writeFileSync(path.join(ctx.saveDir, 'file1.rpgsave'), validPayload); // valid non-empty slot 1
        fs.writeFileSync(path.join(ctx.saveDir, 'file4.rpgsave'), 'CROSSLINKED_ZLIB_BINARY_GARBAGE'); // corrupt slot 4
        fs.writeFileSync(path.join(ctx.saveDir, 'file12.rpgsave'), ''); // 0-byte slot 12

        const healed = DataManager.loadGlobalInfo();
        assert.ok(Array.isArray(healed), 'healed globalInfo must be an array');
        assert.ok(healed[1], 'slot 1 must be recovered');
        assert.strictEqual(healed[1].globalId, 'RMV_TEST');
        assert.strictEqual(healed[1].title, 'TestGameTitle');
        assert.strictEqual(healed[1].playtime, '00:01:01', 'MV playtime must be extracted from _framesOnSave');
        assert.ok(healed[1].timestamp > 0);
        assert.strictEqual(healed[4], undefined, 'corrupt/cross-linked file4.rpgsave must be filtered out');
        assert.strictEqual(healed[12], undefined, '0-byte file12.rpgsave must be skipped');
        // Must NOT overwrite original 0-byte global.rpgsave on disk
        assert.strictEqual(fs.statSync(path.join(ctx.saveDir, 'global.rpgsave')).size, 0);

        // FS-1: MV backup helpers neutralized and failed saveGame must NOT unlink existing file1.rpgsave
        assert.strictEqual(StorageManager.backupExists(1), false);
        StorageManager.backup(1);
        StorageManager.restoreBackup(1);
        const origSave = DataManager.saveGameWithoutRescue;
        DataManager.saveGameWithoutRescue = () => { const e = new Error('ENOSPC'); e.code = 'ENOSPC'; throw e; };
        const ok = DataManager.saveGame(1);
        DataManager.saveGameWithoutRescue = origSave;
        assert.strictEqual(ok, false);
        assert.strictEqual(fs.readFileSync(path.join(ctx.saveDir, 'file1.rpgsave'), 'utf8'), validPayload, 'existing MV save must NOT be deleted on ENOSPC');

        // FS-7: extractSaveContents rejects non-save JSON
        assert.throws(() => DataManager.extractSaveContents({ notASave: true }), /corrupt or cross-linked/);
    } finally {
        ctx.cleanup();
    }
}

async function testGlobalInfoHealMZ() {
    const zlib = require('zlib');
    const ctx = createSaveSandbox({ isMZ: true });
    try {
        const { DataManager, StorageManager, PMZ_SAVE_GUARD } = ctx.sandbox;
        const mkMz = frames => zlib.deflateSync(Buffer.from(JSON.stringify({ system: { _framesOnSave: frames }, party: {}, player: {}, switches: {}, variables: {} }), 'utf8')).toString('latin1');
        const validMz = mkMz(7325 * 60);
        fs.writeFileSync(path.join(ctx.saveDir, 'global.rmmzsave'), '');
        fs.writeFileSync(path.join(ctx.saveDir, 'file2.rmmzsave'), validMz, 'utf8');
        fs.writeFileSync(path.join(ctx.saveDir, 'file3.rmmzsave'), 'NOT_ZLIB_CORRUPT', 'utf8');
        fs.writeFileSync(path.join(ctx.saveDir, 'file5.rmmzsave'), '');
        // FS-1: Orphaned file7.rmmzsave_ (left from power loss) must be healed to file7.rmmzsave
        fs.writeFileSync(path.join(ctx.saveDir, 'file7.rmmzsave_'), mkMz(120), 'utf8');
        const promoted = PMZ_SAVE_GUARD.healOrphanedMzBackups();
        assert.strictEqual(promoted, 1, 'orphaned file7.rmmzsave_ must be promoted');
        assert.ok(fs.existsSync(path.join(ctx.saveDir, 'file7.rmmzsave')));
        assert.ok(!fs.existsSync(path.join(ctx.saveDir, 'file7.rmmzsave_')));

        // FS-1: MZ saveToLocalFile must write atomically directly without creating file2.rmmzsave_
        await StorageManager.saveToLocalFile('file2', validMz);
        assert.ok(!fs.existsSync(path.join(ctx.saveDir, 'file2.rmmzsave_')), 'atomic saveToLocalFile must not create _ backup');

        const healed = await DataManager.loadGlobalInfo();
        assert.ok(Array.isArray(healed), 'MZ healed globalInfo must be an array');
        assert.ok(healed[2], 'MZ slot 2 must be recovered');
        assert.strictEqual(healed[2].globalId, 'RMZ_TEST');
        assert.strictEqual(healed[2].playtime, '02:02:05');
        assert.ok(healed[7], 'healed orphan slot 7 must be recovered');
        assert.strictEqual(healed[3], undefined, 'corrupt file3.rmmzsave must be skipped');
        assert.strictEqual(healed[5], undefined, '0-byte file5.rmmzsave must be skipped');
        assert.strictEqual(DataManager._globalInfo, healed);
    } finally {
        ctx.cleanup();
    }
}

(async function main() {
    testAtomicWriteMVAndRefuseEmpty();
    testAtomicWriteFailureCleansTmp();
    testGlobalInfoHealMV();
    await testGlobalInfoHealMZ();
    console.log('[test-save-guard] ALL PASS (MV/MZ atomic write + fsync + empty-refuse + globalInfo self-heal)');
})();
