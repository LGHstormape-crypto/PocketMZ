#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const REPO = path.resolve(__dirname, '..');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmrf(p) {
  if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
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
  const appliedCfgs = [];
  let releaseCalled = 0;
  const fsProxy = opts.fsProxy || fs;

  const win = {
    Utils: { RPGMAKER_NAME: opts.isMZ ? 'MZ' : 'MV' },
    ConfigManager: { gkdFrameRate: 60 },
    Graphics: { boxWidth: 816, boxHeight: 624 },
    Input: { clear() {} },
    Scene_Title: function Scene_Title() {},
    SceneManager: { _scene: null, goto() {}, isSceneChanging: () => false },
    StorageManager: opts.isMZ
      ? { fileDirectoryPath: () => opts.saveDir }
      : { localFileDirectoryPath: () => opts.saveDir },
    require: m => (m === 'fs' ? fsProxy : m === 'path' ? path : m === 'net' ? null : require(m)),
    process: {
      env: Object.assign({ POCKETMZ_UI_LANG: 'zh' }, opts.isDS ? { PMZ_DUAL_SCREEN: '1' } : {}),
      mainModule: { filename: path.join(opts.appDir, 'index.html') },
    },
    nw: { __dirname: opts.appDir, App: { quit() {} } },
    navigator: { language: 'zh-CN' },
    document: { head, body, createElement: makeEl, getElementById: () => null },
    __pmzApplyInputConfig: cfg => { appliedCfgs.push(JSON.parse(JSON.stringify(cfg))); },
    __pmzReleaseInputKeys: () => { releaseCalled++; },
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
  return { win, body, sendKey, collectTexts, findRows, appliedCfgs, getReleaseCalled: () => releaseCalled };
}

function testLegacyCompatAndSparseSaveAndConflict() {
  for (const isDS of [false, true]) {
    const dir = makeTmpDir(isDS ? 'pmz-icfg-ds-' : 'pmz-icfg-1s-');
    try {
      const appDir = path.join(dir, 'app');
      const saveDir = path.join(dir, 'save');
      fs.mkdirSync(appDir, { recursive: true });
      fs.mkdirSync(saveDir, { recursive: true });
      // Legacy pocketmz.json without keyMap / sensitivity fields
      fs.writeFileSync(path.join(appDir, 'pocketmz.json'), JSON.stringify({ showFps: true, shader: 'sharp' }), 'utf8');

      // Make pocketmz.gptk write fail (simulate EROFS) -> must NOT crash pocketmz.json save
      const fsProxy = new Proxy(fs, {
        get(t, k) {
          if (k === 'writeFileSync') {
            return (p, d, e) => {
              if (String(p).endsWith('pocketmz.gptk.tmp')) {
                const err = new Error('EROFS');
                err.code = 'EROFS';
                throw err;
              }
              return fs.writeFileSync(p, d, e);
            };
          }
          const v = t[k];
          return typeof v === 'function' ? v.bind(t) : v;
        },
      });

      const sb = createMenuSandbox({ isMZ: true, isDS, appDir, saveDir, fsProxy });
      assert.strictEqual(sb.appliedCfgs.length >= 1, true, 'boot must sync input config');
      assert.deepStrictEqual(sb.appliedCfgs[0], {
        keyMap: {},
        touchSensitivity: 1.0,
        stickDeadzone: 0.25,
        cursorSpeed: 1.0,
      });

      // Open menu -> verify index 14 is keymap (0..15 intact) and release called
      sb.win.PMZ_MENU.show();
      assert.strictEqual(sb.getReleaseCalled(), 1, 'show() must release held input keys');
      const mainRows = sb.findRows(sb.body);
      if (!isDS) {
        assert.ok(sb.collectTexts(mainRows[14]).join(' ').includes('按键与灵敏度'), 'index 14 must be keymap');
        assert.ok(sb.collectTexts(mainRows[15]).join(' ').includes('存档快照管理'), 'index 15 must remain backups');
      }
      const kmIdx = mainRows.findIndex(r => sb.collectTexts(r).join(' ').includes('按键与灵敏度'));
      assert.ok(kmIdx >= 0);
      for (let i = 0; i < kmIdx; i++) sb.sendKey('ArrowDown');
      sb.sendKey('Enter'); // enter keymap page

      const kmText = sb.collectTexts(sb.body).join('\n');
      assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(kmText), 'keymap UI must have zero Emoji');
      if (isDS) assert.ok(kmText.includes('触控板灵敏度'), 'DS must show touchSensitivity');
      else assert.ok(!kmText.includes('触控板灵敏度'), 'single-screen must hide touchSensitivity');

      // Verify keymap index 0 is Reset, page 1 has full 9 rows (matching DS maxVis=9 with note+pager), title badge & pager bar present
      let kmRows = sb.findRows(sb.body);
      assert.strictEqual(kmRows.length, 9, 'keymap page 1 must fill all 9 DS slots with zero empty gap');
      assert.ok(sb.collectTexts(kmRows[0]).join(' ').includes('恢复默认'), 'keymap index 0 must be Reset');
      assert.ok(kmText.includes('第 1/2 页'), 'title must show page badge');
      assert.ok(kmText.includes('[L1 上一页]') && kmText.includes('[下一页 R1]'), 'pager bar buttons rendered');

      // Test clicking [下一页 R1] button on pager bar
      const findByClass = (el, cls) => {
        const out = [];
        if (String(el.className || '').split(/\s+/).includes(cls)) out.push(el);
        for (const c of el.children || []) out.push(...findByClass(c, cls));
        return out;
      };
      const pBtns1 = findByClass(sb.body, 'pmz-pbtn');
      assert.strictEqual(pBtns1.length, 2);
      assert.ok(String(pBtns1[0].className).includes('dim'), 'prev button disabled on page 1');
      assert.ok(!String(pBtns1[1].className).includes('dim'), 'next button enabled on page 1');
      pBtns1[1].onclick({ stopPropagation() {} });
      assert.ok(sb.collectTexts(sb.body).join('\n').includes('第 2/2 页'), 'clicking pager next button flips to page 2');
      const pBtns2 = findByClass(sb.body, 'pmz-pbtn');
      assert.ok(!String(pBtns2[0].className).includes('dim'), 'prev button enabled on page 2');
      assert.ok(String(pBtns2[1].className).includes('dim'), 'next button disabled on last page');
      pBtns2[0].onclick({ stopPropagation() {} }); // back to page 1

      // Row 0 is reset, Row 1 is _preset -> toggle JP A<->B preset
      sb.sendKey('ArrowDown');
      sb.sendKey('Enter');
      let pj = JSON.parse(fs.readFileSync(path.join(appDir, 'pocketmz.json'), 'utf8'));
      assert.deepStrictEqual(pj.keyMap, { a: 'esc', b: 'enter' }, 'sparse keyMap only saves changed keys');

      // Adjust touchSensitivity (if DS), stickDeadzone, cursorSpeed
      sb.sendKey('ArrowDown');
      if (isDS) {
        // touchSens: 1.0 -> 1.2
        sb.sendKey('ArrowRight');
        sb.sendKey('ArrowDown');
      }
      // stickDz: 25% -> 35%
      sb.sendKey('ArrowRight');
      sb.sendKey('ArrowDown');
      // cursorSpd: 1.0 -> 1.2
      sb.sendKey('ArrowRight');

      pj = JSON.parse(fs.readFileSync(path.join(appDir, 'pocketmz.json'), 'utf8'));
      assert.strictEqual(pj.stickDeadzone, 0.35);
      assert.strictEqual(pj.cursorSpeed, 1.2);
      if (isDS) assert.strictEqual(pj.touchSensitivity, 1.2);

      const moveToRow = (prefix) => {
        const rs = sb.findRows(sb.body);
        const target = rs.findIndex(r => sb.collectTexts(r).join(' ').includes(prefix));
        assert.ok(target >= 0, 'row not found: ' + prefix);
        for (let step = 0; step < rs.length; step++) {
          const curRs = sb.findRows(sb.body);
          const selIdx = curRs.findIndex(r => String(r.className || '').includes('sel'));
          if (selIdx === target) return target;
          sb.sendKey('ArrowDown');
        }
        assert.fail('could not reach row: ' + prefix);
      };

      // Test L2 remapping migrates autoToggleKey ('l2' -> 'select+l2')
      if (!sb.findRows(sb.body).some(r => sb.collectTexts(r).join(' ').startsWith('L2'))) {
        sb.sendKey('PageDown');
      }
      moveToRow('L2');
      sb.sendKey('Enter'); // enter keymapPick for L2
      const pickTexts = sb.collectTexts(sb.body).join('\n');
      assert.ok(pickTexts.includes('设置 L2 映射目标'));
      assert.ok(pickTexts.includes('第 1/3 页'), 'keymapPick shows 3 pages');
      assert.strictEqual(sb.findRows(sb.body).length, 9, 'keymapPick page 1 fills all 9 DS slots');
      // Choose first item on page 1 (enter) -> row 0
      sb.sendKey('Enter');
      pj = JSON.parse(fs.readFileSync(path.join(appDir, 'pocketmz.json'), 'utf8'));
      assert.strictEqual(pj.keyMap.l2, 'enter');
      assert.strictEqual(pj.autoToggleKey, 'select+l2', 'conflicting autoToggleKey migrated to select+l2');

      // Reset to defaults (now at index 0 on page 1!)
      sb.sendKey('PageUp');
      moveToRow('恢复默认');
      sb.sendKey('Enter'); // askReset
      sb.sendKey('ArrowDown'); // Yes
      sb.sendKey('Enter');
      pj = JSON.parse(fs.readFileSync(path.join(appDir, 'pocketmz.json'), 'utf8'));
      assert.deepStrictEqual(pj.keyMap, {});
      assert.strictEqual(pj.stickDeadzone, 0.25);
      assert.strictEqual(pj.cursorSpeed, 1.0);
      assert.strictEqual(pj.touchSensitivity, 1.0);
    } finally {
      rmrf(dir);
    }
  }
}

function testBetaInputHotSyncAndAntiLockout() {
  const src40 = fs.readFileSync(path.join(REPO, 'beta', 'src', '40-input-mouse.js'), 'utf8');
  const src45 = fs.readFileSync(path.join(REPO, 'beta', 'src', '45-dualscreen.js'), 'utf8');

  // Verify 45-dualscreen.js uses dualState.touchSensitivity
  assert.ok(src45.includes('touchSensitivity: 1.0'), 'dualState must have touchSensitivity');
  assert.ok(src45.includes('DUAL_TP_SENS * (Number(dualState.touchSensitivity) || 1.0)'), 'Mode A touchmove must scale by touchSensitivity');

  // Extract input logic from 40-input-mouse.js up to handleInput() end and test in VM
  const endMarker = '// play mode: leave after Select+Start';
  const cut = src40.slice(0, src40.indexOf(endMarker));
  const firedEvents = [];
  let menuBlocking = false;
  let movedTo = [];
  const vmouse = { x: 400, y: 300, lx: 0, ly: 0, rx: 0, ry: 0, left: false, right: false, visibleUntil: 0 };
  const dualState = { touchSensitivity: 1.0 };
  const ctx = {
    proc: { env: {} },
    fs,
    USER_GPTK: '',
    GPTK_FILE: '',
    PLAY: false,
    NOQUIT: false,
    dualState,
    vmouse,
    vmouseMode: false,
    dpadMouse: { up: false, down: false, left: false, right: false },
    winListeners: {},
    doc: {},
    noop: () => {},
    log: () => {},
    nowMs: () => 1000,
    glInfo: { drawableWidth: 816, drawableHeight: 624 },
    mainCanvas: null,
    dispScale: { scale: 1, offX: 0, offY: 0, gw: 816, gh: 624 },
    ids: { get pmzMenu() { return menuBlocking ? { hidden: false } : null; } },
    isDualStickMouseDisabled: () => false,
    isDualDirectTouchActive: () => false,
    ensureMousePos: () => {},
    moveMouseTo: (x, y) => { movedTo.push([x, y]); vmouse.x = x; vmouse.y = y; },
    mousePress: () => {},
    mouseRelease: () => {},
    releaseAllMouse: () => {},
    setVirtualMouseMode: () => {},
    fire: (target, type, ev) => {
      if (target === ctx.winListeners) firedEvents.push({ type, keyCode: ev.keyCode, which: ev.which, key: ev.key, code: ev.code, ctrlKey: ev.ctrlKey, shiftKey: ev.shiftKey });
    },
    PMZ_MSG_ASSIST: {
      getConfig: () => ({ skipToggleKey: 'r2', autoToggleKey: 'l2' }),
      toggleSkip: () => 'skip',
      toggleAuto: () => 'auto',
    },
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(cut + '\nthis._exports = { loadGptk, handleInput, stepVirtualMouse, inputMap, keySources, vmouse };', ctx);
  ctx.loadGptk();

  // 1. Apply custom keyMap (tab, space, q, 1, f5, a=nothing, b=enter) + stickDeadzone=0.15 + cursorSpeed=2.0
  ctx.__pmzApplyInputConfig({
    keyMap: { x: 'tab', y: 'space', l1: 'q', r1: '1', l3: 'f5', a: 'nothing', b: 'enter' },
    touchSensitivity: 1.5,
    stickDeadzone: 0.15,
    cursorSpeed: 2.0,
  });
  assert.strictEqual(dualState.touchSensitivity, 1.5);

  // Calling loadGptk() again (like 1000ms watchUserGptk) must NOT clobber keyMap!
  ctx.loadGptk();
  assert.strictEqual(ctx._exports.inputMap.x, 9, 'loadGptk must preserve keyMap.x = Tab (9)');

  // Verify plugin target keys dispatch accurate key, code, keyCode, which
  firedEvents.length = 0;
  ctx._exports.handleInput({ type: 'buttondown', button: 'x' });
  ctx._exports.handleInput({ type: 'buttonup', button: 'x' });
  ctx._exports.handleInput({ type: 'buttondown', button: 'y' });
  ctx._exports.handleInput({ type: 'buttondown', button: 'leftshoulder' });
  ctx._exports.handleInput({ type: 'buttondown', button: 'rightshoulder' });
  ctx._exports.handleInput({ type: 'buttondown', button: 'leftstick' });
  assert.deepStrictEqual(firedEvents[0], { type: 'keydown', keyCode: 9, which: 9, key: 'Tab', code: 'Tab', ctrlKey: false, shiftKey: false });
  assert.deepStrictEqual(firedEvents[2], { type: 'keydown', keyCode: 32, which: 32, key: ' ', code: 'Space', ctrlKey: false, shiftKey: false });
  assert.deepStrictEqual(firedEvents[3], { type: 'keydown', keyCode: 81, which: 81, key: 'q', code: 'KeyQ', ctrlKey: false, shiftKey: false });
  assert.deepStrictEqual(firedEvents[4], { type: 'keydown', keyCode: 49, which: 49, key: '1', code: 'Digit1', ctrlKey: false, shiftKey: false });
  assert.deepStrictEqual(firedEvents[5], { type: 'keydown', keyCode: 116, which: 116, key: 'F5', code: 'F5', ctrlKey: false, shiftKey: false });

  // Verify a='nothing' produces 0 events in game mode
  firedEvents.length = 0;
  ctx._exports.handleInput({ type: 'buttondown', button: 'a' });
  assert.strictEqual(firedEvents.length, 0, 'a=nothing must emit 0 events in game');

  // Verify stickDeadzone=0.15 allows right stick movement at 0.20 (would be blocked at default 0.25!)
  movedTo.length = 0;
  ctx._exports.vmouse.x = 400;
  ctx._exports.vmouse.y = 300;
  ctx._exports.vmouse.rx = Math.round(32767 * 0.20);
  ctx._exports.vmouse.ry = 0;
  ctx._exports.stepVirtualMouse(1000);
  ctx._exports.stepVirtualMouse(1050);
  assert.ok(ctx._exports.vmouse.x > 400, 'stickDeadzone=0.15 must move cursor at 20% deflection');

  // Verify anti-lockout: when menuBlocking=true, physical A -> Enter(13), physical B -> Escape(27)
  menuBlocking = true;
  firedEvents.length = 0;
  ctx._exports.handleInput({ type: 'buttondown', button: 'a' });
  ctx._exports.handleInput({ type: 'buttondown', button: 'b' });
  assert.strictEqual(firedEvents[0].keyCode, 13, 'menu open bypasses a=nothing -> Enter');
  assert.strictEqual(firedEvents[1].keyCode, 27, 'menu open bypasses b=enter -> Escape');
  menuBlocking = false;

  // Verify L2/R2 consumed by checkMsgToggleKey emit 0 duplicate game keys
  firedEvents.length = 0;
  ctx._exports.handleInput({ type: 'buttondown', button: 'righttrigger' });
  ctx._exports.handleInput({ type: 'buttondown', button: 'lefttrigger' });
  assert.strictEqual(firedEvents.length, 0, 'consumed R2/L2 toggle keys must emit 0 game keydowns');
}

function testDualScreenMenuAndPagerTouch() {
  const src = fs.readFileSync(path.join(REPO, 'beta', 'src', '45-dualscreen.js'), 'utf8');
  const tappedKeys = [];
  const noop = () => {};
  const ctx2d = {
    clearRect: noop, fillRect: noop, strokeRect: noop, fillText: noop,
    beginPath: noop, moveTo: noop, lineTo: noop, closePath: noop, stroke: noop, fill: noop,
    roundRect: noop, save: noop, restore: noop, measureText: (s) => ({ width: String(s || '').length * 10 }),
    font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: 'left', textBaseline: 'alphabetic',
  };
  const makeEl = (tag, cls, text, dataset = {}, children = []) => ({
    tagName: tag,
    className: cls || '',
    textContent: text || '',
    dataset,
    children,
    get firstChild() { return this.children[0] || null; },
    _attrs: { class: cls || '' },
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(this._attrs, n) ? this._attrs[n] : null; },
    querySelectorAll(sel) {
      const want = sel.replace(/^\./, '');
      const out = [];
      const walk = (n) => {
        for (const c of (n.children || [])) {
          if (String(c.className || '').split(/\s+/).includes(want)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
  });
  const menuDom = makeEl('div', '', '', {}, [
    makeEl('div', 'box', '', {}, [
      makeEl('h1', '', 'Vars'),
      makeEl('div', 'row sel', '', {}, [makeEl('span', 'lbl', 'V001'), makeEl('span', 'val', '10')]),
      makeEl('div', 'row', '', {}, [makeEl('span', 'lbl', 'V002'), makeEl('span', 'val', '20')]),
      makeEl('div', 'pmz-pager', '', { curPage: '1', totalPages: '5' }, [
        makeEl('span', 'pbtn', '< Prev'),
        makeEl('span', 'pinfo', '2 / 5'),
        makeEl('span', 'pbtn', 'Next >'),
      ]),
    ]),
  ]);
  const ctx = {
    console, Math, Number, String, Array, Object, Set, Map, JSON, Date,
    setTimeout, clearTimeout, setInterval, clearInterval,
    nowMs: () => 1000,
    proc: { env: { PMZ_DUAL_SCREEN: '1' } },
    PMZ_BANANAOS: true,
    pmz: {},
    glInfo: { drawableWidth: 1024, drawableHeight: 768 },
    ids: { pmzMenu: menuDom },
    isMenuOpen: () => true,
    dualState: undefined,
    winListeners: {},
    fire: (target, type, ev) => {
      if (type === 'keydown' && ev) tappedKeys.push(ev.keyCode);
    },
    fireKey: (type, code) => {
      if (type === 'keydown') tappedKeys.push(code);
    },
    document: { createElement: () => ({ width: 0, height: 0, getContext: () => ctx2d }) },
    doc: { getElementById: (id) => (id === 'pmzMenu' ? menuDom : null) },
    PMZ_MENU: null,
  };
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.runInNewContext(src + '\nthis._dsExports = { dualState, dualNeedsDraw, dualRedrawCanvas, dualHandleMenuTouch, dualParseMenuDom, dualGetMenuLayout };', ctx);

  const { dualState, dualNeedsDraw, dualRedrawCanvas, dualHandleMenuTouch, dualParseMenuDom, dualGetMenuLayout } = ctx._dsExports;
  dualState.active = true;
  dualState.mode = 'A';
  dualState.ctx = ctx2d;

  // Must not throw ReferenceError: hitY is not defined in dualNeedsDraw or dualRedrawCanvas
  assert.doesNotThrow(() => dualNeedsDraw(), 'dualNeedsDraw must not throw ReferenceError');
  assert.doesNotThrow(() => dualRedrawCanvas(), 'dualRedrawCanvas must not throw ReferenceError');

  // Verify tapping pager bar on touchend triggers PageUp (33) on left and PageDown (34) on right
  const parsed = dualParseMenuDom();
  const lay = dualGetMenuLayout(parsed);
  assert.ok(lay.hasPager, 'pager layout must be detected');
  const tapY = lay.pagerY + 10;

  tappedKeys.length = 0;
  dualHandleMenuTouch({ type: 'touchstart', x: 100, y: tapY });
  dualHandleMenuTouch({ type: 'touchend', x: 100, y: tapY });
  assert.ok(tappedKeys.includes(33), 'tapping left side of pager bar must dispatch PageUp (33)');

  tappedKeys.length = 0;
  dualHandleMenuTouch({ type: 'touchstart', x: 900, y: tapY });
  dualHandleMenuTouch({ type: 'touchend', x: 900, y: tapY });
  assert.ok(tappedKeys.includes(34), 'tapping right side of pager bar must dispatch PageDown (34)');
}

function main() {
  testLegacyCompatAndSparseSaveAndConflict();
  testBetaInputHotSyncAndAntiLockout();
  testDualScreenMenuAndPagerTouch();
  console.log('[test-input-config] ALL PASS');
}

main();
