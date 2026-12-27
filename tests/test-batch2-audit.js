#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');

function findBash() {
  const cands = process.platform === 'win32'
    ? ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe']
    : ['/bin/bash', 'bash'];
  for (const b of cands) {
    try { execFileSync(b, ['--version'], { stdio: 'ignore' }); return b; } catch (_) {}
  }
  return null;
}

function testMvImgCacheSavesBeforeRelease() {
  const src = fs.readFileSync(path.join(REPO, 'patches', 'src', 'handheld-mv', '20-img-scale.js'), 'utf8');
  assert.ok(!src.includes("if (c && c.tagName === \"CANVAS\") IMG_CACHE.save"), 'dead CANVAS-only save gate must be removed');
  assert.ok(src.includes('c.tagName === "CANVAS" || (c._pix && c._pix.data)'), 'IMG_CACHE.save must accept lightweight _pix IMG');
  assert.ok(src.includes('const encodeJobCanvas ='), 'IMG_CACHE must encode _pix IMG via transient canvas');
  assert.ok(src.includes('if (!buf || buf.length === 0) return done();'), 'IMG_CACHE run must refuse empty PNG');
}

function testDTextPreservesMapBitmapOnMenuTerminate() {
  const src = fs.readFileSync(path.join(REPO, 'patches', 'src', 'fixes', '15-dtext-picture.js'), 'utf8');
  assert.ok(src.includes('sm._stack'), 'isBmpInUse must inspect SceneManager._stack');
  assert.ok(src.includes('if (isBmpInUse(bmp)) continue;'), 'Scene_Base.terminate must keep live DText bitmaps');
}

function testSaveGuardMzFile0() {
  const zlib = require('zlib');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-sg-f0-'));
  try {
    const mkMz = frames => zlib.deflateSync(Buffer.from(JSON.stringify({ system: { _framesOnSave: frames }, party: {}, player: {} }), 'utf8')).toString('latin1');
    fs.writeFileSync(path.join(dir, 'file0.rmmzsave'), mkMz(7200), 'utf8');
    fs.writeFileSync(path.join(dir, 'file1.rmmzsave'), mkMz(3660), 'utf8');
    fs.writeFileSync(path.join(dir, 'file2.rmmzsave'), 'CORRUPT_CROSSLINKED_GARBAGE', 'utf8');
    const code = '(() => {\n' + fs.readFileSync(path.join(REPO, 'patches', 'src', 'menu', '15-save-guard.js'), 'utf8') + '\n})();';
    const ctx = {
      fs, path, Buffer, require, IS_MZ: true,
      saveDir: () => dir,
      window: {
        require,
        $dataSystem: { gameTitle: 'MZ Test' },
        DataManager: { _globalId: 'MZTEST', loadGlobalInfo: () => [] },
        StorageManager: null,
      },
      DataManager: { _globalId: 'MZTEST', loadGlobalInfo: () => [] },
      $dataSystem: { gameTitle: 'MZ Test' },
    };
    vm.runInNewContext(code, ctx);
    const healed = ctx.window.PMZ_SAVE_GUARD.rebuildGlobalInfoFromDisk('MZTEST');
    assert.ok(healed && healed[0], 'MZ autosave file0.rmmzsave must be recovered into index 0');
    assert.strictEqual(healed[0].playtime, '00:02:00', 'real playtime must be restored from _framesOnSave');
    assert.ok(healed[1], 'MZ slot 1 must also be recovered');
    assert.strictEqual(healed[1].playtime, '00:01:01');
    assert.strictEqual(healed[2], undefined, 'corrupt file2.rmmzsave must be filtered out');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testMvSpeedSuppressesRepeatTriggers() {
  const src = fs.readFileSync(path.join(REPO, 'patches', 'src', 'menu', '10-cheats-speed.js'), 'utf8');
  assert.ok(src.includes('_in.isTriggered = () => false;'), 'MV speed loop must suppress Input.isTriggered after substep 0');
  assert.ok(src.includes('_tin.isTriggered = () => false;'), 'MV speed loop must suppress TouchInput.isTriggered after substep 0');
  assert.ok(src.includes('finally {') && src.includes('_in.isTriggered = _origIT;'), 'Input handlers must always be restored');
}

function testMzTrimCacheProtectsPictures() {
  const src = fs.readFileSync(path.join(REPO, 'patches', 'src', 'handheld-mz', '10-input-cache.js'), 'utf8');
  assert.ok(src.includes('$gameScreen._pictures'), 'MZ gkdTrimCache must protect active pictures');
  assert.ok(src.includes('collectLiveBitmaps'), 'MZ gkdTrimCache must protect live scene-tree bitmaps');
  assert.ok(src.includes('if (!bitmap) { delete cache[url];'), 'MZ gkdTrimCache must safely skip null cache entries');
}

function testDualPresentTexImageCvAndModeDRelease() {
  const ds = fs.readFileSync(path.join(REPO, 'beta', 'src', '45-dualscreen.js'), 'utf8');
  assert.ok(ds.includes('function dualUploadCanvasTex('), '45-dualscreen.js must define dualUploadCanvasTex');
  assert.ok(ds.includes('pmz.texImageCv('), 'dualUploadCanvasTex must prefer pmz.texImageCv');
  assert.ok(ds.includes("dualReleaseFreezeTex('topFreezeTex')") && ds.includes("dualReleaseFreezeTex('botFreezeTex')") && ds.includes("dualReleaseFreezeTex('menuGameFreezeTex')"), 'dualClearModeDCache must free all freeze textures');
  assert.ok(ds.includes('pmz.deleteTexture(tex)'), 'dualReleaseFreezeTex must call pmz.deleteTexture');

  const loop = fs.readFileSync(path.join(REPO, 'beta', 'src', '10-window-loop-probe.js'), 'utf8');
  assert.ok(loop.includes("if (typeof quitting !== 'undefined' && quitting)"), 'frameLoop must freeze rAF when quitting');
  assert.ok(loop.includes('&& !dualDirty && frames.length > 0'), 'suppressEmptyDualSwap must respect dualDirty');
  assert.ok(loop.includes("if (typeof dualPresent === 'function') dualPresent(drew);"), 'dualPresent must receive raw drew, not drew || ovSwapped');
}

function testLauncherExactGidMatch() {
  for (const rel of ['scripts/pocketmz-launcher-ds.py', 'scripts/pocketmz-launcher.py']) {
    const src = fs.readFileSync(path.join(REPO, rel), 'utf8');
    assert.ok(!src.includes('if gid in k:'), `${rel} must not use bare substring "gid in k" eviction`);
    assert.ok(src.includes('bn.startswith(f"{gid}-")') && src.includes('bn.startswith(f"{gid}.")'), `${rel} must match gid by exact/prefix boundary`);
  }
}

function testWebglDeleteFramebufferAndMainDone() {
  const webglSrc = fs.readFileSync(path.join(REPO, 'beta', 'pmzrt', 'webgl.js'), 'utf8');
  assert.ok(webglSrc.includes('if (this._defaultFboId) this._pmz.bindFramebuffer(GL.FRAMEBUFFER, this._defaultFboId);'), 'deleteFramebuffer must restore _defaultFboId');

  const sgSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '30-scripts-globals.js'), 'utf8');
  const retryIdx = sgSrc.indexOf('added let to undeclared loop var');
  assert.ok(retryIdx > 0);
  const retrySlice = sgSrc.slice(retryIdx, retryIdx + 400);
  assert.ok(retrySlice.includes('mainDone = true;'), 'loop-var retry path must set mainDone = true before returning');
}

function testLocalStorageRemoveLastKeyFlushes() {
  const webcompat = require(path.join(REPO, 'beta', 'pmzrt', 'webcompat.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-ls-rm-'));
  try {
    const f = path.join(dir, 'ls.json');
    const st = webcompat.createPersistentStorage(f, { debounceMs: 50 });
    st.setItem('only_key', '123');
    assert.strictEqual(st.flush(), true);
    st.removeItem('only_key');
    assert.strictEqual(st.flush(), true, 'removeItem on last key must persist {}');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(f, 'utf8')), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testPocketmzRunSanitizeId() {
  const shSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-run.sh'), 'utf8');
  assert.ok(shSrc.includes('sanitize_id()'), 'pocketmz-run.sh must define sanitize_id');
  assert.ok(shSrc.includes('ID=$(sanitize_id "$ID")'), 'pocketmz-run.sh must sanitize externally supplied ID');

  const bash = findBash();
  if (!bash) return;
  const m = shSrc.match(/sanitize_id\(\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'sanitize_id block missing');
  const pyCmd = process.platform === 'win32' ? (process.env.PYTHON || 'python') : 'python3';
  const pyPosix = pyCmd.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase());
  const out = execFileSync(bash, ['-c', `
    python3() { command "${pyPosix}" "$@"; }
    ${m[0]}
    sanitize_id "../../evil*name:bad"
    sanitize_id "[RJ123456] テスト"
    sanitize_id ".."
    sanitize_id "Lily's Quest...Ver1.0"
  `], { encoding: 'utf8' }).trim().split(/\r?\n/);
  assert.ok(!out[0].includes('/') && !out[0].includes('\\') && !out[0].includes('*') && !out[0].includes(':'), 'illegal path chars must be stripped: ' + out[0]);
  assert.strictEqual(out[1], '[RJ123456] テスト', 'brackets and UTF-8 must be preserved');
  assert.strictEqual(out[2], 'game', 'dot-dot must fall back to game');
  assert.strictEqual(out[3], "Lily's Quest...Ver1.0", 'apostrophe and ellipsis must stay aligned with pocketmz-library.py');
}

testMvImgCacheSavesBeforeRelease();
testDTextPreservesMapBitmapOnMenuTerminate();
testSaveGuardMzFile0();
testMvSpeedSuppressesRepeatTriggers();
testMzTrimCacheProtectsPictures();
testDualPresentTexImageCvAndModeDRelease();
testLauncherExactGidMatch();
testWebglDeleteFramebufferAndMainDone();
testLocalStorageRemoveLastKeyFlushes();
testPocketmzRunSanitizeId();
console.log('[test-batch2-audit] ALL PASS (10 suites)');
