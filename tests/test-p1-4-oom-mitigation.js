'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO = path.resolve(__dirname, '..');

// a & b. Test 20-dom-media.js VFS read concurrency limit (<=6), error/throw safety, and URL.revokeObjectURL
async function testDomMediaQueueAndBlob() {
  const domMediaSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '20-dom-media.js'), 'utf8');
  let inflight = 0;
  let maxInflight = 0;
  const pending = [];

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
    addL: (o, t, f) => { const ls = o._ls || (o._ls = {}); (ls[t] || (ls[t] = [])).push(f); },
    fire: (o, t, ev) => { for (const f of ((o && o._ls && o._ls[t]) || [])) f.call(o, ev); },
    MEDIA_UNSUPPORTED: /\.(wma|avi)$/i,
    resolvePath: p => String(p),
    nowMs: () => Date.now(),
    _spk: null,
    clearTimeout,
    setTimeout,
    setImmediate,
    c2d: {
      HTMLCanvasElement: class {},
      CanvasRenderingContext2D: class {},
      ImageData: class {},
      CanvasGradient: class {},
      CanvasPattern: class {},
      FontFace: class {},
      dropImageSurface: () => {},
      create: () => ({
        HTMLCanvasElement: class {},
        CanvasRenderingContext2D: class {},
        ImageData: class {},
        CanvasGradient: class {},
        CanvasPattern: class {},
        FontFace: class {},
        dropImageSurface: () => {},
      }),
    },
    PMZRT_DIR: path.join(REPO, 'beta', 'pmzrt'),
    require: () => ({ create: sandbox.c2d.create }),
    createMainGL: () => ({}),
    canvasReg: { register: () => {} },
    imageReg: { register: () => {} },
    acct: { canvasCount: 0, canvasLive: 0, canvasEver: 0, imageCount: 0, imageLive: 0, imageEver: 0 },
    otherErrors: [],
    doc: {},
    winListeners: {},
    glInfo: { drawableWidth: 640, drawableHeight: 480 },
    mainCanvas: null,
    WebAssembly: {},
    DOMParser: class { parseFromString() { return {}; } },
    vfs: {
      existsSync: () => false,
      readFile: (p, cb) => {
        if (String(p).includes('sync-throw')) {
          throw new Error('sync boom');
        }
        inflight++;
        if (inflight > maxInflight) maxInflight = inflight;
        pending.push({ p, cb });
      },
    },
  };

  vm.runInNewContext(domMediaSrc + '\nthis.FakeXHR = FakeXHR; this.FakeBlob = FakeBlob; this.blobs = blobs;', sandbox);

  // Fire 50 concurrent async reads via FakeXHR + fakeFetch
  let completed = 0;
  let errors = 0;
  const results = [];
  for (let i = 0; i < 50; i++) {
    const url = i === 7 ? 'sync-throw-' + i + '.png' : i % 10 === 0 ? 'fail-' + i + '.png' : 'ok-' + i + '.png';
    const xhr = new sandbox.FakeXHR();
    xhr.open('GET', url);
    xhr.responseType = 'arraybuffer';
    xhr.addEventListener('load', () => { completed++; results.push(i); });
    xhr.addEventListener('error', () => { completed++; errors++; results.push(i); });
    xhr.send();
  }

  // Pump async completions batch by batch, ensuring inflight <= 6 at every step
  while (pending.length > 0) {
    assert(inflight <= 6, 'inflight must not exceed 6, got ' + inflight);
    const batch = pending.splice(0, pending.length);
    for (const item of batch) {
      inflight--;
      if (String(item.p).includes('fail-')) {
        const err = new Error('ENOENT');
        err.code = 'ENOENT';
        item.cb(err);
      } else {
        item.cb(null, Buffer.from([1, 2, 3, 4]));
      }
    }
  }

  assert.strictEqual(maxInflight, 6, 'maxInflight should hit cap 6, got ' + maxInflight);
  assert.strictEqual(inflight, 0, 'all slots released');
  assert.strictEqual(completed, 50, 'all 50 requests finished');
  assert.strictEqual(errors, 6, '1 sync-throw + 5 fail requests errored cleanly');

  // Verify URL.createObjectURL & revokeObjectURL clean up FakeBlob reference
  const blob = new sandbox.FakeBlob([new Uint8Array([9, 8, 7, 6])], { type: 'image/png' });
  const blobUrl = sandbox.URL.createObjectURL(blob);
  assert.strictEqual(sandbox.blobs.size, 1);
  sandbox.URL.revokeObjectURL(blobUrl);
  assert.strictEqual(sandbox.blobs.size, 0);
}

// c. Test PocketMZ_PluginFixes.js intercepts LL_StandingPictureMV's 585 Scene_Boot preloads
function testPluginFixesLlStandingPicture() {
  const fixesCode = fs.readFileSync(path.join(REPO, 'patches', 'PocketMZ_PluginFixes.js'), 'utf8');
  let sysLoaded = 0;
  let picLoaded = [];

  const emptyBmp = { isReady: () => true, isError: () => false, width: 1, height: 1, baseTexture: {}, addLoadListener(fn) { if (typeof fn === 'function') fn(this); } };
  const ImageManager = {
    loadSystem: (name) => { sysLoaded++; return { isReady: () => true, name }; },
    loadPicture: (name) => { picLoaded.push(name); return { isReady: () => true, name }; },
    loadEmptyBitmap: () => emptyBmp,
  };

  function Scene_Boot() {}
  Scene_Boot.loadSystemImages = function() {
    ImageManager.loadSystem('Window');
  };
  Scene_Boot.prototype.loadSystemImages = function() {
    Scene_Boot.loadSystemImages();
  };

  // Simulate LL_StandingPictureMV hooking Scene_Boot.loadSystemImages with 585 pictures
  const sPictures = JSON.stringify(Array.from({ length: 585 }, (_, i) => JSON.stringify({ id: String(i + 1), imageName: 'standing_' + i })));
  const _origBootLoad = Scene_Boot.loadSystemImages;
  Scene_Boot.loadSystemImages = function() {
    _origBootLoad.call(this);
    for (let i = 0; i < 585; i++) {
      ImageManager.loadPicture('standing_' + i);
    }
  };

  const ctx = {
    console,
    process: { env: {} },
    Utils: { RPGMAKER_NAME: 'MV' },
    $plugins: [{ name: 'LL_StandingPictureMV', status: true, parameters: { catheBootPicture: 'true', sPictures } }],
    PluginManager: { _parameters: { ll_standingpicturemv: { catheBootPicture: 'true', sPictures } } },
    ImageManager,
    Scene_Boot,
    window: null,
  };
  ctx.window = ctx;

  vm.runInNewContext(fixesCode, ctx);

  // catheBootPicture parameter forced false
  assert.strictEqual(ctx.PluginManager._parameters.ll_standingpicturemv.catheBootPicture, 'false');

  // Run Scene_Boot.loadSystemImages(): system images must load, 585 standing pictures must be blocked
  Scene_Boot.loadSystemImages();
  assert.strictEqual(sysLoaded, 1, 'Scene_Boot system image load preserved');
  assert.strictEqual(picLoaded.length, 0, '585 boot standing pictures intercepted');

  // After Scene_Boot finishes, normal on-demand ImageManager.loadPicture works normally
  const onDemand = ImageManager.loadPicture('standing_42');
  assert.deepStrictEqual(picLoaded, ['standing_42']);
  assert.strictEqual(onDemand.name, 'standing_42');
}

(async function main() {
  await testDomMediaQueueAndBlob();
  testPluginFixesLlStandingPicture();
  console.log('test-p1-4-oom-mitigation ok');
})().catch(e => {
  console.error(e);
  process.exit(1);
});
