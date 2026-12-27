'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const REPO = path.resolve(__dirname, '..');

function makePmzTracker() {
  const calls = [];
  const caps = { 0x0BE2: false, 0x0C11: false, 0x0B71: false, 0x0B90: false, 0x0B44: false };
  let curProg = 0, curUnit = 0, curFb = 0;
  let seq = 10;
  const pmz = {
    calls,
    getString: () => 'Mesa Mali-G52 r1 (Panfrost)',
    getShaderPrecisionFormat: () => [127, 127, 23],
    getParameter: () => 0,
    cvUploadStats: () => ({ hasBgra: true }),
    setOrphan: () => {},
    createBuffer: () => ++seq,
    deleteBuffer: id => calls.push(['deleteBuffer', id]),
    bindBuffer: (t, id) => calls.push(['bindBuffer', t, id]),
    bufferData: (...a) => calls.push(['bufferData', ...a]),
    bufferSubData: (...a) => calls.push(['bufferSubData', ...a]),
    createTexture: () => ++seq,
    deleteTexture: id => calls.push(['deleteTexture', id]),
    bindTexture: (t, id) => calls.push(['bindTexture', t, id]),
    texParameteri: () => {},
    texImage2D: (...a) => calls.push(['texImage2D', ...a]),
    createFramebuffer: () => ++seq,
    deleteFramebuffer: id => calls.push(['deleteFramebuffer', id]),
    bindFramebuffer: (t, id) => { curFb = id; calls.push(['bindFramebuffer', t, id]); },
    framebufferTexture2D: () => {},
    framebufferRenderbuffer: () => {},
    createRenderbuffer: () => ++seq,
    deleteRenderbuffer: id => calls.push(['deleteRenderbuffer', id]),
    bindRenderbuffer: () => {},
    renderbufferStorage: () => {},
    createShader: () => ++seq,
    deleteShader: id => calls.push(['deleteShader', id]),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => 1,
    createProgram: () => ++seq,
    deleteProgram: id => calls.push(['deleteProgram', id]),
    attachShader: () => {},
    bindAttribLocation: () => {},
    linkProgram: () => {},
    getProgramParameter: () => 1,
    getUniformLocation: () => 1,
    uniform1i: () => {},
    uniform1f: () => {},
    uniform2f: () => {},
    uniform4f: (...a) => calls.push(['uniform4f', ...a]),
    createVertexArray: () => ++seq,
    deleteVertexArray: id => calls.push(['deleteVertexArray', id]),
    bindVertexArray: id => calls.push(['bindVertexArray', id]),
    enableVertexAttribArray: () => {},
    disableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    useProgram: id => { curProg = id; calls.push(['useProgram', id]); },
    activeTexture: t => { curUnit = t - 0x84C0; calls.push(['activeTexture', t]); },
    blendFunc: (a, b) => calls.push(['blendFunc', a, b]),
    blendFuncSeparate: (a, b, c, d) => calls.push(['blendFuncSeparate', a, b, c, d]),
    colorMask: () => {},
    clearColor: (r, g, b, a) => calls.push(['clearColor', r, g, b, a]),
    clear: m => calls.push(['clear', m]),
    viewport: (...a) => calls.push(['viewport', ...a]),
    scissor: (...a) => calls.push(['scissor', ...a]),
    enable: c => { caps[c] = true; calls.push(['enable', c]); },
    disable: c => { caps[c] = false; calls.push(['disable', c]); },
    isEnabled: c => { calls.push(['isEnabled_SYNC', c]); return !!caps[c]; },
    getIntegerv: (p, n) => { calls.push(['getIntegerv_SYNC', p]); return new Int32Array(n || 1); },
    getFloatv: (p, n) => { calls.push(['getFloatv_SYNC', p]); return new Float32Array(n || 1); },
    drawArrays: (m, f, c) => calls.push(['drawArrays', m, f, c]),
    _caps: caps,
    _state: () => ({ curProg, curUnit, curFb }),
  };
  return pmz;
}

// 1. Test GL soft-state cache & deduplication + postproc passthrough FBO + empty-frame guard
function testWebglSoftStateAndPostproc() {
  const pmz = makePmzTracker();
  const { WebGLRenderingContext, GL } = require(path.join(REPO, 'beta', 'pmzrt', 'webgl.js'));
  const canvas = { width: 816, height: 624 };
  const gl = new WebGLRenderingContext(canvas, {}, { pmz, drawableWidth: 1024, drawableHeight: 768, es3: true, hasVao: true });

  pmz.calls.length = 0;
  // Duplicate enable/disable/blendFunc/activeTexture/useProgram must short-circuit
  gl.enable(GL.BLEND);
  gl.enable(GL.BLEND);
  gl.enable(GL.BLEND);
  gl.blendFunc(GL.SRC_ALPHA, GL.ONE_MINUS_SRC_ALPHA);
  gl.blendFunc(GL.SRC_ALPHA, GL.ONE_MINUS_SRC_ALPHA);
  gl.activeTexture(GL.TEXTURE1);
  gl.activeTexture(GL.TEXTURE1);
  const prog = gl.createProgram();
  gl.useProgram(prog);
  gl.useProgram(prog);
  assert.strictEqual(gl.isEnabled(GL.BLEND), true);
  assert.strictEqual(gl.isEnabled(GL.SCISSOR_TEST), false);

  assert.strictEqual(pmz.calls.filter(c => c[0] === 'enable' && c[1] === GL.BLEND).length, 1, 'duplicate enable must be skipped');
  assert.strictEqual(pmz.calls.filter(c => c[0] === 'blendFunc').length, 1, 'duplicate blendFunc must be skipped');
  assert.strictEqual(pmz.calls.filter(c => c[0] === 'activeTexture').length, 1, 'duplicate activeTexture must be skipped');
  assert.strictEqual(pmz.calls.filter(c => c[0] === 'useProgram').length, 1, 'duplicate useProgram must be skipped');
  assert.strictEqual(pmz.calls.filter(c => c[0] === 'isEnabled_SYNC').length, 0, 'isEnabled must read soft-state without sync N-API call');

  // Postproc passthrough FBO + Mali clear + disable GL_BLEND on present + dispose on off
  const pp = require(path.join(REPO, 'beta', 'pmzrt', 'postproc.js')).create({
    pmz,
    getGL: () => gl,
    getDrawable: () => ({ width: 1024, height: 768 }),
  });
  assert.strictEqual(pp.active, false);
  pp.setScalePass(true, true);
  assert.strictEqual(pp.active, true);
  assert.strictEqual(pp.mode, 'passthrough');

  pmz.calls.length = 0;
  assert.strictEqual(pp.beginFrame(), true);
  assert.ok(gl._defaultFboId > 0, 'passthrough beginFrame must bind offscreen FBO');
  assert.ok(pmz.calls.some(c => c[0] === 'clear' && (c[1] & 0x4000) !== 0), 'beginFrame must clear offscreen tile buffer for Mali');

  pmz.calls.length = 0;
  assert.strictEqual(pp.present(), true);
  assert.ok(pmz.calls.some(c => c[0] === 'disable' && c[1] === GL.BLEND), 'passthrough present must disable GL_BLEND');
  assert.strictEqual(pmz.calls.filter(c => c[0] === 'isEnabled_SYNC').length, 0, 'postproc.present must use soft-state cache');
  assert.strictEqual(pmz._caps[GL.BLEND], true, 'restored GL_BLEND must match soft-state cache');
  assert.strictEqual(pmz._state().curProg, prog._id, 'restored program must match soft-state cache');

  // Switching back to screen (off) must dispose FBO/texture/renderbuffer
  pmz.calls.length = 0;
  pp.setScalePass(false);
  assert.strictEqual(pp.active, false);
  assert.strictEqual(gl._defaultFboId, 0);
  assert.ok(pmz.calls.some(c => c[0] === 'deleteFramebuffer'), 'disabling scale pass must delete FBO');
  assert.ok(pmz.calls.some(c => c[0] === 'deleteTexture'), 'disabling scale pass must delete texture');
  assert.ok(pmz.calls.some(c => c[0] === 'deleteRenderbuffer'), 'disabling scale pass must delete renderbuffer');

  // Verify empty-frame suppression condition in 10-window-loop-probe.js preserves 51ad85f with passthrough
  const probeSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '10-window-loop-probe.js'), 'utf8');
  assert.ok(probeSrc.includes("(!ppActive || pp.mode === 'passthrough')"), 'empty-frame guard must remain active for passthrough FBO');
}

// 2. Test 3-mode renderScale persistence & hot-switching in PocketMZ_Menu + HandheldMV
function testRenderScaleMenuAndMV() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-rs-test-'));
  const timers = [];
  try {
    const menuSrc = fs.readFileSync(path.join(REPO, 'patches', 'PocketMZ_Menu.js'), 'utf8');
    const mvSrc = fs.readFileSync(path.join(REPO, 'patches', 'PocketMZ_HandheldMV.js'), 'utf8');
    const makeEl = tag => ({
      tagName: String(tag || 'DIV').toUpperCase(), style: {}, children: [], dataset: {}, _ls: {},
      className: '', _tc: '', hidden: false,
      get firstChild() { return this.children[0] || null; },
      get textContent() { return this._tc; },
      set textContent(v) { this._tc = String(v); if (this._tc === '') this.children = []; },
      appendChild(c) { this.children.push(c); return c; },
      querySelector: () => null,
      addEventListener(t, f) { (this._ls[t] || (this._ls[t] = [])).push(f); },
      closest: () => null,
    });
    const listeners = {};
    const renderer = { resolution: 1, gl: {}, rootRenderTarget: { resolution: 1, size: { width: 816, height: 624 } }, resize() {}, render() {}, filterManager: { pushFilter() {}, freePotRenderTarget() {}, pool: {} } };
    const canvas = { width: 816, height: 624, style: {} };
    const sandbox = {
      console, Math, Number, String, Boolean, Array, Object, JSON, Set, Map, RegExp, Error, parseInt, parseFloat, isFinite,
      setTimeout, clearTimeout,
      setInterval: (fn, ms) => { const id = setInterval(fn, ms); timers.push(id); return id; },
      clearInterval,
      nw: { __dirname: tmpDir, App: { quit() {} } },
      process: { env: { POCKETMZ_UI_LANG: 'zh' } },
      require: id => (id === 'fs' ? fs : id === 'path' ? path : {}),
      Utils: { RPGMAKER_NAME: 'MV' },
      $plugins: [],
      ConfigManager: { gkdFrameRate: 60, save() {} },
      Graphics: {
        _width: 816, _height: 624, width: 816, height: 624, _realScale: 1.23,
        _renderer: renderer, _canvas: canvas,
        _centerElement() {}, _updateRenderer() {}, _updateCanvas() {},
        _updateAllElements() { this._updateRenderer(); this._updateCanvas(); },
        render() {},
      },
      PIXI: { Container: function() {}, Sprite: function() {} },
      Bitmap: { prototype: { initialize() {} } },
      SceneManager: { updateScene() {}, updateInputData() {}, _scene: {} },
      Scene_Title: { prototype: { start() {}, create() {} } },
      Input: { clear() {}, update() {} },
      navigator: { language: 'zh-CN' },
      document: { head: makeEl('HEAD'), body: makeEl('BODY'), createElement: makeEl, addEventListener() {} },
      addEventListener(t, f) { (listeners[t] || (listeners[t] = [])).push(f); },
    };
    sandbox.window = sandbox; sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(mvSrc, sandbox);
    vm.runInContext(menuSrc, sandbox);

    assert.strictEqual(sandbox.PMZ_MENU.settings.renderScale, 'screen', 'default renderScale must be screen');
    sandbox.Graphics._updateAllElements();
    assert.strictEqual(renderer.resolution, 1);
    assert.strictEqual(canvas.width, 816);

    // Cycle screen -> native -> 0.75 via menu
    sandbox.PMZ_MENU.show();
    const sendKey = k => { for (const f of (listeners.keydown || [])) f({ key: k, type: 'keydown', preventDefault() {}, stopImmediatePropagation() {} }); };
    // find scale row
    const box = sandbox.document.body.children.find(c => c.id === 'pmzMenu').children[0];
    const rows = [];
    const walk = el => { if (el.className && el.className.includes('row')) rows.push(el.children[0].textContent); for (const c of (el.children || [])) walk(c); };
    walk(box);
    const scaleIdx = rows.findIndex(r => r.includes('渲染分辨率'));
    assert.ok(scaleIdx >= 0);
    for (let i = 0; i < scaleIdx; i++) sendKey('ArrowDown');
    sendKey('Enter'); // -> native
    assert.strictEqual(sandbox.PMZ_MENU.settings.renderScale, 'native');
    assert.strictEqual(renderer.resolution, 1);
    assert.strictEqual(canvas.width, 816);
    assert.strictEqual(sandbox.__pmzRenderScaleMode, 'native');

    sendKey('Enter'); // -> 0.75
    assert.strictEqual(sandbox.PMZ_MENU.settings.renderScale, '0.75');
    assert.strictEqual(renderer.resolution, 0.75);
    assert.strictEqual(canvas.width, 612);
    assert.strictEqual(canvas.height, 468);

    const saved = JSON.parse(fs.readFileSync(path.join(tmpDir, 'pocketmz.json'), 'utf8'));
    assert.strictEqual(saved.renderScale, '0.75', 'renderScale must persist in pocketmz.json');
  } finally {
    for (const id of timers) clearInterval(id);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// 3. Test Mode A lightweight compositing (blank -> scissor+clear, compact -> partial rect, zero sync GL queries)
function testDualscreenModeACompositing() {
  const pmz = makePmzTracker();
  const { WebGLRenderingContext } = require(path.join(REPO, 'beta', 'pmzrt', 'webgl.js'));
  const gl = new WebGLRenderingContext({ width: 816, height: 624 }, {}, { pmz, drawableWidth: 1024, drawableHeight: 1536, es3: true, hasVao: true });
  const dsSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '45-dualscreen.js'), 'utf8');

  const mkCtx = () => ({
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: 'left',
    clearRect() {}, fillRect() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, arc() {}, fill() {}, fillText() {},
    getImageData: () => ({ data: new Uint8Array(1024 * 768 * 4) }),
  });
  const dsSandbox = {
    proc: { env: { PMZ_DUAL_SCREEN: '1', PMZ_WIN_W: '1024', PMZ_WIN_H: '1536' } },
    fs, nowMs: () => 1000, log: () => {}, isMenuOpen: () => false,
    doc: { createElement: () => ({ width: 1024, height: 768, getContext: mkCtx }) },
    pmz, mainGL: gl,
    vmouse: { x: 512, y: 384, left: false, right: false },
    mouseBounds: () => ({ left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768 }),
    ensureMousePos: () => {}, moveMouseTo: () => {}, mousePress: () => {}, mouseRelease: () => {},
  };
  vm.createContext(dsSandbox);
  vm.runInContext(dsSrc, dsSandbox);
  const dsState = vm.runInContext('dualState', dsSandbox);

  // A. Idle Mode A (no cursor feedback) -> compact bottom rect + clear + zero sync GL queries + GL_BLEND disabled + 0 bufferSubData
  pmz.calls.length = 0;
  dsSandbox.dualPresent(true);
  assert.ok(dsState.modeAContentRect && dsState.modeAContentRect.h < 200, 'idle Mode A must use compact bottom rect');
  assert.ok(pmz.calls.some(c => c[0] === 'clear' && (c[1] & 0x4000) !== 0), 'partial Mode A must clear bottom panel first');
  assert.strictEqual(pmz.calls.filter(c => c[0] === 'drawArrays').length, 1, 'partial Mode A must draw 1 compact quad');
  assert.strictEqual(pmz.calls.filter(c => c[0] === 'bufferSubData').length, 0, 'Mode A compositing must emit 0 bufferSubData calls');
  assert.ok(pmz.calls.some(c => c[0] === 'disable' && c[1] === 0x0BE2), 'Mode A quad must disable GL_BLEND');
  assert.strictEqual(pmz.calls.filter(c => c[0] === 'isEnabled_SYNC' || c[0] === 'getIntegerv_SYNC').length, 0, 'dualSaveGLState must emit 0 sync GL queries');

  // B. Blank Mode A (blOff=true) -> 0 drawArrays, only scissor+clear
  dsState.blOff = true;
  dsState.dirty = true;
  pmz.calls.length = 0;
  dsSandbox.dualPresent(true);
  assert.strictEqual(dsState.modeAEmpty, true);
  assert.strictEqual(pmz.calls.filter(c => c[0] === 'drawArrays').length, 0, 'blank Mode A must skip texture quad completely');
  assert.ok(pmz.calls.some(c => c[0] === 'clear'), 'blank Mode A must clear via scissor+clear');
}

// 4. Test separate small FPS canvas/texture in overlay.js (zero 640x480 main canvas redraw on fpsOnlyChange)
function testOverlaySeparateFpsTexture() {
  const overlayMod = require(path.join(REPO, 'beta', 'overlay.js'));
  const clearLogs = [];
  const makeCtx = (w, h, id) => ({
    font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: 'left', textBaseline: 'middle',
    clearRect() { clearLogs.push([id, w, h]); },
    fillRect() {}, strokeRect() {}, beginPath() {}, roundRect() {}, fill() {}, stroke() {},
    moveTo() {}, lineTo() {}, closePath() {},
    measureText: t => ({ width: String(t || '').length * 7 }),
    fillText() {},
  });
  let cCount = 0;
  const doc = {
    body: { children: [] },
    createElement(tag) {
      if (tag === 'canvas') {
        const id = ++cCount === 1 ? 'main' : 'fps';
        const cv = { width: 640, height: 480, getContext: () => makeCtx(cv.width, cv.height, id) };
        return cv;
      }
      return { tagName: 'DIV', style: { cssText: '' }, children: [] };
    },
  };
  const fpsEl = {
    tagName: 'DIV', id: 'pmzFps', hidden: false, textContent: '60 fps',
    style: { cssText: 'position:fixed;left:4px;top:4px;z-index:30', position: 'fixed', left: '4px', top: '4px' },
    children: [],
  };
  doc.body.children.push(fpsEl);

  const ov = overlayMod.create({ doc, W: 640, H: 480 });
  assert.ok(ov.fpsCanvas && ov.fpsCanvas.width === 160 && ov.fpsCanvas.height === 32, 'overlay must expose small 160x32 fpsCanvas');

  clearLogs.length = 0;
  assert.strictEqual(ov.update(), 'draw');
  assert.strictEqual(ov.fpsVisible, true);

  // Now update ONLY FPS text -> must redraw ONLY fpsCanvas, NOT main 640x480 canvas
  clearLogs.length = 0;
  fpsEl.textContent = '59 fps';
  assert.strictEqual(ov.update(), 'draw');
  assert.strictEqual(ov.fpsOnlyChange, true);
  assert.strictEqual(ov.mainCanvasDirty, false, 'fpsOnlyChange must not dirty main overlay canvas');
  assert.strictEqual(clearLogs.filter(c => c[0] === 'main').length, 0, 'fpsOnlyChange must skip main canvas clearRect');
  assert.strictEqual(clearLogs.filter(c => c[0] === 'fps').length, 1, 'fpsOnlyChange must redraw small fpsCanvas');
}

// 5. Test lazy postproc init when PMZ_SHADER='off' + host bridge + 0 bufferSubData in ovDrawDirect
function testLazyPostprocAndOvDrawDirect() {
  const pmz = makePmzTracker();
  pmz.texImageCv = () => 2;
  const { WebGLRenderingContext } = require(path.join(REPO, 'beta', 'pmzrt', 'webgl.js'));
  const canvas = { width: 816, height: 624 };
  const gl = new WebGLRenderingContext(canvas, {}, { pmz, drawableWidth: 1024, drawableHeight: 768, es3: true, hasVao: true });
  const ppMod = require(path.join(REPO, 'beta', 'pmzrt', 'postproc.js'));

  const globalsSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '30-scripts-globals.js'), 'utf8');
  const loopSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '10-window-loop-probe.js'), 'utf8');

  // Verify 10-window-loop-probe.js lazy-inits postproc when wantPass is true even with PMZ_SHADER='off'
  assert.ok(/if\s*\(\s*wantPass\s*\|\|\s*pp\s*\)\s*\{\s*const\s+pInst\s*=\s*ensurePostProc\(\)/.test(loopSrc), '10-window-loop-probe must lazy-init postproc on wantPass');

  let pp = null;
  const ensurePostProc = () => {
    if (!pp) pp = ppMod.create({ pmz, getGL: () => gl, getDrawable: () => ({ width: 1024, height: 768 }), log: () => {}, env: { PMZ_SHADER: 'off' } });
    return pp;
  };
  const defTargets = {};
  const sb = {
    proc: { env: {} },
    pmz, mainGL: gl,
    glInfo: { drawableWidth: 1024, drawableHeight: 768 },
    webgl: { normalizeDisplayMode: m => m || 'fit' },
    ensurePostProc,
    dualGameRegion: () => null,
    def: (k, v) => { defTargets[k] = v; },
    globalThis: {},
    Float32Array, Math, Array, Object,
  };
  // Extract hostRenderScaleMode + ovDrawDirect block from 30-scripts-globals.js
  const hostFnMatch = globalsSrc.match(/let hostRenderScaleMode = '';[\s\S]*?def\('PMZ_applyRenderScaleHost'[\s\S]*?\}\);/);
  assert.ok(hostFnMatch, 'must find hostRenderScaleMode & PMZ_applyRenderScaleHost in 30-scripts-globals.js');
  const ovGlMatch = globalsSrc.match(/let ov = null, ovTexDirty = false, fpsTexDirty = false;[\s\S]*?function ovDrawDirect\(gl, layout\) \{[\s\S]*?\n\}/);
  assert.ok(ovGlMatch, 'must find ovEnsureGL & ovDrawDirect in 30-scripts-globals.js');

  vm.createContext(sb);
  vm.runInContext(hostFnMatch[0] + '\n' + ovGlMatch[0], sb);
  assert.strictEqual(typeof defTargets.PMZ_applyRenderScaleHost, 'function', 'must expose PMZ_applyRenderScaleHost');
  assert.strictEqual(sb.getRenderScaleMode(), 'screen');

  // Switch to native from game sandbox bridge while PMZ_SHADER='off'
  defTargets.PMZ_applyRenderScaleHost('native');
  assert.strictEqual(sb.getRenderScaleMode(), 'native');
  const wantPass = (sb.getRenderScaleMode() === 'native' || sb.getRenderScaleMode() === '0.75');
  assert.strictEqual(wantPass, true);
  if (wantPass || pp) ensurePostProc().setScalePass(wantPass, true);
  assert.ok(pp && pp.active === true, 'pp must become active even when PMZ_SHADER=off');
  pmz.calls.length = 0;
  assert.strictEqual(pp.beginFrame(), true, 'pp.beginFrame must allocate and bind 816x624 FBO');
  assert.ok(gl._defaultFboId > 0, 'gl._defaultFboId must point to FBO');
  assert.ok(pmz.calls.some(c => c[0] === 'texImage2D' && c[4] === 816 && c[5] === 624), 'FBO texture must be 816x624');

  // Switch back to screen -> pp.active becomes false
  defTargets.PMZ_applyRenderScaleHost('screen');
  ensurePostProc().setScalePass(false, true);
  assert.strictEqual(pp.active, false);

  // Test ovDrawDirect: 0 bufferSubData calls, draws only 1 quad when only FPS is visible
  vm.runInContext(`
    ov = {
      W: 640, H: 480,
      canvas: { width: 640, height: 480, _cv: {} },
      fpsCanvas: { width: 160, height: 32, _cv: {} },
      fpsRect: { x: 4, y: 4, w: 160, h: 32 },
      hasMainContent: false,
      fpsVisible: true,
      setTransform: () => {},
    };
    ovTexDirty = true;
    fpsTexDirty = true;
  `, sb);
  pmz.calls.length = 0;
  const layout = sb.ovComputeLayout();
  sb.ovDrawDirect(gl, layout);
  assert.strictEqual(pmz.calls.filter(c => c[0] === 'bufferSubData').length, 0, 'ovDrawDirect init+draw must emit 0 bufferSubData calls');
  assert.strictEqual(pmz.calls.filter(c => c[0] === 'drawArrays').length, 1, 'ovDrawDirect must draw only 1 quad when only FPS is visible');

  // Second frame with main content visible: 0 bufferData, 0 bufferSubData, 2 drawArrays
  vm.runInContext('ov.hasMainContent = true;', sb);
  pmz.calls.length = 0;
  sb.ovDrawDirect(gl, layout);
  assert.strictEqual(pmz.calls.filter(c => c[0] === 'bufferData').length, 0, 'ovDrawDirect steady frame must emit 0 bufferData calls');
  assert.strictEqual(pmz.calls.filter(c => c[0] === 'bufferSubData').length, 0, 'ovDrawDirect steady frame must emit 0 bufferSubData calls');
  assert.strictEqual(pmz.calls.filter(c => c[0] === 'drawArrays').length, 2, 'ovDrawDirect must draw 2 quads when menu+FPS visible');
}

// 6. Test post-present ordering, FBO 0, GL_BLEND, DS top viewport, and single-screen menu+FPS when pp.active === true
function testPostPresentOverlayOrderAndFbo0() {
  const loopSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '10-window-loop-probe.js'), 'utf8');
  const globalsSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '30-scripts-globals.js'), 'utf8');

  // Verify 10-window-loop-probe.js calls overlayFrame AFTER pp.present() (and fullscreen video) for BOTH DS and single-screen when ppActive is true
  assert.ok(/if\s*\(\s*!ppActive(?:\s*&&\s*!hasFsVid)?\s*\)\s*\{\s*try\s*\{\s*ovSwapped\s*=\s*!!overlayFrame\(drew,\s*tStart\)/.test(loopSrc),
    '10-window-loop-probe must skip pre-present overlayFrame when ppActive is true');
  assert.ok(/if\s*\(\s*ppActive\s*\)\s*pp\.present\(\);\s*(?:if\s*\(\s*hasFsVid\s*\)\s*drawFullscreenVideo\(fsVid\);\s*)?if\s*\(\s*ppActive(?:\s*\|\|\s*hasFsVid)?\s*\)\s*\{[\s\S]*?overlayFrame\(drew,\s*tStart,\s*true\)/.test(loopSrc),
    '10-window-loop-probe must run pp.present() before overlayFrame(drew, tStart, true) for all ppActive modes (even when !drew)');

  const pmz = makePmzTracker();
  const drawEvents = [];
  let curFbo = 0;
  let curVp = [0, 0, 0, 0];
  const origBindFb = pmz.bindFramebuffer;
  pmz.bindFramebuffer = (t, id) => { curFbo = id; return origBindFb(t, id); };
  pmz.viewport = (x, y, w, h) => { curVp = [x, y, w, h]; pmz.calls.push(['viewport', x, y, w, h]); };
  const texUploads = [];
  pmz.texImageCv = (t, l, ifmt, f, ty, cv) => { texUploads.push([cv._tag, cv.width, cv.height]); return 2; };
  pmz.drawArrays = (m, f, c) => {
    drawEvents.push({ fbo: curFbo, blend: !!pmz._caps[0x0BE2], scissor: !!pmz._caps[0x0C11], vp: curVp.slice(), count: c });
    pmz.calls.push(['drawArrays', m, f, c]);
  };

  const { WebGLRenderingContext } = require(path.join(REPO, 'beta', 'pmzrt', 'webgl.js'));
  const canvas = { width: 816, height: 624 };
  const gl = new WebGLRenderingContext(canvas, {}, { pmz, drawableWidth: 1024, drawableHeight: 1536, es3: true, hasVao: true });
  const ppMod = require(path.join(REPO, 'beta', 'pmzrt', 'postproc.js'));

  const ovGlMatch = globalsSrc.match(/let ov = null, ovTexDirty = false, fpsTexDirty = false;[\s\S]*?function ovDrawDirect\(gl, layout\) \{[\s\S]*?\n\}/);
  assert.ok(ovGlMatch, 'must find ovEnsureGL & ovDrawDirect');

  for (const cfg of [
    { name: 'ds-native', mode: 'off', scalePass: true, dual: true, hasMain: false },
    { name: 'ds-0.75', mode: 'off', scalePass: true, dual: true, hasMain: false },
    { name: 'ds-crt', mode: 'crt', scalePass: false, dual: true, hasMain: false },
    { name: 'single-native-menu', mode: 'off', scalePass: true, dual: false, hasMain: true },
  ]) {
    drawEvents.length = 0;
    texUploads.length = 0;
    pmz.calls.length = 0;
    const pp = ppMod.create({
      pmz, getGL: () => gl,
      getDrawable: () => ({ width: 1024, height: cfg.dual ? 1536 : 768 }),
      log: () => {}, env: { PMZ_SHADER: cfg.mode },
    });
    if (cfg.mode !== 'off') pp.setMode(cfg.mode);
    pp.setScalePass(cfg.scalePass, true);
    assert.strictEqual(pp.active, true, `${cfg.name}: pp.active must be true`);

    const topReg = { x: 0, y: 0, glY: 768, width: 1024, height: 768 };
    gl._panelRegion = cfg.dual ? topReg : null;
    const sb = {
      proc: { env: {} },
      pmz, mainGL: gl,
      glInfo: { drawableWidth: 1024, drawableHeight: cfg.dual ? 1536 : 768 },
      dualGameRegion: () => (cfg.dual ? topReg : null),
      _spk: null, nowMs: () => 0,
      Float32Array, Math, Array, Object,
    };
    vm.createContext(sb);
    vm.runInContext(ovGlMatch[0], sb);
    vm.runInContext(`
      ov = {
        W: 640, H: 480,
        canvas: { width: 640, height: 480, _cv: { _tag: 'main', width: 640, height: 480 } },
        fpsCanvas: { width: 160, height: 32, _cv: { _tag: 'fps', width: 160, height: 32 } },
        fpsRect: { x: 4, y: 4, w: 160, h: 32 },
        hasMainContent: ${cfg.hasMain},
        fpsVisible: true,
        setTransform: () => {},
      };
      ovTexDirty = ${cfg.hasMain};
      fpsTexDirty = true;
    `, sb);

    // Simulate frame sequence: beginFrame -> game draw -> pp.present() -> ovDrawDirect on FBO 0
    assert.strictEqual(pp.beginFrame(), true);
    assert.ok(gl._defaultFboId > 0, `${cfg.name}: game must draw into offscreen FBO`);
    drawEvents.length = 0;
    texUploads.length = 0;
    pmz.calls.length = 0;

    assert.strictEqual(pp.present(), true, `${cfg.name}: pp.present() must run first`);
    const presentCount = drawEvents.length;
    assert.strictEqual(presentCount, 1, `${cfg.name}: pp.present() draws 1 fullscreen pass`);
    assert.strictEqual(!!pmz._caps[0x0C11], !!gl.isEnabled(0x0C11), `${cfg.name}: pp.present() must not drift GL_SCISSOR_TEST`);

    // Simulate worst-case drifted hardware SCISSOR_TEST=true while gl soft-state=false
    pmz._caps[0x0C11] = true;

    // Now draw FPS / single-screen overlay after pp.present()
    const savedDefFbo = gl._defaultFboId;
    gl._defaultFboId = 0;
    const layout = sb.ovComputeLayout();
    sb.ovDrawDirect(gl, layout);
    gl._defaultFboId = savedDefFbo;

    const ovEvents = drawEvents.slice(presentCount);
    const expectedQuads = cfg.hasMain ? 2 : 1;
    assert.strictEqual(ovEvents.length, expectedQuads, `${cfg.name}: expected ${expectedQuads} overlay quads after pp.present()`);
    for (const ev of ovEvents) {
      assert.strictEqual(ev.fbo, 0, `${cfg.name}: FPS/overlay must draw onto physical FBO 0, not _defaultFboId`);
      assert.strictEqual(ev.blend, true, `${cfg.name}: GL_BLEND must be enabled for FPS/overlay`);
      assert.strictEqual(ev.scissor, false, `${cfg.name}: GL_SCISSOR_TEST must be disabled for FPS/overlay`);
      if (cfg.dual) {
        assert.deepStrictEqual(ev.vp, [0, 768, 1024, 768], `${cfg.name}: DS FPS viewport must target top panel (y=768)`);
      } else {
        assert.deepStrictEqual(ev.vp, [0, 0, 1024, 768], `${cfg.name}: single-screen viewport must match physical screen`);
      }
    }
    assert.strictEqual(pmz.calls.filter(c => c[0] === 'bufferSubData').length, 0, `${cfg.name}: 0 bufferSubData calls`);
    if (!cfg.hasMain) {
      assert.ok(texUploads.every(u => u[0] === 'fps'), `${cfg.name}: must only upload small fps texture, not 640x480 main overlay`);
    }
    pp.dispose();
  }
}

// 7. Test anti-flicker (no beginFrame clear + always present before swap) and passthrough Sharp-Bilinear
function testNoFlickerAndSharpBilinear() {
  const pmz = makePmzTracker();
  const texParams = [];
  pmz.texParameteri = (t, p, v) => texParams.push([t, p, v]);
  const { WebGLRenderingContext } = require(path.join(REPO, 'beta', 'pmzrt', 'webgl.js'));
  const canvas = { width: 816, height: 624 };
  const gl = new WebGLRenderingContext(canvas, {}, { pmz, drawableWidth: 1024, drawableHeight: 768, es3: true, hasVao: true });
  const ppMod = require(path.join(REPO, 'beta', 'pmzrt', 'postproc.js'));

  // A. Sharp-Bilinear shader source & GL_CLAMP_TO_EDGE
  const fsrc = ppMod.fragmentSource('passthrough');
  assert.ok(fsrc.includes('uSrcSize') && fsrc.includes('uDstSize'), 'passthrough must use uSrcSize/uDstSize');
  assert.ok(fsrc.includes('clamp((f - 0.5) * sharpScale + 0.5, 0.0, 1.0)'), 'passthrough must implement sharp-bilinear interpolation');
  assert.strictEqual((fsrc.match(/texture2D\s*\(/g) || []).length, 1, 'passthrough must use strictly 1 texture2D sample');
  assert.ok(!fsrc.includes('OES_standard_derivatives') && !fsrc.includes('fwidth'), 'passthrough must not depend on OES_standard_derivatives');

  const pp = ppMod.create({ pmz, getGL: () => gl, getDrawable: () => ({ width: 1024, height: 768 }), log: () => {}, env: { PMZ_SHADER: 'off' } });
  pp.setScalePass(true, true);

  // Frame 1: initial resource creation clears once, subsequent beginFrame does NOT clear FBO
  assert.strictEqual(pp.beginFrame(), true);
  assert.ok(texParams.some(x => x[1] === 0x2802 && x[2] === 0x812F), 'FBO texture must set TEXTURE_WRAP_S = GL_CLAMP_TO_EDGE');
  assert.ok(texParams.some(x => x[1] === 0x2803 && x[2] === 0x812F), 'FBO texture must set TEXTURE_WRAP_T = GL_CLAMP_TO_EDGE');
  assert.strictEqual(pp.present(), true);

  // Frame 2 (!drew idle frame): beginFrame must emit 0 clear() calls so previous game frame stays intact in FBO
  pmz.calls.length = 0;
  assert.strictEqual(pp.beginFrame(), true);
  assert.strictEqual(pmz.calls.filter(c => c[0] === 'clear').length, 0, 'beginFrame must not clear FBO before game draws');

  // When swap WILL happen (!drew && ovPostNeed), pp.present() succeeds and draws the preserved FBO to FBO 0
  pmz.calls.length = 0;
  assert.strictEqual(pp.present(), true);
  assert.strictEqual(pmz.calls.filter(c => c[0] === 'drawArrays').length, 1, 'pp.present() on !drew must redraw preserved FBO to FBO 0');

  // Verify 10-window-loop-probe.js skips pp.present() when suppressEmptyDualSwap suppresses pmz.swap()
  const loopSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '10-window-loop-probe.js'), 'utf8');
  assert.ok(/if\s*\(\(drew\s*\|\|\s*ovSwapped\s*\|\|\s*dualDirty\s*\|\|\s*ovPostNeed\)\s*&&\s*!suppressEmptyDualSwap\)\s*\{\s*if\s*\(ppActive\)\s*pp\.present\(\)/.test(loopSrc),
    '10-window-loop-probe must run pp.present() whenever swap is not suppressed, and skip when suppressed');
  pp.dispose();
}

testWebglSoftStateAndPostproc();
testRenderScaleMenuAndMV();
testDualscreenModeACompositing();
testOverlaySeparateFpsTexture();
testLazyPostprocAndOvDrawDirect();
testPostPresentOverlayOrderAndFbo0();
testNoFlickerAndSharpBilinear();
console.log('[test-render-scale-opt] ALL PASS (renderScale 1:1/0.75, sharp-bilinear passthrough, no-flicker FBO, lazy postproc + host bridge, post-present FPS/FBO0, Mode A & ovDrawDirect 0 bufferSubData)');
