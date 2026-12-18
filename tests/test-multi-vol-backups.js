#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmrf(p) {
  if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
}

function findBash() {
  const candidates = [
    process.env.BASH,
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'bash',
  ].filter(Boolean);
  for (const b of candidates) {
    try {
      execFileSync(b, ['-c', 'echo ok'], { stdio: 'ignore' });
      return b;
    } catch (_) {}
  }
  return null;
}

function runVolDetect(bashExe, mountsText, statObj, gameId, saveDir) {
  const tmp = makeTmpDir('pmz-vol-env-');
  try {
    const mf = path.join(tmp, 'mounts');
    fs.writeFileSync(mf, mountsText, 'utf8');
    const envSh = path.join(REPO, 'scripts', 'pocketmz-env.sh').replace(/\\/g, '/');
    const out = execFileSync(bashExe, [
      '-c',
      `. "${envSh}" >/dev/null 2>&1; pmz_detect_storage_vols "$1" "$2"; printf 'HOST_SAVE=%s\\nSAVE_LBL=%s\\nSLOTS=%s\\nBINDS=%s\\n' "$POCKETMZ_HOST_SAVE_DIR" "$POCKETMZ_SAVE_VOL_LABEL" "$POCKETMZ_BACKUP_SLOTS" "$POCKETMZ_BACKUP_BINDS"`,
      '--',
      gameId,
      saveDir,
    ], {
      env: Object.assign({}, process.env, {
        MSYS_NO_PATHCONV: '1',
        PMZ_TEST_MOUNTS_FILE: mf,
        PMZ_TEST_STAT_JSON: JSON.stringify(statObj),
        POCKETMZ_DATA: tmp,
        POCKETMZ_ROMS: '/run/sd2/roms',
      }),
      encoding: 'utf8',
    });
    const res = {};
    for (const line of out.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx > 0) res[line.slice(0, idx)] = line.slice(idx + 1);
    }
    return res;
  } finally {
    rmrf(tmp);
  }
}

function testEnvStorageVolDetection() {
  const bashExe = findBash();
  if (!bashExe) {
    console.log('[test-multi-vol-backups] bash unavailable, skipping shell vol detect');
    return;
  }

  // 1. Single card -> no POCKETMZ_BACKUP_SLOTS / BINDS
  const singleMounts = [
    '/dev/root / squashfs ro 0 0',
    '/dev/mmcblk1p1 /boot vfat ro 0 0',
    '/dev/mmcblk1p4 /data exfat rw,noatime 0 0',
  ].join('\n');
  const rSingle = runVolDetect(bashExe, singleMounts, {
    '/data': { freeMB: 8000, writable: true },
  }, 'GameA', '/data/roms/savestates/rpgmz/GameA/save');
  assert.strictEqual(rSingle.HOST_SAVE, '/data/roms/savestates/rpgmz/GameA/save');
  assert.strictEqual(rSingle.SAVE_LBL, 'TF1 (/data)');
  assert.strictEqual(rSingle.SLOTS, '');
  assert.strictEqual(rSingle.BINDS, '');

  // 2. Dual physical cards (mmcblk1p4 vs mmcblk2p1) + ro/low-space filtering
  const dualMounts = [
    '/dev/root / squashfs ro 0 0',
    '/dev/mmcblk1p1 /boot vfat ro 0 0',
    '/dev/mmcblk1p4 /data exfat rw,noatime 0 0',
    '/dev/mmcblk2p1 /run/sd2 exfat rw,noatime 0 0',
    '/dev/sda1 /mnt/usb exfat ro,noatime 0 0',
    '/dev/sdb1 /mnt/mmc exfat rw,noatime 0 0',
  ].join('\n');
  const rDual = runVolDetect(bashExe, dualMounts, {
    '/data': { freeMB: 8089, writable: true },
    '/run/sd2': { freeMB: 9932, writable: true },
    '/mnt/usb': { freeMB: 5000, writable: true }, // ro in mounts -> filtered
    '/mnt/mmc': { freeMB: 20, writable: true },   // <50MB -> filtered
  }, 'GameA', '/run/sd2/roms/savestates/rpgmz/GameA/save');
  const slots = JSON.parse(rDual.SLOTS);
  assert.strictEqual(slots.length, 2, 'ro and <50MB volumes must be filtered out');
  const tf1 = slots.find(s => s.id === 'data');
  const tf2 = slots.find(s => s.id === 'sd2');
  assert.ok(tf1 && tf2);
  assert.strictEqual(tf1.isSameAsSave, false, 'mmcblk1 is physically separate from mmcblk2');
  assert.strictEqual(tf2.isSameAsSave, true, 'mmcblk2 matches save_dir');
  assert.strictEqual(tf1.mountPath, '/tmp/pmz-backup-vols/data');
  assert.ok(!tf1.mountPath.startsWith('/game/'), 'mountPath must never pollute /game/');

  // 3. Single card dual partitions (mmcblk1p4 vs mmcblk1p5) -> both isSameAsSave: true
  const dualPartMounts = [
    '/dev/mmcblk1p4 /data exfat rw,noatime 0 0',
    '/dev/mmcblk1p5 /roms2 exfat rw,noatime 0 0',
  ].join('\n');
  const rDualPart = runVolDetect(bashExe, dualPartMounts, {
    '/data': { freeMB: 4000, writable: true },
    '/roms2': { freeMB: 6000, writable: true },
  }, 'GameA', '/data/roms/savestates/rpgmz/GameA/save');
  const partSlots = JSON.parse(rDualPart.SLOTS);
  assert.strictEqual(partSlots.length, 2);
  assert.strictEqual(partSlots[0].isSameAsSave, true);
  assert.strictEqual(partSlots[1].isSameAsSave, true, 'same mmcblk1 parent device => isSameAsSave true');
}

function createMenuSandbox(opts) {
  const listeners = { keydown: [], keyup: [], blur: [] };
  function makeEl(tag) {
    return {
      tagName: String(tag || 'div').toUpperCase(),
      className: '',
      id: '',
      _tc: '',
      get textContent() { return this._tc; },
      set textContent(v) { this._tc = String(v == null ? '' : v); if (this._tc === '') this.children = []; },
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
  }
  const head = makeEl('head');
  const body = makeEl('body');
  let reloaded = 0;
  let globalLoads = 0;
  let globalResetBeforeLoad = false;
  const isMZ = !!opts.isMZ;
  const fsProxy = opts.fsProxy || fs;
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
    localStorage: { reload() { reloaded++; } },
    require: m => (m === 'fs' ? fsProxy : m === 'path' ? path : m === 'net' ? null : require(m)),
    process: {
      env: Object.assign({ POCKETMZ_UI_LANG: 'zh', POCKETMZ_BACKUP_DIR: opts.bkDir }, opts.extraEnv || {}),
      mainModule: { filename: path.join(opts.appDir, 'index.html') },
    },
    nw: { __dirname: opts.appDir, App: { quit() {} } },
    navigator: { language: 'zh-CN' },
    document: { head, body, createElement: makeEl, getElementById: () => null },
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
  const findRows = el => {
    const out = [];
    if (String(el.className || '').split(/\s+/).includes('row')) out.push(el);
    for (const c of el.children || []) out.push(...findRows(c));
    return out;
  };
  return { win, body, sendKey, collectTexts, findRows, stats: () => ({ reloaded, globalLoads, globalResetBeforeLoad }) };
}

function testMultiVolMenuWorkflow() {
  for (const isMZ of [false, true]) {
    const dir = makeTmpDir(isMZ ? 'pmz-mvol-mz-' : 'pmz-mvol-mv-');
    try {
      const appDir = path.join(dir, 'app');
      const saveDir = path.join(dir, 'tf2', 'save');
      const tf2Bk = path.join(dir, 'tf2', 'save-backups');
      const tf1Bk = path.join(dir, 'tf1', 'save-backups');
      fs.mkdirSync(appDir, { recursive: true });
      fs.mkdirSync(path.join(saveDir, 'sub'), { recursive: true });
      fs.mkdirSync(tf2Bk, { recursive: true });
      fs.mkdirSync(tf1Bk, { recursive: true });

      const ext = isMZ ? 'rmmzsave' : 'rpgsave';
      fs.writeFileSync(path.join(saveDir, `file1.${ext}`), 'SAVE_V1');
      fs.writeFileSync(path.join(saveDir, 'sub', 'extra.dat'), 'SUB_V1');

      // 1. Single-card mode: must hide switch card UI & show HOST_SAVE_DIR
      const sbSingle = createMenuSandbox({
        isMZ, appDir, saveDir, bkDir: tf2Bk,
        extraEnv: { POCKETMZ_HOST_SAVE_DIR: '/run/sd2/roms/savestates/rpgmz/G/save', POCKETMZ_SAVE_VOL_LABEL: 'TF2 (/run/sd2)' },
      });
      sbSingle.win.PMZ_MENU.show();
      const sRows = sbSingle.findRows(sbSingle.body);
      const bkIdx = sRows.findIndex(r => sbSingle.collectTexts(r).join(' ').includes('存档快照管理'));
      for (let i = 0; i < bkIdx; i++) sbSingle.sendKey('ArrowDown');
      sbSingle.sendKey('Enter');
      const singleTexts = sbSingle.collectTexts(sbSingle.body).join('\n');
      assert.ok(!singleTexts.includes('切换快照卡'), 'single card must hide switch card UI');
      assert.ok(singleTexts.includes('/run/sd2/roms/savestates/rpgmz/G/save'), 'single card must show host save path');

      // 2. Multi-card mode: default to "other" (TF1), create snapshot, cross-card copy to TF2, restore from TF1
      const slots = [
        { id: 'sd2', label: 'TF2 (/run/sd2)', hostPath: tf2Bk, mountPath: tf2Bk, freeMB: 9932, isSameAsSave: true },
        { id: 'data', label: 'TF1 (/data)', hostPath: tf1Bk, mountPath: tf1Bk, freeMB: 8089, isSameAsSave: false },
      ];
      // Track renameSync to guarantee tmp file is always in same directory as target (zero EXDEV)
      const fsProxy = new Proxy(fs, {
        get(t, k) {
          if (k === 'renameSync') {
            return (a, b) => {
              assert.strictEqual(path.dirname(a), path.dirname(b), 'atomic rename must stay on same volume/dir');
              return fs.renameSync(a, b);
            };
          }
          const v = t[k];
          return typeof v === 'function' ? v.bind(t) : v;
        },
      });
      const sb = createMenuSandbox({
        isMZ, appDir, saveDir, bkDir: tf2Bk, fsProxy,
        extraEnv: {
          POCKETMZ_HOST_SAVE_DIR: '/run/sd2/roms/savestates/rpgmz/G/save',
          POCKETMZ_SAVE_VOL_LABEL: 'TF2 (/run/sd2)',
          POCKETMZ_BACKUP_SLOTS: JSON.stringify(slots),
        },
      });
      sb.win.PMZ_MENU.show();
      const mRows = sb.findRows(sb.body);
      const mbkIdx = mRows.findIndex(r => sb.collectTexts(r).join(' ').includes('存档快照管理'));
      for (let i = 0; i < mbkIdx; i++) sb.sendKey('ArrowDown');
      sb.sendKey('Enter');

      let multiTexts = sb.collectTexts(sb.body).join('\n');
      assert.ok(multiTexts.includes('切换快照卡'), 'multi card must show switch card row');
      assert.ok(multiTexts.includes('TF1 (/data)'), 'default backupTarget=other must select TF1');
      assert.ok(multiTexts.includes('异卡互保'));
      assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(multiTexts), 'must have zero Unicode Emoji');
      assert.ok(sb.findRows(sb.body).length <= 10, 'must never exceed DS 10 visible rows');

      // Row 0 is _switchVol, Row 1 is _create -> create manual snapshot on TF1
      sb.sendKey('ArrowDown');
      sb.sendKey('Enter');
      const tf1Snaps = fs.readdirSync(tf1Bk).filter(n => n.endsWith('-manual'));
      assert.strictEqual(tf1Snaps.length, 1, 'manual snapshot created on TF1 (other card)');
      assert.strictEqual(fs.readdirSync(tf2Bk).filter(n => n.endsWith('-manual')).length, 0);

      // bsel automatically jumps to the new TF1 snapshot (Row 2) -> enter backupDetail
      sb.sendKey('Enter');
      const detTexts = sb.collectTexts(sb.body).join('\n');
      assert.ok(detTexts.includes('复制到其他卡 -> TF2 (/run/sd2)'), 'detail must show copy to TF2');

      // Row 3 is copy to TF2
      sb.sendKey('ArrowDown');
      sb.sendKey('ArrowDown');
      sb.sendKey('ArrowDown');
      sb.sendKey('Enter');
      const tf2Copied = fs.readdirSync(tf2Bk).filter(n => n.endsWith('-manual'));
      assert.strictEqual(tf2Copied.length, 1, 'snapshot copied to TF2');
      assert.ok(fs.existsSync(path.join(tf2Bk, tf2Copied[0], 'sub', 'extra.dat')), 'subdir preserved in cross-card copy');
      const copiedMeta = JSON.parse(fs.readFileSync(path.join(tf2Bk, tf2Copied[0], 'snapshot.json'), 'utf8'));
      assert.strictEqual(copiedMeta.locked, true, 'locked state preserved across copy');

      // Mutate live save, then restore from TF1 snapshot (index 0 in detail)
      fs.writeFileSync(path.join(saveDir, `file1.${ext}`), 'MUTATED');
      sb.sendKey('ArrowDown'); // wraps from 3 -> 0
      sb.sendKey('Enter'); // askRestore
      sb.sendKey('ArrowDown'); // Yes
      sb.sendKey('Enter'); // confirm
      assert.strictEqual(fs.readFileSync(path.join(saveDir, `file1.${ext}`), 'utf8'), 'SAVE_V1');
      assert.strictEqual(sb.stats().reloaded, 1);
      assert.strictEqual(sb.stats().globalLoads, 1);
      if (!isMZ) assert.strictEqual(sb.stats().globalResetBeforeLoad, true);
    } finally {
      rmrf(dir);
    }
  }
}

function testReadOnlyFallbackError() {
  const dir = makeTmpDir('pmz-mvol-ro-');
  try {
    const appDir = path.join(dir, 'app');
    const saveDir = path.join(dir, 'tf2', 'save');
    const tf2Bk = path.join(dir, 'tf2', 'save-backups');
    const tf1Bk = path.join(dir, 'tf1', 'save-backups');
    fs.mkdirSync(appDir, { recursive: true });
    fs.mkdirSync(saveDir, { recursive: true });
    fs.mkdirSync(tf2Bk, { recursive: true });
    fs.mkdirSync(tf1Bk, { recursive: true });
    fs.writeFileSync(path.join(saveDir, 'file1.rpgsave'), 'SAVE_V1');

    const slots = [
      { id: 'sd2', label: 'TF2 (/run/sd2)', hostPath: tf2Bk, mountPath: tf2Bk, freeMB: 9932, isSameAsSave: true },
      { id: 'data', label: 'TF1 (/data)', hostPath: tf1Bk, mountPath: tf1Bk, freeMB: 8089, isSameAsSave: false },
    ];
    const fsProxy = new Proxy(fs, {
      get(t, k) {
        if (k === 'openSync') {
          return (p, flags) => {
            if (String(p).startsWith(tf1Bk)) {
              const e = new Error('EROFS');
              e.code = 'EROFS';
              throw e;
            }
            return fs.openSync(p, flags);
          };
        }
        const v = t[k];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    const sb = createMenuSandbox({
      isMZ: false, appDir, saveDir, bkDir: tf2Bk, fsProxy,
      extraEnv: { POCKETMZ_BACKUP_SLOTS: JSON.stringify(slots) },
    });
    sb.win.PMZ_MENU.show();
    const rows = sb.findRows(sb.body);
    const bkIdx = rows.findIndex(r => sb.collectTexts(r).join(' ').includes('存档快照管理'));
    for (let i = 0; i < bkIdx; i++) sb.sendKey('ArrowDown');
    sb.sendKey('Enter');
    // Try create on read-only TF1 -> shows error page, not silent failure
    sb.sendKey('ArrowDown');
    sb.sendKey('Enter');
    const errText = sb.collectTexts(sb.body).join('\n');
    assert.ok(errText.includes('目标存储卡不可写或空间不足'), 'must display friendly read-only/full error');
    // Dismiss msg -> switch card to TF2 -> create succeeds on TF2
    sb.sendKey('Enter');
    sb.sendKey('ArrowUp'); // row 0 = _switchVol
    sb.sendKey('Enter'); // switch to sd2
    sb.sendKey('ArrowDown'); // row 1 = _create
    sb.sendKey('Enter');
    assert.strictEqual(fs.readdirSync(tf2Bk).filter(n => n.endsWith('-manual')).length, 1, 'fallback switch to TF2 succeeds');
  } finally {
    rmrf(dir);
  }
}

function main() {
  testEnvStorageVolDetection();
  testMultiVolMenuWorkflow();
  testReadOnlyFallbackError();
  console.log('[test-multi-vol-backups] ALL PASS');
}

main();
