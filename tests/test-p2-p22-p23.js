'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const REPO = path.resolve(__dirname, '..');

function testGenericIme() {
  const code = fs.readFileSync(path.join(REPO, 'patches/src/fixes/16-generic-ime.js'), 'utf8');
  let pushed = null, popped = 0;
  function Scene_Name() { this._editWindow = { name: () => 'Hero' }; }
  Scene_Name.prototype.create = function () {};
  Scene_Name.prototype.onInputOk = function () {};
  Scene_Name.prototype.terminate = function () {};
  const ctx = {
    window: null,
    process: { env: {} },
    SceneManager: {
      _scene: null,
      push(s) { pushed = new s(); this._scene = pushed; pushed.create(); },
      prepareNextScene() {},
    },
    Scene_Name,
    $gameActors: { actor: () => null },
    Graphics: { boxHeight: 400 },
    Window_NameEdit: { prototype: { initialize() {}, windowHeight: () => 100, faceWidth: () => 144, standardPadding: () => 18, lineHeight: () => 36, itemRect: () => ({ x: 0, y: 0, width: 32, height: 32 }), contentsHeight: () => 44, refresh() {} } },
    Window_NameInput: { prototype: { initialize() {}, standardPadding: () => 18, standardFontSize: () => 28, lineHeight: () => 36, refresh() {}, updateCursor() {} } },
  };
  ctx.window = ctx;
  Scene_Name.prototype.popScene = () => { popped++; ctx.SceneManager._scene = null; };
  vm.runInNewContext(code, ctx);
  assert.strictEqual(typeof ctx.window.__pmzOpenIme, 'function');

  const events = [];
  let blurred = 0;
  const inputEl = {
    value: 'Old',
    maxLength: 10,
    dispatchEvent(ev) { events.push(ev.type); },
    blur() { blurred++; },
  };
  assert.strictEqual(ctx.window.__pmzOpenIme(inputEl), true);
  assert.ok(pushed);
  pushed.onInputOk();
  assert.strictEqual(inputEl.value, 'Hero');
  assert.deepStrictEqual(events, ['input', 'change', 'keydown', 'keypress', 'keyup']);
  assert.strictEqual(popped, 1);
  assert.strictEqual(blurred, 1);

  // Cancel flow
  pushed = null; blurred = 0;
  assert.strictEqual(ctx.window.__pmzOpenIme(inputEl), true);
  pushed.terminate();
  assert.strictEqual(blurred, 1);
}

function testOverlayDom() {
  const overlayMod = require(path.join(REPO, 'beta/overlay.js'));
  const drawnImages = [];
  const drawnTexts = [];
  const fakeCtx = {
    font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: '', textBaseline: '', globalAlpha: 1,
    beginPath() {}, roundRect() {}, fill() {}, stroke() {}, rect() {}, clip() {},
    save() {}, restore() {}, translate() {}, moveTo() {}, lineTo() {}, closePath() {},
    clearRect() {}, fillRect() {},
    measureText: (t) => ({ width: String(t).length * 8 }),
    fillText(t) { drawnTexts.push(String(t)); },
    drawImage(el, x, y, w, h) { drawnImages.push({ el, x, y, w, h }); },
  };
  function makeEl(tag) {
    return {
      tagName: tag.toUpperCase(),
      style: {},
      children: [],
      textContent: '',
      hidden: false,
      _ls: {},
      addEventListener(t, f) { (this._ls[t] || (this._ls[t] = [])).push(f); },
      click() { for (const f of this._ls.click || []) f({ target: this }); },
      getContext: () => fakeCtx,
    };
  }
  const body = makeEl('body');
  const doc = {
    body,
    createElement: (t) => makeEl(t),
  };
  const ov = overlayMod.create({ doc });

  const div = makeEl('div');
  div.style.cssText = 'position:fixed;left:10px;top:20px;width:120px;height:40px;opacity:0.5;z-index:1';
  const span = makeEl('span');
  span.textContent = 'HUD';
  div.children.push(span);

  const img = makeEl('img');
  img.style.position = 'absolute';
  img.style.left = '30px';
  img.style.top = '40px';
  img.complete = true;
  img.naturalWidth = 64;
  img.naturalHeight = 32;
  img.width = 64;
  img.height = 32;

  let clicked = 0;
  const btn = makeEl('button');
  btn.style.cssText = 'position:fixed;right:10px;bottom:10px;width:80px;height:30px;z-index:5';
  btn.textContent = 'OK';
  btn.addEventListener('click', () => { clicked++; });

  const hiddenDiv = makeEl('div');
  hiddenDiv.style.cssText = 'position:fixed;left:0;top:0;display:none';
  hiddenDiv.textContent = 'HIDDEN';

  body.children.push(div, img, btn, hiddenDiv);
  assert.strictEqual(ov.update(), 'draw');
  assert.ok(drawnTexts.includes('HUD'));
  assert.ok(drawnTexts.includes('OK'));
  assert.ok(!drawnTexts.includes('HIDDEN'));
  assert.strictEqual(drawnImages.length, 1);
  assert.strictEqual(ov.hitTargets.length, 1);
  ov.hitTargets[0].el.click();
  assert.strictEqual(clicked, 1);
}

function testMvMenuBackupAndToggles() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-menu-'));
  try {
    const saveDir = path.join(tmp, 'save');
    const bkDir = path.join(tmp, 'save-backups');
    fs.mkdirSync(saveDir, { recursive: true });
    fs.mkdirSync(path.join(bkDir, '20261128-120000'), { recursive: true });
    fs.writeFileSync(path.join(saveDir, 'file1.rpgsave'), 'current-save', 'utf8');
    fs.writeFileSync(path.join(bkDir, '20261128-120000', 'file1.rpgsave'), 'backup-save', 'utf8');

    const listeners = {};
    let gotoScene = null;
    let shaderApplied = null;
    function mkEl(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        style: {},
        children: [],
        textContent: '',
        className: '',
        hidden: false,
        id: '',
        get firstChild() { return this.children[0] || null; },
        appendChild(c) { this.children.push(c); return c; },
        remove() {},
        querySelector() { return null; },
      };
    }
    const ctx = {
      require,
      console,
      setTimeout,
      clearTimeout,
      setInterval: () => 0,
      clearInterval() {},
      process: { env: { POCKETMZ_UI_LANG: 'zh_CN' }, mainModule: { filename: path.join(tmp, 'www', 'index.html') } },
      nw: { __dirname: tmp, App: { quit() {} } },
      Utils: { RPGMAKER_NAME: 'MV' },
      ConfigManager: { gkdFrameRate: 30, save() {} },
      StorageManager: { localFileDirectoryPath: () => saveDir },
      DataManager: {},
      Scene_Title: function Scene_Title() {},
      SceneManager: {
        updateScene() {},
        updateInputData() {},
        goto(s) { gotoScene = s; },
      },
      Input: { clear() {} },
      PMZ_applyShader(m) { shaderApplied = m; },
      document: {
        head: mkEl('head'),
        body: mkEl('body'),
        createElement: mkEl,
      },
      navigator: {},
      addEventListener(t, f) { (listeners[t] || (listeners[t] = [])).push(f); },
      window: null,
    };
    ctx.window = ctx;
    const menuCode = fs.readFileSync(path.join(REPO, 'patches/PocketMZ_Menu.js'), 'utf8');
    vm.runInNewContext(menuCode, ctx);

    const sendKey = (k) => {
      const ev = { type: 'keydown', key: k, preventDefault() {}, stopImmediatePropagation() {} };
      for (const fn of listeners.keydown || []) fn(ev);
    };
    ctx.window.PMZ_MENU.command('menu');
    assert.strictEqual(ctx.window.PMZ_MENU.state().open, true);

    // Navigate to shader (index 9) and toggle to sharp, then compatMode (index 10)
    for (let i = 0; i < 9; i++) sendKey('ArrowDown');
    sendKey('ArrowRight');
    assert.strictEqual(shaderApplied, 'sharp');
    sendKey('ArrowDown');
    sendKey('Enter');
    const pj = JSON.parse(fs.readFileSync(path.join(tmp, 'pocketmz.json'), 'utf8'));
    assert.strictEqual(pj.shader, 'sharp');
    assert.strictEqual(pj.compatMode, true);

    // Navigate to backups -> select first backup -> backupDetail -> confirm restore
    for (let i = 0; i < 5; i++) sendKey('ArrowDown');
    sendKey('Enter'); // backups page
    sendKey('ArrowDown'); // skip create-manual row, select first backup
    sendKey('Enter'); // backupDetail page (row 0 = restore)
    sendKey('Enter'); // askRestore page
    sendKey('ArrowDown'); // yes
    sendKey('Enter'); // restore
    sendKey('Enter'); // msg ok -> Scene_Title
    assert.strictEqual(fs.readFileSync(path.join(saveDir, 'file1.rpgsave'), 'utf8'), 'backup-save');
    assert.strictEqual(gotoScene, ctx.Scene_Title);
    const bks = fs.readdirSync(bkDir);
    assert.ok(bks.some((d) => d.endsWith('-before-restore')), 'before-restore backup created');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function testPostProcAndCompat() {
  const postproc = require(path.join(REPO, 'beta/pmzrt/postproc.js'));
  for (const m of ['sharp', 'lcd', 'crt', 'cas']) {
    const src = postproc.fragmentSource(m);
    assert.ok(src && src.includes('precision mediump float'), 'valid glsl ' + m);
  }
  const counts = { fbo: 0, tex: 0, rb: 0, prog: 0, sh: 0, buf: 0, draws: 0 };
  const mockPmz = {
    createFramebuffer: () => ++counts.fbo,
    deleteFramebuffer: () => counts.fbo--,
    createTexture: () => ++counts.tex,
    deleteTexture: () => counts.tex--,
    createRenderbuffer: () => ++counts.rb,
    deleteRenderbuffer: () => counts.rb--,
    createProgram: () => ++counts.prog,
    deleteProgram: () => counts.prog--,
    createShader: () => ++counts.sh,
    deleteShader: () => counts.sh--,
    createBuffer: () => ++counts.buf,
    deleteBuffer: () => counts.buf--,
    bindFramebuffer() {}, bindTexture() {}, bindRenderbuffer() {}, bindBuffer() {},
    texParameteri() {}, texImage2D() {}, renderbufferStorage() {},
    framebufferTexture2D() {}, framebufferRenderbuffer() {},
    bufferData() {}, shaderSource() {}, compileShader() {},
    getShaderParameter: () => 1, getProgramParameter: () => 1,
    attachShader() {}, bindAttribLocation() {}, linkProgram() {},
    getUniformLocation: () => 1, getParameter: () => 0, isEnabled: () => false,
    enable() {}, disable() {}, activeTexture() {}, viewport() {}, clearColor() {}, clear() {},
    useProgram() {}, uniform1i() {}, uniform2f() {}, enableVertexAttribArray() {}, vertexAttribPointer() {},
    drawArrays() { counts.draws++; },
  };
  const mockGl = {
    canvas: { width: 640, height: 480 },
    _fb: null,
    _defaultFboId: 0,
    _map: (x, y, w, h) => [x, y, w, h],
    _applyViewport() {},
    _applyScissor() {},
  };
  const pp = postproc.create({ pmz: mockPmz, getGL: () => mockGl, getDrawable: () => ({ width: 640, height: 480 }) });
  assert.strictEqual(pp.active, false);
  assert.strictEqual(pp.beginFrame(), false);
  assert.strictEqual(counts.fbo, 0, 'zero overhead when off');

  pp.setMode('crt');
  assert.strictEqual(pp.beginFrame(), true);
  assert.strictEqual(mockGl._defaultFboId, 1);
  assert.strictEqual(pp.present(), true);
  assert.strictEqual(counts.draws, 1);
  pp.setMode('off');
  assert.strictEqual(mockGl._defaultFboId, 0);
  assert.strictEqual(counts.fbo, 0);
  assert.strictEqual(counts.tex, 0);
  assert.strictEqual(counts.rb, 0);
  assert.strictEqual(counts.prog, 0);

  // Compatibility mode flags
  const headerCode = fs.readFileSync(path.join(REPO, 'patches/src/handheld-mz/00-header.js'), 'utf8') + '\n})();';
  const compatCtx = {
    window: null,
    process: { env: { POCKETMZ_COMPAT_MODE: '1' } },
    Utils: { RPGMAKER_NAME: 'MZ' },
    Scene_Boot: { prototype: {} },
  };
  compatCtx.window = compatCtx;
  vm.runInNewContext(headerCode, compatCtx);
  assert.strictEqual(compatCtx.process.env.POCKETMZ_MAP_REFRESH_GUARD, 'off');
  assert.strictEqual(compatCtx.process.env.POCKETMZ_CLOSED_WIN_SKIP, 'off');
  assert.strictEqual(compatCtx.process.env.POCKETMZ_EMPTY_CHAR_SKIP, 'off');
  assert.strictEqual(compatCtx.process.env.POCKETMZ_WIN_SCALE, 'off');
  assert.strictEqual(compatCtx.process.env.POCKETMZ_EVENTS_CACHE, 'off');
  assert.strictEqual(compatCtx.process.env.POCKETMZ_EVENT_DEP_INDEX, 'off');
  assert.strictEqual(compatCtx.process.env.POCKETMZ_MZ_VISUAL_THROTTLE, 'off');
  assert.strictEqual(compatCtx.process.env.POCKETMZ_PCB_PROXY_CACHE, 'off');
  assert.strictEqual(compatCtx.process.env.POCKETMZ_MAPLIGHT_CACHE, 'off');
}

function testMz30FpsTimeThrottle() {
  const code = fs.readFileSync(path.join(REPO, 'patches/src/handheld-mz/20-render-windows.js'), 'utf8');
  const idx = code.indexOf('    // 9. Off-screen character sprites');
  assert.ok(idx > 0);
  const fpsSection = code.slice(0, idx);

  let fakeNow = 100;
  const ctx = {
    window: null,
    process: { env: {} },
    performance: { now: () => fakeNow },
    ConfigManager: { makeData: () => ({}), applyData() {} },
    Window_Options: { prototype: { addGeneralOptions() {}, statusText: () => '', processOk() {}, cursorRight() {}, cursorLeft() {}, findSymbol: () => 0, redrawItem() {}, playCursorSound() {} } },
    Scene_Options: { prototype: { maxCommands: () => 5 } },
    Graphics: { _canRender: () => true },
  };
  ctx.window = ctx;
  vm.runInNewContext(fpsSection, ctx);

  // 30 fps mode with 16 ms ticks: 100 -> render, 116 -> skip, 133 -> render
  ctx.ConfigManager.gkdFrameRate = 30;
  assert.strictEqual(ctx.Graphics._canRender(), true);
  fakeNow = 116;
  assert.strictEqual(ctx.Graphics._canRender(), false);
  fakeNow = 133;
  assert.strictEqual(ctx.Graphics._canRender(), true);

  // 30 fps mode with slow 45 ms ticks: never drop frames
  fakeNow = 178;
  assert.strictEqual(ctx.Graphics._canRender(), true);
  fakeNow = 223;
  assert.strictEqual(ctx.Graphics._canRender(), true);

  // 60 fps mode with 16 ms ticks: render every tick
  ctx.ConfigManager.gkdFrameRate = 60;
  fakeNow = 239;
  assert.strictEqual(ctx.Graphics._canRender(), true);
  fakeNow = 255;
  assert.strictEqual(ctx.Graphics._canRender(), true);
}

function testMapEventsCache() {
  const code = fs.readFileSync(path.join(REPO, 'patches/src/common/map-events-cache.js'), 'utf8');
  let filterCalls = 0;
  function Game_Map() { this._events = [null, { id: 1 }, null, { id: 2 }]; }
  Game_Map.prototype.events = function () { filterCalls++; return this._events.filter(Boolean); };
  Game_Map.prototype.setup = function () {};
  Game_Map.prototype.setupEvents = function () {};
  Game_Map.prototype.refresh = function () {};
  const ctx = { window: null, process: { env: {} }, Game_Map };
  ctx.window = ctx;
  vm.runInNewContext(code, ctx);

  const m = new Game_Map();
  const a1 = m.events();
  const a2 = m.events();
  assert.notStrictEqual(a1, a2);
  assert.strictEqual(a1.length, 2);
  assert.strictEqual(a2.length, 2);
  assert.strictEqual(a1[0].id, 1);
  assert.strictEqual(a1[1].id, 2);
  assert.strictEqual(filterCalls, 0);
  a1.push({ id: 99 });
  assert.strictEqual(m.events().length, 2);

  m._events.push({ id: 3 });
  const a3 = m.events();
  assert.notStrictEqual(a3, a1);
  assert.strictEqual(a3.length, 3);

  m.refresh();
  const a4 = m.events();
  assert.notStrictEqual(a4, a3);
}

function testEventDepIndex() {
  const code = fs.readFileSync(path.join(REPO, 'patches/src/common/event-dep-index.js'), 'utf8');
  let refreshes = 0;
  function Game_Map() {
    this._events = [
      null,
      { event: () => ({ pages: [{ conditions: { switch1Valid: true, switch1Id: 5, switch2Valid: false, variableValid: true, variableId: 10 } }] }) },
    ];
  }
  Game_Map.prototype.setupEvents = function () {};
  Game_Map.prototype.requestRefresh = function () { refreshes++; };
  function Game_Event() {}
  Game_Event.prototype.meetsConditions = function (page) {
    const c = page.conditions;
    return (!c.switch1Valid || c.switch1Id) && (!c.switch2Valid || c.switch2Id) &&
      (!c.variableValid || c.variableId) && (!c.selfSwitchValid) && (!c.itemValid) && (!c.actorValid);
  };
  function Game_Switches() { this._data = []; }
  Game_Switches.prototype.setValue = function (id, v) { this._data[id] = !!v; ctx.$gameMap.requestRefresh(); };
  function Game_Variables() { this._data = []; }
  Game_Variables.prototype.setValue = function (id, v) { if (typeof v === 'number') v = Math.floor(v); this._data[id] = v; ctx.$gameMap.requestRefresh(); };
  const ctx = {
    window: null,
    process: { env: {} },
    $dataSystem: { switches: new Array(20), variables: new Array(20) },
    $dataCommonEvents: [null, { trigger: 1, switchId: 8 }],
    Game_Map, Game_Event, Game_Switches, Game_Variables,
    $gameMap: null,
  };
  ctx.window = ctx;
  vm.runInNewContext(code, ctx);
  ctx.$gameMap = new Game_Map();
  ctx.$gameMap.setupEvents();
  const sw = new Game_Switches();
  const vr = new Game_Variables();

  sw.setValue(3, true); // unrelated switch -> skipped
  vr.setValue(2, 42);   // unrelated variable -> skipped
  assert.strictEqual(refreshes, 0);

  sw.setValue(5, true); // event page switch -> refreshes
  sw.setValue(8, true); // common event switch -> refreshes
  vr.setValue(10, 7);   // event page variable -> refreshes
  assert.strictEqual(refreshes, 3);

  vr.setValue(10, 7.9); // floors to 7 -> no change -> no refresh
  assert.strictEqual(refreshes, 3);

  ctx.$gameMap.requestRefresh(); // direct call -> refreshes
  assert.strictEqual(refreshes, 4);

  // Dynamic event spawn -> length changes -> rebuilds index & refreshes
  ctx.$gameMap._events.push({ event: () => ({ pages: [{ conditions: { switch1Valid: true, switch1Id: 12 } }] }) });
  sw.setValue(12, true);
  assert.strictEqual(refreshes, 5);
  sw.setValue(3, true); // still unrelated after rebuild -> skipped
  assert.strictEqual(refreshes, 5);

  // Plugin override fallback
  Game_Event.prototype.meetsConditions = function () { return true; };
  ctx.$gameMap.setupEvents();
  sw.setValue(3, false);
  assert.strictEqual(refreshes, 6);
}

function testMzVisualThrottle() {
  const code = fs.readFileSync(path.join(REPO, 'patches/src/fixes/17-mz-visual-throttle.js'), 'utf8');
  let mmCalls = 0, origSkipCalls = 0, fakeNow = 1000;
  function SoR_MiniMap() {}
  SoR_MiniMap.prototype.updateMinimap = function () { mmCalls++; };
  function Game_Interpreter(depth) { this._depth = depth; }
  Game_Interpreter.prototype.isNeedClearSkip = function () { origSkipCalls++; return true; };
  const ctx = {
    window: null,
    process: { env: {} },
    performance: { now: () => fakeNow },
    hasPlugin: (n) => n === 'MessageSkip',
    $gameMap: { mapId: () => 1, _interpreter: null, isEventRunning: () => true },
    $gameTemp: { ForceAutoMapReset: false },
    $gameMessage: { _skipFlg: false, _autoFlg: false },
    __pmzRenderTick: true,
    SoR_MiniMap, Game_Interpreter,
  };
  ctx.window = ctx;
  vm.runInNewContext(code, ctx);

  const mm = new SoR_MiniMap();
  mm.updateMinimap();
  fakeNow = 1020;
  mm.updateMinimap(); // throttled (<66ms)
  fakeNow = 1070;
  ctx.__pmzRenderTick = false;
  mm.updateMinimap(); // skipped on non-render tick
  ctx.__pmzRenderTick = true;
  mm.updateMinimap(); // runs
  assert.strictEqual(mmCalls, 2);

  const gi = new Game_Interpreter(0);
  ctx.$gameMap._interpreter = gi;
  assert.strictEqual(gi.isNeedClearSkip(), false); // not skipping -> early exit
  ctx.$gameMessage._skipFlg = true;
  assert.strictEqual(gi.isNeedClearSkip(), true);
  assert.strictEqual(origSkipCalls, 1);
  const parallel = new Game_Interpreter(0);
  assert.strictEqual(parallel.isNeedClearSkip(), false); // parallel while map event running -> early exit
  assert.strictEqual(origSkipCalls, 1);
}

function testPluginCommonBaseCache() {
  const code = fs.readFileSync(path.join(REPO, 'patches/src/fixes/08-plugin-common-base.js'), 'utf8');
  let convertCalls = 0, suffixCalls = 0;
  function PluginParam(p) { this._p = p || {}; }
  PluginParam.prototype._convert = function (param, name) {
    convertCalls++;
    if (name && name.endsWith('Text')) return String(param);
    return ctx.PluginManagerEx.convertVariables(param);
  };
  const ctx = {
    window: null,
    process: { env: {} },
    hasPlugin: (n) => n === 'PluginCommonBase',
    PluginManagerEx: {
      convertVariables(t) { convertCalls++; return t === 'true' ? true : Number(t) === parseFloat(t) ? parseFloat(t) : String(t); },
      findTextParamSuffixList() { suffixCalls++; return [/Text$/]; },
      createParameter() { return new PluginParam({}); },
    },
  };
  ctx.window = ctx;
  vm.runInNewContext(code, ctx);

  const pp = new PluginParam({});
  convertCalls = 0;
  assert.strictEqual(pp._convert('123', 'Opacity'), 123);
  assert.strictEqual(pp._pmzConvCache.Opacity.val, 123);
  assert.strictEqual(pp._convert('123', 'Opacity'), 123); // cached hit!
  assert.strictEqual(convertCalls, 0);

  assert.strictEqual(pp._convert('456', 'Opacity'), 456); // raw changed -> recomputes
  assert.strictEqual(pp._pmzConvCache.Opacity.val, 456);

  assert.strictEqual(pp._convert('\\V[1]', 'Opacity'), '\\V[1]'); // dynamic escape -> never cached
  assert.strictEqual(pp._convert('\\V[1]', 'Opacity'), '\\V[1]');
  assert.strictEqual(convertCalls, 4); // 2 + 2
  assert.ok(suffixCalls <= 1);
}

function testMapLightAndSortCache() {
  const code = fs.readFileSync(path.join(REPO, 'patches/src/fixes/18-maplight-sort-cache.js'), 'utf8');
  let paintCalls = 0, sortCalls = 0;
  function Tilemap() {
    this._needsRepaint = false;
    this._darknessLayer = { bitmap: { width: 100, height: 100 } };
    this._additiveLayer = null;
    this.origin = { x: 0, y: 0 };
    this._layerLights = [{ x: 5, y: 6, rgb: '255,200,100', angle: 0, radius: 10, alpha: 0.8, isFront: () => true }];
    this.children = [];
  }
  Tilemap.prototype._paintDarknessLayer = function () { paintCalls++; };
  Tilemap.prototype._compareChildOrder = function (a, b) {
    return a.z !== b.z ? a.z - b.z : a.y !== b.y ? a.y - b.y : a.spriteId - b.spriteId;
  };
  Tilemap.prototype._sortChildren = function () { sortCalls++; this.children.sort(this._compareChildOrder.bind(this)); };

  const ctx = {
    window: null,
    process: { env: {} },
    hasPlugin: (n) => n === 'MPP_MapLight',
    $gameMap: { darknessColor: () => 'rgb(0,0,0)' },
    Tilemap,
  };
  ctx.window = ctx;
  vm.runInNewContext(code, ctx);

  const tm = new Tilemap();
  tm._paintDarknessLayer(0, 0);
  tm._paintDarknessLayer(0, 0); // identical -> skipped
  assert.strictEqual(paintCalls, 1);

  tm._layerLights[0].x = 6; // player moved -> immediate repaint
  tm._paintDarknessLayer(0, 0);
  assert.strictEqual(paintCalls, 2);

  tm._layerLights[0].angle = 90; // player turned -> immediate repaint
  tm._paintDarknessLayer(0, 0);
  assert.strictEqual(paintCalls, 3);

  tm.children = [{ z: 0, y: 10, spriteId: 1 }, { z: 0, y: 20, spriteId: 2 }, { z: 3, y: 5, spriteId: 3 }];
  tm._sortChildren(); // already sorted -> skipped
  assert.strictEqual(sortCalls, 0);
  tm.children[1].y = 25;
  tm.children[0].y = 30; // out of order -> sorted
  tm._sortChildren();
  assert.strictEqual(tm.children[0].y, 25);
  assert.strictEqual(tm.children[1].y, 30);

  // Consecutive-miss circuit breaker (3 misses -> cooldown skips light field iteration while keeping _sortChildren pre-check)
  let curMapId = 1, frontChecks = 0;
  ctx.$gameMap.mapId = () => curMapId;
  tm._layerLights = [{ x: 5, y: 6, rgb: '255,200,100', angle: 0, radius: 10, alpha: 0.8, isFront: () => { frontChecks++; return true; } }];
  tm._pmzMlMiss = 0; tm._pmzMlCool = 0; tm._pmzMlSig = null;
  for (let i = 0; i < 10; i++) {
    tm._layerLights[0].alpha = 0.5 + i * 0.01;
    tm._paintDarknessLayer(0, 0);
  }
  assert.strictEqual(frontChecks, 4, 'initial + 3 misses should trip circuit breaker');
  assert.ok(tm._pmzMlCool > 0);
  tm.children[0].y = 40;
  tm._sortChildren();
  assert.strictEqual(tm.children[0].y, 30, '_sortChildren still sorts when needed during cooldown');
  assert.strictEqual(tm.children[1].y, 40);
  curMapId = 2; // map change resets breaker
  tm._paintDarknessLayer(0, 0);
  assert.strictEqual(frontChecks, 5);
  assert.strictEqual(tm._pmzMlCool, 0);
}

function testSelfSwitchAndClampOpt() {
  const code = fs.readFileSync(path.join(REPO, 'patches/src/common/selfswitch-clamp-opt.js'), 'utf8');
  let changes = 0;
  function Game_SelfSwitches() { this.initialize(); }
  Game_SelfSwitches.prototype.initialize = function () { this.clear(); };
  Game_SelfSwitches.prototype.clear = function () { this._data = {}; };
  Game_SelfSwitches.prototype.value = function (key) { return !!this._data[key]; };
  Game_SelfSwitches.prototype.setValue = function (key, value) {
    if (value) this._data[key] = true; else delete this._data[key];
    this.onChange();
  };
  Game_SelfSwitches.prototype.onChange = function () { changes++; };
  function NumClamp(min, max) { return Math.min(Math.max(this, min), max); }
  const Num = function (v) { return Number(v); };
  Num.prototype = Object.create(Number.prototype);
  Num.prototype.clamp = NumClamp;

  const ctx = { window: null, process: { env: {} }, Game_SelfSwitches };
  ctx.window = ctx;
  vm.runInNewContext('"use strict";\n' + code, ctx);
  // Test clamp replacement directly on real Number.prototype inside sandbox
  const clampCtx = { window: null, process: { env: {} }, Game_SelfSwitches };
  clampCtx.window = clampCtx;
  const clampRes = vm.runInNewContext(
    '"use strict";\nNumber.prototype.clamp = function(min, max){ return Math.min(Math.max(this, min), max); };\n' +
    code + '\n({ mid:(5).clamp(0,10), lo:(-2).clamp(0,10), hi:(20).clamp(0,10), inv:(7).clamp(10,5), nan:(NaN).clamp(0,10), nanHi:(5).clamp(0,NaN) })',
    clampCtx
  );
  assert.deepStrictEqual({ mid: clampRes.mid, lo: clampRes.lo, hi: clampRes.hi, inv: clampRes.inv }, { mid: 5, lo: 0, hi: 10, inv: 5 });
  assert.ok(Number.isNaN(clampRes.nan));
  assert.ok(Number.isNaN(clampRes.nanHi));

  const ss = new Game_SelfSwitches();
  ss.setValue([1, 23, 'A'], true);
  assert.strictEqual(ss.value([1, 23, 'A']), true);
  assert.strictEqual(ss.value3(1, 23, 'A'), true);
  assert.strictEqual(ss.value('1,23,A'), true);
  assert.strictEqual(ss.value([1, 23, 'B']), false);
  assert.strictEqual(ss._data['1,23,A'], true);

  ss.setValue('2,5,C', true);
  assert.strictEqual(ss.value([2, 5, 'C']), true);
  ss.setValue([2, 5, 'C'], false);
  assert.strictEqual(ss.value([2, 5, 'C']), false);

  // Save-load replacement of _data without calling clear()
  ss._data = { '9,88,D': true };
  assert.strictEqual(ss.value([9, 88, 'D']), true);
  assert.strictEqual(ss.value([1, 23, 'A']), false);

  // Direct _data mutation + onChange()
  ss._data['9,88,B'] = true;
  ss.onChange();
  assert.strictEqual(ss.value([9, 88, 'B']), true);
  assert.ok(changes >= 4);
}

function testSoRMiniMapAndApngFast() {
  const sorCode = fs.readFileSync(path.join(REPO, 'patches/src/fixes/19-sor-minimap-opt.js'), 'utf8');
  function Game_Map() { this._events = []; }
  Game_Map.prototype.setup = function () {};
  Game_Map.prototype.setupEvents = function () {};
  Game_Map.prototype.refresh = function () {};
  const ctx1 = { window: null, process: { env: {} }, Game_Map };
  ctx1.window = ctx1;
  vm.runInNewContext(sorCode, ctx1);
  const map = new Game_Map();
  map._events = [null, { _eventId: 1, name: 'a' }, { _eventId: 5, name: 'b' }];
  assert.strictEqual(map._pmzFindEv(5).name, 'b');
  assert.strictEqual(map._pmzFindEv('1').name, 'a');
  assert.strictEqual(map._pmzFindEv(99), undefined);
  map._events.push({ _eventId: 99, name: 'dyn' });
  assert.strictEqual(map._pmzFindEv(99).name, 'dyn');

  // ApngPicture fast path
  const apCode = fs.readFileSync(path.join(REPO, 'patches/src/fixes/06-apng-picture.js'), 'utf8');
  let stockCalls = 0, apngCalls = 0, childCalls = 0;
  function Sprite() { this.children = []; }
  const stockUpd = function () { stockCalls++; for (const c of this.children) if (c.update) c.update(); };
  Sprite.prototype.update = stockUpd;
  const apngUpd = function () {
    stockUpd.apply(this, arguments);
    if (this._apngSprite) apngCalls++;
  };
  Sprite.prototype.update = apngUpd;
  const ctx2 = {
    window: null,
    process: { env: {} },
    hasPlugin: (n) => n === 'ApngPicture',
    Sprite,
    SceneManager: { setupApngLoaderIfNeed() {} },
    __pmzApngHook: { stock: stockUpd, pre: stockUpd, post: apngUpd },
  };
  ctx2.window = ctx2;
  vm.runInNewContext(apCode, ctx2);

  const leaf = new Sprite();
  leaf.update();
  assert.strictEqual(stockCalls, 0, 'non-APNG stock Sprite.update bypasses ApngPicture wrapper');
  const parent = new Sprite();
  parent.children.push({ update() { childCalls++; } });
  parent.update();
  assert.strictEqual(childCalls, 1);
  assert.strictEqual(apngCalls, 0);
  const ap = new Sprite();
  ap._apngSprite = {};
  ap.update();
  assert.strictEqual(apngCalls, 1);
}

function testMogPartyHudFix() {
  const code = fs.readFileSync(path.join(REPO, 'patches/src/fixes/20-mog-party-hud.js'), 'utf8');
  let refreshes = 0;
  function PartyHud(actor) {
    this._actor = actor;
    this._actorId = null;
    this._hp = [actor.hp, actor.mhp];
    this._mp = [actor.mp, actor.mmp];
    this._lv = actor.level;
  }
  PartyHud.prototype.refreshHud = function () { refreshes++; };
  PartyHud.prototype.needRefreshHud = function () {
    if (!this._actor) return false;
    if (this._hp[0] != this._actor.hp) return true;
    if (this._hp[1] != this._actor.mhp) return true;
    if (this._mp[0] != this._actor.mp) return true;
    if (this._mp[1] != this._actor.mmp) return true;
    if (this._lv != this._actor.level) return true;
    if (this._actorId != this._actor._actorId) return true;
    return false;
  };
  const ctx = { window: null, process: { env: {} }, hasPlugin: (n) => n === 'MOG_PartyHud', PartyHud };
  ctx.window = ctx;
  vm.runInNewContext(code, ctx);

  const actor = { _actorId: 1, hp: 100, mhp: 100, mp: 30, mmp: 50, tp: 0, level: 5 };
  const hud = new PartyHud(actor);
  assert.strictEqual(hud.needRefreshHud(), true); // initial _actorId=null
  hud.refreshHud();
  assert.strictEqual(refreshes, 1);
  assert.strictEqual(hud.needRefreshHud(), false); // cached on static ticks!
  actor.tp = 25;
  assert.strictEqual(hud.needRefreshHud(), true);  // TP change triggers refresh
  hud.refreshHud();
  assert.strictEqual(hud.needRefreshHud(), false);
  actor.hp = 90;
  assert.strictEqual(hud.needRefreshHud(), true);
}

function testAdvancedBloomAndAlphaFilterSkip() {
  const code = fs.readFileSync(path.join(REPO, 'patches/src/fixes/21-filter-opt.js'), 'utf8');
  let createdRts = [], filterPush = 0, filterPop = 0, applyFilterCalls = 0;
  class AlphaFilter { constructor(a = 1) { this.alpha = a; this.enabled = true; this.blendMode = 0; } }
  class BlurFilter { constructor() { this.enabled = true; } }
  class AdvancedBloomFilter {
    constructor() {
      this._extractFilter = { resolution: 1, apply: (fm, inp, out) => { createdRts.push(['ext', out.resolution, out.width, out.height]); } };
      this._blurFilter = { resolution: 1, quality: 4, apply: (fm, inp, out) => { const tmp = fm.getFilterTexture(); createdRts.push(['blur', out.resolution, tmp.resolution, this._blurFilter.quality]); fm.returnFilterTexture(tmp); } };
      this.uniforms = {}; this.bloomScale = 1; this.brightness = 1;
    }
    apply() {}
  }
  class Container {
    constructor() { this.children = []; this.filters = null; this.filterArea = null; this.worldAlpha = 1; this.blendMode = 0; this._mask = null; }
    _render() {}
    render() { this.renderAdvanced(); }
    renderAdvanced(renderer) { filterPush++; for (const c of this.children) c.render(renderer); filterPop++; }
  }
  const PIXI = {
    BLEND_MODES: { NORMAL: 0, ADD: 1 },
    Container,
    filters: { AlphaFilter, BlurFilter, AdvancedBloomFilter },
    RenderTexture: {
      create: ({ width, height, resolution }) => ({ width, height, resolution, baseTexture: { width, height }, filterFrame: null, destroy() {} }),
    },
  };
  const ctx = { window: null, process: { env: {} }, PIXI };
  ctx.window = ctx;
  vm.runInNewContext(code, ctx);

  // Test AlphaFilter skip conditions
  const sp = new Container();
  sp.filters = [new AlphaFilter(1)];
  sp.children.push({ visible: true, blendMode: 0, render() {} });
  sp.renderAdvanced({});
  assert.strictEqual(filterPush, 0, 'AlphaFilter(1) NORMAL no filterArea skips FBO');

  sp.filterArea = { x: 0, y: 0, width: 100, height: 100 };
  sp.renderAdvanced({});
  assert.strictEqual(filterPush, 1, 'AlphaFilter with filterArea uses FBO');

  sp.filterArea = null;
  sp.filters[0].alpha = 0.5;
  sp.renderAdvanced({});
  assert.strictEqual(filterPush, 2, 'AlphaFilter(0.5) uses FBO');

  sp.filters[0].alpha = 1;
  sp.children[0].blendMode = 1; // ADD child
  sp.renderAdvanced({});
  assert.strictEqual(filterPush, 3, 'AlphaFilter with ADD child uses FBO');

  sp.children[0].blendMode = 0;
  sp.filters.push(new BlurFilter());
  sp.renderAdvanced({});
  assert.strictEqual(filterPush, 4, 'AlphaFilter + BlurFilter uses FBO');

  // Test AdvancedBloomFilter compression
  const bloom = new AdvancedBloomFilter();
  const fm = {
    renderer: { resolution: 0.5 },
    getFilterTexture: () => ({ width: 1280, height: 720, resolution: 0.5 }),
    returnFilterTexture: () => {},
    applyFilter: () => { applyFilterCalls++; },
    emptyPool: () => {},
  };
  const inp = { width: 1280, height: 720, resolution: 0.5, baseTexture: { width: 1280, height: 720 }, filterFrame: { width: 1280, height: 720 } };
  bloom.apply(fm, inp, null, 0, {});
  assert.strictEqual(bloom._extractFilter.resolution, 0.25);
  assert.strictEqual(bloom._blurFilter.resolution, 0.25);
  assert.strictEqual(bloom._blurFilter.quality, 2);
  assert.deepStrictEqual(createdRts, [['ext', 0.25, 1280, 720], ['blur', 0.25, 0.25, 2]]);
  assert.strictEqual(applyFilterCalls, 1);
  assert.strictEqual(fm._pmzBloomPool.list.length, 3);
}

function testSingleTickDecisionNoDrift() {
  const code = fs.readFileSync(path.join(REPO, 'patches/src/handheld-mz/20-render-windows.js'), 'utf8');
  const idx = code.indexOf('    const _Sprite_Character_update = Sprite_Character.prototype.update;');
  assert.ok(idx > 0);
  const fpsSection = code.slice(0, idx);

  let fakeNow = 100;
  let rendered = 0;
  const tickFlags = [];
  const ctx = {
    window: null,
    process: { env: {} },
    performance: { now: () => fakeNow },
    ConfigManager: { makeData: () => ({}), applyData() {} },
    Window_Options: { prototype: { addGeneralOptions() {}, statusText: () => '', processOk() {}, cursorRight() {}, cursorLeft() {}, findSymbol: () => 0, redrawItem() {}, playCursorSound() {} } },
    Scene_Options: { prototype: { maxCommands: () => 5 } },
    SceneManager: {
      isSceneChanging: () => false,
      determineRepeatNumber: () => 1,
      updateMain() { this.updateScene(); },
      updateScene() {
        tickFlags.push(ctx.__pmzRenderTick);
        // Simulate 18ms spent inside SceneManager.update()
        fakeNow += 18;
      },
      update(dt) {
        this.determineRepeatNumber(dt);
        this.updateMain(dt);
      },
    },
    Graphics: {
      _canRender: () => true,
      _onTick(dt) {
        ctx.SceneManager.update(dt);
        if (this._canRender()) rendered++;
      },
    },
  };
  ctx.window = ctx;
  vm.runInNewContext(fpsSection, ctx);

  // Warmup 2 grace ticks so _graceTicks reaches 0
  fakeNow = 100;
  ctx.Graphics._onTick(16.67);
  fakeNow = 133;
  ctx.Graphics._onTick(16.67);
  assert.strictEqual(rendered, 2);

  // Tick at t=166 (33ms since lastRenderAt=133 >= 29.33ms): renders
  fakeNow = 166;
  ctx.Graphics._onTick(16.67);
  assert.strictEqual(rendered, 3);
  assert.strictEqual(tickFlags[2], true);

  // Tick at t=192 (26ms since lastRenderAt=166 < 27.33ms):
  // _onTick decides NOT to render, even though after 18ms update fakeNow=210 (44ms >= 27.33ms).
  fakeNow = 192;
  ctx.Graphics._onTick(16.67);
  assert.strictEqual(rendered, 3, 'must not render after _onTick decided not to render');
  assert.strictEqual(tickFlags[3], false);

  // Tick at t=194 (28ms since lastRenderAt=166 >= 27.33ms): relaxed 1000/30-6 threshold renders cleanly
  fakeNow = 194;
  ctx.Graphics._onTick(16.67);
  assert.strictEqual(rendered, 4, 'relaxed 27.33ms threshold prevents spurious 30fps skip on jitter');
  assert.strictEqual(tickFlags[4], true);

  // Tick at t=227 (33ms since 194 >= 27.33ms, but only 15ms since post-update 212):
  // _onTick decides TO render; update takes 18ms -> fakeNow=245.
  // lastRenderAt must be recorded as tickNow (227), not post-update 245!
  fakeNow = 227;
  ctx.Graphics._onTick(16.67);
  assert.strictEqual(rendered, 5);
  assert.strictEqual(tickFlags[5], true);

  // Tick at t=260 (33ms since 227 >= 27.33ms, but only 15ms since 245):
  // Must still render at 30fps without phase drift to 20fps.
  fakeNow = 260;
  ctx.Graphics._onTick(16.67);
  assert.strictEqual(rendered, 6, 'lastRenderAt must use tickNow so 30fps does not drift to 20fps');
  assert.strictEqual(tickFlags[6], true);
}

function testNoJsonExSavePollutionAndLegacyCleanup() {
  const files = [
    'patches/src/common/map-events-cache.js',
    'patches/src/common/event-dep-index.js',
    'patches/src/common/selfswitch-clamp-opt.js',
    'patches/src/fixes/19-sor-minimap-opt.js',
  ];
  function Game_Map() { this._mapId = 1; this._events = []; this._needsRefresh = false; }
  Game_Map.prototype.setupEvents = function () {
    this._events = [null, { _eventId: 1, event: () => ({ pages: [{ conditions: { switch1Valid: true, switch1Id: 5, variableValid: true, variableId: 3 } }] }) }];
  };
  Game_Map.prototype.events = function () { return this._events.filter(Boolean); };
  Game_Map.prototype.requestRefresh = function () { this._needsRefresh = true; };

  function Game_Switches() { this._data = []; }
  Game_Switches.prototype.setValue = function (id, v) { this._data[id] = !!v; };
  function Game_Variables() { this._data = []; }
  Game_Variables.prototype.value = function (id) { return this._data[id] || 0; };
  Game_Variables.prototype.setValue = function (id, v) { this._data[id] = Math.floor(v); };
  function Game_SelfSwitches() { this._data = {}; }
  Game_SelfSwitches.prototype.value = function (key) { return !!this._data[key]; };
  Game_SelfSwitches.prototype.setValue = function (key, v) { if (v) this._data[key] = true; else delete this._data[key]; };
  Game_SelfSwitches.prototype.clear = function () { this._data = {}; };
  Game_SelfSwitches.prototype.onChange = function () {};
  function Game_Event() {}
  Game_Event.prototype.meetsConditions = function () { return false; };
  function Game_CommonEvent() {}
  const DataManager = {
    extractSaveContents(contents) {
      ctx.$gameMap = contents.map;
      ctx.$gameSelfSwitches = contents.selfSwitches;
      ctx.$gameParty = contents.party;
      ctx.$gameActors = contents.actors;
    },
  };
  function SoR_MiniMap() { this.EVSymbols = [{ eid: 1, type: 1 }]; }
  SoR_MiniMap.prototype.FindSymbolFromEvID = function (id) { return this.EVSymbols.find((s) => s.eid === id) || null; };

  const ctx = {
    window: null,
    process: { env: {} },
    $dataCommonEvents: [null, { trigger: 1, switchId: 5 }],
    $gameMap: null,
    $gameSwitches: null,
    $gameVariables: null,
    $gameSelfSwitches: null,
    Game_Map,
    Game_Switches,
    Game_Variables,
    Game_SelfSwitches,
    Game_Event,
    Game_CommonEvent,
    DataManager,
    SoR_MiniMap,
  };
  ctx.window = ctx;
  for (const rel of files) {
    vm.runInNewContext(fs.readFileSync(path.join(REPO, rel), 'utf8'), ctx);
  }

  ctx.$gameMap = new Game_Map();
  ctx.$gameSwitches = new Game_Switches();
  ctx.$gameVariables = new Game_Variables();
  ctx.$gameSelfSwitches = new Game_SelfSwitches();
  ctx.$gameMap.setupEvents();
  ctx.$gameMap.events();
  ctx.$gameSwitches.setValue(5, true);
  ctx.$gameVariables.setValue(3, 10);
  ctx.$gameSelfSwitches.setValue([1, 1, 'A'], true);
  assert.strictEqual(ctx.$gameSelfSwitches.value([1, 1, 'A']), true);
  const mm = new SoR_MiniMap();
  assert.strictEqual(mm.FindSymbolFromEvID(1).eid, 1);

  for (const obj of [ctx.$gameMap, ctx.$gameSelfSwitches, mm, ctx.$gameMap._events[1]]) {
    const polluted = Object.keys(obj).filter((k) => k.startsWith('_pmz') || k === '_gkdFan');
    assert.deepStrictEqual(polluted, []);
  }
  assert.ok(!JSON.stringify(ctx.$gameMap).includes('_pmz'));
  assert.ok(!JSON.stringify(ctx.$gameSelfSwitches).includes('_pmz'));

  // Simulate loading a legacy save where Set/Map became plain {} and events had _gkdFan
  const legacyMap = new Game_Map();
  legacyMap.setupEvents();
  legacyMap._pmzDepOk = true;
  legacyMap._pmzDepSw = {};
  legacyMap._pmzDepVr = {};
  legacyMap._pmzEventsCache = [];
  legacyMap._pmzEvVer = 1;
  legacyMap._events[1]._gkdFan = { dist: 5 };
  legacyMap._events[1]._pmzTmp = 1;
  const legacySs = new Game_SelfSwitches();
  legacySs._pmzSsTree = {};
  const legacyContents = {
    map: legacyMap,
    selfSwitches: legacySs,
    party: { _pmzPassive: {} },
    actors: { _data: [null, { _pmzPassive: {} }] },
    system: { _pmzSysTmp: 1 },
  };
  DataManager.extractSaveContents(legacyContents);

  assert.strictEqual('_pmzDepSw' in legacyMap, false);
  assert.strictEqual('_pmzEventsCache' in legacyMap, false);
  assert.strictEqual('_gkdFan' in legacyMap._events[1], false);
  assert.strictEqual('_pmzTmp' in legacyMap._events[1], false);
  assert.strictEqual('_pmzSsTree' in legacySs, false);
  assert.strictEqual('_pmzPassive' in legacyContents.party, false);
  assert.strictEqual('_pmzPassive' in legacyContents.actors._data[1], false);
  assert.strictEqual('_pmzSysTmp' in legacyContents.system, false);

  // Must not throw after legacy save load
  ctx.$gameSwitches.setValue(5, false);
  ctx.$gameVariables.setValue(3, 20);
  assert.strictEqual(ctx.$gameSelfSwitches.value([1, 1, 'A']), false);
  assert.deepStrictEqual(ctx.$gameMap.events().length, 1);

  // Also verify cleanup still runs when POCKETMZ_COMPAT_MODE=1 / POCKETMZ_EVENT_DEP_INDEX=off
  const compatDataMgr = { extractSaveContents(c) { compatCtx.$gameMap = c.map; compatCtx.$gameSelfSwitches = c.selfSwitches; } };
  const compatCtx = {
    window: null,
    process: { env: { POCKETMZ_COMPAT_MODE: '1', POCKETMZ_EVENT_DEP_INDEX: 'off' } },
    Game_Map, Game_Switches, Game_Variables, Game_SelfSwitches, Game_Event, Game_CommonEvent,
    DataManager: compatDataMgr,
    $gameMap: null, $gameSelfSwitches: null, $gameParty: null, $gameActors: null,
  };
  compatCtx.window = compatCtx;
  vm.runInNewContext(fs.readFileSync(path.join(REPO, 'patches/src/common/event-dep-index.js'), 'utf8'), compatCtx);
  const cm = new Game_Map();
  cm.setupEvents();
  cm._pmzDepSw = {};
  cm._events[1]._gkdFan = { dist: 3 };
  const css = new Game_SelfSwitches();
  css._pmzSsTree = {};
  compatDataMgr.extractSaveContents({ map: cm, selfSwitches: css });
  assert.strictEqual('_pmzDepSw' in cm, false);
  assert.strictEqual('_gkdFan' in cm._events[1], false);
  assert.strictEqual('_pmzSsTree' in css, false);
}

function testSpikeCapturer() {
  const cfgCode = fs.readFileSync(path.join(REPO, 'beta/src/00-config-mem.js'), 'utf8');
  const sliceEnd = cfgCode.indexOf('const vfs = require(');
  assert.ok(sliceEnd > 0);
  const head = cfgCode.slice(0, sliceEnd);

  // 1. Default PMZ_SPIKE_MS=0: zero overhead, fs.readFileSync and global.gc untouched
  const origRead0 = () => Buffer.alloc(0);
  const origGc0 = () => {};
  const fs0 = { readFileSync: origRead0, existsSync: () => false };
  const ctx0 = {
    __dirname: REPO,
    process: { env: {}, hrtime: process.hrtime },
    require: (m) => (m === 'fs' ? fs0 : m === 'path' ? path : m === 'crypto' ? require('crypto') : m === 'perf_hooks' ? require('perf_hooks') : {}),
    global: { gc: origGc0 },
    console, Date, performance, setTimeout,
  };
  ctx0.proc = ctx0.process;
  vm.runInNewContext(head + '\nthis.__spk = _spk;', ctx0);
  assert.strictEqual(ctx0.__spk, null);
  assert.strictEqual(fs0.readFileSync, origRead0);
  assert.strictEqual(ctx0.global.gc, origGc0);

  // 2. Active PMZ_SPIKE_MS=20: tracks fsRead, gc, stages, and emits single JSON on spike only
  const logs = [];
  const fs1 = { readFileSync: () => 'ok', existsSync: () => false };
  const origGc1 = () => {};
  const ctx1 = {
    __dirname: REPO,
    process: { env: { PMZ_SPIKE_MS: '20' }, hrtime: process.hrtime },
    require: (m) => (m === 'fs' ? fs1 : m === 'path' ? path : m === 'crypto' ? require('crypto') : m === 'perf_hooks' ? require('perf_hooks') : {}),
    global: { gc: origGc1 },
    console: { log: (s) => logs.push(String(s)) },
    Date, performance, setTimeout,
  };
  ctx1.proc = ctx1.process;
  vm.runInNewContext(head + '\nvar T0 = Date.now();\nthis.__spk = _spk;', ctx1);
  assert.ok(ctx1.__spk);
  assert.notStrictEqual(fs1.readFileSync, origRead0);

  // Fast frame (< 20ms): no SPIKE emitted
  ctx1.__spk.begin(100);
  ctx1.__spk.end(110, true, 10, 16.6, 1.0, 'Scene_Map', 1);
  // Slow frame (>= 20ms): triggers SPIKE with readFileSync + gc + stage counts
  ctx1.__spk.begin(200);
  fs1.readFileSync('/tmp/a');
  ctx1.global.gc();
  ctx1.__spk.updN = 2; ctx1.__spk.updMs = 12.5; ctx1.__spk.renderMs = 8.4; ctx1.__spk.hitTrim = true;
  ctx1.__spk.texImageCvN = 1; ctx1.__spk.texSubImageCvN = 2;
  ctx1.__spk.decodePngN = 1; ctx1.__spk.decodeJpegN = 0; ctx1.__spk.decodeWebpN = 0;
  ctx1.__spk.end(230, true, 30, 32, 2.5, 'Scene_Map', 10);
  const sum = ctx1.__spk.summary();

  const spikeLines = logs.filter((l) => l.startsWith('SPIKE '));
  assert.strictEqual(spikeLines.length, 1);
  const rec = JSON.parse(spikeLines[0].slice(6));
  assert.strictEqual(rec.scene, 'Scene_Map');
  assert.strictEqual(rec.mapId, 10);
  assert.strictEqual(rec.updN, 2);
  assert.strictEqual(rec.fsReadN, 1);
  assert.strictEqual(rec.hitGc, 1);
  assert.strictEqual(rec.hitTrim, 1);
  assert.strictEqual(rec.texImageCvN, 1);
  assert.strictEqual(rec.texSubImageCvN, 2);
  assert.strictEqual(rec.decodePngN, 1);
  assert.ok('scavengeMs' in rec && 'markSweepMs' in rec && 'swapMs' in rec && 'renderMs' in rec);
  assert.strictEqual(rec.changing, 0);
  assert.strictEqual(rec.loading, 0);
  assert.strictEqual(sum.frames, 2);
  assert.strictEqual(sum.thresholdMs, 20);
}

function testFrameLoopVsyncAndSpikeStickyState() {
  const loopSrc = fs.readFileSync(path.join(REPO, 'beta/src/10-window-loop-probe.js'), 'utf8');
  const headEnd = loopSrc.indexOf('// screenshot of the window');
  assert.ok(headEnd > 0);
  const loopPart = loopSrc.slice(0, headEnd);
  const stStart = loopSrc.indexOf('function probeCurState()');
  const stEnd = loopSrc.indexOf('function probeOnFrame(');
  assert.ok(stStart > 0 && stEnd > stStart);
  const probeStateFn = loopSrc.slice(stStart, stEnd);

  const cfgCode = fs.readFileSync(path.join(REPO, 'beta/src/00-config-mem.js'), 'utf8');
  const cfgHead = cfgCode.slice(0, cfgCode.indexOf('const vfs = require('));

  // Helper to instantiate isolated frameLoop harness
  function makeHarness({ swapDelayMs = 0, spikeMs = 0 } = {}) {
    let simNow = 1000;
    let scheduled = null;
    let sceneName = 'Scene_Map';
    let sceneChanging = false;
    let sceneReady = true;
    let imgReady = true;
    const logs = [];
    const gl = { _defaultFbDirty: false };
    const ctx = {
      __dirname: REPO,
      __gl: gl,
      process: {
        env: spikeMs ? { PMZ_SPIKE_MS: String(spikeMs) } : {},
        hrtime: { bigint: () => BigInt(Math.round(simNow * 1e6)) },
        uptime: () => simNow / 1000,
      },
      require: (m) => (m === 'fs' ? { readFileSync: () => '', existsSync: () => false } : m === 'path' ? path : m === 'crypto' ? require('crypto') : m === 'perf_hooks' ? require('perf_hooks') : {}),
      global: {},
      console: { log: (s) => logs.push(String(s)) },
      Date,
      performance: { now: () => simNow },
      PMZRT_DIR: '', PROBE_FILE: '', GLDEBUG: false, PLAY: false, INPUTLOG: false,
      wa: null, pumpVideos: () => {}, stepVirtualMouse: () => {}, visibleFullscreenVideo: () => null,
      overlayFrame: () => false, probeOnFrame: () => {},
      rafPending: new Map(), otherErrors: [],
      log: () => {},
      pmz: {
        pollEvents: () => [],
        swap: () => { simNow += swapDelayMs; },
      },
      SceneManager: {
        _scene: { constructor: { name: sceneName }, isReady: () => sceneReady },
        isSceneChanging: () => sceneChanging,
      },
      ImageManager: { isReady: () => imgReady },
      $gameMap: { mapId: () => 10 },
      Graphics: { app: { renderer: null } },
      MV: false,
      setTimeout: (fn, ms) => {
        if (fn && fn.name === 'frameLoop') { scheduled = { kind: 'timeout', ms, fn }; return 1; }
        // _spk deferred emit timer: execute via real setTimeout (or flushAll)
        return setTimeout(fn, ms);
      },
      setImmediate: (fn) => { scheduled = { kind: 'immediate', ms: 0, fn }; },
    };
    ctx.proc = ctx.process;
    vm.runInNewContext(cfgHead + '\nvar T0 = Date.now();\n' + loopPart + '\n' + probeStateFn + '\nglInfo = { drawableWidth: 640, drawableHeight: 480 };\nmainGL = __gl;\nthis.__getState = () => ({ nextTickAt, lastFrameStart, frames, _spk });', ctx);
    return {
      ctx,
      logs,
      setClock: (v) => { simNow = v; },
      setSwapDelay: (v) => { swapDelayMs = v; },
      setSceneFlags: (sc, ch, sr, ir) => { ctx.SceneManager._scene = { constructor: { name: sc }, isReady: () => sr }; sceneChanging = ch; sceneReady = sr; imgReady = ir; },
      advance: (ms) => { simNow += ms; },
      now: () => simNow,
      popScheduled: () => { const s = scheduled; scheduled = null; return s; },
      runOneTick: (rafCb) => {
        ctx.rafPending.set(1, rafCb);
        ctx.frameLoop();
        return scheduled;
      },
    };
  }

  // 1. VSync blocking (swapMs >= 1.5) on 59.15Hz panel (16.91ms/vblank):
  //    must re-anchor nextTickAt = tEnd and use setImmediate so 60fps never beats against 59.15Hz.
  const h60 = makeHarness({ swapDelayMs: 10.91 });
  let vblank = 1000;
  for (let i = 0; i < 60; i++) {
    h60.setClock(vblank + 0.1);
    const s = h60.runOneTick(() => {
      h60.advance(6); // JS + render
      h60.ctx.__gl._defaultFbDirty = true;
      h60.setSwapDelay((vblank + 16.91) - h60.now()); // next hardware vblank at 59.15Hz
    });
    assert.strictEqual(s.kind, 'immediate', `frame ${i} with swapMs>=1.5 must lock VSync via setImmediate`);
    assert.ok(Math.abs(h60.ctx.__getState().nextTickAt - h60.now()) < 0.001);
    vblank = h60.now();
    h60.popScheduled();
  }
  const dts60 = h60.ctx.__getState().frames.slice(1).map((f) => f.dt);
  assert.ok(dts60.every((d) => d > 16 && d < 18), `all 60fps frames stay ~16.9ms without 33ms jumps, got max=${Math.max(...dts60)}`);

  // 2. Non-blocking swap (swapMs < 1.5, e.g. llvmpipe / VSync off) + 30fps alternating nonDraw:
  //    must keep nextTickAt += 1000/60 and throttle via setTimeout(rem > 1.5) (no runaway, no 3:1 drift).
  const h30 = makeHarness({ swapDelayMs: 0.2 });
  h30.setClock(2000);
  // Draw tick (swapMs = 0.2 < 1.5)
  let sch = h30.runOneTick(() => { h30.advance(4); h30.ctx.__gl._defaultFbDirty = true; });
  assert.strictEqual(sch.kind, 'timeout', 'swapMs < 1.5 must keep setTimeout throttling');
  assert.strictEqual(sch.ms, Math.round((2000 + 1000 / 60) - 2004.2));
  assert.ok(Math.abs(h30.ctx.__getState().nextTickAt - (2000 + 1000 / 60)) < 0.01);
  h30.popScheduled();
  // Next tick (!drew): wakes around target, skips draw
  h30.advance(sch.ms);
  sch = h30.runOneTick(() => { h30.advance(2); h30.ctx.__gl._defaultFbDirty = false; });
  assert.strictEqual(sch.kind, 'timeout', 'nonDraw tick must keep 16.67ms pacing');
  h30.popScheduled();
  // Draw tick again -> dt between draw frames is ~33.3ms (2:1, not 3:1)
  h30.advance(sch.ms);
  sch = h30.runOneTick(() => { h30.advance(4); h30.ctx.__gl._defaultFbDirty = true; });
  const lastDt30 = h30.ctx.__getState().frames[1].dt;
  assert.ok(lastDt30 >= 31 && lastDt30 <= 36, `non-blocking 30fps must stay 2:1 (~33.3ms), got ${lastDt30}`);

  // 3. Sticky changing/loading across consecutive nonDraw ticks + reset after draw SPIKE:
  const hs = makeHarness({ swapDelayMs: 8, spikeMs: 40 });
  hs.setClock(3000);
  // Baseline drawn frame
  hs.runOneTick(() => { hs.advance(5); hs.ctx.__gl._defaultFbDirty = true; });
  hs.popScheduled();
  // Two fast nonDraw ticks during scene transition + image loading (each frameMs < 40ms)
  hs.setSceneFlags('Scene_Map', true, true, true);
  hs.advance(20);
  hs.runOneTick(() => { hs.advance(10); hs.ctx.__gl._defaultFbDirty = false; });
  hs.popScheduled();

  hs.setSceneFlags('Scene_Map', false, false, true);
  hs.advance(35);
  hs.runOneTick(() => { hs.advance(12); hs.ctx.__gl._defaultFbDirty = false; });
  hs.popScheduled();

  // Recovery draw tick: scene transition & loading JUST finished (current flags now false), dtMs >= 40ms
  hs.setSceneFlags('Scene_Map', false, true, true);
  hs.advance(35);
  hs.runOneTick(() => { hs.advance(8); hs.ctx.__gl._defaultFbDirty = true; });
  hs.popScheduled();

  // Next draw tick: 1-hop carry-over from recovery draw frame (ownCh=1, ownLd=1) -> still marked changing=1, loading=1
  hs.advance(45);
  hs.runOneTick(() => { hs.advance(8); hs.ctx.__gl._defaultFbDirty = true; });
  hs.popScheduled();

  // Subsequent pure gameplay draw tick: prevDrawCh/Ld cleared to ownCh=0, ownLd=0 -> must reset to 0!
  hs.advance(45);
  hs.runOneTick(() => { hs.advance(8); hs.ctx.__gl._defaultFbDirty = true; });
  hs.popScheduled();

  hs.ctx.__getState()._spk.flushAll();
  const spikes = hs.logs.filter((l) => l.startsWith('SPIKE ')).map((l) => JSON.parse(l.slice(6)));
  assert.strictEqual(spikes.length, 3);
  assert.strictEqual(spikes[0].scene, 'Scene_Map');
  assert.strictEqual(spikes[0].changing, 1, 'sticky changing OR across nonDraw must persist to first drawn frame');
  assert.strictEqual(spikes[0].loading, 1, 'sticky loading OR across nonDraw must persist to first drawn frame');
  assert.strictEqual(spikes[0].nonDrawN, 2);
  assert.strictEqual(spikes[1].changing, 1, '1-hop prevDrawCh carry-over must mark immediate post-transition frame');
  assert.strictEqual(spikes[1].loading, 1, '1-hop prevDrawLd carry-over must mark immediate post-transition frame');
  assert.strictEqual(spikes[2].changing, 0, 'sticky changing must reset to 0 after 1-hop carry-over');
  assert.strictEqual(spikes[2].loading, 0, 'sticky loading must reset to 0 after 1-hop carry-over');
}

function testGcSchedulerMemoryThreshold() {
  const code = fs.readFileSync(path.join(REPO, 'patches/src/common/gc-scheduler.js'), 'utf8');
  let fakeNow = 10000;
  let availMB = 550;
  let heapMB = 60;
  let gcCalls = 0;
  const timers = [];
  const intervals = [];
  const ctx = {
    window: null,
    process: { env: {}, memoryUsage: () => ({ heapUsed: heapMB * 1048576 }) },
    performance: { now: () => fakeNow },
    require: (m) => (m === 'fs' ? { readFileSync: () => `MemAvailable: ${availMB * 1024} kB\n` } : {}),
    gc: () => { gcCalls++; },
    SceneManager: {
      _scene: { id: 1 },
      changeScene() { this._scene = { id: this._scene.id + 1 }; },
    },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
  };
  ctx.window = ctx;
  vm.runInNewContext(code, ctx);

  // 1. MemAvailable >= 350MB & heapUsed <= 140MB -> changeScene must NOT call gc()
  ctx.SceneManager.changeScene();
  assert.strictEqual(timers.length, 1);
  assert.strictEqual(timers[0].ms, 500);
  fakeNow += 10000;
  timers.shift().fn();
  assert.strictEqual(gcCalls, 0, 'plenty of memory must skip post-scene window.gc()');

  // 2. MemAvailable < 350MB -> changeScene triggers window.gc()
  availMB = 300;
  ctx.SceneManager.changeScene();
  fakeNow += 10000;
  timers.shift().fn();
  assert.strictEqual(gcCalls, 1, 'MemAvailable < 350MB must trigger post-scene window.gc()');

  // 3. MemAvailable >= 350MB but heapUsed > 140MB -> changeScene triggers window.gc()
  availMB = 550;
  heapMB = 150;
  ctx.SceneManager.changeScene();
  fakeNow += 10000;
  timers.shift().fn();
  assert.strictEqual(gcCalls, 2, 'heapUsed > 140MB must trigger post-scene window.gc()');

  // 4. Periodic 15s interval still protects MemAvailable < 300MB
  assert.strictEqual(intervals.length, 1);
  assert.strictEqual(intervals[0].ms, 15000);
  availMB = 250;
  heapMB = 60;
  fakeNow += 25000;
  intervals[0].fn();
  assert.strictEqual(gcCalls, 3, 'periodic <300MB protection must still trigger window.gc()');
}

function testOverlayFpsDeferral() {
  const overlayMod = require(path.join(REPO, 'beta/overlay.js'));
  const globalsCode = fs.readFileSync(path.join(REPO, 'beta/src/30-scripts-globals.js'), 'utf8');
  const ovStart = globalsCode.indexOf('let ov = null, ovTexDirty = false');
  assert.ok(ovStart > 0);
  const ovCode = globalsCode.slice(ovStart);

  // Verify against both current overlay.js AND a legacy overlay.js stub (like sqfs builtin overlay.js without fpsOnlyChange/deferFps)
  for (const useLegacyOverlayStub of [false, true]) {
    let canvasDraws = 0;
    let texUpdates = 0;
    const protoCalls = [];
    const fakeCtx2d = {
      font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: '', textBaseline: '', globalAlpha: 1,
      beginPath() {}, roundRect() {}, fill() {}, stroke() {}, rect() {}, clip() {},
      save() {}, restore() {}, translate() {}, moveTo() {}, lineTo() {}, closePath() {},
      clearRect() { canvasDraws++; }, fillRect() {},
      measureText: (t) => ({ width: String(t).length * 8 }),
      fillText() {}, drawImage() {},
    };
    function mkEl(tag) {
      const el = {
        id: '', className: '', tagName: tag.toUpperCase(), style: {}, children: [], textContent: '', hidden: false,
        getContext: () => fakeCtx2d,
      };
      if (tag === 'canvas') el._cv = {};
      return el;
    }
    const body = mkEl('body');
    const doc = { body, createElement: (t) => mkEl(t) };
    const fpsDiv = mkEl('div');
    fpsDiv.style.cssText = 'position:fixed;left:4px;top:4px;z-index:30;padding:1px 6px;font:12px sans-serif';
    fpsDiv.textContent = '58 fps';
    body.children.push(fpsDiv);

    const curScene = { name: 'Scene_Map' };
    const renderer = { _lastObjectRendered: curScene };
    function Renderer() {}
    Renderer.prototype.render = function (obj) { protoCalls.push(obj === curScene ? 'scene' : 'ov'); };

    let simNow = 1000;
    let cursor = null;
    const legacyOverlayFactory = {
      create(opts) {
        const inner = overlayMod.create(opts);
        return {
          canvas: inner.canvas, W: inner.W, H: inner.H,
          get domChanged() { return inner.domChanged; },
          update() { return inner.update(); },   // ignores deferFps & exposes no fpsOnlyChange
        };
      },
    };
    const ctx = {
      BETA_DIR: REPO,
      MV: false,
      doc,
      path,
      Graphics: { width: 1280, height: 720, app: { renderer } },
      SceneManager: { _scene: curScene },
      PIXI: {
        Renderer,
        Texture: { from: () => ({ baseTexture: { update() { texUpdates++; } } }) },
        Sprite: function (t) { this.tex = t; this.alpha = 1; this.scale = { set() {} }; this.position = { set() {} }; },
        Container: function () { this.children = []; this.addChild = (c) => this.children.push(c); },
      },
      mainGL: {
        _bound: { tex2d: [] }, _blend: [1, 0, 1, 0],
        isEnabled: () => false,
      },
      pmz: {
        glClearColor() {}, glClear() {},
        createShader: () => 1, shaderSource() {}, compileShader() {}, getShaderParameter: () => 1,
        createProgram: () => 1, attachShader() {}, bindAttribLocation() {}, linkProgram() {}, getProgramParameter: () => 1,
        getUniformLocation: () => 1, createBuffer: () => 1, bindBuffer() {}, bufferData() {},
        createTexture: () => 1, bindTexture() {}, texParameteri() {}, activeTexture() {},
        bindFramebuffer() {}, enable() {}, disable() {}, blendFunc() {}, blendFuncSeparate() {},
        viewport() {}, useProgram() {}, uniform1i() {}, uniform4f() {},
        enableVertexAttribArray() {}, disableVertexAttribArray() {}, vertexAttribPointer() {},
        texImageCv: () => { texUpdates++; return 2; },
        drawArrays: () => { protoCalls.push('ov'); },
      },
      require: (p) => (p.endsWith('overlay.js') ? (useLegacyOverlayStub ? legacyOverlayFactory : overlayMod) : {}),
      getCursor: () => cursor,
      lastGameDrewAt: 1000,
      _spk: { ovRenderMs: 0 },
      nowMs: () => simNow,
      log: () => {},
    };
    vm.runInNewContext(ovCode, ctx);

    // 1. Initial gameDrew=true renders FPS box and warms up
    assert.strictEqual(ctx.overlayFrame(true, 1000), false);
    protoCalls.length = 0;
    canvasDraws = 0;
    texUpdates = 0;

    // 2. After >120ms, !gameDrew and ONLY FPS text changes -> must defer cleanly with 0 protoRender & 0 canvas redraw!
    ctx.lastGameDrewAt = 1000;
    simNow = 1200;
    fpsDiv.textContent = '59 fps';
    const sw = ctx.overlayFrame(false, 1200);
    assert.strictEqual(sw, false, 'FPS-only change on !gameDrew (>120ms) must not swap/redraw');
    assert.deepStrictEqual(protoCalls, [], 'FPS-only deferral must not call protoRender(last) or protoRender(ov)');
    assert.strictEqual(canvasDraws, 0, 'FPS-only deferral must skip 2D overlay canvas redraw');
    assert.strictEqual(texUpdates, 0);

    // 3. Next gameDrew=true draws the deferred FPS text onto the game frame!
    simNow = 1217;
    assert.strictEqual(ctx.overlayFrame(true, 1217), false);
    assert.strictEqual(canvasDraws, 1, 'deferred FPS redraws on next gameDrew');
    assert.strictEqual(texUpdates, 1, 'deferred FPS uploads texture on next gameDrew');
    assert.deepStrictEqual(protoCalls, ['ov']);
    protoCalls.length = 0; canvasDraws = 0; texUpdates = 0;

    // 4. Interactive overlay (e.g. menu opened) on !gameDrew (>120ms) still redraws immediately
    const menu = mkEl('div');
    menu.id = 'pmzMenu';
    const row = mkEl('div'); row.className = 'row sel'; row.textContent = 'Resume';
    menu.children.push(row);
    body.children.push(menu);
    ctx.lastGameDrewAt = 1217;
    simNow = 1400;
    assert.strictEqual(ctx.overlayFrame(false, 1400), true, 'interactive menu on !gameDrew must render immediately');
    assert.strictEqual(protoCalls[0], 'scene');
    assert.ok(protoCalls.length >= 2 && protoCalls.slice(1).every(x => x === 'ov'));

    // 5. Numeric style.opacity = 0 / 1 (not String) must NOT throw op.trim TypeError and FPS deferral stays intact!
    body.children.pop();
    const numHidden = mkEl('div');
    numHidden.style.position = 'fixed';
    numHidden.style.opacity = 0;
    numHidden.textContent = 'NUM_HIDDEN';
    const numVisible = mkEl('div');
    numVisible.style.position = 'fixed';
    numVisible.style.opacity = 1;
    numVisible.style.left = 10;
    numVisible.textContent = 'NUM_VIS';
    body.children.push(numHidden, numVisible);
    assert.strictEqual(ctx.overlayFrame(true, 1420), false);
    protoCalls.length = 0; canvasDraws = 0; texUpdates = 0;
    ctx.lastGameDrewAt = 1420;
    simNow = 1600;
    fpsDiv.textContent = '60 fps';
    assert.strictEqual(ctx.overlayFrame(false, 1600), false, 'numeric style.opacity must not throw or trigger FPS redraw');
    assert.deepStrictEqual(protoCalls, []);
    assert.strictEqual(canvasDraws, 0);
  }
}

function testSpikeProbeFixes() {
  const cfgCode = fs.readFileSync(path.join(REPO, 'beta/src/00-config-mem.js'), 'utf8');
  const head = cfgCode.slice(0, cfgCode.indexOf('const vfs = require('));
  let simNow = 5000;
  let obsCb = null;
  const logs = [];
  const origGc = () => { simNow += 50; };
  const fakePerfHooks = {
    constants: { NODE_PERFORMANCE_GC_MINOR: 1, NODE_PERFORMANCE_GC_MINOR_MARK_SWEEP: 2 },
    PerformanceObserver: function (cb) {
      obsCb = cb;
      this.observe = () => {};
      this.disconnect = () => {};
    },
  };
  const ctx = {
    __dirname: REPO,
    process: {
      env: { PMZ_SPIKE_MS: '30' },
      hrtime: { bigint: () => BigInt(Math.round(simNow * 1e6)) },
    },
    require: (m) => (m === 'fs' ? { readFileSync: () => '', existsSync: () => false } : m === 'path' ? path : m === 'crypto' ? require('crypto') : m === 'perf_hooks' ? fakePerfHooks : {}),
    global: { gc: origGc },
    console: { log: (s) => logs.push(String(s)) },
    Date,
    performance: { now: () => simNow },
    setTimeout,
  };
  ctx.proc = ctx.process;
  vm.runInNewContext(head + '\nvar T0 = Date.now();\nthis.__spk = _spk;', ctx);

  // A) Between-frame manual global.gc() (in setTimeout gap): retained to next SPIKE's manualGcMs/hitGc & excluded from gapGcMs
  ctx.__spk.begin(5000);
  ctx.__spk.end(5016, true, 16, 16.9, 8, 'Scene_Map', 1, false, false);
  // Gap manual gc at [5020, 5070]
  simNow = 5020;
  ctx.global.gc(); // advances simNow to 5070
  if (obsCb) obsCb({ getEntries: () => [{ startTime: 5020, duration: 50, detail: { kind: 4 } }] });
  // Next drawn frame at 5072
  simNow = 5072;
  ctx.__spk.begin(5072);
  ctx.__spk.ovRenderMs = 14.25;
  ctx.__spk.end(5090, true, 18, 72, 2, 'Scene_Map', 1, false, false);

  // B) Loading in nonDraw -> frame B (curLd=0, ndLoading=1, 200ms) -> nonDraw (curLd=0) -> frame C (curLd=0, dtMs=250ms) -> frame D (curLd=0, 45ms):
  //    frame B must output loading=1, frame C must inherit loading=1 (from ownLd on frame B), and frame D must drop back to loading=0!
  ctx.__spk.begin(6000);
  ctx.__spk.end(6010, false, 10, 0, 0, 'Scene_Map', 2, false, true);  // nonDraw loading=1 -> ndLoading=1
  ctx.__spk.begin(6011);
  ctx.__spk.end(6211, true, 200, 16.9, 1, 'Scene_Map', 2, false, false); // ownLd=1, prevDrawLd=1
  ctx.__spk.begin(6215);
  ctx.__spk.end(6235, false, 20, 0, 0, 'Scene_Map', 2, false, false);  // nonDraw curLd=0 -> prevDrawLd remains 1
  ctx.__spk.begin(6260);
  ctx.__spk.end(6278, true, 18, 250, 1, 'Scene_Map', 2, false, false);  // outLd = (0 || 1) = 1; prevDrawLd resets to ownLd=0!
  // Subsequent real gameplay spike must have loading=0 (no permanent lock-in), hitGc=0, ovRenderMs=0
  ctx.__spk.begin(6340);
  ctx.__spk.end(6385, true, 45, 80, 1, 'Scene_Map', 2, false, false);

  ctx.__spk.flushAll();
  const spikes = logs.filter((l) => l.startsWith('SPIKE ')).map((l) => JSON.parse(l.slice(6)));
  assert.strictEqual(spikes.length, 4);
  assert.strictEqual(spikes[0].hitGc, 1, 'between-frame global.gc() carried to next frame hitGc');
  assert.ok(spikes[0].manualGcMs >= 49, 'between-frame global.gc() duration recorded in manualGcMs');
  assert.strictEqual(spikes[0].gapGcMs, 0, 'between-frame manual gc must not be double-counted into gapGcMs');
  assert.strictEqual(spikes[0].ovRenderMs, 14.25, 'ovRenderMs recorded on SPIKE');

  assert.strictEqual(spikes[1].loading, 1, 'frame finishing ndLoading=1 must output loading=1');
  assert.strictEqual(spikes[2].loading, 1, 'frame after nonDraw inheriting prev ownLd=1 dtMs must carry loading=1');
  assert.strictEqual(spikes[3].loading, 0, 'subsequent gameplay frame must reset loading=0 without lock-in');
  assert.strictEqual(spikes[3].hitGc, 0);
  assert.strictEqual(spikes[3].ovRenderMs, 0);
}

function testMemGuardSwapWatermarkAndShrinkCaches() {
  const memguardSrc = fs.readFileSync(path.join(REPO, 'beta/pmzrt/memguard.js'), 'utf8');
  const memguardMod = require(path.join(REPO, 'beta/pmzrt/memguard.js'));
  const cfgCode = fs.readFileSync(path.join(REPO, 'beta/src/00-config-mem.js'), 'utf8');
  const spkHead = cfgCode.slice(0, cfgCode.indexOf('const vfs = require('));
  const mgStart = cfgCode.indexOf('// memory guard (soft shrink');
  const mgEnd = cfgCode.indexOf("proc.on('uncaughtException'");
  assert.ok(mgStart > 0 && mgEnd > mgStart);
  const mgBlock = cfgCode.slice(mgStart, mgEnd);

  // 1. readProcessSwapMB: prefers cgroup memory.swap.current, falls back to /proc/self/status VmSwap
  const swapCgroup = memguardMod.readProcessSwapMB({
    readFileSync: (p) => {
      if (p === '/proc/self/cgroup') return '0::/pocketmz\n';
      if (p === '/sys/fs/cgroup/unified/pocketmz/memory.swap.current') return String(96 * 1048576) + '\n';
      throw new Error('unexpected ' + p);
    },
  });
  assert.strictEqual(swapCgroup, 96);
  const swapFallback = memguardMod.readProcessSwapMB({
    readFileSync: (p) => {
      if (p === '/proc/self/status') return 'VmRSS:\t120000 kB\nVmSwap:\t73728 kB\n';
      throw new Error('no cgroup ' + p);
    },
  });
  assert.strictEqual(swapFallback, 72);

  // 2. Wire real memguard.js + 00-config-mem.js memGuard + shrinkCaches + _spk in isolated vm
  let nowMs = 100000;
  let availMB = 400;
  let swapFreeMB = 300;
  let cgroupSwapMB = 0;
  let heapUsedMB = 70;
  let csCalls = 0, csTargetArgs = [], mzPoolClears = 0, gkdTrimArgs = [], gcCalls = 0;
  const logs = [];
  const fakeFs = {
    readFileSync: (p) => {
      if (p === '/proc/meminfo') return `MemTotal: 981800 kB\nMemAvailable: ${Math.round(availMB * 1024)} kB\nSwapFree: ${Math.round(swapFreeMB * 1024)} kB\n`;
      if (p === '/proc/self/cgroup') return '0::/pocketmz\n';
      if (p === '/sys/fs/cgroup/unified/pocketmz/memory.swap.current') return String(Math.round(cgroupSwapMB * 1048576));
      throw new Error('ENOENT ' + p);
    },
    existsSync: () => false,
  };
  const ctx = {
    __dirname: REPO,
    process: {
      pid: 999,
      env: { PMZ_SPIKE_MS: '20' },
      hrtime: process.hrtime,
      memoryUsage: () => ({ heapUsed: Math.round(heapUsedMB * 1048576), heapTotal: 100 * 1048576, rss: 180 * 1048576, external: 20 * 1048576, arrayBuffers: 5 * 1048576 }),
      kill: () => { throw new Error('must not hard-kill during soft tests'); },
      exit: () => { throw new Error('must not exit during soft tests'); },
    },
    require: (m) => (m === 'fs' ? fakeFs : m === 'path' ? path : m === 'crypto' ? require('crypto') : m === 'perf_hooks' ? require('perf_hooks') : {}),
    c2d: {
      getImageSurfaceStats: () => ({ count: 10, bytes: 18 * 1048576, maxBytes: 20 * 1048576 }),
      trimImageSurfaces: (tgt) => { csCalls++; csTargetArgs.push(tgt); return 4 * 1048576; },
    },
    Graphics: { app: { renderer: { filter: { texturePool: { clear: (arg) => { assert.strictEqual(arg, true); mzPoolClears++; } } } } } },
    ImageManager: { gkdTrimCache: (budget) => { gkdTrimArgs.push(budget); return 2; } },
    acct: { imageLive: 40 * 1048576 },
    MV: false,
    _pmzLoopInFrame: false,
    pendingSaves: 0,
    activeSaveWrites: 0,
    pmz: { shutdown: () => {} },
    global: { gc: () => { gcCalls++; } },
    console: { log: (s) => logs.push(String(s)) },
    log: (s) => logs.push(String(s)),
    Date: { now: () => nowMs },
    performance,
    setTimeout,
    setInterval: () => ({ unref: () => {} }),
  };
  ctx.proc = ctx.process;
  ctx.globalThis = ctx;
  const mgLoader = 'const memguard = (() => { const module = { exports: {} }; const exports = module.exports;\n' + memguardSrc + '\nreturn module.exports; })();\n';
  vm.runInNewContext(
    mgLoader + spkHead + '\nvar T0 = nowMs;\n' + mgBlock + '\nthis.__mg = memGuard; this.__spk = _spk;',
    ctx
  );

  // Healthy state (avail=400 >= 200, swap=0 < 150): no shrink
  assert.strictEqual(ctx.__mg.tick(), 'ok');
  assert.strictEqual(csCalls, 0);

  // High MemAvailable (400MB >= 300MB) even with swap=160MB (>= 150MB): must NOT trigger swap shrink!
  cgroupSwapMB = 160;
  availMB = 400;
  assert.strictEqual(ctx.__mg.tick(), 'ok');
  assert.strictEqual(csCalls, 0, 'avail=400MB with swap=160MB must not trigger swap soft shrink');

  // Joint gate met: avail=260MB (< 300MB) and swap=155MB (>= 150MB): shrinks retaining 8MB hot pool, NO gkdTrimCache, NO global.gc()
  availMB = 260;
  cgroupSwapMB = 155;
  assert.strictEqual(ctx.__mg.tick(), 'soft');
  assert.strictEqual(csCalls, 1);
  assert.strictEqual(csTargetArgs[0], 8 * 1048576, 'normal soft shrink must retain 40% (8MB) hot surface cache');
  assert.strictEqual(mzPoolClears, 1);
  assert.strictEqual(gkdTrimArgs.length, 0, 'normal soft shrink under image budget must not trim ImageManager');
  assert.strictEqual(gcCalls, 0, 'low heapUsed + avail>=180 must not call global.gc()');
  assert.strictEqual(ctx.__mg.getState().swapWatermarkMB, 203, 'watermark raised to 155 + 48 = 203MB');

  // Verify between-frame shrink marks next frame SPIKE hitTrim = 1
  ctx.__spk.begin(100);
  ctx.__spk.end(130, true, 30, 32, 1, 'Scene_Map', 1, false, false);
  ctx.__spk.flushAll();
  const spkAfterTrim = logs.filter((l) => l.startsWith('SPIKE ')).map((l) => JSON.parse(l.slice(6)));
  assert.strictEqual(spkAfterTrim[0].hitTrim, 1, 'between-frame shrink must mark next SPIKE hitTrim=1');

  // Constant swap=155MB even after 30s cooldown (> 25s): must NOT loop/shrink again
  nowMs += 30000;
  assert.strictEqual(ctx.__mg.tick(), 'ok');
  assert.strictEqual(csCalls, 1, 'constant swap below 203MB must not re-trigger shrink');

  // Climb to 205MB (>= 203MB) with high heapUsed (130MB > 120MB): triggers shrink + global.gc(), raises to 253MB
  cgroupSwapMB = 205;
  heapUsedMB = 130;
  assert.strictEqual(ctx.__mg.tick(), 'soft');
  assert.strictEqual(csCalls, 2);
  assert.strictEqual(csTargetArgs[1], 8 * 1048576);
  assert.strictEqual(gcCalls, 1, 'heapUsed > 120MB must invoke global.gc()');
  assert.strictEqual(ctx.__mg.getState().swapWatermarkMB, 253);

  // Scene change while swap >= 120MB (205MB): must NOT reset watermark back to 150MB!
  assert.strictEqual(ctx.__mg.resetSwapWatermark(), false);
  assert.strictEqual(ctx.__mg.getState().swapWatermarkMB, 253, 'scene change while swap >= 120MB must keep watermark at 253MB');

  // Drop below 120MB resets watermark to 150MB; scene change at swap=110MB also resets; next climb to 152MB triggers again
  cgroupSwapMB = 110;
  assert.strictEqual(ctx.__mg.tick(), 'ok');
  assert.strictEqual(ctx.__mg.getState().swapWatermarkMB, 150, 'swap < 120MB must reset watermark to 150MB');
  assert.strictEqual(ctx.__mg.resetSwapWatermark(), true);
  nowMs += 30000;
  cgroupSwapMB = 152;
  heapUsedMB = 70;
  assert.strictEqual(ctx.__mg.tick(), 'soft');
  assert.strictEqual(csCalls, 3);
  assert.strictEqual(gcCalls, 1, 'heapUsed back at 70MB so no gc()');
  assert.strictEqual(ctx.__mg.getState().swapWatermarkMB, 200);

  // Default PMZ_MEM_SOFT_MB=200MB boundary check (205MB ok, 195MB soft keeping 8MB without gc since avail>=180 && heap<=120)
  nowMs += 30000;
  cgroupSwapMB = 10;
  availMB = 205;
  assert.strictEqual(ctx.__mg.tick(), 'ok');
  assert.strictEqual(csCalls, 3);
  availMB = 195;
  assert.strictEqual(ctx.__mg.tick(), 'soft');
  assert.strictEqual(csCalls, 4);
  assert.strictEqual(csTargetArgs[3], 8 * 1048576);
  assert.strictEqual(gkdTrimArgs.length, 0);
  assert.strictEqual(gcCalls, 1, 'avail=195 (>=180) and heap=70 (<=120) must not call global.gc()');

  // Critical MemAvailable (< 160MB): trims c2d surfaces to 0, trims ImageManager(12M), and invokes global.gc()
  nowMs += 30000;
  cgroupSwapMB = 10;
  availMB = 150;
  assert.strictEqual(ctx.__mg.tick(), 'soft');
  assert.strictEqual(csCalls, 5);
  assert.strictEqual(csTargetArgs[4], 0, 'critical state (<160MB) must trim image surfaces to 0');
  assert.strictEqual(gkdTrimArgs.length, 1);
  assert.strictEqual(gkdTrimArgs[0], 12 * 1024 * 1024);
  assert.strictEqual(gcCalls, 2, 'MemAvailable < 180MB must invoke global.gc()');

  // Active imageLive > 64MB over-budget during non-critical soft shrink trims ImageManager with default budget while retaining 8MB c2d
  nowMs += 30000;
  availMB = 195;
  ctx.acct.imageLive = 70 * 1048576;
  assert.strictEqual(ctx.__mg.tick(), 'soft');
  assert.strictEqual(csCalls, 6);
  assert.strictEqual(csTargetArgs[5], 8 * 1048576);
  assert.strictEqual(gkdTrimArgs.length, 2);
  assert.strictEqual(gkdTrimArgs[1], undefined);
  ctx.acct.imageLive = 40 * 1048576;

  // 3. __pmzShrinkCaches safety: skipped mid-frame, and works cleanly under MV (filterManager.emptyPool, no gkdTrimCache)
  ctx._pmzLoopInFrame = true;
  const skipped = ctx.__pmzShrinkCaches();
  assert.strictEqual(skipped.skipped, 'inFrame');
  assert.strictEqual(csCalls, 6, 'mid-frame shrink must not touch caches');
  ctx._pmzLoopInFrame = false;

  let mvPoolClears = 0;
  ctx.MV = true;
  ctx.Graphics = { _renderer: { filterManager: { emptyPool: () => { mvPoolClears++; } } } };
  ctx.ImageManager = {};
  const mvRes = ctx.__pmzShrinkCaches({ reason: 'mv-test', runGc: false });
  assert.strictEqual(mvRes.skipped, null);
  assert.strictEqual(mvRes.poolCleared, true);
  assert.strictEqual(mvPoolClears, 1);
  assert.ok(logs.some((l) => l.includes('MEMGUARD shrink[') && l.includes('avail=') && l.includes('swap=') && l.includes('heap=')));
}

function testMvImgScaleDiskCachePassthrough() {
  const code = fs.readFileSync(path.join(REPO, 'patches/src/handheld-mv/20-img-scale.js'), 'utf8');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-imgscale-'));
  try {
    const picDir = path.join(tmpDir, 'img', 'pictures');
    const cacheDir = path.join(tmpDir, 'pmz-cache', 'img', 'pictures');
    fs.mkdirSync(picDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    const origPath = path.join(picDir, 'hero.png');
    fs.writeFileSync(origPath, Buffer.alloc(1234));
    const st = fs.statSync(origPath);
    const cacheName = `hero.png.pmz-800x600-600x450-${st.size}-${Math.round(st.mtimeMs)}.png`;
    fs.writeFileSync(path.join(cacheDir, cacheName), Buffer.from('fake'));

    let canvasCreations = 0;
    const drawImageCalls = [];
    const createdImages = [];

    class FakeBaseTexture {
      constructor(src, scaleMode, resolution) {
        this.source = src;
        this.scaleMode = scaleMode;
        this.resolution = resolution || 1;
        this.realWidth = src ? src.width : 0;
        this.realHeight = src ? src.height : 0;
        this._destroyed = false;
        this._updateDimensions();
      }
      _updateDimensions() {
        this.width = this.realWidth / this.resolution;
        this.height = this.realHeight / this.resolution;
      }
      destroy() { this._destroyed = true; }
    }
    class FakeImage {
      constructor() {
        this.tagName = 'IMG';
        this._src = '';
        this.width = 0;
        this.height = 0;
        this.complete = false;
        this._pix = null;
        this._ls = {};
        createdImages.push(this);
      }
      set src(v) {
        this._src = String(v);
        if (!this._src) this._pix = null;
      }
      get src() { return this._src; }
      addEventListener(t, f) { (this._ls[t] || (this._ls[t] = [])).push(f); }
      removeEventListener(t, f) { const a = this._ls[t]; if (a) { const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); } }
    }
    function makeCanvas() {
      canvasCreations++;
      const c = { tagName: 'CANVAS', width: 300, height: 150 };
      const cctx = {
        imageSmoothingEnabled: false,
        imageSmoothingQuality: '',
        globalCompositeOperation: 'source-over',
        drawImage: (...args) => { drawImageCalls.push(args); },
      };
      c.getContext = () => cctx;
      return c;
    }
    function Bitmap(w, h) {
      this.__canvas = null;
      this.__context = null;
      this.__baseTexture = null;
      this._image = null;
      this._loadingState = 'none';
      this._loadListeners = [];
      this._smooth = false;
      this._dirty = false;
    }
    Object.defineProperties(Bitmap.prototype, {
      width: { get() { return this.__canvas ? this.__canvas.width : 0; }, configurable: true },
      height: { get() { return this.__canvas ? this.__canvas.height : 0; }, configurable: true },
    });
    Bitmap.prototype._createCanvas = function (w, h) {
      this.__canvas = makeCanvas();
      this.__canvas.width = w || 1;
      this.__canvas.height = h || 1;
      this.__context = this.__canvas.getContext('2d');
      this._createBaseTexture(this.__canvas);
    };
    Bitmap.prototype._createBaseTexture = function (src) { this.__baseTexture = new FakeBaseTexture(src); };
    Bitmap.prototype._setDirty = function () { this._dirty = true; };
    Bitmap.prototype._callLoadListeners = function () {};
    Bitmap.prototype._onLoad = function () {};
    Bitmap.prototype._onError = function () {};
    Bitmap.prototype._requestImage = function () { throw new Error('must not fallback to original on valid cache hit'); };
    Bitmap.prototype.decode = function () { throw new Error('base decode should not run on cache hit'); };
    Bitmap.prototype.blt = function () {};
    Bitmap.prototype.getPixel = function () { return '#000000'; };
    Bitmap.prototype.getAlphaPixel = function () { return 0; };
    Bitmap._reuseImages = [];

    const ctx = {
      RS_ENV: 'auto',
      Graphics: { _realScale: 0.75 },
      Bitmap,
      Image: FakeImage,
      PIXI: { BaseTexture: FakeBaseTexture, SCALE_MODES: { LINEAR: 1, NEAREST: 0 } },
      document: { createElement: (t) => (t === 'canvas' ? makeCanvas() : {}) },
      process: { env: {}, mainModule: { filename: path.join(tmpDir, 'index.html') } },
      require: (m) => (m === 'fs' ? fs : m === 'path' ? path : {}),
      setTimeout,
    };
    ctx.window = ctx;
    vm.runInNewContext('String.prototype.padZero = function(len){ return this.padStart(len, "0"); };\n' + code, ctx);

    const bmp = new Bitmap();
    bmp._requestImage('img/pictures/hero.png');
    assert.strictEqual(createdImages.length, 1);
    const img = createdImages[0];
    assert.ok(img.src.startsWith('pmz-cache/img/pictures/'));

    const pixData = new Uint8Array(600 * 450 * 4);
    const py = Math.floor(300 * 0.75), px = Math.floor(400 * 0.75);
    const idx = (py * 600 + px) * 4;
    pixData[idx] = 0x12; pixData[idx + 1] = 0xab; pixData[idx + 2] = 0xcd; pixData[idx + 3] = 0xef;
    img.width = 600;
    img.height = 450;
    img.complete = true;
    img._pix = { width: 600, height: 450, data: pixData };
    bmp._loadingState = 'requestCompleted';
    bmp.decode();

    assert.strictEqual(canvasCreations, 0, 'disk cache hit must not allocate a canvas or call drawSmall');
    assert.strictEqual(ctx.PMZ_IMG.cacheHits, 1);
    assert.strictEqual(bmp._image, img);
    assert.strictEqual(bmp._pmzScale, 0.75);
    assert.strictEqual(bmp.width, 800);
    assert.strictEqual(bmp.height, 600);
    assert.strictEqual(bmp.__baseTexture.source, img);
    assert.strictEqual(bmp.__baseTexture.realWidth, 600);
    assert.strictEqual(bmp.__baseTexture.realHeight, 450);
    assert.strictEqual(bmp.__baseTexture.width, 800);
    assert.strictEqual(bmp.__baseTexture.height, 600);
    bmp.__baseTexture._updateDimensions();
    assert.strictEqual(bmp.__baseTexture.width, 800, '_updateDimensions must preserve logical width');
    assert.strictEqual(bmp.__baseTexture.height, 600, '_updateDimensions must preserve logical height');

    // getPixel / getAlphaPixel work directly on IMG without allocating canvas
    assert.strictEqual(bmp.getPixel(400, 300), '#12abcd');
    assert.strictEqual(bmp.getAlphaPixel(400, 300), 0xef);
    assert.strictEqual(canvasCreations, 0);

    // Lazy _createCanvas() upscales img 1:1 to logical 800x600 without double downscaling
    bmp._createCanvas();
    assert.strictEqual(canvasCreations, 1);
    assert.strictEqual(bmp.__canvas.width, 800);
    assert.strictEqual(bmp.__canvas.height, 600);
    assert.strictEqual(drawImageCalls.length, 1);
    assert.deepStrictEqual(drawImageCalls[0], [img, 0, 0, 800, 600]);
    assert.strictEqual(bmp._pmzScale, 0);
    assert.strictEqual(img.src, '', 'IMG source pixels must be released after lazy canvas promotion');
    assert.strictEqual(bmp.__baseTexture.source, bmp.__canvas);
    assert.strictEqual(bmp.__baseTexture.resolution, 1);
    assert.strictEqual(bmp.__baseTexture.width, 800);
    assert.strictEqual(bmp.__baseTexture.height, 600);
    assert.strictEqual(ctx.PMZ_IMG.upscaled, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function testMvWindowRefreshSameSizeReuse() {
  const gcCode = fs.readFileSync(path.join(REPO, 'patches/src/handheld-mv/30-windows-gc.js'), 'utf8');
  const reqCode = fs.readFileSync(path.join(REPO, 'patches/src/handheld-mv/50-reqimg-render.js'), 'utf8');

  let bitmapNewCount = 0;
  let texDestroyed = 0;

  class FakeBaseTex {
    constructor() { this._destroyed = false; }
    destroy() { this._destroyed = true; texDestroyed++; }
  }
  class Bitmap {
    constructor(w, h) {
      bitmapNewCount++;
      this.width = Math.max(w || 0, 1);
      this.height = Math.max(h || 0, 1);
      this.__canvas = { width: this.width, height: this.height };
      this.__context = {};
      this.__baseTexture = new FakeBaseTex();
      this.clears = 0;
      this.blts = 0;
      this.tones = 0;
    }
    clear() { this.clears++; }
    blt() { this.blts++; }
    adjustTone() { this.tones++; }
  }
  function makeSpr() {
    return {
      bitmap: null, frame: null, x: 0, y: 0,
      setFrame(x, y, w, h) { this.frame = [x, y, w, h]; },
      move(x, y) { this.x = x; this.y = y; },
    };
  }
  function Window() {
    this._width = 400;
    this._height = 300;
    this._margin = 4;
    this._padding = 18;
    this._colorTone = [0, 0, 0];
    this._windowskin = { width: 192, height: 192 };
    this._cursorRect = { x: 0, y: 0, width: 120, height: 36 };
    this.origin = { x: 0, y: 0 };
    this._windowBackSprite = makeSpr();
    this._windowFrameSprite = makeSpr();
    this._windowCursorSprite = makeSpr();
  }
  Window.prototype._refreshBack = function () {
    const m = this._margin, w = this._width - m * 2, h = this._height - m * 2;
    const b = new Bitmap(w, h);
    this._windowBackSprite.bitmap = b;
    this._windowBackSprite.setFrame(0, 0, w, h);
    this._windowBackSprite.move(m, m);
  };
  Window.prototype._refreshFrame = function () {
    const w = this._width, h = this._height;
    const b = new Bitmap(w, h);
    this._windowFrameSprite.bitmap = b;
    this._windowFrameSprite.setFrame(0, 0, w, h);
  };
  Window.prototype._refreshCursor = function () {
    const pad = this._padding, w2 = this._cursorRect.width, h2 = this._cursorRect.height;
    const b = new Bitmap(w2, h2);
    this._windowCursorSprite.bitmap = b;
    this._windowCursorSprite.setFrame(0, 0, w2, h2);
    this._windowCursorSprite.move(this._cursorRect.x + pad, this._cursorRect.y + pad);
  };
  Object.defineProperties(Window.prototype, {
    width: { get() { return this._width; }, set(v) { this._width = v; }, configurable: true },
    height: { get() { return this._height; }, set(v) { this._height = v; }, configurable: true },
    padding: { get() { return this._padding; }, set(v) { this._padding = v; }, configurable: true },
  });
  function Window_Base() {}
  Window_Base.prototype.createContents = function () {};
  function Scene_Base() {}
  Scene_Base.prototype.create = function () {};
  Scene_Base.prototype.terminate = function () {};

  const ctx = {
    process: { env: {} },
    Bitmap,
    Window,
    Window_Base,
    Scene_Base,
    SceneManager: {},
    Graphics: {},
    PIXI: {},
  };
  ctx.window = ctx;
  vm.runInNewContext(gcCode + '\n' + reqCode, ctx);

  const win = new Window();
  win._refreshBack();
  win._refreshFrame();
  win._refreshCursor();
  assert.strictEqual(bitmapNewCount, 3);
  const back1 = win._windowBackSprite.bitmap;
  const frame1 = win._windowFrameSprite.bitmap;
  const cursor1 = win._windowCursorSprite.bitmap;

  // Same dimensions: cursor moves down, back/frame refresh again -> REUSE existing Bitmaps!
  win._cursorRect = { x: 0, y: 36, width: 120, height: 36 };
  win._refreshBack();
  win._refreshFrame();
  win._refreshCursor();

  assert.strictEqual(bitmapNewCount, 3, 'same-size refresh must not allocate new Bitmaps');
  assert.strictEqual(texDestroyed, 0, 'reused Bitmaps must not be released/destroyed');
  assert.strictEqual(win._windowBackSprite.bitmap, back1);
  assert.strictEqual(win._windowFrameSprite.bitmap, frame1);
  assert.strictEqual(win._windowCursorSprite.bitmap, cursor1);
  assert.strictEqual(back1.clears, 1);
  assert.strictEqual(frame1.clears, 1);
  assert.strictEqual(cursor1.clears, 1);
  assert.strictEqual(cursor1.blts, 9);
  assert.strictEqual(win._windowCursorSprite.y, 18 + 36);

  // Changed dimensions -> rebuild new Bitmaps and immediately release old ones
  win._width = 500;
  win._cursorRect = { x: 0, y: 0, width: 200, height: 48 };
  win._refreshBack();
  win._refreshFrame();
  win._refreshCursor();

  assert.strictEqual(bitmapNewCount, 6);
  assert.strictEqual(texDestroyed, 3, 'old Bitmaps must be released when rebuilt with new dimensions');
  assert.notStrictEqual(win._windowBackSprite.bitmap, back1);
  assert.notStrictEqual(win._windowFrameSprite.bitmap, frame1);
  assert.notStrictEqual(win._windowCursorSprite.bitmap, cursor1);
  assert.strictEqual(back1.__canvas, null);
  assert.strictEqual(frame1.__canvas, null);
  assert.strictEqual(cursor1.__canvas, null);
  assert.strictEqual(back1.__baseTexture, null);
}

testGenericIme();
testOverlayDom();
testMvMenuBackupAndToggles();
testPostProcAndCompat();
testMz30FpsTimeThrottle();
testMapEventsCache();
testEventDepIndex();
testMzVisualThrottle();
testPluginCommonBaseCache();
testMapLightAndSortCache();
testSelfSwitchAndClampOpt();
testSoRMiniMapAndApngFast();
testMogPartyHudFix();
testAdvancedBloomAndAlphaFilterSkip();
testSingleTickDecisionNoDrift();
testNoJsonExSavePollutionAndLegacyCleanup();
testSpikeCapturer();
function testMvMessageFastTextBatching() {
  const reqCode = fs.readFileSync(path.join(REPO, 'patches/src/handheld-mv/50-reqimg-render.js'), 'utf8');

  function makeEnv(overrideKind) {
    const drawCalls = [];
    const escCalls = [];
    const newlineCalls = [];
    const newpageCalls = [];
    let pncCalls = 0;

    function Window_Base() {
      this.contents = {
        drawText(text, x, y, maxWidth, height) {
          drawCalls.push({ text, x, y, maxWidth, height });
        },
      };
    }
    Window_Base.prototype.textWidth = function (s) {
      return s.length * 10;
    };
    Window_Base.prototype.processCharacter = function (textState) {
      switch (textState.text[textState.index]) {
        case '\n':
          this.processNewLine(textState);
          break;
        case '\f':
          this.processNewPage(textState);
          break;
        case '\x1b':
          this.processEscapeCharacter(this.obtainEscapeCode(textState), textState);
          break;
        default:
          this.processNormalCharacter(textState);
          break;
      }
    };
    Window_Base.prototype.processNormalCharacter = function (textState) {
      var c = textState.text[textState.index++];
      var w = this.textWidth(c);
      this.contents.drawText(c, textState.x, textState.y, w * 2, textState.height);
      textState.x += w;
    };
    Window_Base.prototype.obtainEscapeCode = function (textState) {
      textState.index++;
      const rest = textState.text.slice(textState.index);
      const m = /^[A-Z]+/i.exec(rest);
      if (m) {
        textState.index += m[0].length;
        return m[0].toUpperCase();
      }
      return '';
    };
    Window_Base.prototype.processEscapeCharacter = function (code, textState) {
      escCalls.push(code);
      if (/^\[\d+\]/.test(textState.text.slice(textState.index))) {
        const m = /^\[\d+\]/.exec(textState.text.slice(textState.index));
        textState.index += m[0].length;
      }
    };
    Window_Base.prototype.processNewLine = function (textState) {
      textState.index++;
      textState.x = textState.left;
      textState.y += textState.height;
      newlineCalls.push(textState.y);
    };
    Window_Base.prototype.processNewPage = function (textState) {
      textState.index++;
      textState.x = textState.left;
      textState.y = 0;
      newpageCalls.push(true);
    };

    function Window_Message() {
      Window_Base.call(this);
      this._showFast = false;
      this._lineShowFast = false;
      this.pause = false;
      this._waitCount = 0;
      this._textState = null;
    }
    Window_Message.prototype = Object.create(Window_Base.prototype);
    Window_Message.prototype.constructor = Window_Message;
    Window_Message.prototype.isEndOfText = function (textState) {
      return textState.index >= textState.text.length;
    };
    Window_Message.prototype.needsNewPage = function () { return false; };
    Window_Message.prototype.updateShowFast = function () {};
    Window_Message.prototype.onEndOfText = function () { this._textState = null; };
    Window_Message.prototype.updateMessage = function () {
      if (this._textState) {
        while (!this.isEndOfText(this._textState)) {
          if (this.needsNewPage(this._textState)) this.newPage(this._textState);
          this.updateShowFast();
          this.processCharacter(this._textState);
          if (!this._showFast && !this._lineShowFast) break;
          if (this.pause || this._waitCount > 0) break;
        }
        if (this.isEndOfText(this._textState)) this.onEndOfText();
        return true;
      }
      return false;
    };

    if (overrideKind === 'base') {
      Window_Base.prototype.processNormalCharacter = function (textState) {
        pncCalls++;
        var c = textState.text[textState.index++];
        var w = this.textWidth(c);
        this.contents.drawText(c, textState.x, textState.y, w * 2, textState.height);
        textState.x += w;
      };
    } else if (overrideKind === 'message') {
      Window_Message.prototype.processNormalCharacter = function (textState) {
        pncCalls++;
        var c = textState.text[textState.index++];
        var w = this.textWidth(c);
        this.contents.drawText(c, textState.x, textState.y, w * 2, textState.height);
        textState.x += w;
      };
    }

    const ctx = {
      window: null,
      process: { env: {} },
      Window_Base,
      Window_Message,
    };
    ctx.window = ctx;
    vm.runInNewContext('(function(){\n' + reqCode + '\n})();', ctx);
    return { ctx, Window_Base, Window_Message, drawCalls, escCalls, newlineCalls, newpageCalls, getPncCalls: () => pncCalls };
  }

  // 1. _showFast batches runs of >= 2 chars and stops cleanly at < 0x20 controls
  {
    const env = makeEnv(null);
    assert.strictEqual(env.Window_Message.prototype.processCharacter._pmzMsgBatch, true);
    const wm = new env.Window_Message();
    wm._showFast = true;
    const ts = { text: 'Hello\x1bC[1]World!\nAB\rC\fZ', index: 0, x: 0, y: 0, left: 0, height: 36 };
    wm._textState = ts;
    wm.updateMessage();
    assert.strictEqual(wm._textState, null);
    assert.strictEqual(ts.index, ts.text.length);
    assert.deepStrictEqual(env.escCalls, ['C']);
    assert.deepStrictEqual(env.newlineCalls, [36]);
    assert.deepStrictEqual(env.newpageCalls, [true]);
    assert.deepStrictEqual(
      env.drawCalls.map((d) => [d.text, d.x, d.y, d.maxWidth]),
      [
        ['Hello', 0, 0, 100],
        ['World!', 50, 0, 120],
        ['AB', 0, 36, 40],
        ['\r', 20, 36, 20],
        ['C', 30, 36, 20],
        ['Z', 0, 0, 20],
      ]
    );
    assert.strictEqual(ts.x, 10);
  }

  // 2. _lineShowFast works; non-fast falls back to 1 char per drawText
  {
    const env = makeEnv(null);
    const wm = new env.Window_Message();
    wm._lineShowFast = true;
    wm._textState = { text: 'Fast', index: 0, x: 4, y: 8, left: 4, height: 36 };
    wm.updateMessage();
    assert.deepStrictEqual(env.drawCalls, [{ text: 'Fast', x: 4, y: 8, maxWidth: 80, height: 36 }]);

    env.drawCalls.length = 0;
    const wmSlow = new env.Window_Message();
    const tsSlow = { text: 'Abc', index: 0, x: 0, y: 0, left: 0, height: 36 };
    wmSlow._textState = tsSlow;
    wmSlow.updateMessage();
    assert.strictEqual(env.drawCalls.length, 1);
    assert.strictEqual(env.drawCalls[0].text, 'A');
    assert.strictEqual(tsSlow.index, 1);
  }

  // 3. Third-party overrides on Window_Base or Window_Message disable batching cleanly
  for (const kind of ['base', 'message']) {
    const env = makeEnv(kind);
    assert.notStrictEqual(env.Window_Message.prototype.processCharacter._pmzMsgBatch, true);
    const wm = new env.Window_Message();
    wm._showFast = true;
    wm._textState = { text: 'ABCD', index: 0, x: 0, y: 0, left: 0, height: 36 };
    wm.updateMessage();
    assert.strictEqual(env.drawCalls.length, 4);
    assert.strictEqual(env.getPncCalls(), 4);
  }

  // 4. Runtime override after patch install falls back cleanly
  {
    const env = makeEnv(null);
    let lateCalls = 0;
    env.Window_Base.prototype.processNormalCharacter = function (textState) {
      lateCalls++;
      const c = textState.text[textState.index++];
      const w = this.textWidth(c);
      this.contents.drawText(c, textState.x, textState.y, w * 2, textState.height);
      textState.x += w;
    };
    const wm = new env.Window_Message();
    wm._showFast = true;
    wm._textState = { text: 'XYZ', index: 0, x: 0, y: 0, left: 0, height: 36 };
    wm.updateMessage();
    assert.strictEqual(env.drawCalls.length, 3);
    assert.strictEqual(lateCalls, 3);
  }
}

function testMvStorageManagerBackupCopy() {
  const reqCode = fs.readFileSync(path.join(REPO, 'patches/src/handheld-mv/50-reqimg-render.js'), 'utf8');
  const os = require('os');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-bak-'));
  try {
    const saveDir = path.join(tmpDir, 'save');
    fs.mkdirSync(saveDir, { recursive: true });

    let decompressCalls = 0;
    let compressCalls = 0;
    let fallbackCalls = 0;
    let localMode = true;

    const StorageManager = {
      isLocalMode() { return localMode; },
      localFileDirectoryPath() { return saveDir; },
      localFilePath(id) { return path.join(saveDir, id === 0 ? 'config.rpgsave' : 'file' + id + '.rpgsave'); },
      exists(id) { return localMode ? fs.existsSync(this.localFilePath(id)) : true; },
      backup(id) { fallbackCalls++; },
    };

    const ctx = {
      window: null,
      process: { env: {} },
      require,
      LZString: {
        decompressFromBase64() { decompressCalls++; return '{}'; },
        compressToBase64() { compressCalls++; return 'e30='; },
      },
      StorageManager,
    };
    ctx.window = ctx;
    vm.runInNewContext('(function(){\n' + reqCode + '\n})();', ctx);
    assert.strictEqual(StorageManager.backup._pmzCopy, true);

    // 1. Existing local save copies byte-identically without touching LZString
    const srcPath = StorageManager.localFilePath(1);
    const dstPath = srcPath + '.bak';
    const payload = Buffer.from('N4IgZg9hIFwgLgSwHYEMBOAXATgQwHYA0IAzsQBYAOA9gM6UDKAdgJYgAOIANsgExA==\n');
    fs.writeFileSync(srcPath, payload);
    StorageManager.backup(1);
    assert.strictEqual(decompressCalls, 0);
    assert.strictEqual(compressCalls, 0);
    assert.strictEqual(fallbackCalls, 0);
    assert.strictEqual(Buffer.compare(fs.readFileSync(dstPath), payload), 0);

    // 2. Missing source file does nothing and does not throw
    StorageManager.backup(2);
    assert.strictEqual(fs.existsSync(StorageManager.localFilePath(2) + '.bak'), false);
    assert.strictEqual(fallbackCalls, 0);

    // 3. Non-local (web storage) delegates to original backup
    localMode = false;
    StorageManager.backup(1);
    assert.strictEqual(fallbackCalls, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function testMvTextureGcMaxIdleOverride() {
  const gcCode = fs.readFileSync(path.join(REPO, 'patches/src/handheld-mv/30-windows-gc.js'), 'utf8');

  // 1. Existing _renderer.textureGC (maxIdle=1) fixed at load time, and late _createRenderer fixed too
  {
    const Graphics = {
      _renderer: { textureGC: { maxIdle: 1, checkCountMax: 600 } },
      _createRenderer() {
        this._renderer = { textureGC: { maxIdle: 1, checkCountMax: 600 } };
      },
    };
    const PIXI = { settings: { GC_MAX_IDLE: 3600, GC_MAX_CHECK_COUNT: 600 } };
    const ctx = {
      window: null,
      process: { env: {} },
      Graphics,
      PIXI,
    };
    ctx.window = ctx;
    vm.runInNewContext('(function(){\n' + gcCode + '\n})();', ctx);

    assert.strictEqual(PIXI.settings.GC_MAX_IDLE, 900);
    assert.strictEqual(PIXI.settings.GC_MAX_CHECK_COUNT, 300);
    assert.strictEqual(Graphics._renderer.textureGC.maxIdle, 900);
    assert.strictEqual(Graphics._renderer.textureGC.checkCountMax, 300);

    // Simulate MV 1.6 Graphics._createRenderer resetting maxIdle back to 1 on renderer creation
    Graphics._createRenderer();
    assert.strictEqual(Graphics._createRenderer._pmzTexGc, true);
    assert.strictEqual(Graphics._renderer.textureGC.maxIdle, 900);
    assert.strictEqual(Graphics._renderer.textureGC.checkCountMax, 300);
  }

  // 2. POCKETMZ_TEX_GC_IDLE env override respected in both paths
  {
    const Graphics = {
      _renderer: null,
      _createRenderer() {
        this._renderer = { textureGC: { maxIdle: 1, checkCountMax: 600 } };
      },
    };
    const PIXI = { settings: { GC_MAX_IDLE: 3600, GC_MAX_CHECK_COUNT: 600 } };
    const ctx = {
      window: null,
      process: { env: { POCKETMZ_TEX_GC_IDLE: '600' } },
      Graphics,
      PIXI,
    };
    ctx.window = ctx;
    vm.runInNewContext('(function(){\n' + gcCode + '\n})();', ctx);
    assert.strictEqual(PIXI.settings.GC_MAX_IDLE, 600);
    Graphics._createRenderer();
    assert.strictEqual(Graphics._renderer.textureGC.maxIdle, 600);
    assert.strictEqual(Graphics._renderer.textureGC.checkCountMax, 300);
  }
}

function testMzPluginFixesLlVariableTmNamePopAndDText() {
  const hdr = fs.readFileSync(path.join(REPO, 'patches/src/fixes/00-header.js'), 'utf8');
  const llCode = fs.readFileSync(path.join(REPO, 'patches/src/fixes/11-ll-variable-window.js'), 'utf8');
  const npCode = fs.readFileSync(path.join(REPO, 'patches/src/fixes/12-tm-name-pop.js'), 'utf8');
  const dtCode = fs.readFileSync(path.join(REPO, 'patches/src/fixes/15-dtext-picture.js'), 'utf8');
  const ftr = fs.readFileSync(path.join(REPO, 'patches/src/fixes/99-footer.js'), 'utf8');

  // 1. LL_VariableWindow on MZ: Rectangle height shrink + dirty-checked update()->refresh()
  {
    let initRect = null;
    let clearCalls = 0;
    let drawCalls = 0;
    let refreshExecs = 0;
    let baseUpdateCalls = 0;

    function Rectangle(x, y, w, h) {
      this.x = x; this.y = y; this.width = w; this.height = h;
    }
    function Window_Base(rect) {
      initRect = rect;
      this.x = rect.x;
      this.y = rect.y;
      this.width = rect.width;
      this.height = rect.height;
      this.visible = true;
      this.contents = {
        clear() { clearCalls++; },
      };
    }
    Window_Base.prototype.fittingHeight = function (lines) { return lines * 36 + 8; };
    Window_Base.prototype.update = function () { baseUpdateCalls++; };
    Window_Base.prototype.itemPadding = function () { return 8; };
    Window_Base.prototype.changeTextColor = function () {};
    Window_Base.prototype.resetTextColor = function () {};
    Window_Base.prototype.systemColor = function () { return '#88ccff'; };
    Window_Base.prototype.drawText = function () { drawCalls++; };

    function Window_ExVariableWindow() {
      const rect = new Rectangle(0, 0, ctx.Graphics.boxWidth, ctx.Graphics.boxHeight);
      Window_Base.prototype.initialize.call(this, rect);
      this.width = 0;
      this.height = 0;
      this._windowId = 1;
    }
    Window_ExVariableWindow.prototype = Object.create(Window_Base.prototype);
    Window_ExVariableWindow.prototype.constructor = Window_ExVariableWindow;
    Window_Base.prototype.initialize = Window_Base;
    Window_ExVariableWindow.prototype.update = function () {
      Window_Base.prototype.update.call(this);
      this.refresh();
    };
    Window_ExVariableWindow.prototype.windowWidth = function () {
      return ctx.$gameSystem._LL_VariableWindow[this._windowId].width;
    };
    Window_ExVariableWindow.prototype.labelWidth = function () {
      return Math.floor(this.windowWidth() * 0.6);
    };
    Window_ExVariableWindow.prototype.windowHeight = function () { return this.fittingHeight(1); };
    Window_ExVariableWindow.prototype.getVariableId = function () {
      return ctx.$gameSystem._LL_VariableWindow[this._windowId].variableId;
    };
    Window_ExVariableWindow.prototype.getX = function () {
      return ctx.$gameSystem._LL_VariableWindow[this._windowId].x;
    };
    Window_ExVariableWindow.prototype.getY = function () {
      return ctx.$gameSystem._LL_VariableWindow[this._windowId].y;
    };
    Window_ExVariableWindow.prototype.refresh = function () {
      refreshExecs++;
      if (this.getVariableId()) {
        this.width = this.windowWidth();
        this.height = this.windowHeight();
        this.x = Number(this.getX() || 0);
        this.y = Number(this.getY() || 0);
        this.contents.clear();
        this.drawText(ctx.$dataSystem.variables[this.getVariableId()], 8, 0, this.labelWidth());
        this.drawText(ctx.$gameVariables.value(this.getVariableId()), this.labelWidth() + 8, 0, 100);
      } else {
        this.width = 0;
        this.height = 0;
      }
    };

    const vars = { 1: 100 };
    const ctx = {
      window: null,
      process: { env: {} },
      Utils: { RPGMAKER_NAME: 'MZ' },
      $plugins: [{ name: 'LL_VariableWindow', status: true }],
      Graphics: { boxWidth: 816, boxHeight: 624 },
      Rectangle,
      Window_Base,
      $dataSystem: { variables: ['', 'Gold'] },
      $gameVariables: { value: (id) => vars[id] || 0, setValue: (id, v) => { vars[id] = v; } },
      $gameSystem: { _LL_VariableWindow: { 1: { variableId: 1, x: '408', y: '60', width: 400 } } },
    };
    ctx.window = ctx;
    vm.runInNewContext(hdr + '\n' + llCode + '\n' + ftr, ctx);

    const win = new Window_ExVariableWindow();
    assert.strictEqual(initRect.height, 44, 'MZ Rectangle height must shrink from 624 to fittingHeight(1)');

    // 10 frames without change -> refresh runs once
    for (let i = 0; i < 10; i++) win.update();
    assert.strictEqual(baseUpdateCalls, 10);
    assert.strictEqual(refreshExecs, 1);
    assert.strictEqual(clearCalls, 1);
    assert.strictEqual(drawCalls, 2);

    // Variable value changes -> refreshes once, then skips steady frames
    vars[1] = 250;
    for (let i = 0; i < 5; i++) win.update();
    assert.strictEqual(refreshExecs, 2);
    assert.strictEqual(clearCalls, 2);
    assert.strictEqual(drawCalls, 4);

    // Visibility / geometry changes trigger refresh; hiding resets when variable cleared
    win.visible = false;
    win.update();
    win.update();
    assert.strictEqual(refreshExecs, 3);

    // Explicit direct refresh() outside update() always runs
    win.refresh();
    assert.strictEqual(refreshExecs, 4);

    // Config cleared (hideWindow) -> refreshes once and shrinks to 0x0, steady afterward
    ctx.$gameSystem._LL_VariableWindow[1] = { variableId: null, x: 0, y: 0, width: 0 };
    win.visible = true;
    for (let i = 0; i < 5; i++) win.update();
    assert.strictEqual(refreshExecs, 5);
    assert.strictEqual(win.width, 0);
    assert.strictEqual(win.height, 0);
  }

  // 2. TMNamePop on MZ: per-map Bitmap cache + Bitmap.destroy() + _gkdOff skip
  {
    let npDestroyed = 0;
    let npRefreshCalls = 0;
    let curMapId = 109;

    class Bitmap {
      constructor(w, h) {
        this.width = w;
        this.height = h;
        this._canvas = { width: w, height: h };
        this.destroyed = false;
      }
      destroy() {
        this.destroyed = true;
        npDestroyed++;
      }
    }
    function Sprite_NamePop() {
      this.bitmap = new Bitmap(160, 24);
      this.x = 0;
      this.y = 0;
    }
    Sprite_NamePop.prototype.refresh = function (text) {
      npRefreshCalls++;
      this._drawn = text;
    };
    function Sprite_Character(name) {
      this._character = {
        _namePop: name,
        _req: true,
        _namePopX: 0,
        _namePopY: 0,
        isNamePopRequested() { return this._req; },
        onChangeNamePop() { this._req = false; },
        namePopOutlineColor() { return 'rgba(0,0,0,0.5)'; },
      };
      this._namePop = null;
      this._namePopSprite = null;
    }
    Sprite_Character.prototype.addChild = function () {};
    Sprite_Character.prototype.removeChild = function () {};
    Sprite_Character.prototype.namePopShiftX = function () { return 0; };
    Sprite_Character.prototype.namePopShiftY = function () { return -48; };
    Sprite_Character.prototype.updateNamePop = function () {
      if (this._character.isNamePopRequested() || this._namePop !== this._character._namePop) {
        this._character.onChangeNamePop();
        this._namePop = this._character._namePop;
        if (this._namePop) {
          if (!this._namePopSprite) {
            this._namePopSprite = new Sprite_NamePop();
            this.addChild(this._namePopSprite);
          }
          this._namePopSprite.refresh(this._namePop, this._character.namePopOutlineColor());
        }
      }
    };
    function Scene_Title() {}
    Scene_Title.prototype.create = function () {};

    const ctx = {
      window: null,
      process: { env: {} },
      Utils: { RPGMAKER_NAME: 'MZ' },
      $plugins: [{ name: 'TMNamePop', status: true }],
      TMPlugin: { NamePop: { Width: 160, FontSize: 20, OutlineWidth: 4 } },
      $gameMap: { mapId: () => curMapId },
      Bitmap,
      Sprite_Character,
      Scene_Title,
    };
    ctx.window = ctx;
    vm.runInNewContext(hdr + '\n' + npCode + '\n' + ftr, ctx);

    const a = new Sprite_Character('Guard');
    const b = new Sprite_Character('Guard');
    const b2 = new Sprite_Character('Guard');
    a.updateNamePop();   // lazily patches Sprite_NamePop.prototype.refresh
    b.updateNamePop();   // populates npCache
    b2.updateNamePop();  // cache hit
    assert.strictEqual(npRefreshCalls, 2, 'identical MZ TMNamePop text shares cached Bitmap');
    assert.strictEqual(b._namePopSprite.bitmap, b2._namePopSprite.bitmap);

    const off = new Sprite_Character('FarNpc');
    off._gkdOff = true;
    off.updateNamePop();
    assert.strictEqual(off._namePopSprite, null, 'off-screen character skips NamePop update');

    // Switching map destroys previous map cache via MZ Bitmap.destroy()
    curMapId = 118;
    const c = new Sprite_Character('Villager');
    c.updateNamePop();
    assert.strictEqual(npDestroyed, 1);
    assert.strictEqual(npRefreshCalls, 3);
  }

  // 3. DTextPicture on MZ: updateDText + getDText() cache key + width/height vars + makeFrameWindow
  {
    let dynBuilds = 0;
    let bmpDestroys = 0;
    let frameWinCreated = 0;
    const gVars = { 1: 42, 5: 0, 6: 0 };

    class Bitmap {
      constructor(w, h) {
        this.width = w;
        this.height = h;
        this._canvas = { width: w, height: h };
      }
      destroy() {
        bmpDestroys++;
        this._canvas.width = 0;
      }
    }
    function Game_Picture() {
      this._name = '';
      this.dTextInfo = null;
      this._dTextValue = null;
      this._scaleX = 100;
      this._scaleY = 100;
    }
    Game_Picture.prototype.show = function (name) {
      this._name = name || 'ts';
      if (this.dTextInfo) this.updateDText();
    };
    Game_Picture.prototype.updateDText = function () {
      const text = String(this.dTextInfo.value).replace(/\\V\[(\d+)\]/gi, (_, id) => String(gVars[id] || 0));
      if (text !== this._dTextValue) this._name = String(Date.now());
      this._dTextValue = text;
    };
    Game_Picture.prototype.getDText = function () { return this._dTextValue; };
    Game_Picture.prototype.scaleX = function () { return this._scaleX; };
    Game_Picture.prototype.scaleY = function () { return this._scaleY; };

    function Sprite_Picture(pic) {
      this._pic = pic;
      this.dTextInfo = pic.dTextInfo;
      this.bitmap = null;
      this._tone = null;
      this._frameWindow = null;
    }
    Sprite_Picture.prototype.picture = function () { return this._pic; };
    Sprite_Picture.prototype.setColorTone = function (t) { this._tone = t; };
    Sprite_Picture.prototype.removeFrameWindow = function () { this._frameWindow = null; };
    Sprite_Picture.prototype.makeFrameWindow = function (w, h) {
      frameWinCreated++;
      this._frameWindow = { w, h };
    };
    Sprite_Picture.prototype.makeDynamicBitmap = function () {
      dynBuilds++;
      const txt = this.picture().getDText();
      this.bitmap = new Bitmap(txt.length * 10 + 20, 36);
      gVars[5] = this.bitmap.width;
      gVars[6] = this.bitmap.height;
      if (this.dTextInfo.windowFrame) {
        this.makeFrameWindow(this.bitmap.width, this.bitmap.height);
      }
    };
    function Scene_Base() {}
    Scene_Base.prototype.terminate = function () {};

    const ctx = {
      window: null,
      process: { env: {} },
      Utils: { RPGMAKER_NAME: 'MZ' },
      $plugins: [{ name: 'DTextPicture', status: true }],
      PluginManager: { parameters: () => ({ widthVariable: '5', heightVariable: '6' }) },
      $gameVariables: { value: (id) => gVars[id] || 0, setValue: (id, v) => { gVars[id] = v; } },
      SceneManager: { _scene: { _spriteset: { _pictureContainer: { children: [] } } } },
      Game_Picture,
      Sprite_Picture,
      Scene_Base,
    };
    ctx.window = ctx;
    vm.runInNewContext(hdr + '\n' + dtCode + '\n' + ftr, ctx);

    const p1 = new Game_Picture();
    p1.dTextInfo = { value: 'HP:\\V[1]', size: 24, windowFrame: true };
    p1.show('');
    const name1 = p1._name;
    assert.ok(name1.startsWith('pmz_dt:HP:42'), 'MZ show() sets deterministic key with expanded text');

    const sp1 = new Sprite_Picture(p1);
    sp1.makeDynamicBitmap();
    assert.strictEqual(dynBuilds, 1);
    assert.strictEqual(gVars[5], 70);
    assert.strictEqual(gVars[6], 36);
    assert.deepStrictEqual(sp1._frameWindow, { w: 70, h: 36 });

    // Second picture with identical rendered value hits cache, sets width/height vars, rebuilds frameWindow
    gVars[5] = 0; gVars[6] = 0;
    const p2 = new Game_Picture();
    p2.dTextInfo = { value: 'HP:\\V[1]', size: 24, windowFrame: true };
    p2.show('');
    assert.strictEqual(p2._name, name1);
    const sp2 = new Sprite_Picture(p2);
    sp2.makeDynamicBitmap();
    assert.strictEqual(dynBuilds, 1, 'MZ DTextPicture cache hit skips rebuild');
    assert.strictEqual(sp2.bitmap, sp1.bitmap);
    assert.strictEqual(gVars[5], 70);
    assert.strictEqual(gVars[6], 36);
    assert.strictEqual(frameWinCreated, 2);

    // Variable changes -> updateDText() changes key -> cache miss & fresh build
    gVars[1] = 1000;
    p2.updateDText();
    assert.ok(p2._name.startsWith('pmz_dt:HP:1000'));
    sp2.makeDynamicBitmap();
    assert.strictEqual(dynBuilds, 2);

    // Scene_Base.terminate destroys cached bitmaps
    new Scene_Base().terminate();
    assert.strictEqual(bmpDestroys, 2);
  }
}

function testMzNuunPassiveSkillCache() {
  const hdr = fs.readFileSync(path.join(REPO, 'patches/src/fixes/00-header.js'), 'utf8');
  const pasCode = fs.readFileSync(path.join(REPO, 'patches/src/fixes/09-passive-skill.js'), 'utf8');
  const ftr = fs.readFileSync(path.join(REPO, 'patches/src/fixes/99-footer.js'), 'utf8');

  function makeEnv(condBaseEnabled) {
    let skillsCalls = 0;
    let condCalls = 0;
    let origGetSkillCalls = 0;
    let origGetObjCalls = 0;
    const vars = { 10: 5, 20: 99 };
    const sws = { 3: false, 4: false };
    let vehicle = 0;

    const condList = [
      { ParamConditions: 'HP', DwLimit: 50, UpLimit: 100 },     // 1: HP >= 50%
      { ParamConditions: 'MP', DwLimit: 50, UpLimit: 100 },     // 2: MP >= 50%
      { ParamConditions: 'TP', DwLimit: 30, UpLimit: 100 },     // 3: TP >= 30%
      { ParamConditions: 'State', StateId: 7 },                 // 4: State 7 active
      { ParamConditions: 'Buff', BuffType: 2 },                 // 5: Buff[2] > 0
      { ParamConditions: 'Equip', EquipWeapon: 2, EquipArmor: 0 }, // 6: WeaponType 2 equipped
      { ParamConditions: 'Turn', DwLimit: 2, UpLimit: 10 },     // 7: Turn 2..10
      { ParamConditions: 'GVal', VariableId: 10, DwLimit: 10, UpLimit: 20 }, // 8: Var 10 in 10..20
      { ParamConditions: 'GSwc', SwitchId: 3 },                 // 9: Switch 3 ON
      { ParamConditions: 'Vehicle', Vehicle: ['ship'] },        // 10: Ship
    ];

    const dataSkills = [
      null,
      { id: 1, meta: { PassiveSkill: '1' } },                         // static +20 atk
      { id: 2, meta: { PassiveSkill: '2', PassiveConditions: '1' } }, // HP>=50% +100 atk
      { id: 3, meta: { PassiveSkill: '3', PassiveConditions: '2,3,4,5,6,7,8,9' } }, // multi-cond +500 atk
      { id: 4, meta: { PassiveSkill: '4', PassiveConditions: '10' } }, // Vehicle ship +50 mat
    ];
    const dataWeapons = [
      null,
      { id: 1, name: 'PW1', wtypeId: 1, params: [0, 0, 20, 0, 0, 0, 0, 0], traits: [{ code: 22 }] },
      { id: 2, name: 'PW2', wtypeId: 2, params: [0, 0, 100, 0, 0, 0, 0, 0], traits: [{ code: 23 }] },
      { id: 3, name: 'PW3', wtypeId: 1, params: [0, 0, 500, 0, 0, 0, 0, 0], traits: [{ code: 24 }] },
      { id: 4, name: 'PW4', wtypeId: 1, params: [0, 0, 0, 0, 50, 0, 0, 0], traits: [{ code: 25 }] },
      { id: 5, name: 'EqBow', wtypeId: 2, params: [0, 0, 5, 0, 0, 0, 0, 0], traits: [] },
    ];

    function Game_Battler() {}
    Game_Battler.prototype.refresh = function () {
      this._pmhp = null;
      this._pmmp = null;
    };
    Game_Battler.prototype.traitObjects = function () {
      return [{ id: 'battlerBase' }];
    };
    Game_Battler.prototype.paramPlus = function () { return 0; };

    function Game_Actor(skillsInit) {
      this._actorId = 1;
      this._classId = 1;
      this._skills = skillsInit.slice();
      this._states = [];
      this._buffs = [0, 0, 0, 0, 0, 0, 0, 0];
      this._equips = [{ _dataClass: 'weapon', _itemId: 0 }];
      this._turn = 1;
      this.hp = 100;
      this.mp = 100;
      this.tp = 50;
      this._pmhp = null;
      this._pmmp = null;
      this._passiveCalc = false;
    }
    Game_Actor.prototype = Object.create(Game_Battler.prototype);
    Game_Actor.prototype.constructor = Game_Actor;
    Game_Actor.prototype.addedSkills = function () {
      this.traitObjects();
      return [];
    };
    Game_Actor.prototype.skills = function () {
      skillsCalls++;
      const list = [];
      for (const id of this._skills.concat(this.addedSkills())) {
        if ($dataSkills[id] && !list.includes($dataSkills[id])) list.push($dataSkills[id]);
      }
      return list;
    };
    Game_Actor.prototype.equips = function () {
      return this._equips.map((e) => (e._itemId > 0 ? dataWeapons[e._itemId] : null));
    };
    Game_Actor.prototype.maxTp = function () { return 100; };
    Game_Actor.prototype.turnCount = function () { return this._turn; };
    Game_Actor.prototype.paramBase = function (p) { return p === 0 ? 100 : (p === 1 ? 80 : 10); };
    Object.defineProperty(Game_Actor.prototype, 'mhp', {
      get() { return this.paramBase(0) + this.paramPlus(0) + this.traitObjects().length * 0; },
    });
    Object.defineProperty(Game_Actor.prototype, 'mmp', {
      get() { return this.paramBase(1) + this.paramPlus(1) + this.traitObjects().length * 0; },
    });
    Game_Actor.prototype.isPassiveSkill = function (sk) { return !!sk.meta.PassiveSkill; };
    Game_Actor.prototype.getPassiveSkillId = function (sk) { return Number(sk.meta.PassiveSkill || 0); };
    Game_Actor.prototype.getPassiveSkillWeapon = function (sk) { return this.getPassiveSkillId(sk); };
    Game_Actor.prototype.getPassiveConditions = function (sk) {
      return sk.meta.PassiveConditions ? sk.meta.PassiveConditions.split(',').map(Number) : [];
    };
    Game_Actor.prototype.getPassiveMode = function () { return 1; };
    Game_Actor.prototype.isEquippedWeaponType = function (wt) {
      return this.equips().some((e) => e && e.wtypeId === wt);
    };
    Game_Actor.prototype.isEquippedArmorType = function (at) {
      return this.equips().some((e) => e && e.atypeId === at);
    };
    Game_Actor.prototype.isVehicle = function (tp) {
      return tp === 'ship' ? vehicle === 2 : vehicle > 0;
    };
    Game_Actor.prototype.skillConditions = function (list) {
      switch (list.ParamConditions) {
        case 'HP':
          if (!this._pmhp) this._pmhp = this.mhp;
          return this.hp >= this._pmhp * list.DwLimit / 100 && this.hp <= this._pmhp * list.UpLimit / 100;
        case 'MP':
          if (!this._pmmp) this._pmmp = this.mmp;
          return this.mp >= this._pmmp * list.DwLimit / 100 && this.mp <= this._pmmp * list.UpLimit / 100;
        case 'TP':
          return this.tp >= this.maxTp() * list.DwLimit / 100 && this.tp <= this.maxTp() * list.UpLimit / 100;
        case 'State': return this._states.includes(list.StateId);
        case 'Buff': return this._buffs[list.BuffType] > 0;
        case 'Equip': return this.isEquippedWeaponType(list.EquipWeapon);
        case 'Turn': return this.turnCount() >= list.DwLimit && this.turnCount() <= list.UpLimit;
        case 'GVal': return vars[list.VariableId] >= list.DwLimit && vars[list.VariableId] <= list.UpLimit;
        case 'GSwc': return !!sws[list.SwitchId];
        case 'Vehicle': return this.isVehicle(list.Vehicle[0]);
      }
      return false;
    };
    Game_Actor.prototype.condPassiveSkill = function (sk) {
      condCalls++;
      if (ctx.Imported.NUUN_ConditionsBase && condBaseEnabled) return true;
      const cs = this.getPassiveConditions(sk);
      return cs.every((id) => this.skillConditions(condList[id - 1]));
    };
    Game_Actor.prototype.getPassiveSkill = function (paramId) {
      origGetSkillCalls++;
      let val = 0;
      if (!this._passiveCalc) {
        this._passiveCalc = true;
        this.skills().forEach((sk) => {
          if (this.isPassiveSkill(sk) && this.condPassiveSkill(sk)) {
            const wid = this.getPassiveSkillWeapon(sk);
            if (wid > 0) val += dataWeapons[wid].params[paramId] || 0;
          }
        });
        this._passiveCalc = false;
      }
      return val;
    };
    Game_Actor.prototype.getPassiveObject = function () {
      origGetObjCalls++;
      const out = [];
      if (!this._passiveCalc) {
        this._passiveCalc = true;
        this.skills().forEach((sk) => {
          if (this.isPassiveSkill(sk) && this.condPassiveSkill(sk)) {
            const wid = this.getPassiveSkillWeapon(sk);
            if (wid > 0) out.push(dataWeapons[wid]);
          }
        });
        this._passiveCalc = false;
      }
      return out;
    };
    Game_Actor.prototype.passiveParam = function (paramId) { return this.getPassiveSkill(paramId); };
    Game_Actor.prototype.passiveObject = function () { return this.getPassiveObject(); };
    Game_Actor.prototype.paramPlus = function (paramId) {
      let v = Game_Battler.prototype.paramPlus.call(this, paramId);
      for (const eq of this.equips()) if (eq) v += eq.params[paramId] || 0;
      return v + this.passiveParam(paramId);
    };
    Game_Actor.prototype.traitObjects = function () {
      const objs = Game_Battler.prototype.traitObjects.call(this);
      Array.prototype.push.apply(objs, this.passiveObject());
      return objs;
    };

    const $dataSkills = dataSkills;
    const ctx = {
      window: null,
      process: { env: {} },
      Utils: { RPGMAKER_NAME: 'MZ' },
      Imported: condBaseEnabled ? { NUUN_ConditionsBase: true } : {},
      $plugins: [{ name: 'NUUN_PassiveSkill', status: true }],
      PluginManager: {
        parameters: () => ({
          CondBasePassive: condBaseEnabled ? 'true' : 'false',
          PassiveSkillConditions: JSON.stringify(condList),
        }),
      },
      DataManager: { nuun_structureData: (raw) => JSON.parse(raw) },
      $dataSkills,
      $dataWeapons: dataWeapons,
      $gameVariables: { value: (id) => vars[id] || 0 },
      $gameSwitches: { value: (id) => !!sws[id] },
      $gamePlayer: {
        isInBoat: () => vehicle === 1,
        isInShip: () => vehicle === 2,
        isInAirship: () => vehicle === 3,
        isInVehicle: () => vehicle > 0,
      },
      Game_Battler,
      Game_Actor,
    };
    ctx.window = ctx;
    vm.runInNewContext(hdr + '\n' + pasCode + '\n' + ftr, ctx);

    return {
      ctx,
      Game_Actor,
      vars,
      sws,
      setVehicle: (v) => { vehicle = v; },
      counts: () => ({ skillsCalls, condCalls, origGetSkillCalls, origGetObjCalls }),
      resetCounts: () => { skillsCalls = 0; condCalls = 0; origGetSkillCalls = 0; origGetObjCalls = 0; },
    };
  }

  // 1. Pure static passives: paramPlus(0..7) & traitObjects() share single eval, zero repeat skills() calls
  {
    const env = makeEnv(false);
    const a = new env.Game_Actor([1]);
    assert.strictEqual(a.paramPlus(2), 20);
    assert.strictEqual(a.paramPlus(3), 0);
    const t1 = a.traitObjects();
    assert.strictEqual(t1.length, 2);
    assert.strictEqual(t1[1].id, 1);
    assert.strictEqual(env.counts().skillsCalls, 1, 'static evaluation must call skills() only once across paramPlus+traitObjects');
    assert.strictEqual(env.counts().condCalls, 0);

    // Mutating traitObjects() return array externally must NOT pollute cache
    t1.push({ id: 'polluted' });
    const t2 = a.traitObjects();
    assert.strictEqual(t2.length, 2);
    for (let i = 0; i < 20; i++) {
      assert.strictEqual(a.paramPlus(2), 20);
      assert.strictEqual(a.traitObjects().length, 2);
    }
    assert.strictEqual(env.counts().skillsCalls, 1, 'steady cache hits must not re-call skills()');

    // Adding a skill invalidates static layer immediately
    a._skills.push(4);
    env.setVehicle(2);
    assert.strictEqual(a.paramPlus(4), 50);
    assert.strictEqual(a.traitObjects().length, 3);
  }

  // 2. Dynamic conditions: HP/MP/TP/State/Buff/Equip/Turn/GVal/GSwc + _pmhp/_pmmp lazy reentrancy
  {
    const env = makeEnv(false);
    const a = new env.Game_Actor([1, 2, 3]);
    // Initially: HP=100 (_pmhp lazy=100 -> cond 1 true -> +100 atk), conds for skill 3 unmet (turn=1, state missing, etc.)
    assert.strictEqual(a.paramPlus(2), 120);
    assert.strictEqual(a._pmhp, 100, '_pmhp must be lazily initialized without infinite recursion');
    assert.strictEqual(a._pmmp, 80, '_pmmp must be lazily initialized without infinite recursion');
    assert.strictEqual(env.counts().origGetSkillCalls, 2, 'reentrant mhp+mmp inside HP/MP conds fall back safely without cache writes');
    assert.strictEqual(env.counts().origGetObjCalls, 3, 'reentrant traitObjects inside addedSkills+mhp+mmp fall back safely');
    assert.strictEqual(env.counts().skillsCalls, 1);

    // Repeated calls across params + traitObjects hit dynamic cache without calling condPassiveSkill again
    env.resetCounts();
    assert.strictEqual(a.paramPlus(2), 120);
    assert.strictEqual(a.traitObjects().length, 3);
    assert.strictEqual(env.counts().skillsCalls, 0);
    assert.strictEqual(env.counts().condCalls, 0);

    // Unreferenced variable change must NOT invalidate cache
    env.vars[20] = 777;
    assert.strictEqual(a.paramPlus(2), 120);
    assert.strictEqual(env.counts().condCalls, 0);

    // HP drops below 50% -> invalidates immediately -> +100 atk lost
    a.hp = 40;
    assert.strictEqual(a.paramPlus(2), 20);
    assert.strictEqual(env.counts().condCalls, 2);
    assert.strictEqual(env.counts().skillsCalls, 0, 'dynamic hit/miss still reuses static skill classification');

    // satisfy all 8 conditions of skill 3 one by one
    a.hp = 80;
    a.mp = 60;
    a.tp = 40;
    a._states.push(7);
    a._buffs[2] = 1;
    a._equips[0]._itemId = 5; // weapon type 2 (+5 atk)
    a._turn = 2;
    env.vars[10] = 15;
    env.sws[3] = true;
    // base eq(5) + sk1(20) + sk2(100) + sk3(500) = 625
    assert.strictEqual(a.paramPlus(2), 625);
    assert.strictEqual(a.traitObjects().length, 4);

    // Toggle each dynamic dimension and verify immediate invalidation
    env.sws[3] = false; assert.strictEqual(a.paramPlus(2), 125); env.sws[3] = true;
    assert.strictEqual(a.paramPlus(2), 625);
    env.vars[10] = 99; assert.strictEqual(a.paramPlus(2), 125); env.vars[10] = 15;
    assert.strictEqual(a.paramPlus(2), 625);
    a._turn = 11; assert.strictEqual(a.paramPlus(2), 125); a._turn = 2;
    assert.strictEqual(a.paramPlus(2), 625);
    a._buffs[2] = 0; assert.strictEqual(a.paramPlus(2), 125); a._buffs[2] = 1;
    assert.strictEqual(a.paramPlus(2), 625);
    a.tp = 10; assert.strictEqual(a.paramPlus(2), 125); a.tp = 40;
    assert.strictEqual(a.paramPlus(2), 625);
    a.mp = 10; assert.strictEqual(a.paramPlus(2), 125); a.mp = 60;
    assert.strictEqual(a.paramPlus(2), 625);

    // Game_Battler.refresh() clears _pmhp/_pmmp and next access lazily recomputes them
    a.refresh();
    assert.strictEqual(a._pmhp, null);
    assert.strictEqual(a._pmmp, null);
    assert.strictEqual(a.paramPlus(2), 625);
    assert.strictEqual(a._pmhp, 100);
    assert.strictEqual(a._pmmp, 80);
  }

  // 3. Imported.NUUN_ConditionsBase && CondBasePassive bypasses cache completely
  {
    const env = makeEnv(true);
    const a = new env.Game_Actor([1, 2]);
    assert.strictEqual(a.paramPlus(2), 120);
    assert.strictEqual(a.traitObjects().length, 3);
    assert.strictEqual(env.counts().origGetSkillCalls, 1);
    assert.strictEqual(env.counts().origGetObjCalls, 3);
    a.paramPlus(2);
    assert.strictEqual(env.counts().origGetSkillCalls, 2);
  }
}

function testMzFilterControllerAndIbsDirtyOpt() {
  const hdr = fs.readFileSync(path.join(REPO, 'patches/src/fixes/00-header.js'), 'utf8');
  const fcIbsCode = fs.readFileSync(path.join(REPO, 'patches/src/fixes/22-filtercontroller-ibs.js'), 'utf8');
  const ftr = fs.readFileSync(path.join(REPO, 'patches/src/fixes/99-footer.js'), 'utf8');

  // 1. FilterControllerMZ: Tilemap.Layer batch render restore + updateTKMfilters early exit
  {
    let nativeRenderCalls = 0;
    let containerRenderCalls = 0;
    let mapTkmCalls = 0;
    let battleTkmCalls = 0;

    function Layer() {
      this.visible = true;
      this.worldAlpha = 1;
      this.renderable = true;
      this.filters = null;
      this._mask = null;
      this.children = [];
    }
    Layer.prototype._render = function () { nativeRenderCalls++; };
    Layer.prototype.render = function () { containerRenderCalls++; };

    const Tilemap = { Layer };
    function Scene_Map() { this._TKMFilters = []; }
    Scene_Map.prototype.updateTKMfilters = function () { mapTkmCalls++; };
    function Scene_Battle() { this._TKMFilters = []; }
    Scene_Battle.prototype.updateTKMfilters = function () { battleTkmCalls++; };

    const ctx = {
      window: null,
      process: { env: {} },
      $plugins: [{ name: 'FilterControllerMZ', status: true }],
      $gameMap: { _filterConArr: [] },
      Tilemap,
      Scene_Map,
      Scene_Battle,
    };
    ctx.window = ctx;
    vm.runInNewContext(hdr + '\n' + fcIbsCode + '\n' + ftr, ctx);

    const layer = new Layer();
    // No filters -> uses native _render directly
    layer.render({});
    assert.strictEqual(nativeRenderCalls, 1);
    assert.strictEqual(containerRenderCalls, 0);

    // Empty filters array (left by removeTKMFilterFromTarget) -> uses native _render directly
    layer.filters = [];
    layer.render({});
    assert.strictEqual(nativeRenderCalls, 2);
    assert.strictEqual(containerRenderCalls, 0);

    // Invisible / zero alpha / non-renderable -> early return (no draw)
    layer.visible = false;
    layer.render({});
    layer.visible = true;
    layer.worldAlpha = 0;
    layer.render({});
    layer.worldAlpha = 1;
    layer.renderable = false;
    layer.render({});
    layer.renderable = true;
    assert.strictEqual(nativeRenderCalls, 2);
    assert.strictEqual(containerRenderCalls, 0);

    // Active filter / mask / children -> falls back to FilterControllerMZ Container.render
    layer.filters = [{ enabled: true }];
    layer.render({});
    assert.strictEqual(containerRenderCalls, 1);
    layer.filters = [];
    layer._mask = {};
    layer.render({});
    assert.strictEqual(containerRenderCalls, 2);
    layer._mask = null;
    layer.children = [{}];
    layer.render({});
    assert.strictEqual(containerRenderCalls, 3);
    assert.strictEqual(nativeRenderCalls, 2);

    // Empty updateTKMfilters skips cleanly on Scene_Map & Scene_Battle
    const sm = new Scene_Map();
    const sb = new Scene_Battle();
    sm.updateTKMfilters();
    sb.updateTKMfilters();
    assert.strictEqual(mapTkmCalls, 0);
    assert.strictEqual(battleTkmCalls, 0);

    // Non-empty _filterConArr or _TKMFilters runs original updateTKMfilters
    ctx.$gameMap._filterConArr.push({ id: 1 });
    sm.updateTKMfilters();
    assert.strictEqual(mapTkmCalls, 1);
    ctx.$gameMap._filterConArr.length = 0;
    sb._TKMFilters.push({ id: 2 });
    sb.updateTKMfilters();
    assert.strictEqual(battleTkmCalls, 1);
  }

  // 2. InterventionBattleSystem: closure-scoped Sprite_CmdGauge & Window_CmdHeader dirty checks
  {
    let gaugeRedrawCalls = 0;
    let hdrRefreshCalls = 0;

    function Scene_Battle() {}
    Scene_Battle.prototype.create = function () {};
    const BattleManager = { _cmdGauge: 0, _cmdActive: false };

    const ctx = {
      window: null,
      process: { env: {} },
      $plugins: [{ name: 'InterventionBattleSystem', status: true }],
      Scene_Battle,
      BattleManager,
    };
    ctx.window = ctx;

    // Simulate InterventionBattleSystem.js closure defining Sprite_CmdGauge & Window_CmdHeader
    vm.runInNewContext(`(() => {
      class Sprite_CmdGauge {
        constructor() { this.bitmap = { id: 'bmp1' }; this.visible = true; }
        update() { if (this.visible) this._redraw(); }
        _redraw() { gaugeRedrawCalls_inc(); }
      }
      class Window_CmdHeader {
        constructor() { this.contents = { id: 'cnt1' }; this.visible = true; }
        update() { if (this.visible) this.refresh(); }
        refresh() { hdrRefreshCalls_inc(); }
      }
      const _prevCreate = Scene_Battle.prototype.create;
      Scene_Battle.prototype.create = function() {
        _prevCreate.call(this);
        this._cmdGaugeSprite = new Sprite_CmdGauge();
        this._cmdHeader = new Window_CmdHeader();
      };
    })();`, Object.assign(ctx, {
      gaugeRedrawCalls_inc: () => { gaugeRedrawCalls++; },
      hdrRefreshCalls_inc: () => { hdrRefreshCalls++; },
    }));

    vm.runInNewContext(hdr + '\n' + fcIbsCode + '\n' + ftr, ctx);
    assert.strictEqual(ctx.Sprite_CmdGauge, undefined, 'classes remain closure-local');

    const sb = new Scene_Battle();
    sb.create();
    const gauge = sb._cmdGaugeSprite;
    const header = sb._cmdHeader;

    // 10 steady frames -> only 1 redraw each
    for (let i = 0; i < 10; i++) {
      gauge.update();
      header.update();
    }
    assert.strictEqual(gaugeRedrawCalls, 1);
    assert.strictEqual(hdrRefreshCalls, 1);

    // _cmdGauge changes -> both redraw once, then stay quiet
    BattleManager._cmdGauge = 50;
    for (let i = 0; i < 5; i++) {
      gauge.update();
      header.update();
    }
    assert.strictEqual(gaugeRedrawCalls, 2);
    assert.strictEqual(hdrRefreshCalls, 2);

    // _cmdActive flips -> Sprite_CmdGauge redraws once, Window_CmdHeader unchanged
    BattleManager._cmdActive = true;
    gauge.update();
    gauge.update();
    header.update();
    assert.strictEqual(gaugeRedrawCalls, 3);
    assert.strictEqual(hdrRefreshCalls, 2);

    // bitmap / contents replacement triggers immediate redraw
    gauge.bitmap = { id: 'bmp2' };
    header.contents = { id: 'cnt2' };
    gauge.update();
    header.update();
    assert.strictEqual(gaugeRedrawCalls, 4);
    assert.strictEqual(hdrRefreshCalls, 3);

    // Explicit external header.refresh() (like _afterCmdApply) always runs
    header.refresh();
    assert.strictEqual(hdrRefreshCalls, 4);
    header.update(); // immediately following update skips redundant redraw
    assert.strictEqual(hdrRefreshCalls, 4);
  }
}

function testMzMapLightLosslessOptAndGradCache() {
  const hdr = fs.readFileSync(path.join(REPO, 'patches/src/fixes/00-header.js'), 'utf8');
  const mlCode = fs.readFileSync(path.join(REPO, 'patches/src/fixes/18-maplight-sort-cache.js'), 'utf8');
  const ftr = fs.readFileSync(path.join(REPO, 'patches/src/fixes/99-footer.js'), 'utf8');

  function makeEnv(opts = {}) {
    let darkPaintCount = 0;
    let addClearCount = 0;
    let normalLightOrigCalls = 0;
    let createCanvasCount = 0;
    let mapLightsSortCalls = 0;
    const createdCanvases = [];

    function BaseTexture(src) {
      this.src = src || null;
      this.width = src ? src.width || 1 : 1;
      this.height = src ? src.height || 1 : 1;
      this.updateCalls = 0;
    }
    BaseTexture.prototype.update = function () { this.updateCalls++; };
    BaseTexture.from = function (src) { return new BaseTexture(src); };

    function Texture(bt) {
      this.baseTexture = bt;
      this.width = bt ? bt.width || 1 : 1;
      this.height = bt ? bt.height || 1 : 1;
    }

    function Bitmap(w, h) {
      this.width = w;
      this.height = h;
      this._baseTexture = new BaseTexture({ width: w, height: h });
      this.baseTexture = this._baseTexture;
      this.context = {
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        drawImageCalls: 0,
        drawImage() { this.drawImageCalls++; },
        fillStyle: '',
        fillRect() {},
        clearRect() {},
        createRadialGradient() {
          return { addColorStop() {} };
        },
      };
    }
    Bitmap.prototype.fillAll = function () { this._baseTexture.update(); };
    Bitmap.prototype.clear = function () { this._baseTexture.update(); };
    Bitmap.prototype.drawCircle = function () { this._baseTexture.update(); };
    Bitmap.prototype.destroy = function () { this.destroyed = true; };

    function Scale(x, y) { this.x = x; this.y = y; }
    Scale.prototype.set = function (x, y) { this.x = x; this.y = y; };

    function DarknessLayer() {
      this.bitmap = null;
      this.texture = new Texture(new BaseTexture({ width: 0, height: 0 }));
      this.scale = new Scale(1, 1);
      if (!opts.noTint) this.tint = 0xFFFFFF;
      this.visible = true;
      this.opacity = 0;
      this.x = 0;
      this.y = 0;
      if (opts.customIncompatible) this._pmzSolidIncompatible = true;
    }
    DarknessLayer.prototype.move = function (x, y) { this.x = x; this.y = y; };
    DarknessLayer.prototype.fillAll = function (color) {
      darkPaintCount++;
      this.bitmap.fillAll(color);
    };
    DarknessLayer.prototype.clear = function () {
      addClearCount++;
      this.bitmap.clear();
    };
    DarknessLayer.prototype.paintNormalMapLight = function () {
      normalLightOrigCalls++;
      this.bitmap.drawCircle();
    };
    DarknessLayer.prototype.paintFrontLight = function () {
      this.bitmap._baseTexture.update();
    };
    DarknessLayer.Light = function () {
      this._ml = null;
      this.x = 0; this.y = 0; this.alpha = 0; this.rgb = '255,255,255';
      this.angle = 0; this.radius = 3; this._front = false;
    };
    DarknessLayer.Light.prototype.isFront = function () { return this._front; };
    DarknessLayer.Light.prototype.setMapLight = function (ml) {
      this._ml = ml;
      this.x = ml.x; this.y = ml.y; this.alpha = ml.alpha;
      this.rgb = ml.rgb; this.radius = ml.radius; this._front = !!ml._front;
    };
    DarknessLayer.Light.prototype.clear = function () { this._ml = null; this.alpha = 0; };
    DarknessLayer.Light.prototype.update = function () {};

    function AdditiveLayer() { DarknessLayer.call(this); }
    AdditiveLayer.prototype = Object.create(DarknessLayer.prototype);
    AdditiveLayer.prototype.constructor = AdditiveLayer;

    function Game_Map() {
      this._mapLights = {};
      this._darkness = 50;
      this._darknessColor = opts.darknessColor || 'black';
      this._mapId = 17;
    }
    Game_Map.prototype.mapId = function () { return this._mapId; };
    Game_Map.prototype.darknessOpacity = function () { return 255 * this._darkness / 100; };
    Game_Map.prototype.darknessColor = function () { return this._darknessColor; };
    Game_Map.prototype.allMapLights = function () {
      return [...Object.values(this._mapLights), ...$gamePlayer.allMapLights()];
    };
    Game_Map.prototype.updateMapLights = function () {
      for (const l of this.allMapLights()) l.update();
    };

    const $gamePlayer = {
      _charLight: null,
      _frontLight: null,
      allMapLights() { return [this._charLight, this._frontLight].filter(Boolean); },
    };
    const $gameMap = new Game_Map();

    function Tilemap() {
      this.width = 816; this.height = 624; this._margin = 20;
      this.tileWidth = 48; this.tileHeight = 48;
      this.origin = { x: 0, y: 0 };
      this._needsRepaint = false;
      this._layerLights = [];
      this.children = [];
      this._createLayers();
    }
    Tilemap.prototype._createLayers = function () { this._createDarknessLayer(); };
    Tilemap.prototype._createDarknessLayer = function () {
      this._darknessLayer = new DarknessLayer();
      this._additiveLayer = new AdditiveLayer();
      this.children.push(this._darknessLayer, this._additiveLayer);
      this.createDarknessBitmap();
    };
    Tilemap.prototype.createDarknessBitmap = function () {
      this._darknessLayer.bitmap = new Bitmap(57, 45);
      this._darknessLayer.scale.set(16, 16);
      this._darknessLayer.texture = new Texture(this._darknessLayer.bitmap._baseTexture);
      this._additiveLayer.bitmap = new Bitmap(57, 45);
      this._additiveLayer.scale.set(16, 16);
      this._additiveLayer.texture = new Texture(this._additiveLayer.bitmap._baseTexture);
    };
    Tilemap.prototype.destroyDarknessBitmap = function () {
      this._darknessLayer.bitmap.destroy();
      this._additiveLayer.bitmap.destroy();
    };
    Tilemap.prototype.updateLayerLights = function () {
      const allMapLights = $gameMap.allMapLights();
      if (allMapLights.length > 1) {
        mapLightsSortCalls++;
        allMapLights.sort((a, b) => a.layerZ() - b.layerZ());
      } else {
        // Track whether original MPP_MapLight would have called sort even for 0/1 lights
        mapLightsSortCalls++;
      }
      for (let i = 0; i < Math.max(allMapLights.length, this._layerLights.length); i++) {
        let ll = this._layerLights[i];
        if (!ll) { ll = new DarknessLayer.Light(); this._layerLights.push(ll); }
        if (allMapLights[i]) ll.setMapLight(allMapLights[i]);
        else ll.clear();
        ll.update();
      }
    };
    Tilemap.prototype._moveDarkness = function (x, y) {
      const op = $gameMap.darknessOpacity();
      this._darknessLayer.move(x, y);
      this._darknessLayer.opacity = op;
      this._additiveLayer.move(x, y);
      this._additiveLayer.opacity = op * 0.5;
    };
    Tilemap.prototype._paintFillDarkness = function () {
      this._darknessLayer.fillAll($gameMap.darknessColor());
    };
    Tilemap.prototype._paintLayerLights = function (layer, sx, sy) {
      for (const ll of this._layerLights) {
        if (ll.alpha > 0) layer.paintNormalMapLight(ll.x - sx + 0.5, ll.y - sy + 0.4, ll.rgb, ll.radius, ll.alpha);
      }
    };
    Tilemap.prototype._paintDarknessLayer = function (startX, startY) {
      const sx = startX - this.origin.x / this.tileWidth;
      const sy = startY - this.origin.y / this.tileHeight;
      this._paintFillDarkness();
      this._paintLayerLights(this._darknessLayer, sx, sy);
      if (this._additiveLayer) {
        this._additiveLayer.clear();
        this._paintLayerLights(this._additiveLayer, sx, sy);
      }
    };
    Tilemap.prototype.updateTransform = function () {
      const ox = Math.ceil(this.origin.x);
      const oy = Math.ceil(this.origin.y);
      const startX = Math.floor((ox - this._margin) / this.tileWidth);
      const startY = Math.floor((oy - this._margin) / this.tileHeight);
      this._moveDarkness(startX * this.tileWidth - ox, startY * this.tileHeight - oy);
      if (this._darknessLayer.bitmap && this._darknessLayer.opacity > 0) {
        this._paintDarknessLayer(startX, startY);
      }
    };

    const document = {
      createElement(tag) {
        assert.strictEqual(tag, 'canvas');
        createCanvasCount++;
        const cv = {
          width: 0,
          height: 0,
          getContext() {
            return {
              fillStyle: '',
              fillRect() {},
              createRadialGradient() { return { addColorStop() {} }; },
              beginPath() {},
              arc() {},
              fill() {},
            };
          },
        };
        createdCanvases.push(cv);
        return cv;
      },
    };

    const ctx = {
      window: null,
      process: { env: opts.env || {} },
      document,
      Bitmap,
      PIXI: { BaseTexture, Texture },
      PluginManager: { parameters: () => ({ 'Darkness Size': '3' }) },
      $plugins: [{ name: 'MPP_MapLight', status: true }],
      Game_Map,
      Game_Player: { prototype: { allMapLights: $gamePlayer.allMapLights } },
      $gameMap,
      $gamePlayer,
      Tilemap,
    };
    ctx.window = ctx;
    vm.runInNewContext(hdr + '\n' + mlCode + '\n' + ftr, ctx);

    return {
      ctx,
      Tilemap,
      $gameMap,
      $gamePlayer,
      stats: () => ({
        darkPaintCount,
        addClearCount,
        normalLightOrigCalls,
        createCanvasCount,
        mapLightsSortCalls,
        createdCanvases,
      }),
    };
  }

  // ① 0 光源连续滚屏 20 帧：_additiveLayer.visible === false，固体纯暗角零重绘零上传、无 60 帧冷却
  {
    const env = makeEnv();
    const tm = new env.Tilemap();
    const dl = tm._darknessLayer;
    const al = tm._additiveLayer;
    const origTex = dl.texture;
    for (let f = 0; f < 20; f++) {
      tm.origin.x = f * 4;
      tm.origin.y = f * 2;
      tm.updateLayerLights();
      tm.updateTransform();
    }
    const st = env.stats();
    assert.strictEqual(al.visible, false, '0-light _additiveLayer must stay hidden');
    assert.strictEqual(dl.tint, 0x000000, '0-light solid DarknessLayer uses darknessColor tint');
    assert.notStrictEqual(dl.texture, origTex, '0-light solid DarknessLayer uses 1x1 white texture');
    assert.strictEqual(dl.scale.x, 57 * 16);
    assert.strictEqual(dl.scale.y, 45 * 16);
    assert.strictEqual(st.darkPaintCount, 0, '0-light solid scrolling must never fillAll darkness bitmap');
    assert.strictEqual(st.addClearCount, 0, '0-light scrolling must never clear additive layer');
    assert.strictEqual(dl.bitmap._baseTexture.updateCalls, 0);
    assert.strictEqual(al.bitmap._baseTexture.updateCalls, 0);
    assert.strictEqual(tm._pmzMlCool || 0, 0, 'must never enter 60-frame cooldown in 0-light mode');

    // darknessColor 变更直接更新 tint，仍零重绘
    env.$gameMap._darknessColor = 'rgb(16, 32, 48)';
    tm.origin.x += 5;
    tm.updateTransform();
    assert.strictEqual(dl.tint, 0x102030);
    assert.strictEqual(dl.bitmap._baseTexture.updateCalls, 0);
  }

  // ② 光源 0 -> 1 -> 0 切换：_additiveLayer.visible 与 _darknessLayer 纹理/tint/scale 完整恢复且无残留
  {
    const env = makeEnv();
    const tm = new env.Tilemap();
    const dl = tm._darknessLayer;
    const al = tm._additiveLayer;
    const origTex = dl.texture;

    // 阶段 A：0 光源
    tm.updateLayerLights();
    tm.updateTransform();
    assert.strictEqual(al.visible, false);
    assert.strictEqual(dl.tint, 0x000000);

    // 阶段 B：0 -> 1 切换（模拟打开手电筒，1 盏点光源）
    env.$gamePlayer._charLight = {
      x: 5, y: 6, alpha: 0.9, rgb: '255,255,255', radius: 3, _front: false,
      layerZ: () => 0, update() {},
    };
    tm.updateLayerLights();
    tm.updateTransform();
    assert.strictEqual(al.visible, true, '1-light must immediately show _additiveLayer');
    assert.strictEqual(dl.texture, origTex, '1-light must restore original 57x45 texture');
    assert.strictEqual(dl.tint, 0xFFFFFF, '1-light must restore tint=0xFFFFFF');
    assert.strictEqual(dl.scale.x, 16);
    assert.strictEqual(dl.scale.y, 16);
    assert.strictEqual(env.stats().darkPaintCount, 1);
    assert.strictEqual(env.stats().addClearCount, 1, '_additiveLayer must be cleared before painting');
    assert.strictEqual(dl.bitmap._baseTexture.updateCalls, 1);
    assert.strictEqual(al.bitmap._baseTexture.updateCalls, 1);

    // 阶段 C：1 -> 0 切换（关闭手电筒）：立即隐藏残留光斑且切回纯暗角 0 上传
    env.$gamePlayer._charLight = null;
    tm.updateLayerLights();
    tm.updateTransform();
    assert.strictEqual(al.visible, false);
    assert.strictEqual(dl.tint, 0x000000);
    assert.strictEqual(env.stats().darkPaintCount, 1);
    assert.strictEqual(env.stats().addClearCount, 1);
    assert.strictEqual(dl.bitmap._baseTexture.updateCalls, 1);
    assert.strictEqual(al.bitmap._baseTexture.updateCalls, 1);
  }

  // ③ 多盏点光源：渐变缓存命中与 64 上限淘汰，且单次 paint 仅触发一次 baseTexture.update()
  {
    const env = makeEnv();
    const tm = new env.Tilemap();
    const dl = tm._darknessLayer;
    const al = tm._additiveLayer;
    env.$gameMap._mapLights = {
      p1: { x: 2, y: 2, alpha: 0.8, rgb: '255,255,255', radius: 3, layerZ: () => 0, update() {} },
      p2: { x: 4, y: 3, alpha: 0.5, rgb: '255,255,255', radius: 3, layerZ: () => 0, update() {} },
      p3: { x: 6, y: 4, alpha: 1.0, rgb: '192,128,64', radius: 4, layerZ: () => 1, update() {} },
    };
    const canvasBefore = env.stats().createCanvasCount; // already includes 1 for 1x1 white tex
    tm.updateLayerLights();
    tm.updateTransform();
    // 仅 2 种 (rgb, radius) -> 新建 2 个离屏渐变画布；3 盏灯都在单次 _paintDarknessLayer 内仅提交 1 次 update
    assert.strictEqual(env.stats().createCanvasCount - canvasBefore, 2);
    assert.strictEqual(dl.bitmap.context.drawImageCalls, 3);
    assert.strictEqual(al.bitmap.context.drawImageCalls, 3);
    assert.strictEqual(dl.bitmap._baseTexture.updateCalls, 1, 'db must commit baseTexture.update() only once');
    assert.strictEqual(al.bitmap._baseTexture.updateCalls, 1, 'ab must commit baseTexture.update() only once');
    assert.strictEqual(env.stats().normalLightOrigCalls, 0);

    // 继续渲染相同 (rgb, radius) 不同位置，零新建离屏渐变画布
    tm.origin.x = 12;
    tm.updateTransform();
    assert.strictEqual(env.stats().createCanvasCount - canvasBefore, 2);
    assert.strictEqual(dl.bitmap._baseTexture.updateCalls, 2);

    // 塞满超过 64 个不同 (rgb, radius) 组合，验证上限淘汰并释放旧 canvas
    const c66Start = env.stats().createdCanvases.length;
    for (let i = 1; i <= 65; i++) {
      dl.paintNormalMapLight(1, 1, '200,100,' + i, 2, 0.8);
    }
    // 首两个渐变画布中的第一个 (255,255,255|9) 应已被淘汰并将宽高置 0
    assert.strictEqual(env.stats().createdCanvases[c66Start - 2].width, 0);
    assert.strictEqual(env.stats().createdCanvases[c66Start - 2].height, 0);
  }

  // ④ 不兼容自定义 DarknessLayer 回退路径：无 tint 仍走免 ox/oy 无冷却缓存（走动 20 帧零重绘）
  {
    const env = makeEnv({ noTint: true });
    const tm = new env.Tilemap();
    const dl = tm._darknessLayer;
    const al = tm._additiveLayer;
    for (let f = 0; f < 20; f++) {
      tm.origin.x = f * 3;
      tm.updateLayerLights();
      tm.updateTransform();
    }
    assert.strictEqual(al.visible, false);
    assert.strictEqual(env.stats().darkPaintCount, 1, 'fallback 0-light paints once across 20 scrolling frames');
    assert.strictEqual(dl.bitmap._baseTexture.updateCalls, 1);
    assert.strictEqual(tm._pmzMlCool || 0, 0);
  }
}

function testMzDarkPlasmaItemWithPartyTraitsCache() {
  const hdr = fs.readFileSync(path.join(REPO, 'patches/src/fixes/00-header.js'), 'utf8');
  const ptCode = fs.readFileSync(path.join(REPO, 'patches/src/fixes/23-party-traits-cache.js'), 'utf8');
  const ftr = fs.readFileSync(path.join(REPO, 'patches/src/fixes/99-footer.js'), 'utf8');

  function makeEnv({ withMeta = true, envVars = {} } = {}) {
    let allItemsCalls = 0;
    const $dataItems = [
      null,
      { id: 1, meta: {} },
      { id: 2, meta: withMeta ? { partyTraits: 'weapon/1' } : {} },
      { id: 3, meta: withMeta ? { partyTraits: 'state/2' } : {} },
      { id: 4, meta: withMeta ? { partyTraits: 'invalid/9' } : {} },
    ];
    const $dataWeapons = [
      null,
      { id: 1, traits: [{ code: 22, dataId: 0, value: 0.1 }] },
      { id: 2, meta: withMeta ? { partyTraits: 'armor/1' } : {}, traits: [] },
    ];
    const $dataArmors = [
      null,
      { id: 1, meta: withMeta ? { partyTraits: 'actor/1' } : {}, traits: [{ code: 21, dataId: 2, value: 1.2 }] },
    ];
    const $dataActors = [null, { id: 1, traits: [{ code: 21, dataId: 4, value: 1.1 }] }];
    const $dataClasses = [null, { id: 1, traits: [{ code: 11, dataId: 1, value: 0.5 }] }];
    const $dataStates = [null, null, { id: 2, traits: [{ code: 22, dataId: 1, value: 0.2 }] }];

    function Game_Party() {
      this._items = {};
      this._weapons = {};
      this._armors = {};
    }
    Game_Party.prototype.items = function () { return Object.keys(this._items).map(id => $dataItems[id]); };
    Game_Party.prototype.weapons = function () { return Object.keys(this._weapons).map(id => $dataWeapons[id]); };
    Game_Party.prototype.armors = function () { return Object.keys(this._armors).map(id => $dataArmors[id]); };
    Game_Party.prototype.allItems = function () {
      allItemsCalls++;
      return this.items().concat(this.weapons()).concat(this.armors());
    };
    Game_Party.prototype.gainItem = function (item, amount) {
      const box = item === $dataWeapons[item.id] ? this._weapons : (item === $dataArmors[item.id] ? this._armors : this._items);
      const next = (box[item.id] || 0) + amount;
      if (next > 0) box[item.id] = next;
      else delete box[item.id];
    };
    Game_Party.prototype.loseItem = function (item, amount) { this.gainItem(item, -amount); };

    // Exact DarkPlasma_ItemWithPartyTraits plugin behavior
    Game_Party.prototype.itemsWithPartyTrait = function () {
      return this.allItems().filter(item => item && item.meta.partyTraits);
    };

    const baseActorTrait = { id: 'actorBase', traits: [] };
    function Game_Actor() {}
    Game_Actor.prototype.traitObjects = function () { return [baseActorTrait]; };
    const _origActorTraitObjects = Game_Actor.prototype.traitObjects;
    Game_Actor.prototype.traitObjects = function () {
      return _origActorTraitObjects.call(this).concat(this.traitObjectsByItem());
    };
    Game_Actor.prototype.traitObjectsByItem = function () {
      return ctx.$gameParty.itemsWithPartyTrait().map(item => {
        const t = String(item.meta.partyTraits).split('/');
        switch (t[0]) {
          case 'actor': return $dataActors[Number(t[1])];
          case 'class': return $dataClasses[Number(t[1])];
          case 'weapon': return $dataWeapons[Number(t[1])];
          case 'armor': return $dataArmors[Number(t[1])];
          case 'state': return $dataStates[Number(t[1])];
          default: return undefined;
        }
      }).filter(object => !!object && 'traits' in object);
    };

    const DataManager = { onLoad() {} };
    const $gameParty = new Game_Party();
    const ctx = {
      window: null,
      process: { env: envVars },
      $plugins: [{ name: 'DarkPlasma_ItemWithPartyTraits', status: true }],
      $dataItems, $dataWeapons, $dataArmors, $dataActors, $dataClasses, $dataStates,
      DataManager,
      Game_Party,
      Game_Actor,
      $gameParty,
    };
    ctx.window = ctx;
    vm.runInNewContext(hdr + '\n' + ptCode + '\n' + ftr, ctx);
    return { ctx, actor: new Game_Actor(), getAllItemsCalls: () => allItemsCalls, resetCalls: () => { allItemsCalls = 0; } };
  }

  // ① 无变化连续 20 次 traitObjects() 零调用 allItems()，且重复持有只算 1 次
  {
    const env = makeEnv({ withMeta: true });
    const { ctx, actor } = env;
    ctx.$gameParty.gainItem(ctx.$dataItems[1], 10); // 无 partyTraits
    ctx.$gameParty.gainItem(ctx.$dataItems[2], 5);  // weapon/1 (重复持有5个仅算1次)
    ctx.$gameParty.gainItem(ctx.$dataArmors[1], 2); // actor/1
    ctx.$gameParty.gainItem(ctx.$dataItems[4], 1);  // invalid -> filtered out

    env.resetCalls();
    for (let i = 0; i < 20; i++) {
      const tr = actor.traitObjects();
      assert.strictEqual(tr.length, 3, 'actorBase + weapon/1 + actor/1');
      assert.strictEqual(tr[1], ctx.$dataWeapons[1]);
      assert.strictEqual(tr[2], ctx.$dataActors[1]);
    }
    assert.strictEqual(env.getAllItemsCalls(), 0, 'steady 20 traitObjects() calls must never call allItems()');

    // ② gainItem / loseItem 及直接篡改 _items[id] 立即失效刷新
    ctx.$gameParty.gainItem(ctx.$dataItems[3], 1); // state/2 (在 armors[1] 之前)
    assert.strictEqual(actor.traitObjects().length, 4);
    assert.strictEqual(actor.traitObjects()[2], ctx.$dataStates[2]);
    assert.strictEqual(actor.traitObjects()[3], ctx.$dataActors[1]);
    ctx.$gameParty.loseItem(ctx.$dataItems[2], 5); // lose weapon/1
    assert.strictEqual(actor.traitObjects().length, 3);
    // 绕过 gainItem 直接改 _items[2]
    ctx.$gameParty._items[2] = 1;
    assert.strictEqual(actor.traitObjects().length, 4);
    delete ctx.$gameParty._items[2];
    assert.strictEqual(actor.traitObjects().length, 3);
    assert.strictEqual(env.getAllItemsCalls(), 0);

    // ③ 外部 .push() 篡改不污染缓存
    const t1 = actor.traitObjects();
    const b1 = actor.traitObjectsByItem();
    const i1 = ctx.$gameParty.itemsWithPartyTrait();
    t1.push({ polluted: true });
    b1.push({ polluted: true });
    i1.push({ polluted: true });
    assert.strictEqual(actor.traitObjects().length, 3);
    assert.strictEqual(actor.traitObjectsByItem().length, 2);
    assert.strictEqual(ctx.$gameParty.itemsWithPartyTrait().length, 3); // items[3], items[4](invalid target), armors[1]

    // ⑤ 外部覆盖 itemsWithPartyTrait 时安全回退原 traitObjectsByItem
    let customCalled = 0;
    ctx.$gameParty.itemsWithPartyTrait = function () {
      customCalled++;
      return [ctx.$dataItems[2]];
    };
    const fb = actor.traitObjects();
    assert.strictEqual(customCalled, 1);
    assert.strictEqual(fb.length, 2);
    assert.strictEqual(fb[1], ctx.$dataWeapons[1]);
  }

  // ④ 数据库无任何 partyTraits 物品时快速返回空，零调用 allItems()
  {
    const env = makeEnv({ withMeta: false });
    const { ctx, actor } = env;
    ctx.$gameParty.gainItem(ctx.$dataItems[1], 3);
    ctx.$gameParty.gainItem(ctx.$dataItems[2], 2);
    for (let i = 0; i < 10; i++) {
      assert.strictEqual(actor.traitObjects().length, 1);
      assert.strictEqual(ctx.$gameParty.itemsWithPartyTrait().length, 0);
    }
    assert.strictEqual(env.getAllItemsCalls(), 0);
  }
}

function testMzNrpStateExCache() {
  const hdr = fs.readFileSync(path.join(REPO, 'patches/src/fixes/00-header.js'), 'utf8');
  const modCode = fs.readFileSync(path.join(REPO, 'patches/src/fixes/24-nrp-stateex-cache.js'), 'utf8');
  const ftr = fs.readFileSync(path.join(REPO, 'patches/src/fixes/99-footer.js'), 'utf8');

  let statesCalls = 0;
  let getStateExCalls = 0;
  const $dataStates = [null, { id: 1, meta: {} }, { id: 2, meta: {} }, { id: 3, meta: {} }];
  const exTemplates = {
    1: { atkPlus: { type: 'r', id: 2, value: 15 } },
    2: { regenerateHp: { value: 30 } },
    3: { defPlus: { type: 'r', id: 3, value: 20 } },
  };

  function Game_BattlerBase() {
    this._states = [];
    this._statesEx = {};
  }
  Game_BattlerBase.prototype.states = function () {
    statesCalls++;
    return this._states.map(id => $dataStates[id]);
  };
  Game_BattlerBase.prototype.getStateEx = function (stateId) {
    getStateExCalls++;
    if (!this._statesEx) this._statesEx = [];
    return this._statesEx[stateId];
  };
  Game_BattlerBase.prototype.clearStates = function () {
    this._states = [];
    this._statesEx = {};
  };
  Game_BattlerBase.prototype.eraseState = function (stateId) {
    const idx = this._states.indexOf(stateId);
    if (idx >= 0) this._states.splice(idx, 1);
    if (this._statesEx) delete this._statesEx[stateId];
  };
  Game_BattlerBase.prototype.addNewState = function (stateId) {
    if (this._states.indexOf(stateId) < 0) this._states.push(stateId);
    this._statesEx[stateId] = exTemplates[stateId] ? { ...exTemplates[stateId] } : {};
  };
  Game_BattlerBase.prototype.statesEx = function () {
    const out = [];
    for (const s of this.states()) {
      const sx = this.getStateEx(s.id);
      if (sx) out.push(sx);
    }
    return out;
  };

  const ctx = {
    window: null,
    process: { env: {} },
    $plugins: [{ name: 'NRP_StateEX', status: true }],
    $dataStates,
    Game_BattlerBase,
  };
  ctx.window = ctx;
  vm.runInNewContext(hdr + '\n' + modCode + '\n' + ftr, ctx);

  const b = new Game_BattlerBase();

  // ① 空状态快退：零次触发 states() 与 getStateEx()
  assert.strictEqual(b.statesEx().length, 0);
  assert.strictEqual(b.statesEx().length, 0);
  assert.strictEqual(statesCalls, 0);
  assert.strictEqual(getStateExCalls, 0);

  // ② 有状态连续 20 次调用：零触发 states()，仅首次重建触发 2 次 getStateEx()
  b.addNewState(1);
  b.addNewState(2);
  statesCalls = 0;
  getStateExCalls = 0;
  for (let i = 0; i < 20; i++) {
    const arr = b.statesEx();
    assert.strictEqual(arr.length, 2);
    assert.strictEqual(arr[0].atkPlus.value, 15);
    assert.strictEqual(arr[1].regenerateHp.value, 30);
  }
  assert.strictEqual(statesCalls, 0, 'cached statesEx must never call states()');
  assert.strictEqual(getStateExCalls, 2, 'getStateEx must run only once per active state on cache fill');

  // ③ addNewState / eraseState / clearStates 及替换 _statesEx 后立即失效
  b.addNewState(3);
  assert.strictEqual(b.statesEx().length, 3);
  assert.strictEqual(b.statesEx()[2].defPlus.value, 20);
  b.eraseState(2);
  assert.strictEqual(b.statesEx().length, 2);
  assert.strictEqual(b.statesEx()[1].defPlus.value, 20);

  // 直接替换 _statesEx 引用也必须立即失效
  b._statesEx = { 1: { atkPlus: { type: 'r', id: 2, value: 99 } }, 3: { defPlus: { type: 'r', id: 3, value: 50 } } };
  assert.strictEqual(b.statesEx()[0].atkPlus.value, 99);
  assert.strictEqual(b.statesEx()[1].defPlus.value, 50);

  // ④ 外部 push 不污染缓存
  const leaked = b.statesEx();
  leaked.push({ polluted: true });
  assert.strictEqual(b.statesEx().length, 2);

  // clearStates 后立刻归零
  b.clearStates();
  assert.strictEqual(b.statesEx().length, 0);
  assert.strictEqual(statesCalls, 0);
}

function testMzBattleGaugeAndLlExOpt() {
  const hdr = fs.readFileSync(path.join(REPO, 'patches/src/fixes/00-header.js'), 'utf8');
  const modCode = fs.readFileSync(path.join(REPO, 'patches/src/fixes/25-battle-gauge-opt.js'), 'utf8');
  const ftr = fs.readFileSync(path.join(REPO, 'patches/src/fixes/99-footer.js'), 'utf8');

  let clearCount = 0;
  let drawTextCount = 0;
  let measureTextCount = 0;
  let drawGaugeCount = 0;
  let evalCount = 0;
  const createdCanvases = [];

  function makeCtx2d(cv) {
    return {
      drawImageCalls: 0,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      save() {},
      restore() {},
      clearRect() { clearCount++; },
      fillRect() {},
      createLinearGradient() { return { addColorStop() {} }; },
      drawImage(src) {
        if (src && src.width > 0 && src.height > 0) this.drawImageCalls++;
      },
      strokeText() {},
      fillText() {},
      measureText(str) {
        measureTextCount++;
        return { width: String(str || '').length * 8 };
      },
    };
  }

  function Bitmap(w, h) {
    const cv = { width: w || 0, height: h || 0 };
    const c2d = makeCtx2d(cv);
    cv.getContext = () => c2d;
    createdCanvases.push(cv);
    this._canvas = cv;
    this._context = c2d;
    this._image = null;
    this._paintOpacity = 255;
    this.fontFace = 'sans-serif';
    this.fontSize = 16;
    this.textColor = '#fff';
    this.outlineColor = '#000';
    this.outlineWidth = 3;
    this._baseTexture = { updateCalls: 0, update() { this.updateCalls++; }, destroy() {} };
  }
  Object.defineProperty(Bitmap.prototype, 'width', {
    get() { return this._canvas ? this._canvas.width : 0; },
  });
  Object.defineProperty(Bitmap.prototype, 'height', {
    get() { return this._canvas ? this._canvas.height : 0; },
  });
  Object.defineProperty(Bitmap.prototype, 'canvas', {
    get() { return this._canvas; },
  });
  Object.defineProperty(Bitmap.prototype, 'context', {
    get() { return this._context; },
  });
  Object.defineProperty(Bitmap.prototype, 'baseTexture', {
    get() { return this._baseTexture; },
  });
  Object.defineProperty(Bitmap.prototype, 'paintOpacity', {
    get() { return this._paintOpacity; },
    set(v) { this._paintOpacity = v; if (this._context) this._context.globalAlpha = v / 255; },
  });
  Bitmap.prototype.clear = function () {
    this._context.clearRect(0, 0, this.width, this.height);
    this._baseTexture.update();
  };
  Bitmap.prototype.clearRect = function (x, y, w, h) {
    this._context.clearRect(x, y, w, h);
    this._baseTexture.update();
  };
  Bitmap.prototype.fillRect = function () { this._baseTexture.update(); };
  Bitmap.prototype.gradientFillRect = function () { this._baseTexture.update(); };
  Bitmap.prototype.drawText = function (text) {
    drawTextCount++;
    this._baseTexture.update();
  };
  Bitmap.prototype.measureTextWidth = function (str) {
    return this._context.measureText(str).width;
  };
  Bitmap.prototype.destroy = function () {
    if (this._canvas) {
      this._canvas.width = 0;
      this._canvas.height = 0;
      this._canvas = null;
    }
  };

  function Sprite() {
    this._blendColor = [0, 0, 0, 0];
  }
  Sprite.prototype.setBlendColor = function (c) { this._blendColor = c; };
  Sprite.prototype.destroy = function () {};

  function Sprite_Gauge() {
    Sprite.call(this);
    this.initMembers();
    this.createBitmap();
  }
  Sprite_Gauge.prototype = Object.create(Sprite.prototype);
  Sprite_Gauge.prototype.constructor = Sprite_Gauge;
  Sprite_Gauge.prototype.initMembers = function () {
    this._battler = null;
    this._statusType = '';
    this._value = NaN;
    this._maxValue = NaN;
    this._targetValue = NaN;
    this._targetMaxValue = NaN;
    this._duration = 0;
    this._flashingCount = 0;
  };
  Sprite_Gauge.prototype.destroy = function (opt) {
    this.bitmap.destroy();
    Sprite.prototype.destroy.call(this, opt);
  };
  Sprite_Gauge.prototype.createBitmap = function () {
    this.bitmap = new Bitmap(this.bitmapWidth(), this.bitmapHeight());
  };
  Sprite_Gauge.prototype.bitmapWidth = () => 128;
  Sprite_Gauge.prototype.bitmapHeight = () => 32;
  Sprite_Gauge.prototype.textHeight = () => 24;
  Sprite_Gauge.prototype.gaugeHeight = () => 10;
  Sprite_Gauge.prototype.gaugeX = function () { return this._statusType === 'time' ? 0 : 24; };
  Sprite_Gauge.prototype.labelY = () => 4;
  Sprite_Gauge.prototype.labelFontFace = () => 'sans';
  Sprite_Gauge.prototype.labelFontSize = () => 18;
  Sprite_Gauge.prototype.valueFontFace = () => 'num';
  Sprite_Gauge.prototype.valueFontSize = () => 16;
  Sprite_Gauge.prototype.labelColor = () => '#fff';
  Sprite_Gauge.prototype.labelOutlineColor = () => '#000';
  Sprite_Gauge.prototype.labelOutlineWidth = () => 3;
  Sprite_Gauge.prototype.valueColor = function () { return this._battler && this._battler.hp <= 25 ? '#ff8080' : '#fff'; };
  Sprite_Gauge.prototype.valueOutlineColor = () => '#000';
  Sprite_Gauge.prototype.valueOutlineWidth = () => 3;
  Sprite_Gauge.prototype.gaugeBackColor = () => '#202040';
  Sprite_Gauge.prototype.gaugeOutlineColor = () => '#fff';
  Sprite_Gauge.prototype.gaugeColor1 = () => '#ff784c';
  Sprite_Gauge.prototype.gaugeColor2 = () => '#ffffa0';
  Sprite_Gauge.prototype.isValid = () => true;
  Sprite_Gauge.prototype.setup = function (b, t) {
    this._battler = b;
    this._statusType = t;
    this._value = this.currentValue();
    this._maxValue = this.currentMaxValue();
    this.updateBitmap();
  };
  Sprite_Gauge.prototype.update = function () { this.updateBitmap(); };
  Sprite_Gauge.prototype.updateBitmap = function () {
    const v = this.currentValue();
    const m = this.currentMaxValue();
    if (v !== this._targetValue || m !== this._targetMaxValue) this.updateTargetValue(v, m);
    this.updateGaugeAnimation();
    this.updateFlashing();
  };
  Sprite_Gauge.prototype.updateTargetValue = function (v, m) {
    this._targetValue = v;
    this._targetMaxValue = m;
    if (isNaN(this._value)) {
      this._value = v;
      this._maxValue = m;
      this.redraw();
    } else {
      this._duration = this.smoothness();
    }
  };
  Sprite_Gauge.prototype.smoothness = function () { return this._statusType === 'time' ? 5 : 20; };
  Sprite_Gauge.prototype.updateGaugeAnimation = function () {
    if (this._duration > 0) {
      const d = this._duration;
      this._value = (this._value * (d - 1) + this._targetValue) / d;
      this._maxValue = (this._maxValue * (d - 1) + this._targetMaxValue) / d;
      this._duration--;
      this.redraw();
    }
  };
  Sprite_Gauge.prototype.updateFlashing = () => {};
  Sprite_Gauge.prototype.currentValue = function () {
    if (!this._battler) return NaN;
    if (this._statusType === 'hp') return this._battler.hp;
    if (this._statusType === 'time') return this._battler.tpb;
    return 0;
  };
  Sprite_Gauge.prototype.currentMaxValue = function () {
    if (!this._battler) return NaN;
    if (this._statusType === 'time') return 1;
    return this._battler.mhp;
  };
  Sprite_Gauge.prototype.label = function () { return this._statusType === 'hp' ? 'HP' : ''; };
  Sprite_Gauge.prototype.gaugeRate = function () {
    return this._maxValue > 0 ? this._value / this._maxValue : 0;
  };
  Sprite_Gauge.prototype.redraw = function () {
    this.bitmap.clear();
    if (!isNaN(this.currentValue())) {
      this.drawGauge();
      if (this._statusType !== 'time') {
        this.drawLabel();
        if (this.isValid()) this.drawValue();
      }
    }
  };
  Sprite_Gauge.prototype.drawGauge = function () {
    drawGaugeCount++;
    this.drawGaugeRect(this.gaugeX(), 14, this.bitmapWidth() - this.gaugeX(), this.gaugeHeight());
  };
  Sprite_Gauge.prototype.drawGaugeRect = function (x, y, w, h) {
    this.bitmap.fillRect(x, y, w, h, '#000');
    this.bitmap.gradientFillRect(x + 1, y + 1, Math.floor((w - 2) * this.gaugeRate()), h - 2, '#f00', '#ff0', false);
  };
  Sprite_Gauge.prototype.setupLabelFont = function () {
    this.bitmap.fontFace = this.labelFontFace();
    this.bitmap.fontSize = this.labelFontSize();
  };
  Sprite_Gauge.prototype.setupValueFont = function () {
    this.bitmap.fontFace = this.valueFontFace();
    this.bitmap.fontSize = this.valueFontSize();
  };
  Sprite_Gauge.prototype.labelOpacity = function () { return this.isValid() ? 255 : 160; };
  Sprite_Gauge.prototype.drawLabel = function () {
    this.setupLabelFont();
    this.bitmap.drawText(this.label(), 1, 4, 128, 24, 'left');
  };
  Sprite_Gauge.prototype.measureLabelWidth = function () {
    this.setupLabelFont();
    return Math.ceil(Math.max(this.bitmap.measureTextWidth('HP'), this.bitmap.measureTextWidth('MP')));
  };
  Sprite_Gauge.prototype.drawValue = function () {
    this.drawValueWithMax(llParamsObj.hp);
  };

  // LL_ExGaugeDrawing mock settings & eval-using stubs prior to patch
  const llParamsObj = {
    hp: { gaugeColor1: '#ff784c', gaugeColor2: '#ffffa0', lowPercentage: '25', gaugeAlertColor1: '#ff2020', gaugeAlertColor2: '#ff784c', lowAlert: 'battle', maxValueEnable: 'true', gaugeX: '24', gaugeHidden: 'false' },
    mp: { gaugeColor1: '#4080c0', gaugeColor2: '#99ccff', lowPercentage: '25', gaugeAlertColor1: '#ff2020', gaugeAlertColor2: '#ff784c', lowAlert: 'none', maxValueEnable: 'true', gaugeX: '24', gaugeHidden: 'false' },
    tp: { gaugeColor1: '#00a040', gaugeColor2: '#80ff80', lowPercentage: '0', gaugeAlertColor1: '#ff2020', gaugeAlertColor2: '#ff784c', lowAlert: 'none', maxValueEnable: 'false', gaugeX: '24', gaugeHidden: 'false' },
    time: { gaugeColor1: '#a060e0', gaugeColor2: '#ccc0ff', lowPercentage: '0', gaugeAlertColor1: '#ff2020', gaugeAlertColor2: '#ff784c', lowAlert: 'none', maxValueEnable: 'false', gaugeX: '0', gaugeHidden: 'false' },
  };
  Sprite_Gauge.prototype.updateLowAlert = function () { ctx.eval('false'); };
  Sprite_Gauge.prototype.updateFlashing = function () { ctx.eval('false'); };
  Sprite_Gauge.prototype.drawValueWithMax = function (settings) {
    if (ctx.eval(settings.maxValueEnable || 'true')) {
      this.setupValueFont();
      this.bitmap.drawText(this.currentValue() + '/', -32, 0, 128, 24, 'right');
      this.bitmap.drawText(this.currentMaxValue(), 0, 2, 128, 24, 'right');
    } else {
      this.bitmap.drawText(this.currentValue(), 0, 0, 128, 24, 'right');
    }
  };

  class Sprite_EnemyHpGauge extends Sprite_Gauge {
    drawValue() {
      if (this._battler && this._battler._showHp) {
        super.drawValue();
      } else {
        this.drawMaskValue();
      }
    }
    drawMaskValue() {
      this.setupValueFont();
      this.bitmap.drawText('?????', 0, 0, 128, 24, 'right');
    }
    isShowHpValue() {
      return !!(this._battler && this._battler._showHp);
    }
  }

  const PluginManager = {
    parameters(name) {
      if (name === 'LL_ExGaugeDrawing') {
        return {
          solidGradation: 'true',
          hpGauge: JSON.stringify(llParamsObj.hp),
          mpGauge: JSON.stringify(llParamsObj.mp),
          tpGauge: JSON.stringify(llParamsObj.tp),
          timeGauge: JSON.stringify(llParamsObj.time),
        };
      }
      return {};
    },
  };

  const documentMock = {
    createElement(tag) {
      if (tag !== 'canvas') return null;
      const cv = { width: 0, height: 0 };
      const c2d = makeCtx2d(cv);
      cv.getContext = () => c2d;
      createdCanvases.push(cv);
      return cv;
    },
  };

  const ctx = {
    window: null,
    document: documentMock,
    process: { env: {} },
    $plugins: [
      { name: 'LL_ExGaugeDrawing', status: true },
      { name: 'TorigoyaMZ_EnemyHpBar', status: true },
    ],
    $gameSystem: { mainFontSize: () => 26 },
    $gameParty: { inBattle: () => true },
    TextManager: { hpA: 'HP', mpA: 'MP', tpA: 'TP' },
    Torigoya: { EnemyHpBar: { parameter: { customizeDrawLabel: true, customizeMaskHpValue: '?????' } } },
    PluginManager,
    Bitmap,
    Sprite_Gauge,
    Sprite_EnemyHpGauge,
    eval(expr) { evalCount++; return Function('return (' + expr + ')')(); },
  };
  ctx.window = ctx;
  vm.runInNewContext(hdr + '\n' + modCode + '\n' + ftr, ctx);

  // ① HP 20 帧平滑动画：目标值不变期间 drawLabel/drawValue(cvText) 仅 1 次，后 19 帧零 cvText/cvMeasure，单帧仅 1 次 update
  {
    const battler = { hp: 100, mhp: 100, tpb: 0, isDead: () => false, isInputting: () => false };
    const g = new Sprite_Gauge();
    g.setup(battler, 'hp');
    assert.strictEqual(drawTextCount, 3, 'initial setup draws label(1) + value/max(2)');
    assert.strictEqual(g.bitmap._baseTexture.updateCalls, 1, 'initial redraw triggers exactly 1 update');
    assert.strictEqual(evalCount, 0, 'LL_ExGaugeDrawing must never call eval');

    // 受击降血：触发 20 帧动画
    battler.hp = 60;
    drawTextCount = 0;
    measureTextCount = 0;
    drawGaugeCount = 0;
    g.bitmap._baseTexture.updateCalls = 0;
    g.bitmap.context.drawImageCalls = 0;
    for (let f = 0; f < 20; f++) {
      g.update();
    }
    assert.strictEqual(drawTextCount, 3, 'text layer drawn once on frame 1; frames 2..20 skip all cvText');
    assert.strictEqual(measureTextCount, 0, '0 cvMeasure during 20-frame animation');
    assert.strictEqual(drawGaugeCount, 20, 'gauge bar still animates all 20 frames');
    assert.strictEqual(g.bitmap.context.drawImageCalls, 20, 'composited back all 20 frames');
    assert.strictEqual(g.bitmap._baseTexture.updateCalls, 20, 'exactly 1 baseTexture.update() per frame');
    assert.strictEqual(evalCount, 0, 'zero eval calls across all 20 frames');

    // ② 目标值变化立即重绘文本层
    battler.hp = 55;
    drawTextCount = 0;
    g.update();
    assert.strictEqual(drawTextCount, 3, 'new target HP must redraw text layer immediately');

    // ④ destroy 彻底释放离屏 canvas 表面
    const offscreenCv = g._pmzGaugeTextBmp._canvas;
    assert.ok(offscreenCv && offscreenCv.width === 128 && offscreenCv.height === 32);
    g.destroy();
    assert.strictEqual(offscreenCv.width, 0);
    assert.strictEqual(offscreenCv.height, 0);
    assert.strictEqual(g._pmzGaugeTextBmp, null);
  }

  // ③ 敌方血条掩码态切换立即重绘文本层 + 掩码期多帧复用
  {
    const enemy = { hp: 80, mhp: 100, _showHp: false, isDead: () => false, isInputting: () => false, enemy: () => ({ meta: {} }) };
    const eg = new Sprite_EnemyHpGauge();
    drawTextCount = 0;
    eg.setup(enemy, 'hp');
    assert.strictEqual(drawTextCount, 2, 'masked enemy HP draws label(1) + mask(1)');

    enemy.hp = 50;
    drawTextCount = 0;
    eg.update(); // frame 1 after damage (still masked) -> textKey changed due to currentValue=50 -> 2 drawText
    const afterDamageDrawText = drawTextCount;
    assert.strictEqual(afterDamageDrawText, 2);
    for (let f = 1; f < 5; f++) eg.update();
    assert.strictEqual(drawTextCount, afterDamageDrawText, 'frames 2..5 while masked reuse offscreen text');

    // 解锁显示真实数值：立即触发重绘文本层 (label + current + max = 3)
    drawTextCount = 0;
    enemy._showHp = true;
    eg.update();
    assert.strictEqual(drawTextCount, 3, 'unmasking enemy HP must immediately redraw real value');
    eg.destroy();
  }

  // ⑤ "time" 槽亚像素脏检查：变化不足 1px 跳过 redraw，越过 1px 正常重绘
  {
    const battler = { hp: 100, mhp: 100, tpb: 0, isDead: () => false, isInputting: () => false };
    const tg = new Sprite_Gauge();
    drawTextCount = 0;
    drawGaugeCount = 0;
    clearCount = 0;
    tg.setup(battler, 'time');
    assert.strictEqual(drawTextCount, 0);
    assert.strictEqual(drawGaugeCount, 1);
    assert.strictEqual(tg.bitmap._baseTexture.updateCalls, 1);

    // width=128, gx=0 -> gw-2 = 126; 1px 阈值约为 1/126 = 0.007936...
    // 直接改变 _value 在 fillW=0 区间内 (< 1px) 连续调用 redraw()
    drawGaugeCount = 0;
    clearCount = 0;
    tg.bitmap._baseTexture.updateCalls = 0;
    for (const sub of [0.001, 0.003, 0.005, 0.007]) {
      tg._value = sub;
      tg.redraw();
    }
    assert.strictEqual(drawGaugeCount, 0, 'subpixel time change within same integer fillW must skip redraw');
    assert.strictEqual(clearCount, 0);
    assert.strictEqual(tg.bitmap._baseTexture.updateCalls, 0);

    // 跨过 1px 边界 (fillW: 0 -> 1)
    tg._value = 0.009; // Math.floor(126 * 0.009) = 1
    tg.redraw();
    assert.strictEqual(drawGaugeCount, 1, 'crossing 1px fillW boundary must redraw');
    assert.strictEqual(clearCount, 1);
    assert.strictEqual(tg.bitmap._baseTexture.updateCalls, 1, 'time redraw triggers single baseTexture.update()');
    assert.strictEqual(evalCount, 0);
    tg.destroy();
  }
}

function testWebglStencilMaskUint32AndWindowLayerMask() {
  const { WebGLRenderingContext } = require(path.join(REPO, 'beta/pmzrt/webgl.js'));
  const calls = [];
  const pmzMock = {
    getParameter: () => 0,
    getString: () => '',
    getShaderPrecisionFormat: () => [0, 0, 0],
    getIntegerv: () => [0],
    viewport: () => {},
    scissor: () => {},
    stencilFunc: (f, r, m) => calls.push(['stencilFunc', f, r, m]),
    stencilFuncSeparate: (a, f, r, m) => calls.push(['stencilFuncSeparate', a, f, r, m]),
    stencilMask: (m) => calls.push(['stencilMask', m]),
    stencilMaskSeparate: (a, m) => calls.push(['stencilMaskSeparate', a, m]),
  };
  const glCtx = new WebGLRenderingContext(
    { width: 640, height: 480 },
    {},
    { pmz: pmzMock, drawableWidth: 640, drawableHeight: 480, es3: true, hasVao: true, hasInstancing: false }
  );
  glCtx.stencilFunc(0x0202, 0, ~0);
  glCtx.stencilFuncSeparate(0x0408, 0x0202, 1, -1);
  glCtx.stencilMask(~0);
  glCtx.stencilMaskSeparate(0x0405, -2);
  assert.deepStrictEqual(calls, [
    ['stencilFunc', 0x0202, 0, 0xffffffff],
    ['stencilFuncSeparate', 0x0408, 0x0202, 1, 0xffffffff],
    ['stencilMask', 0xffffffff],
    ['stencilMaskSeparate', 0x0405, 0xfffffffe],
  ]);

  // Verify patches/src/handheld-mz/20-render-windows.js WindowLayer uses 0xffffffff & resets stencilMask before clear
  const src = fs.readFileSync(path.join(REPO, 'patches/src/handheld-mz/20-render-windows.js'), 'utf8');
  const glCalls = [];
  function WindowLayer() {}
  WindowLayer.prototype.render = function () {
    // Stock signature substrings checked by §16
    void 'new PIXI.Graphics() win.drawShape(graphics) gl.stencilFunc(gl.ALWAYS, 1, ~0) graphics.render(renderer) gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA) !child._isWindow && child.visible';
  };
  function Window() {}
  Window.prototype.drawShape = function () { void 'drawRoundedRect(x, y, width, height, 0)'; };

  const glStub = {
    STENCIL_TEST: 0xB90, SCISSOR_TEST: 0xC11, EQUAL: 0x202, KEEP: 0x1E00,
    STENCIL_BUFFER_BIT: 0x400, ONE: 1, ONE_MINUS_SRC_ALPHA: 0x303,
    enable: (k) => glCalls.push(['enable', k]),
    disable: (k) => glCalls.push(['disable', k]),
    scissor: (...a) => glCalls.push(['scissor', ...a]),
    stencilFunc: (f, r, m) => glCalls.push(['stencilFunc', f, r, m]),
    stencilOp: (...a) => glCalls.push(['stencilOp', ...a]),
    stencilMask: (m) => glCalls.push(['stencilMask', m]),
    clearStencil: (v) => glCalls.push(['clearStencil', v]),
    clear: (b) => glCalls.push(['clear', b]),
    blendFunc: (s, d) => glCalls.push(['blendFunc', s, d]),
  };
  const ctx = {
    window: null,
    ConfigManager: {},
    Window_Options: { prototype: { addGeneralOptions() {}, statusText() {}, processOk() {}, changeValue() {} } },
    Scene_Options: { prototype: { maxCommands() {} } },
    Sprite_Character: { prototype: { update() {} } },
    Scene_Base: { prototype: { start() {} } },
    PIXI: { Container: { prototype: { render() {} } }, systems: {} },
    Window_Selectable: { prototype: { processCursorMove() {} } },
    Window_Base: { prototype: { createContents() {}, _createAllParts() {}, _refreshBack() {}, _refreshFrame() {} } },
    WindowLayer,
    Window,
    Bitmap: { prototype: {} },
    Graphics: {},
    Input: {},
    TouchInput: { wheelY: 0 },
    Math,
  };
  ctx.window = ctx;
  vm.runInNewContext('(function(){\n' + src + '\n})();', ctx);

  const w1 = { _isWindow: true, visible: true, openness: 255, x: 0, y: 0, width: 100, height: 100, drawShape: Window.prototype.drawShape, render() {} };
  const w2 = { _isWindow: true, visible: true, openness: 255, x: 20, y: 20, width: 80, height: 60, drawShape: Window.prototype.drawShape, render() {} };
  const layer = { visible: true, worldTransform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }, children: [w1, w2] };
  const renderer = {
    gl: glStub,
    resolution: 1,
    view: { height: 480 },
    renderTexture: { current: null },
    framebuffer: { forceStencil() {} },
    batch: { flush() {} },
  };
  WindowLayer.prototype.render.call(layer, renderer);

  const sfCalls = glCalls.filter(c => c[0] === 'stencilFunc');
  assert.strictEqual(sfCalls.length, 2);
  for (const c of sfCalls) {
    assert.strictEqual(c[3], 0xffffffff, 'WindowLayer stencilFunc must pass 0xffffffff instead of ~0');
  }
  const clearIndices = glCalls.map((c, i) => (c[0] === 'clear' ? i : -1)).filter(i => i >= 0);
  assert.strictEqual(clearIndices.length, 3, '2 scissored clears + 1 post-loop stencil clear');
  for (const idx of clearIndices) {
    const pre = glCalls.slice(Math.max(0, idx - 3), idx).map(c => c[0] + ':' + c[1]);
    assert.ok(pre.includes('stencilMask:' + 0xffffffff), 'stencilMask(0xffffffff) must precede clear(STENCIL_BUFFER_BIT)');
  }
}

function testPocketMzMenuHandheldHotkeyIsolation() {
  const { EventEmitter } = require('events');
  const code = fs.readFileSync(path.join(REPO, 'patches/PocketMZ_Menu.js'), 'utf8');
  const runMenu = (handheldHotkeys) => {
    const netCalls = [];
    const sock = new EventEmitter();
    sock.setEncoding = () => {};
    const fsStub = {
      existsSync: () => false,
      readFileSync: () => '',
      writeFileSync: () => {},
      renameSync: () => {},
      mkdirSync: () => {},
    };
    const pathStub = require('path');
    const netStub = {
      connect: (port, host) => {
        netCalls.push([port, host]);
        return sock;
      },
    };
    let quitCount = 0;
    const gotos = [];
    const pushes = [];
    let inputClearCount = 0;
    const listeners = {};
    const intervals = [];
    let padsState = [];
    function makeEl(tag) {
      const el = {
        tagName: String(tag).toUpperCase(),
        style: {},
        children: [],
        hidden: false,
        textContent: '',
        appendChild(c) { this.children.push(c); return c; },
        get firstChild() { return this.children[0] || null; },
        remove() {},
        querySelector() { return null; },
      };
      return el;
    }
    const document = {
      head: makeEl('head'),
      body: makeEl('body'),
      createElement: (t) => makeEl(t),
    };
    function Scene_Title() {}
    function Scene_Map() {}
    function Scene_Save() {}
    function Scene_Load() {}
    const ctx = {
      window: null,
      require: (m) => (m === 'fs' ? fsStub : m === 'path' ? pathStub : m === 'net' ? netStub : null),
      process: {
        env: handheldHotkeys ? { POCKETMZ_HANDHELD_HOTKEYS: '1', POCKETMZ_UI_LANG: 'en' } : { POCKETMZ_UI_LANG: 'en' },
        mainModule: { filename: '/game/index.html' },
      },
      nw: { __dirname: '/game', App: { quit: () => { quitCount++; } } },
      navigator: { language: 'en', getGamepads: () => padsState },
      document,
      Utils: { RPGMAKER_NAME: 'MZ' },
      Graphics: { app: { renderer: { render: () => {} } } },
      ConfigManager: { gkdFrameRate: 60, save() {} },
      WebAudio: { setMasterVolume() {}, initialize() {} },
      SceneManager: {
        _scene: new Scene_Map(),
        isSceneChanging: () => false,
        determineRepeatNumber: () => 1,
        goto: (s) => gotos.push(s),
        push: (s) => pushes.push(s),
      },
      Scene_Title,
      Scene_Map,
      Scene_Save,
      Scene_Load,
      $gameParty: { inBattle: () => false },
      Input: { clear: () => { inputClearCount++; } },
      addEventListener: (t, f) => { (listeners[t] || (listeners[t] = [])).push(f); },
      setInterval: (fn, ms) => { intervals.push({ fn, ms }); return { unref() {} }; },
      clearInterval: () => {},
      setTimeout,
      clearTimeout,
      PMZ_IMG: {},
      console,
    };
    ctx.window = ctx;
    vm.runInNewContext(code, ctx);
    return { ctx, sock, netCalls, listeners, intervals, setPads: (p) => { padsState = p; }, gotos, pushes, getQuit: () => quitCount, getInputClear: () => inputClearCount };
  };

  // 1. Default Port mode (env unset): must NOT connect to 127.0.0.1:9334, ignores F2/pause/slow, keeps NW.js gamepad Select+X/Select+Start polling
  const def = runMenu(false);
  assert.strictEqual(def.netCalls.length, 0, 'default Port mode must not open TCP 9334 socket');
  assert.strictEqual(def.ctx.PMZ_MENU.state().handheldHotkeys, false);
  const gpPollDef = def.intervals.filter(x => x.ms === 80);
  assert.strictEqual(gpPollDef.length, 1, 'default NW.js mode enables Select+X/Select+Start gamepad poll');
  const mkPad = (b8, b9, b2) => [{ buttons: Array.from({ length: 10 }, (_, i) => ({ pressed: i === 8 ? b8 : i === 9 ? b9 : i === 2 ? b2 : false })) }];
  def.setPads(mkPad(true, false, true));
  gpPollDef[0].fn();
  assert.strictEqual(def.ctx.PMZ_MENU.state().open, true, 'Select+X toggles menu via gamepad poll');
  def.setPads(mkPad(false, false, false));
  gpPollDef[0].fn();
  def.setPads(mkPad(true, true, false));
  gpPollDef[0].fn();
  assert.strictEqual(def.getQuit(), 1, 'Select+Start quits via gamepad poll in default mode');
  def.ctx.PMZ_MENU.command('f2 1');
  def.ctx.PMZ_MENU.command('pause');
  assert.strictEqual(def.ctx.PMZ_MENU.state().f2Held, false);
  assert.strictEqual(def.ctx.PMZ_MENU.state().paused, false);
  def.ctx.PMZ_MENU.command('menu');
  assert.strictEqual(def.ctx.PMZ_MENU.state().open, false);
  def.ctx.PMZ_MENU.command('quit');
  assert.strictEqual(def.getQuit(), 2);

  // 2. Handheld hotkey mode (POCKETMZ_HANDHELD_HOTKEYS=1): connects to 127.0.0.1:9334, disables Select+X/Select+Start poll, handles all F2 combos
  const hh = runMenu(true);
  assert.deepStrictEqual(hh.netCalls, [[9334, '127.0.0.1']]);
  assert.strictEqual(hh.ctx.PMZ_MENU.state().handheldHotkeys, true);
  assert.strictEqual(hh.intervals.filter(x => x.ms === 80).length, 0, 'handheld mode disables NW.js Select+X/Select+Start poll');
  hh.sock.emit('data', 'f2 1\n');
  assert.strictEqual(hh.ctx.PMZ_MENU.state().f2Held, true);
  assert.strictEqual(hh.getInputClear(), 1);
  // While F2 held and menu closed, keydown is blocked from reaching game
  let stopped = false;
  for (const fn of hh.listeners.keydown || []) {
    fn({ type: 'keydown', key: 'Enter', preventDefault() {}, stopImmediatePropagation() { stopped = true; } });
  }
  assert.strictEqual(stopped, true, 'f2Held must block keydown passthrough');
  hh.sock.emit('data', 'pause\nslow\nff1\nff0\nfps\nvol-\nvol+\ntitle\nsave\nload\nmenu\nquit\n');
  const st = hh.ctx.PMZ_MENU.state();
  assert.strictEqual(st.paused, false, 'title/save/load reset paused to false');
  assert.strictEqual(st.slow, true);
  assert.strictEqual(st.ff, false, 'ff0 clears fast-forward');
  assert.strictEqual(st.open, true, 'menu command opens menu');
  assert.strictEqual(hh.ctx.PMZ_MENU.settings.showFps, true);
  assert.strictEqual(hh.ctx.PMZ_MENU.settings.volume, 100);
  assert.strictEqual(hh.gotos.length, 1);
  assert.strictEqual(hh.pushes.length, 2);
  assert.strictEqual(hh.getQuit(), 1, 'F2+Start (quit) works via nw.App.quit() in both Beta and NW.js');
}

function testPmzrunSelectStartIsolation() {
  const src = fs.readFileSync(path.join(REPO, 'beta/src/40-input-mouse.js'), 'utf8');
  const cut = src.indexOf('// ---------- virtual mouse');
  const tailStart = src.indexOf('function fireKey(type, code)');
  const tailEnd = src.indexOf('// play mode: leave after Select+Start');
  assert.ok(cut > 0 && tailStart > cut && tailEnd > tailStart);
  const snippet = src.slice(0, cut) + '\n' + src.slice(tailStart, tailEnd) + '\nloadGptk(); globalThis.__testExport = { handleInput };';

  const runInput = (handheldHotkeys) => {
    const quits = [];
    const menuCmds = [];
    const keys = [];
    const ctx = {
      proc: { env: handheldHotkeys ? { POCKETMZ_HANDHELD_HOTKEYS: '1' } : {} },
      GPTK_FILE: '',
      USER_GPTK: '',
      PLAY: true,
      NOQUIT: false,
      fs: { existsSync: () => false, readFileSync: () => '', statSync: () => ({ mtimeMs: 0, size: 0 }) },
      ids: {},
      winListeners: {},
      doc: {},
      vmouse: { left: false, right: false, btnSources: { left: new Set(), right: new Set() } },
      isMenuOpen: () => false,
      releaseAllMouse: () => {},
      mousePress: () => {},
      mouseRelease: () => {},
      fire: (_, type, ev) => { keys.push([type, ev.keyCode]); },
      noop: () => {},
      log: () => {},
      requestQuit: (why) => { quits.push(why); },
      PMZ_MENU: { command: (cmd) => { menuCmds.push(cmd); } },
      Set, Map, Object, Array, String, Math, JSON, parseFloat, isFinite,
      setInterval: () => ({ unref() {} }),
    };
    ctx.globalThis = ctx;
    vm.runInNewContext(snippet, ctx);
    ctx.__testExport.handleInput({ type: 'buttondown', button: 'back' });
    ctx.__testExport.handleInput({ type: 'buttondown', button: 'start' });
    ctx.__testExport.handleInput({ type: 'buttonup', button: 'start' });
    ctx.__testExport.handleInput({ type: 'buttondown', button: 'x' });
    return { quits, menuCmds, keys };
  };

  // Default Port mode (0/unset): Select+Start quits and Select+X toggles menu
  const def = runInput(false);
  assert.deepStrictEqual(def.quits, ['Select+Start'], 'default Beta mode must quit on Select+Start');
  assert.deepStrictEqual(def.menuCmds, ['menu'], 'default Beta mode must toggle menu on Select+X');

  // GKD handheld hotkey mode (1): Select+Start and Select+X are ignored, only F2 combos quit/menu
  const hh = runInput(true);
  assert.deepStrictEqual(hh.quits, [], 'handheld mode must NOT quit on Select+Start');
  assert.deepStrictEqual(hh.menuCmds, [], 'handheld mode must NOT toggle menu on Select+X');
  assert.ok(hh.keys.length >= 2, 'back/start/x still pass through to mapped keys cleanly');
}

testFrameLoopVsyncAndSpikeStickyState();
testGcSchedulerMemoryThreshold();
testOverlayFpsDeferral();
testSpikeProbeFixes();
testMemGuardSwapWatermarkAndShrinkCaches();
testMvImgScaleDiskCachePassthrough();
testMvWindowRefreshSameSizeReuse();
testMvMessageFastTextBatching();
testMvStorageManagerBackupCopy();
testMvTextureGcMaxIdleOverride();
testMzPluginFixesLlVariableTmNamePopAndDText();
testMzNuunPassiveSkillCache();
testMzFilterControllerAndIbsDirtyOpt();
testMzMapLightLosslessOptAndGradCache();
testMzDarkPlasmaItemWithPartyTraitsCache();
testMzNrpStateExCache();
testMzBattleGaugeAndLlExOpt();
testWebglStencilMaskUint32AndWindowLayerMask();
testPocketMzMenuHandheldHotkeyIsolation();
testPmzrunSelectStartIsolation();
console.log('[test-p2-p22-p23] OK');
