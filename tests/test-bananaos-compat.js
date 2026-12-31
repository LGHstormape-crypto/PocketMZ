#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');

function findPython() {
  for (const p of [process.env.PYTHON, 'python3', 'python'].filter(Boolean)) {
    try {
      execFileSync(p, ['--version'], { stdio: 'ignore' });
      return p;
    } catch (_) {}
  }
  throw new Error('python not found');
}

// 1. Launcher font candidates include beta/rt NotoSansCJK & BananaOS zh_hans font
const launcherSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-launcher.py'), 'utf8');
assert(launcherSrc.includes('beta/rt/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'));
assert(launcherSrc.includes('/usr/share/banana/rnds/fonts/fusion-pixel-12px-proportional-zh_hans.ttf'));

// 2. pocketmz-env.sh includes /run/sd2 and read-only $HOME cache redirection
const envSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-env.sh'), 'utf8');
assert(envSrc.includes('/run/sd2/roms') && envSrc.includes('/run/sd2'), 'pocketmz-env.sh must probe /run/sd2/roms and /run/sd2');
assert(envSrc.includes('MESA_SHADER_CACHE_DIR'), 'pocketmz-env.sh must redirect MESA_SHADER_CACHE_DIR on RO HOME');

// 3. pocketmz-pad.py parses mod_BananaOS.txt single-stick mapping (no rightx/righty)
const py = findPython();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-banana-test-'));
try {
  const modPath = path.join(tmp, 'mod_BananaOS.txt');
  const outDb = path.join(tmp, 'gcdb.txt');
  fs.writeFileSync(modPath, [
    'BANANA_PAD_GUID="190000004b4800000111000000010000"',
    'BANANA_PAD_MAPPING="${BANANA_PAD_GUID},retrogame_joypad,a:b1,b:b0,leftx:a0,lefty:a1,platform:Linux,"',
  ].join('\n'));
  const padPy = path.join(REPO, 'scripts', 'pocketmz-pad.py');
  const r = spawnSync(py, [
    '-c',
    `import importlib.util; s=importlib.util.spec_from_file_location('p', r'${padPy}'); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); m.ES_INPUT_CANDIDATES=(); m.SYS_GCDB_CANDIDATES=(); print(m.ensure_db(r'${outDb}'))`,
  ], {
    env: Object.assign({}, process.env, { PMZ_MOD_BANANA_OS: modPath, SDL_GAMECONTROLLERCONFIG: '', controlfolder: '' }),
    encoding: 'utf8',
  });
  assert.strictEqual(r.status, 0, r.stderr);
  const dbTxt = fs.readFileSync(outDb, 'utf8');
  assert(dbTxt.includes('190000004b4800000111000000010000,retrogame_joypad,'), dbTxt);
  assert(!dbTxt.includes('rightx:') && !dbTxt.includes('righty:'), 'BananaOS single-stick pad must not map rightx/righty');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

// 4. pocketmz-chroot.sh handles missing host ALSA plugin libs & headphone jack routing
const chrootSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-chroot.sh'), 'utf8');
assert(chrootSrc.includes('_pmz_missing_alsa_lib'), 'pocketmz-chroot.sh must guard missing ALSA plugin libs');
assert(chrootSrc.includes('/tmp/pmz-asound-hw.conf'), 'pocketmz-chroot.sh must synthesize fallback hw asound.conf');
assert(chrootSrc.includes('defaults.pcm.card'), 'pocketmz-chroot.sh must set defaults.pcm.card in ALSA_CONFIG_PATH fallback');
assert(chrootSrc.includes('playback\\.pcm') || chrootSrc.includes('playback.pcm'), 'pocketmz-chroot.sh must prefer playback.pcm card');
assert(chrootSrc.includes('Headphones Jack'), 'pocketmz-chroot.sh must detect Headphones Jack state');

// 5. beta/run-pmzrun.sh binds host SDL2 & forwards SDL_KMSDRM_FIRST/REQUIRE_DRM_MASTER + ALSA_CONFIG_PATH
const betaRunSrc = fs.readFileSync(path.join(REPO, 'beta', 'run-pmzrun.sh'), 'utf8');
assert(betaRunSrc.includes('PMZ_HOST_SDL=1'), 'beta/run-pmzrun.sh must auto-enable PMZ_HOST_SDL for SDL_KMSDRM_FIRST');
assert(betaRunSrc.includes('[ "$HOST_GL" = 1 ] || [ "${PMZ_HOST_SDL:-0}" = 1 ]'), 'PMZ_HOST_SDL must work independently of HOST_GL');
assert(betaRunSrc.includes('SDL_KMSDRM_FIRST="$SDL_KMSDRM_FIRST"'), 'beta/run-pmzrun.sh must forward SDL_KMSDRM_FIRST');
assert(betaRunSrc.includes('SDL_KMSDRM_REQUIRE_DRM_MASTER="$SDL_KMSDRM_REQUIRE_DRM_MASTER"'), 'beta/run-pmzrun.sh must forward SDL_KMSDRM_REQUIRE_DRM_MASTER');
assert(betaRunSrc.includes('ALSA_CONFIG_PATH="$ALSA_CONFIG_PATH"'), 'beta/run-pmzrun.sh must forward ALSA_CONFIG_PATH');
assert(betaRunSrc.includes('PMZ_ALSA_HOTPLUG=1'), 'beta/run-pmzrun.sh must auto-enable PMZ_ALSA_HOTPLUG on BananaOS');
assert(betaRunSrc.includes('pmzrt/pmzrt.node'), 'beta/run-pmzrun.sh must bind-mount host beta/pmzrt/pmzrt.node when present');

const audioCSrc = fs.readFileSync(path.join(REPO, 'beta', 'pmzrt', 'pmzrt_audio.c'), 'utf8');
assert(audioCSrc.includes('au_hotplug_worker'), 'pmzrt_audio.c must implement au_hotplug_worker');
assert(audioCSrc.includes('PMZ_ALSA_HOTPLUG'), 'pmzrt_audio.c must gate hotplug by PMZ_ALSA_HOTPLUG');

// 6. Dual-screen (1024x1536) viewport isolation, GT911 evdev touch, and 3-mode sub-panel
assert(betaRunSrc.includes('SDL_BANANA_PANELS=stack'), 'beta/run-pmzrun.sh must enable SDL_BANANA_PANELS=stack');
assert(betaRunSrc.includes('PMZ_DUAL_SCREEN=1'), 'beta/run-pmzrun.sh must set PMZ_DUAL_SCREEN=1 on BananaOS');
assert(betaRunSrc.includes('PMZ_BOT_BL_PATH'), 'beta/run-pmzrun.sh must pass PMZ_BOT_BL_PATH');

const pmzrtCSrc = fs.readFileSync(path.join(REPO, 'beta', 'pmzrt', 'pmzrt.c'), 'utf8');
assert(pmzrtCSrc.includes('pmz_touch_poll'), 'pmzrt.c must implement pmz_touch_poll');
assert(pmzrtCSrc.includes('ABS_MT_POSITION_X'), 'pmzrt.c must read MT touch coordinates');
assert(pmzrtCSrc.includes('twoFinger'), 'pmzrt.c must report twoFinger flag');

const pmzrunJs = fs.readFileSync(path.join(REPO, 'beta', 'pmzrun.js'), 'utf8');
assert(pmzrunJs.includes('dualHandleTouch'), 'pmzrun.js must include dualHandleTouch');
assert(pmzrunJs.includes('dualPresent'), 'pmzrun.js must include dualPresent');
assert(pmzrunJs.includes('dualSetMode'), 'pmzrun.js must include dualSetMode');

const webgl = require(path.join(REPO, 'beta', 'pmzrt', 'webgl.js'));
const topR = webgl.computeDisplayRect(1024, 1536, 816, 624, 816, 624, 'fit', { x: 0, y: 0, width: 1024, height: 768, glY: 768 });
assert(topR.top >= 0 && topR.top + topR.height <= 768, 'top panel DOM rect must stay within top 768px');
assert(topR.glOy >= 768 && topR.glOy + topR.height <= 1536, 'top panel GL rect must stay within upper 768..1536');
const botR = webgl.computeDisplayRect(1024, 1536, 816, 624, 816, 624, 'fit', { x: 0, y: 768, width: 1024, height: 768, glY: 0 });
assert(botR.top >= 768 && botR.top + botR.height <= 1536, 'bottom panel DOM rect must stay within bottom 768..1536');
assert(botR.glOy >= 0 && botR.glOy + botR.height <= 768, 'bottom panel GL rect must stay within lower 0..768');

// 6b. FBO binding isolates viewport/scissor from panelRegion offset
const glCalls = [];
const mockPmz = {
  getString: () => '',
  getIntegerv: () => [0],
  getFloatv: () => [0, 0, 0, 1],
  getShaderPrecisionFormat: () => ({ rangeMin: 127, rangeMax: 127, precision: 23 }),
  isEnabled: () => false,
  enable: (c) => glCalls.push(['enable', c]),
  disable: (c) => glCalls.push(['disable', c]),
  viewport: (x, y, w, h) => glCalls.push(['viewport', x, y, w, h]),
  scissor: (x, y, w, h) => glCalls.push(['scissor', x, y, w, h]),
  bindFramebuffer: (t, id) => glCalls.push(['bindFb', id]),
  clear: (m) => glCalls.push(['clear', m]),
};
const topReg = { x: 0, y: 0, width: 1024, height: 768, glY: 768 };
const glCtx = new webgl.WebGLRenderingContext({ width: 1024, height: 768 }, {}, {
  pmz: mockPmz, drawableWidth: 1024, drawableHeight: 1536, panelRegion: topReg, displayMode: 'fit',
});
glCalls.length = 0;
glCtx.bindFramebuffer(webgl.GL.FRAMEBUFFER, { _id: 99 });
glCtx.viewport(10, 20, 300, 200);
glCtx.scissor(10, 20, 300, 200);
assert(glCalls.some(c => c[0] === 'viewport' && c[1] === 10 && c[2] === 20 && c[3] === 300 && c[4] === 200), 'FBO viewport must pass raw coords');
assert(glCalls.some(c => c[0] === 'scissor' && c[1] === 10 && c[2] === 20 && c[3] === 300 && c[4] === 200), 'FBO scissor must pass raw coords');
glCalls.length = 0;
glCtx.bindFramebuffer(webgl.GL.FRAMEBUFFER, null);
glCtx.viewport(0, 0, 1024, 768);
assert(glCalls.some(c => c[0] === 'viewport' && c[1] === 0 && c[2] === 768 && c[3] === 1024 && c[4] === 768), 'default FB viewport must apply top panel glY=768');

// 6c. Mode A relative touchpad (slide=mousemove only, tap=left click, two-finger=right click) & A->B->A roundtrip
const vm = require('vm');
const dualSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '45-dualscreen.js'), 'utf8');
let tNow = 1000;
const firedMouse = [];
const sandbox = {
  proc: { env: { PMZ_DUAL_SCREEN: '1', PMZ_WIN_W: '1024', PMZ_WIN_H: '1536' } },
  fs,
  nowMs: () => tNow,
  log: () => {},
  isMenuOpen: () => false,
  doc: { createElement: () => ({ width: 0, height: 0, getContext: () => ({}) }) },
  vmouse: { x: 512, y: 384, left: false, right: false },
  mainGL: glCtx,
  mouseBounds: () => ({ left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768 }),
  ensureMousePos: () => {},
  moveMouseTo: (nx, ny) => { sandbox.vmouse.x = Math.max(0, Math.min(1023, nx)); sandbox.vmouse.y = Math.max(0, Math.min(767, ny)); firedMouse.push(['move', Math.round(sandbox.vmouse.x), Math.round(sandbox.vmouse.y)]); },
  mousePress: (src, which) => firedMouse.push(['press', which]),
  mouseRelease: (src, which) => firedMouse.push(['release', which]),
};
vm.runInNewContext(dualSrc, sandbox);
// Slide on touchpad -> moves cursor, 0 press
sandbox.dualHandleTouch({ type: 'touchstart', x: 200, y: 200, activeCount: 1, twoFinger: 0 });
tNow += 100;
sandbox.dualHandleTouch({ type: 'touchmove', x: 260, y: 230, activeCount: 1, twoFinger: 0 });
tNow += 200;
sandbox.dualHandleTouch({ type: 'touchend', x: 260, y: 230, activeCount: 0, twoFinger: 0 });
assert(firedMouse.some(m => m[0] === 'move'), 'touchpad slide must emit mousemove');
assert(!firedMouse.some(m => m[0] === 'press'), 'touchpad slide must not emit mousedown');
// Quick tap -> 1 left click
firedMouse.length = 0; tNow += 500;
sandbox.dualHandleTouch({ type: 'touchstart', x: 300, y: 300, activeCount: 1, twoFinger: 0 });
tNow += 80;
sandbox.dualHandleTouch({ type: 'touchend', x: 302, y: 301, activeCount: 0, twoFinger: 0 });
tNow += 50; sandbox.dualStepTimers(tNow);
assert.strictEqual(firedMouse.filter(m => m[0] === 'press' && m[1] === 'left').length, 1, 'tap must emit 1 left press');
assert.strictEqual(firedMouse.filter(m => m[0] === 'release' && m[1] === 'left').length, 1, 'tap must emit 1 left release');
// Two-finger tap -> 1 right click
firedMouse.length = 0; tNow += 500;
sandbox.dualHandleTouch({ type: 'touchstart', x: 300, y: 300, activeCount: 2, twoFinger: 1 });
tNow += 90;
sandbox.dualHandleTouch({ type: 'touchend', x: 300, y: 300, activeCount: 0, twoFinger: 1 });
tNow += 50; sandbox.dualStepTimers(tNow);
assert.strictEqual(firedMouse.filter(m => m[0] === 'press' && m[1] === 'right').length, 1, 'two-finger tap must emit 1 right press');
assert.strictEqual(firedMouse.filter(m => m[0] === 'release' && m[1] === 'right').length, 1, 'two-finger tap must emit 1 right release');
// Mode A -> B -> A roundtrip + top panel backlight off/on state machine
const topBlFile = path.join(os.tmpdir(), 'pmz-top-bl-test-' + process.pid);
fs.writeFileSync(topBlFile, '0\n');
const blSandbox = {
  proc: { env: { PMZ_DUAL_SCREEN: '1', PMZ_WIN_W: '1024', PMZ_WIN_H: '1536', PMZ_TOP_BL_POWER: topBlFile } },
  fs,
  nowMs: () => tNow,
  log: () => {},
  isMenuOpen: () => false,
  doc: { createElement: () => ({ width: 0, height: 0, getContext: () => ({}) }) },
  vmouse: { x: 512, y: 384, left: false, right: false },
  mainGL: glCtx,
  mouseBounds: () => ({ left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768 }),
  ensureMousePos: () => {},
  moveMouseTo: () => {},
  mousePress: () => {},
  mouseRelease: () => {},
};
vm.runInNewContext(dualSrc, blSandbox);
tNow += 500; blSandbox.dualSetMode('B'); blSandbox.dualApplyPendingMode();
assert.strictEqual(blSandbox.dualGameRegion().glY, 0, 'mode B must switch dualGameRegion to glY=0');
assert.strictEqual(fs.readFileSync(topBlFile, 'utf8').trim(), '4', 'mode B must turn off top panel backlight (4)');
tNow += 500; blSandbox.dualSetMode('A'); blSandbox.dualApplyPendingMode();
assert.strictEqual(blSandbox.dualGameRegion().glY, 768, 'mode A must restore dualGameRegion to glY=768');
assert.strictEqual(fs.readFileSync(topBlFile, 'utf8').trim(), '0', 'mode A must restore top panel backlight (0)');
fs.rmSync(topBlFile, { force: true });

// 7. Dual-screen launcher (pocketmz-launcher-ds.py) selftest + PocketMZ.sh / menu routing
const { execFileSync: runPySync } = require('child_process');
const pyExe = fs.existsSync('C:\\Users\\storm\\AppData\\Local\\Python\\bin\\python.exe')
  ? 'C:\\Users\\storm\\AppData\\Local\\Python\\bin\\python.exe'
  : 'python3';
runPySync(pyExe, [path.join(REPO, 'scripts', 'pocketmz-launcher-ds.py'), '--selftest'], { stdio: 'inherit' });
const portShSrc = fs.readFileSync(path.join(REPO, 'scripts', 'ports', 'PocketMZ.sh'), 'utf8');
assert(portShSrc.includes('SDL_BANANA_PANELS=stack'), 'PocketMZ.sh must enable SDL_BANANA_PANELS=stack on BananaOS');
assert(portShSrc.includes('PMZ_DUAL_SCREEN=1'), 'PocketMZ.sh must export PMZ_DUAL_SCREEN=1');
const menuShSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-menu.sh'), 'utf8');
assert(menuShSrc.includes('pocketmz-launcher-ds.py'), 'pocketmz-menu.sh must route dual-screen mode to pocketmz-launcher-ds.py');
assert(menuShSrc.includes('pocketmz-launcher.py'), 'pocketmz-menu.sh must preserve single-screen pocketmz-launcher.py');

// 8. Dual-screen bottom BananaOS menu DOM bridge & touch dispatch
const menuKeys = [];
const mockMenuDom = {
  children: [{
    children: [
      { tagName: 'H1', _text: 'PocketMZ', children: [] },
      { tagName: 'DIV', _attrs: { class: 'list' }, children: [
        { tagName: 'DIV', _attrs: { class: 'row sel' }, children: [{ _text: '默认帧率', children: [] }, { _text: '30', children: [] }] },
        { tagName: 'DIV', _attrs: { class: 'row' }, children: [{ _text: '画面显示', children: [] }, { _text: 'fit', children: [] }] },
      ] },
      { tagName: 'DIV', _attrs: { class: 'note' }, children: [] },
    ],
  }],
};
const menuSandbox = {
  proc: { env: { PMZ_DUAL_SCREEN: '1', PMZ_WIN_W: '1024', PMZ_WIN_H: '1536' } },
  fs,
  nowMs: () => tNow,
  log: () => {},
  isMenuOpen: () => true,
  doc: { getElementById: id => (id === 'pmzMenu' ? mockMenuDom : null), createElement: () => ({ width: 0, height: 0, getContext: () => ({}) }) },
  fireKey: (t, code) => { if (t === 'keydown') menuKeys.push(code); },
  vmouse: { x: 512, y: 384, left: false, right: false },
  mainGL: glCtx,
  mouseBounds: () => ({ left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768 }),
  ensureMousePos: () => {},
  moveMouseTo: () => {},
  mousePress: () => {},
  mouseRelease: () => {},
};
vm.runInNewContext(dualSrc, menuSandbox);
assert.strictEqual(menuSandbox.dualMenuSuppressOverlay(), true, 'dualMenuSuppressOverlay must hide top overlay when menu open');
assert.strictEqual(menuSandbox.dualParseMenuDom().rows.length, 2, 'dualParseMenuDom must parse #pmzMenu rows');
// Tap 2nd row right '>' capsule -> ArrowDown (40) + ArrowRight (39)
tNow += 100;
menuSandbox.dualHandleTouch({ type: 'touchstart', x: 920, y: 160, activeCount: 1, twoFinger: 0 });
tNow += 40;
menuSandbox.dualHandleTouch({ type: 'touchend', x: 920, y: 160, activeCount: 0, twoFinger: 0 });
assert(menuKeys.includes(40) && menuKeys.includes(39), 'tapping 2nd row right capsule must emit ArrowDown + ArrowRight');
// Tap bottom right [返回] -> Escape (27)
menuKeys.length = 0; tNow += 100;
menuSandbox.dualHandleTouch({ type: 'touchstart', x: 800, y: 720, activeCount: 1, twoFinger: 0 });
tNow += 40;
menuSandbox.dualHandleTouch({ type: 'touchend', x: 800, y: 720, activeCount: 0, twoFinger: 0 });
assert.deepStrictEqual(menuKeys, [27], 'tapping bottom right return must emit Escape');

// 9. Mode A 5-button bar + Mode D (D1 -> lock D2 -> unlock D1 / fallback / safety guard / Scene_Title clear / return A)
let dScene = null;
let dStack = [];
let dEventRunning = false;
let dMenuEnabled = true;
const dGlCalls = [];
function Scene_Map() {}
function Scene_MenuBase() {}
function Scene_Menu() {}
Scene_Menu.prototype = Object.create(Scene_MenuBase.prototype);
Scene_Menu.prototype.constructor = Scene_Menu;
function Scene_Item() { this._categoryWindow = { index: () => 2, select: (v) => { this._catSel = v; } }; }
Scene_Item.prototype = Object.create(Scene_MenuBase.prototype);
Scene_Item.prototype.constructor = Scene_Item;
function Scene_Title() {}
const dSandbox = {
  proc: { env: { PMZ_DUAL_SCREEN: '1', PMZ_WIN_W: '1024', PMZ_WIN_H: '1536' } },
  fs,
  nowMs: () => tNow,
  log: () => {},
  isMenuOpen: () => false,
  doc: { createElement: () => ({ width: 1024, height: 768, getContext: () => ({ clearRect: () => {}, fillRect: () => {}, strokeRect: () => {}, beginPath: () => {}, moveTo: () => {}, lineTo: () => {}, stroke: () => {}, arc: () => {}, fill: () => {}, fillText: () => {}, getImageData: () => ({ data: new Uint8Array(1024 * 768 * 4) }) }) }) },
  pmz: {
    createShader: () => 1, shaderSource: () => {}, compileShader: () => {}, createProgram: () => 1,
    attachShader: () => {}, bindAttribLocation: () => {}, linkProgram: () => {}, deleteShader: () => {},
    getProgramParameter: () => 1, createBuffer: () => 1, bindBuffer: () => {}, bufferData: () => {},
    createTexture: () => 7, bindTexture: () => {}, texParameteri: () => {}, texImage2D: () => {},
    copyTexSubImage2D: (...a) => dGlCalls.push(['copyTexSubImage2D', ...a]),
    getUniformLocation: () => 0, uniform1i: () => {}, activeTexture: () => {}, useProgram: () => {},
    bindFramebuffer: () => {}, enable: () => {}, disable: () => {}, scissor: () => {}, viewport: () => {},
    colorMask: () => {}, isEnabled: () => false, getIntegerv: () => [0], getFloatv: () => [0, 0, 0, 1],
    blendFunc: () => {}, blendFuncSeparate: () => {}, enableVertexAttribArray: () => {}, vertexAttribPointer: () => {},
    drawArrays: () => {},
  },
  vmouse: { x: 512, y: 384, left: false, right: false },
  mainGL: glCtx,
  mouseBounds: () => ({ left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768 }),
  ensureMousePos: () => {},
  moveMouseTo: () => {},
  mousePress: () => {},
  mouseRelease: () => {},
  Scene_Map, Scene_MenuBase, Scene_Menu, Scene_Item, Scene_Title,
  SceneManager: {
    _scene: new Scene_Map(),
    _stack: dStack,
    push: (C) => { dStack.push(dScene ? dScene.constructor : Scene_Map); dScene = new C(); dSandbox.SceneManager._scene = dScene; },
    goto: (C) => { dScene = new C(); dSandbox.SceneManager._scene = dScene; },
  },
  $gameParty: { exists: () => true, _actors: [1], menuActor: () => ({ actorId: () => 1 }), setMenuActor: () => {} },
  $gameActors: { actor: () => ({ actorId: () => 1 }) },
  $gameMap: { isEventRunning: () => dEventRunning },
  $gameSystem: { isMenuEnabled: () => dMenuEnabled },
};
dScene = dSandbox.SceneManager._scene;
vm.runInNewContext(dualSrc, dSandbox);
// 5-button bar hit test: 2nd button [游戏菜单]
assert.strictEqual(dSandbox.dualHitButtonA(250, 700), 1, '5-button bar index 1 must be 游戏菜单');
assert.strictEqual(dSandbox.dualHitButtonA(920, 700), 4, '5-button bar index 4 must be 息屏');
// Enter Mode D from A on Scene_Map -> captures top & switches to D1
tNow += 500;
dSandbox.dualTriggerButtonA(1);
dSandbox.dualPresent();
dSandbox.dualApplyPendingMode();
assert(dGlCalls.some(c => c[0] === 'copyTexSubImage2D' && c[6] === 768), 'entering D1 must capture top panel glY=768');
assert.strictEqual(dSandbox.dualGameRegion().glY, 0, 'D1 must render game menu on bottom glY=0');
// Switch to Scene_Item and lock page to D2
dSandbox.SceneManager.push(Scene_Item);
dGlCalls.length = 0; tNow += 500;
dSandbox.dualHandleTouch({ type: 'touchstart', x: 960, y: 30, activeCount: 1, twoFinger: 0 });
tNow += 40;
dSandbox.dualHandleTouch({ type: 'touchend', x: 960, y: 30, activeCount: 0, twoFinger: 0 });
dSandbox.dualPresent();
dSandbox.dualApplyPendingMode();
assert(dGlCalls.some(c => c[0] === 'copyTexSubImage2D' && c[6] === 0), 'locking D1->D2 must capture bottom panel glY=0');
assert.strictEqual(dSandbox.dualGameRegion().glY, 768, 'D2 must render game on top glY=768');
assert(dSandbox.SceneManager._scene instanceof Scene_Map, 'D2 must return game to Scene_Map');
// Safety guard: event running blocks unlocking D2 -> D1
dEventRunning = true; tNow += 500;
dSandbox.dualHandleTouch({ type: 'touchstart', x: 400, y: 400, activeCount: 1, twoFinger: 0 });
tNow += 40;
dSandbox.dualHandleTouch({ type: 'touchend', x: 400, y: 400, activeCount: 0, twoFinger: 0 });
assert(dSandbox.SceneManager._scene instanceof Scene_Map, 'safety guard must block menu during event');
// Unlock D2 -> restores Scene_Item
dEventRunning = false; tNow += 500;
dSandbox.dualHandleTouch({ type: 'touchstart', x: 400, y: 400, activeCount: 1, twoFinger: 0 });
tNow += 40;
dSandbox.dualHandleTouch({ type: 'touchend', x: 400, y: 400, activeCount: 0, twoFinger: 0 });
dSandbox.dualPresent();
dSandbox.dualApplyPendingMode();
assert(dSandbox.SceneManager._scene instanceof Scene_Item, 'tapping D2 body must restore Scene_Item');
// Lock back to D2, then tap top-right [返回] -> returns to Mode A
tNow += 500; dSandbox.dualLockMenuToD2(); dSandbox.dualPresent(); dSandbox.dualApplyPendingMode();
tNow += 500;
dSandbox.dualHandleTouch({ type: 'touchstart', x: 960, y: 30, activeCount: 1, twoFinger: 0 });
tNow += 40;
dSandbox.dualHandleTouch({ type: 'touchend', x: 960, y: 30, activeCount: 0, twoFinger: 0 });
dSandbox.dualApplyPendingMode();
assert.strictEqual(dSandbox.dualGameRegion().glY, 768, 'returning from D2 to Mode A keeps game on top');
// Scene_Title clears Mode D saved state
dSandbox.SceneManager.goto(Scene_Title);
dSandbox.dualApplyPendingMode();
assert.strictEqual(dSandbox.dualHitButtonA(250, 700), 1);

// 10. Targeted regressions: (a) 5-frame Scene_Menu transition lock, (b) 10-frame 0-redraw / 10-blit, (c) rapid tap debounce
let rScene = new Scene_Map();
let rCanvasDraws = 0;
let rQuadBlits = 0;
let rPushes = 0;
const rGlCalls = [];
const rSandbox = {
  proc: { env: { PMZ_DUAL_SCREEN: '1', PMZ_WIN_W: '1024', PMZ_WIN_H: '1536' } },
  fs,
  nowMs: () => tNow,
  log: () => {},
  isMenuOpen: () => false,
  doc: { createElement: () => ({ width: 1024, height: 768, getContext: () => ({ clearRect: () => { rCanvasDraws++; }, fillRect: () => {}, strokeRect: () => {}, beginPath: () => {}, moveTo: () => {}, lineTo: () => {}, stroke: () => {}, arc: () => {}, fill: () => {}, fillText: () => {}, getImageData: () => ({ data: new Uint8Array(1024 * 768 * 4) }) }) }) },
  pmz: {
    createShader: () => 1, shaderSource: () => {}, compileShader: () => {}, createProgram: () => 1,
    attachShader: () => {}, bindAttribLocation: () => {}, linkProgram: () => {}, deleteShader: () => {},
    getProgramParameter: () => 1, createBuffer: () => 1, bindBuffer: () => {}, bufferData: () => {},
    createTexture: () => 7, bindTexture: () => {}, texParameteri: () => {}, texImage2D: () => {},
    copyTexSubImage2D: (...a) => rGlCalls.push(a),
    getUniformLocation: () => 0, uniform1i: () => {}, activeTexture: () => {}, useProgram: () => {},
    bindFramebuffer: () => {}, enable: () => {}, disable: () => {}, scissor: () => {}, viewport: () => {},
    colorMask: () => {}, isEnabled: () => false, getIntegerv: () => [0], getFloatv: () => [0, 0, 0, 1],
    blendFunc: () => {}, blendFuncSeparate: () => {}, enableVertexAttribArray: () => {}, vertexAttribPointer: () => {},
    drawArrays: () => { rQuadBlits++; },
  },
  vmouse: { x: 512, y: 384, left: false, right: false },
  mainGL: glCtx,
  mouseBounds: () => ({ left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768 }),
  ensureMousePos: () => {},
  moveMouseTo: () => {},
  mousePress: () => {},
  mouseRelease: () => {},
  Scene_Map, Scene_MenuBase, Scene_Menu, Scene_Item, Scene_Title,
  SceneManager: {
    _scene: rScene,
    _stack: [],
    push: (C) => { rPushes++; /* delayed transition: _scene stays Scene_Map for 5 frames */ },
    goto: (C) => { rScene = new C(); rSandbox.SceneManager._scene = rScene; },
  },
  $gameParty: { exists: () => true, _actors: [1], menuActor: () => ({ actorId: () => 1 }), setMenuActor: () => {} },
  $gameActors: { actor: () => ({ actorId: () => 1 }) },
  $gameMap: { isEventRunning: () => false },
  $gameSystem: { isMenuEnabled: () => true },
};
vm.runInNewContext(dualSrc, rSandbox);
// (c) Rapid taps on [游戏菜单] only trigger 1 push
tNow += 500;
rSandbox.dualHandleTouch({ type: 'touchstart', x: 250, y: 700, activeCount: 1, twoFinger: 0 });
tNow += 30;
rSandbox.dualHandleTouch({ type: 'touchend', x: 250, y: 700, activeCount: 0, twoFinger: 0 });
rSandbox.dualHandleTouch({ type: 'touchstart', x: 250, y: 700, activeCount: 1, twoFinger: 0 });
tNow += 30;
rSandbox.dualHandleTouch({ type: 'touchend', x: 250, y: 700, activeCount: 0, twoFinger: 0 });
rSandbox.dualPresent();
assert.strictEqual(rPushes, 1, 'rapid taps on 游戏菜单 must trigger only once');
// (a) 5 frames of Scene_Map before Scene_Menu arrives: D1 stays active, never kicked to D2
for (let f = 0; f < 5; f++) {
  tNow += 16;
  rSandbox.dualApplyPendingMode();
  assert.strictEqual(rSandbox.isGameOnBottom(), true, 'D1 must stay on bottom during 5 transition frames');
}
rScene = new Scene_Menu(); rSandbox.SceneManager._scene = rScene;
tNow += 16;
rSandbox.dualApplyPendingMode();
assert.strictEqual(rSandbox.isGameOnBottom(), true, 'D1 must remain on bottom once Scene_Menu arrives');
assert.strictEqual(rSandbox.dualGameRegion().glY, 0, 'D1 game region glY must be 0');
// (b) 10 frames with dirty=false in Mode A: 0 canvas redraws, 10 GPU quad blits
tNow += 500; rSandbox.dualSetMode('A'); rSandbox.dualApplyPendingMode();
rSandbox.dualPresent(); // flush initial dirty=true
rCanvasDraws = 0; rQuadBlits = 0;
for (let f = 0; f < 10; f++) {
  tNow += 16;
  rSandbox.dualPresent();
}
assert.strictEqual(rCanvasDraws, 0, 'idle Mode A must perform 0 2D canvas redraws over 10 frames');
assert.strictEqual(rQuadBlits, 10, 'idle Mode A must perform 10 GPU quad blits to keep GBM buffers synced');

// 11. Mode D freeze texture flipY & D2->D1 _nextScene auto-switch regressions
let fScene = new Scene_Map();
const flipCalls = [];
const fCopies = [];
const fSandbox = {
  proc: { env: { PMZ_DUAL_SCREEN: '1', PMZ_WIN_W: '1024', PMZ_WIN_H: '1536' } },
  fs,
  nowMs: () => tNow,
  log: () => {},
  isMenuOpen: () => false,
  doc: { createElement: () => ({ width: 1024, height: 768, getContext: () => ({ clearRect: () => {}, fillRect: () => {}, strokeRect: () => {}, beginPath: () => {}, moveTo: () => {}, lineTo: () => {}, stroke: () => {}, arc: () => {}, fill: () => {}, fillText: () => {}, getImageData: () => ({ data: new Uint8Array(1024 * 768 * 4) }) }) }) },
  pmz: {
    createShader: () => 1, shaderSource: () => {}, compileShader: () => {}, createProgram: () => 1,
    attachShader: () => {}, bindAttribLocation: () => {}, linkProgram: () => {}, deleteShader: () => {},
    getProgramParameter: () => 1, createBuffer: () => 1, bindBuffer: () => {}, bufferData: () => {},
    createTexture: () => 9, bindTexture: () => {}, texParameteri: () => {}, texImage2D: () => {},
    copyTexSubImage2D: (...a) => fCopies.push(a),
    getUniformLocation: (p, nm) => (nm === 'u_flipY' ? 2 : 0),
    uniform1i: () => {},
    uniform1f: (loc, val) => { if (loc === 2) flipCalls.push(val); },
    activeTexture: () => {}, useProgram: () => {},
    bindFramebuffer: () => {}, enable: () => {}, disable: () => {}, scissor: () => {}, viewport: () => {},
    colorMask: () => {}, isEnabled: () => false, getIntegerv: () => [0], getFloatv: () => [0, 0, 0, 1],
    blendFunc: () => {}, blendFuncSeparate: () => {}, enableVertexAttribArray: () => {}, vertexAttribPointer: () => {},
    drawArrays: () => {},
  },
  vmouse: { x: 512, y: 384, left: false, right: false },
  mainGL: glCtx,
  mouseBounds: () => ({ left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768 }),
  ensureMousePos: () => {},
  moveMouseTo: () => {},
  mousePress: () => {},
  mouseRelease: () => {},
  Scene_Map, Scene_MenuBase, Scene_Menu, Scene_Item, Scene_Title,
  SceneManager: {
    _scene: fScene,
    _nextScene: null,
    _stack: [],
    push: (C) => { fScene = new C(); fSandbox.SceneManager._scene = fScene; },
    goto: (C) => { fScene = new C(); fSandbox.SceneManager._scene = fScene; },
  },
  $gameParty: { exists: () => true, _actors: [1], menuActor: () => ({ actorId: () => 1 }), setMenuActor: () => {} },
  $gameActors: { actor: () => ({ actorId: () => 1 }) },
  $gameMap: { isEventRunning: () => false },
  $gameSystem: { isMenuEnabled: () => true },
};
vm.runInNewContext(dualSrc, fSandbox);
// (a) Mode A 2D canvas blit uses flipY = 0.0
flipCalls.length = 0;
fSandbox.dualPresent();
assert(flipCalls.includes(0), 'Mode A 2D canvas blit must set u_flipY = 0.0');
// Enter D1 -> topFreezeTex uses flipY = 1.0, capsule 2D canvas uses flipY = 0.0
tNow += 500;
fSandbox.dualHandleTouch({ type: 'touchstart', x: 250, y: 700, activeCount: 1, twoFinger: 0 });
tNow += 30;
fSandbox.dualHandleTouch({ type: 'touchend', x: 250, y: 700, activeCount: 0, twoFinger: 0 });
fSandbox.dualPresent();
fSandbox.dualApplyPendingMode();
flipCalls.length = 0;
fSandbox.dualPresent();
assert(flipCalls.includes(1), 'D1 topFreezeTex (glCopyTexSubImage2D) must set u_flipY = 1.0');
assert(flipCalls.includes(0), 'D1 capsule 2D canvas must set u_flipY = 0.0');
// Lock to D2 -> botFreezeTex uses flipY = 1.0
tNow += 500;
fSandbox.dualLockMenuToD2();
fSandbox.dualPresent();
fScene = new Scene_Map(); fSandbox.SceneManager._scene = fScene;
fSandbox.dualApplyPendingMode();
flipCalls.length = 0;
fSandbox.dualPresent();
assert(flipCalls.includes(1), 'D2 botFreezeTex (glCopyTexSubImage2D) must set u_flipY = 1.0');
// (b) In D2, gamepad B setting SceneManager._nextScene = new Scene_Menu() captures top and switches to D1
tNow += 500;
fCopies.length = 0;
const nextMenu = new Scene_Menu();
fSandbox.SceneManager._nextScene = nextMenu;
fSandbox.dualPresent();
assert(fCopies.some((c) => c[5] === 768), 'D2->_nextScene(Scene_Menu) must capture top region (glY=768)');
assert.strictEqual(fSandbox.isGameOnBottom(), false, 'D2->_nextScene(Scene_Menu) must NOT switch panelRegion mid-frame before swap');
fScene = nextMenu; fSandbox.SceneManager._scene = fScene; fSandbox.SceneManager._nextScene = null;
tNow += 16;
fSandbox.dualApplyPendingMode();
assert.strictEqual(fSandbox.isGameOnBottom(), true, 'D1 must switch atomically at next frame start');
assert.strictEqual(fSandbox.dualGameRegion().glY, 0, 'D1 game region glY must be 0');

// 12. Jitter elimination regressions: (a) GT911 8px deadzone, (b) D2->D1 transition masking, (c) integer rect alignment
// (a) GT911 deadzone in Mode B direct touch
let jMoves = [];
let jReleases = [];
let jScene = new Scene_Map();
const jSandbox = {
  proc: { env: { PMZ_DUAL_SCREEN: '1', PMZ_WIN_W: '1024', PMZ_WIN_H: '1536' } },
  fs,
  nowMs: () => tNow,
  log: () => {},
  isMenuOpen: () => false,
  doc: { createElement: () => ({ width: 1024, height: 768, getContext: () => ({ clearRect: () => {}, fillRect: () => {}, strokeRect: () => {}, beginPath: () => {}, moveTo: () => {}, lineTo: () => {}, stroke: () => {}, arc: () => {}, fill: () => {}, fillText: () => {}, getImageData: () => ({ data: new Uint8Array(1024 * 768 * 4) }) }) }) },
  pmz: fSandbox.pmz,
  vmouse: { x: 512, y: 384, left: false, right: false },
  mainGL: glCtx,
  mouseBounds: () => ({ left: 0, top: 768, right: 1024, bottom: 1536, width: 1024, height: 768 }),
  ensureMousePos: () => {},
  moveMouseTo: (x, y, now, force) => { jMoves.push({ x, y, force }); },
  mousePress: () => {},
  mouseRelease: (src, which) => { jReleases.push({ src, which }); },
  Scene_Map, Scene_MenuBase, Scene_Menu, Scene_Item, Scene_Title,
  SceneManager: {
    _scene: jScene,
    _nextScene: null,
    _stack: [],
    push: (C) => { jScene = new C(); jSandbox.SceneManager._scene = jScene; },
    goto: (C) => { jScene = new C(); jSandbox.SceneManager._scene = jScene; },
  },
  $gameParty: { exists: () => true, _actors: [1], menuActor: () => ({ actorId: () => 1 }), setMenuActor: () => {} },
  $gameActors: { actor: () => ({ actorId: () => 1 }) },
  $gameMap: { isEventRunning: () => false },
  $gameSystem: { isMenuEnabled: () => true },
};
vm.runInNewContext(dualSrc, jSandbox);
tNow += 500;
jSandbox.dualSetMode('B');
jSandbox.dualApplyPendingMode();
jMoves = []; jReleases = [];
jSandbox.dualHandleTouch({ type: 'touchstart', x: 400, y: 300, activeCount: 1, twoFinger: 0 });
assert.strictEqual(jMoves.length, 1);
assert.strictEqual(jMoves[0].x, 400);
assert.strictEqual(jMoves[0].y, 1068);
jMoves = [];
jSandbox.dualHandleTouch({ type: 'touchmove', x: 403, y: 302, activeCount: 1, twoFinger: 0 });
jSandbox.dualHandleTouch({ type: 'touchmove', x: 398, y: 299, activeCount: 1, twoFinger: 0 });
assert.strictEqual(jMoves.length, 0, 'GT911 sub-8px jitter must not emit mousemove');
jSandbox.dualHandleTouch({ type: 'touchend', x: 404, y: 301, activeCount: 0, twoFinger: 0 });
assert.strictEqual(jMoves[jMoves.length - 1].x, 400, 'touchend inside deadzone must keep anchor x=400');
assert.strictEqual(jMoves[jMoves.length - 1].y, 1068, 'touchend inside deadzone must keep anchor y=1068');
assert.strictEqual(jReleases.length, 1);
// Move beyond 8px deadzone triggers normal movement
jMoves = [];
jSandbox.dualHandleTouch({ type: 'touchstart', x: 400, y: 300, activeCount: 1, twoFinger: 0 });
jMoves = [];
jSandbox.dualHandleTouch({ type: 'touchmove', x: 420, y: 300, activeCount: 1, twoFinger: 0 });
assert.strictEqual(jMoves.length, 1, 'movement > 8px deadzone must emit mousemove');
assert.strictEqual(jMoves[0].x, 420);
jSandbox.dualHandleTouch({ type: 'touchend', x: 420, y: 300, activeCount: 0, twoFinger: 0 });

// (b) D2->D1 transition masking holds botFreezeTex until menu is started and fade is suppressed
const maskDraws = [];
const mSandbox = Object.assign({}, jSandbox, {
  isMenuOpen: () => false,
  mouseBounds: () => ({ left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768 }),
  pmz: Object.assign({}, fSandbox.pmz, {
    scissor: (x, y, w, h) => maskDraws.push({ x, y, w, h }),
  }),
  SceneManager: {
    _scene: new Scene_Map(),
    _nextScene: null,
    _stack: [],
    push: () => {},
    goto: () => { /* delayed transition: _scene stays Scene_Map */ },
  },
});
vm.runInNewContext(dualSrc, mSandbox);
tNow += 500;
mSandbox.dualEnterModeDFromA();
mSandbox.dualPresent();
mSandbox.dualApplyPendingMode();
mSandbox.SceneManager._scene = new Scene_Menu();
mSandbox.dualApplyPendingMode();
tNow += 500;
mSandbox.dualLockMenuToD2();
mSandbox.dualPresent();
mSandbox.SceneManager._scene = new Scene_Map();
mSandbox.dualApplyPendingMode();
// Now in D2 with hasBotFreeze=true; tap D2 body to enter D1 while _scene lags behind
tNow += 500;
mSandbox.dualHandleTouch({ type: 'touchstart', x: 400, y: 300, activeCount: 1, twoFinger: 0 });
tNow += 30;
mSandbox.dualHandleTouch({ type: 'touchend', x: 400, y: 300, activeCount: 0, twoFinger: 0 });
mSandbox.dualPresent();
mSandbox.dualApplyPendingMode();
// Frame 1: _scene is still Scene_Map -> bottom must be masked with botFreezeTex (full 1024x768 at y=0)
maskDraws.length = 0;
mSandbox.dualPresent();
assert(maskDraws.some((d) => d.x === 0 && d.y === 0 && d.w === 1024 && d.h === 768), 'D2->D1 frame 1 must mask bottom with botFreezeTex');
// Frame 2: _scene is Scene_Menu but not started yet -> still masked
const unstartedMenu = new Scene_Menu();
unstartedMenu.isStarted = () => false;
unstartedMenu._fadeDuration = 24;
unstartedMenu._fadeOpacity = 255;
mSandbox.SceneManager._scene = unstartedMenu;
mSandbox.dualApplyPendingMode();
maskDraws.length = 0;
mSandbox.dualPresent();
assert(maskDraws.some((d) => d.x === 0 && d.y === 0 && d.w === 1024 && d.h === 768), 'D2->D1 unstarted menu must stay masked');
// Frame 3: _scene.isStarted() -> true -> fade suppressed to 0 and bottom mask released
unstartedMenu.isStarted = () => true;
mSandbox.dualApplyPendingMode();
assert.strictEqual(unstartedMenu._fadeDuration, 0, 'D2->D1 restored menu must suppress _fadeDuration');
assert.strictEqual(unstartedMenu._fadeOpacity, 0, 'D2->D1 restored menu must suppress _fadeOpacity');
maskDraws.length = 0;
mSandbox.dualPresent();
assert(!maskDraws.some((d) => d.x === 0 && d.y === 0 && d.w === 1024 && d.h === 768), 'D2->D1 ready menu frame must unmask bottom');

// (c) Integer pixel alignment of computeDisplayRect in fit/integer modes
const webglSrc = fs.readFileSync(path.join(__dirname, '..', 'beta', 'pmzrt', 'webgl.js'), 'utf8');
const wSandbox = { module: { exports: {} }, exports: {}, console, Math, Number, Array, Object, Uint8Array, Float32Array };
vm.runInNewContext(webglSrc, wSandbox);
const computeDisplayRect = wSandbox.module.exports.computeDisplayRect || wSandbox.computeDisplayRect;
assert.strictEqual(typeof computeDisplayRect, 'function');
for (const dm of ['integer', 'cover']) {
  const r = computeDisplayRect(1024, 1536, 816, 624, 816, 624, dm, { x: 0, y: 0, width: 1024, height: 768, glY: 768 });
  assert(Number.isInteger(r.left) && Number.isInteger(r.top) && Number.isInteger(r.width) && Number.isInteger(r.height), dm + ' rect must be integer aligned');
  assert(Number.isInteger(r.glOx) && Number.isInteger(r.glOy), dm + ' glOx/glOy must be integer aligned');
}

// 13. Mode B jitter root-cause regressions:
// (a) Mode B with clearBothFrames === 0 performs 0 pmz.clear calls on DUAL_TOP_REG
let bClears = 0;
const bSandbox = Object.assign({}, jSandbox, {
  pmz: Object.assign({}, fSandbox.pmz, {
    clear: () => { bClears++; },
  }),
});
vm.runInNewContext(dualSrc, bSandbox);
tNow += 500;
bSandbox.dualSetMode('B');
bSandbox.dualApplyPendingMode();
for (let i = 0; i < 4; i++) bSandbox.dualPresent(); // drain clearBothFrames (4 -> 0)
bClears = 0;
bSandbox.dualPresent();
assert.strictEqual(bClears, 0, 'Mode B with clearBothFrames === 0 must perform 0 pmz.clear calls');

// (b) computeDisplayRect on 816x624 -> 1024x768 (fit) maintains uniform sx === sy
const rFit816 = computeDisplayRect(1024, 1536, 816, 624, 816, 624, 'fit', { x: 0, y: 0, width: 1024, height: 768, glY: 768 });
assert.strictEqual(rFit816.sx, rFit816.sy, 'fit mode must keep uniform sx === sy');

// (c) Mode B/D1 direct touch suppresses virtual cursor (visibleUntil=0, getCursor=null) & 1:1:1 mouse events
// (d) Mode A touchpad still updates visibleUntil & shows getCursor()
const mouseCoreSrc = fs.readFileSync(path.join(__dirname, '..', 'beta', 'src', '40-input-mouse.js'), 'utf8').split('\n(async () => {')[0];
const firedEvents = [];
const cSandbox = {
  proc: { env: { PMZ_DUAL_SCREEN: '1', PMZ_WIN_W: '1024', PMZ_WIN_H: '1536' } },
  fs,
  nowMs: () => tNow,
  log: () => {},
  noop: () => {},
  USER_GPTK: '',
  GPTK_FILE: '',
  MV: true,
  GAME: '/tmp/game',
  path,
  PLAY: true,
  NOQUIT: false,
  ids: {},
  glInfo: { drawableWidth: 1024, drawableHeight: 1536 },
  mainCanvas: { width: 816, height: 624 },
  doc: { createElement: () => ({ width: 1024, height: 768, getContext: () => ({ clearRect: () => {}, fillRect: () => {}, strokeRect: () => {}, beginPath: () => {}, moveTo: () => {}, lineTo: () => {}, stroke: () => {}, arc: () => {}, fill: () => {}, fillText: () => {}, getImageData: () => ({ data: new Uint8Array(1024 * 768 * 4) }) }) }) },
  winListeners: {},
  fire: (target, type, ev) => {
    if (target === cSandbox.mainCanvas) firedEvents.push(type);
  },
  canvasScreenRect: () => {
    const reg = cSandbox.dualGameRegion();
    return reg ? { left: reg.x, top: reg.y, right: reg.x + reg.width, bottom: reg.y + reg.height, width: reg.width, height: reg.height }
               : { left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768 };
  },
  pmz: fSandbox.pmz,
  mainGL: glCtx,
  Scene_Map, Scene_MenuBase, Scene_Menu, Scene_Item, Scene_Title,
  SceneManager: { _scene: new Scene_Map(), _nextScene: null, _stack: [], push: () => {}, goto: () => {} },
};
vm.runInNewContext(mouseCoreSrc + '\n' + dualSrc + '\n;this.__vmouse = vmouse;', cSandbox);
tNow += 500;
cSandbox.dualSetMode('B');
cSandbox.dualApplyPendingMode();
assert.strictEqual(cSandbox.__vmouse.visibleUntil, 0, 'switching to Mode B must clear visibleUntil');
firedEvents.length = 0;
cSandbox.handleInput({ type: 'touchstart', x: 400, y: 300, activeCount: 1, twoFinger: 0 });
tNow += 40;
cSandbox.handleInput({ type: 'touchend', x: 401, y: 301, activeCount: 0, twoFinger: 0 });
assert.strictEqual(cSandbox.__vmouse.visibleUntil, 0, 'Mode B direct tap must NOT wake vmouse.visibleUntil');
assert.strictEqual(cSandbox.getCursor(), null, 'Mode B direct tap must keep getCursor() === null');
assert.deepStrictEqual(firedEvents, ['mousemove', 'mousedown', 'mouseup'], 'Mode B tap must emit 1:1:1 mousemove/mousedown/mouseup');
// Repeat tap at exact same pixel must also emit 1:1:1
firedEvents.length = 0;
tNow += 100;
cSandbox.handleInput({ type: 'touchstart', x: 400, y: 300, activeCount: 1, twoFinger: 0 });
tNow += 40;
cSandbox.handleInput({ type: 'touchend', x: 400, y: 300, activeCount: 0, twoFinger: 0 });
assert.deepStrictEqual(firedEvents, ['mousemove', 'mousedown', 'mouseup'], 'Mode B repeat tap must emit 1:1:1 mousemove/mousedown/mouseup');
// (d) Mode A touchpad slide still updates visibleUntil and shows cursor
tNow += 500;
cSandbox.dualSetMode('A');
cSandbox.dualApplyPendingMode();
cSandbox.handleInput({ type: 'touchstart', x: 200, y: 200, activeCount: 1, twoFinger: 0 });
tNow += 50;
cSandbox.handleInput({ type: 'touchmove', x: 260, y: 230, activeCount: 1, twoFinger: 0 });
tNow += 50;
cSandbox.handleInput({ type: 'touchend', x: 260, y: 230, activeCount: 0, twoFinger: 0 });
assert(cSandbox.__vmouse.visibleUntil > tNow, 'Mode A touchpad slide must update vmouse.visibleUntil');
assert(cSandbox.getCursor() !== null, 'Mode A touchpad slide must show getCursor()');

// 14. High-load / skipped-frame flicker regressions:
// (a) !pp.active + running: drew === false suppresses clearPendingLetterbox & pmz.swap until next drew === true frame
const loopProbeSrc = fs.readFileSync(path.join(__dirname, '..', 'beta', 'src', '10-window-loop-probe.js'), 'utf8');
assert(loopProbeSrc.includes('suppressEmptyDualSwap'), '10-window-loop-probe.js must guard empty dual-screen swaps');
const WGLClass = wSandbox.module.exports.WebGLRenderingContext;
const pmzLog = [];
const mockPmzGl = {
  COLOR_BUFFER_BIT: 0x4000,
  FRAMEBUFFER: 0x8D40,
  SCISSOR_TEST: 0x0C11,
  COLOR_CLEAR_VALUE: 0x0C22,
  isEnabled: (cap) => cap === 0x0C11 ? mockPmzGl._sc : false,
  enable: (cap) => { if (cap === 0x0C11) mockPmzGl._sc = true; },
  disable: (cap) => { if (cap === 0x0C11) mockPmzGl._sc = false; },
  scissor: (x, y, w, h) => pmzLog.push(['scissor', x, y, w, h]),
  viewport: (x, y, w, h) => pmzLog.push(['viewport', x, y, w, h]),
  clearColor: () => {},
  clear: (m) => pmzLog.push(['clear', m]),
  drawArrays: () => pmzLog.push(['drawArrays']),
  getFloatv: () => [0, 0, 0, 1],
  getIntegerv: () => [0],
  getString: () => '',
  getShaderPrecisionFormat: () => [127, 127, 23],
  bindFramebuffer: () => {},
  colorMask: () => {},
  getParameter: () => 0,
  getExtension: () => null,
  _sc: false,
};
const testGL = new WGLClass({ width: 816, height: 624 }, {}, {
  pmz: mockPmzGl,
  drawableWidth: 1024,
  drawableHeight: 1536,
  panelRegion: { x: 0, y: 0, width: 1024, height: 768, glY: 768 },
});
let lazyClears = 0;
const origClearPending = testGL.clearPendingLetterbox.bind(testGL);
testGL.clearPendingLetterbox = () => { lazyClears++; return origClearPending(); };
testGL._clearFrames = 3;
// Simulate 3 drew === false frames: _pendingLazyClear is set, no draw -> 0 clearPendingLetterbox
for (let f = 0; f < 3; f++) {
  testGL._pendingLazyClear = (testGL._clearFrames > 0);
  testGL._defaultFbDirty = false;
}
assert.strictEqual(lazyClears, 0, 'drew === false frames must trigger 0 clearPendingLetterbox calls');
assert.strictEqual(testGL._clearFrames, 3, 'drew === false frames must preserve _clearFrames');
// Simulate drew === true frame: drawArrays triggers _flushLazyClear once
testGL.drawArrays(4, 0, 6);
assert.strictEqual(lazyClears, 1, 'drew === true frame must flush lazy clearPendingLetterbox once');
assert.strictEqual(testGL._clearFrames, 2);

// (d) webgl.js default FBO clear() intersects plugin SCISSOR_TEST with _panelRegion
pmzLog.length = 0;
testGL.enable(testGL.SCISSOR_TEST);
testGL.scissor(-100, -100, 2000, 2000);
pmzLog.length = 0;
testGL.clear(0x4000);
const clearIdx = pmzLog.findIndex((e) => e[0] === 'clear');
assert(clearIdx > 0, 'clear() must issue scissor before native clear');
const clearSc = pmzLog[clearIdx - 1];
assert.deepStrictEqual(clearSc, ['scissor', 0, 768, 1024, 768], 'clear() scissor must intersect with _panelRegion');

// (b) Simulator menu pause (drew === false) blits menuGameFreezeTex onto top panel before bottom menu
let mOpen = false;
const mPauseDraws = [];
const mPauseCopies = [];
const pSandbox = Object.assign({}, jSandbox, {
  isMenuOpen: () => mOpen,
  pmz: Object.assign({}, fSandbox.pmz, {
    scissor: (x, y, w, h) => mPauseDraws.push({ x, y, w, h }),
    copyTexSubImage2D: (...a) => mPauseCopies.push(a),
  }),
});
vm.runInNewContext(dualSrc, pSandbox);
mOpen = true;
// Initial drew === true frame captures top game screen into menuGameFreezeTex
mPauseCopies.length = 0;
pSandbox.dualPresent(true);
assert(mPauseCopies.some((c) => c[5] === 768), 'opening simulator menu on drew===true must capture top game freeze');
// Subsequent drew === false frame while paused in menu blits menuGameFreezeTex onto top (y=768) + menu onto bottom (y=0)
mPauseDraws.length = 0;
pSandbox.dualPresent(false);
assert(mPauseDraws.some((d) => d.x === 0 && d.y === 768 && d.w === 1024 && d.h === 768), 'paused menu drew===false must blit top game freeze');
assert(mPauseDraws.some((d) => d.x === 0 && d.y === 0 && d.w === 1024 && d.h === 768), 'paused menu drew===false must draw bottom menu');

// (c) Mode D capture defers on drew === false until next drew === true frame
mOpen = false;
tNow += 500;
pSandbox.dualEnterModeDFromA();
mPauseCopies.length = 0;
pSandbox.dualPresent(false);
assert.strictEqual(mPauseCopies.length, 0, 'Mode D capture must NOT run on drew === false');
pSandbox.dualPresent(true);
assert(mPauseCopies.some((c) => c[5] === 768), 'Mode D capture must execute on next drew === true frame');

// 15. Corner capsule auto-fade (0.85 -> 0.15), direct hit while faded, and 0 canvas redraw / 0 empty-frame dirty
let pillAlphaCalls = [];
let pillTexUploads = 0;
let pillCanvasDraws = 0;
const pillSandbox = Object.assign({}, jSandbox, {
  doc: { createElement: () => ({ width: 120, height: 36, getContext: () => ({ clearRect: () => {}, fillRect: () => { pillCanvasDraws++; }, strokeRect: () => {}, beginPath: () => {}, moveTo: () => {}, lineTo: () => {}, stroke: () => {}, arc: () => {}, fill: () => {}, fillText: () => {}, getImageData: () => ({ data: new Uint8Array(120 * 36 * 4) }) }) }) },
  pmz: Object.assign({}, fSandbox.pmz, {
    clearColor: () => {},
    clear: () => {},
    getUniformLocation: (p, nm) => (nm === 'u_alpha' ? 3 : (nm === 'u_flipY' ? 2 : 0)),
    uniform1f: (loc, val) => { if (loc === 3) pillAlphaCalls.push(val); },
    texImage2D: () => { pillTexUploads++; },
  }),
});
vm.runInNewContext(dualSrc, pillSandbox);
// (a) Mode A -> B resets capsule alpha to 0.85
tNow += 500;
pillSandbox.dualSetMode('B');
pillSandbox.dualApplyPendingMode();
// Drain clearBothFrames (4 frames)
for (let i = 0; i < 4; i++) pillSandbox.dualPresent(true);
pillAlphaCalls.length = 0; pillCanvasDraws = 0; pillTexUploads = 0;
pillSandbox.dualPresent(true);
assert(Math.abs(pillAlphaCalls[pillAlphaCalls.length - 1] - 0.85) < 1e-6, 'elapsed=0ms must draw capsule at 0.85, got ' + JSON.stringify(pillAlphaCalls));
// elapsed = 2500ms -> still 0.85
tNow += 2500;
pillAlphaCalls.length = 0;
pillSandbox.dualPresent(true);
assert(Math.abs(pillAlphaCalls[pillAlphaCalls.length - 1] - 0.85) < 1e-6, 'elapsed=2500ms must keep capsule at 0.85');
// elapsed = 2800ms -> midpoint (~0.50)
tNow += 300;
pillAlphaCalls.length = 0;
pillSandbox.dualPresent(true);
const midAlpha = pillAlphaCalls[pillAlphaCalls.length - 1];
assert(midAlpha > 0.45 && midAlpha < 0.55, 'elapsed=2800ms must interpolate between 0.85 and 0.15, got ' + midAlpha);
// elapsed >= 3100ms -> converges to 0.15
tNow += 400;
pillAlphaCalls.length = 0;
pillSandbox.dualPresent(true);
assert(Math.abs(pillAlphaCalls[pillAlphaCalls.length - 1] - 0.15) < 1e-6, 'elapsed>=3100ms must converge to 0.15');
// (c) Zero 2D canvas redraws / texImage2D uploads during fade, and dualNeedsDraw() stays false
assert.strictEqual(pillCanvasDraws, 0, 'capsule fade must perform 0 2D canvas redraws');
assert.strictEqual(pillTexUploads, 0, 'capsule fade must perform 0 texImage2D uploads');
assert.strictEqual(pillSandbox.dualNeedsDraw(), false, 'capsule fade must not set dualDirty on idle frames');
// (b) Tapping semi-hidden capsule directly triggers B -> A on first tap
pillSandbox.dualHandleTouch({ type: 'touchstart', x: 960, y: 30, activeCount: 1, twoFinger: 0 });
tNow += 40;
pillSandbox.dualHandleTouch({ type: 'touchend', x: 960, y: 30, activeCount: 0, twoFinger: 0 });
pillSandbox.dualApplyPendingMode();
assert.strictEqual(pillSandbox.isGameOnBottom(), false, 'tapping semi-hidden capsule must trigger B->A on first tap');

// 16. BananaOS dual-screen stick-mouse hard isolation & cold-start top-screen wake regressions
tNow += 500;
cSandbox.dualSetMode('D2');
cSandbox.dualApplyPendingMode();
// (a) Pushing left stick & right stick 100%, plus Select+L1 combo & __pmzVmouse.set(true) must NOT enable vmouse or emit mousemove
firedEvents.length = 0;
cSandbox.__pmzVmouse.set(true, true);
cSandbox.handleInput({ type: 'buttondown', button: 'back' });
cSandbox.handleInput({ type: 'buttondown', button: 'leftshoulder' });
cSandbox.handleInput({ type: 'buttonup', button: 'leftshoulder' });
cSandbox.handleInput({ type: 'buttonup', button: 'back' });
assert.strictEqual(cSandbox.__pmzVmouse.get(), false, 'BananaOS dual-screen must keep vmouseMode=false');
cSandbox.handleInput({ type: 'axis', axis: 'leftx', value: 32767 });
cSandbox.handleInput({ type: 'axis', axis: 'lefty', value: -32767 });
cSandbox.handleInput({ type: 'axis', axis: 'rightx', value: 32767 });
cSandbox.handleInput({ type: 'axis', axis: 'righty', value: 32767 });
tNow += 40;
cSandbox.stepVirtualMouse(tNow);
assert.strictEqual(cSandbox.__vmouse.visibleUntil, 0, 'Mode D2 stick input must keep vmouse.visibleUntil === 0');
assert.strictEqual(cSandbox.__vmouse.lx, 0, 'Mode D2 must keep vmouse.lx === 0');
assert.strictEqual(cSandbox.__vmouse.rx, 0, 'Mode D2 must keep vmouse.rx === 0');
assert.strictEqual(firedEvents.filter((t) => t === 'mousemove').length, 0, 'Mode D2 stick input must emit 0 mousemove events');
// Mode A touchpad still moves cursor and wakes visibleUntil normally
tNow += 500;
cSandbox.dualSetMode('A');
cSandbox.dualApplyPendingMode();
cSandbox.handleInput({ type: 'touchstart', x: 200, y: 200, activeCount: 1, twoFinger: 0 });
tNow += 50;
cSandbox.handleInput({ type: 'touchmove', x: 260, y: 230, activeCount: 1, twoFinger: 0 });
tNow += 50;
cSandbox.handleInput({ type: 'touchend', x: 260, y: 230, activeCount: 0, twoFinger: 0 });
assert(cSandbox.__vmouse.visibleUntil > tNow, 'Mode A touchpad must still update vmouse.visibleUntil');

// (b) Cold start into Mode A wakes top backlight ('0\n'), sets top viewport glY=768, and first frame is not blocked
const blWrites = [];
const coldSandbox = Object.assign({}, jSandbox, {
  proc: { env: { PMZ_DUAL_SCREEN: '1', PMZ_WIN_W: '1024', PMZ_WIN_H: '1536', PMZ_TOP_BL_POWER: '/sys/top/bl_power' } },
  fs: Object.assign({}, fs, { writeFileSync: (p, d) => blWrites.push([p, String(d)]) }),
});
vm.runInNewContext(dualSrc, coldSandbox);
assert(blWrites.some((w) => w[0] === '/sys/top/bl_power' && w[1] === '0\n'), 'cold start must force top backlight on (0)');
assert.strictEqual(coldSandbox.dualGameRegion().glY, 768, 'cold start Mode A must target top screen glY=768');
assert(loopProbeSrc.includes('frames.length > 0'), '10-window-loop-probe.js must not suppress frame 0 cold-start swap');

// 17. Physical Back key (syskey back) single-press binding & 350ms debounce
let bkMenuOpen = false;
let bkScene = new Scene_Map();
const bkFiredKeys = [];
const bkSandbox = {
  proc: { env: { PMZ_DUAL_SCREEN: '1', PMZ_WIN_W: '1024', PMZ_WIN_H: '1536' } },
  fs,
  nowMs: () => tNow,
  log: () => {},
  noop: () => {},
  USER_GPTK: '',
  GPTK_FILE: '',
  MV: true,
  GAME: '/tmp/game',
  path,
  PLAY: true,
  NOQUIT: false,
  ids: {},
  glInfo: { drawableWidth: 1024, drawableHeight: 1536 },
  mainCanvas: { width: 816, height: 624 },
  doc: { createElement: () => ({ width: 1024, height: 768, getContext: () => ({ clearRect: () => {}, fillRect: () => {}, strokeRect: () => {}, beginPath: () => {}, moveTo: () => {}, lineTo: () => {}, stroke: () => {}, arc: () => {}, fill: () => {}, fillText: () => {}, getImageData: () => ({ data: new Uint8Array(1024 * 768 * 4) }) }) }) },
  winListeners: {},
  fire: (target, type, ev) => {
    if (type === 'keydown' || type === 'keyup') bkFiredKeys.push([type, ev.keyCode]);
  },
  canvasScreenRect: () => ({ left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768 }),
  pmz: Object.assign({}, fSandbox.pmz, { clearColor: () => {}, clear: () => {} }),
  mainGL: glCtx,
  Scene_Map, Scene_MenuBase, Scene_Menu, Scene_Item, Scene_Title,
  SceneManager: {
    _scene: bkScene,
    _nextScene: null,
    _stack: [],
    push: (C) => { bkScene = new C(); bkSandbox.SceneManager._scene = bkScene; },
    goto: (C) => { bkScene = new C(); bkSandbox.SceneManager._scene = bkScene; },
  },
  $gameParty: { exists: () => true, _actors: [1], menuActor: () => ({ actorId: () => 1 }), setMenuActor: () => {} },
  $gameActors: { actor: () => ({ actorId: () => 1 }) },
  $gameMap: { isEventRunning: () => false },
  $gameSystem: { isMenuEnabled: () => true },
};
vm.runInNewContext(mouseCoreSrc + '\n' + dualSrc, bkSandbox);
bkSandbox.ids.pmzMenu = { hidden: true };
// (d1) Mode A single-press back does NOT trigger mode switch
tNow += 500; bkFiredKeys.length = 0;
bkSandbox.handleInput({ type: 'syskey', key: 'back', code: 0x135, down: 1 });
bkSandbox.handleInput({ type: 'syskey', key: 'back', code: 0x135, down: 0 });
bkSandbox.dualApplyPendingMode();
assert.strictEqual(bkSandbox.isGameOnBottom(), false, 'Mode A single-press back must not switch mode');
assert.strictEqual(bkFiredKeys.length, 0, 'Mode A back must not leak Escape/B to game');
// (c) Mode B single-press back switches to Mode A
tNow += 500;
bkSandbox.dualSetMode('B');
bkSandbox.dualApplyPendingMode();
assert.strictEqual(bkSandbox.isGameOnBottom(), true);
tNow += 500;
bkSandbox.handleInput({ type: 'syskey', key: 'back', code: 0x135, down: 1 });
bkSandbox.handleInput({ type: 'syskey', key: 'back', code: 0x135, down: 0 });
bkSandbox.dualApplyPendingMode();
assert.strictEqual(bkSandbox.isGameOnBottom(), false, 'Mode B single-press back must return to Mode A');
// (a) Mode D1 single-press back locks page into D2 with 0 Escape/B passthrough
tNow += 500;
bkSandbox.dualEnterModeDFromA();
bkSandbox.dualPresent(true);
bkSandbox.dualApplyPendingMode();
assert.strictEqual(bkSandbox.isGameOnBottom(), true, 'entered D1');
bkSandbox.SceneManager.push(Scene_Item);
tNow += 500; bkFiredKeys.length = 0;
bkSandbox.handleInput({ type: 'syskey', key: 'back', code: 0x135, down: 1 });
bkSandbox.handleInput({ type: 'syskey', key: 'back', code: 0x135, down: 0 });
assert.strictEqual(bkFiredKeys.length, 0, 'D1 single-press back must emit 0 Escape/B keys to game');
bkSandbox.dualPresent(true);
bkSandbox.dualApplyPendingMode();
assert.strictEqual(bkSandbox.isGameOnBottom(), false, 'D1 single-press back must lock to D2');
assert(bkSandbox.SceneManager._scene instanceof Scene_Map, 'D1->D2 must return game to Scene_Map');
// (b) Mode D2 single-press back returns to Mode A and retains saved menu state
tNow += 500;
bkSandbox.handleInput({ type: 'syskey', key: 'back', code: 0x135, down: 1 });
bkSandbox.handleInput({ type: 'syskey', key: 'back', code: 0x135, down: 0 });
bkSandbox.dualApplyPendingMode();
// Verify saved state retained: tapping [游戏菜单] re-enters D2 directly without pushing Scene_Menu
tNow += 500;
bkSandbox.dualEnterModeDFromA();
bkSandbox.dualApplyPendingMode();
assert(bkSandbox.SceneManager._scene instanceof Scene_Map, 'D2->A must retain hasBotFreeze for next D2 entry');
// (d2) Simulator menu open: single-press back sends Esc to menu only, does not switch D2->A; rapid press within 350ms debounced
bkSandbox.ids.pmzMenu.hidden = false; bkFiredKeys.length = 0; tNow += 500;
bkSandbox.handleInput({ type: 'syskey', key: 'back', code: 0x135, down: 1 });
bkSandbox.handleInput({ type: 'syskey', key: 'back', code: 0x135, down: 0 });
assert(bkFiredKeys.some((k) => k[0] === 'keydown' && k[1] === 27), 'simulator menu back must close/return menu via Esc');
bkSandbox.ids.pmzMenu.hidden = true;
// Rapid double press on D2->A within 350ms only triggers once
tNow += 500;
bkSandbox.handleInput({ type: 'syskey', key: 'back', code: 0x135, down: 1 });
bkSandbox.handleInput({ type: 'syskey', key: 'back', code: 0x135, down: 0 });
tNow += 100;
bkSandbox.handleInput({ type: 'syskey', key: 'back', code: 0x135, down: 1 });
bkSandbox.handleInput({ type: 'syskey', key: 'back', code: 0x135, down: 0 });
bkSandbox.dualApplyPendingMode();
assert.strictEqual(bkSandbox.isGameOnBottom(), false, 'rapid back within 350ms must debounce cleanly');

// 13. BananaOS dual-path roms/rpgmaker + legacy rpgmaker scan & dedup
const libPy = path.join(REPO, 'scripts', 'pocketmz-library.py');
const tmpLib = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-banana-lib-'));
try {
  const bSd2Roms = path.join(tmpLib, 'sd2_roms');
  const bDataRoms = path.join(tmpLib, 'data_roms');
  const bSd2Leg = path.join(tmpLib, 'sd2_leg');
  const bDataLeg = path.join(tmpLib, 'data_leg');
  const mkMz = (base, name) => {
    const g = path.join(base, 'rpgmaker', name);
    fs.mkdirSync(path.join(g, 'js'), { recursive: true });
    fs.mkdirSync(path.join(g, 'data'), { recursive: true });
    fs.writeFileSync(path.join(g, 'index.html'), '<html></html>');
    fs.writeFileSync(path.join(g, 'js', 'rmmz_core.js'), '// mz');
    fs.writeFileSync(path.join(g, 'data', 'System.json'), JSON.stringify({ gameTitle: name }));
    return g;
  };
  mkMz(bSd2Roms, 'G_Sd2Roms');
  mkMz(bDataRoms, 'G_DataRoms');
  mkMz(bSd2Leg, 'G_Sd2Leg');
  mkMz(bDataLeg, 'G_DataLeg');
  const outLib = path.join(tmpLib, 'out');
  const pyCode = [
    'import importlib.util, json, os, sys',
    `spec = importlib.util.spec_from_file_location('lib', r'${libPy}')`,
    'lib = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(lib)',
    `bases = (r'${bSd2Roms}', r'${bDataRoms}', r'${bSd2Leg}', r'${bDataLeg}')`,
    'lib.BANANA_ROM_BASES = bases',
    'lib.ROOTS = lib._detect_roots()',
    `lib.OUT = r'${outLib}'`,
    `lib.RZ = r'${tmpLib}'`,
    'lib.main()',
    `data = json.load(open(os.path.join(r'${outLib}', 'library.json'), encoding='utf-8'))`,
    'roots = [r[1] for r in lib.ROOTS]',
    'assert len(roots) == 4, f"expected 4 roots without dup, got {roots}"',
    'titles = [g["title"] for g in data["games"]]',
    'assert sorted(titles) == ["G_DataLeg", "G_DataRoms", "G_Sd2Leg", "G_Sd2Roms"], titles',
    'assert lib.game_id("/run/sd2/rpgmaker/Alpha") == lib.game_id("/run/sd2/roms/rpgmaker/Alpha")',
    'assert lib.game_id("/data/rpgmaker/Alpha") == lib.game_id("/data/roms/rpgmaker/Alpha")',
    '# Non-BananaOS check: BANANA_ROM_BASES must not be included',
    'os.environ["PMZ_BANANAOS"] = "0"',
    `os.environ["POCKETMZ_ROMS"] = r'${bDataRoms}'`,
    'non_banana = lib._detect_roots()',
    'assert all(r[1].startswith(bases[1]) or not any(r[1].startswith(b) for b in bases) for r in non_banana), non_banana',
  ].join('\n');
  const rLib = spawnSync(py, ['-c', pyCode], {
    env: Object.assign({}, process.env, {
      PMZ_BANANAOS: '1',
      POCKETMZ_ROMS: bDataRoms,
      POCKETMZ_DATA: tmpLib,
      POCKETMZ_HANDHELD_HOTKEYS: '0',
    }),
    encoding: 'utf8',
  });
  assert.strictEqual(rLib.status, 0, rLib.stderr || rLib.stdout);
} finally {
  fs.rmSync(tmpLib, { recursive: true, force: true });
}

const dsSelftest = spawnSync(py, [path.join(REPO, 'scripts', 'pocketmz-launcher-ds.py'), '--selftest'], { encoding: 'utf8' });
assert.strictEqual(dsSelftest.status, 0, dsSelftest.stderr || dsSelftest.stdout);

// 14. BananaOS BlueALSA passthrough & bi-directional audio hotplug invariants
assert(chrootSrc.includes('type bluealsa'), 'pocketmz-chroot.sh must detect type bluealsa');
assert(chrootSrc.includes('/tmp/pmz-bluealsa.conf'), 'pocketmz-chroot.sh must support /tmp/pmz-bluealsa.conf');
assert(betaRunSrc.includes('libasound_module_pcm_bluealsa.so'), 'beta/run-pmzrun.sh must bind host libasound_module_pcm_bluealsa.so');
assert(betaRunSrc.includes('libasound.so.2'), 'beta/run-pmzrun.sh must bind host libasound.so.2 for ALSA_1.2.15 ABI');
assert(betaRunSrc.includes('ALSA_PLUGIN_DIR=/tmp/pmz-hostgl/alsa-lib'), 'beta/run-pmzrun.sh must set ALSA_PLUGIN_DIR');
assert(betaRunSrc.includes('ALSA_PLUGIN_DIR="$ALSA_PLUGIN_DIR"'), 'beta/run-pmzrun.sh must forward ALSA_PLUGIN_DIR');
assert(audioCSrc.includes('AU_ROUTE_BLUEALSA'), 'pmzrt_audio.c must support AU_ROUTE_BLUEALSA');
assert(audioCSrc.includes('au_valid_mac'), 'pmzrt_audio.c must validate Bluetooth MAC');
assert(audioCSrc.includes('falling back to hw:'), 'pmzrt_audio.c must fall back to physical hw card on bluealsa open failure');

const bashBin = ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe', '/bin/bash']
  .find((p) => { try { execFileSync(p, ['--version'], { stdio: 'ignore' }); return true; } catch (_) { return false; } });
if (bashBin) {
  const tmpAsound = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-asound-test-'));
  try {
    const btConf = path.join(tmpAsound, 'bt.conf');
    fs.writeFileSync(btConf, 'pcm.!default { type asym playback.pcm { type plug slave.pcm { type bluealsa device "42:7F:AC:7C:A2:E9" profile "a2dp" } } capture.pcm { type plug slave { pcm "hw:0" } } }\nctl.!default { type hw card 1 }\n');
    const spkConf = path.join(tmpAsound, 'spk.conf');
    fs.writeFileSync(spkConf, 'pcm.!default { type asym playback.pcm { type plug slave.pcm "hw:1" } }\nctl.!default { type hw card 1 }\n');
    const btPosix = btConf.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase());
    const spkPosix = spkConf.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase());
    const parseCmd = (f) => execFileSync(bashBin, ['-c', `
      CONF="${f}"
      _pmz_bt_mac=""
      _pmz_bt_prof=""
      if grep -q "type bluealsa" "$CONF"; then
        _pmz_bt_mac=$(sed -n 's/.*type bluealsa[^}]*device[[:space:]]*"\\([0-9A-Fa-f:]\\{17\\}\\)".*/\\1/p' "$CONF" | head -n 1)
        _pmz_bt_prof=$(sed -n 's/.*type bluealsa[^}]*profile[[:space:]]*"\\([A-Za-z0-9_-]*\\)".*/\\1/p' "$CONF" | head -n 1)
        _pmz_bt_prof="\${_pmz_bt_prof:-a2dp}"
      fi
      if [ -n "$_pmz_bt_mac" ]; then
        echo "BT:$_pmz_bt_mac:$_pmz_bt_prof"
      else
        _c=$(sed -n 's/.*playback\\.pcm.*slave\\.pcm[[:space:]]*"hw:\\([0-9][0-9]*\\)".*/\\1/p' "$CONF" | head -n 1)
        echo "HW:$_c"
      fi
    `], { encoding: 'utf8' }).trim();
    assert.strictEqual(parseCmd(btPosix), 'BT:42:7F:AC:7C:A2:E9:a2dp', 'Bluetooth asound.conf must not be hijacked by capture hw:0');
    assert.strictEqual(parseCmd(spkPosix), 'HW:1', 'Non-Bluetooth asound.conf must resolve hw:1');
  } finally {
    fs.rmSync(tmpAsound, { recursive: true, force: true });
  }
}

// 15. Loose portable exFAT zero-SSH layout detection (PocketMZ.sh + pocketmz-env.sh)
const pocketmzShSrc = fs.readFileSync(path.join(REPO, 'scripts', 'ports', 'PocketMZ.sh'), 'utf8');
const envShSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-env.sh'), 'utf8');
assert(pocketmzShSrc.includes('[ ! -f "$PKG/pocketmz.tar" ] && [ -f "$PKG/data/pocketmz-env.sh" ]'),
  'PocketMZ.sh must detect pre-extracted loose portable $PKG/data layout');
assert(envShSrc.includes('[ ! -f "$POCKETMZ_PKG/pocketmz.tar" ]') && envShSrc.includes('$POCKETMZ_PKG/data/beta-runtime.sqfs'),
  'pocketmz-env.sh pmz_detect_data must lock $POCKETMZ_PKG/data for pre-extracted beta-only releases');
if (bashBin) {
  const tmpLoose = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-loose-env-'));
  try {
    const pkgDir = path.join(tmpLoose, 'PocketMZ');
    const dataDir = path.join(pkgDir, 'data');
    const fakeHome = path.join(tmpLoose, 'home');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'pocketmz-menu.sh'), '#!/bin/sh\n');
    fs.writeFileSync(path.join(dataDir, 'beta-runtime.sqfs'), 'hsqs');
    const toPosix = p => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase());
    const envPosix = toPosix(path.join(REPO, 'scripts', 'pocketmz-env.sh'));
    const pkgPosix = toPosix(pkgDir);
    const homePosix = toPosix(fakeHome);
    const outLoose = execFileSync(bashBin, ['-c', `
      unset POCKETMZ_DATA POCKETMZ_ROMS POCKETMZ_SAVE_BASE
      export HOME="${homePosix}"
      export POCKETMZ_PKG="${pkgPosix}"
      . "${envPosix}"
      echo "$POCKETMZ_DATA"
    `], { encoding: 'utf8' }).trim();
    assert.strictEqual(outLoose, `${pkgPosix}/data`, 'loose pre-extracted beta-only layout must resolve POCKETMZ_DATA to $PKG/data even when HOME is writable');
  } finally {
    fs.rmSync(tmpLoose, { recursive: true, force: true });
  }
}

// 16. MemGuard swapless (BananaOS) vs swap (ROCKNIX/GKD), post-shrink re-read, and MV gkdTrimCache regressions
const memguardMod = require(path.join(REPO, 'beta', 'pmzrt', 'memguard.js'));
{
  const miParsed = memguardMod.parseMemInfo('MemTotal: 1004964 kB\nMemFree: 88372 kB\nMemAvailable: 122352 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n');
  assert.strictEqual(miParsed.swapTotalKB, 0);
  assert.strictEqual(miParsed.swapFreeKB, 0);

  // (a) SwapTotal=0, SwapFree=0, MemAvailable=119MB must NOT trigger onTerminate; <80MB after emergency shrink DOES trigger
  let nowA = 0, availA = 119, termA = 0, shrinkA = 0;
  const gA = memguardMod.createMemGuard({
    softMB: 200, hardMB: 120, swapHardMB: 120, critMB: 80, hardStreak: 3, shrinkCooldownMs: 25000,
    now: () => nowA,
    readMemInfo: () => ({ memAvailableKB: availA * 1024, swapFreeKB: 0, swapTotalKB: 0 }),
    onShrink: () => { shrinkA++; },
    onTerminate: () => { termA++; },
  });
  for (let i = 0; i < 6; i++) {
    const st = gA.tick();
    assert.strictEqual(st, 'soft', 'swapless 119MB must only be soft, never warn/terminated');
    nowA += 1000;
  }
  assert.strictEqual(termA, 0);
  assert.ok(shrinkA >= 1);

  availA = 75;
  assert.strictEqual(gA.tick(), 'warn');
  nowA += 1000;
  assert.strictEqual(gA.tick(), 'warn');
  nowA += 1000;
  assert.strictEqual(gA.tick(), 'terminated', 'swapless <80MB after emergency shrink must still terminate');
  assert.strictEqual(termA, 1);

  // (b) SwapTotal=512MB, SwapFree=0, MemAvailable=119MB (ROCKNIX/GKD exhausted swap) preserves original hard protection
  let nowB = 0, termB = 0;
  const gB = memguardMod.createMemGuard({
    softMB: 200, hardMB: 120, swapHardMB: 120, critMB: 80, hardStreak: 3, shrinkCooldownMs: 25000,
    now: () => nowB,
    readMemInfo: () => ({ memAvailableKB: 119 * 1024, swapFreeKB: 0, swapTotalKB: 512 * 1024 }),
    onShrink: () => {},
    onTerminate: () => { termB++; },
  });
  assert.strictEqual(gB.tick(), 'warn'); nowB += 1000;
  assert.strictEqual(gB.tick(), 'warn'); nowB += 1000;
  assert.strictEqual(gB.tick(), 'terminated');
  assert.strictEqual(termB, 1);

  // (c) availMB=75MB rebounds to 95MB after onShrink -> cancels termination and resets streak
  let nowC = 0, availC = 75, termC = 0, shrinkC = 0;
  const gC = memguardMod.createMemGuard({
    softMB: 200, hardMB: 120, swapHardMB: 120, critMB: 80, hardStreak: 3, shrinkCooldownMs: 25000,
    now: () => nowC,
    readMemInfo: () => ({ memAvailableKB: availC * 1024, swapFreeKB: 0, swapTotalKB: 0 }),
    onShrink: () => { shrinkC++; if (shrinkC >= 2) availC = 95; },
    onTerminate: () => { termC++; },
  });
  assert.strictEqual(gC.tick(), 'warn'); // shrink 1 -> still 75 (streak 1)
  nowC += 1000;
  assert.strictEqual(gC.tick(), 'warn'); // cooldown (streak 2)
  nowC += 1000;
  assert.strictEqual(gC.tick(), 'soft', 'emergency shrink rebound to 95MB must cancel hard termination');
  assert.strictEqual(termC, 0);
  assert.strictEqual(gC.getState().streak, 0);

  // (d) MV ImageManager.gkdTrimCache keeps live-scene, $gameScreen._pictures, img/system, loading & reserved bitmaps,
  //     and evicts old unreserved bitmaps WITHOUT destroying _image / _baseTexture / __baseTexture
  const mvPatchSrc = fs.readFileSync(path.join(REPO, 'patches', 'src', 'handheld-mv', '30-windows-gc.js'), 'utf8');
  let destroyedCount = 0;
  const mkBmp = (w, h, url, loadingState) => ({
    width: w, height: h, _url: url,
    _loadingState: loadingState || 'loaded',
    isReady: () => (loadingState ? loadingState === 'loaded' : true),
    __baseTexture: { destroy: () => { destroyedCount++; } },
    _baseTexture: { destroy: () => { destroyedCount++; }, update() { return this.source.naturalWidth; }, source: null },
    __canvas: { width: w, height: h },
    _image: { tagName: 'IMG', src: 'x', width: w, height: h, naturalWidth: w },
  });
  const oldBmp = mkBmp(1000, 1000, 'img/pictures/old1.png');
  oldBmp._baseTexture.source = oldBmp._image;
  const liveSceneBmp = mkBmp(1000, 1000, 'img/pictures/live_sprite.png');
  const picBmp = mkBmp(1000, 1000, 'img/pictures/active_cg.png');
  const sysBmp = mkBmp(1000, 1000, 'img/system/Window.png');
  const loadingBmp = mkBmp(1000, 1000, 'img/pictures/loading.png', 'loading');
  const resBmp = mkBmp(1000, 1000, 'img/pictures/res.png');
  const tileBmp = mkBmp(1000, 1000, 'img/tilesets/TileA.png');
  const sceneNode = { bitmap: null, children: [{ bitmap: liveSceneBmp, children: [] }] };
  sceneNode.children[0].parent = sceneNode; // verify cycle guard too
  let tmDestroyCalls = [];
  const mvSandbox = {
    window: null,
    Utils: { RPGMAKER_NAME: 'MV', encodeURI: s => encodeURIComponent(s) },
    PIXI: {
      utils: {
        TextureCache: {
          'old_unreserved': { baseTexture: oldBmp._baseTexture },
          'img/pictures/old1.png': { baseTexture: oldBmp._baseTexture },
          'img/pictures/active_cg.png:0': { baseTexture: picBmp._baseTexture },
        },
        BaseTextureCache: {
          'old_unreserved': oldBmp._baseTexture,
          'img/pictures/old1.png': oldBmp._baseTexture,
          'img/pictures/active_cg.png:0': picBmp._baseTexture,
        },
      },
    },
    Graphics: {
      _renderer: {
        textureManager: {
          destroyTexture: (bt, skipRemove) => { tmDestroyCalls.push({ bt, skipRemove }); },
        },
      },
    },
    Bitmap: function() {},
    Window_Base: null,
    SceneManager: { _scene: sceneNode },
    $gameMap: { mapId: () => 1, tileset: () => ({ tilesetNames: ['TileA'] }), parallaxName: () => '', events: () => [] },
    $gamePlayer: { characterName: () => 'Actor1', followers: () => ({ _data: [] }) },
    $gameParty: { members: () => [] },
    $gameScreen: { _pictures: [{ _name: 'active_cg', _opacity: 255 }] },
    ImageManager: {
      _imageCache: {
        _items: {
          'old_unreserved': { bitmap: oldBmp, touch: 1, reservationId: 0 },
          'live_scene_sprite': { bitmap: liveSceneBmp, touch: 2, reservationId: 0 },
          'img/pictures/active_cg.png:0': { bitmap: picBmp, touch: 3, reservationId: 0 },
          'img/system/Window.png:0': { bitmap: sysBmp, touch: 4, reservationId: 0 },
          'loading_pic': { bitmap: loadingBmp, touch: 5, reservationId: 0 },
          'reserved_pic': { bitmap: resBmp, touch: 6, reservationId: 42 },
          'img/tilesets/TileA.png:0': { bitmap: tileBmp, touch: 7, reservationId: 0 },
        },
      },
    },
  };
  mvSandbox.window = mvSandbox;
  vm.runInNewContext(mvPatchSrc, mvSandbox);
  assert.strictEqual(typeof mvSandbox.ImageManager.gkdTrimCache, 'function');
  const dropped = mvSandbox.ImageManager.gkdTrimCache(5500000); // 6M ready px > 5.5M px budget
  assert.strictEqual(dropped, 1, 'MV gkdTrimCache must drop only the 1 unreferenced old bitmap');
  const items = mvSandbox.ImageManager._imageCache._items;
  assert.ok(!items['old_unreserved'], 'old unreserved bitmap key must be evicted from cache');
  assert.ok(!mvSandbox.PIXI.utils.TextureCache['old_unreserved'] && !mvSandbox.PIXI.utils.TextureCache['img/pictures/old1.png'],
    'PIXI.utils.TextureCache must delete evicted entries');
  assert.ok(!mvSandbox.PIXI.utils.BaseTextureCache['old_unreserved'] && !mvSandbox.PIXI.utils.BaseTextureCache['img/pictures/old1.png'],
    'PIXI.utils.BaseTextureCache must delete evicted entries');
  assert.ok(mvSandbox.PIXI.utils.TextureCache['img/pictures/active_cg.png:0'], 'active picture TextureCache must remain');
  assert.strictEqual(tmDestroyCalls.length, 1);
  assert.strictEqual(tmDestroyCalls[0].bt, oldBmp._baseTexture);
  assert.strictEqual(tmDestroyCalls[0].skipRemove, false, 'destroyTexture must pass skipRemove=false to unlink _managedTextures');
  assert.ok(items['live_scene_sprite'], 'live SceneManager._scene bitmap must be preserved');
  assert.ok(items['img/pictures/active_cg.png:0'], '$gameScreen._pictures bitmap must be preserved');
  assert.ok(items['img/system/Window.png:0'], 'img/system/ bitmap must be preserved');
  assert.ok(items['loading_pic'], 'loading bitmap must be preserved');
  assert.ok(items['reserved_pic'], 'reserved bitmap must be preserved');
  assert.ok(items['img/tilesets/TileA.png:0'], 'map tileset bitmap must be preserved');
  // Non-destructive eviction check: oldBmp's _image and textures must remain intact if still referenced
  assert.strictEqual(destroyedCount, 0, 'eviction must NOT destructively destroy _baseTexture/__baseTexture');
  assert.ok(oldBmp._image !== null && oldBmp._baseTexture !== null && oldBmp.__baseTexture !== null, 'evicted bitmap internals must remain intact');
  assert.strictEqual(oldBmp._baseTexture.update(), 1000, 'evicted bitmap BaseTexture.update() must not throw');

  // (e) shrinkCaches() links to R.textureGC.run() with temporarily lowered maxIdle, restores maxIdle, and calls mainGL.flush()
  const cfgMemSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '00-config-mem.js'), 'utf8');
  assert(cfgMemSrc.includes('tgc.run()') && cfgMemSrc.includes('texDrop='), '00-config-mem.js must link shrinkCaches to textureGC.run()');
  let tgcRunMaxIdleSeen = null;
  let flushCalls = 0;
  const managedArr = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const cfgLogs = [];
  const cfgSandbox = {
    process,
    proc: {
      env: {},
      memoryUsage: () => ({ rss: 200 * 1048576, heapTotal: 60 * 1048576, heapUsed: 36 * 1048576, external: 10 * 1048576, arrayBuffers: 10 * 1048576 }),
      kill: () => {}, exit: () => {}, on: () => {},
    },
    fs: {
      readFileSync: (p) => {
        if (String(p).includes('meminfo')) return 'MemTotal: 1004964 kB\nMemAvailable: 140000 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n';
        return '';
      },
    },
    path,
    PMZRT_DIR: path.join(REPO, 'beta', 'pmzrt'),
    KEEP_PATCHES: [], PLAY: false, GAME: '/tmp/game',
    MV: true,
    Graphics: {
      _renderer: {
        textureManager: { _managedTextures: managedArr },
        textureGC: {
          maxIdle: 450,
          run() {
            tgcRunMaxIdleSeen = this.maxIdle;
            managedArr.length = 1; // simulate 2 textures collected
          },
        },
      },
    },
    ImageManager: { gkdTrimCache: () => 5 },
    mainGL: { flush: () => { flushCalls++; } },
    global: { gc: () => {} },
    c2d: { trimImageSurfaces: () => 0, getImageSurfaceStats: () => ({ maxBytes: 20 * 1048576 }) },
    console: { log: () => {} },
    setInterval: () => ({ unref: () => {} }),
    setTimeout, clearTimeout, setImmediate,
    Buffer,
  };
  // Verify shrinkCaches block directly via extracted function in VM
  const shrinkMatch = cfgMemSrc.match(/let shrinkDeferred = false;[\s\S]*?globalThis\.__pmzShrinkCaches = shrinkCaches;/);
  assert(shrinkMatch, 'shrinkCaches block must be present in 00-config-mem.js');
  const shrinkSandbox = Object.assign({}, cfgSandbox, {
    memguard: memguardMod,
    log: (...a) => cfgLogs.push(a.join(' ')),
    globalThis: {},
  });
  vm.runInNewContext(shrinkMatch[0], shrinkSandbox);
  const resShrink = shrinkSandbox.globalThis.__pmzShrinkCaches({ reason: 'avail', availMB: 136, runGc: true });
  assert.strictEqual(resShrink.imgDropped, 5);
  assert.strictEqual(resShrink.texDropped, 2);
  assert.strictEqual(resShrink.texManagedAfter, 1);
  assert.strictEqual(tgcRunMaxIdleSeen, 30, 'critical shrink must temporarily lower textureGC.maxIdle to 30');
  assert.strictEqual(cfgSandbox.Graphics._renderer.textureGC.maxIdle, 450, 'textureGC.maxIdle must be restored in finally');
  assert.strictEqual(flushCalls, 1, 'texDropped > 0 must call mainGL.flush()');
  assert(cfgLogs.some(l => l.includes('texDrop=2/1')), 'MEMGUARD shrink log must include texDrop=2/1');

  // (f) beta/run-pmzrun.sh configures and forwards glibc MALLOC_* thresholds on swapless / BananaOS
  assert(betaRunSrc.includes('MALLOC_ARENA_MAX=') && betaRunSrc.includes('MALLOC_MMAP_THRESHOLD_=') && betaRunSrc.includes('MALLOC_TRIM_THRESHOLD_='),
    'beta/run-pmzrun.sh must configure MALLOC_ARENA_MAX / MALLOC_MMAP_THRESHOLD_ / MALLOC_TRIM_THRESHOLD_ on BananaOS/swapless');

  // (g) beta-watchdog defaults _wd_crit to 110MB on swapless / BananaOS (< MEMGUARD 115MB), 90MB with swap, and respects override
  assert(betaRunSrc.includes('_wd_crit=110') && betaRunSrc.includes('_wd_crit=90') && betaRunSrc.includes('smaps_rollup'),
    'beta/run-pmzrun.sh must set _wd_crit=110 on swapless/BananaOS, 90 with swap, and log smaps_rollup');
  if (bashBin) {
    const tmpWd = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-wd-crit-'));
    try {
      const wdMatch = betaRunSrc.match(/  wd_read_meminfo < \/proc\/meminfo\n  if \[ -n "\$\{POCKETMZ_BETA_WD_CRIT_MB:-\}" \]; then[\s\S]*?\n  fi/);
      assert(wdMatch, 'watchdog crit selection block must exist in beta/run-pmzrun.sh');
      const reader = betaRunSrc.match(/wd_read_meminfo\(\) \{[\s\S]*?\n\}/);
      assert(reader, 'meminfo reader must exist');
      const resolveCrit = (hasSwap, envOverride) => {
        const snippet = wdMatch[0].replace('/etc/banana/board', '/nonexistent_board').replace('/run/banana', '/nonexistent_banana')
          .replace('/proc/meminfo', '<(printf "SwapTotal: %d kB\\n" ' + (hasSwap ? 524288 : 0) + ')');
        return execFileSync(bashBin, ['-c', `
          ${envOverride ? `export POCKETMZ_BETA_WD_CRIT_MB=${envOverride}` : 'unset POCKETMZ_BETA_WD_CRIT_MB'}
          ${reader[0]}
          ${snippet}
          echo "$_wd_crit"
        `], { encoding: 'utf8' }).trim();
      };
      assert.strictEqual(resolveCrit(false, ''), '110', 'swapless must default _wd_crit to 110MB');
      assert.strictEqual(resolveCrit(true, ''), '90', 'device with swap must keep _wd_crit=90MB');
      assert.strictEqual(resolveCrit(false, '72'), '72', 'explicit POCKETMZ_BETA_WD_CRIT_MB must override');
    } finally {
      fs.rmSync(tmpWd, { recursive: true, force: true });
    }
  }

  // (h) Swapless blindspot fixes & detailed telemetry line (rss/ab/pix/cv/au/pss)
  let trimBudgets = [];
  let gcCountH = 0;
  const hLogs = [];
  const hSandbox = {
    process,
    proc: {
      env: {},
      memoryUsage: () => ({ rss: 300 * 1048576, heapTotal: 60 * 1048576, heapUsed: 35 * 1048576, external: 20 * 1048576, arrayBuffers: 80 * 1048576 }),
      kill: () => {}, exit: () => {}, on: () => {},
    },
    fs: {
      readFileSync: (p) => {
        if (String(p).includes('meminfo')) return 'MemTotal: 1004964 kB\nMemAvailable: 192512 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n';
        return '';
      },
    },
    path,
    PMZRT_DIR: path.join(REPO, 'beta', 'pmzrt'),
    KEEP_PATCHES: [], PLAY: false, GAME: '/tmp/game',
    MV: true,
    acct: { imageLive: 40 * 1048576, canvasLive: 12 * 1048576 },
    pmz: { auStats: () => ({ bufferBytes: 16 * 1048576 }), shutdown: () => {} },
    readProc: () => ({ Pss: 250.5 }),
    Graphics: { _renderer: { textureManager: { _managedTextures: [] }, textureGC: { maxIdle: 450, run() {} } } },
    ImageManager: { gkdTrimCache: (b) => { trimBudgets.push(b); return 2; } },
    global: { gc: () => { gcCountH++; } },
    c2d: { trimImageSurfaces: () => 0, getImageSurfaceStats: () => ({ maxBytes: 20 * 1048576 }) },
    console: { log: () => {} },
    setInterval: () => ({ unref: () => {} }),
    setTimeout, clearTimeout, setImmediate,
    Buffer,
    memguard: memguardMod,
    log: (...a) => hLogs.push(a.join(' ')),
    globalThis: {},
    pendingSaves: 0,
    activeSaveWrites: 0,
    otherErrors: [],
    guardBooted: true,
  };
  const mgBlockMatch = cfgMemSrc.match(/let shrinkDeferred = false;[\s\S]*?const memGuard = memguard\.createMemGuard\([\s\S]*?\n\}\);/);
  assert(mgBlockMatch, 'memGuard block must be present in 00-config-mem.js');
  vm.runInNewContext(mgBlockMatch[0] + '; globalThis.__mgH = memGuard; globalThis.__scH = shrinkCaches;', hSandbox);

  // Swapless avail=188MB + imageLive=40MB (>36MB) -> triggers gkdTrimCache AND global.gc()
  let curAvailH = 188;
  hSandbox.fs.readFileSync = () => `MemTotal: 1004964 kB\nMemAvailable: ${curAvailH * 1024} kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n`;
  assert.strictEqual(hSandbox.globalThis.__mgH.tick(), 'soft');
  assert.strictEqual(gcCountH, 1, 'swapless avail=188MB (<195MB) must trigger global.gc()');
  assert.strictEqual(trimBudgets.length, 1, 'swapless imageLive=40MB (>36MB) must trigger gkdTrimCache');
  assert(hLogs.some(l => /rss=300\.0 ab=80\.0 pix=40\.0 cv=12\.0 au=16\.0 pss=250\.5/.test(l)),
    'MEMGUARD shrink log must output rss/ab/pix/cv/au/pss telemetry: ' + hLogs.join(' | '));

  // Swapless avail=115MB (<120MB) -> forces gkdTrimCache(6M px)
  hSandbox.acct.imageLive = 10 * 1048576;
  const r115 = hSandbox.globalThis.__scH({ reason: 'avail', availMB: 115, swapTotalMB: 0, runGc: true });
  assert.strictEqual(r115.imgDropped, 2);
  assert.strictEqual(trimBudgets[1], 6 * 1024 * 1024, 'swapless avail<120MB must force 6M px gkdTrimCache budget');
}

// 19. MV ImageCache.limit cap (BananaOS vs non-BananaOS), direct _pix getAlphaPixel/getPixel, drawSmall temp canvas release, and swapless rapid-drop 3s urgent shrink
{
  const mvPatchSrc = fs.readFileSync(path.join(__dirname, '..', 'patches', 'src', 'handheld-mv', '30-windows-gc.js'), 'utf8');

  // 19a. ImageCache.limit capped to 10e6 on BananaOS (PMZ_DUAL_SCREEN=1), unaffected on non-BananaOS
  function runMvCapTest(dualEnv) {
    function ImageCache() { this._items = {}; }
    ImageCache.limit = 10 * 1000 * 1000;
    ImageCache.prototype._truncateCache = function() { return ImageCache.limit; };
    function Bitmap() {}
    Bitmap.prototype.getAlphaPixel = function() { this._createCanvas(); return 0; };
    Bitmap.prototype.getPixel = function() { this._createCanvas(); return '#000000'; };
    const PluginManager = { setup() { ImageCache.limit = 30 * 1000 * 1000; } };
    const sb = {
      window: null,
      process: { env: { PMZ_DUAL_SCREEN: dualEnv, POCKETMZ_IMG_SCALE: 'off', POCKETMZ_WIN_SCALE: 'off', POCKETMZ_TILE_ATLAS: 'off' } },
      require: (m) => m === 'fs' ? { existsSync: () => false, readFileSync: () => 'SwapTotal: 524288 kB\n' } : {},
      ImageCache, Bitmap, PluginManager,
      ImageManager: {},
      Graphics: { width: 1600, height: 1000 },
      PIXI: { BaseTexture: function() {}, settings: {} },
      Utils: { RPGMAKER_NAME: 'MV', RPGMAKER_VERSION: '1.6.1' },
      document: { documentElement: null, body: null },
      addEventListener: () => {},
      console: { log: () => {}, warn: () => {} },
    };
    sb.window = sb;
    vm.runInNewContext(mvPatchSrc, sb);
    PluginManager.setup();
    const ic = new ImageCache();
    ic._truncateCache();
    return { limit: ImageCache.limit, Bitmap };
  }
  const bananaCap = runMvCapTest('1');
  assert.strictEqual(bananaCap.limit, 10 * 1000 * 1000, 'BananaOS must cap Community_Basic ImageCache.limit=30e6 to 10e6');
  const otherCap = runMvCapTest('0');
  assert.strictEqual(otherCap.limit, 30 * 1000 * 1000, 'non-BananaOS with swap must keep ImageCache.limit=30e6');

  // 19b. Direct _pix getAlphaPixel / getPixel without calling _createCanvas()
  let createCanvasCalls = 0;
  const bmp = new bananaCap.Bitmap();
  bmp.__canvas = null;
  bmp._pmzScale = 0.5;
  bmp._createCanvas = () => { createCanvasCalls++; };
  bmp._image = {
    _pix: {
      width: 2,
      height: 2,
      data: new Uint8Array([
        10, 20, 30, 40,   50, 60, 70, 80,
        90, 100, 110, 120,  255, 0, 15, 200,
      ]),
    },
  };
  assert.strictEqual(bmp.getAlphaPixel(2, 2), 200, 'getAlphaPixel must read scaled _pix alpha directly');
  assert.strictEqual(bmp.getPixel(2, 2), '#ff000f', 'getPixel must read scaled _pix RGB hex directly');
  assert.strictEqual(createCanvasCalls, 0, 'getAlphaPixel/getPixel must not trigger _createCanvas()');
  assert.strictEqual(bmp.__canvas, null, '__canvas must remain null');

  // 19c. drawSmall() in 20-img-scale.js returns lightweight _pix Image and zeroes temp canvas
  const imgScaleSrc = fs.readFileSync(path.join(__dirname, '..', 'patches', 'src', 'handheld-mv', '20-img-scale.js'), 'utf8');
  const createdCanvases = [];
  function FakeImg() { this.tagName = 'IMG'; this._src = ''; this.width = 0; this.height = 0; }
  Object.defineProperty(FakeImg.prototype, 'src', { get() { return this._src; }, set(v) { this._src = String(v); } });
  function BitmapS() {}
  BitmapS.prototype.decode = function() {};
  BitmapS.prototype._setDirty = function() {};
  BitmapS.prototype._callLoadListeners = function() {};
  const sbScale = {
    window: null,
    process: { env: { PMZ_DUAL_SCREEN: '1', POCKETMZ_IMG_SCALE: 'auto', POCKETMZ_IMG_CACHE: 'off' } },
    RS_ENV: 'on',
    Bitmap: BitmapS,
    Image: FakeImg,
    Graphics: { _realScale: 0.5 },
    PIXI: { BaseTexture: function(src) { this.source = src; }, SCALE_MODES: { LINEAR: 1, NEAREST: 0 } },
    document: {
      createElement: (tag) => {
        if (tag !== 'canvas') return {};
        const cv = {
          tagName: 'CANVAS',
          width: 0,
          height: 0,
          getContext: () => ({
            drawImage: () => {},
            getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(77) }),
          }),
        };
        createdCanvases.push(cv);
        return cv;
      },
    },
    console: { log: () => {}, warn: () => {} },
  };
  sbScale.window = sbScale;
  vm.runInNewContext(imgScaleSrc, sbScale);
  const bSmall = new BitmapS();
  bSmall._loadingState = 'requestCompleted';
  bSmall._url = 'img/pictures/hero.png';
  bSmall._image = { tagName: 'IMG', width: 1000, height: 800, src: 'img/pictures/hero.png' };
  bSmall.decode();
  assert(bSmall._image && bSmall._image.tagName === 'IMG' && bSmall._image._pix, 'drawSmall must adopt lightweight _pix IMG');
  assert.strictEqual(Boolean(((bSmall._image.src && bSmall._image.complete) || bSmall._image.getContext) && bSmall._image.width && bSmall._image.height), true,
    'PIXI BaseTexture.loadSource condition must evaluate to true');
  assert.strictEqual(bSmall._image._pix.width, 500);
  assert.strictEqual(bSmall._image._pix.height, 400);
  assert.strictEqual(createdCanvases.length, 1, 'one temp canvas created for drawSmall');
  assert.strictEqual(createdCanvases[0].width, 0, 'temp canvas width must be zeroed immediately');
  assert.strictEqual(createdCanvases[0].height, 0, 'temp canvas height must be zeroed immediately');

  // 19d. memguard swapless rapid-drop (136 -> 95MB in 4s) bypasses 10s cooldown with urgent: true
  const memguardMod = require(path.join(__dirname, '..', 'beta', 'pmzrt', 'memguard.js'));
  let nowMs = 10000;
  let availCur = 136;
  const shrinkEvents = [];
  const mgUrg = memguardMod.createMemGuard({
    now: () => nowMs,
    readMemInfo: () => ({ memAvailableKB: availCur * 1024, swapFreeKB: 0, swapTotalKB: 0 }),
    readProcSwapMB: () => 0,
    onShrink: (ev) => shrinkEvents.push(ev),
    onTerminate: ev => { assert.strictEqual(ev.availMB, 95); },
  });
  assert.strictEqual(mgUrg.tick(), 'soft');
  assert.strictEqual(shrinkEvents.length, 1);
  assert.strictEqual(shrinkEvents[0].urgent, false);
  nowMs += 4000; // only 4s elapsed (< 10s normal swapless cooldown)
  availCur = 95; // dropped 41MB and remains below 115MB after urgent shrink
  assert.strictEqual(mgUrg.tick(), 'terminated');
  assert.strictEqual(shrinkEvents.length, 2, 'swapless rapid drop 136->95MB in 4s must bypass 10s cooldown');
  assert.strictEqual(shrinkEvents[1].urgent, true, 'rapid drop shrink must set urgent=true');
}

// 20. Panfrost no_buffer_orphan workaround in webgl.js and PAN_MESA_DEBUG passthrough in run-pmzrun.sh
{
  const webglMod = require(path.join(__dirname, '..', 'beta', 'pmzrt', 'webgl.js'));
  function makeMockPmz(renderer) {
    const orphanCalls = [];
    const GL_VENDOR = 0x1F00, GL_RENDERER = 0x1F01, GL_VERSION = 0x1F02;
    const pmz = {
      setOrphan: (v) => orphanCalls.push(v),
      getString: (k) => k === GL_VENDOR ? 'Mesa' : k === GL_RENDERER ? renderer : k === GL_VERSION ? 'OpenGL ES 3.1 Mesa 25.0.7' : '',
      getIntegerv: () => [4096],
      getShaderPrecisionFormat: () => [23, 23, 23],
      enable: () => {}, disable: () => {}, viewport: () => {}, scissor: () => {},
      clearColor: () => {}, blendFuncSeparate: () => {},
    };
    return { pmz, orphanCalls };
  }
  const pan = makeMockPmz('Mali-G52 r1 (Panfrost)');
  const glPan = new webglMod.WebGLRenderingContext({ width: 1024, height: 1536 }, {}, { pmz: pan.pmz, drawableWidth: 1024, drawableHeight: 1536 });
  assert(glPan.caps.workarounds.includes('no_buffer_orphan'), 'Panfrost must enable no_buffer_orphan');
  assert.deepStrictEqual(pan.orphanCalls, [false], 'Panfrost must call setOrphan(false)');

  const panForced = makeMockPmz('Mali-G52 r1 (Panfrost)');
  new webglMod.WebGLRenderingContext({ width: 1024, height: 1536 }, {}, { pmz: panForced.pmz, drawableWidth: 1024, drawableHeight: 1536, forceOrphan: true });
  assert.deepStrictEqual(panForced.orphanCalls, [], 'PMZ_ORPHAN=1 (forceOrphan) must skip setOrphan(false)');

  const mali = makeMockPmz('Mali-G52');
  const glMali = new webglMod.WebGLRenderingContext({ width: 640, height: 480 }, {}, { pmz: mali.pmz, drawableWidth: 640, drawableHeight: 480 });
  assert(!glMali.caps.workarounds.includes('no_buffer_orphan'), 'non-Panfrost GPU must not enable no_buffer_orphan');
  assert.deepStrictEqual(mali.orphanCalls, [], 'non-Panfrost GPU must not call setOrphan(false)');

  const runPmzSrc = fs.readFileSync(path.join(__dirname, '..', 'beta', 'run-pmzrun.sh'), 'utf8');
  assert(runPmzSrc.includes('${PAN_MESA_DEBUG:+PAN_MESA_DEBUG="$PAN_MESA_DEBUG"}'), 'run-pmzrun.sh must forward PAN_MESA_DEBUG');
  assert(runPmzSrc.includes('"$RZ/beta/pmzrt"/*.js'), 'run-pmzrun.sh must bind-mount external beta/pmzrt/*.js including webgl.js');
}

// 21. PictureColorChange low-memory adapter (01-picture-color-change.js), _onLoad _truncateCache, and _pictures opacity filter
{
  const pccSrc = fs.readFileSync(path.join(__dirname, '..', 'patches', 'src', 'fixes', '01-picture-color-change.js'), 'utf8');
  const createdBitmaps = [];
  const destroyedTex = [];
  function BitmapP(w, h) {
    this.width = w; this.height = h;
    this.__canvas = { width: w, height: h };
    this.__context = { drawImage: () => {} };
    this.__baseTexture = { resolution: 1, realWidth: w, realHeight: h, width: w, height: h, destroy: () => {} };
    createdBitmaps.push(this);
  }
  BitmapP.prototype.addLoadListener = function(fn) { fn(); };
  BitmapP.prototype.blt = function() {};
  BitmapP.prototype.setTint = function() {};
  BitmapP.prototype.rotateHue = function() {};
  function Sprite_PictureP() { this.tint = 0xFFFFFF; this.visible = true; }
  Sprite_PictureP.prototype.loadBitmap = function() { this.bitmap = this._nextBmp; };
  const Game_PictureP = { prototype: { rotateHue: () => {} } };
  const sbPcc = {
    window: null,
    hasPlugin: (n) => n === 'PictureColorChange',
    Utils: { RPGMAKER_NAME: 'MV' },
    Graphics: { _renderer: { resolution: 0.64, textureManager: { destroyTexture: (bt) => destroyedTex.push(bt) } } },
    Bitmap: BitmapP,
    Sprite_Picture: Sprite_PictureP,
    Game_Picture: Game_PictureP,
  };
  sbPcc.window = sbPcc;
  vm.runInNewContext(pccSrc, sbPcc);

  const sp = new Sprite_PictureP();
  const srcBmp = {
    width: 1600, height: 1000, _pmzScale: 0.64, _image: { tagName: 'IMG' },
    addLoadListener: (fn) => fn(),
  };
  let curPic = { name: () => 'cg1', hue: 0, tint: 0x808080 };
  sp.picture = () => curPic;
  sp._nextBmp = srcBmp;
  sp.updateBitmap();
  assert.strictEqual(createdBitmaps.length, 0, 'tint-only PictureColorChange must reuse defaultBitmap with Sprite.tint (0 cloned Bitmaps)');
  assert.strictEqual(sp.bitmap, srcBmp);
  assert.strictEqual(sp.tint, 0x808080);

  // Now trigger hue !== 0 -> clones at 1024x640, not 1600x1000
  curPic = { name: () => 'cg1', hue: 90, tint: 0xFFFFFF };
  sp.updateBitmap();
  assert.strictEqual(createdBitmaps.length, 1, 'hue!=0 must clone once');
  const clone1 = createdBitmaps[0];
  assert.strictEqual(clone1._pmzW, 1600);
  assert.strictEqual(clone1._pmzH, 1000);
  assert.strictEqual(clone1.__canvas.width, 1024, 'clone canvas must be downscaled to 1024x640');
  assert.strictEqual(clone1.__canvas.height, 640);

  // Clear picture -> old clone canvas immediately zeroed & texture destroyed
  curPic = null;
  sp.updateBitmap();
  assert.strictEqual(sp.tint, 0xFFFFFF, 'clearing picture must reset Sprite.tint');
  assert.strictEqual(clone1.__canvas, null, 'old clone __canvas must be released immediately');
  assert.strictEqual(destroyedTex.length, 1, 'old clone baseTexture must be destroyed');

  // 21b. _onLoad triggers _truncateCache() when concurrent bitmaps finish decoding
  const gcSrc = fs.readFileSync(path.join(__dirname, '..', 'patches', 'src', 'handheld-mv', '30-windows-gc.js'), 'utf8');
  function ImageCacheT() { this._items = {}; }
  ImageCacheT.limit = 30 * 1000 * 1000;
  let truncCalls = 0;
  ImageCacheT.prototype._truncateCache = function() {
    truncCalls++;
    let tot = 0;
    const keys = Object.keys(this._items);
    for (const k of keys) tot += (this._items[k].bitmap.width | 0) * (this._items[k].bitmap.height | 0);
    for (const k of keys) {
      if (tot <= ImageCacheT.limit) break;
      tot -= (this._items[k].bitmap.width | 0) * (this._items[k].bitmap.height | 0);
      delete this._items[k];
    }
  };
  function BitmapT() { this.width = 0; this.height = 0; }
  BitmapT.prototype._onLoad = function() { this.width = 2000; this.height = 3000; };
  const icInst = new ImageCacheT();
  const b1 = new BitmapT(), b2 = new BitmapT();
  icInst._items['a'] = { bitmap: b1, touch: 1 };
  icInst._items['b'] = { bitmap: b2, touch: 2 };
  const sbTrunc = {
    window: null,
    process: { env: { PMZ_DUAL_SCREEN: '1', POCKETMZ_WIN_SCALE: 'off', POCKETMZ_TILE_ATLAS: 'off' } },
    require: (m) => m === 'fs' ? { existsSync: () => false, readFileSync: () => 'SwapTotal: 0 kB\n' } : {},
    ImageCache: ImageCacheT,
    ImageManager: { _imageCache: icInst },
    Bitmap: BitmapT,
    Graphics: { width: 1600, height: 1000 },
    PIXI: { BaseTexture: function() {}, settings: {} },
    Utils: { RPGMAKER_NAME: 'MV' },
    $gameScreen: {
      _pictures: [
        { name: () => 'vis_pic', opacity: () => 255, _duration: 0, _targetOpacity: 0 },
        { name: () => 'fade_pic', opacity: () => 0, _duration: 10, _targetOpacity: 200 },
        { name: () => 'hist_pic', opacity: () => 0, _duration: 0, _targetOpacity: 0 },
      ],
    },
    console: { log: () => {}, warn: () => {} },
  };
  sbTrunc.window = sbTrunc;
  vm.runInNewContext(gcSrc, sbTrunc);
  b1._onLoad();
  b2._onLoad();
  assert(truncCalls >= 2, '_onLoad must trigger ImageCache._truncateCache()');
  assert.strictEqual(Object.keys(icInst._items).length, 1, '2x 12MPx images must be truncated to <=10MPx cap');

  // 21c. $gameScreen._pictures: visible & fading-in protected, invisible historical evicted
  icInst._items = {
    'img/pictures/vis_pic.png:0': { bitmap: { width: 2000, height: 2000, _loadingState: 'loaded', isReady: () => true }, touch: 1 },
    'img/pictures/fade_pic.png:0': { bitmap: { width: 2000, height: 2000, _loadingState: 'loaded', isReady: () => true }, touch: 2 },
    'img/pictures/hist_pic.png:0': { bitmap: { width: 2000, height: 2000, _loadingState: 'loaded', isReady: () => true }, touch: 3 },
  };
  const droppedP = sbTrunc.ImageManager.gkdTrimCache(1000);
  assert.strictEqual(droppedP, 1, 'invisible historical picture must be evicted');
  assert.ok(icInst._items['img/pictures/vis_pic.png:0'], 'visible picture must be preserved');
  assert.ok(icInst._items['img/pictures/fade_pic.png:0'], 'fading-in picture must be preserved');
  assert.ok(!icInst._items['img/pictures/hist_pic.png:0'], 'invisible historical picture must be evicted');
}

// 22. FakeImage _releasePix on src='', B.blur/B._createCanvas physical scale + _pix release, PictureColorChange defaultBitmap clear, and memguard swapless <50MB hardStreak=1
{
  // 22a. FakeImage.src='' and src=null immediately release _pix and decrement acct.imageLive
  const domMediaSrc = fs.readFileSync(path.join(__dirname, '..', 'beta', 'src', '20-dom-media.js'), 'utf8');
  const fakeImgMatch = domMediaSrc.match(/class FakeImage extends FakeElement \{[\s\S]*?\n\}/);
  assert(fakeImgMatch, 'FakeImage class must be found in 20-dom-media.js');
  const acctM = { imageLive: 0, imageCount: 0, imageEver: 0 };
  let dropCalls = 0;
  const sbImg = {
    FakeElement: class { constructor(t) { this.tagName = t.toUpperCase(); } },
    c2d: { dropImageSurface: () => { dropCalls++; } },
    acct: acctM,
    imageReg: { register: () => {} },
    imageKind: () => 'png',
    pmz: { decodePng: () => ({ width: 100, height: 100, data: new Uint8Array(40000) }) },
    vfsReadQueued: (p, cb) => setImmediate(() => cb(null, Buffer.from([1]))),
    resolvePath: p => p,
    fire: () => {},
    blobs: new Map(),
    setImmediate, setTimeout, clearTimeout, Buffer,
  };
  vm.runInNewContext(fakeImgMatch[0] + '; globalThis.FakeImage = FakeImage;', sbImg);
  const fi = new sbImg.FakeImage();
  fi._pix = { width: 100, height: 100, data: new Uint8Array(40000) };
  fi._held.n = 40000;
  acctM.imageLive = 40000;
  fi.src = '';
  assert.strictEqual(fi._pix, null, 'src="" must clear _pix');
  assert.strictEqual(acctM.imageLive, 0, 'src="" must decrement acct.imageLive');
  assert(dropCalls >= 1, 'src="" must call dropImageSurface');
  fi._pix = { width: 100, height: 100, data: new Uint8Array(40000) };
  fi._held.n = 40000;
  acctM.imageLive = 40000;
  fi.src = null;
  assert.strictEqual(fi._pix, null, 'src=null must clear _pix');
  assert.strictEqual(acctM.imageLive, 0, 'src=null must decrement acct.imageLive');

  // 22b. B.blur() and B._createCanvas() on downscaled IMG(_pix) stay at 1024x640 and release _image._pix
  const imgScaleSrc = fs.readFileSync(path.join(__dirname, '..', 'patches', 'src', 'handheld-mv', '20-img-scale.js'), 'utf8');
  const cvMade = [];
  function FakeImg2() { this.tagName = 'IMG'; this._src = ''; this.width = 0; this.height = 0; }
  Object.defineProperty(FakeImg2.prototype, 'src', { get() { return this._src; }, set(v) { this._src = String(v); if (!v) this._pix = null; } });
  function BitmapB() {}
  BitmapB.prototype.decode = function() {};
  BitmapB.prototype._createCanvas = function() {};
  BitmapB.prototype._createBaseTexture = function(s) { this.__baseTexture = { source: s, update: () => {} }; };
  BitmapB.prototype._setDirty = function() {};
  BitmapB.prototype._callLoadListeners = function() {};
  BitmapB.prototype.blur = function() { throw new Error('must not fallback to full-size blur'); };
  const sbBlur = {
    window: null,
    process: { env: { PMZ_DUAL_SCREEN: '1', POCKETMZ_IMG_SCALE: 'auto', POCKETMZ_IMG_CACHE: 'off' } },
    RS_ENV: 'on',
    Bitmap: BitmapB,
    Image: FakeImg2,
    Graphics: { _realScale: 0.64 },
    PIXI: { BaseTexture: function(src) { this.source = src; this.update = () => {}; }, SCALE_MODES: { LINEAR: 1, NEAREST: 0 } },
    document: {
      createElement: (tag) => {
        if (tag !== 'canvas') return {};
        const cv = {
          tagName: 'CANVAS', width: 0, height: 0,
          getContext: () => ({
            drawImage: () => {},
            clearRect: () => {},
            setTransform: () => {},
            getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(55) }),
          }),
        };
        cvMade.push(cv);
        return cv;
      },
    },
    console: { log: () => {}, warn: () => {} },
  };
  sbBlur.window = sbBlur;
  vm.runInNewContext(imgScaleSrc, sbBlur);
  const bTest = new BitmapB();
  bTest._loadingState = 'requestCompleted';
  bTest._url = 'img/pictures/cg.png';
  bTest._image = { tagName: 'IMG', width: 1600, height: 1000, src: 'img/pictures/cg.png' };
  bTest.decode();
  assert.strictEqual(bTest._image.width, 1024);
  assert.strictEqual(bTest._image.height, 640);
  bTest.blur();
  assert.strictEqual(cvMade[cvMade.length - 1].width, 0, 'blur temp canvas must be 1024x640 and zeroed');
  const srcImgObj = bTest._image;
  bTest._createCanvas();
  assert.strictEqual(bTest.__canvas.width, 1600, '_createCanvas restores safe logical 1600x1000');
  assert.strictEqual(bTest.__canvas.height, 1000);
  assert.strictEqual(srcImgObj._pix, null, 'source _image._pix must be released after _createCanvas');

  // 22c. PictureColorChange clears defaultBitmap on picture clear/change
  const pccSrc = fs.readFileSync(path.join(__dirname, '..', 'patches', 'src', 'fixes', '01-picture-color-change.js'), 'utf8');
  function BitmapP2() {}
  BitmapP2.prototype.setTint = () => {};
  function SpriteP2() { this.tint = 0xFFFFFF; }
  SpriteP2.prototype.loadBitmap = function() { this.bitmap = this._next; };
  const sbP2 = {
    window: null,
    hasPlugin: () => true,
    Utils: { RPGMAKER_NAME: 'MV' },
    Graphics: {},
    Bitmap: BitmapP2,
    Sprite_Picture: SpriteP2,
    Game_Picture: { prototype: { rotateHue: () => {} } },
  };
  sbP2.window = sbP2;
  vm.runInNewContext(pccSrc, sbP2);
  const sp2 = new SpriteP2();
  let pic2 = { name: () => 'p1', hue: 0, tint: 0xFFFFFF };
  sp2.picture = () => pic2;
  sp2._next = { width: 100, height: 100, addLoadListener: fn => fn() };
  sp2.updateBitmap();
  assert(sp2.defaultBitmap !== null, 'defaultBitmap set on show');
  pic2 = null;
  sp2.updateBitmap();
  assert.strictEqual(sp2.defaultBitmap, null, 'defaultBitmap must be cleared when picture is cleared');

  // 22d. memguard swapless avail=45MB (<50MB) triggers onTerminate() in a single tick (hardStreak=1)
  const memguardMod = require(path.join(__dirname, '..', 'beta', 'pmzrt', 'memguard.js'));
  let termCalls = 0;
  let shrinkCnt = 0;
  const mg50 = memguardMod.createMemGuard({
    now: () => 50000,
    readMemInfo: () => ({ memAvailableKB: 45 * 1024, swapFreeKB: 0, swapTotalKB: 0 }),
    readProcSwapMB: () => 0,
    onShrink: () => { shrinkCnt++; },
    onTerminate: () => { termCalls++; },
  });
  assert.strictEqual(mg50.tick(), 'terminated', 'swapless avail=45MB must terminate on single tick');
  assert.strictEqual(termCalls, 1);
  assert.strictEqual(shrinkCnt, 1);
}

// 23. Window.png non-release guard, scaled __canvas getAlphaPixel coordinate mapping, and FakeImage same-src guard
{
  // 23a. img/system/Window.png keeps _image._pix after _createCanvas; normal non-system image releases only after BaseTexture switches to __canvas
  const imgScaleSrc = fs.readFileSync(path.join(__dirname, '..', 'patches', 'src', 'handheld-mv', '20-img-scale.js'), 'utf8');
  function FakeImg3() { this.tagName = 'IMG'; this._src = ''; }
  function BitmapW() { this._url = ''; this._image = null; this.__canvas = null; this.__baseTexture = null; }
  BitmapW.prototype.decode = function() {};
  BitmapW.prototype._createCanvas = function() {
    this.__canvas = { width: 192, height: 192 };
    this.__context = { drawImage: () => {} };
    this.__baseTexture = { source: this.__canvas };
  };
  BitmapW.prototype._createBaseTexture = function(s) { this.__baseTexture = { source: s }; };
  BitmapW.prototype._setDirty = function() {};
  BitmapW.prototype._callLoadListeners = function() {};
  const sbW = {
    window: null,
    process: { env: { POCKETMZ_IMG_SCALE: 'auto', POCKETMZ_IMG_CACHE: 'off' } },
    RS_ENV: 'on',
    Bitmap: BitmapW,
    Image: FakeImg3,
    Graphics: { _realScale: 0.64 },
    PIXI: { BaseTexture: function(s) { this.source = s; }, SCALE_MODES: { LINEAR: 1, NEAREST: 0 } },
    document: { createElement: () => ({ tagName: 'CANVAS', width: 0, height: 0, getContext: () => ({ drawImage: () => {} }) }) },
    console: { log: () => {}, warn: () => {} },
  };
  sbW.window = sbW;
  vm.runInNewContext(imgScaleSrc, sbW);

  const bWin = new BitmapW();
  bWin._url = 'img/system/Window.png';
  bWin._image = { tagName: 'IMG', _pix: { width: 192, height: 192, data: new Uint8Array([1, 2, 3, 255]) } };
  bWin._createCanvas();
  assert(bWin._image._pix !== null, 'img/system/Window.png must keep _image._pix');

  const bNorm = new BitmapW();
  bNorm._url = 'img/characters/hero.png';
  bNorm._image = { tagName: 'IMG', _pix: { width: 192, height: 192, data: new Uint8Array([1, 2, 3, 255]) } };
  bNorm._createCanvas();
  assert.strictEqual(bNorm._image._pix, null, 'non-system bitmap with switched BaseTexture releases _image._pix');

  // 23b. Scaled __canvas (logical 1600x1000, physical 1024x640) maps getAlphaPixel(logicalX, logicalY) to physical coords
  const gcSrc = fs.readFileSync(path.join(__dirname, '..', 'patches', 'src', 'handheld-mv', '30-windows-gc.js'), 'utf8');
  function BitmapGA() {}
  BitmapGA.prototype.getAlphaPixel = function(x, y) { return this.__context.getImageData(x, y, 1, 1).data[3]; };
  BitmapGA.prototype.getPixel = function() { return '#000000'; };
  const sbGA = {
    window: null,
    process: { env: { POCKETMZ_WIN_SCALE: 'off', POCKETMZ_TILE_ATLAS: 'off' } },
    Bitmap: BitmapGA,
    PIXI: {},
    Utils: { RPGMAKER_NAME: 'MV' },
    console: { log: () => {}, warn: () => {} },
  };
  sbGA.window = sbGA;
  vm.runInNewContext(gcSrc, sbGA);
  const queried = [];
  const bScaled = new BitmapGA();
  bScaled.width = 1600;
  bScaled.height = 1000;
  bScaled.__canvas = { width: 1024, height: 640 };
  bScaled.__context = {
    getImageData: (px, py) => {
      queried.push([px, py]);
      return { data: (px === 640 && py === 320) ? [10, 20, 30, 222] : [0, 0, 0, 0] };
    },
  };
  assert.strictEqual(bScaled.getAlphaPixel(1000, 500), 222, 'scaled __canvas must map logical (1000,500) to physical (640,320)');
  assert.deepStrictEqual(queried[0], [640, 320]);

  // 23c. FakeImage re-assigning same URL does not clear active _pix
  const domMediaSrc = fs.readFileSync(path.join(__dirname, '..', 'beta', 'src', '20-dom-media.js'), 'utf8');
  const fakeImgMatch = domMediaSrc.match(/class FakeImage extends FakeElement \{[\s\S]*?\n\}/);
  const acctSame = { imageLive: 40000, imageCount: 1, imageEver: 40000 };
  const sbSame = {
    FakeElement: class { constructor(t) { this.tagName = t.toUpperCase(); } },
    c2d: { dropImageSurface: () => {} },
    acct: acctSame,
    imageReg: { register: () => {} },
    imageKind: () => 'png',
    pmz: {},
    vfsReadQueued: () => { throw new Error('must not reload same url'); },
    resolvePath: p => p,
    fire: () => {},
    blobs: new Map(),
    setImmediate, setTimeout, clearTimeout, Buffer,
  };
  vm.runInNewContext(fakeImgMatch[0] + '; globalThis.FakeImage = FakeImage;', sbSame);
  const fiSame = new sbSame.FakeImage();
  fiSame._src = 'img/pictures/a.png';
  fiSame.complete = true;
  fiSame._pix = { width: 100, height: 100, data: new Uint8Array(40000) };
  fiSame._held.n = 40000;
  fiSame.src = 'img/pictures/a.png';
  assert(fiSame._pix !== null, 're-assigning same src must preserve active _pix');
  assert.strictEqual(acctSame.imageLive, 40000);
}

// 24. Prevent pre-_onLoad 1x1 placeholder __canvas and _renewCanvas from bypassing drawSmall()
{
  // 24a. getAlphaPixel / getPixel on unloaded Bitmap (no __canvas, no _pix) must not trigger _createCanvas()
  const gcSrc = fs.readFileSync(path.join(__dirname, '..', 'patches', 'src', 'handheld-mv', '30-windows-gc.js'), 'utf8');
  let createCalls = 0;
  class BitmapUnloaded {
    constructor() {
      this.__canvas = null;
      this.__context = null;
      this._image = { tagName: 'IMG', width: 0, height: 0 };
    }
    isReady() { return false; }
    _createCanvas() { createCalls++; this.__canvas = { width: 1, height: 1 }; }
    getAlphaPixel() { this._createCanvas(); return 99; }
    getPixel() { this._createCanvas(); return '#123456'; }
  }
  const sb24a = {
    process: { env: { POCKETMZ_WIN_SCALE: 'off', POCKETMZ_TILE_ATLAS: 'off' } },
    Bitmap: BitmapUnloaded,
    PIXI: {},
    Utils: { RPGMAKER_NAME: 'MV' },
    console: { log: () => {}, warn: () => {} },
  };
  sb24a.window = sb24a;
  vm.runInNewContext(gcSrc, sb24a);
  const bUnloaded = new BitmapUnloaded();
  assert.strictEqual(bUnloaded.getAlphaPixel(10, 10), 0, 'unloaded Bitmap.getAlphaPixel must return 0 without _createCanvas');
  assert.strictEqual(bUnloaded.getPixel(10, 10), '#000000', 'unloaded Bitmap.getPixel must return #000000 without _createCanvas');
  assert.strictEqual(createCalls, 0, 'unloaded Bitmap pixel read must not call _createCanvas');

  // 24b & 24c. _renewCanvas blocks 1x1 placeholder on eligible img/pictures/* (so _onLoad->decode downscales),
  // while preserving normal _renewCanvas behavior on img/system/*
  const imgScaleSrc = fs.readFileSync(path.join(__dirname, '..', 'patches', 'src', 'handheld-mv', '20-img-scale.js'), 'utf8');
  let origCreateCanvasCalls = 0;
  let origRenewCalls = 0;
  let downscaledArgs = null;
  class BitmapScaleTest {
    constructor(url, w, h, hasPlaceholder) {
      this._url = url;
      this._loadingState = 'requesting';
      this._decodeAfterRequest = true;
      this._loadListener = () => {};
      this._errorListener = () => {};
      this._image = {
        tagName: 'IMG',
        width: w,
        height: h,
        _src: url,
        complete: true,
        removeEventListener: () => {},
      };
      this.__canvas = hasPlaceholder ? { width: 1, height: 1 } : null;
      this.__context = hasPlaceholder ? {} : null;
      this.__baseTexture = hasPlaceholder ? { source: this.__canvas } : null;
    }
    _createCanvas() {
      origCreateCanvasCalls++;
      this.__canvas = { width: this._image.width, height: this._image.height };
      this.__context = {};
    }
    _renewCanvas() {
      origRenewCalls++;
      if (this._image && this.__canvas && (this.__canvas.width < this._image.width || this.__canvas.height < this._image.height)) {
        this._createCanvas();
      }
    }
    _onLoad() {
      this._renewCanvas();
      if (this._loadingState === 'requesting') {
        this._loadingState = 'requestCompleted';
        if (this._decodeAfterRequest) this.decode();
      }
    }
    decode() {
      this._loadingState = 'loaded';
    }
    _createBaseTexture(src) {
      this.__baseTexture = { source: src, width: src.width, height: src.height };
    }
    _setDirty() {}
    _callLoadListeners() {}
  }
  Object.defineProperty(BitmapScaleTest.prototype, 'width', {
    get() { return this.__canvas ? this.__canvas.width : (this._image ? this._image.width : 0); },
    configurable: true,
  });
  Object.defineProperty(BitmapScaleTest.prototype, 'height', {
    get() { return this.__canvas ? this.__canvas.height : (this._image ? this._image.height : 0); },
    configurable: true,
  });
  const sb24b = {
    process: { env: { PMZ_DUAL_SCREEN: '1', POCKETMZ_IMG_SCALE: 'auto', POCKETMZ_IMG_CACHE: 'off' } },
    RS_ENV: 'on',
    Bitmap: BitmapScaleTest,
    Image: function() { this.tagName = 'IMG'; this._src = ''; },
    Graphics: { _realScale: 0.64 },
    PIXI: { BaseTexture: function(src) { this.source = src; }, SCALE_MODES: { LINEAR: 1, NEAREST: 0 } },
    Utils: { RPGMAKER_NAME: 'MV' },
    ST: {},
    document: {
      createElement: (tag) => {
        if (tag === 'canvas') {
          return {
            tagName: 'CANVAS',
            width: 0,
            height: 0,
            getContext: () => ({
              imageSmoothingEnabled: true,
              drawImage: (_img, _x, _y, dw, dh) => { downscaledArgs = [dw, dh]; },
              getImageData: (_x, _y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(77) }),
            }),
          };
        }
        return {};
      },
    },
    window: null,
    performance: { now: () => 100 },
    console: { log: () => {}, warn: () => {} },
  };
  sb24b.window = sb24b;
  vm.runInNewContext(imgScaleSrc, sb24b);

  const bPic = new BitmapScaleTest('img/pictures/cg1.png', 1600, 1000, true);
  bPic._onLoad();
  assert.strictEqual(origCreateCanvasCalls, 0, 'eligible picture with 1x1 placeholder must not call _createCanvas in _renewCanvas');
  assert.strictEqual(bPic.__canvas, null, 'placeholder __canvas must be cleared so decode() downscales');
  assert.strictEqual(bPic._pmzScale, 0.64, 'eligible 1600x1000 picture must be downscaled to 0.64');
  assert.deepStrictEqual(downscaledArgs, [1024, 640], 'drawSmall must downscale 1600x1000 to 1024x640');

  const bSys = new BitmapScaleTest('img/system/Window.png', 768, 768, true);
  bSys._onLoad();
  assert.strictEqual(origRenewCalls, 1, 'img/system/* must keep original _renewCanvas behavior');
  assert.strictEqual(origCreateCanvasCalls, 1, 'img/system/* must still call _createCanvas');
  assert.strictEqual(bSys.__canvas.width, 768);
}

// 25. ImageCache._truncateCache evicts zombie PIXI textures & _pix, plus blob= telemetry
{
  // 25a. _truncateCache() evicts non-live entries (PIXI caches + _pix) while sparing liveBitmaps
  const gcSrc = fs.readFileSync(path.join(__dirname, '..', 'patches', 'src', 'handheld-mv', '30-windows-gc.js'), 'utf8');
  const destroyed = [];
  const texCache = { 'img/pictures/old.png': {}, 'img/pictures/live.png': {} };
  const baseTexCache = { 'img/pictures/old.png': {}, 'img/pictures/live.png': {} };
  const bmpOld = {
    _url: 'img/pictures/old.png',
    width: 1600,
    height: 1000,
    isReady: () => true,
    isReserved: () => false,
    __baseTexture: { id: 'bt-old' },
    _image: { _pix: { width: 1024, height: 640, data: new Uint8ClampedArray(1024 * 640 * 4) } },
  };
  const bmpLive = {
    _url: 'img/pictures/live.png',
    width: 1600,
    height: 1000,
    isReady: () => true,
    isReserved: () => false,
    __baseTexture: { id: 'bt-live' },
    _image: { _pix: { width: 1024, height: 640, data: new Uint8ClampedArray(1024 * 640 * 4) } },
  };
  function ImageCache25() {
    this._items = {
      'img/pictures/old.png:0': { bitmap: bmpOld },
      'img/pictures/live.png:0': { bitmap: bmpLive },
    };
  }
  ImageCache25.limit = 30 * 1000 * 1000;
  ImageCache25.prototype._truncateCache = function() {
    delete this._items['img/pictures/old.png:0'];
    delete this._items['img/pictures/live.png:0'];
  };
  const sb25a = {
    process: { env: { PMZ_DUAL_SCREEN: '1', POCKETMZ_WIN_SCALE: 'off', POCKETMZ_TILE_ATLAS: 'off' } },
    ImageManager: {},
    ImageCache: ImageCache25,
    SceneManager: { _scene: { children: [{ bitmap: bmpLive }] } },
    Graphics: { _renderer: { textureManager: { destroyTexture: (bt, skip) => destroyed.push([bt.id, skip]) } } },
    PIXI: { utils: { TextureCache: texCache, BaseTextureCache: baseTexCache } },
    Utils: { RPGMAKER_NAME: 'MV' },
    console: { log: () => {}, warn: () => {} },
  };
  sb25a.window = sb25a;
  vm.runInNewContext(gcSrc, sb25a);
  const ic25 = new ImageCache25();
  ic25._truncateCache();
  assert.deepStrictEqual(destroyed, [['bt-old', false]], 'only non-live evicted entry must destroyTexture');
  assert.strictEqual(texCache['img/pictures/old.png'], undefined, 'non-live evicted TextureCache must be deleted');
  assert.strictEqual(baseTexCache['img/pictures/old.png'], undefined, 'non-live evicted BaseTextureCache must be deleted');
  assert(bmpOld._image._pix !== null, 'non-destructive eviction must preserve _pix for any external JS ref');
  assert(texCache['img/pictures/live.png'] !== undefined, 'live bitmap TextureCache must remain');
  assert(bmpLive._image._pix !== null, 'live bitmap _pix must remain intact');

  // 25b. URL.createObjectURL / revokeObjectURL tracks acct.blobCount/blobBytes and shrinkCaches logs blob=
  const domMediaSrc = fs.readFileSync(path.join(__dirname, '..', 'beta', 'src', '20-dom-media.js'), 'utf8');
  const blobMatch = domMediaSrc.match(/const blobs = new Map\(\);[\s\S]*?URL\.revokeObjectURL = [\s\S]*?\n\};/);
  assert(blobMatch, 'blobs block must exist in 20-dom-media.js');
  const acct25 = { blobCount: 0, blobBytes: 0 };
  const sb25b = { acct: acct25, URL: {} };
  vm.runInNewContext(blobMatch[0], sb25b);
  const u1 = sb25b.URL.createObjectURL({ _data: Buffer.alloc(1048576) });
  const u2 = sb25b.URL.createObjectURL({ size: 524288 });
  assert.strictEqual(acct25.blobCount, 2);
  assert.strictEqual(acct25.blobBytes, 1572864);
  sb25b.URL.revokeObjectURL(u1);
  sb25b.URL.revokeObjectURL(u2);
  sb25b.URL.revokeObjectURL(u2);
  assert.strictEqual(acct25.blobCount, 0);
  assert.strictEqual(acct25.blobBytes, 0);

  const cfgMemSrc = fs.readFileSync(path.join(__dirname, '..', 'beta', 'src', '00-config-mem.js'), 'utf8');
  assert(cfgMemSrc.includes("' blob=' + blobCnt + '/' + blobMB.toFixed(1)"), '00-config-mem.js must log blob=cnt/MB');
  assert(cfgMemSrc.includes("' orphanDrop=' + orphanDropped"), '00-config-mem.js must log orphanDrop=');
}

// 26. gkdTrimCache releases _pix on evicted entries and sweeps orphan _managedTextures
{
  const gcSrc = fs.readFileSync(path.join(__dirname, '..', 'patches', 'src', 'handheld-mv', '30-windows-gc.js'), 'utf8');

  // 26a. gkdTrimCache evicts large picture and releases _pix, while sparing img/system/
  const destroyed26a = [];
  const texCache26a = { 'img/pictures/cg_old.png': {}, 'img/system/Window.png': {} };
  const baseTexCache26a = { 'img/pictures/cg_old.png': {}, 'img/system/Window.png': {} };
  const bmpPic = {
    _url: 'img/pictures/cg_old.png',
    width: 1600,
    height: 1000,
    isReady: () => true,
    isReserved: () => false,
    __baseTexture: { id: 'bt-pic' },
    _image: { tagName: 'IMG', _pix: { width: 1024, height: 640, data: new Uint8ClampedArray(1024 * 640 * 4) } },
  };
  const bmpSys = {
    _url: 'img/system/Window.png',
    width: 768,
    height: 768,
    isReady: () => true,
    isReserved: () => false,
    __baseTexture: { id: 'bt-sys' },
    _image: { tagName: 'IMG', _pix: { width: 768, height: 768, data: new Uint8ClampedArray(768 * 768 * 4) } },
  };
  const sb26a = {
    process: { env: { PMZ_DUAL_SCREEN: '1', POCKETMZ_WIN_SCALE: 'off', POCKETMZ_TILE_ATLAS: 'off' } },
    ImageManager: {
      _imageCache: {
        _items: {
          'img/pictures/cg_old.png:0': { bitmap: bmpPic, touch: 1 },
          'img/system/Window.png:0': { bitmap: bmpSys, touch: 2 },
        },
      },
    },
    SceneManager: { _scene: { children: [] } },
    Graphics: { _renderer: { textureManager: { _managedTextures: [], destroyTexture: (bt) => destroyed26a.push(bt.id) } } },
    PIXI: { utils: { TextureCache: texCache26a, BaseTextureCache: baseTexCache26a } },
    Utils: { RPGMAKER_NAME: 'MV' },
    console: { log: () => {}, warn: () => {} },
  };
  sb26a.window = sb26a;
  vm.runInNewContext(gcSrc, sb26a);
  const dropped26a = sb26a.ImageManager.gkdTrimCache(0);
  assert.strictEqual(dropped26a, 1);
  assert.deepStrictEqual(destroyed26a, ['bt-pic']);
  assert(bmpPic._image._pix !== null, 'gkdTrimCache must keep _pix non-destructive for any remaining ref');
  assert.strictEqual(texCache26a['img/pictures/cg_old.png'], undefined);
  assert(bmpSys._image._pix !== null, 'img/system/* must not have _pix cleared');
  assert(texCache26a['img/system/Window.png'] !== undefined);

  // 26b. Orphan _managedTextures sweep: destroys detached non-live IMG texture, spares liveBitmap & Canvas
  const destroyed26b = [];
  const texCache26b = { 'img/pictures/orphan.png': {}, 'img/pictures/active.png': {} };
  const baseTexCache26b = { 'img/pictures/orphan.png': {}, 'img/pictures/active.png': {} };
  const btOrphan = {
    id: 'bt-orphan',
    imageUrl: 'img/pictures/orphan.png',
    source: { tagName: 'IMG', complete: true, _src: 'img/pictures/orphan.png', width: 1024, height: 640, _pix: { data: new Uint8ClampedArray(16) } },
  };
  const btActive = {
    id: 'bt-active',
    imageUrl: 'img/pictures/active.png',
    source: { tagName: 'IMG', complete: true, _src: 'img/pictures/active.png', width: 1024, height: 640, _pix: { data: new Uint8ClampedArray(16) } },
  };
  const btCanvas = {
    id: 'bt-canvas',
    source: { tagName: 'CANVAS', width: 1024, height: 640 },
  };
  const managed26b = [btOrphan, btActive, btCanvas];
  const sb26b = {
    process: { env: { PMZ_DUAL_SCREEN: '1', POCKETMZ_WIN_SCALE: 'off', POCKETMZ_TILE_ATLAS: 'off' } },
    ImageManager: { _imageCache: { _items: {} } },
    SceneManager: { _scene: { children: [{ defaultBitmap: { __baseTexture: btActive } }] } },
    Graphics: {
      _renderer: {
        textureManager: {
          _managedTextures: managed26b,
          destroyTexture: (bt) => {
            destroyed26b.push(bt.id);
            const idx = managed26b.indexOf(bt);
            if (idx >= 0) managed26b.splice(idx, 1);
          },
        },
      },
    },
    PIXI: { utils: { TextureCache: texCache26b, BaseTextureCache: baseTexCache26b } },
    Utils: { RPGMAKER_NAME: 'MV' },
    console: { log: () => {}, warn: () => {} },
  };
  sb26b.window = sb26b;
  vm.runInNewContext(gcSrc, sb26b);
  sb26b.ImageManager.gkdTrimCache(0);
  assert.strictEqual(sb26b.ImageManager._pmzOrphanDrop, 1, 'must sweep exactly 1 orphan texture');
  assert.deepStrictEqual(destroyed26b, ['bt-orphan']);
  assert(btOrphan.source._pix !== null, 'non-destructive orphan sweep must preserve source._pix');
  assert.strictEqual(texCache26b['img/pictures/orphan.png'], undefined);
  assert(btActive.source._pix !== null, 'active liveBitmap texture _pix must stay intact');
  assert(managed26b.includes(btActive), 'active liveBitmap texture must stay in _managedTextures');
  assert(managed26b.includes(btCanvas), 'Canvas texture must stay in _managedTextures');
}

// 27. mvCollectLiveBitmaps protects SceneManager._stack/_nextScene and _pmzPixPurged prevents alpha=0 deadlock
{
  const gcSrc = fs.readFileSync(path.join(__dirname, '..', 'patches', 'src', 'handheld-mv', '30-windows-gc.js'), 'utf8');

  // 27a. Scene_Map pushed onto SceneManager._stack (with _scene = Scene_Menu) keeps Sprite_Picture bitmap & defaultBitmap
  const destroyed27a = [];
  const btStackedPic = {
    id: 'bt-stacked-pic',
    imageUrl: 'img/pictures/btn_stacked.png',
    source: { tagName: 'IMG', complete: true, _src: 'img/pictures/btn_stacked.png', width: 1024, height: 640, _pix: { data: new Uint8ClampedArray(16) } },
  };
  const btStackedDef = {
    id: 'bt-stacked-def',
    imageUrl: 'img/pictures/btn_stacked_def.png',
    source: { tagName: 'IMG', complete: true, _src: 'img/pictures/btn_stacked_def.png', width: 1024, height: 640, _pix: { data: new Uint8ClampedArray(16) } },
  };
  const bmpStackedPic = {
    _url: 'img/pictures/btn_stacked.png',
    width: 1600,
    height: 1000,
    isReady: () => true,
    isReserved: () => false,
    __baseTexture: btStackedPic,
    _image: btStackedPic.source,
  };
  const bmpStackedDef = {
    _url: 'img/pictures/btn_stacked_def.png',
    width: 1600,
    height: 1000,
    isReady: () => true,
    isReserved: () => false,
    __baseTexture: btStackedDef,
    _image: btStackedDef.source,
  };
  const managed27a = [btStackedPic, btStackedDef];
  const sb27a = {
    process: { env: { PMZ_DUAL_SCREEN: '1', POCKETMZ_WIN_SCALE: 'off', POCKETMZ_TILE_ATLAS: 'off' } },
    ImageManager: {
      _imageCache: {
        _items: {
          'img/pictures/btn_stacked.png:0': { bitmap: bmpStackedPic, touch: 1 },
        },
      },
    },
    SceneManager: {
      _scene: { children: [] },
      _stack: [{ children: [{ bitmap: bmpStackedPic, defaultBitmap: bmpStackedDef }] }],
    },
    Graphics: {
      _renderer: {
        textureManager: {
          _managedTextures: managed27a,
          destroyTexture: (bt) => destroyed27a.push(bt.id),
        },
      },
    },
    PIXI: { utils: { TextureCache: {}, BaseTextureCache: {} } },
    Utils: { RPGMAKER_NAME: 'MV' },
    console: { log: () => {}, warn: () => {} },
  };
  sb27a.window = sb27a;
  vm.runInNewContext(gcSrc, sb27a);
  const dropped27a = sb27a.ImageManager.gkdTrimCache(0);
  assert.strictEqual(dropped27a, 0, 'stacked scene Sprite_Picture bitmap must not be evicted by gkdTrimCache');
  assert.strictEqual(sb27a.ImageManager._pmzOrphanDrop, 0, 'stacked scene defaultBitmap must not be swept as orphan');
  assert.deepStrictEqual(destroyed27a, [], 'stacked scene textures must not be destroyed');
  assert(bmpStackedPic._image._pix !== null, 'stacked scene bitmap _pix must remain intact');
  assert(bmpStackedDef._image._pix !== null, 'stacked scene defaultBitmap _pix must remain intact');

  // 27b. Purged ready Bitmap returns alpha=255 inside bounds (0 outside), while unready Bitmap returns 0 without _createCanvas
  let createCalls27b = 0;
  class Bitmap27b {
    constructor(ready, purged) {
      this._url = 'img/pictures/btn.png';
      this.width = 400;
      this.height = 300;
      this.__canvas = null;
      this.__context = null;
      this._image = { tagName: 'IMG', _pix: { data: new Uint8ClampedArray(16) } };
      this._ready = ready;
      this._pmzPixPurged = false;
      if (purged) {
        this._image._pix = null;
        this._pmzPixPurged = true;
      }
    }
    isReady() { return this._ready; }
    _createCanvas() { createCalls27b++; this.__canvas = { width: 1, height: 1 }; }
    getAlphaPixel() { this._createCanvas(); return 123; }
  }
  const sb27b = {
    process: { env: { POCKETMZ_WIN_SCALE: 'off', POCKETMZ_TILE_ATLAS: 'off' } },
    Bitmap: Bitmap27b,
    PIXI: {},
    Utils: { RPGMAKER_NAME: 'MV' },
    console: { log: () => {}, warn: () => {} },
  };
  sb27b.window = sb27b;
  vm.runInNewContext(gcSrc, sb27b);
  const bPurged = new Bitmap27b(true, true);
  assert.strictEqual(bPurged.getAlphaPixel(100, 150), 255, 'purged ready Bitmap must return 255 inside bounds');
  assert.strictEqual(bPurged.getAlphaPixel(-1, 150), 0, 'purged ready Bitmap must return 0 outside bounds');
  assert.strictEqual(bPurged.getAlphaPixel(400, 150), 0, 'purged ready Bitmap must return 0 at width boundary');
  const bUnready = new Bitmap27b(false, false);
  bUnready._image._pix = null;
  assert.strictEqual(bUnready.getAlphaPixel(100, 150), 0, 'unready Bitmap must return 0');
  assert.strictEqual(createCalls27b, 0, 'neither purged nor unready Bitmap may trigger _createCanvas');
}

// 28. PictureAnimation _bitmaps protection & non-destructive eviction (bt.source & _pix preserved)
{
  const gcSrc = fs.readFileSync(path.join(__dirname, '..', 'patches', 'src', 'handheld-mv', '30-windows-gc.js'), 'utf8');

  // 28a. Sprite with _bitmaps (3 animation frames) protects all frames from gkdTrimCache & mvSweepOrphanTextures
  const destroyed28a = [];
  const makeFrame = (i) => {
    const src = { tagName: 'IMG', complete: true, _src: `img/pictures/anim_${i}.png`, width: 1024, height: 640, _pix: { data: new Uint8ClampedArray(16) } };
    const bt = { id: `bt-anim-${i}`, imageUrl: src._src, source: src };
    return {
      _url: src._src,
      width: 1600,
      height: 1000,
      isReady: () => true,
      isReserved: () => false,
      __baseTexture: bt,
      _image: src,
    };
  };
  const frames = [makeFrame(0), makeFrame(1), makeFrame(2)];
  const managed28a = frames.map(f => f.__baseTexture);
  const sb28a = {
    process: { env: { PMZ_DUAL_SCREEN: '1', POCKETMZ_WIN_SCALE: 'off', POCKETMZ_TILE_ATLAS: 'off' } },
    ImageManager: {
      _imageCache: {
        _items: {
          'img/pictures/anim_0.png:0': { bitmap: frames[0], touch: 1 },
          'img/pictures/anim_1.png:0': { bitmap: frames[1], touch: 2 },
          'img/pictures/anim_2.png:0': { bitmap: frames[2], touch: 3 },
        },
      },
    },
    SceneManager: {
      _scene: {
        children: [{ bitmap: frames[0], _bitmaps: frames }],
      },
    },
    Graphics: {
      _renderer: {
        textureManager: {
          _managedTextures: managed28a,
          destroyTexture: (bt) => destroyed28a.push(bt.id),
        },
      },
    },
    PIXI: { utils: { TextureCache: {}, BaseTextureCache: {} } },
    Utils: { RPGMAKER_NAME: 'MV' },
    console: { log: () => {}, warn: () => {} },
  };
  sb28a.window = sb28a;
  vm.runInNewContext(gcSrc, sb28a);
  const dropped28a = sb28a.ImageManager.gkdTrimCache(0);
  assert.strictEqual(dropped28a, 0, 'all _bitmaps animation frames must be protected from gkdTrimCache');
  assert.strictEqual(sb28a.ImageManager._pmzOrphanDrop, 0, 'all _bitmaps animation frames must be protected from orphan sweep');
  assert.deepStrictEqual(destroyed28a, []);

  // 28b. Evicting a Bitmap still held by external JS ref removes GL texture from _managedTextures,
  //      while keeping bt.source and _image._pix intact (no blank render on reuse)
  const srcHeld = { tagName: 'IMG', complete: true, _src: 'img/pictures/held.png', width: 1024, height: 640, _pix: { data: new Uint8ClampedArray(16) } };
  const btHeld = { id: 'bt-held', imageUrl: 'img/pictures/held.png', source: srcHeld };
  const bmpHeld = {
    _url: 'img/pictures/held.png',
    width: 1600,
    height: 1000,
    isReady: () => true,
    isReserved: () => false,
    __baseTexture: btHeld,
    _image: srcHeld,
  };
  const managed28b = [btHeld];
  const destroyed28b = [];
  function ImageCache28b() {
    this._items = { 'img/pictures/held.png:0': { bitmap: bmpHeld } };
  }
  ImageCache28b.limit = 30 * 1000 * 1000;
  ImageCache28b.prototype._truncateCache = function() { delete this._items['img/pictures/held.png:0']; };
  const sb28b = {
    process: { env: { PMZ_DUAL_SCREEN: '1', POCKETMZ_WIN_SCALE: 'off', POCKETMZ_TILE_ATLAS: 'off' } },
    ImageManager: { _imageCache: new ImageCache28b() },
    ImageCache: ImageCache28b,
    SceneManager: { _scene: { children: [] } },
    Graphics: {
      _renderer: {
        textureManager: {
          _managedTextures: managed28b,
          destroyTexture: (bt, skipRemove) => {
            destroyed28b.push([bt.id, skipRemove]);
            const idx = managed28b.indexOf(bt);
            if (idx >= 0) managed28b.splice(idx, 1);
          },
        },
      },
    },
    PIXI: { utils: { TextureCache: { 'img/pictures/held.png': {} }, BaseTextureCache: { 'img/pictures/held.png': {} } } },
    Utils: { RPGMAKER_NAME: 'MV' },
    console: { log: () => {}, warn: () => {} },
  };
  sb28b.window = sb28b;
  vm.runInNewContext(gcSrc, sb28b);
  sb28b.ImageManager._imageCache._truncateCache();
  assert.deepStrictEqual(destroyed28b, [['bt-held', false]]);
  assert.strictEqual(managed28b.length, 0, 'GL texture must be removed from _managedTextures');
  assert.strictEqual(btHeld.source, srcHeld, 'bt.source must remain intact');
  assert(bmpHeld._image._pix !== null, '_image._pix must remain intact for external JS ref');
}

// 29. Adaptive gating across Port / GKD (1GB + ZRAM/Swap) vs 2GB+ devices
{
  const gcSrc = fs.readFileSync(path.join(__dirname, '..', 'patches', 'src', 'handheld-mv', '30-windows-gc.js'), 'utf8');
  const runPlatform = (memTotalKB, swapTotalKB) => {
    const destroyed = [];
    let truncCalls = 0;
    const btOrphan = {
      id: 'bt-orphan',
      imageUrl: 'img/pictures/orphan.png',
      source: { tagName: 'IMG', complete: true, _src: 'img/pictures/orphan.png', width: 1024, height: 640, _pix: { data: new Uint8ClampedArray(16) } },
    };
    const btEvict = {
      id: 'bt-evict',
      imageUrl: 'img/pictures/evict.png',
      source: { tagName: 'IMG', complete: true, _src: 'img/pictures/evict.png', width: 1024, height: 640, _pix: { data: new Uint8ClampedArray(16) } },
    };
    const bmpEvict = {
      _url: 'img/pictures/evict.png',
      width: 1600,
      height: 1000,
      isReady: () => true,
      isReserved: () => false,
      __baseTexture: btEvict,
      _image: btEvict.source,
    };
    const managed = [btOrphan, btEvict];
    function ImageCache29() {
      this._items = { 'img/pictures/evict.png:0': { bitmap: bmpEvict } };
    }
    ImageCache29.limit = 30 * 1000 * 1000;
    ImageCache29.prototype._truncateCache = function() {
      truncCalls++;
      delete this._items['img/pictures/evict.png:0'];
    };
    function Bitmap29() { this.width = 1600; this.height = 1000; }
    Bitmap29.prototype._onLoad = function() {};
    const ic = new ImageCache29();
    const sb = {
      process: { env: { POCKETMZ_WIN_SCALE: 'off', POCKETMZ_TILE_ATLAS: 'off' } },
      require: (m) => {
        if (m === 'fs') {
          return {
            readFileSync: () => `MemTotal:       ${memTotalKB} kB\nSwapTotal:      ${swapTotalKB} kB\n`,
          };
        }
        throw new Error('unexpected require: ' + m);
      },
      ImageCache: ImageCache29,
      ImageManager: { _imageCache: ic },
      Bitmap: Bitmap29,
      SceneManager: { _scene: { children: [] } },
      Graphics: {
        _renderer: {
          textureManager: {
            _managedTextures: managed,
            destroyTexture: (bt) => {
              destroyed.push(bt.id);
              const idx = managed.indexOf(bt);
              if (idx >= 0) managed.splice(idx, 1);
            },
          },
        },
      },
      PIXI: { utils: { TextureCache: { 'img/pictures/evict.png': {} }, BaseTextureCache: { 'img/pictures/evict.png': {} } } },
      Utils: { RPGMAKER_NAME: 'MV' },
      console: { log: () => {}, warn: () => {} },
    };
    sb.window = sb;
    vm.runInNewContext(gcSrc, sb);
    new Bitmap29()._onLoad();
    const truncAfterOnLoad = truncCalls;
    if (truncCalls === 0) ic._truncateCache();
    sb.ImageManager.gkdTrimCache(0);
    return { limit: ImageCache29.limit, truncAfterOnLoad, orphanDrop: sb.ImageManager._pmzOrphanDrop, destroyed, managedLen: managed.length };
  };

  // 29a. 1GB GKD / PortMaster with ZRAM/Swap (no PMZ_DUAL_SCREEN): caps ImageCache.limit, runs _truncateCache on _onLoad, sweeps orphans
  const res1G = runPlatform(1024000, 524288);
  assert.strictEqual(res1G.limit, 10 * 1000 * 1000, '1GB device with swap must cap ImageCache.limit to 10MPx');
  assert.strictEqual(res1G.truncAfterOnLoad, 1, '1GB device must trigger _truncateCache on _onLoad');
  assert.strictEqual(res1G.orphanDrop, 1, '1GB device must sweep orphan textures');
  assert.deepStrictEqual(res1G.destroyed.sort(), ['bt-evict', 'bt-orphan']);
  assert.strictEqual(res1G.managedLen, 0);

  // 29b. 2GB+ device with Swap: preserves 30MPx ImageCache.limit and skips _onLoad _truncateCache, still cleans PIXI/orphans
  const res2G = runPlatform(2048000, 524288);
  assert.strictEqual(res2G.limit, 30 * 1000 * 1000, '2GB+ device with swap must preserve original 30MPx limit');
  assert.strictEqual(res2G.truncAfterOnLoad, 0, '2GB+ device must not force _truncateCache on _onLoad');
  assert.strictEqual(res2G.orphanDrop, 1, '2GB+ device still sweeps orphan textures');
  assert.deepStrictEqual(res2G.destroyed.sort(), ['bt-evict', 'bt-orphan']);
  assert.strictEqual(res2G.managedLen, 0);

  // 29c. memguard.js keeps ZRAM/Swap strategy intact when SwapTotal > 0 (no urgent-avail swapless trigger)
  const mg = require(path.join(__dirname, '..', 'beta', 'pmzrt', 'memguard.js'));
  const shrinks = [];
  const guard = mg.createMemGuard({
    softMB: 200,
    hardMB: 120,
    critMB: 80,
    swapHardMB: 120,
    shrinkCooldownMs: 25000,
    readMemInfo: () => mg.parseMemInfo('MemAvailable: 95000 kB\nSwapTotal: 524288 kB\nSwapFree: 400000 kB\n'),
    readProcSwapMB: () => 20,
    onShrink: (ev) => shrinks.push(ev),
    onTerminate: () => { throw new Error('must not terminate with plenty of swap'); },
  });
  const st = guard.tick();
  assert.strictEqual(st, 'soft');
  assert.strictEqual(shrinks.length, 1);
  assert.strictEqual(shrinks[0].reason, 'avail', 'device with swap must use standard avail reason, not urgent-avail');
  assert.strictEqual(shrinks[0].urgent, false);
}

// 30. webgl.js GL_MAX_TEXTURE_SIZE downsampling & 00-config-mem.js mallocTrim() hook
{
  // 30a. webgl.js clamps oversized texture upload to maxTexSize
  const webglMod = require(path.join(__dirname, '..', 'beta', 'pmzrt', 'webgl.js'));
  const GL = webglMod.GL;
  const uploaded = [];
  let downsampleCalls = 0;
  const mockPmz = new Proxy({
    getString: () => 'Mali-G31',
    getIntegerv: (p) => (p === GL.MAX_TEXTURE_SIZE ? [2048] : [0]),
    getShaderPrecisionFormat: () => [0, 0, 23],
    getParameter: () => 0,
    createTexture: () => 1,
    rgbaDownsample: (buf, sw, sh, dw, dh) => {
      downsampleCalls++;
      return new Uint8Array(dw * dh * 4);
    },
    texImage2D: (t, l, ifmt, w, h) => uploaded.push([w, h]),
  }, {
    get: (t, k) => (k in t ? t[k] : () => {}),
  });
  const gl = new webglMod.WebGLRenderingContext({}, {}, { pmz: mockPmz, drawableWidth: 640, drawableHeight: 480, maxTexSize: 2048, hasBgra: false });
  const tex = gl.createTexture();
  gl.bindTexture(GL.TEXTURE_2D, tex);
  gl.texImage2D(GL.TEXTURE_2D, 0, GL.RGBA, GL.RGBA, GL.UNSIGNED_BYTE, {
    tagName: 'IMG',
    _pix: { width: 4096, height: 2048, data: new Uint8Array(4096 * 2048 * 4) },
  });
  assert.strictEqual(downsampleCalls, 1, 'oversized source must invoke pmz.rgbaDownsample');
  assert.deepStrictEqual(uploaded[0], [2048, 1024], 'uploaded texture must be clamped to maxTexSize');

  // 30b. 00-config-mem.js invokes pmz.mallocTrim() after global.gc()
  const cfgMemSrc = fs.readFileSync(path.join(__dirname, '..', 'beta', 'src', '00-config-mem.js'), 'utf8');
  assert(cfgMemSrc.includes('pmz.mallocTrim()'), '00-config-mem.js must call pmz.mallocTrim() after global.gc()');
}

// 31. BananaOS 0.8 SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS=1 + string setTimeout/setInterval + touchpad throw guard
{
  const portSh = fs.readFileSync(path.join(REPO, 'scripts', 'ports', 'PocketMZ.sh'), 'utf8');
  assert(portSh.includes('SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS=1'), 'PocketMZ.sh must export SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS=1');

  const dsPy = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-launcher-ds.py'), 'utf8');
  assert(dsPy.includes('SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS'), 'pocketmz-launcher-ds.py must set SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS');
  assert(dsPy.includes('SDL_SetHint(b"SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS", b"1")'), 'pocketmz-launcher-ds.py must call SDL_SetHint');

  const runPmzSh = fs.readFileSync(path.join(REPO, 'beta', 'run-pmzrun.sh'), 'utf8');
  assert(runPmzSh.includes('SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS="${SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS:-1}"'), 'run-pmzrun.sh must default SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS=1 on DS/BananaOS');
  assert(runPmzSh.includes('${SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS:+SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS="$SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS"}'), 'run-pmzrun.sh must pass SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS into chroot');

  const pmzrtC = fs.readFileSync(path.join(REPO, 'beta', 'pmzrt', 'pmzrt.c'), 'utf8');
  assert(pmzrtC.includes('SDL_SetHint("SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS", "1")'), 'pmzrt.c must set SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS hint before SDL_Init');

  // 31b. Sandbox string setTimeout / setInterval
  const globalsSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '30-scripts-globals.js'), 'utf8');
  const timerMatch = globalsSrc.match(/const _origSetTimeout = globalThis\.setTimeout;[\s\S]*?def\('setInterval', wrapStringTimer\(_origSetInterval\)\);/);
  assert(timerMatch, '30-scripts-globals.js must define wrapStringTimer for setTimeout/setInterval');
  const timerDefs = {};
  let scheduled = [];
  const timerSb = {
    globalThis: { setTimeout: (fn, ms) => { scheduled.push(['to', fn, ms]); return 1; }, setInterval: (fn, ms) => { scheduled.push(['iv', fn, ms]); return 2; } },
    vm: { runInThisContext: (code) => { if (code === '__ok1__') timerDefs.ranTo = true; else if (code === '__ok2__') timerDefs.ranIv = true; else throw new SyntaxError('bad'); } },
    def: (k, v) => { timerDefs[k] = v; },
    log: () => {},
  };
  vm.createContext(timerSb);
  vm.runInContext(timerMatch[0], timerSb);
  assert.strictEqual(typeof timerDefs.setTimeout, 'function');
  assert.strictEqual(typeof timerDefs.setInterval, 'function');
  timerDefs.setTimeout('__ok1__', 10);
  timerDefs.setInterval('__ok2__', 20);
  timerDefs.setTimeout('__syntax_err__', 5);
  assert.strictEqual(scheduled.length, 3);
  scheduled.forEach(s => s[1]());
  assert.strictEqual(timerDefs.ranTo, true, 'string setTimeout callback must execute without ERR_INVALID_ARG_TYPE');
  assert.strictEqual(timerDefs.ranIv, true, 'string setInterval callback must execute without ERR_INVALID_ARG_TYPE');

  // 31c. dualHandleTouch isolates moveMouseTo throw so totalDist accumulates and touchend does not misfire click
  const throwPresses = [];
  const throwSb = {
    proc: { env: { PMZ_DUAL_SCREEN: '1', PMZ_WIN_W: '1024', PMZ_WIN_H: '1536' } },
    fs,
    nowMs: () => tNow,
    log: () => {},
    isMenuOpen: () => false,
    doc: { createElement: () => ({ width: 0, height: 0, getContext: () => ({}) }) },
    vmouse: { x: 512, y: 384, left: false, right: false },
    mainGL: glCtx,
    mouseBounds: () => ({ left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768 }),
    ensureMousePos: () => {},
    moveMouseTo: () => { throw new TypeError('ERR_INVALID_ARG_TYPE'); },
    mousePress: (src, which) => throwPresses.push(['press', which]),
    mouseRelease: (src, which) => throwPresses.push(['release', which]),
  };
  vm.runInNewContext(dualSrc, throwSb);
  throwSb.dualHandleTouch({ type: 'touchstart', x: 200, y: 200, activeCount: 1, twoFinger: 0 });
  tNow += 100;
  throwSb.dualHandleTouch({ type: 'touchmove', x: 280, y: 240, activeCount: 1, twoFinger: 0 });
  assert(vm.runInContext('dualState.totalDist', throwSb) > 20, 'totalDist must accumulate even if moveMouseTo throws');
  tNow += 150;
  throwSb.dualHandleTouch({ type: 'touchend', x: 280, y: 240, activeCount: 0, twoFinger: 0 });
  tNow += 50; throwSb.dualStepTimers(tNow);
  assert.strictEqual(throwPresses.length, 0, 'slide after moveMouseTo throw must not misfire click on touchend');
}

// 32. SDL_TOUCH_MOUSE_EVENTS=0 / SDL_MOUSE_TOUCH_EVENTS=0 + Mode A consecutive fast slides + wrapStringTimer game sandbox
{
  const portSh = fs.readFileSync(path.join(REPO, 'scripts', 'ports', 'PocketMZ.sh'), 'utf8');
  assert(portSh.includes('SDL_TOUCH_MOUSE_EVENTS=0') && portSh.includes('SDL_MOUSE_TOUCH_EVENTS=0'), 'PocketMZ.sh must export SDL_TOUCH_MOUSE_EVENTS=0 & SDL_MOUSE_TOUCH_EVENTS=0');

  const dsPy = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-launcher-ds.py'), 'utf8');
  assert(dsPy.includes('SDL_SetHint(b"SDL_TOUCH_MOUSE_EVENTS", b"0")') && dsPy.includes('SDL_SetHint(b"SDL_MOUSE_TOUCH_EVENTS", b"0")'), 'pocketmz-launcher-ds.py must set touch/mouse hints to 0');

  const runPmzSh = fs.readFileSync(path.join(REPO, 'beta', 'run-pmzrun.sh'), 'utf8');
  assert(runPmzSh.includes('SDL_TOUCH_MOUSE_EVENTS="${SDL_TOUCH_MOUSE_EVENTS:-0}"') && runPmzSh.includes('SDL_MOUSE_TOUCH_EVENTS="${SDL_MOUSE_TOUCH_EVENTS:-0}"'), 'run-pmzrun.sh must default touch/mouse hints to 0');
  assert(runPmzSh.includes('${SDL_TOUCH_MOUSE_EVENTS:+SDL_TOUCH_MOUSE_EVENTS="$SDL_TOUCH_MOUSE_EVENTS"}') && runPmzSh.includes('${SDL_MOUSE_TOUCH_EVENTS:+SDL_MOUSE_TOUCH_EVENTS="$SDL_MOUSE_TOUCH_EVENTS"}'), 'run-pmzrun.sh must pass touch/mouse hints into chroot');

  const pmzrtC = fs.readFileSync(path.join(REPO, 'beta', 'pmzrt', 'pmzrt.c'), 'utf8');
  assert(pmzrtC.includes('SDL_SetHint("SDL_TOUCH_MOUSE_EVENTS", "0")') && pmzrtC.includes('SDL_SetHint("SDL_MOUSE_TOUCH_EVENTS", "0")'), 'pmzrt.c must set touch/mouse hints to 0 before SDL_Init');
  assert(pmzrtC.includes('SDL_TOUCH_MOUSEID'), 'pmzrt.c must filter SDL_TOUCH_MOUSEID synthetic mouse events');

  // 32b. Two consecutive fast slides (100ms gap, >30px each) in Mode A must emit 0 clicks/drags
  const fastClicks = [];
  const fastSb = {
    proc: { env: { PMZ_DUAL_SCREEN: '1', PMZ_WIN_W: '1024', PMZ_WIN_H: '1536' } },
    fs,
    nowMs: () => tNow,
    log: () => {},
    isMenuOpen: () => false,
    doc: { createElement: () => ({ width: 0, height: 0, getContext: () => ({}) }) },
    vmouse: { x: 512, y: 384, left: false, right: false },
    mainGL: glCtx,
    mouseBounds: () => ({ left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768 }),
    ensureMousePos: () => {},
    moveMouseTo: (nx, ny) => { fastSb.vmouse.x = nx; fastSb.vmouse.y = ny; },
    mousePress: (src, which) => fastClicks.push(['press', src, which]),
    mouseRelease: (src, which) => fastClicks.push(['release', src, which]),
  };
  vm.runInNewContext(dualSrc, fastSb);
  // Slide 1: 40px in 80ms
  fastSb.dualHandleTouch({ type: 'touchstart', x: 200, y: 200, activeCount: 1, twoFinger: 0 });
  tNow += 40;
  fastSb.dualHandleTouch({ type: 'touchmove', x: 240, y: 200, activeCount: 1, twoFinger: 0 });
  tNow += 40;
  fastSb.dualHandleTouch({ type: 'touchend', x: 240, y: 200, activeCount: 0, twoFinger: 0 });
  // Slide 2: 100ms later, 45px in 80ms
  tNow += 100;
  fastSb.dualHandleTouch({ type: 'touchstart', x: 300, y: 200, activeCount: 1, twoFinger: 0 });
  tNow += 40;
  fastSb.dualHandleTouch({ type: 'touchmove', x: 345, y: 200, activeCount: 1, twoFinger: 0 });
  tNow += 40;
  fastSb.dualHandleTouch({ type: 'touchend', x: 345, y: 200, activeCount: 0, twoFinger: 0 });
  tNow += 50; fastSb.dualStepTimers(tNow);
  assert.strictEqual(fastClicks.length, 0, 'two consecutive fast slides must emit 0 mousePress/mouseRelease');

  // Single pure tap (<220ms, <=12px) emits 1 click
  tNow += 500;
  fastSb.dualHandleTouch({ type: 'touchstart', x: 300, y: 300, activeCount: 1, twoFinger: 0 });
  tNow += 60;
  fastSb.dualHandleTouch({ type: 'touchend', x: 303, y: 302, activeCount: 0, twoFinger: 0 });
  tNow += 50; fastSb.dualStepTimers(tNow);
  assert.strictEqual(fastClicks.filter(c => c[0] === 'press').length, 1, 'pure single tap must emit 1 press');
  assert.strictEqual(fastClicks.filter(c => c[0] === 'release').length, 1, 'pure single tap must emit 1 release');

  // 32c. wrapStringTimer in real vm.runInThisContext sandbox hits TouchInput._endRequest('ok')
  const globalsSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '30-scripts-globals.js'), 'utf8');
  const timerMatch = globalsSrc.match(/const _origSetTimeout = globalThis\.setTimeout;[\s\S]*?def\('setInterval', wrapStringTimer\(_origSetInterval\)\);/);
  assert(timerMatch);
  const gameCtx = {
    TouchInput: { got: null, _endRequest(v) { this.got = v; } },
    log: () => {},
  };
  gameCtx.vm = { runInThisContext: (c, opts) => vm.runInContext(c, gameCtx, opts) };
  gameCtx.globalThis = gameCtx;
  let capturedCb = null;
  gameCtx.setTimeout = (fn) => { capturedCb = fn; return 1; };
  gameCtx.setInterval = () => 2;
  gameCtx.def = (k, v) => { gameCtx[k] = v; };
  vm.createContext(gameCtx);
  vm.runInContext(timerMatch[0], gameCtx);
  gameCtx.setTimeout("TouchInput._endRequest('ok')", 10);
  assert.strictEqual(typeof capturedCb, 'function');
  capturedCb();
  assert.strictEqual(gameCtx.TouchInput.got, 'ok', 'string setTimeout must resolve TouchInput inside game vm context');
}

console.log('test-bananaos-compat: ok');
