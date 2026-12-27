#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const REPO = path.resolve(__dirname, '..');

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmTmp(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

function makeMockPmz(extra = {}) {
  const calls = [];
  const pmz = Object.assign({
    getString: () => 'MockGL',
    getShaderPrecisionFormat: () => [23, 23, 23],
    getIntegerv: (p) => new Int32Array([p === 0x0D33 ? 2048 : 0]),
    getFloatv: () => new Float32Array([1]),
    getBooleanv: () => new Uint8Array([0]),
    viewport: (...a) => calls.push(['viewport', ...a]),
    scissor: (...a) => calls.push(['scissor', ...a]),
    bindFramebuffer: (...a) => calls.push(['bindFramebuffer', ...a]),
    activeTexture: (...a) => calls.push(['activeTexture', ...a]),
    blendFunc: (...a) => calls.push(['blendFunc', ...a]),
    blendFuncSeparate: (...a) => calls.push(['blendFuncSeparate', ...a]),
    enable: (...a) => calls.push(['enable', ...a]),
    disable: (...a) => calls.push(['disable', ...a]),
    useProgram: (...a) => calls.push(['useProgram', ...a]),
    uniform1i: (...a) => calls.push(['uniform1i', ...a]),
    uniform4f: (...a) => calls.push(['uniform4f', ...a]),
    bindTexture: (...a) => calls.push(['bindTexture', ...a]),
    createTexture: () => 11,
    deleteTexture: () => {},
    createProgram: () => 21,
    deleteProgram: () => {},
    pixelStorei: (...a) => calls.push(['pixelStorei', ...a]),
    texImage2D: (...a) => calls.push(['texImage2D', ...a]),
    texSubImage2D: (...a) => calls.push(['texSubImage2D', ...a]),
    texImageCv: (...a) => { calls.push(['texImageCv', ...a]); return 2; },
    cvReadRGBA: (cv) => {
      calls.push(['cvReadRGBA', cv]);
      return new Uint8Array((cv.w || 4) * (cv.h || 4) * 4);
    },
    rgbaDownsample: (src, sw, sh, dw, dh) => {
      calls.push(['rgbaDownsample', sw, sh, dw, dh]);
      return new Uint8Array(dw * dh * 4);
    },
    readPixels: (...a) => calls.push(['readPixels', ...a]),
    copyTexImage2D: (...a) => calls.push(['copyTexImage2D', ...a]),
    copyTexSubImage2D: (...a) => calls.push(['copyTexSubImage2D', ...a]),
    drawArrays: (...a) => calls.push(['drawArrays', ...a]),
    drawElements: (...a) => calls.push(['drawElements', ...a]),
    clear: (...a) => calls.push(['clear', ...a]),
    clearColor: (...a) => calls.push(['clearColor', ...a]),
    colorMask: (...a) => calls.push(['colorMask', ...a]),
    bindBuffer: (...a) => calls.push(['bindBuffer', ...a]),
    enableVertexAttribArray: (...a) => calls.push(['enableVertexAttribArray', ...a]),
    disableVertexAttribArray: (...a) => calls.push(['disableVertexAttribArray', ...a]),
    vertexAttribPointer: (...a) => calls.push(['vertexAttribPointer', ...a]),
    isEnabled: () => false,
    _calls: calls,
  }, extra);
  return pmz;
}

// 1. RT-1: <video> VFS resolution, draw order after pp.present(), DS top-panel clipping
function testRt1VideoVfsAndOrder() {
  const mediaSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '20-dom-media.js'), 'utf8');
  assert.ok(mediaSrc.includes('if (!vfs.existsSync(p))'), 'RT-1: FakeMedia.load must check vfs.existsSync');
  assert.ok(mediaSrc.includes('if (vfs.existsSync(p)) srcArg = vfs.resolvePath(p);'), 'RT-1: FakeMedia.load must pass vfs.resolvePath(p) to vidOpen');
  assert.ok(!mediaSrc.includes('if (!fs.existsSync(p))'), 'RT-1: FakeMedia.load must not bypass VFS with raw fs.existsSync');

  const loopSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '10-window-loop-probe.js'), 'utf8');
  const idxPresent = loopSrc.indexOf('if (ppActive) pp.present();');
  const idxVid = loopSrc.indexOf('if (hasFsVid) drawFullscreenVideo(fsVid);');
  const idxOv = loopSrc.indexOf('ovSwapped = !!overlayFrame(drew, tStart, true);');
  const idxDual = loopSrc.indexOf('if (typeof dualPresent === \'function\') dualPresent(drew);');
  assert.ok(idxPresent > 0 && idxVid > idxPresent && idxOv > idxVid && idxDual > idxOv,
    'RT-1: draw order must be pp.present -> drawFullscreenVideo -> overlayFrame -> dualPresent');
  assert.ok(loopSrc.includes('pmz.vidUploadTex(') && loopSrc.includes('pmz.scissor(rx, ry, rw, rh)'),
    'RT-1: DS video path must upload via existing vidUploadTex and scissor strictly to top panel');
}

// 2. RT-2: no_vao ovDrawDirect attrib 0 preservation and restoration
function testRt2NoVaoAttrib0Restore() {
  const sgSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '30-scripts-globals.js'), 'utf8');
  assert.ok(!sgSrc.includes('curVaoObj._attribs[0] = null'), 'RT-2: must not null out curVaoObj._attribs[0]');
  assert.ok(!sgSrc.includes('curVaoObj._en'), 'RT-2: must not reference nonexistent _en');
  assert.ok(!sgSrc.includes('a0.bufId'), 'RT-2: must not reference nonexistent bufId');
  assert.ok(sgSrc.includes('curVaoObj._attribEnabled') && sgSrc.includes('curVaoObj._attribState'),
    'RT-2: must save/restore _attribEnabled[0] and _attribState[0]');

  // Behavioral test of ovDrawDirect with no_vao
  const fnStart = sgSrc.indexOf('function ovDrawDirect(gl, layout)');
  const fnEnd = sgSrc.indexOf('function ovPostDrawCheck(');
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  const snippet = sgSrc.slice(fnStart, fnEnd);

  const runCase = (attr0Enabled) => {
    const pmz = makeMockPmz();
    const gl = {
      _hasVao: false,
      _fb: null,
      _defaultFboId: 0,
      _activeUnit: 0,
      _bound: { prog: { _id: 9 }, ab: { _id: 33 }, tex2d: [{ _id: 12 }], vao: null },
      _defVao: {
        _attribs: [{ _id: 77 }],
        _attribEnabled: { 0: attr0Enabled },
        _attribState: { 0: { buf: { _id: 77, _deleted: false }, size: 2, type: 0x1406, normalized: false, stride: 16, offset: 4 } },
      },
      _blend: [1, 0x0303, 1, 0x0303],
      _colorMask: [true, true, true, true],
      isEnabled: () => false,
      _applyViewport: () => {},
    };
    const sandbox = {
      pmz,
      ovEnsureGL: () => ({ prog: 5, uTex: 1, uRect: 2, vao: 0, vbo: 88, mainTex: 44, fpsTexId: 0 }),
      ov: { W: 640, H: 480, hasMainContent: true, fpsVisible: false, canvas: {} },
      ovTexDirty: false,
      fpsTexDirty: false,
      ovUploadCanvasTex: () => {},
      nowMs: () => 0,
      _spk: null,
    };
    vm.runInNewContext(snippet + '\novDrawDirect(gl, { reg: null, dw: 640, dh: 480, lx: 0, ly: 0, ws: 1 });', Object.assign(sandbox, { gl }));
    return { pmz, gl };
  };

  const c1 = runCase(true);
  assert.strictEqual(c1.gl._defVao._attribs[0]._id, 77, 'RT-2: _attribs[0] must remain intact');
  assert.ok(!c1.pmz._calls.some(x => x[0] === 'disableVertexAttribArray'), 'RT-2: must NOT disable attrib 0 when previously enabled');
  assert.ok(c1.pmz._calls.some(x => x[0] === 'vertexAttribPointer' && x[1] === 0 && x[5] === 16 && x[6] === 4),
    'RT-2: must restore previous vertexAttribPointer(0) state');
  assert.ok(c1.pmz._calls.some(x => x[0] === 'bindBuffer' && x[2] === 77), 'RT-2: must rebind attrib 0 buffer before vertexAttribPointer');

  const c2 = runCase(false);
  assert.ok(c2.pmz._calls.some(x => x[0] === 'disableVertexAttribArray' && x[1] === 0),
    'RT-2: must disable attrib 0 when previously disabled');
}

// 3. RT-3: Worker VFS file URL + importScripts + VFS createFsProxy async methods & EROFS protection
async function testRt3WorkerAndVfsProxy() {
  const root = mkTmp('pmz-rt3-');
  const gameDir = path.join(root, 'game');
  const srcDir = path.join(root, 'gamesrc');
  try {
    fs.mkdirSync(path.join(gameDir, 'cache'), { recursive: true });
    fs.mkdirSync(path.join(srcDir, 'js', 'libs'), { recursive: true });
    fs.writeFileSync(path.join(gameDir, 'cache', 'MyCache.TXT'), 'layer1-ci', 'utf8');
    fs.writeFileSync(path.join(srcDir, 'js', 'libs', 'helper.js'), 'globalThis.HELPER_VAL = 42;\n', 'utf8');
    fs.writeFileSync(path.join(srcDir, 'js', 'libs', 'w.js'),
      "importScripts('helper.js');\npostMessage({ ok: true, val: globalThis.HELPER_VAL });\n", 'utf8');

    const { createVfs } = require(path.join(REPO, 'beta', 'pmzrt', 'vfs.js'));
    const vfs = createVfs({ gameDir, srcDir });
    const pfs = vfs.createFsProxy();

    // Layer 1 case-insensitive fallback
    assert.strictEqual(pfs.existsSync(path.join(gameDir, 'cache', 'mycache.txt')), true, 'RT-3: Layer 1 case-insensitive existsSync');
    assert.strictEqual(pfs.readFileSync(path.join(gameDir, 'cache', 'mycache.txt'), 'utf8'), 'layer1-ci');

    // Missing sync/async methods on createFsProxy
    const entries = await new Promise((res, rej) => pfs.readdir(path.join(gameDir, 'js', 'libs'), (e, d) => e ? rej(e) : res(d)));
    assert.ok(entries.includes('w.js') && entries.includes('helper.js'), 'RT-3: fs.readdir must merge srcDir');
    const pEntries = await pfs.promises.readdir(path.join(gameDir, 'js', 'libs'));
    assert.ok(pEntries.includes('w.js'), 'RT-3: fs.promises.readdir must merge srcDir');
    const st = await new Promise((res, rej) => pfs.stat(path.join(gameDir, 'js', 'libs', 'w.js'), (e, s) => e ? rej(e) : res(s)));
    assert.ok(st.isFile(), 'RT-3: fs.stat must resolve srcDir');
    const lst = await pfs.promises.lstat(path.join(gameDir, 'js', 'libs', 'w.js'));
    assert.ok(lst.isFile(), 'RT-3: fs.promises.lstat must resolve srcDir');
    pfs.accessSync(path.join(gameDir, 'js', 'libs', 'w.js'));
    await pfs.promises.access(path.join(gameDir, 'js', 'libs', 'w.js'));
    const rp = pfs.realpathSync(path.join(gameDir, 'js', 'libs', 'w.js'));
    assert.strictEqual(path.resolve(rp), fs.realpathSync(path.join(srcDir, 'js', 'libs', 'w.js')), 'RT-3: realpathSync must map to srcDir');

    // EROFS write protection on async/promise methods
    const srcTarget = path.join(srcDir, 'js', 'libs', 'w.js');
    for (const [m, args] of [
      ['writeFile', [srcTarget, 'x']],
      ['appendFile', [srcTarget, 'x']],
      ['unlink', [srcTarget]],
      ['rename', [srcTarget, path.join(gameDir, 'moved.js')]],
      ['copyFile', [path.join(gameDir, 'cache', 'MyCache.TXT'), srcTarget]],
    ]) {
      let rejected = false;
      try { await pfs.promises[m](...args); } catch (e) { rejected = e && e.code === 'EROFS'; }
      assert.ok(rejected, `RT-3: fs.promises.${m} must reject EROFS on srcDir`);

      let threw = false;
      try { pfs[m](...args, () => {}); } catch (e) { threw = e && e.code === 'EROFS'; }
      assert.ok(threw, `RT-3: fs.${m} must throw EROFS on srcDir`);
    }

    // Worker file URL + importScripts through VFS
    const webcompat = require(path.join(REPO, 'beta', 'pmzrt', 'webcompat.js'));
    const Worker = webcompat.createWorkerClass({
      baseDir: gameDir,
      srcDir,
      resolveFilePath: u => vfs.resolvePath(path.isAbsolute(u) ? u : path.join(gameDir, u)),
      readFileSync: (p, enc) => vfs.readFileSync(p, enc || 'utf8'),
    });
    const msg = await new Promise((res, rej) => {
      const w = new Worker('js/libs/w.js');
      const timer = setTimeout(() => { w.terminate(); rej(new Error('worker timeout')); }, 5000);
      w.onmessage = ev => { clearTimeout(timer); w.terminate(); res(ev.data); };
      w.onerror = err => { clearTimeout(timer); w.terminate(); rej(err); };
    });
    assert.deepStrictEqual(msg, { ok: true, val: 42 }, 'RT-3: Worker file URL and importScripts must resolve via VFS');
  } finally {
    rmTmp(root);
  }
}

// 4. RT-4: Animated GIF/WebP timer WeakRef decoupling
function testRt4GifWeakRef() {
  const src = fs.readFileSync(path.join(REPO, 'beta', 'src', '20-dom-media.js'), 'utf8');
  assert.ok(src.includes('const selfRef = new WeakRef(this);'), 'RT-4: GIF/WebP timer must hold WeakRef(this)');
  assert.ok(src.includes('const self = selfRef.deref();') && src.includes('if (!self || !self._pix || self._pix.frames !== frames) return;'),
    'RT-4: GIF/WebP step must stop when WeakRef is cleared');
}

// 5 & 6. RT-5 & RT-6: WebAudio AudioParam real-time interpolation, cancelAndHoldAtTime, silent/disconnect cleanup
async function testRt5AndRt6WebAudio() {
  const webaudio = require(path.join(REPO, 'beta', 'pmzrt', 'webaudio.js'));

  // RT-5: AudioParam interpolation + cancelScheduledValues + cancelAndHoldAtTime (no op=6)
  let tNow = 1.0;
  const paramOps = [];
  let nodeSeq = 1;
  const mockPmzOn = {
    auInit: () => ({ ok: true, rate: 44100, frames: 1024 }),
    auTime: () => tNow,
    auNode: () => nodeSeq++,
    auParam: (id, which, op, v, t, tc) => paramOps.push({ id, which, op, v, t, tc }),
    auConnect: () => {},
    auDisconnect: () => {},
    auStart: () => 1,
    auStop: () => {},
    auEnded: () => [],
    auBufCreate: () => 1,
    auFree: () => {},
    auBufFree: () => {},
  };
  const wa = webaudio.create({ pmz: mockPmzOn, log: () => {}, warn: () => {}, volume: 1, dump: '', env: {} });
  const ctx = new wa.AudioContext();
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, 1.0);
  g.gain.linearRampToValueAtTime(0.9, 4.0);
  tNow = 1.15;
  assert.ok(Math.abs(g.gain.value - 0.045) < 1e-6, 'RT-5: linearRamp value at 1.15s must be 0.045, got ' + g.gain.value);

  // RPG Maker fadeOut interruption pattern: cancelScheduledValues(now) then read gain.value
  g.gain.cancelScheduledValues(1.15);
  assert.ok(Math.abs(g.gain.value - 0.045) < 1e-6, 'RT-5: gain.value right after cancelScheduledValues must preserve 0.045, got ' + g.gain.value);

  // setTargetAtTime + cancelAndHoldAtTime (must send op=4 + op=0, never op=6)
  paramOps.length = 0;
  g.gain.setValueAtTime(1.0, 2.0);
  g.gain.setTargetAtTime(0.2, 2.0, 0.5);
  tNow = 2.5;
  const expectedTarget = 0.2 + (1.0 - 0.2) * Math.exp(-1);
  assert.ok(Math.abs(g.gain.value - expectedTarget) < 1e-6, 'RT-5: setTargetAtTime decay mismatch');
  g.gain.cancelAndHoldAtTime(2.5);
  assert.ok(!paramOps.some(o => o.op === 6), 'RT-5: must NOT send unsupported op=6 to deployed pmzrt.node');
  const tailOps = paramOps.slice(-2);
  assert.strictEqual(tailOps[0].op, 4, 'RT-5: cancelAndHoldAtTime must send op=4');
  assert.strictEqual(tailOps[1].op, 0, 'RT-5: cancelAndHoldAtTime must send op=0 with held value');
  assert.ok(Math.abs(tailOps[1].v - expectedTarget) < 1e-6, 'RT-5: cancelAndHoldAtTime held value mismatch');

  // RT-6a: hasDevice=true disconnected source cleaned up after stop(0) without pump()
  const srcDisc = ctx.createBufferSource();
  srcDisc.buffer = ctx.createBuffer(2, 44100, 44100);
  let discEnded = 0;
  srcDisc.onended = () => { discEnded++; };
  srcDisc.start(0);
  assert.strictEqual(wa.playingCount(), 1);
  srcDisc.disconnect();
  srcDisc.stop(0);
  await new Promise(r => setTimeout(r, 200));
  assert.strictEqual(wa.playingCount(), 0, 'RT-6: disconnected stopped source must be cleaned from playing map');
  assert.strictEqual(discEnded, 1, 'RT-6: disconnected stopped source must fire onended once');

  // RT-6b: !hasDevice silent fallback does not call auStart and cleans up + fires onended
  let silentStartCalls = 0;
  const waSilent = webaudio.create({
    pmz: Object.assign({}, mockPmzOn, {
      auInit: () => ({ ok: false, error: 'busy' }),
      auStart: () => { silentStartCalls++; return 1; },
    }),
    log: () => {}, warn: () => {}, volume: 1, dump: '', env: {},
  });
  const sctx = new waSilent.AudioContext();
  const snode = sctx.createBufferSource();
  snode.buffer = sctx.createBuffer(1, 2205, 44100); // 50ms
  let sEnded = 0;
  snode.onended = () => { sEnded++; };
  snode.start(0);
  assert.strictEqual(silentStartCalls, 0, 'RT-6: silent mode must not call pmz.auStart');
  assert.strictEqual(waSilent.playingCount(), 1);
  await new Promise(r => setTimeout(r, 120));
  assert.strictEqual(waSilent.playingCount(), 0, 'RT-6: silent non-loop source must auto-clean');
  assert.strictEqual(sEnded, 1, 'RT-6: silent non-loop source must fire onended');
}

// 7, 8, 9. RT-7, RT-8, RT-9: WebGL DS readPixels/copyTexImage2D, texImageCv maxTex/0 fallback, multi-ctx sync
function testRt7Rt8Rt9WebGL() {
  const { WebGLRenderingContext: GLCls } = require(path.join(REPO, 'beta', 'pmzrt', 'webgl.js'));
  const pmz = makeMockPmz();
  const canvas = { width: 816, height: 624, style: {} };
  const mainGL = new GLCls(canvas, {}, {
    pmz, drawableWidth: 1024, drawableHeight: 1536,
    panelRegion: { x: 0, y: 0, glY: 768, width: 1024, height: 768 },
    maxTexSize: 2048,
  });

  // RT-7: readPixels & copyTexImage2D map to top panel (y >= 768) when !_fb && !_defaultFboId
  const outBuf = new Uint8Array(64 * 64 * 4);
  pmz._calls.length = 0;
  mainGL.readPixels(0, 0, 64, 64, 0x1908, 0x1401, outBuf);
  const rpCall = pmz._calls.find(c => c[0] === 'readPixels');
  assert.ok(rpCall && rpCall[2] >= 768, 'RT-7: DS readPixels must read from top panel (glY >= 768), got y=' + (rpCall && rpCall[2]));

  pmz._calls.length = 0;
  const tex = mainGL.createTexture();
  mainGL.bindTexture(0x0DE1, tex);
  mainGL.copyTexImage2D(0x0DE1, 0, 0x1908, 0, 0, 64, 64, 0);
  const rpCopy = pmz._calls.find(c => c[0] === 'readPixels');
  assert.ok(rpCopy && rpCopy[2] >= 768, 'RT-7: scaled DS copyTexImage2D must read top panel (glY >= 768)');

  // RT-8a: oversize canvas (> maxTexSize 2048) skips texImageCv and falls back to cvReadRGBA + rgbaDownsample
  pmz._calls.length = 0;
  const bigCanvas = { tagName: 'CANVAS', width: 4096, height: 64, _cv: { w: 4096, h: 64 } };
  mainGL.texImage2D(0x0DE1, 0, 0x1908, 0x1908, 0x1401, bigCanvas);
  assert.ok(!pmz._calls.some(c => c[0] === 'texImageCv'), 'RT-8: oversize canvas must skip texImageCv');
  assert.ok(pmz._calls.some(c => c[0] === 'cvReadRGBA'), 'RT-8: oversize canvas must fall back to cvReadRGBA');
  assert.ok(pmz._calls.some(c => c[0] === 'rgbaDownsample' && c[3] === 2048), 'RT-8: oversize canvas must downsample to <= maxTexSize');

  // RT-8b: texImageCv returning 0 (C3-6 refusal contract) falls back to cvReadRGBA instead of returning early
  const origTexCv = pmz.texImageCv;
  pmz.texImageCv = (...a) => { pmz._calls.push(['texImageCv', ...a]); return 0; };
  pmz._calls.length = 0;
  const normalCanvas = { tagName: 'CANVAS', width: 128, height: 128, _cv: { w: 128, h: 128 } };
  mainGL.texImage2D(0x0DE1, 0, 0x1908, 0x1908, 0x1401, normalCanvas);
  assert.ok(pmz._calls.some(c => c[0] === 'texImageCv'), 'RT-8: normal canvas attempts texImageCv');
  assert.ok(pmz._calls.some(c => c[0] === 'cvReadRGBA'), 'RT-8: texImageCv returning 0 must fall back to cvReadRGBA');
  assert.ok(pmz._calls.some(c => c[0] === 'texImage2D'), 'RT-8: texImageCv returning 0 must complete upload via texImage2D');
  pmz.texImageCv = origTexCv;

  // RT-9: cross-context switch invalidates state cache and rebinds _defaultFboId
  mainGL._defaultFboId = 5;
  const prog = mainGL.createProgram();
  mainGL.useProgram(prog);
  mainGL.enable(0x0BE2); // BLEND
  const probeGL = new GLCls({ width: 16, height: 16, style: {} }, {}, { pmz, drawableWidth: 16, drawableHeight: 16, probe: true });
  probeGL.bindFramebuffer(0x8D40, null);
  probeGL.disable(0x0BE2);
  probeGL.useProgram(null);
  pmz._calls.length = 0;
  mainGL.enable(0x0BE2);
  mainGL.useProgram(prog);
  assert.ok(pmz._calls.some(c => c[0] === 'bindFramebuffer' && c[2] === 5), 'RT-9: switching back to mainGL must rebind _defaultFboId');
  assert.ok(pmz._calls.some(c => c[0] === 'enable' && c[1] === 0x0BE2), 'RT-9: mainGL.enable(BLEND) must not short-circuit after probeGL');
  assert.ok(pmz._calls.some(c => c[0] === 'useProgram' && c[1] === prog._id), 'RT-9: mainGL.useProgram must not short-circuit after probeGL');
}

// 10 & 11. RT-10 & RT-11: URL %, #, \, ), .ogg_ fallback, binary FontFace /tmp cleanup
async function testRt10AndRt11UrlAudioFont() {
  const cfgSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '00-config-mem.js'), 'utf8');
  const rpStart = cfgSrc.indexOf('function resolvePath(u)');
  const rpEnd = cfgSrc.indexOf('function touch(buf)');
  const rpCode = cfgSrc.slice(rpStart, rpEnd);
  const existing = new Set(['/game/audio/se/Bell#2.ogg']);
  const sb = {
    path: path.posix,
    GAME: '/game',
    vfs: { existsSync: p => existing.has(p) },
  };
  vm.runInNewContext(rpCode, sb);
  assert.strictEqual(sb.resolvePath('img\\pictures\\cg1.png'), '/game/img/pictures/cg1.png', 'RT-10: backslash normalization');
  assert.strictEqual(sb.resolvePath('audio/se/Bell#2.ogg'), '/game/audio/se/Bell#2.ogg', 'RT-10: preserve # when file exists');
  assert.strictEqual(sb.resolvePath('data/Map001.json#frag'), '/game/data/Map001.json', 'RT-10: strip #fragment when literal file missing');

  // FakeXHR malformed % URL does not throw URIError + .ogg_ fallback
  const mediaSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '20-dom-media.js'), 'utf8');
  const xhrStart = mediaSrc.indexOf('function readFileWithAudioFallback(');
  const xhrEnd = mediaSrc.indexOf('function fakeFetch(');
  const readCalls = [];
  const vfsFiles = new Map([['/game/audio/bgm/theme.ogg', Buffer.from('OGGDATA')]]);
  const xhrSb = {
    vfs: { existsSync: p => vfsFiles.has(p) },
    vfsReadQueued: (p, cb) => {
      readCalls.push(p);
      if (vfsFiles.has(p)) return setImmediate(() => cb(null, vfsFiles.get(p)));
      const e = new Error('ENOENT'); e.code = 'ENOENT';
      setImmediate(() => cb(e));
    },
    MEDIA_UNSUPPORTED: /\.(?:avi|wmv)$/i,
    compat: () => {},
    resolvePath: u => '/game/' + String(u).replace(/^\/+/, ''),
    warnOnce: () => {},
    addL: (o, t, f) => { o._h[t] = (o._h[t] || []).concat(f); },
    fire: (o, t) => { if (typeof o['on' + t] === 'function') o['on' + t](); for (const f of (o._h[t] || [])) f(); },
    DOMParser: class {},
  };
  vm.runInNewContext(mediaSrc.slice(xhrStart, xhrEnd) + '\nthis.FakeXHR = FakeXHR;', xhrSb);

  // Missing audio with literal '%' must fire error with status 404 (no uncaught URIError)
  const xhr1 = new xhrSb.FakeXHR();
  xhr1.open('GET', 'audio/se/100%hit.ogg');
  await new Promise(res => { xhr1.onerror = res; xhr1.send(); });
  assert.strictEqual(xhr1.status, 404, 'RT-10: malformed % URL must cleanly 404 without URIError');

  // .ogg_ fallback to decrypted .ogg
  const xhr2 = new xhrSb.FakeXHR();
  xhr2.open('GET', 'audio/bgm/theme.ogg_');
  await new Promise(res => { xhr2.onload = res; xhr2.send(); });
  assert.strictEqual(xhr2.status, 200, 'RT-10: .ogg_ must fall back to .ogg');
  assert.strictEqual(xhr2.responseText, 'OGGDATA');

  // RT-10 + RT-11: FontFace url("...Font(1).ttf") & binary temp font cleanup
  const canvas2d = require(path.join(REPO, 'beta', 'pmzrt', 'canvas2d.js'));
  const addedPaths = [];
  let failNext = true;
  const c2d = canvas2d.create({
    pmz: {
      fontAdd: p => {
        addedPaths.push(p);
        if (failNext) { failNext = false; return ''; }
        return 'RealFont';
      },
      fontMap: () => {},
    },
    FakeElement: class {},
    resolvePath: u => '/resolved/' + u,
    pid: process.pid,
  });

  // Quoted URL with ')'
  const fParen = new c2d.FontFace('TestFont', 'url("fonts/GameFont(1).ttf")');
  failNext = false;
  await fParen.load();
  assert.strictEqual(addedPaths[addedPaths.length - 1], '/resolved/fonts/GameFont(1).ttf', 'RT-10: url("...Font(1).ttf") must not truncate at )');

  // _resolvedPath skips double resolvePath/decode
  const fPre = new c2d.FontFace('PreFont', 'url("/abs/My%25Font(1).ttf")', { _resolvedPath: '/abs/My%25Font(1).ttf' });
  await fPre.load();
  assert.strictEqual(addedPaths[addedPaths.length - 1], '/abs/My%25Font(1).ttf', 'RT-10: _resolvedPath must skip second decode');

  // Binary FontFace failure -> immediately unlinks temp file
  failNext = true;
  const fFail = new c2d.FontFace('BadBin', new Uint8Array([1, 2, 3, 4]));
  let failed = false;
  try { await fFail.load(); } catch (_) { failed = true; }
  assert.ok(failed, 'RT-11: failed binary FontFace must reject');
  const failTmp = addedPaths[addedPaths.length - 1];
  assert.strictEqual(fs.existsSync(failTmp), false, 'RT-11: failed binary FontFace must immediately unlink temp .font');

  // Binary FontFace success -> kept until cleanupTmpFonts()
  failNext = false;
  const fOk = new c2d.FontFace('OkBin', new Uint8Array([5, 6, 7, 8]));
  await fOk.load();
  const okTmp = addedPaths[addedPaths.length - 1];
  assert.strictEqual(fs.existsSync(okTmp), true, 'RT-11: loaded binary FontFace temp file exists while running');
  c2d.cleanupTmpFonts();
  assert.strictEqual(fs.existsSync(okTmp), false, 'RT-11: cleanupTmpFonts must unlink loaded temp .font');
}

// 12. PT-1: event-dep-index non-vanilla bypass + plugin-wrapped setValue preservation
function testPt1EventDepIndex() {
  const src = fs.readFileSync(path.join(REPO, 'patches', 'src', 'common', 'event-dep-index.js'), 'utf8');
  let refreshCount = 0;
  let pluginVarCalls = 0;

  function Game_Map() { this._events = [{ event: () => ({ pages: [{ conditions: { switch1Valid: true, switch1Id: 1 } }] }) }]; }
  Game_Map.prototype.setupEvents = function() {};
  Game_Map.prototype.requestRefresh = function() { refreshCount++; };

  function Game_Event() {}
  const origMeets = function(page) { return !!page; };
  // Plugin already wrapped meetsConditions BEFORE PocketMZ_Handheld loads
  Game_Event.prototype.meetsConditions = function(page) {
    return origMeets.call(this, page) && true;
  };
  Game_Event.prototype.refresh = function() { var i = this.findProperPageIndex(); if (i >= 0) this.setupPage(); };

  function Game_Switches() { this._data = []; }
  Game_Switches.prototype.setValue = function(id, v) { this._data[id] = v; gm.requestRefresh(); };

  function Game_Variables() { this._data = [null, 10]; }
  const baseVarSet = function(id, v) { this._data[id] = v; gm.requestRefresh(); };
  // Plugin wrapped Game_Variables.prototype.setValue BEFORE PocketMZ_Handheld loads
  Game_Variables.prototype.setValue = function(id, v) {
    pluginVarCalls++;
    return baseVarSet.call(this, id, v);
  };

  const gm = new Game_Map();
  const sb = {
    window: null,
    process: { env: {} },
    Game_Map, Game_Event, Game_Switches, Game_Variables,
    $dataSystem: { switches: [null, 's1', 's2'], variables: [null, 'v1', 'v2'] },
    $dataCommonEvents: [],
    $gameMap: gm,
  };
  sb.window = sb;
  vm.runInNewContext('(() => {\n' + src + '\n})();', sb);

  gm.setupEvents();
  const gs = new Game_Switches();
  gs.setValue(2, true); // switch 2 is NOT in page conditions, but meetsConditions is non-vanilla -> MUST NOT drop refresh!
  assert.strictEqual(refreshCount, 1, 'PT-1: non-vanilla meetsConditions must disable dep-index skip and allow requestRefresh');

  const gv = new Game_Variables();
  gv.setValue(1, 10); // same value: plugin wrapper MUST still run, while redundant requestRefresh is suppressed
  assert.strictEqual(pluginVarCalls, 1, 'PT-1: plugin-wrapped Game_Variables.setValue must not be short-circuited');
  assert.strictEqual(refreshCount, 1, 'PT-1: unchanged plugin-wrapped setValue must still suppress redundant requestRefresh');
}

// 13. PT-2: IMG_CACHE uses rfs (VFS) for srcStat / dims / prebuild & mkdirSync(pageDir) in prepare()
function testPt2ImgCacheVfs() {
  for (const rel of ['patches/src/handheld-mz/30-img-scale.js', 'patches/src/handheld-mv/20-img-scale.js']) {
    const src = fs.readFileSync(path.join(REPO, rel), 'utf8');
    assert.ok(src.includes('C.rfs = (window.require && window.require("fs")) || C.fs;'), `${rel}: must resolve rfs via window.require("fs")`);
    assert.ok(src.includes('rfs.statSync(C.path.join(C.pageDir, srcFile(rel.full)))'), `${rel}: srcStat must use rfs`);
    assert.ok(src.includes('(IMG_CACHE.rfs || IMG_CACHE.fs).readdirSync('), `${rel}: prebuild must scan img dirs via rfs`);
    assert.ok(src.includes('fs.mkdirSync(C.pageDir, { recursive: true })'), `${rel}: C.prepare must ensure pageDir exists`);
  }
}

// 14. PT-3: MZ loadImages unconditional override removed; scoped to PANDA_ResourcePreLoad with null guard
function testPt3LoadImagesScoped() {
  const icSrc = fs.readFileSync(path.join(REPO, 'patches', 'src', 'handheld-mz', '10-input-cache.js'), 'utf8');
  assert.ok(!icSrc.includes('Game_Interpreter.prototype.loadImages ='), 'PT-3: 10-input-cache.js must not unconditionally overwrite loadImages');

  const pandaSrc = fs.readFileSync(path.join(REPO, 'patches', 'src', 'fixes', '05-panda-resource-preload.js'), 'utf8');
  let loadCalls = 0, seenLen = 0;
  function Game_Interpreter() { this._list = null; }
  Game_Interpreter.prototype.loadImages = function() { loadCalls++; seenLen = this._list ? this._list.length : -1; };
  const runPanda = (installed) => {
    loadCalls = 0; seenLen = 0;
    const giProto = { loadImages: function() { loadCalls++; seenLen = this._list ? this._list.length : -1; } };
    const sb = {
      window: null,
      process: { env: {} },
      hasPlugin: n => installed && n === 'PANDA_ResourcePreLoad',
      AudioManager: { preloadAudio: () => {} },
      Game_Interpreter: { prototype: giProto },
    };
    sb.window = sb;
    vm.runInNewContext(pandaSrc, sb);
    return giProto.loadImages;
  };

  const nonPandaFn = runPanda(false);
  assert.ok(!nonPandaFn._pmzPandaCap, 'PT-3: non-PANDA game must leave loadImages untouched');

  const pandaFn = runPanda(true);
  assert.ok(pandaFn._pmzPandaCap, 'PT-3: PANDA game must install capped loadImages');
  pandaFn.call({ _list: null });
  assert.strictEqual(loadCalls, 0, 'PT-3: null _list must return safely without throwing');
  const bigList = new Array(350).fill({ code: 0 });
  const holder = { _list: bigList };
  pandaFn.call(holder);
  assert.strictEqual(seenLen, 200, 'PT-3: PANDA loadImages must cap list to 200');
  assert.strictEqual(holder._list, bigList, 'PT-3: original _list reference must be restored');
}

// 15. PT-4: DS single-source speed + msgMode in instantKeys + setLiveSplitFocus key release
function testPt4DualSpeedAndLiveSplit() {
  const dsSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '45-dualscreen.js'), 'utf8');
  assert.ok(!dsSrc.includes('function dualHookSpeed'), 'PT-4: dualHookSpeed must be removed');
  assert.ok(!dsSrc.includes('_pmzDualSpeed'), 'PT-4: SceneManager.updateMain speed hook must be removed');
  assert.ok(dsSrc.includes('function dualGetSpeed()') && dsSrc.includes('function dualSetSpeed('),
    'PT-4: bottom bar and quick bar must share PMZ_CHEATS speed source');

  const uiSrc = fs.readFileSync(path.join(REPO, 'patches', 'src', 'menu', '20-menu-ui.js'), 'utf8');
  assert.ok(uiSrc.includes('new Set(["speed", "msgMode",'), 'PT-4: instantKeys must use "msgMode" instead of "fastForward"');
  assert.ok(!uiSrc.includes('"fastForward", "fullHeal"'), 'PT-4: obsolete fastForward key must not remain in instantKeys');
  assert.ok(!/if \(isLiveSplitActive\(\)\) \{ liveSplitFocus = "game";/.test(uiSrc), 'PT-4: Escape handlers must call setLiveSplitFocus("game")');
  const setFocusBlock = uiSrc.slice(uiSrc.indexOf('const setLiveSplitFocus ='), uiSrc.indexOf('const toggleLiveSplitFocus ='));
  assert.ok(setFocusBlock.includes('__pmzReleaseInputKeys') && setFocusBlock.includes('Input.clear()') && setFocusBlock.includes('TouchInput.clear()'),
    'PT-4: setLiveSplitFocus must clear host keys, Input, and TouchInput');
}

// 16. PT-5: MV window reuse vanilla guard & persistent window protection
function testPt5MvWindowReuseAndPersistent() {
  const w40 = fs.readFileSync(path.join(REPO, 'patches', 'src', 'handheld-mv', '40-window-scale-tilemap.js'), 'utf8');
  const w50 = fs.readFileSync(path.join(REPO, 'patches', 'src', 'handheld-mv', '50-reqimg-render.js'), 'utf8');
  const w30 = fs.readFileSync(path.join(REPO, 'patches', 'src', 'handheld-mv', '30-windows-gc.js'), 'utf8');
  assert.ok(w30.includes('_mvWinVanilla._refreshCursor') && w40.includes('window._pmzWinScale = winScale'),
    'PT-5: 30-windows-gc must record vanilla flags before wrapping and 40-window-scale-tilemap must expose _pmzWinScale');
  assert.ok(w50.includes('b._pmzCS || 0') && w50.includes('_mvWinVanilla[fn]'),
    'PT-5: 50-reqimg-render must gate reuse drawers on vanilla check and verify _pmzCS');
  assert.ok(!w50.includes('_pmzWinClean'), 'PT-5: Scene_Base.terminate blanket window clear must be removed');
  assert.ok(w30.includes('w._windowCursorSprite && w._windowCursorSprite.bitmap'),
    'PT-5: 30-windows-gc must include _windowCursorSprite in !keep.has(w) cleanup');
}

// 17. PT-6: MZ clippedRender rejects children with enabled filters or _mask
function testPt6MzClippedRenderFilters() {
  const src = fs.readFileSync(path.join(REPO, 'patches', 'src', 'handheld-mz', '20-render-windows.js'), 'utf8');
  const start = src.indexOf('// 14. Window contents clipped');
  const end = src.indexOf('// 15. Window backgrounds');
  const snippet = src.slice(start, end);

  let stockCalls = 0, scissorCalls = 0;
  class AlphaFilter { constructor() { this.alpha = 1; } }
  function Window() {}
  Window.prototype._createClientArea = function() {
    this._clientArea = {
      visible: true, worldAlpha: 1, renderable: true, _mask: null,
      filters: [new AlphaFilter()],
      filterArea: { x: 0, y: 0, width: 200, height: 100 },
      worldTransform: { b: 0, c: 0 },
      children: [],
      _render: () => {},
    };
  };
  const sb = {
    window: null,
    Window,
    PIXI: {
      BLEND_MODES: { NORMAL: 0 },
      filters: { AlphaFilter },
      Container: { prototype: { render: () => { stockCalls++; } } },
    },
  };
  sb.window = sb;
  vm.runInNewContext('(() => {\n' + snippet + '\n})();', sb);

  const renderer = {
    renderTexture: { current: null },
    mask: { maskStack: [] },
    resolution: 1,
    view: { height: 624 },
    batch: { flush: () => {} },
    gl: { SCISSOR_TEST: 0x0C11, enable: () => { scissorCalls++; }, scissor: () => {}, disable: () => {} },
  };
  const win = new Window();
  win._createClientArea();
  // Child with enabled ColorFilter (e.g. TPB Sprite_Gauge flashing) -> MUST fall back to stock containerRender
  win._clientArea.children = [{ visible: true, blendMode: 0, filters: [{ enabled: true }], render: () => {} }];
  win._clientArea.render(renderer);
  assert.strictEqual(stockCalls, 1, 'PT-6: enabled child filter must fall back to containerRender');
  assert.strictEqual(scissorCalls, 0, 'PT-6: must NOT enable GL_SCISSOR_TEST with active child filter');

  // Child with disabled filter -> allowed to use scissor fast path
  win._clientArea.children = [{ visible: true, blendMode: 0, filters: [{ enabled: false }], render: () => {} }];
  win._clientArea.render(renderer);
  assert.strictEqual(scissorCalls, 1, 'PT-6: disabled child filter may use scissor fast path');

  // Child with _mask -> MUST fall back to stock containerRender
  win._clientArea.children = [{ visible: true, blendMode: 0, _mask: {}, render: () => {} }];
  win._clientArea.render(renderer);
  assert.strictEqual(stockCalls, 2, 'PT-6: child _mask must fall back to containerRender');
}

// 18. PT-7: MV DTextPicture dynamic \V[n] expansion and fallback
function testPt7MvDTextPicture() {
  const src = fs.readFileSync(path.join(REPO, 'patches', 'src', 'fixes', '15-dtext-picture.js'), 'utf8');
  let var15 = 100;
  let dynDraws = 0;
  function Game_Picture() { this._name = ''; this.dTextInfo = { value: 'Gold: \\V[15] G' }; }
  Game_Picture.prototype.show = function() { this._name = 'orig_show'; };
  Game_Picture.prototype.updateDTextVariable = function() { this._name = 'tick_' + (++dynDraws); };
  function Sprite_Picture(pic) { this._pic = pic; this.dTextInfo = pic.dTextInfo; this.bitmap = null; }
  Sprite_Picture.prototype.picture = function() { return this._pic; };
  Sprite_Picture.prototype.makeDynamicBitmap = function() {
    this.bitmap = { __canvas: { width: 100, height: 32 }, tag: 'v' + var15 };
  };
  const sb = {
    window: null,
    process: { env: {} },
    hasPlugin: n => n === 'DTextPicture',
    PluginManager: { parameters: () => ({}) },
    Game_Picture, Sprite_Picture,
    Scene_Base: { prototype: { terminate: () => {} } },
    SceneManager: {
      getHiddenWindow: () => ({
        convertEscapeCharacters: s => String(s).replace(/\\V\[15\]/g, String(var15)),
      }),
    },
  };
  sb.window = sb;
  vm.runInNewContext(src, sb);

  const pic = new Game_Picture();
  pic.show();
  const n1 = pic._name;
  assert.ok(n1.includes('Gold: 100 G'), 'PT-7: MV DTextPicture must expand \\V[15] in _name');

  const sp = new Sprite_Picture(pic);
  sp.makeDynamicBitmap();
  assert.strictEqual(sp.bitmap.tag, 'v100');

  var15 = 250;
  pic.updateDTextVariable();
  const n2 = pic._name;
  assert.notStrictEqual(n2, n1, 'PT-7: changing variable must change _name');
  assert.ok(n2.includes('Gold: 250 G'));
  sp.makeDynamicBitmap();
  assert.strictEqual(sp.bitmap.tag, 'v250', 'PT-7: makeDynamicBitmap must not return stale cached v100 bitmap');

  // When hiddenWindow cannot expand \V[15], must NOT overwrite updateDTextVariable _name
  sb.SceneManager.getHiddenWindow = () => null;
  pic.updateDTextVariable();
  assert.ok(pic._name.startsWith('tick_'), 'PT-7: unexpandable template must preserve plugin _name');
}

// 19. PT-8: LL_StandingPicture precise interception with real empty Bitmap
function testPt8LlStandingPicture() {
  const src = fs.readFileSync(path.join(REPO, 'patches', 'src', 'fixes', '26-ll-standing-picture.js'), 'utf8');
  const loadedByOrig = [];
  const emptyBmp = { isRealEmpty: true, baseTexture: {} };
  const sb = {
    window: null,
    process: { env: {} },
    console: { log: () => {} },
    hasPlugin: n => n === 'LL_StandingPictureMV',
    PluginManager: {
      _parameters: {
        ll_standingpicturemv: {
          sPictures: JSON.stringify([JSON.stringify({ id: '1', imageName: 'stand_hero' })]),
        },
      },
    },
    ImageManager: {
      _emptyBitmap: emptyBmp,
      loadPicture: name => { loadedByOrig.push(name); return { name, baseTexture: {} }; },
    },
    Scene_Boot: {
      loadSystemImages: function() {
        this._ll = sb.ImageManager.loadPicture('stand_hero');
        this._other = sb.ImageManager.loadPicture('Title_Sub');
      },
      prototype: {},
    },
  };
  sb.window = sb;
  vm.runInNewContext(src, sb);

  sb.Scene_Boot.loadSystemImages();
  assert.strictEqual(sb.Scene_Boot._ll, emptyBmp, 'PT-8: sPictures entry must return real empty Bitmap');
  assert.strictEqual(sb.Scene_Boot._other.name, 'Title_Sub', 'PT-8: coexisting plugin picture must pass through');
  assert.deepStrictEqual(loadedByOrig, ['Title_Sub'], 'PT-8: origLoadPic must run for non-LL picture only');
}

// 20. PT-9: MZ protectedUrls & battle release after battle end vs push subscene
function testPt9MzBattleRelease() {
  const icSrc = fs.readFileSync(path.join(REPO, 'patches', 'src', 'handheld-mz', '10-input-cache.js'), 'utf8');
  const btSrc = fs.readFileSync(path.join(REPO, 'patches', 'src', 'handheld-mz', '50-loadimg-battle.js'), 'utf8');

  class Scene_Base { create() {} }
  class Scene_Battle extends Scene_Base { create() {} terminate() {} }
  class Scene_Map extends Scene_Base { create() {} }
  const destroyed = [];
  const mkBmp = name => ({ isReady: () => true, width: 100, height: 100, destroy: () => destroyed.push(name) });

  const sb = {
    window: null,
    process: { env: {} },
    IMAGE_BUDGET_PX: 1e9,
    runGc: () => {},
    Utils: { encodeURI: s => s },
    Input: {},
    Graphics: { _createPixiApp: () => {} },
    ColorFilter: { prototype: {} },
    Game_Interpreter: { prototype: { loadImages: () => {} } },
    Scene_Base,
    Scene_Battle,
    Scene_Map,
    SceneManager: { _scene: null, _nextScene: null, _stack: [] },
    ImageManager: {
      _cache: { 'img/tilesets/A1.png': mkBmp('A1') },
      loadBitmapFromUrl: u => u,
      clear: () => {},
    },
    $gameMap: {
      mapId: () => 1, tileset: () => ({ tilesetNames: ['A1'] }), parallaxName: () => '',
      events: () => [], battleback1Name: () => 'Grass', battleback2Name: () => 'Forest',
    },
    $gamePlayer: { characterName: () => '', followers: () => ({ _data: [] }) },
    $gameScreen: { _pictures: [] },
    $gameTroop: { members: () => [{ battlerName: () => 'Slime' }] },
    $gameParty: { members: () => [] },
    setTimeout: () => {},
    setInterval: () => {},
  };
  sb.window = sb;
  vm.runInNewContext('(() => {\n' + icSrc + '\n' + btSrc + '\n})();', sb);

  const battle = new Scene_Battle();
  sb.SceneManager._scene = battle;
  battle.create();
  sb.ImageManager._cache['img/enemies/Slime.png'] = mkBmp('Slime');
  sb.ImageManager._cache['img/battlebacks1/Grass.png'] = mkBmp('Grass');

  // Push subscene during battle (_stack contains Scene_Battle) -> MUST NOT free
  sb.SceneManager._stack = [Scene_Battle];
  sb.SceneManager._nextScene = {};
  battle.terminate();
  assert.ok(sb.ImageManager._cache['img/enemies/Slime.png'], 'PT-9: push subscene must keep battle enemies');
  assert.strictEqual(destroyed.length, 0);

  // Leave battle to Scene_Map (_stack has no Scene_Battle) -> MUST free enemies & battlebacks
  sb.SceneManager._stack = [];
  sb.SceneManager._nextScene = new Scene_Map();
  battle.terminate();
  assert.strictEqual(sb.ImageManager._cache['img/enemies/Slime.png'], undefined, 'PT-9: leaving battle must free Slime');
  assert.strictEqual(sb.ImageManager._cache['img/battlebacks1/Grass.png'], undefined, 'PT-9: leaving battle must free battleback1');
  assert.ok(sb.ImageManager._cache['img/tilesets/A1.png'], 'PT-9: map tileset must remain protected');
}

// 21. PT-10: map-json-cache guards non-text/other-URL XHR and plugin-wrapped loadDataFile/onXhrLoad
async function testPt10MapJsonCache() {
  const src = fs.readFileSync(path.join(REPO, 'patches', 'src', 'common', 'map-json-cache.js'), 'utf8');

  // Case A: plugin-wrapped DataManager.onXhrLoad disables fast cache hit
  let pluginOnXhrCalls = 0;
  class MockXHR {
    constructor() { this._ls = []; this.status = 200; this.responseType = ''; }
    open(m, u) { this._u = u; }
    overrideMimeType() {}
    addEventListener(t, f) { this._ls.push([t, f]); }
    send() {
      this.responseText = '{"map":1}';
      if (this.onload) this.onload();
      for (const [t, f] of this._ls) if (t === 'load') f();
    }
  }
  const origOnXhr = function(xhr, name) { sbA[name] = JSON.parse(xhr.responseText); this.onLoad(sbA[name]); };
  const sbA = {
    window: null,
    process: { env: {} },
    XMLHttpRequest: MockXHR,
    setTimeout,
    DataManager: {
      loadDataFile: function(name, srcFile) {
        const xhr = new sbA.XMLHttpRequest();
        const url = 'data/' + srcFile;
        xhr.open('GET', url);
        xhr.onload = () => this.onXhrLoad(xhr, name, srcFile, url);
        xhr.send();
      },
      onXhrLoad: function(xhr, name, srcFile, url) {
        pluginOnXhrCalls++;
        return origOnXhr.call(this, xhr, name, srcFile, url);
      },
      onLoad: () => {},
    },
  };
  sbA.window = sbA;
  vm.runInNewContext('(() => {\n' + src + '\n})();', sbA);
  sbA.DataManager.loadDataFile('$dataMap', 'Map001.json');
  sbA.DataManager.loadDataFile('$dataMap', 'Map001.json');
  assert.strictEqual(pluginOnXhrCalls, 2, 'PT-10: plugin-wrapped onXhrLoad must bypass MAP_TEXT fast path');
  assert.strictEqual(sbA.PMZ_MAP_TEXT.hits, 0);

  // Case B: vanilla loadDataFile + companion binary XHR does not access responseText or corrupt cache
  class StrictXHR {
    constructor() { this._ls = []; this.status = 200; this.responseType = ''; }
    open(m, u) { this._u = u; }
    addEventListener(t, f) { this._ls.push([t, f]); }
    get responseText() {
      if (this.responseType && this.responseType !== 'text') throw new Error('InvalidStateError');
      return this._txt;
    }
    send() {
      for (const [t, f] of this._ls) if (t === 'load') f();
    }
  }
  const sbB = {
    window: null,
    process: { env: {} },
    XMLHttpRequest: StrictXHR,
    setTimeout,
    DataManager: {
      loadDataFile: function(name, srcFile) {
        const xhr = new sbB.XMLHttpRequest();
        const url = 'data/' + srcFile;
        xhr.open('GET', url);
        xhr._txt = '{"events":[1]}';
        xhr.send();
        // Companion binary XHR & unrelated JSON XHR
        const bin = new sbB.XMLHttpRequest();
        bin.responseType = 'arraybuffer';
        bin.open('GET', 'data/MapMeta.bin');
        bin.send();
        const other = new sbB.XMLHttpRequest();
        other.open('GET', 'data/Other.json');
        other._txt = '{"wrong":true}';
        other.send();
      },
      onLoad: () => {},
    },
  };
  sbB.window = sbB;
  vm.runInNewContext('(() => {\n' + src + '\n})();', sbB);
  sbB.DataManager.loadDataFile('$dataMap', 'Map002.json');
  assert.strictEqual(sbB.PMZ_MAP_TEXT.src, 'Map002.json');
  assert.strictEqual(sbB.PMZ_MAP_TEXT.text, '{"events":[1]}', 'PT-10: companion binary/other XHR must not throw or overwrite MAP_TEXT');
}

// 22. PT-11: ApngPicture CachePolicy=1 preserved on destroyApng & unique tmp suffix
function testPt11ApngPicture() {
  const src = fs.readFileSync(path.join(REPO, 'patches', 'src', 'fixes', '06-apng-picture.js'), 'utf8');
  assert.ok(src.includes('p + ".tmp." + process.pid + "." + tmpSeq'), 'PT-11: disk cache tmp path must include unique sequence');

  let stopped = 0, texDestroyed = 0;
  const makeSp = (policy) => ({
    pixiApngOption: { CachePolicy: policy },
    pixiApng: {
      stop: () => { stopped++; },
      textures: [{ baseTexture: { width: 64, height: 64 }, destroy: () => { texDestroyed++; } }],
      frames: [{}],
    },
  });
  const cachedSp = makeSp(1);
  const uncachedSp = makeSp(0);
  const loader = {
    _cachePolicy: { hero: 2 },
    _spriteCache: { hero: cachedSp },
    _isNeedCache: n => n === 'hero',
    createSprite: n => (n === 'hero' ? cachedSp : uncachedSp),
  };
  function Sprite() {}
  Sprite.prototype.removeApng = function() {};
  Sprite.prototype.destroyApng = function() { this._apngSprite = null; };
  const sb = {
    window: null,
    process: { env: {} },
    hasPlugin: n => n === 'ApngPicture',
    SceneManager: {
      setupApngLoaderIfNeed: function() { this._apngLoaderPicture = loader; },
    },
    Sprite,
  };
  sb.window = sb;
  vm.runInNewContext(src, sb);

  sb.SceneManager.setupApngLoaderIfNeed();
  assert.strictEqual(loader._cachePolicy.hero, 1, 'PT-11: CachePolicy=2 downgraded to 1');
  loader.createSprite('hero');

  const s1 = new Sprite();
  s1._apngSprite = cachedSp;
  s1.destroyApng();
  assert.strictEqual(stopped, 1, 'PT-11: cached sprite destroyApng must stop ticker');
  assert.strictEqual(texDestroyed, 0, 'PT-11: cached sprite destroyApng must NOT destroy textures');
  assert.strictEqual(cachedSp.pixiApng.textures.length, 1);

  const s2 = new Sprite();
  s2._apngSprite = uncachedSp;
  s2.destroyApng();
  assert.strictEqual(texDestroyed, 1, 'PT-11: uncached CachePolicy=0 sprite must still be released');
}

// 23. PT-12 & PT-13: jumpToCleanTitle, writeFileAtomic, active window rebuild, 111_InputForm MZ okSw
function testPt12AndPt13() {
  const hSrc = fs.readFileSync(path.join(REPO, 'patches', 'src', 'menu', '00-header.js'), 'utf8');
  const uSrc = fs.readFileSync(path.join(REPO, 'patches', 'src', 'menu', '20-menu-ui.js'), 'utf8');
  const sgSrc = fs.readFileSync(path.join(REPO, 'patches', 'src', 'menu', '15-save-guard.js'), 'utf8');

  assert.ok(hSrc.indexOf('const writeFileAtomic =') < hSrc.indexOf('const save = key =>'),
    'PT-12: writeFileAtomic must be hoisted above save()');
  assert.ok(hSrc.includes('writeFileAtomic(SETTINGS, JSON.stringify(diskSet, null, 1), false)'), 'PT-12: pocketmz.json must use writeFileAtomic');
  assert.ok(hSrc.includes('writeFileAtomic(f, payload, false)'), 'PT-12: pmz-autosave.json must use writeFileAtomic');
  assert.ok(uSrc.includes('writeFileAtomic(GPTK, serializeGptk(), false)'), 'PT-12: pocketmz.gptk must use writeFileAtomic');
  assert.ok(sgSrc.includes('if (typeof writeFileAtomic === "function")'), 'PT-12: 15-save-guard atomicWriteSave must reuse writeFileAtomic');

  assert.ok(uSrc.includes('const jumpToCleanTitle = () => {'), 'PT-12: jumpToCleanTitle helper must exist');
  const jBlock = uSrc.slice(uSrc.indexOf('const jumpToCleanTitle ='), uSrc.indexOf('let pendingTitleAfterRestore ='));
  assert.ok(jBlock.includes('autoLoaded = true;') && jBlock.includes('AudioManager.stopAll()') && jBlock.includes('SceneManager._stack.length = 0') && jBlock.includes('SceneManager.goto(Scene_Title)'),
    'PT-12: jumpToCleanTitle must suppress autoLoad, stopAll audio, clear _stack, and goto Scene_Title');
  assert.ok(uSrc.includes('if (cmd === "title") { if (!open && canPush() && !sceneIs("Scene_Title")) jumpToCleanTitle(); return; }'),
    'PT-12: command("title") must use jumpToCleanTitle()');

  // PT-13a: renderScale hot-switch rebuilds mismatched scene windows
  for (const rel of ['patches/src/handheld-mz/20-render-windows.js', 'patches/src/handheld-mv/10-input-audio-fps.js']) {
    const rsSrc = fs.readFileSync(path.join(REPO, rel), 'utf8');
    assert.ok(rsSrc.includes('rebuildActiveWindows()'), `${rel}: PMZ_applyRenderScale must rebuild active windows`);
  }

  // PT-13b: 111_InputForm MZ okSw passes Number(a.if_switch_id || okSw || 0)
  const ifSrc = fs.readFileSync(path.join(REPO, 'patches', 'src', 'fixes', '13-111-input-form.js'), 'utf8');
  const switches = {};
  const vars = {};
  let regCmdFn = null;
  function Scene_Name() { this._editWindow = { name: () => 'HeroMZ' }; }
  Scene_Name.prototype.create = function() {};
  Scene_Name.prototype.onInputOk = function() {};
  Scene_Name.prototype.terminate = function() {};
  Scene_Name.prototype.popScene = function() {};
  const ifSb = {
    window: null,
    process: { env: {} },
    document: { createElement: () => ({}) },
    hasPlugin: n => n === '111_InputForm',
    PluginManager: {
      parameters: () => ({ 'Switch ID Selected OK': '12' }),
      registerCommand: (p, c, fn) => { if (p === '111_InputForm' && c === 'show') regCmdFn = fn; },
    },
    Scene_Name,
    SceneManager: { push: () => {}, prepareNextScene: () => {} },
    $gameVariables: { value: id => vars[id] || '', setValue: (id, v) => { vars[id] = v; } },
    $gameSwitches: { setValue: (id, v) => { switches[id] = v; } },
    $gameActors: { actor: () => null },
  };
  ifSb.window = ifSb;
  vm.runInNewContext(ifSrc, ifSb);
  ifSb.PluginManager.registerCommand('111_InputForm', 'show', () => {});
  assert.ok(typeof regCmdFn === 'function', 'PT-13: MZ 111_InputForm show command must be wrapped');

  // Case 1: uses plugin parameter okSw=12 when a.if_switch_id omitted
  regCmdFn({ variables_id: '5', max_count: '8' });
  new Scene_Name().onInputOk();
  assert.strictEqual(vars[5], 'HeroMZ');
  assert.strictEqual(switches[12], true, 'PT-13: MZ 111_InputForm must set plugin parameter okSw=12');

  // Case 2: uses command arg a.if_switch_id=19 when provided
  regCmdFn({ variables_id: '6', if_switch_id: '19', max_count: '8' });
  new Scene_Name().onInputOk();
  assert.strictEqual(switches[19], true, 'PT-13: MZ 111_InputForm must honor a.if_switch_id=19');
}

(async () => {
  testRt1VideoVfsAndOrder();
  testRt2NoVaoAttrib0Restore();
  await testRt3WorkerAndVfsProxy();
  testRt4GifWeakRef();
  await testRt5AndRt6WebAudio();
  testRt7Rt8Rt9WebGL();
  await testRt10AndRt11UrlAudioFont();
  testPt1EventDepIndex();
  testPt2ImgCacheVfs();
  testPt3LoadImagesScoped();
  testPt4DualSpeedAndLiveSplit();
  testPt5MvWindowReuseAndPersistent();
  testPt6MzClippedRenderFilters();
  testPt7MvDTextPicture();
  testPt8LlStandingPicture();
  testPt9MzBattleRelease();
  await testPt10MapJsonCache();
  testPt11ApngPicture();
  testPt12AndPt13();
  console.log('[test-r3-batch2-audit] ALL PASS (19 suites)');
})().catch(e => {
  console.error(e);
  process.exit(1);
});
