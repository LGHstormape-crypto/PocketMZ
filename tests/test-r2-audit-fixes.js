#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const PY_ENV = Object.assign({}, process.env, {
  PYTHONUTF8: '1',
  PYTHONIOENCODING: 'utf-8',
});

function findBash() {
  const cands = process.platform === 'win32'
    ? ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe']
    : ['/bin/bash', 'bash'];
  for (const b of cands) {
    try { execFileSync(b, ['--version'], { stdio: 'ignore' }); return b; } catch (_) {}
  }
  return null;
}

function findPy() {
  const cands = [process.env.PYTHON, 'python3', 'python', 'C:\\Users\\storm\\AppData\\Local\\Python\\bin\\python.exe'].filter(Boolean);
  for (const p of cands) {
    try { execFileSync(p, ['-c', 'import sys'], { stdio: 'ignore', env: PY_ENV }); return p; } catch (_) {}
  }
  throw new Error('python not found');
}

function toPosix(p) {
  if (process.platform !== 'win32') return p;
  return p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase());
}

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmrf(p) {
  if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
}

function testTierAStaticAndRuntime() {
  // Rel-2: PocketMZ.sh unmounts beta/rt in _pmz_portmaster_finish
  const portSh = fs.readFileSync(path.join(REPO, 'scripts', 'ports', 'PocketMZ.sh'), 'utf8');
  const finishMatch = portSh.match(/_pmz_portmaster_finish\(\) \{[\s\S]*?\n\}/);
  assert.ok(finishMatch && finishMatch[0].includes('beta-mount.sh" umount'), 'Rel-2: _pmz_portmaster_finish must unmount beta/rt');

  // JS-5: 45-dualscreen.js passes premul=false to texImageCv
  const ds = fs.readFileSync(path.join(REPO, 'beta', 'src', '45-dualscreen.js'), 'utf8');
  assert.ok(ds.includes('pmz.texImageCv(0x0DE1, 0, 0x1908, 0x1908, 0x1401, cv._cv, false, false, false, 0, 0, texId, 0)'),
    'JS-5: dualUploadCanvasTex must pass premul=false');

  // Rel-7: scripts/README.md updated L2/R2 docs
  const sReadme = fs.readFileSync(path.join(REPO, 'scripts', 'README.md'), 'utf8');
  assert.ok(sReadme.includes('AUTO') && sReadme.includes('SKIP'), 'Rel-7: scripts/README.md must document L2/R2 AUTO/SKIP');

  // JS-7: MV speed loop suppresses TouchInput.isCancelled / isReleased / isClicked on substeps i>=1 and restores in finally
  const speedSrc = fs.readFileSync(path.join(REPO, 'patches', 'src', 'menu', '10-cheats-speed.js'), 'utf8');
  assert.ok(speedSrc.includes('_tin.isCancelled = () => false;'), 'JS-7: must suppress TouchInput.isCancelled');
  assert.ok(speedSrc.includes('_tin.isReleased = () => false;'), 'JS-7: must suppress TouchInput.isReleased');
  assert.ok(speedSrc.includes('_tin.isClicked = () => false;'), 'JS-7: must suppress TouchInput.isClicked');

  // Behavioral test of JS-7 in PocketMZ_Menu.js
  const tmp = makeTmpDir('pmz-js7-');
  try {
    const cancelTrace = [];
    const releaseTrace = [];
    let tickCount = 0;
    const makeEl = tag => ({
      tagName: String(tag || 'div').toUpperCase(),
      style: { cssText: '' },
      children: [],
      appendChild(c) { this.children.push(c); return c; },
      get firstChild() { return this.children[0]; },
      addEventListener() {},
      remove() {},
    });
    const TouchInput = {
      isTriggered: () => true,
      isRepeated: () => true,
      isCancelled: () => true,
      isReleased: () => true,
      isClicked: () => true,
    };
    const Input = {
      isTriggered: () => true,
      isRepeated: () => true,
      clear() {},
    };
    const SceneManager = {
      _scene: { constructor: { name: 'Scene_Item' } },
      isSceneChanging: () => false,
      updateScene() {
        tickCount++;
        cancelTrace.push(TouchInput.isCancelled());
        releaseTrace.push(TouchInput.isReleased());
      },
      updateInputData() {},
    };
    function Scene_Title() {}
    Scene_Title.prototype.start = function () {};
    const sb = {
      console, Buffer, setTimeout, clearTimeout,
      setInterval: () => 0, clearInterval: () => {},
      process: { env: { POCKETMZ_APPDIR: tmp, POCKETMZ_SAVEDIR: tmp, LANG: 'zh_CN.UTF-8' } },
      require: m => (m === 'fs' ? fs : m === 'path' ? path : null),
      navigator: { language: 'zh-CN' },
      document: { head: makeEl('head'), body: makeEl('body'), createElement: makeEl },
      ConfigManager: { gkdFrameRate: 60 },
      Input, TouchInput, SceneManager, Scene_Title,
      Utils: { RPGMAKER_NAME: 'MV' },
      addEventListener() {}, removeEventListener() {},
    };
    sb.window = sb; sb.globalThis = sb;
    vm.runInNewContext(fs.readFileSync(path.join(REPO, 'patches', 'PocketMZ_Menu.js'), 'utf8'), sb);
    sb.PMZ_CHEATS.setSpeed(3);
    SceneManager.updateScene();
    assert.strictEqual(tickCount, 3, '3x speed must run 3 substeps');
    assert.deepStrictEqual(cancelTrace, [true, false, false], 'TouchInput.isCancelled must only fire on substep 0');
    assert.deepStrictEqual(releaseTrace, [true, false, false], 'TouchInput.isReleased must only fire on substep 0');
    assert.strictEqual(TouchInput.isCancelled(), true, 'TouchInput.isCancelled must be restored in finally');
    assert.strictEqual(TouchInput.isReleased(), true, 'TouchInput.isReleased must be restored in finally');
  } finally {
    rmrf(tmp);
  }
}

function testShellRel3AndFs2Fs3Fs4Fs6Fs8() {
  const bash = findBash();
  if (!bash) {
    console.log('[test-r2-audit-fixes] bash unavailable, skipping dynamic shell tests');
    return;
  }
  const py = findPy();
  const pyPosix = toPosix(py);
  const pyShim = py === 'python3' ? ':' : `python3() { command "${pyPosix}" "$@"; }`;

  // 1. Rel-3 / JS-2: tar member without ./ prefix + pkg_version compatibility for both VERSION and ./VERSION
  const tmpTar = makeTmpDir('pmz-rel3-');
  try {
    const stage = path.join(tmpTar, 'stage');
    fs.mkdirSync(stage);
    fs.writeFileSync(path.join(stage, 'VERSION'), '2026.12.24.1\n', 'utf8');
    fs.writeFileSync(path.join(stage, 'README.md'), 'ok\n', 'utf8');
    const maintSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-maint.sh'), 'utf8');
    const pkgVerLine = maintSrc.split(/\r?\n/).find(l => l.startsWith('pkg_version()'));
    assert.ok(pkgVerLine, 'pkg_version missing in pocketmz-maint.sh');
    const out = execFileSync(bash, ['-c', `
      ${pkgVerLine}
      (cd "${toPosix(stage)}" && tar -cf "${toPosix(tmpTar)}/clean.tar" -- *)
      tar -cf "${toPosix(tmpTar)}/dot.tar" -C "${toPosix(stage)}" .
      MEMBERS=$(tar -tf "${toPosix(tmpTar)}/clean.tar" | tr '\n' ',')
      V1=$(pkg_version "${toPosix(tmpTar)}/clean.tar")
      V2=$(pkg_version "${toPosix(tmpTar)}/dot.tar")
      printf 'M=%s\nV1=%s\nV2=%s\n' "$MEMBERS" "$V1" "$V2"
    `], { encoding: 'utf8' });
    assert.ok(!out.includes('./VERSION'), 'clean.tar must not have ./VERSION prefix: ' + out);
    assert.ok(out.includes('V1=2026.12.24.1'), 'pkg_version must read VERSION: ' + out);
    assert.ok(out.includes('V2=2026.12.24.1'), 'pkg_version must also read legacy ./VERSION: ' + out);
  } finally {
    rmrf(tmpTar);
  }

  // 2. JS-1: sanitize_id parity with pocketmz-library.py:game_id
  const runSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-run.sh'), 'utf8');
  const mSan = runSrc.match(/sanitize_id\(\) \{[\s\S]*?\n\}/);
  assert.ok(mSan, 'sanitize_id missing');
  const samples = [
    "Lily's Quest",
    "Game...Ver1.0",
    "Don't Stop $100 `test`",
    "[RJ123456] 日本語 (DLC)",
    "..",
    ".",
    "a/b:c*d?e\"f<g>h|i",
  ];
  for (const s of samples) {
    const shVal = execFileSync(bash, ['-c', `${pyShim}\n${mSan[0]}\nsanitize_id "$1"`, '--', s], { encoding: 'utf8', env: PY_ENV }).trim();
    const pyVal = execFileSync(py, ['-c', `
import importlib.util, sys
spec = importlib.util.spec_from_file_location("pmz_lib", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
print(mod.game_id(sys.argv[2]))
`, path.join(REPO, 'scripts', 'pocketmz-library.py'), '/roms/rpgmaker/' + s], { encoding: 'utf8', env: PY_ENV }).trim();
    if (s !== '..' && s !== '.' && !s.includes('/')) {
      assert.strictEqual(shVal, pyVal, `sanitize_id mismatch for ${JSON.stringify(s)}: sh=${shVal} vs py=${pyVal}`);
    }
  }

  // 3. FS-2: corrupt snapshot validator + rotation never evicts healthy auto snapshots
  const tmpFs2 = makeTmpDir('pmz-fs2-');
  try {
    const bkDir = path.join(tmpFs2, 'save-backups');
    fs.mkdirSync(bkDir, { recursive: true });
    // Extract validator python block & rotation python block from pocketmz-run.sh
    const valMatch = runSrc.match(/python3 - "\$NEWBK" <<'PY'[^\n]*\r?\n([\s\S]*?)\r?\nPY/);
    const rotMatch = runSrc.match(/python3 - "\$BKDIR_AUTO" <<'PY'[^\n]*\r?\n(import json, os, re, shutil, sys[\s\S]*?)\r?\nPY/);
    assert.ok(valMatch && rotMatch, 'FS-2 validator or rotation block missing');

    const validMz = zlib.deflateSync(Buffer.from(JSON.stringify({ system: { _framesOnSave: 300 }, party: {}, player: {} }), 'utf8')).toString('latin1');
    // Create 5 healthy auto snapshots
    for (let i = 1; i <= 5; i++) {
      const d = path.join(bkDir, `2026120${i}-010000`);
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, 'file1.rmmzsave'), validMz, 'utf8');
      execFileSync(py, ['-c', valMatch[1], d], { env: PY_ENV });
      const meta = JSON.parse(fs.readFileSync(path.join(d, 'snapshot.json'), 'utf8'));
      assert.ok(!meta.corrupt, `healthy snapshot ${i} must not be marked corrupt`);
    }
    // Simulate 6 launches with cross-linked corrupt file4.rpgsave
    for (let i = 1; i <= 6; i++) {
      const d = path.join(bkDir, `2026121${i}-010000`);
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, 'file1.rmmzsave'), validMz, 'utf8');
      fs.writeFileSync(path.join(d, 'file4.rpgsave'), 'MZ_BINARY_CROSSLINKED_GARBAGE', 'utf8');
      execFileSync(py, ['-c', valMatch[1], d], { env: PY_ENV });
      const meta = JSON.parse(fs.readFileSync(path.join(d, 'snapshot.json'), 'utf8'));
      assert.strictEqual(meta.corrupt, true, `corrupt snapshot ${i} must be tagged corrupt=true`);
      assert.deepStrictEqual(meta.corruptFiles, ['file4.rpgsave']);
      execFileSync(py, ['-c', rotMatch[1], bkDir], { env: PY_ENV });
    }
    const left = fs.readdirSync(bkDir).sort();
    for (let i = 1; i <= 5; i++) {
      assert.ok(left.includes(`2026120${i}-010000`), `FS-2: healthy auto snapshot ${i} must survive corrupt launches, left=${left}`);
    }
    const corruptLeft = left.filter(n => n.startsWith('2026121'));
    assert.deepStrictEqual(corruptLeft, ['20261216-010000'], 'FS-2: corrupt bucket must keep max 1 latest snapshot');
  } finally {
    rmrf(tmpFs2);
  }

  // 4. FS-3: save card remounted ro or <50MB still exports SLOTS/BINDS with healthy other card writable + save card readOnly:true
  const tmpFs3 = makeTmpDir('pmz-fs3-');
  try {
    const mf = path.join(tmpFs3, 'mounts');
    fs.writeFileSync(mf, [
      '/dev/root / squashfs ro 0 0',
      '/dev/mmcblk1p4 /data exfat rw,noatime 0 0',
      '/dev/mmcblk2p1 /run/sd2 exfat ro,noatime 0 0',
    ].join('\n'), 'utf8');
    const envPosix = toPosix(path.join(REPO, 'scripts', 'pocketmz-env.sh'));
    const out = execFileSync(bash, [
      '-c',
      `${pyShim}; . "${envPosix}" >/dev/null 2>&1; pmz_detect_storage_vols "GameA" "/run/sd2/roms/savestates/rpgmz/GameA/save"; printf 'SLOTS=%s\\nBINDS=%s\\n' "$POCKETMZ_BACKUP_SLOTS" "$POCKETMZ_BACKUP_BINDS"`,
    ], {
      env: Object.assign({}, process.env, {
        MSYS_NO_PATHCONV: '1',
        PMZ_TEST_MOUNTS_FILE: mf,
        PMZ_TEST_STAT_JSON: JSON.stringify({
          '/data': { freeMB: 4000, writable: true },
          '/run/sd2': { freeMB: 9000, writable: false },
        }),
        POCKETMZ_DATA: tmpFs3,
      }),
      encoding: 'utf8',
    });
    const mSlots = out.match(/^SLOTS=(.+)$/m);
    assert.ok(mSlots, 'FS-3: SLOTS must still be exported when save card is ro: ' + out);
    const slots = JSON.parse(mSlots[1]);
    const tf1 = slots.find(s => s.id === 'data');
    const tf2 = slots.find(s => s.id === 'sd2');
    assert.ok(tf1 && tf1.readOnly === false && tf1.isSameAsSave === false, 'TF1 must stay writable cross-card slot');
    assert.ok(tf2 && tf2.readOnly === true && tf2.isSameAsSave === true, 'ro TF2 save card must stay listed as readOnly:true');
  } finally {
    rmrf(tmpFs3);
  }

  // 5. FS-4: pocketmz-chroot.sh bind_to propagates mount --bind failure
  const chrootSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-chroot.sh'), 'utf8');
  const mBind = chrootSrc.match(/bind_to\(\) \{[\s\S]*?\n\}/);
  assert.ok(mBind, 'bind_to missing in pocketmz-chroot.sh');
  const tmpFs4 = makeTmpDir('pmz-fs4-');
  try {
    const rcOut = execFileSync(bash, ['-c', `
      ROOT="${toPosix(tmpFs4)}"
      is_mounted() { return 1; }
      umount_tree() { return 0; }
      mount() { return 32; }
      ${mBind[0]}
      bind_to "/nonexistent/save" "game/save"
      echo "RC=$?"
    `], { encoding: 'utf8' }).trim();
    assert.strictEqual(rcOut, 'RC=1', 'FS-4: bind_to must propagate non-zero failure when mount --bind fails');
  } finally {
    rmrf(tmpFs4);
  }
  assert.ok(runSrc.includes('存档目录不可写') && runSrc.includes('underlay-conflict'), 'FS-4: pocketmz-run.sh must guard unwritable save dir & archive conflicting underlay saves');

  // 6. FS-6: pocketmz-run.sh checks /run/sd2/roms/savestates/rpgmz and derives new SAVE_ROOT from $SRC
  assert.ok(runSrc.includes('/run/sd2/roms/savestates/rpgmz /data/roms/savestates/rpgmz'), 'FS-6: pocketmz-run.sh must probe standard /roms/savestates/rpgmz paths');
  assert.ok(runSrc.includes('/run/sd2/*) SAVE_ROOT="/run/sd2/roms/savestates/rpgmz/$ID"'), 'FS-6: new game save root must follow $SRC card');

  // 7. FS-8: pocketmz-maint.sh export-saves tracks fail_cnt and disambiguates dual-card volumes
  const maintSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-maint.sh'), 'utf8');
  assert.ok(maintSrc.includes('fail_cnt=$((fail_cnt + 1))') && maintSrc.includes('[$vtag]'), 'FS-8: export-saves must track copy failures and preserve both cards');
}

function testFs3AndFs5AndFs7InMenu() {
  const dir = makeTmpDir('pmz-fs5-menu-');
  try {
    const appDir = path.join(dir, 'app');
    const saveDir = path.join(dir, 'tf2', 'save');
    const tf2Bk = path.join(dir, 'tf2', 'save-backups');
    const tf1Bk = path.join(dir, 'tf1', 'save-backups');
    fs.mkdirSync(appDir, { recursive: true });
    fs.mkdirSync(saveDir, { recursive: true });
    fs.mkdirSync(tf2Bk, { recursive: true });
    fs.mkdirSync(tf1Bk, { recursive: true });

    // Live save has 1 readable file + 1 EIO corrupt file
    fs.writeFileSync(path.join(saveDir, 'file1.rpgsave'), 'LIVE_READABLE');
    fs.writeFileSync(path.join(saveDir, 'file4.rpgsave'), 'BAD_CLUSTER_EIO');

    // Healthy snapshot on TF1
    const goodSnap = path.join(tf1Bk, '20261217-094654-manual');
    fs.mkdirSync(goodSnap, { recursive: true });
    fs.writeFileSync(path.join(goodSnap, 'file1.rpgsave'), 'RESTORED_CLEAN_1');
    fs.writeFileSync(path.join(goodSnap, 'snapshot.json'), JSON.stringify({ version: 1, type: 'manual', locked: true }));

    // Proxy fs to inject EIO when reading live save/file4.rpgsave
    let eioHits = 0;
    const fsProxy = Object.assign({}, fs, {
      readFileSync(p, ...rest) {
        if (path.resolve(String(p)) === path.resolve(path.join(saveDir, 'file4.rpgsave'))) {
          eioHits++;
          const e = new Error('EIO: bad exFAT cluster');
          e.code = 'EIO';
          throw e;
        }
        return fs.readFileSync(p, ...rest);
      },
    });

    const slots = [
      { id: 'sd2', label: 'TF2 (/run/sd2)', hostPath: tf2Bk, mountPath: tf2Bk, freeMB: 10, isSameAsSave: true, readOnly: true },
      { id: 'data', label: 'TF1 (/data)', hostPath: tf1Bk, mountPath: tf1Bk, freeMB: 8000, isSameAsSave: false, readOnly: false },
    ];

    const listeners = { keydown: [], keyup: [], blur: [] };
    const makeEl = tag => ({
      tagName: String(tag || 'div').toUpperCase(),
      className: '', id: '', _tc: '',
      get textContent() { return this._tc; },
      set textContent(v) { this._tc = String(v == null ? '' : v); if (this._tc === '') this.children = []; },
      hidden: false, style: {}, dataset: {}, children: [],
      get firstChild() { return this.children[0]; },
      appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
      addEventListener() {}, querySelector() { return null; }, closest() { return null; },
    });
    const head = makeEl('head'), body = makeEl('body');
    let gotoTitleCalls = 0;
    function Scene_Title() {}
    const win = {
      Utils: { RPGMAKER_NAME: 'MV' },
      ConfigManager: { gkdFrameRate: 60 },
      Graphics: { boxWidth: 816, boxHeight: 624 },
      Input: { clear() {} },
      Scene_Title,
      SceneManager: {
        _scene: { constructor: { name: 'Scene_Map' } },
        goto(cls) { if (cls === Scene_Title) gotoTitleCalls++; },
        isSceneChanging: () => false,
      },
      StorageManager: { localFileDirectoryPath: () => saveDir },
      DataManager: { _globalInfo: null, loadGlobalInfo: () => [] },
      localStorage: { reload() {} },
      require: m => (m === 'fs' ? fsProxy : m === 'path' ? path : null),
      process: {
        env: {
          POCKETMZ_UI_LANG: 'zh',
          POCKETMZ_BACKUP_DIR: tf2Bk,
          POCKETMZ_BACKUP_SLOTS: JSON.stringify(slots),
          POCKETMZ_SAVE_VOL_LABEL: 'TF2 (/run/sd2)',
        },
        mainModule: { filename: path.join(appDir, 'index.html') },
      },
      nw: { __dirname: appDir, App: { quit() {} } },
      navigator: { language: 'zh-CN' },
      document: { head, body, createElement: makeEl, getElementById: () => null },
      addEventListener(ev, fn) { if (listeners[ev]) listeners[ev].push(fn); },
      setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
    };
    win.window = win; win.globalThis = win;
    vm.runInNewContext(fs.readFileSync(path.join(REPO, 'patches', 'PocketMZ_Menu.js'), 'utf8'), win, { filename: 'PocketMZ_Menu.js' });

    const sendKey = k => {
      for (const fn of listeners.keydown) fn({ key: k, type: 'keydown', preventDefault() {}, stopImmediatePropagation() {} });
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

    // Open menu -> backups (default slot = TF1 writable other card)
    win.PMZ_MENU.show();
    const rows = findRows(body);
    const bkIdx = rows.findIndex(r => collectTexts(r).join(' ').includes('存档快照管理'));
    for (let i = 0; i < bkIdx; i++) sendKey('ArrowDown');
    sendKey('Enter');

    // Select the healthy TF1 manual snapshot (row 0 = switchVol, row 1 = create, row 2 = manual snap)
    sendKey('ArrowDown');
    sendKey('ArrowDown');
    sendKey('Enter');
    // Restore (row 0) -> confirm Yes (ArrowDown + Enter)
    sendKey('Enter');
    sendKey('ArrowDown');
    sendKey('Enter');

    assert.ok(eioHits >= 1, 'EIO fault should have been triggered on live file4.rpgsave');
    assert.strictEqual(fs.readFileSync(path.join(saveDir, 'file1.rpgsave'), 'utf8'), 'RESTORED_CLEAN_1', 'FS-5: restore must succeed despite EIO in live save/');
    assert.ok(!fs.existsSync(path.join(saveDir, 'file4.rpgsave')), 'stale corrupt file4.rpgsave should be pruned after restore');

    // Verify before-restore snapshot was created on writable TF1 with skippedCorruptFiles recorded
    const beforeDirs = fs.readdirSync(tf1Bk).filter(n => n.endsWith('-before-restore'));
    assert.strictEqual(beforeDirs.length, 1, 'before-restore snapshot must be written on writable TF1');
    const bMeta = JSON.parse(fs.readFileSync(path.join(tf1Bk, beforeDirs[0], 'snapshot.json'), 'utf8'));
    assert.deepStrictEqual(bMeta.skippedCorruptFiles, ['file4.rpgsave'], 'FS-5: unreadable EIO file must be logged in skippedCorruptFiles');
    assert.strictEqual(fs.readFileSync(path.join(tf1Bk, beforeDirs[0], 'file1.rpgsave'), 'utf8'), 'LIVE_READABLE', 'readable live file must still be salvaged');

    // FS-7: Closing menu via hide() (e.g. Select+X) after restore must still navigate to Scene_Title
    win.PMZ_MENU.hide();
    assert.strictEqual(gotoTitleCalls, 1, 'FS-7: hide() after restore must force SceneManager.goto(Scene_Title)');
  } finally {
    rmrf(dir);
  }
}

testTierAStaticAndRuntime();
testShellRel3AndFs2Fs3Fs4Fs6Fs8();
testFs3AndFs5AndFs7InMenu();
console.log('[test-r2-audit-fixes] ALL PASS');
