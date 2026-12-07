'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO = path.resolve(__dirname, '..');

// a. overlay.js drawCursor inverse mapping under 1024x768 (ws=1.6, wx=0, wy=0)
{
  const overlayMod = require(path.join(REPO, 'beta', 'overlay.js'));
  const translates = [];
  const fakeCtx = {
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: '',
    textBaseline: '',
    globalAlpha: 1,
    fillText: () => {},
    clearRect: () => {},
    measureText: t => ({ width: String(t).length * 8 }),
    save: () => {},
    restore: () => {},
    translate: (x, y) => translates.push([x, y]),
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    closePath: () => {},
    fill: () => {},
    stroke: () => {},
    rect: () => {},
    clip: () => {},
  };
  const fakeDoc = {
    body: { children: [] },
    createElement: () => ({ width: 0, height: 0, getContext: () => fakeCtx }),
  };

  let cur = { x: 512, y: 384, down: false };
  const ov = overlayMod.create({ doc: fakeDoc, W: 640, H: 480, getCursor: () => cur });
  assert.strictEqual(typeof ov.setTransform, 'function', 'ov.setTransform must exist');
  ov.setTransform(0, 0, 1.6);

  ov.update();
  assert.strictEqual(translates.length, 1);
  assert.ok(Math.abs(translates[0][0] - 320.5) < 1e-6, '512 / 1.6 + 0.5 = 320.5, got ' + translates[0][0]);
  assert.ok(Math.abs(translates[0][1] - 240.5) < 1e-6, '384 / 1.6 + 0.5 = 240.5, got ' + translates[0][1]);

  // Bottom-right (1023, 767) must map inside [0, 640) x [0, 480) without clipping
  translates.length = 0;
  cur = { x: 1023, y: 767, down: true };
  ov.update();
  assert.strictEqual(translates.length, 1);
  assert.ok(Math.abs(translates[0][0] - 639.875) < 1e-6, '1023 / 1.6 + 0.5 = 639.875, got ' + translates[0][0]);
  assert.ok(Math.abs(translates[0][1] - 479.875) < 1e-6, '767 / 1.6 + 0.5 = 479.875, got ' + translates[0][1]);
  assert.ok(translates[0][0] - 0.5 < 640 && translates[0][1] - 0.5 < 480, 'cursor must remain inside 640x480 ov.canvas');
}

// b. 30-scripts-globals.js dynamic innerWidth/innerHeight/screen from glInfo
{
  const src = fs.readFileSync(path.join(REPO, 'beta', 'src', '30-scripts-globals.js'), 'utf8');
  const cut = src.indexOf('const navLang');
  const headCut = src.indexOf("def('location'");
  const snippet = src.slice(src.indexOf('function def(k, v)'), src.indexOf("def('scrollTo'"));
  const sandbox = {
    proc: { env: {} },
    GAME: '/game',
    noop: () => {},
    winListeners: {},
    addL: () => {},
    remL: () => {},
    fire: () => {},
    glInfo: null,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(snippet, sandbox);

  // Fallback when glInfo is unset
  assert.strictEqual(sandbox.innerWidth, 640);
  assert.strictEqual(sandbox.innerHeight, 480);
  assert.strictEqual(sandbox.screen.width, 640);
  assert.strictEqual(sandbox.screen.height, 480);

  // Dynamic update once glInfo is populated (RG DS Plus 1024x768)
  sandbox.glInfo = { drawableWidth: 1024, drawableHeight: 768 };
  assert.strictEqual(sandbox.innerWidth, 1024);
  assert.strictEqual(sandbox.innerHeight, 768);
  assert.strictEqual(sandbox.outerWidth, 1024);
  assert.strictEqual(sandbox.outerHeight, 768);
  assert.strictEqual(sandbox.screen.width, 1024);
  assert.strictEqual(sandbox.screen.height, 768);
}

// c. postproc.js dispose() restores FBO 0, _clearFrames=3, _applyViewport(), _applyScissor()
{
  const postprocMod = require(path.join(REPO, 'beta', 'pmzrt', 'postproc.js'));
  const { WebGLRenderingContext: WebGLCtx } = require(path.join(REPO, 'beta', 'pmzrt', 'webgl.js'));

  const fbCalls = [];
  const vpCalls = [];
  const scCalls = [];
  const fakePmz = {
    getString: () => 'EXT_texture_format_BGRA8888',
    getShaderPrecisionFormat: () => [127, 127, 23],
    getParameter: k => (k === 0x0D33 ? 4096 : 0),
    getIntegerv: () => [0],
    getFloatv: () => [0, 0, 0, 1],
    getBooleanv: () => [true, true, true, true],
    isEnabled: () => false,
    enable: () => {},
    disable: () => {},
    viewport: (x, y, w, h) => vpCalls.push([x, y, w, h]),
    scissor: (x, y, w, h) => scCalls.push([x, y, w, h]),
    clearColor: () => {},
    clear: () => {},
    colorMask: () => {},
    activeTexture: () => {},
    bindFramebuffer: (t, f) => fbCalls.push([t, f]),
    createFramebuffer: () => 10,
    deleteFramebuffer: () => {},
    createTexture: () => 20,
    deleteTexture: () => {},
    bindTexture: () => {},
    texImage2D: () => {},
    texParameteri: () => {},
    framebufferTexture2D: () => {},
    createRenderbuffer: () => 30,
    deleteRenderbuffer: () => {},
    bindRenderbuffer: () => {},
    renderbufferStorage: () => {},
    framebufferRenderbuffer: () => {},
    createShader: () => 40,
    deleteShader: () => {},
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    createProgram: () => 50,
    deleteProgram: () => {},
    attachShader: () => {},
    bindAttribLocation: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getUniformLocation: () => 1,
    useProgram: () => {},
    uniform1i: () => {},
    uniform2f: () => {},
    createBuffer: (() => { let n = 100; return () => ++n; })(),
    deleteBuffer: () => {},
    bindBuffer: () => {},
    bufferData: () => {},
    enableVertexAttribArray: () => {},
    disableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    drawArrays: () => {},
  };

  const gl = new WebGLCtx({ width: 816, height: 624 }, {}, { pmz: fakePmz, drawableWidth: 1024, drawableHeight: 768, hasVao: false });
  const pp = postprocMod.create({ pmz: fakePmz, getGL: () => gl, getDrawable: () => [1024, 768] });
  pp.setMode('crt');
  assert.strictEqual(pp.beginFrame(816, 624), true);
  assert.strictEqual(pp.present(), true);
  assert.ok(gl._defaultFboId > 0);

  fbCalls.length = 0;
  vpCalls.length = 0;
  scCalls.length = 0;
  pp.setMode('off');

  assert.strictEqual(gl._defaultFboId, 0, '_defaultFboId must reset to 0');
  assert.strictEqual(gl._clearFrames, 3, '_clearFrames must be set to 3');
  assert.ok(fbCalls.some(c => c[0] === 0x8D40 && c[1] === 0), 'must bind hardware FBO 0');
  assert.strictEqual(vpCalls.length, 1, 'must immediately call _applyViewport()');
  assert.strictEqual(scCalls.length, 1, 'must immediately call _applyScissor()');
  assert.deepStrictEqual(vpCalls[0], [10, 0, 1004, 768], 'viewport must immediately restore mapped 1024x768 fit rect');
}

console.log('[test-display-cursor-fix] ALL PASS (3 suites)');
