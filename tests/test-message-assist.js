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

function createMsgSandbox(opts) {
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
  let nowMs = 100000;
  let subWindowActive = false;
  let isChoiceMsg = false;
  let triggeredCancel = false;
  let origInputCalled = 0;
  const inputCurrentState = { ok: false, cancel: false };

  function Window_Message() {
    this._showFast = false;
    this._lineShowFast = false;
    this._waitCount = 0;
    this.pause = false;
    this._textState = null;
    this._terminated = 0;
  }
  Window_Message.prototype.startMessage = function() {
    this._showFast = false;
    this._lineShowFast = false;
    this._waitCount = 10;
    this.pause = false;
  };
  Window_Message.prototype.updateShowFast = function() {};
  Window_Message.prototype.updateWait = function() {
    if (this._waitCount > 0) { this._waitCount--; return true; }
    return false;
  };
  Window_Message.prototype.isTriggered = function() { return false; };
  Window_Message.prototype.updateInput = function() {
    origInputCalled++;
    if (this.isAnySubWindowActive()) return true;
    if (this.pause) {
      if (this.isTriggered()) {
        this.pause = false;
        if (!this._textState) this.terminateMessage();
      }
      return true;
    }
    return false;
  };
  Window_Message.prototype.isAnySubWindowActive = function() {
    return subWindowActive;
  };
  Window_Message.prototype.terminateMessage = function() {
    this._terminated++;
  };

  let curText = '';
  let padButtons = Array.from({ length: 12 }, () => ({ pressed: false, value: 0 }));
  const intervalCbs = [];
  const win = {
    Utils: { RPGMAKER_NAME: opts.isMZ ? 'MZ' : 'MV' },
    ConfigManager: { gkdFrameRate: 60 },
    Graphics: { boxWidth: 816, boxHeight: 624 },
    Input: {
      _currentState: inputCurrentState,
      clear() {},
      isTriggered(k) { return k === 'cancel' && triggeredCancel; },
    },
    Scene_Title: function Scene_Title() {},
    Scene_Map: function Scene_Map() {},
    Scene_Name: function Scene_Name() {},
    Scene_MenuBase: function Scene_MenuBase() {},
    SceneManager: { _scene: null, goto() {}, isSceneChanging: () => false },
    StorageManager: opts.isMZ
      ? { fileDirectoryPath: () => opts.saveDir }
      : { localFileDirectoryPath: () => opts.saveDir },
    Window_Message,
    $gameMessage: {
      allText: () => curText,
      isChoice: () => isChoiceMsg,
      isNumberInput: () => false,
      isItemChoice: () => false,
    },
    require: m => (m === 'fs' ? fs : m === 'path' ? path : m === 'net' ? null : require(m)),
    process: {
      env: { POCKETMZ_UI_LANG: 'zh' },
      mainModule: { filename: path.join(opts.appDir, 'index.html') },
    },
    nw: { __dirname: opts.appDir, App: { quit() {} } },
    navigator: {
      language: 'zh-CN',
      getGamepads: () => [{ buttons: padButtons }],
    },
    document: { head, body, createElement: makeEl, getElementById: () => null },
    Date: { now: () => nowMs },
    addEventListener(ev, fn) { if (listeners[ev]) listeners[ev].push(fn); },
    setTimeout,
    clearTimeout,
    setInterval: fn => { intervalCbs.push(fn); return intervalCbs.length; },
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
  const findById = (el, id) => {
    if (el.id === id) return el;
    for (const c of el.children || []) {
      const f = findById(c, id);
      if (f) return f;
    }
    return null;
  };
  return {
    win,
    body,
    sendKey,
    collectTexts,
    findBadge: () => findById(body, 'pmzMsgBadge'),
    setText: t => { curText = t; },
    setSubWindow: v => { subWindowActive = v; },
    setChoice: v => { isChoiceMsg = v; },
    setCancel: v => { triggeredCancel = v; },
    advanceTime: ms => { nowMs += ms; },
    inputState: () => inputCurrentState,
    getOrigInputCalled: () => origInputCalled,
    setPadBtn: (idx, pressed) => { padButtons[idx] = { pressed: !!pressed, value: pressed ? 1 : 0 }; },
    pollPads: () => { for (const fn of intervalCbs) fn(); },
  };
}

function testMessageAssistMVAndMZ() {
  for (const isMZ of [false, true]) {
    const dir = makeTmpDir(isMZ ? 'pmz-msg-mz-' : 'pmz-msg-mv-');
    try {
      const appDir = path.join(dir, 'app');
      const saveDir = path.join(dir, 'save');
      fs.mkdirSync(appDir, { recursive: true });
      fs.mkdirSync(saveDir, { recursive: true });

      const sb = createMsgSandbox({ isMZ, appDir, saveDir });
      const api = sb.win.PMZ_MSG_ASSIST;
      assert.ok(api, 'PMZ_MSG_ASSIST must be exposed');
      assert.strictEqual(api.getMode(), 'off', 'msgMode must default to off on boot');

      // Test code stripping
      assert.strictEqual(api.stripMessageCodes('\\C[1]Hello\\.\\| \x1bC[2]World\\!'), 'HelloWorld');

      const wm = new sb.win.Window_Message();

      // a. Skip mode: instant _showFast, clears waitCount, advances after 2 frames, does NOT mutate Input._currentState
      api.setMode('skip');
      let badge = sb.findBadge();
      assert.ok(badge && !badge.hidden && badge.textContent === '[SKIP]', 'top-right [SKIP] badge visible');
      sb.setText('\\C[1]Test skip line');
      wm.startMessage();
      wm.updateShowFast();
      assert.strictEqual(wm._showFast, true);
      assert.strictEqual(wm._lineShowFast, true);
      assert.strictEqual(wm._waitCount, 0);
      assert.strictEqual(wm.updateWait(), false, 'updateWait skipped in Skip mode');
      wm.pause = true;
      // Note: with real MV/MZ isTriggered() wrapped for Skip, frame 1 of updateInput calls isTriggered() -> true -> advances immediately
      assert.strictEqual(wm.updateInput(), true, 'real MV/MZ Skip advances when pause=true');
      assert.strictEqual(wm.pause, false);
      assert.strictEqual(wm._terminated, 1);
      assert.deepStrictEqual(sb.inputState(), { ok: false, cancel: false }, 'Input._currentState untouched');

      // b. Choice active -> 0 auto-confirms, skipStopOnChoice=true turns off Skip
      sb.setSubWindow(true);
      sb.setChoice(true);
      wm.pause = true;
      assert.strictEqual(wm.updateInput(), true, 'real MV/MZ subWindowActive returns true');
      assert.strictEqual(wm.pause, true, 'choice must never auto-confirm');
      assert.strictEqual(api.getMode(), 'off', 'skipStopOnChoice must turn off skip');
      assert.strictEqual(sb.findBadge().hidden, true, 'badge hidden when off');
      sb.setSubWindow(false);
      sb.setChoice(false);

      // c. Cancel key stops Skip immediately
      api.setMode('skip');
      sb.setCancel(true);
      wm.pause = true;
      wm.updateInput();
      assert.strictEqual(api.getMode(), 'off', 'cancel key stops Skip');
      sb.setCancel(false);

      // d. Auto mode: does NOT force _showFast, waits base + charCount*35 (capped at 5000ms), pauses on choice
      api.setMode('auto');
      badge = sb.findBadge();
      assert.ok(badge && !badge.hidden && badge.textContent === '[AUTO]', '[AUTO] badge visible');
      sb.setText('\\C[1]1234567890'); // 10 visible chars -> 1500 + 350 = 1850ms
      wm.startMessage();
      wm.updateShowFast();
      assert.strictEqual(wm._showFast, false, 'Auto mode must NOT force _showFast');
      wm.pause = true;
      assert.strictEqual(wm.updateInput(), true); // real MV/MZ updateInput returns true while pause=true!
      assert.strictEqual(wm.pause, true, 't=0 must stay paused');
      sb.advanceTime(1500);
      assert.strictEqual(wm.updateInput(), true);
      assert.strictEqual(wm.pause, true, '1500ms < 1850ms (dynamic pause active)');
      sb.advanceTime(400);
      assert.strictEqual(wm.updateInput(), true);
      assert.strictEqual(wm.pause, false, '1900ms >= 1850ms must clear pause and advance Auto');

      // Cap at 5000ms even for very long text
      sb.setText('A'.repeat(200)); // 1500 + 7000 -> capped at 5000ms
      wm.startMessage();
      wm.pause = true;
      wm.updateInput(); // t=0
      sb.advanceTime(4900);
      wm.updateInput();
      assert.strictEqual(wm.pause, true, '4900ms < 5000ms cap');
      sb.advanceTime(150);
      wm.updateInput();
      assert.strictEqual(wm.pause, false, '5050ms >= 5000ms cap advances');

      // Auto pauses on choice and resumes after
      sb.setText('OK'); // 1500 + 2*35 = 1570ms
      wm.startMessage();
      wm.pause = true;
      wm.updateInput(); // t=0
      sb.advanceTime(1000);
      sb.setSubWindow(true);
      sb.setChoice(true);
      wm.updateInput();
      assert.strictEqual(api.getMode(), 'auto', 'Auto stays auto during choice');
      assert.strictEqual(wm.pause, true, 'Auto must not advance while choice active');
      sb.setSubWindow(false);
      sb.setChoice(false);
      wm.updateInput(); // re-anchor _pmzAutoLastTs after choice
      sb.advanceTime(1200);
      wm.updateInput();
      assert.strictEqual(wm.pause, true, '1200ms < 1570ms after choice');
      sb.advanceTime(500);
      wm.updateInput();
      assert.strictEqual(wm.pause, false, 'Auto resumes and advances after choice');

      // Opening menu hides badge & pauses Auto (and stops Skip)
      sb.win.PMZ_MENU.show();
      assert.strictEqual(sb.findBadge().hidden, true, 'badge hidden while menu open');
      const menuTexts = sb.collectTexts(sb.body).join('\n');
      assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(menuTexts), 'menu UI must have zero Unicode Emoji');
      // Navigate to msgAssist and change autoMsgDelayMs -> verify persisted, while msgMode NOT persisted
      const findRows = el => {
        const out = [];
        if (String(el.className || '').split(/\s+/).includes('row')) out.push(el);
        for (const c of el.children || []) out.push(...findRows(c));
        return out;
      };
      const rows = findRows(sb.body);
      const maIdx = rows.findIndex(r => sb.collectTexts(r).join(' ').includes('对话快进与自动播放'));
      assert.ok(maIdx >= 0, 'msgAssist entry present in main menu');
      for (let i = 0; i < maIdx; i++) sb.sendKey('ArrowDown');
      sb.sendKey('Enter'); // enter msgAssist
      sb.sendKey('ArrowDown'); // row 1 = autoMsgDelay
      sb.sendKey('ArrowRight'); // 1500 -> 2500
      sb.sendKey('ArrowDown'); // autoMsgDynamic
      sb.sendKey('Enter'); // true -> false
      sb.sendKey('ArrowDown'); // skipStopOnChoice
      sb.sendKey('Enter'); // true -> false
      sb.sendKey('ArrowDown'); // skipToggleKey (default r2)
      sb.sendKey('ArrowRight'); // must skip l2 (bound to autoToggleKey) -> select+r1
      sb.sendKey('ArrowDown'); // autoToggleKey (default l2)
      sb.sendKey('ArrowRight'); // must skip select+r1 (bound to skipToggleKey) -> select+r2

      const pj = JSON.parse(fs.readFileSync(path.join(appDir, 'pocketmz.json'), 'utf8'));
      assert.strictEqual(pj.autoMsgDelayMs, 2500);
      assert.strictEqual(pj.autoMsgDynamic, false);
      assert.strictEqual(pj.skipStopOnChoice, false);
      assert.strictEqual(pj.skipToggleKey, 'select+r1', 'mutual exclusion must skip l2');
      assert.strictEqual(pj.autoToggleKey, 'select+r2', 'mutual exclusion must skip select+r1');
      assert.strictEqual(pj.msgMode, undefined, 'runtime msgMode must NEVER be persisted');

      // While menu is open, gamepad toggle keys must be ignored
      sb.win.PMZ_MSG_ASSIST.setMode('off');
      sb.setPadBtn(8, true); // Select
      sb.setPadBtn(7, true); // R2 (autoToggleKey = select+r2)
      sb.pollPads();
      assert.strictEqual(sb.win.PMZ_MSG_ASSIST.getMode(), 'off', 'toggle keys ignored while menu is open');
      sb.setPadBtn(8, false);
      sb.setPadBtn(7, false);
      sb.pollPads();

      // Fresh boot loads persisted config but resets msgMode to off
      const sb2 = createMsgSandbox({ isMZ, appDir, saveDir });
      assert.strictEqual(sb2.win.PMZ_MSG_ASSIST.getMode(), 'off');
      assert.deepStrictEqual(JSON.parse(JSON.stringify(sb2.win.PMZ_MSG_ASSIST.getConfig())), {
        autoMsgDelayMs: 2500,
        autoMsgDynamic: false,
        skipStopOnChoice: false,
        skipToggleKey: 'select+r1',
        autoToggleKey: 'select+r2',
      });

      // Edge-trigger & direct switch test on sb2 (skipToggleKey='select+r1', autoToggleKey='select+r2')
      sb2.setPadBtn(8, true); // Select
      sb2.setPadBtn(5, true); // R1
      sb2.pollPads();
      assert.strictEqual(sb2.win.PMZ_MSG_ASSIST.getMode(), 'skip');
      // Holding Select+R1 across multiple polls must NOT jitter
      sb2.pollPads();
      sb2.pollPads();
      assert.strictEqual(sb2.win.PMZ_MSG_ASSIST.getMode(), 'skip', 'holding key must not jitter');
      sb2.setPadBtn(5, false);
      sb2.pollPads();

      // Direct switch skip -> auto via Select+R2 (btn 8 + btn 7)
      sb2.setPadBtn(7, true);
      sb2.pollPads();
      assert.strictEqual(sb2.win.PMZ_MSG_ASSIST.getMode(), 'auto', 'skip -> auto direct switch');
      sb2.pollPads();
      assert.strictEqual(sb2.win.PMZ_MSG_ASSIST.getMode(), 'auto', 'holding Select+R2 must not jitter');
      sb2.setPadBtn(7, false);
      sb2.pollPads();

      // Press Select+R2 again -> off
      sb2.setPadBtn(7, true);
      sb2.pollPads();
      assert.strictEqual(sb2.win.PMZ_MSG_ASSIST.getMode(), 'off', 'auto -> off');
      sb2.setPadBtn(8, false);
      sb2.setPadBtn(7, false);
      sb2.pollPads();
    } finally {
      rmrf(dir);
    }
  }
}

function testBetaToggleKeyContract() {
  const pmzrun = fs.readFileSync(path.join(REPO, 'beta', 'pmzrun.js'), 'utf8');
  assert.ok(pmzrun.includes('function checkMsgToggleKey'), 'beta/pmzrun.js must include checkMsgToggleKey');
  assert.ok(pmzrun.includes("btn === 'righttrigger'"), 'beta must handle R2 trigger/button');
  assert.ok(pmzrun.includes("btn === 'lefttrigger'"), 'beta must handle L2 trigger/button');
  assert.ok(pmzrun.includes("if (on && checkMsgToggleKey(a)) return;"), 'beta axis triggers must edge-trigger checkMsgToggleKey');
}

function main() {
  testMessageAssistMVAndMZ();
  testBetaToggleKeyContract();
  console.log('[test-message-assist] ALL PASS');
}

main();
