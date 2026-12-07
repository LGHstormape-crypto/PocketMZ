'use strict';

const assert = require('assert');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const postproc = require(path.join(REPO, 'beta', 'pmzrt', 'postproc.js'));
const webgl = require(path.join(REPO, 'beta', 'pmzrt', 'webgl.js'));

function makeMockPmz(opts) {
  let nextId = 10;
  let boundVao = opts.initialVao || 0;
  let boundAb = opts.initialAb || 0;
  let boundFb = 0;
  let boundTex = 0;
  let cullEnabled = !!opts.initialCull;
  let colorMask = opts.initialColorMask ? opts.initialColorMask.slice() : [true, true, true, true];
  const vaoAttribs = new Map(); // vaoId -> { ab, pointerCalled }
  const calls = [];

  const pmz = {
    createBuffer: () => ++nextId,
    deleteBuffer: () => {},
    bindBuffer: (t, id) => {
      if (t === 0x8892) boundAb = id;
      calls.push(['bindBuffer', t, id, 'vao=' + boundVao]);
    },
    bufferData: () => {},
    createVertexArray: () => ++nextId,
    deleteVertexArray: id => calls.push(['deleteVertexArray', id]),
    bindVertexArray: id => {
      boundVao = id;
      calls.push(['bindVertexArray', id]);
    },
    enableVertexAttribArray: idx => {
      const st = vaoAttribs.get(boundVao) || {};
      st.enabled = idx;
      vaoAttribs.set(boundVao, st);
      calls.push(['enableVertexAttribArray', idx, 'vao=' + boundVao]);
    },
    vertexAttribPointer: (idx) => {
      const st = vaoAttribs.get(boundVao) || {};
      st.ab = boundAb;
      st.pointer = idx;
      vaoAttribs.set(boundVao, st);
      calls.push(['vertexAttribPointer', idx, 'ab=' + boundAb, 'vao=' + boundVao]);
    },
    createShader: () => ++nextId,
    deleteShader: () => {},
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => 1,
    getShaderInfoLog: () => '',
    createProgram: () => ++nextId,
    deleteProgram: () => {},
    attachShader: () => {},
    bindAttribLocation: () => {},
    linkProgram: () => {},
    getProgramParameter: () => 1,
    getProgramInfoLog: () => '',
    getUniformLocation: () => 1,
    createFramebuffer: () => ++nextId,
    deleteFramebuffer: () => {},
    bindFramebuffer: (t, id) => { boundFb = id; },
    createTexture: () => ++nextId,
    deleteTexture: () => {},
    bindTexture: (t, id) => { boundTex = id; },
    texParameteri: () => {},
    texImage2D: () => {},
    createRenderbuffer: () => ++nextId,
    deleteRenderbuffer: () => {},
    bindRenderbuffer: () => {},
    renderbufferStorage: () => {},
    framebufferTexture2D: () => {},
    framebufferRenderbuffer: () => {},
    activeTexture: () => {},
    useProgram: () => {},
    uniform1i: () => {},
    uniform2f: () => {},
    viewport: () => {},
    clearColor: (r, g, b, a) => calls.push(['clearColor', r, g, b, a]),
    clear: () => {},
    drawArrays: () => calls.push(['drawArrays', 'vao=' + boundVao, 'cull=' + cullEnabled, 'mask=' + colorMask.join(',')]),
    isEnabled: c => (c === 0x0B44 ? cullEnabled : false),
    enable: c => { if (c === 0x0B44) cullEnabled = true; },
    disable: c => { if (c === 0x0B44) cullEnabled = false; },
    colorMask: (r, g, b, a) => { colorMask = [!!r, !!g, !!b, !!a]; },
    getBooleanv: (p) => (p === 0x0C22 ? (opts.fakeGetBooleanvZero ? [0, 0, 0, 0] : colorMask.slice()) : [false]),
    getIntegerv: (p) => (p === 0x85B5 ? [boundVao] : [0]),
    getFloatv: () => new Float32Array([0, 0, 0, 1]),
    getString: () => 'FakeGL',
    getShaderPrecisionFormat: () => [23, 23, 127],
    viewport: () => {},
    scissor: () => {},
    bindRenderbuffer: () => {},
  };

  return {
    pmz,
    calls,
    vaoAttribs,
    state: () => ({ boundVao, boundAb, boundFb, boundTex, cullEnabled, colorMask }),
  };
}

// 1. hasVao=true (GLES 3.2 Mali-G52): PIXI VAO 77 must never be mutated, and VAO/AB/CULL/colorMask must restore
(function testHasVaoProtection() {
  const m = makeMockPmz({
    initialVao: 77,
    initialAb: 55,
    initialCull: true,
    initialColorMask: [true, false, true, false],
  });
  const gl = {
    canvas: { width: 816, height: 624 },
    _hasVao: true,
    _fb: null,
    _defaultFboId: 0,
    _colorMask: [true, false, true, false],
    _clearColor: [0, 0, 0, 1],
    _activeUnit: 0,
    _bound: {
      ab: { _id: 55 },
      prog: { _id: 9 },
      rb: null,
      vao: { _id: 77 },
      tex2d: [{ _id: 3 }],
    },
    _map: () => [0, 0, 1024, 768],
    _displayRect: () => ({ sampling: 'linear' }),
    _applyViewport: () => {},
    _applyScissor: () => {},
  };

  const pp = postproc.create({
    pmz: m.pmz,
    getGL: () => gl,
    getDrawable: () => ({ width: 1024, height: 768 }),
  });
  pp.setMode('sharp');
  assert.strictEqual(pp.beginFrame(), true);
  // Ensure PIXI VAO 77 was NOT touched during resource setup
  assert.strictEqual(m.vaoAttribs.has(77), false, 'PIXI VAO 77 must not be touched by ensureResources');
  assert.strictEqual(m.state().boundVao, 77);
  assert.strictEqual(m.state().boundAb, 55);

  assert.strictEqual(pp.present(), true);
  // During drawArrays: cull disabled, all 4 color channels writable, using dedicated ppVao (not 77 and not 0)
  const draw = m.calls.find(c => c[0] === 'drawArrays');
  assert(draw, 'drawArrays called');
  assert.notStrictEqual(draw[1], 'vao=77');
  assert.notStrictEqual(draw[1], 'vao=0');
  assert.strictEqual(draw[2], 'cull=false');
  assert.strictEqual(draw[3], 'mask=true,true,true,true');

  // After present(): PIXI VAO 77, AB 55, cull=true, colorMask=[true,false,true,false] all restored
  assert.strictEqual(m.vaoAttribs.has(77), false, 'PIXI VAO 77 must remain untouched after present');
  assert.strictEqual(m.state().boundVao, 77);
  assert.strictEqual(m.state().boundAb, 55);
  assert.strictEqual(m.state().cullEnabled, true);
  assert.deepStrictEqual(m.state().colorMask, [true, false, true, false]);

  pp.dispose();
})();

// 2. hasVao=false fallback: ARRAY_BUFFER & GL state must still be restored
(function testNoVaoFallback() {
  const m = makeMockPmz({
    initialVao: 0,
    initialAb: 88,
    initialCull: false,
    initialColorMask: [true, true, true, true],
  });
  const gl = {
    canvas: { width: 640, height: 480 },
    _hasVao: false,
    _fb: null,
    _defaultFboId: 0,
    _colorMask: [true, false, true, false],
    _clearColor: [0, 0, 0, 1],
    _activeUnit: 0,
    _bound: { ab: { _id: 88 }, prog: null, rb: null, vao: null, tex2d: [] },
    _map: () => [0, 0, 640, 480],
    _displayRect: () => ({ sampling: 'nearest' }),
    _applyViewport: () => {},
    _applyScissor: () => {},
  };
  const pp = postproc.create({
    pmz: m.pmz,
    getGL: () => gl,
    getDrawable: () => ({ width: 640, height: 480 }),
  });
  pp.setMode('crt');
  assert.strictEqual(pp.beginFrame(), true);
  assert.strictEqual(pp.present(), true);
  assert.strictEqual(m.state().boundAb, 88);
  pp.dispose();
})();

// 3. Unreliable getBooleanv(0x0C22,4)=[0,0,0,0] must not lock GPU colorMask; JS mirror & viewport/scissor sync
(function testColorMaskMirrorAndViewportSync() {
  const m = makeMockPmz({
    initialVao: 0,
    initialAb: 0,
    initialCull: false,
    initialColorMask: [true, true, true, true],
    fakeGetBooleanvZero: true,
  });
  const gl = new webgl.WebGLRenderingContext(
    { width: 816, height: 624 },
    {},
    { pmz: m.pmz, drawableWidth: 1024, drawableHeight: 768, hasVao: false }
  );
  let vpApplied = 0, scApplied = 0;
  const origVp = gl._applyViewport.bind(gl);
  const origSc = gl._applyScissor.bind(gl);
  gl._applyViewport = () => { vpApplied++; origVp(); };
  gl._applyScissor = () => { scApplied++; origSc(); };

  const pp = postproc.create({
    pmz: m.pmz,
    getGL: () => gl,
    getDrawable: () => ({ width: 1024, height: 768 }),
  });
  pp.setMode('lcd');
  assert.strictEqual(pp.beginFrame(), true);
  assert(vpApplied >= 1, 'ensureResources synced viewport after _defaultFboId switch');
  assert(scApplied >= 1, 'ensureResources synced scissor after _defaultFboId switch');

  // Even when pmz.getBooleanv(0x0C22, 4) returns [0,0,0,0], colorMask must remain [true,true,true,true]
  assert.strictEqual(pp.present(), true);
  assert.deepStrictEqual(m.state().colorMask, [true, true, true, true]);

  // Explicit game colorMask & clearColor must be restored accurately
  gl.colorMask(true, false, true, true);
  gl.clearColor(0.25, 0.5, 0.75, 0.8);
  m.calls.length = 0;
  assert.strictEqual(pp.present(), true);
  assert.deepStrictEqual(m.state().colorMask, [true, false, true, true]);
  const ccCalls = m.calls.filter(c => c[0] === 'clearColor');
  assert.deepStrictEqual(ccCalls[ccCalls.length - 1], ['clearColor', 0.25, 0.5, 0.75, 0.8]);

  pp.dispose();
})();

console.log('test-postproc-vao ok');
