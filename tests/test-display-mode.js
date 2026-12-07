'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const webgl = require(path.join(REPO, 'beta', 'pmzrt', 'webgl.js'));

function findBash() {
  for (const cand of [process.env.BASH, 'bash', 'C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe']) {
    if (!cand) continue;
    try {
      const out = execFileSync(cand, ['-c', 'echo ok'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      if (out.trim() === 'ok') return cand;
    } catch (_) {}
  }
  return null;
}

// a. 4 screen resolutions x 2 game resolutions across fit / cover / integer
(function testDisplayMatrix() {
  const screens = [
    [640, 480],
    [1024, 768],
    [1920, 1080],
    [2560, 1440],
  ];
  const games = [
    [816, 624],
    [640, 480],
  ];

  for (const [dw, dh] of screens) {
    for (const [gw, gh] of games) {
      // fit
      const fit = webgl.computeDisplayRect(dw, dh, gw, gh, gw, gh, 'fit');
      const sFit = Math.min(dw / gw, dh / gh);
      assert.strictEqual(fit.effectiveMode, 'fit');
      assert.strictEqual(fit.sampling, 'linear');
      assert.strictEqual(Math.round(fit.width), Math.round(gw * sFit));
      assert.strictEqual(Math.round(fit.height), Math.round(gh * sFit));
      assert(Math.abs((fit.left * 2 + fit.width) - dw) < 0.01, 'fit horizontally centered');
      assert(Math.abs((fit.top * 2 + fit.height) - dh) < 0.01, 'fit vertically centered');

      // cover (stretch fill)
      const cov = webgl.computeDisplayRect(dw, dh, gw, gh, gw, gh, 'cover');
      assert.strictEqual(cov.effectiveMode, 'cover');
      assert.strictEqual(cov.sampling, 'linear');
      assert.strictEqual(cov.left, 0);
      assert.strictEqual(cov.top, 0);
      assert.strictEqual(cov.width, dw);
      assert.strictEqual(cov.height, dh);
      assert(Math.abs(cov.sx - dw / gw) < 1e-9);
      assert(Math.abs(cov.sy - dh / gh) < 1e-9);

      // integer
      const expK = Math.floor(Math.min(dw / gw, dh / gh));
      const intg = webgl.computeDisplayRect(dw, dh, gw, gh, gw, gh, 'integer');
      if (expK >= 1) {
        assert.strictEqual(intg.effectiveMode, 'integer');
        assert.strictEqual(intg.k, expK);
        assert.strictEqual(intg.sampling, 'nearest');
        assert.strictEqual(intg.width, gw * expK);
        assert.strictEqual(intg.height, gh * expK);
        assert.strictEqual(intg.left, (dw - gw * expK) / 2);
        assert.strictEqual(intg.top, (dh - gh * expK) / 2);
      } else {
        // fallback to fit when screen < game (e.g. 640x480 screen with 816x624 game)
        assert.strictEqual(intg.effectiveMode, 'fit');
        assert.strictEqual(intg.k, 0);
        assert.strictEqual(intg.sampling, 'linear');
        assert.strictEqual(Math.round(intg.width), Math.round(fit.width));
      }
    }
  }
})();

// b & c. NW.js patch: cover & integer pageToCanvasX/Y accuracy + renderScale downsampling with integer k
(function testNwPatchAndCoords() {
  const src = fs.readFileSync(path.join(REPO, 'patches', 'src', 'common', 'viewport-stretch.js'), 'utf8');
  const canvas = {
    width: 408, height: 312, // simulated renderScale=0.5 downsampled buffer for 816x624 game
    style: {},
    getBoundingClientRect() {
      return {
        left: parseFloat(this.style.left) || 0,
        top: parseFloat(this.style.top) || 0,
        width: parseFloat(this.style.width) || 0,
        height: parseFloat(this.style.height) || 0,
      };
    },
  };
  const body = { style: {} };
  const doc = { documentElement: { style: {} }, body };
  const Graphics = {
    _width: 816,
    _height: 624,
    _canvas: canvas,
    _realScale: 1,
    _stretchWidth() { return sandbox.window.innerWidth; },
    _stretchHeight() { return sandbox.window.innerHeight; },
    _updateAllElements() {
      this._updateRealScale();
      this._centerElement(this._canvas);
    },
  };
  const sandbox = {
    window: {
      innerWidth: 1920,
      innerHeight: 1080,
      addEventListener() {},
      Graphics,
      process: { env: { POCKETMZ_DISPLAY_MODE: 'fit' } },
    },
    document: doc,
    Graphics,
    Input: { keyMapper: {} },
    process: { env: { POCKETMZ_DISPLAY_MODE: 'fit' } },
  };
  sandbox.window.window = sandbox.window;
  vm.runInNewContext('(function(){\n' + src + '\n})();', sandbox);

  // Switch to cover on 1920x1080 with 816x624 game (non-uniform stretch)
  sandbox.window.PMZ_applyDisplayMode('cover');
  assert.strictEqual(canvas.style.left, '0px');
  assert.strictEqual(canvas.style.top, '0px');
  assert.strictEqual(canvas.style.width, '1920px');
  assert.strictEqual(canvas.style.height, '1080px');
  assert.strictEqual(body.style.overflow, 'hidden');
  assert.strictEqual(canvas.style.imageRendering, 'auto');

  // Verify non-uniform pageToCanvasX/Y within <= 1px
  assert(Math.abs(Graphics.pageToCanvasX(0) - 0) <= 1);
  assert(Math.abs(Graphics.pageToCanvasY(0) - 0) <= 1);
  assert(Math.abs(Graphics.pageToCanvasX(960) - 408) <= 1);
  assert(Math.abs(Graphics.pageToCanvasY(540) - 312) <= 1);
  assert(Math.abs(Graphics.pageToCanvasX(1920) - 816) <= 1);
  assert(Math.abs(Graphics.pageToCanvasY(1080) - 624) <= 1);

  // Switch to integer on 1920x1080 with 816x624 (k=1) and 640x480 (k=2)
  sandbox.window.PMZ_applyDisplayMode('integer');
  assert.strictEqual(canvas.style.width, '816px');
  assert.strictEqual(canvas.style.height, '624px');
  assert.strictEqual(canvas.style.left, '552px');
  assert.strictEqual(canvas.style.top, '228px');
  assert.strictEqual(canvas.style.imageRendering, 'pixelated');
  assert(Math.abs(Graphics.pageToCanvasX(552) - 0) <= 1);
  assert(Math.abs(Graphics.pageToCanvasY(228) - 0) <= 1);
  assert(Math.abs(Graphics.pageToCanvasX(552 + 408) - 408) <= 1);
  assert(Math.abs(Graphics.pageToCanvasY(228 + 312) - 312) <= 1);

  // 2560x1440 with 640x480 -> k=3 (1920x1440) even when canvas buffer is downsampled
  sandbox.window.innerWidth = 2560;
  sandbox.window.innerHeight = 1440;
  Graphics._width = 640;
  Graphics._height = 480;
  canvas.width = 320;
  canvas.height = 240;
  Graphics._updateAllElements();
  assert.strictEqual(canvas.style.width, '1920px');
  assert.strictEqual(canvas.style.height, '1440px');
  assert.strictEqual(canvas.style.left, '320px');
  assert.strictEqual(canvas.style.top, '0px');
  assert(Math.abs(Graphics.pageToCanvasX(320 + 960) - 320) <= 1);
  assert(Math.abs(Graphics.pageToCanvasY(720) - 240) <= 1);
})();

// c2. WebGLRenderingContext _map & clearPendingLetterbox with downsampled canvas buffer
(function testWebGLMapAndClear() {
  const calls = [];
  const fakePmz = {
    getIntegerv: () => [0],
    getFloatv: () => new Float32Array([0.1, 0.2, 0.3, 1.0]),
    getBooleanv: () => [0],
    getString: () => 'FakeGL',
    getShaderPrecisionFormat: () => [23, 23, 127],
    viewport: (...a) => calls.push(['viewport', ...a]),
    scissor: (...a) => calls.push(['scissor', ...a]),
    isEnabled: () => true,
    disable: c => calls.push(['disable', c]),
    enable: c => calls.push(['enable', c]),
    clearColor: (...a) => calls.push(['clearColor', ...a]),
    clear: m => calls.push(['clear', m]),
    bindFramebuffer: (...a) => calls.push(['bindFb', ...a]),
  };
  // 1920x1080 screen, 640x480 logical game, downsampled 320x240 buffer
  const gl = new webgl.WebGLRenderingContext(
    { width: 320, height: 240 },
    {},
    {
      pmz: fakePmz,
      drawableWidth: 1920,
      drawableHeight: 1080,
      displayMode: 'integer',
      getLogicSize: () => ({ width: 640, height: 480 }),
    }
  );
  // k = floor(min(1920/640, 1080/480)) = 2 -> target 1280x960 at (320, 60)
  assert.deepStrictEqual(gl._map(0, 0, 320, 240), [320, 60, 1280, 960]);

  // Switch to cover -> 1920x1080 at (0,0), sets _clearFrames = 3
  gl.setDisplayMode('cover');
  assert.deepStrictEqual(gl._map(0, 0, 320, 240), [0, 0, 1920, 1080]);
  assert.strictEqual(gl._clearFrames, 3);
  calls.length = 0;
  gl.clearPendingLetterbox();
  assert.strictEqual(gl._clearFrames, 2);
  assert(calls.some(c => c[0] === 'viewport' && c[1] === 0 && c[2] === 0 && c[3] === 1920 && c[4] === 1080));
  assert(calls.some(c => c[0] === 'clear'));
  gl.clearPendingLetterbox();
  gl.clearPendingLetterbox();
  assert.strictEqual(gl._clearFrames, 0);
})();

// d. Priority chain: POCKETMZ_ES_DISPLAY_MODE > pocketmz.json > env > settings.json > fit
(function testPriorityChain() {
  const bash = findBash();
  if (!bash) return;
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pmz-disp-'));
  try {
    const rz = path.join(tmp, 'rz');
    const gameDir = path.join(rz, 'games', 'g1', 'game');
    fs.mkdirSync(gameDir, { recursive: true });
    const runSh = fs.readFileSync(path.join(REPO, 'beta', 'run-pmzrun.sh'), 'utf8');
    // Extract displayMode priority snippet from beta/run-pmzrun.sh and verify in bash
    const snippetMatch = runSh.match(/if \[ -z "\$POCKETMZ_ES_DISPLAY_MODE" \]; then[\s\S]*?POCKETMZ_DISPLAY_MODE="\$\{POCKETMZ_DISPLAY_MODE:-fit\}"/);
    assert(snippetMatch, 'displayMode priority snippet present in beta/run-pmzrun.sh');
    const snippet = snippetMatch[0];
    const runCheck = (envExtra, settingsObj, gameJsonObj, gameEnvText) => {
      fs.writeFileSync(path.join(rz, 'settings.json'), JSON.stringify(settingsObj || {}));
      if (gameJsonObj) fs.writeFileSync(path.join(gameDir, 'pocketmz.json'), JSON.stringify(gameJsonObj));
      else if (fs.existsSync(path.join(gameDir, 'pocketmz.json'))) fs.unlinkSync(path.join(gameDir, 'pocketmz.json'));
      const envFile = path.join(rz, 'games', 'g1', 'env');
      if (gameEnvText) fs.writeFileSync(envFile, gameEnvText);
      else if (fs.existsSync(envFile)) fs.unlinkSync(envFile);

      const rzPosix = rz.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase());
      const gPosix = path.join(rz, 'games', 'g1').replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase());
      const script = [
        `RZ="${rzPosix}"`,
        `G="${gPosix}"`,
        `[ -f "$G/env" ] && { set -a; . "$G/env"; set +a; }`,
        snippet,
        `printf '%s' "$POCKETMZ_DISPLAY_MODE"`,
      ].join('\n');
      return execFileSync(bash, ['-c', script], {
        encoding: 'utf8',
        env: Object.assign({ PATH: process.env.PATH }, envExtra),
      });
    };

    assert.strictEqual(runCheck({}, {}, null, ''), 'fit', 'default fit');
    assert.strictEqual(runCheck({}, { displayMode: 'cover' }, null, ''), 'cover', 'settings.json wins over default');
    assert.strictEqual(runCheck({}, { displayMode: 'cover' }, null, 'POCKETMZ_DISPLAY_MODE=integer\n'), 'integer', 'env wins over settings.json');
    assert.strictEqual(runCheck({}, { displayMode: 'cover' }, { displayMode: 'fit' }, 'POCKETMZ_DISPLAY_MODE=integer\n'), 'fit', 'pocketmz.json wins over env & settings.json');
    assert.strictEqual(runCheck({ POCKETMZ_ES_DISPLAY_MODE: 'cover' }, { displayMode: 'fit' }, { displayMode: 'integer' }, 'POCKETMZ_DISPLAY_MODE=fit\n'), 'cover', 'ES override wins over all');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})();

console.log('test-display-mode ok');
