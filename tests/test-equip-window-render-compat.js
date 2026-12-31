#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO = path.resolve(__dirname, '..');

// 1. WLSTENCIL GL state hygiene + 30s single-variable A/B env overrides (20-render-windows.js)
{
  const rwSrc = fs.readFileSync(path.join(REPO, 'patches', 'src', 'handheld-mz', '20-render-windows.js'), 'utf8');
  const sec14Start = rwSrc.indexOf('const _winAbEnvOff =');
  assert.ok(sec14Start > 0, '20-render-windows.js must define _winAbEnvOff');
  const renderTail = rwSrc.slice(sec14Start);

  function buildWindowEnv(envVars, preGlobals) {
    const glLog = [];
    const glState = {
      stencilTest: false,
      scissorTest: false,
      clearStencilVal: 0,
      stencilRef: 0,
      clearedStencils: [],
    };
    const gl = {
      STENCIL_TEST: 0x0B90,
      SCISSOR_TEST: 0x0C11,
      STENCIL_BUFFER_BIT: 0x0400,
      EQUAL: 0x0202,
      KEEP: 0x1E00,
      ONE: 1,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      enable(cap) {
        if (cap === this.STENCIL_TEST) glState.stencilTest = true;
        if (cap === this.SCISSOR_TEST) glState.scissorTest = true;
        glLog.push(['enable', cap]);
      },
      disable(cap) {
        if (cap === this.STENCIL_TEST) glState.stencilTest = false;
        if (cap === this.SCISSOR_TEST) glState.scissorTest = false;
        glLog.push(['disable', cap]);
      },
      stencilFunc(fn, ref) {
        glState.stencilRef = ref;
        glLog.push(['stencilFunc', fn, ref]);
      },
      stencilOp() {},
      stencilMask() {},
      scissor(x, y, w, h) {
        glLog.push(['scissor', x, y, w, h]);
      },
      clearStencil(v) {
        glState.clearStencilVal = v;
        glLog.push(['clearStencil', v]);
      },
      clear(mask) {
        if (mask & this.STENCIL_BUFFER_BIT) {
          glState.clearedStencils.push({
            val: glState.clearStencilVal,
            scissored: glState.scissorTest,
          });
        }
        glLog.push(['clear', mask, glState.clearStencilVal, glState.scissorTest]);
      },
      blendFunc() {},
    };

    function AlphaFilter() { this.alpha = 1; this.enabled = true; }
    function Container() { this.children = []; this.visible = true; this.worldAlpha = 1; this.renderable = true; }
    Container.prototype.render = function(r) {
      for (const c of this.children) if (c.visible) c.render(r);
    };
    Container.prototype._render = function() {};
    function Sprite() { Container.call(this); }
    Sprite.prototype = Object.create(Container.prototype);
    function TilingSprite() { Container.call(this); }
    TilingSprite.prototype = Object.create(Container.prototype);

    function Window() {
      Container.call(this);
      this._isWindow = true;
      this.openness = 255;
      this.x = 0; this.y = 0; this.width = 200; this.height = 100;
    }
    Window.prototype = Object.create(Container.prototype);
    Window.prototype._createClientArea = function() {
      this._clientArea = new Sprite();
      this._clientArea.filters = [new AlphaFilter()];
      this._clientArea.filterArea = { x: 12, y: 12, width: 176, height: 76 };
    };
    Window.prototype._createBackSprite = function() {
      this._backSprite = new Sprite();
    };
    Window.prototype.update = function() {};
    Window.prototype.drawShape = function(graphics) {
      const x = this.x, y = this.y, width = this.width, height = this.height;
      graphics.drawRoundedRect(x, y, width, height, 0);
    };

    function WindowLayer() {
      Container.call(this);
      this.worldTransform = { a: 1, b: 0, c: 0, d: 1, tx: 4, ty: 4 };
    }
    WindowLayer.prototype = Object.create(Container.prototype);
    let stockLayerCalls = 0;
    WindowLayer.prototype.render = function() {
      stockLayerCalls++;
      // Stock marker substrings checked by Section 16
      void [
        'new PIXI.Graphics()',
        'win.drawShape(graphics)',
        'gl.stencilFunc(gl.ALWAYS, 1, ~0)',
        'graphics.render(renderer)',
        'gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)',
        '!child._isWindow && child.visible',
      ];
    };

    const renderer = {
      gl,
      resolution: 1,
      view: { width: 816, height: 624 },
      renderTexture: { current: null },
      mask: { maskStack: [] },
      framebuffer: { forceStencil() {} },
      batch: { flush() {} },
    };

    const sandbox = Object.assign({
      process: { env: Object.assign({}, envVars || {}) },
      console: { info() {} },
      TouchInput: { wheelY: 0 },
      Graphics: { app: { renderer }, frameCount: 1 },
      PIXI: {
        BLEND_MODES: { NORMAL: 0 },
        Container,
        Sprite,
        RenderTexture: { create: () => ({ width: 16, height: 16, baseTexture: { resolution: 1 }, destroy() {} }) },
        filters: { AlphaFilter },
      },
      TilingSprite,
      Window,
      Window_Scrollable: null,
      WindowLayer,
    }, preGlobals || {});
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;

    vm.runInNewContext('(function(){\n' + renderTail + '\n})();', sandbox);
    return { sandbox, gl, glState, glLog, renderer, getStockLayerCalls: () => stockLayerCalls };
  }

  // 1a. Verify WLSTENCIL restores clearStencil(0) immediately and re-enables STENCIL_TEST across windows
  {
    const env = buildWindowEnv({});
    const layer = new env.sandbox.WindowLayer();
    const wBack = new env.sandbox.Window();
    const wFront = new env.sandbox.Window();

    let backSawStencilEnabled = false;
    let backNestedClearVal = -1;
    wFront.render = function(r) {
      // Simulate a child inside front window using PIXI StencilSystem.pop or FilterSystem.push:
      // StencilSystem.pop disables STENCIL_TEST and clears stencil BEFORE setting clearStencil(0)!
      r.gl.disable(r.gl.STENCIL_TEST);
    };
    wBack.render = function(r) {
      backSawStencilEnabled = env.glState.stencilTest;
      // Simulate Keke_MenuSkin _clientAreaKeMnsk / FilterSystem.push calling clear(STENCIL_BUFFER_BIT)
      r.gl.clear(r.gl.STENCIL_BUFFER_BIT);
      backNestedClearVal = env.glState.clearedStencils[env.glState.clearedStencils.length - 1].val;
    };

    layer.children.push(wBack, wFront);
    layer.render(env.renderer);

    assert.strictEqual(env.getStockLayerCalls(), 0, 'WLSTENCIL optimized path must run');
    assert.strictEqual(backSawStencilEnabled, true,
      'WLSTENCIL must re-enable STENCIL_TEST before each window even if previous window disabled it');
    assert.strictEqual(backNestedClearVal, 0,
      'WLSTENCIL must reset clearStencil(0) right after scissored stencil=1 punch so nested clears never fill 1');
  }

  // 1b. Verify 30-second single-variable A/B env toggles
  {
    const e1 = buildWindowEnv({ POCKETMZ_WLSTENCIL_OFF: '1' });
    assert.strictEqual(e1.sandbox.PMZ_WLSTENCIL_OFF, true);
    assert.strictEqual(e1.sandbox.PMZ_WINCLIP_OFF, undefined);
    assert.strictEqual(e1.sandbox.PMZ_BACKCACHE_OFF, undefined);
    const layer1 = new e1.sandbox.WindowLayer();
    layer1.render(e1.renderer);
    assert.strictEqual(e1.getStockLayerCalls(), 1, 'POCKETMZ_WLSTENCIL_OFF=1 must fall back to stock WindowLayer.render');

    const e2 = buildWindowEnv({ POCKETMZ_WINCLIP_OFF: '1', POCKETMZ_BACKCACHE: 'off' });
    assert.strictEqual(e2.sandbox.PMZ_WINCLIP_OFF, true);
    assert.strictEqual(e2.sandbox.PMZ_BACKCACHE_OFF, true);
    assert.strictEqual(e2.sandbox.PMZ_WLSTENCIL_OFF, undefined);

    const e3 = buildWindowEnv({ POCKETMZ_WLSTENCIL_OFF: '1' }, { PMZ_WLSTENCIL_OFF: false });
    assert.strictEqual(e3.sandbox.PMZ_WLSTENCIL_OFF, false, 'Explicit JS global boolean must take precedence over env');

    const runSh = fs.readFileSync(path.join(REPO, 'beta', 'run-pmzrun.sh'), 'utf8');
    for (const k of ['POCKETMZ_WLSTENCIL_OFF', 'POCKETMZ_WINCLIP_OFF', 'POCKETMZ_BACKCACHE_OFF',
                     'PMZ_WLSTENCIL_OFF', 'PMZ_WINCLIP_OFF', 'PMZ_BACKCACHE_OFF']) {
      assert.ok(runSh.includes(k + '="$' + k + '"'), 'beta/run-pmzrun.sh must forward ' + k);
    }
  }
}

// 2. Keke_MenuSkin _clientAreaKeMnsk empty AlphaFilter + filterArea skip (patches/src/fixes/21-filter-opt.js)
{
  const foSrc = fs.readFileSync(path.join(REPO, 'patches', 'src', 'fixes', '21-filter-opt.js'), 'utf8');
  let origAdvancedCalls = 0;

  function AlphaFilter(alpha = 1) {
    this.alpha = alpha;
    this.enabled = true;
    this.blendMode = 0;
    this.state = { blendMode: 0 };
  }
  const EMPTY_TEX = { valid: false };
  function Container() {
    this.children = [];
    this.visible = true;
    this.renderable = true;
    this.worldAlpha = 1;
    this.filters = null;
    this.filterArea = null;
    this._mask = null;
  }
  Container.prototype._render = function() {};
  Container.prototype.render = function() {};
  Container.prototype.renderAdvanced = function() {
    origAdvancedCalls++;
  };

  const sandbox = {
    process: { env: {} },
    PIXI: {
      BLEND_MODES: { NORMAL: 0, ADD: 1 },
      Texture: { EMPTY: EMPTY_TEX },
      Container,
      filters: { AlphaFilter },
    },
    registerFix: spec => {
      assert.strictEqual(spec.detect(), true);
      spec.apply();
    },
  };
  sandbox.window = sandbox;
  vm.runInNewContext(foSrc, sandbox);

  // 2a. Empty Keke_MenuSkin _clientAreaKeMnsk (Texture.EMPTY, children=[], AlphaFilter, non-null filterArea) -> SKIP FBO
  const clientKe = new Container();
  clientKe._texture = EMPTY_TEX;
  clientKe.filters = [new AlphaFilter(1)];
  clientKe.filterArea = { x: 316, y: 124, width: 496, height: 292 };
  origAdvancedCalls = 0;
  clientKe.renderAdvanced({});
  assert.strictEqual(origAdvancedCalls, 0,
    'Empty _clientAreaKeMnsk with AlphaFilter and filterArea must skip redundant offscreen FBO pass');

  // 2b. Once a visible rect-skin child is added into _clientAreaKeMnsk -> MUST run stock FilterSystem (filterArea clip!)
  const rectSkinChild = new Container();
  rectSkinChild._texture = { valid: true };
  clientKe.children.push(rectSkinChild);
  origAdvancedCalls = 0;
  clientKe.renderAdvanced({});
  assert.strictEqual(origAdvancedCalls, 1,
    'Non-empty _clientAreaKeMnsk with filterArea must use stock renderAdvanced so filterArea clipping applies');

  // 2c. If all children are hidden (visible = false) and own texture is empty -> SKIP FBO
  rectSkinChild.visible = false;
  origAdvancedCalls = 0;
  clientKe.renderAdvanced({});
  assert.strictEqual(origAdvancedCalls, 0,
    'Container with only hidden children and empty texture must skip AlphaFilter FBO pass');

  // 2d. Sprite with its own valid texture + filterArea -> MUST run stock renderAdvanced
  const selfSprite = new Container();
  selfSprite._texture = { valid: true };
  selfSprite.filters = [new AlphaFilter(1)];
  selfSprite.filterArea = { x: 0, y: 0, width: 100, height: 100 };
  origAdvancedCalls = 0;
  selfSprite.renderAdvanced({});
  assert.strictEqual(origAdvancedCalls, 1,
    'Sprite with own valid texture and filterArea must not be treated as empty');
}

console.log('test-equip-window-render-compat: ALL PASSED');
