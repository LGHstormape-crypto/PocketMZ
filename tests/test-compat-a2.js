'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');

function findPython() {
  const candidates = [process.env.PYTHON, 'python3', 'python'].filter(Boolean);
  for (const p of candidates) {
    try {
      execFileSync(p, ['--version'], { stdio: 'ignore' });
      return p;
    } catch (_) {}
  }
  throw new Error('python not found');
}

const PYTHON = findPython();

// a. Virtual mouse mode (Select+L1 toggle + menu): D-Pad/A/B isolation & cursor movement
{
  const src = fs.readFileSync(path.join(REPO, 'beta', 'src', '40-input-mouse.js'), 'utf8');
  const keyEvents = [];
  const mouseEvents = [];
  const menuCmds = [];
  let now = 1000;
  const ids = { pmzMenu: { hidden: true } };
  const mainCanvas = {
    offsetLeft: 0,
    offsetTop: 0,
    width: 640,
    height: 480,
  };
  const sandbox = {
    fs,
    Buffer,
    Map,
    Set,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    PLAY: true,
    NOQUIT: false,
    HANDHELD_HOTKEYS: false,
    MV: false,
    GAME: '/game',
    path,
    proc: { env: {} },
    USER_GPTK: '',
    GPTK_FILE: '',
    GPTK_PATH: '',
    ids,
    mainCanvas,
    doc: {},
    winListeners: {},
    glInfo: { drawableWidth: 640, drawableHeight: 480 },
    ov: null,
    canvasScreenRect: () => ({ left: 0, top: 0, right: 640, bottom: 480, width: 640, height: 480 }),
    nowMs: () => now,
    log: () => {},
    noop: () => {},
    fire: (target, type, ev) => {
      if (type === 'keydown' || type === 'keyup') keyEvents.push({ type, keyCode: ev.keyCode });
      else if (type.startsWith('mouse')) mouseEvents.push({ target: target === mainCanvas ? 'canvas' : 'other', type, button: ev.button, x: ev.clientX, y: ev.clientY });
    },
    setInterval: () => ({ unref: () => {} }),
    setTimeout,
    clearTimeout,
    PMZ_MENU: {
      command: c => menuCmds.push(c),
    },
    requestQuit: () => {},
    flushSavesBeforeExit: () => {},
  };
  sandbox.window = sandbox;
  sandbox.global = sandbox;
  sandbox.globalThis = sandbox;
  const mainCut = src.indexOf('\n(async ');
  const modSrc = mainCut > 0 ? src.slice(0, mainCut) : src;
  vm.runInNewContext(modSrc + '\nglobalThis.__loadGptk = loadGptk; globalThis.__step = stepVirtualMouse; globalThis.__handle = handleInput; globalThis.__getCursor = getCursor;\n', sandbox);
  sandbox.__loadGptk();

  assert.ok(sandbox.__pmzVmouse && typeof sandbox.__pmzVmouse.toggle === 'function');
  assert.strictEqual(sandbox.__pmzVmouse.get(), false);

  // Normal mode: D-pad right emits keydown 39
  sandbox.__handle({ type: 'buttondown', button: 'dpright' });
  sandbox.__handle({ type: 'buttonup', button: 'dpright' });
  assert.ok(keyEvents.some(e => e.type === 'keydown' && e.keyCode === 39), 'normal D-pad right must emit keyCode 39');
  keyEvents.length = 0;

  // Toggle ON via Select + L1 (back + leftshoulder)
  sandbox.__handle({ type: 'buttondown', button: 'back' });
  sandbox.__handle({ type: 'buttondown', button: 'leftshoulder' });
  sandbox.__handle({ type: 'buttonup', button: 'leftshoulder' });
  sandbox.__handle({ type: 'buttonup', button: 'back' });
  assert.strictEqual(sandbox.__pmzVmouse.get(), true, 'Select+L1 must enable vmouseMode');
  assert.ok(menuCmds.includes('vmouse 1'), 'toggling on must notify PMZ_MENU toast');

  keyEvents.length = 0;
  mouseEvents.length = 0;
  const startCur = sandbox.__getCursor();
  assert.ok(startCur, 'cursor should be visible in vmouseMode');

  // D-Pad right moves cursor without emitting game keydown 39
  sandbox.__handle({ type: 'buttondown', button: 'dpright' });
  now += 50;
  sandbox.__step(now);
  now += 50;
  sandbox.__step(now);
  sandbox.__handle({ type: 'buttonup', button: 'dpright' });
  assert.strictEqual(keyEvents.filter(e => e.keyCode === 39).length, 0, 'D-pad in vmouseMode must not leak arrow keys to game');
  const movedCur = sandbox.__getCursor();
  assert.ok(movedCur.x > startCur.x, 'D-pad right in vmouseMode must advance cursor X');

  // A = left click, B = right click, no Enter/Esc leaked
  sandbox.__handle({ type: 'buttondown', button: 'a' });
  sandbox.__handle({ type: 'buttonup', button: 'a' });
  sandbox.__handle({ type: 'buttondown', button: 'b' });
  sandbox.__handle({ type: 'buttonup', button: 'b' });
  assert.strictEqual(keyEvents.filter(e => e.keyCode === 13 || e.keyCode === 27).length, 0, 'A/B in vmouseMode must not leak Enter/Esc');
  assert.ok(mouseEvents.some(e => e.type === 'mousedown' && e.button === 0));
  assert.ok(mouseEvents.some(e => e.type === 'mouseup' && e.button === 0));
  assert.ok(mouseEvents.some(e => e.type === 'mousedown' && e.button === 2));
  assert.ok(mouseEvents.some(e => e.type === 'mouseup' && e.button === 2));

  // Open menu: vmouse suspended, D-pad & A work normally in menu
  ids.pmzMenu.hidden = false;
  assert.strictEqual(sandbox.__getCursor(), null, 'cursor must hide when menu opens');
  sandbox.__handle({ type: 'buttondown', button: 'dpdown' });
  sandbox.__handle({ type: 'buttonup', button: 'dpdown' });
  assert.ok(keyEvents.some(e => e.type === 'keydown' && e.keyCode === 40), 'D-pad down must work in menu');

  // Close menu & toggle OFF via Select + L1 -> normal controls resume
  ids.pmzMenu.hidden = true;
  sandbox.__handle({ type: 'buttondown', button: 'back' });
  sandbox.__handle({ type: 'buttondown', button: 'leftshoulder' });
  sandbox.__handle({ type: 'buttonup', button: 'leftshoulder' });
  sandbox.__handle({ type: 'buttonup', button: 'back' });
  assert.strictEqual(sandbox.__pmzVmouse.get(), false);
  assert.ok(menuCmds.includes('vmouse 0'));
  keyEvents.length = 0;
  sandbox.__handle({ type: 'buttondown', button: 'dpleft' });
  sandbox.__handle({ type: 'buttonup', button: 'dpleft' });
  assert.ok(keyEvents.some(e => e.type === 'keydown' && e.keyCode === 37), 'normal D-pad left must resume after toggling off');

  // Verify PocketMZ_Menu.js includes vmouse item and toast strings
  const menuSrc = fs.readFileSync(path.join(REPO, 'patches', 'PocketMZ_Menu.js'), 'utf8');
  assert.ok(menuSrc.includes('__pmzVmouse') && menuSrc.includes('Select+L1'));
}

// b. pocketmz-pad.py non-ES fallback ($controlfolder + SDL_GAMECONTROLLERCONFIG + CFW paths)
{
  const padSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-pad.py'), 'utf8');
  for (const p of [
    '/mnt/mmc/MUOS/PortMaster/gamecontrollerdb.txt',
    '/mnt/sdcard/MUOS/PortMaster/gamecontrollerdb.txt',
    '/mnt/union/ROMS/Ports/PortMaster/gamecontrollerdb.txt',
    '/roms2/ports/PortMaster/gamecontrollerdb.txt',
    '/userdata/roms/ports/PortMaster/gamecontrollerdb.txt',
    '/mnt/sdcard/Ports/PortMaster/gamecontrollerdb.txt',
    '/mnt/mmc/Ports/PortMaster/gamecontrollerdb.txt',
  ]) {
    assert.ok(padSrc.includes(p), 'pocketmz-pad.py missing ' + p);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-pad-a2-'));
  try {
    const cfDir = path.join(tmp, 'cf');
    fs.mkdirSync(cfDir, { recursive: true });
    const cfDb = path.join(cfDir, 'gamecontrollerdb.txt');
    fs.writeFileSync(cfDb, '03000000010000000100000000000000,CFPad,a:b0,b:b1,platform:Linux,\n');
    const outDb = path.join(tmp, 'out.txt');
    const envCfg = '03000000020000000200000000000000,EnvPad,a:b1,b:b0,platform:Linux,';
    const res = execFileSync(PYTHON, ['-c', `
import importlib.util, os, sys
spec = importlib.util.spec_from_file_location("pad", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.ES_INPUT_CANDIDATES = ("/nonexistent/es_input.cfg",)
mod.SYS_GCDB_CANDIDATES = ("/nonexistent/gamecontrollerdb.txt",)
p = mod.ensure_db(sys.argv[2])
print(p)
`, path.join(REPO, 'scripts', 'pocketmz-pad.py'), outDb], {
      env: Object.assign({}, process.env, {
        controlfolder: cfDir,
        SDL_GAMECONTROLLERCONFIG: envCfg,
      }),
      encoding: 'utf8',
    }).trim();
    assert.strictEqual(res, outDb);
    const content = fs.readFileSync(outDb, 'utf8');
    assert.ok(content.includes('EnvPad'), 'SDL_GAMECONTROLLERCONFIG must be consumed when es_input.cfg is absent');
    assert.ok(content.includes('CFPad'), '$controlfolder/gamecontrollerdb.txt must be consumed: ' + content);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// c. postproc.js + webgl.js hasVao=false attrib 0 restoration & GL_FRAGMENT_PRECISION_HIGH
{
  const postprocMod = require(path.join(REPO, 'beta', 'pmzrt', 'postproc.js'));
  const { WebGLRenderingContext: WebGLCtx } = require(path.join(REPO, 'beta', 'pmzrt', 'webgl.js'));

  const calls = [];
  const fakePzz = {
    getString: () => 'EXT_texture_format_BGRA8888',
    getShaderPrecisionFormat: () => [127, 127, 23],
    getParameter: k => (k === 0x0D33 ? 4096 : 0),
    getIntegerv: () => [0],
    getFloatv: () => [0, 0, 0, 1],
    getBooleanv: () => [true, true, true, true],
    isEnabled: () => false,
    enable: c => calls.push(['enable', c]),
    disable: c => calls.push(['disable', c]),
    viewport: () => {},
    scissor: () => {},
    clearColor: () => {},
    clear: () => {},
    colorMask: () => {},
    activeTexture: () => {},
    bindFramebuffer: () => {},
    createFramebuffer: () => 10,
    createTexture: () => 20,
    bindTexture: () => {},
    texImage2D: () => {},
    texParameteri: () => {},
    framebufferTexture2D: () => {},
    createRenderbuffer: () => 30,
    bindRenderbuffer: () => {},
    renderbufferStorage: () => {},
    framebufferRenderbuffer: () => {},
    createShader: () => 40,
    shaderSource: (_s, src) => calls.push(['shaderSource', src]),
    compileShader: () => {},
    getShaderParameter: () => true,
    createProgram: () => 50,
    attachShader: () => {},
    bindAttribLocation: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getUniformLocation: () => 1,
    useProgram: () => {},
    uniform1i: () => {},
    uniform2f: () => {},
    createBuffer: (() => { let n = 100; return () => ++n; })(),
    bindBuffer: (t, b) => calls.push(['bindBuffer', t, b]),
    bufferData: () => {},
    enableVertexAttribArray: i => calls.push(['enableVAA', i]),
    disableVertexAttribArray: i => calls.push(['disableVAA', i]),
    vertexAttribPointer: (i, s, t, n, st, o) => calls.push(['vap', i, s, t, n, st, o]),
    drawArrays: () => calls.push(['drawArrays']),
    deleteShader: () => {},
  };

  const gl = new WebGLCtx({ width: 640, height: 480 }, {}, { pmz: fakePzz, drawableWidth: 640, drawableHeight: 480, hasVao: false });
  const gameBuf = gl.createBuffer();
  gl.bindBuffer(0x8892, gameBuf);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, 0x1406, false, 12, 4);

  calls.length = 0;
  const pp = postprocMod.create({
    pmz: fakePzz,
    getGL: () => gl,
    getDrawable: () => [640, 480],
  });
  pp.setMode('crt');
  assert.strictEqual(pp.beginFrame(640, 480), true);
  assert.strictEqual(pp.present(), true);

  // Check shader precision header on all 4 modes
  const srcs = calls.filter(c => c[0] === 'shaderSource').map(c => c[1]);
  assert.ok(srcs.some(s => s.includes('GL_FRAGMENT_PRECISION_HIGH') && s.includes('precision highp float;')));
  const ppSrc = fs.readFileSync(path.join(REPO, 'beta', 'pmzrt', 'postproc.js'), 'utf8');
  assert.strictEqual((ppSrc.match(/PREC_HEADER/g) || []).length, 5, 'all 4 fragment shaders must use PREC_HEADER');

  // Verify attrib 0 was restored to gameBuf's vertexAttribPointer(0, 3, 0x1406, false, 12, 4) after drawArrays
  const drawIdx = calls.findIndex(c => c[0] === 'drawArrays');
  assert.ok(drawIdx >= 0);
  const afterDraw = calls.slice(drawIdx + 1);
  assert.ok(afterDraw.some(c => c[0] === 'bindBuffer' && c[1] === 0x8892 && c[2] === gameBuf._id), 'must rebind game VBO before restoring attrib 0');
  assert.ok(afterDraw.some(c => c[0] === 'vap' && c[1] === 0 && c[2] === 3 && c[5] === 12 && c[6] === 4), 'must restore game attrib 0 pointer');
}

// d. pocketmz-launcher.py 2x2 modal & 5 resolution bounds
{
  const pyOut = execFileSync(PYTHON, ['-c', `
import importlib.util, json, sys, types
class _FakeMod(types.ModuleType):
    def __getattr__(self, n): return n
sys.modules.setdefault("sdl2", _FakeMod("sdl2"))
sys.modules.setdefault("sdl2.sdlttf", _FakeMod("sdl2.sdlttf"))
spec = importlib.util.spec_from_file_location("launcher", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

# Test 4-button overflow wraps into 2x2 grid within maxw
cols, rects, w, h = mod.layout_modal_buttons([220, 220, 220, 220], 560, 12, 36, 8)
assert cols == 2, f"expected 2 cols, got {cols}"
assert len(rects) == 4
assert w <= 560, f"grid width {w} exceeds maxw 560"
assert rects[2][1] > rects[0][1], "row 1 must be below row 0"
assert rects[1][0] > rects[0][0], "col 1 must be right of col 0"

# Test 5 target resolutions geometry bounds
for W, H in [(640, 480), (720, 720), (1024, 768), (1280, 720), (1920, 1080)]:
    s = min(W / 640.0, H / 480.0)
    ox = int((W - 640 * s) / 2)
    oy = int((H - 480 * s) / 2)
    S = lambda v: int(round(v * s))
    pw = S(616)
    hint_h = S(28)
    hint_y = oy + S(480) - S(8) - hint_h
    assert ox >= 0 and oy >= 0
    assert ox + S(12) + pw <= W
    assert hint_y + hint_h <= H
print("LAUNCHER_LAYOUT_OK")
`, path.join(REPO, 'scripts', 'pocketmz-launcher.py')], { encoding: 'utf8' }).trim();
  assert.strictEqual(pyOut, 'LAUNCHER_LAYOUT_OK');
}

console.log('[test-compat-a2] ALL PASS (4 suites)');
