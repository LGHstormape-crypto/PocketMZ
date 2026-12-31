#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const memguard = require('../beta/pmzrt/memguard.js');
const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const Mi = 1024 * 1024;

// MZ captures bootCachePictures before the PocketMZ patch is evaluated.
// Test public and closure-private cachePictures, exception cleanup and opt-out.
function boot(exposed, optOut = false) {
  const loaded = [], logs = [];
  const params = { bootCachePictures: 'true', catheBootPicture: 'true',
    sPictures: JSON.stringify([JSON.stringify({ imageName: 'hero' })]) };
  const captured = params.bootCachePictures === 'true';
  const ImageManager = { _emptyBitmap: {}, loadPicture(name) { loaded.push(name); return name; } };
  const load = ImageManager.loadPicture;
  let batches = 0;
  const ex = { cachePictures() { batches++; ImageManager.loadPicture('hero'); } };
  const cache = ex.cachePictures;
  class Scene_Boot {
    onDatabaseLoaded(fail) {
      this.ready = true;
      if (captured) ex.cachePictures();
      ImageManager.loadPicture('other');
      if (fail) throw new Error('other plugin');
      return 42;
    }
  }
  const ctx = {
    Scene_Boot, ImageManager, process: { env: { POCKETMZ_LL_BOOT_PRELOAD: optOut ? '1' : '0' } },
    hasPlugin: name => name === 'LL_StandingPicture',
    PluginManager: { _parameters: { ll_standingpicture: params } },
    console: { log: msg => logs.push(msg) },
  };
  if (exposed) ctx.ExStandingPicture = ex;
  ctx.window = ctx;
  vm.runInNewContext(source('patches/src/fixes/26-ll-standing-picture.js'), ctx);
  const scene = new Scene_Boot();
  assert.strictEqual(scene.onDatabaseLoaded(false), 42);
  assert.strictEqual(scene.ready, true);
  assert.strictEqual(params.bootCachePictures, optOut ? 'true' : 'false');
  assert.strictEqual(params.catheBootPicture, params.bootCachePictures);
  assert.deepStrictEqual(loaded, optOut ? ['hero', 'other'] : ['other']);
  assert.strictEqual(batches, exposed && !optOut ? 0 : 1);
  assert.strictEqual(logs.some(l => l.includes('onDatabaseLoaded')), !optOut);
  assert(!logs.some(l => l.includes('PictureMV')));
  assert.throws(() => scene.onDatabaseLoaded(true), /other plugin/);
  assert.strictEqual(ImageManager.loadPicture, load);
  assert.strictEqual(ex.cachePictures, cache);
  assert.strictEqual(ImageManager.loadPicture('hero'), 'hero');
  ex.cachePictures();
  assert.deepStrictEqual(loaded.slice(-2), ['hero', 'hero']);
}
boot(true);
boot(false);
boot(true, true);

function cacheTest(swapKB, dual) {
  const freed = [], destroyed = [];
  const make = name => ({
    width: 1024, height: 1024, isReady: () => true,
    _image: { _releasePix: () => freed.push(name) },
    _baseTexture: { destroy() { destroyed.push(name); this.destroyed = true; } },
    destroy() { this._baseTexture.destroy(); },
  });
  const cache = { old: make('old'), live: make('live'), next: make('next'), anim: make('anim'),
    'img/system/Window.png': make('system'), shared: make('shared'), other: make('other'),
    'img/pictures/cg.png': make('cg'), tex: make('tex'), loading: { isReady: () => false } };
  cache.shared._image = cache.other._image;
  const ctx = {
    require: () => ({ readFileSync: () => 'SwapTotal: ' + swapKB + ' kB\n' }),
    process: { env: { PMZ_DUAL_SCREEN: dual ? '1' : '0' } },
    Scene_Base: class {}, ColorFilter: class {}, Input: {}, Graphics: {},
    SceneManager: {
      _scene: { bitmap: cache.live, _bitmaps: [cache.anim], texture: { baseTexture: cache.tex._baseTexture } },
      _nextScene: { _bitmap: cache.next },
    },
    Utils: { encodeURI: encodeURIComponent }, $gameScreen: { _pictures: [{ _name: 'cg' }] },
    ImageManager: { _cache: cache }, setInterval() {}, setTimeout() {},
  };
  ctx.window = ctx;
  vm.runInNewContext(source('patches/src/handheld-mz/10-input-cache.js'), ctx);
  const expected = !swapKB || dual ? 1 : 0;
  assert.strictEqual(ctx.ImageManager.gkdTrimCache(), expected);
  assert.strictEqual(ctx.ImageManager.gkdTrimCache(0), 1 - expected);
  assert.strictEqual(ctx.ImageManager.gkdTrimCache(0), 0);
  assert.deepStrictEqual(freed, ['old']);
  assert.deepStrictEqual(destroyed, ['old']);
  assert.strictEqual(Object.keys(cache).length, 9);
  const noOwner = make('bare');
  delete noOwner.destroy;
  cache.bare = noOwner;
  assert.strictEqual(ctx.ImageManager.gkdTrimCache(0), 1);
  assert.deepStrictEqual(destroyed, ['old', 'bare']);
}
cacheTest(0, false);
cacheTest(524288, false);
cacheTest(524288, true);

// v5: reading the legacy getter is itself a regression, even if caught.
{
  const src = source('beta/src/00-config-mem.js');
  const block = src.slice(src.indexOf('let shrinkDeferred'), src.indexOf('const memGuard = memguard.'));
  const managed = [1, 2, 3];
  const budgets = [];
  let legacy = 0, flush = 0, gc = 0, trim = 0, images = 1, textures = 1;
  const renderer = {
    texture: { managedTextures: managed },
    get textureManager() { legacy++; throw Error('deprecated'); },
    textureGC: { maxIdle: 900, run() { if (textures) managed.pop(); } },
  };
  const ctx = {
    memguard, log() {}, MV: false, Graphics: { app: { renderer } },
    mainGL: { flush() { flush++; } }, global: { gc() { gc++; } }, pmz: { mallocTrim() { trim++; } },
    acct: { imageLive: 40 * Mi }, proc: { memoryUsage: () => ({ heapUsed: 20 * Mi }) },
    fs: { readFileSync: () => 'MemAvailable: 200704 kB\nSwapTotal: 0 kB\n' },
    ImageManager: { gkdTrimCache(px) { budgets.push(px); return images; } },
  };
  vm.runInNewContext(block, ctx);
  const shrink = availMB => ctx.__pmzShrinkCaches({ availMB, swapTotalMB: 0, runGc: false });
  assert.strictEqual(shrink(196).texDropped, 1);
  assert.strictEqual(renderer.textureGC.maxIdle, 900);
  textures = 0;
  assert.strictEqual(shrink(196).didGc, true, 'image eviction alone triggers GC');
  images = 0;
  textures = 1;
  assert.strictEqual(shrink(150).didGc, true, 'texture eviction alone triggers GC');
  assert.strictEqual(shrink(196).didGc, false, 'no churn when no cache changed');
  assert.deepStrictEqual(budgets, [8 * Mi, 8 * Mi, 8 * Mi, 8 * Mi]);
  assert.deepStrictEqual([legacy, flush, gc, trim], [0, 2, 3, 3]);
}

function tick(avail, swap, rebound) {
  let urgent = false, stopped = false;
  const guard = memguard.createMemGuard({
    readMemInfo: () => ({ memAvailableKB: avail * 1024, swapTotalKB: swap, swapFreeKB: swap }),
    onShrink(ev) { urgent = ev.urgent; if (rebound) avail = rebound; },
    onTerminate() { stopped = true; },
  });
  return [guard.tick(), urgent, stopped];
}
assert.deepStrictEqual(tick(196, 0), ['soft', false, false]);
assert.deepStrictEqual(tick(115, 0), ['soft', true, false]);
assert.deepStrictEqual(tick(114, 0), ['terminated', true, true]);
assert.deepStrictEqual(tick(114, 0, 160), ['soft', true, false]);
assert.deepStrictEqual(tick(100, 524288), ['soft', false, false]);
console.log('test-mz-boot-memory ok');
