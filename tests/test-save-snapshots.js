#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const memguard = require(path.join(REPO, 'beta', 'pmzrt', 'memguard.js'));
const webcompat = require(path.join(REPO, 'beta', 'pmzrt', 'webcompat.js'));

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmrf(p) {
  if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
}

function testAtomicAndStorage() {
  const dir = makeTmpDir('pmz-save-test-');
  try {
    const f1 = path.join(dir, 'file1.rpgsave');
    memguard.atomicWriteFileSync(fs, f1, 'SAVE_DATA_V1', 'utf8');
    assert.strictEqual(fs.readFileSync(f1, 'utf8'), 'SAVE_DATA_V1');

    assert.throws(() => {
      memguard.atomicWriteFileSync(fs, f1, '', 'utf8');
    }, /refused to overwrite non-empty file/);
    assert.strictEqual(fs.readFileSync(f1, 'utf8'), 'SAVE_DATA_V1');

    const lsFile = path.join(dir, 'pmz_localstorage.json');
    const st = webcompat.createPersistentStorage(lsFile, { debounceMs: 50 });
    st.setItem('cg_unlocked', '1');
    assert.strictEqual(st.flush(), true);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(lsFile, 'utf8')), { cg_unlocked: '1' });

    // Refuse overwriting non-empty localStorage with {} unless clear() was called
    const st2 = webcompat.createPersistentStorage(lsFile, { debounceMs: 50 });
    // Simulate external non-empty file while store is empty
    const lsFile2 = path.join(dir, 'pmz_localstorage2.json');
    fs.writeFileSync(lsFile2, '{"k":"v"}', 'utf8');
    const stEmpty = webcompat.createPersistentStorage(path.join(dir, 'nonexist.json'));
    // Test explicit clear vs non-clear guard on same file:
    st2.removeItem('cg_unlocked');
    assert.strictEqual(st2.flush(), false, 'should refuse accidental empty overwrite without clear()');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(lsFile, 'utf8')), { cg_unlocked: '1' });

    st2.clear();
    assert.strictEqual(st2.flush(), true, 'explicit clear() should be allowed to flush {}');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(lsFile, 'utf8')), {});

    // Write failure must preserve dirty=true so next flush retries
    const origOpen = fs.openSync;
    st2.setItem('retry_key', 'ok');
    fs.openSync = () => { throw new Error('EIO simulated'); };
    let failedRes;
    try {
      failedRes = st2.flush();
    } finally {
      fs.openSync = origOpen;
    }
    assert.strictEqual(failedRes, false);
    assert.strictEqual(st2.flush(), true, 'dirty flag preserved after failure, retry succeeds');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(lsFile, 'utf8')), { retry_key: 'ok' });

    // reload() syncs external disk changes and clears dirty
    fs.writeFileSync(lsFile, JSON.stringify({ from_snapshot: '42' }), 'utf8');
    assert.strictEqual(st2.reload(), true);
    assert.strictEqual(st2.getItem('from_snapshot'), '42');
    assert.strictEqual(st2.getItem('retry_key'), null);
  } finally {
    rmrf(dir);
  }
}

function testBetaSignalAndExitContract() {
  const pmzrun = fs.readFileSync(path.join(REPO, 'beta', 'pmzrun.js'), 'utf8');
  assert.ok(pmzrun.includes('(pendingSaves + activeSaveWrites) > 0'), 'requestQuit must wait on pendingSaves + activeSaveWrites');
  assert.ok(pmzrun.includes("proc.on('SIGTERM'"), 'PLAY mode must register SIGTERM handler');
  assert.ok(pmzrun.includes("proc.on('SIGINT'"), 'PLAY mode must register SIGINT handler');
  assert.ok(pmzrun.includes("requestQuit('signal:' + sig"), 'signal handler must route to requestQuit');
  const runSh = fs.readFileSync(path.join(REPO, 'beta', 'run-pmzrun.sh'), 'utf8');
  assert.ok(runSh.includes('for _i in 1 2 3; do'), 'watchdog SIGTERM grace period should be 3s');
}

function testRotationScriptLogic() {
  const dir = makeTmpDir('pmz-rot-test-');
  try {
    const bkDir = path.join(dir, 'save-backups');
    const saveDir = path.join(dir, 'save');
    fs.mkdirSync(bkDir, { recursive: true });
    fs.mkdirSync(saveDir, { recursive: true });

    // Empty/0-byte/tmp saveDir must not match non-empty save check
    fs.writeFileSync(path.join(saveDir, 'file1.rpgsave'), '');
    fs.writeFileSync(path.join(saveDir, 'file2.rpgsave.pmz.tmp'), 'abc');
    const hasNonEmpty = fs.readdirSync(saveDir).some(f => !f.endsWith('.tmp') && !f.endsWith('.pmz.tmp') && fs.statSync(path.join(saveDir, f)).size > 0);
    assert.strictEqual(hasNonEmpty, false);

    // 8 auto dirs
    for (let i = 1; i <= 8; i++) {
      const d = path.join(bkDir, `2026120${i}-010000`);
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, 'file1.rpgsave'), 'x');
    }
    // Lock oldest auto (20261201-010000) via snapshot.json
    fs.writeFileSync(path.join(bkDir, '20261201-010000', 'snapshot.json'), JSON.stringify({ version: 1, type: 'auto', locked: true }));

    // 2 manual dirs
    for (const name of ['20261201-020000-manual', '20261202-020000-manual']) {
      fs.mkdirSync(path.join(bkDir, name));
    }

    // 4 pre-cheat dirs (oldest locked, 3 unlocked -> actually 4 unlocked? Prompt: 4 pre-cheat incl 1 locked)
    fs.mkdirSync(path.join(bkDir, '20261201-030000-pre-cheat'));
    fs.writeFileSync(path.join(bkDir, '20261201-030000-pre-cheat', 'snapshot.json'), JSON.stringify({ version: 1, type: 'pre-cheat', locked: true }));
    for (const name of ['20261202-030000-pre-cheat', '20261203-030000-pre-cheat', '20261204-030000-pre-cheat', '20261205-030000-pre-cheat']) {
      const d = path.join(bkDir, name);
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, 'snapshot.json'), JSON.stringify({ version: 1, type: 'pre-cheat', locked: false }));
    }

    // Extract the rotation python block from pocketmz-run.sh and execute it
    const shSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-run.sh'), 'utf8');
    const m = /python3 - "\$BKDIR(?:_AUTO)?" <<'PY'[^\n]*\r?\n(import json, os, re, shutil, sys[\s\S]*?)\r?\nPY/.exec(shSrc);
    assert.ok(m, 'rotation python block not found in pocketmz-run.sh');
    execFileSync(process.env.PYTHON || 'python3', ['-c', m[1], bkDir], { stdio: 'inherit' });

    const remaining = fs.readdirSync(bkDir).sort();
    // Locked oldest auto must survive + 5 newest unlocked auto (04,05,06,07,08)
    assert.ok(remaining.includes('20261201-010000'), 'locked auto must survive');
    assert.ok(!remaining.includes('20261202-010000'), 'old unlocked auto should be rotated out');
    assert.ok(!remaining.includes('20261203-010000'), 'old unlocked auto should be rotated out');
    for (let i = 4; i <= 8; i++) assert.ok(remaining.includes(`2026120${i}-010000`), `auto 0${i} kept`);
    // Both manuals must survive
    assert.ok(remaining.includes('20261201-020000-manual'));
    assert.ok(remaining.includes('20261202-020000-manual'));
    // Locked pre-cheat + 3 newest unlocked pre-cheat survive; 20261202-030000-pre-cheat rotated
    assert.ok(remaining.includes('20261201-030000-pre-cheat'), 'locked pre-cheat must survive');
    assert.ok(!remaining.includes('20261202-030000-pre-cheat'), '4th oldest unlocked pre-cheat rotated out');
    assert.ok(remaining.includes('20261203-030000-pre-cheat'));
    assert.ok(remaining.includes('20261204-030000-pre-cheat'));
    assert.ok(remaining.includes('20261205-030000-pre-cheat'));
  } finally {
    rmrf(dir);
  }
}

function createMenuSandbox(opts) {
  const listeners = { keydown: [], keyup: [], blur: [] };
  function makeEl(tag) {
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      className: '',
      id: '',
      textContent: '',
      hidden: false,
      style: {},
      dataset: {},
      children: [],
      get firstChild() { return this.children[0]; },
      appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
      addEventListener(ev, fn) { if (ev === 'click') this.onclick = fn; },
      querySelector() { return null; },
      closest() { return null; },
    };
    return el;
  }
  const head = makeEl('head');
  const body = makeEl('body');
  const doc = {
    head,
    body,
    createElement: makeEl,
    getElementById: () => null,
  };
  let reloaded = 0;
  let globalLoads = 0;
  let globalResetBeforeLoad = false;
  const isMZ = !!opts.isMZ;
  const win = {
    Utils: { RPGMAKER_NAME: isMZ ? 'MZ' : 'MV' },
    ConfigManager: { gkdFrameRate: 60 },
    Graphics: { boxWidth: 816, boxHeight: 624 },
    Input: { clear() {} },
    Scene_Title: function Scene_Title() {},
    SceneManager: { _scene: null, goto() {}, isSceneChanging: () => false },
    StorageManager: isMZ
      ? { fileDirectoryPath: () => opts.saveDir }
      : { localFileDirectoryPath: () => opts.saveDir },
    DataManager: {
      _globalInfo: [{ old: true }],
      loadGlobalInfo() {
        if (!isMZ && this._globalInfo === null) globalResetBeforeLoad = true;
        globalLoads++;
        this._globalInfo = [{ restored: true }];
        return this._globalInfo;
      },
    },
    localStorage: {
      reload() { reloaded++; },
    },
    require: m => {
      if (m === 'fs') return fs;
      if (m === 'path') return path;
      if (m === 'net') return null;
      return require(m);
    },
    process: {
      env: { POCKETMZ_UI_LANG: 'zh', POCKETMZ_BACKUP_DIR: opts.bkDir },
      mainModule: { filename: path.join(opts.appDir, 'index.html') },
    },
    nw: { __dirname: opts.appDir, App: { quit() {} } },
    navigator: { language: 'zh-CN' },
    document: doc,
    addEventListener(ev, fn) { if (listeners[ev]) listeners[ev].push(fn); },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
  };
  win.window = win;
  win.globalThis = win;
  const code = fs.readFileSync(path.join(REPO, 'patches', 'PocketMZ_Menu.js'), 'utf8');
  vm.runInNewContext(code, win, { filename: 'PocketMZ_Menu.js' });
  const sendKey = k => {
    for (const fn of listeners.keydown) {
      fn({ key: k, type: 'keydown', preventDefault() {}, stopImmediatePropagation() {} });
    }
  };
  const collectTexts = el => {
    const out = [];
    if (el.textContent) out.push(el.textContent);
    for (const c of el.children || []) out.push(...collectTexts(c));
    return out;
  };
  return {
    win,
    body,
    sendKey,
    collectTexts,
    stats: () => ({ reloaded, globalLoads, globalResetBeforeLoad }),
  };
}

function testSnapshotManagerAndRestore() {
  for (const isMZ of [false, true]) {
    const dir = makeTmpDir(isMZ ? 'pmz-snap-mz-' : 'pmz-snap-mv-');
    try {
      const appDir = path.join(dir, 'app');
      const saveDir = path.join(dir, 'save');
      const bkDir = path.join(dir, 'save-backups');
      fs.mkdirSync(path.join(saveDir, 'sub'), { recursive: true });
      fs.mkdirSync(bkDir, { recursive: true });
      fs.mkdirSync(appDir, { recursive: true });

      const ext = isMZ ? 'rmmzsave' : 'rpgsave';
      fs.writeFileSync(path.join(saveDir, `file1.${ext}`), 'SAVE_MAIN_1');
      fs.writeFileSync(path.join(saveDir, `global.${ext}`), 'GLOBAL_1');
      fs.writeFileSync(path.join(saveDir, 'sub', 'plugin.dat'), 'PLUGIN_SUB');
      fs.writeFileSync(path.join(saveDir, 'stale.tmp'), 'TEMP_IGNORE');

      // Pre-populate 11 old auto backups to verify >7 pagination
      for (let i = 1; i <= 11; i++) {
        const d = path.join(bkDir, `202612${String(i).padStart(2, '0')}-010000`);
        fs.mkdirSync(d);
        fs.writeFileSync(path.join(d, `file1.${ext}`), 'OLD_' + i);
      }
      // Also create 1 empty/corrupt backup dir
      const emptyBk = path.join(bkDir, '20261200-000000');
      fs.mkdirSync(emptyBk);
      fs.writeFileSync(path.join(emptyBk, 'snapshot.json'), JSON.stringify({ version: 1, type: 'auto', locked: false }));

      const sb = createMenuSandbox({ isMZ, appDir, saveDir, bkDir });
      sb.win.PMZ_MENU.show();
      // Navigate to backups item in main menu
      const mainTexts = sb.collectTexts(sb.body);
      assert.ok(mainTexts.some(t => t.includes('存档快照管理')), 'main menu should show 存档快照管理');
      const findRows = el => {
        const out = [];
        if (String(el.className || '').split(/\s+/).includes('row')) out.push(el);
        for (const c of el.children || []) out.push(...findRows(c));
        return out;
      };
      const rows = findRows(sb.body);
      const bkIdx = rows.findIndex(r => sb.collectTexts(r).join(' ').includes('存档快照管理'));
      assert.ok(bkIdx >= 0);
      for (let i = 0; i < bkIdx; i++) sb.sendKey('ArrowDown');
      sb.sendKey('Enter');

      // Verify pagination (>7 items) and zero emoji
      let allTexts = sb.collectTexts(sb.body).join('\n');
      assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(allTexts), 'UI must not contain Unicode Emoji');
      assert.ok(allTexts.includes('立即创建手动快照'));
      assert.ok(allTexts.includes('1/2'), '11 backups should paginate into 2 pages');

      // Row 0 is Create Manual Snapshot -> press Enter
      sb.sendKey('Enter');
      const bksAfterCreate = fs.readdirSync(bkDir).filter(n => n.endsWith('-manual'));
      assert.strictEqual(bksAfterCreate.length, 1, 'manual snapshot created');
      const manualDir = path.join(bkDir, bksAfterCreate[0]);
      assert.ok(fs.existsSync(path.join(manualDir, 'sub', 'plugin.dat')), 'subdirectory plugin save preserved');
      assert.ok(!fs.existsSync(path.join(manualDir, 'stale.tmp')), 'temp file skipped');
      const meta = JSON.parse(fs.readFileSync(path.join(manualDir, 'snapshot.json'), 'utf8'));
      assert.strictEqual(meta.type, 'manual');
      assert.strictEqual(meta.locked, true);

      // Mutate saveDir & add extra file, then restore the manual snapshot
      fs.writeFileSync(path.join(saveDir, `file1.${ext}`), 'CORRUPTED_LATER');
      fs.writeFileSync(path.join(saveDir, 'extra_later.sav'), 'SHOULD_BE_PRUNED');

      // Currently on page 0, bsel is on first backup row (index 2 because Create + Page) -> press Enter to enter backupDetail
      sb.sendKey('Enter');
      let detailTexts = sb.collectTexts(sb.body).join('\n');
      assert.ok(detailTexts.includes('恢复此快照'));
      assert.ok(detailTexts.includes('解锁'));

      // Locked snapshot must refuse delete (index 2 in detail)
      sb.sendKey('ArrowDown');
      sb.sendKey('ArrowDown');
      sb.sendKey('Enter');
      detailTexts = sb.collectTexts(sb.body).join('\n');
      assert.ok(detailTexts.includes('恢复此快照'), 'still on detail page because locked snapshot cannot be deleted');

      // Select Restore (index 0)
      sb.sendKey('ArrowDown');
      sb.sendKey('Enter');
      // On askRestore -> ArrowDown to Yes, Enter
      sb.sendKey('ArrowDown');
      sb.sendKey('Enter');

      // Verify restore results
      assert.strictEqual(fs.readFileSync(path.join(saveDir, `file1.${ext}`), 'utf8'), 'SAVE_MAIN_1');
      assert.strictEqual(fs.readFileSync(path.join(saveDir, 'sub', 'plugin.dat'), 'utf8'), 'PLUGIN_SUB');
      assert.ok(!fs.existsSync(path.join(saveDir, 'snapshot.json')), 'snapshot.json must NEVER be copied into saveDir');
      assert.ok(!fs.existsSync(path.join(saveDir, 'extra_later.sav')), 'stale file not in snapshot should be pruned');
      const beforeRestore = fs.readdirSync(bkDir).filter(n => n.endsWith('-before-restore'));
      assert.strictEqual(beforeRestore.length, 1, 'before-restore snapshot created');
      assert.strictEqual(fs.readFileSync(path.join(bkDir, beforeRestore[0], `file1.${ext}`), 'utf8'), 'CORRUPTED_LATER');

      const st = sb.stats();
      assert.strictEqual(st.reloaded, 1, 'localStorage.reload() called on restore');
      assert.strictEqual(st.globalLoads, 1, 'DataManager.loadGlobalInfo() called on restore');
      if (!isMZ) assert.strictEqual(st.globalResetBeforeLoad, true, 'MV must reset _globalInfo=null before loadGlobalInfo()');
    } finally {
      rmrf(dir);
    }
  }
}

function testRestoreRollbackAndPreCheatRetry() {
  const dir = makeTmpDir('pmz-h1-test-');
  try {
    const appDir = path.join(dir, 'app');
    const saveDir = path.join(dir, 'save');
    const bkDir = path.join(dir, 'save-backups');
    fs.mkdirSync(saveDir, { recursive: true });
    fs.mkdirSync(bkDir, { recursive: true });
    fs.mkdirSync(appDir, { recursive: true });

    fs.writeFileSync(path.join(saveDir, 'file1.rmmzsave'), 'LIVE_GOOD');
    fs.writeFileSync(path.join(saveDir, 'global.rmmzsave'), 'LIVE_GLOBAL');

    const oldSnap = path.join(bkDir, '20261201-010000-manual');
    fs.mkdirSync(oldSnap, { recursive: true });
    fs.writeFileSync(path.join(oldSnap, 'file1.rmmzsave'), 'SNAP_OLD_1');
    fs.writeFileSync(path.join(oldSnap, 'file2.rmmzsave'), 'SNAP_OLD_2');

    // 1. Simulate EIO mid-way during staging file2.rmmzsave.restore.tmp
    const origOpen = fs.openSync;
    const origRename = fs.renameSync;
    const sb = createMenuSandbox({ isMZ: true, appDir, saveDir, bkDir });
    const srcMenu = fs.readFileSync(path.join(REPO, 'patches', 'src', 'menu', '00-header.js'), 'utf8');
    assert.ok(srcMenu.includes('stageAndSwapSaveTree'), 'restoreBackup must use staged commit');
    assert.ok(srcMenu.includes('L.snapRollbackOk'), 'restoreBackup must surface automatic rollback message');
    assert.ok(srcMenu.includes('preCheatSnapDone = true;\n            notify(true);'), 'preCheatSnapDone must only be set after success');
    assert.ok(!/preCheatSnapDone\s*=\s*true;\s*\r?\n\s*const bkRoot/.test(srcMenu), 'preCheatSnapDone must not be set before copy');

    // Enter backups -> select manual snapshot -> restore with injected ENOSPC on 2nd file
    let injected = false;
    fs.openSync = function (p, flags, mode) {
      if (!injected && String(p).includes('file2.rmmzsave.restore.tmp')) {
        injected = true;
        const e = new Error('ENOSPC simulated');
        e.code = 'ENOSPC';
        throw e;
      }
      return origOpen.apply(fs, arguments);
    };
    try {
      sb.win.PMZ_MENU.show();
      const findRows = el => {
        const out = [];
        if (String(el.className || '').split(/\s+/).includes('row')) out.push(el);
        for (const c of el.children || []) out.push(...findRows(c));
        return out;
      };
      const rows = findRows(sb.body);
      const bkIdx = rows.findIndex(r => sb.collectTexts(r).join(' ').includes('存档快照管理'));
      for (let i = 0; i < bkIdx; i++) sb.sendKey('ArrowDown');
      sb.sendKey('Enter');
      // Row 0 is Create Manual, Row 1 is our manual snap
      sb.sendKey('ArrowDown');
      sb.sendKey('Enter');
      // Restore item 0 -> confirm Yes
      sb.sendKey('Enter');
      sb.sendKey('ArrowDown');
      sb.sendKey('Enter');
    } finally {
      fs.openSync = origOpen;
      fs.renameSync = origRename;
    }

    assert.strictEqual(injected, true, 'ENOSPC should have been injected during staging');
    assert.strictEqual(fs.readFileSync(path.join(saveDir, 'file1.rmmzsave'), 'utf8'), 'LIVE_GOOD', 'live save preserved/rolled back');
    assert.strictEqual(fs.readFileSync(path.join(saveDir, 'global.rmmzsave'), 'utf8'), 'LIVE_GLOBAL', 'live global preserved/rolled back');
    const leftovers = fs.readdirSync(saveDir).filter(n => n.endsWith('.restore.tmp'));
    assert.deepStrictEqual(leftovers, [], 'no leftover .restore.tmp files after rollback');
    const errText = sb.collectTexts(sb.body).join(' ');
    assert.ok(errText.includes('已自动回滚'), 'UI should report rollback, got: ' + errText);

    // 2. Verify pre-cheat snapshot failure leaves preCheatSnapDone=false so retry succeeds
    let preRes = [];
    sb.win.PMZ_CHEATS._onPreCheat = (p, ok) => preRes.push({ p, ok });
    const origCopy = fs.readFileSync;
    let failOnce = true;
    fs.readFileSync = function (p, enc) {
      if (failOnce && String(p).endsWith('file1.rmmzsave')) {
        failOnce = false;
        throw new Error('EIO pre-cheat');
      }
      return origCopy.apply(fs, arguments);
    };
    try {
      assert.strictEqual(sb.win.PMZ_CHEATS.triggerPreCheatSnapshot(), false, 'failed pre-cheat must return false');
      assert.strictEqual(sb.win.PMZ_CHEATS.isPreCheatDone(), false, 'preCheatSnapDone must stay false after failure');
    } finally {
      fs.readFileSync = origCopy;
    }
    assert.strictEqual(sb.win.PMZ_CHEATS.triggerPreCheatSnapshot(), true, 'retry must succeed after prior failure');
    assert.strictEqual(sb.win.PMZ_CHEATS.isPreCheatDone(), true, 'preCheatSnapDone must become true after success');
    assert.strictEqual(preRes.length, 2);
    assert.strictEqual(preRes[0].ok, false);
    assert.strictEqual(preRes[1].ok, true);
    const preCheatDirs = fs.readdirSync(bkDir).filter(n => n.endsWith('-pre-cheat'));
    assert.strictEqual(preCheatDirs.length, 1, 'exactly 1 valid pre-cheat dir kept (partial cleaned)');
  } finally {
    rmrf(dir);
  }
}

function main() {
  testAtomicAndStorage();
  testBetaSignalAndExitContract();
  testRotationScriptLogic();
  testSnapshotManagerAndRestore();
  testRestoreRollbackAndPreCheatRetry();
  console.log('[test-save-snapshots] all tests OK');
}

main();
