'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO = path.resolve(__dirname, '..');

function loadDomMediaSandbox() {
  const domMediaSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '20-dom-media.js'), 'utf8');
  const imeCalls = [];
  const sandbox = {
    path,
    Buffer,
    Promise,
    Uint8Array,
    ArrayBuffer,
    Map,
    Set,
    URL: {},
    proc: { pid: 1, env: {} },
    pmz: {},
    log: () => {},
    warnOnce: () => {},
    compat: () => {},
    noop: () => {},
    enqueueScript: () => {},
    MEDIA_UNSUPPORTED: /\.(wma|avi)$/i,
    resolvePath: p => String(p),
    nowMs: () => Date.now(),
    _spk: null,
    clearTimeout,
    setTimeout,
    setImmediate,
    otherErrors: [],
    doc: { activeElement: null },
    glInfo: { drawableWidth: 640, drawableHeight: 480 },
    webgl: { computeDisplayRect: () => ({ left: 0, top: 0, width: 640, height: 480 }) },
    currentDisplayMode: () => 'fit',
    PMZRT_DIR: path.join(REPO, 'beta', 'pmzrt'),
    require: () => ({
      create: () => ({
        HTMLCanvasElement: class {},
        CanvasRenderingContext2D: class {},
        ImageData: class {},
        CanvasGradient: class {},
        CanvasPattern: class {},
        FontFace: class {},
        dropImageSurface: () => {},
      }),
    }),
    createMainGL: () => ({}),
    vfs: {
      readFile: (_p, cb) => cb(null, Buffer.alloc(0)),
      exists: () => false,
    },
    __pmzOpenIme: (el) => { imeCalls.push(el); return true; },
  };
  sandbox.window = sandbox;
  sandbox.global = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(domMediaSrc + '\nglobalThis.__FakeElement = FakeElement;\nglobalThis.__ids = ids;\n', sandbox);
  return { FakeElement: sandbox.__FakeElement, ids: sandbox.__ids, imeCalls, window: sandbox.window };
}

function loadPluginFixesEnv(opts = {}) {
  const src = fs.readFileSync(path.join(REPO, 'patches', 'PocketMZ_PluginFixes.js'), 'utf8');
  const pushed = [];
  const varMap = Object.assign({}, opts.vars || {});
  const switchMap = Object.assign({}, opts.switches || {});
  const plugins = (opts.plugins || ['111_InputForm']).map(name => ({ name, status: true, parameters: opts.params || {} }));

  const FakeSceneName = function() {};
  FakeSceneName.prototype.initialize = function() {};
  FakeSceneName.prototype.create = function() { this._editWindow = { name: () => (opts.enteredName !== undefined ? opts.enteredName : 'Alice') }; };
  FakeSceneName.prototype.start = function() {};
  FakeSceneName.prototype.update = function() {};
  FakeSceneName.prototype.onInputOk = function() {};
  FakeSceneName.prototype.terminate = function() {};
  FakeSceneName.prototype.popScene = function() { pushed.pop(); };

  const Game_Interpreter = function() {};
  Game_Interpreter.prototype.pluginCommand = function() {};

  const PluginManager = {
    _commands: Object.assign({}, opts.preRegisteredCommands || {}),
    parameters: (name) => (name === '111_InputForm' ? (opts.params || {}) : {}),
    registerCommand(pluginName, commandName, func) {
      this._commands[pluginName + ':' + commandName] = func;
    },
  };

  const Input = { form_mode: false };
  const SceneManager = {
    _nextArgs: null,
    push(cls) { pushed.push(cls); },
    prepareNextScene(...args) { this._nextArgs = args; },
  };
  const Utils = { RPGMAKER_NAME: opts.engine || 'MZ' };
  const $gameVariables = {
    value: id => (id in varMap ? varMap[id] : 0),
    setValue: (id, v) => { varMap[id] = v; },
  };
  const $gameSwitches = {
    value: id => !!switchMap[id],
    setValue: (id, v) => { switchMap[id] = !!v; },
  };
  const actorMap = opts.actors || {};
  const $gameActors = {
    actor: id => actorMap[id] || null,
  };

  const sandbox = {
    console,
    process: { env: Object.assign({}, opts.env || {}) },
    $plugins: plugins,
    $dataSystem: { variables: opts.varNames || ['', 'NameVar'] },
    $gameVariables,
    $gameSwitches,
    $gameActors,
    Utils,
    Input,
    PluginManager,
    SceneManager,
    Scene_Name: FakeSceneName,
    Game_Interpreter,
    document: {
      createElement: () => ({ tagName: 'INPUT' }),
    },
    setTimeout,
    clearTimeout,
  };
  sandbox.window = sandbox;
  sandbox.global = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox);
  return {
    sandbox,
    pushed,
    varMap,
    switchMap,
    Input,
    PluginManager,
    SceneManager,
    Scene_Name: FakeSceneName,
    Game_Interpreter,
  };
}

// Test A: 20-dom-media.js setAttribute/removeAttribute + innerHTML <input> parsing -> focus() -> __pmzOpenIme
{
  const { FakeElement, ids, imeCalls } = loadDomMediaSandbox();
  const container = new FakeElement('div');
  container.innerHTML = '<input id="if_text" type="text" maxlength="12" value="hi" placeholder="name" disabled readonly><input type="submit" value="OK">';
  assert.strictEqual(container.children.length, 2, 'innerHTML should parse both inputs');
  const inp = ids.if_text;
  assert.ok(inp, 'parsed input should register in ids');
  assert.strictEqual(inp.value, 'hi');
  assert.strictEqual(inp.maxLength, 12);
  assert.strictEqual(inp.disabled, true);
  assert.strictEqual(inp.readOnly, true);
  assert.strictEqual(inp.placeholder, 'name');

  inp.removeAttribute('disabled');
  inp.removeAttribute('readonly');
  assert.strictEqual(inp.disabled, false);
  assert.strictEqual(inp.readOnly, false);

  inp.setAttribute('value', 'updated');
  inp.setAttribute('maxlength', '16');
  assert.strictEqual(inp.value, 'updated');
  assert.strictEqual(inp.maxLength, 16);

  inp.focus();
  assert.strictEqual(imeCalls.length, 1, 'focus() on parsed input should trigger __pmzOpenIme');
  assert.strictEqual(imeCalls[0], inp);

  // Disabled input must not open IME
  inp.setAttribute('disabled', 'disabled');
  inp.focus();
  assert.strictEqual(imeCalls.length, 1, 'disabled input must not open IME');
}

// Test B: 16-generic-ime.js Input.form_mode suspension, Event methods, and submit.click fallback guard
{
  const env = loadPluginFixesEnv({ plugins: [] });
  assert.strictEqual(typeof env.sandbox.__pmzOpenIme, 'function', '__pmzOpenIme should be installed');

  const { FakeElement } = loadDomMediaSandbox();
  const form = new FakeElement('form');
  const inp = new FakeElement('input');
  const sub = new FakeElement('input');
  sub.setAttribute('type', 'submit');
  let subClicks = 0;
  sub.click = () => { subClicks++; };
  form.appendChild(inp);
  form.appendChild(sub);

  let stopPropOk = false;
  let preventDefaultOk = false;
  inp.addEventListener('keydown', e => {
    assert.strictEqual(e.keyCode, 13);
    assert.strictEqual(e.bubbles, true);
    assert.strictEqual(e.cancelable, true);
    e.stopPropagation();
    e.preventDefault();
    stopPropOk = e._stopProp === true;
    preventDefaultOk = e.defaultPrevented === true;
  });

  env.Input.form_mode = true;
  assert.strictEqual(env.sandbox.__pmzOpenIme(inp), true);
  assert.strictEqual(env.pushed[0], env.Scene_Name);

  const sn = new env.Scene_Name();
  sn.create();
  sn.start();
  assert.strictEqual(env.Input.form_mode, false, 'Scene_Name.start should clear Input.form_mode');
  env.Input.form_mode = true;
  sn.update();
  assert.strictEqual(env.Input.form_mode, false, 'Scene_Name.update should keep Input.form_mode false');

  sn.onInputOk();
  assert.strictEqual(stopPropOk, true);
  assert.strictEqual(preventDefaultOk, true);
  assert.strictEqual(inp.value, 'Alice');
  assert.strictEqual(subClicks, 0, 'submit.click must NOT fire when keydown called stopPropagation/preventDefault');

  // Now test submit.click fallback when keydown is NOT stopped
  const inp2 = new FakeElement('input');
  const form2 = new FakeElement('form');
  const sub2 = new FakeElement('button');
  sub2.setAttribute('type', 'submit');
  let sub2Clicks = 0;
  sub2.click = () => { sub2Clicks++; };
  form2.appendChild(inp2);
  form2.appendChild(sub2);
  let sawKeyup = false;
  inp2.addEventListener('keyup', e => { if (e.keyCode === 13) sawKeyup = true; });
  assert.strictEqual(env.sandbox.__pmzOpenIme(inp2), true);
  const sn2 = new env.Scene_Name();
  sn2.create();
  sn2.onInputOk();
  assert.strictEqual(sawKeyup, true);
  assert.strictEqual(sub2Clicks, 1, 'submit.click fallback should fire when keydown is not stopped');
}

// Test C: MZ 111_InputForm PluginManager.registerCommand("111_InputForm", "show") (post- and pre-registered)
{
  // C1: post-registered via PluginManager.registerCommand
  const env1 = loadPluginFixesEnv({
    engine: 'MZ',
    plugins: ['111_InputForm'],
    vars: { 7: 'OldVal' },
    enteredName: 'Kana',
  });
  let origCalled = false;
  env1.PluginManager.registerCommand('111_InputForm', 'show', () => { origCalled = true; });
  env1.Input.form_mode = true;
  env1.PluginManager._commands['111_InputForm:show'].call(new env1.Game_Interpreter(), {
    variables_id: '7',
    max_count: '10',
    placeholder: '$',
  });
  assert.strictEqual(origCalled, false, 'original DOM 111_InputForm:show must be intercepted');
  assert.strictEqual(env1.Input.form_mode, false, 'Input.form_mode must not stay true');
  assert.strictEqual(env1.pushed[0], env1.Scene_Name);
  assert.deepStrictEqual(env1.SceneManager._nextArgs, [0, 10]);

  const sn = new env1.Scene_Name();
  sn.create();
  sn.onInputOk();
  assert.strictEqual(env1.varMap[7], 'Kana');

  // C2: pre-registered in PluginManager._commands before PocketMZ_PluginFixes loads
  let preOrigCalled = false;
  const env2 = loadPluginFixesEnv({
    engine: 'MZ',
    plugins: ['111_InputForm'],
    vars: { 3: '' },
    enteredName: 'Mio',
    preRegisteredCommands: {
      '111_InputForm:show': () => { preOrigCalled = true; },
    },
  });
  env2.PluginManager._commands['111_InputForm:show'].call(new env2.Game_Interpreter(), {
    variables_id: 3,
    max_count: 6,
    placeholder: 'Default',
  });
  assert.strictEqual(preOrigCalled, false, 'pre-registered 111_InputForm:show must be replaced');
  assert.strictEqual(env2.pushed[0], env2.Scene_Name);
  const sn2 = new env2.Scene_Name();
  sn2.create();
  sn2.onInputOk();
  assert.strictEqual(env2.varMap[3], 'Mio');
}

// Test D: MV 111_InputForm Game_Interpreter.prototype.pluginCommand regression check
{
  const env = loadPluginFixesEnv({
    engine: 'MV',
    plugins: ['111_InputForm'],
    params: { 'Switch ID Selected OK': '12' },
    vars: { 5: 'Init' },
    enteredName: 'Ren',
  });
  const interp = new env.Game_Interpreter();
  interp.pluginCommand('InputForm', ['v=5;max=8']);
  assert.strictEqual(env.pushed[0], env.Scene_Name);
  assert.deepStrictEqual(env.SceneManager._nextArgs, [0, 8]);
  const sn = new env.Scene_Name();
  sn.create();
  sn.onInputOk();
  assert.strictEqual(env.varMap[5], 'Ren');
  assert.strictEqual(env.switchMap[12], true);
}

console.log('[test-ime-input-form] ALL PASS (4 suites)');
