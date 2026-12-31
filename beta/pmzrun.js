'use strict';
// pmzrun.js - RPG Maker MZ in plain Node (no browser): real engine + plugins + REAL PIXI renderer drawing through
// pmzrt (SDL2 window + GLES) via our WebGL1 layer (pmzrt/webgl.js). Derived from mzfloor.js (which stays as the headless reference).
// M1-3: reach the title screen on the handheld screen, hold it, take a screenshot, print stats. See run-pmzrun.sh.
// Env: GAME, HOLD (seconds on title, default 10), SHOT (png path), PMZ_GLDEBUG=1 (glGetError after every GL call), TOUCH=0.
const proc = process;
const fs = require('fs'), vm = require('vm'), path = require('path'), crypto = require('crypto');
const BETA_DIR = process.env.PMZ_BETA_DIR || __dirname;
const PMZRT_DIR = process.env.PMZ_RT_DIR || path.join(BETA_DIR, 'pmzrt');
const GAME = process.env.GAME || '/game';        // folder with js/ and data/ (MV: the thin copy's www/; run-pmzrun.sh sets it)
const GAMESRC = (() => {
  if (process.env.PMZ_GAMESRC) return process.env.PMZ_GAMESRC;
  if (GAME === '/game' && fs.existsSync('/gamesrc')) return '/gamesrc';
  if (GAME === '/game/www' && fs.existsSync('/gamesrc/www')) return '/gamesrc/www';
  return '';
})();
const SKIP_PREFIX = 'PocketMZ_';                // PocketMZ patches are dropped, except those named in PMZ_PATCHES
const KEEP_PATCHES = (process.env.PMZ_PATCHES || '').split(',').map(x => x.trim()).filter(Boolean).map(x => x.startsWith(SKIP_PREFIX) ? x : SKIP_PREFIX + x);   // e.g. PMZ_PATCHES=Handheld,PluginFixes
const PATCH_FALLBACK_DIR = process.env.PMZ_PATCHES_DIR || path.join(BETA_DIR, 'patches');   // PocketMZ_*.js that are not in the thin copy's js/plugins
const SPIKE_MS = parseFloat(proc.env.PMZ_SPIKE_MS) || 0;
const nowMs = () => Number(proc.hrtime.bigint()) / 1e6;
let _spk = null;
if (SPIKE_MS > 0) {
  const { PerformanceObserver, constants: gcConst } = require('perf_hooks');
  const gcEvents = [];
  const pendingSpikes = [];
  const dtHist = [];
  let prevEndPerf = 0;
  let readDepth = 0;
  const origReadSync = fs.readFileSync;
  fs.readFileSync = function () {
    if (readDepth++ > 0) {
      try { return origReadSync.apply(this, arguments); } finally { readDepth--; }
    }
    const t = nowMs();
    try { return origReadSync.apply(this, arguments); }
    finally { readDepth--; _spk.fsReadN++; _spk.fsReadMs += nowMs() - t; }
  };
  const gapManualWins = [];
  let inFrame = false, gapManualHit = false, gapManualMs = 0;
  if (typeof global.gc === 'function') {
    const origGc = global.gc;
    global.gc = function () {
      const t = nowMs(), ps = performance.now();
      try { return origGc.apply(this, arguments); }
      finally {
        const dur = nowMs() - t, pe = performance.now();
        if (inFrame) {
          _spk.hitGc = true;
          _spk.manualGcMs += dur;
        } else {
          gapManualHit = true;
          gapManualMs += dur;
          gapManualWins.push({ start: ps - 1, end: pe + 1 });
          if (gapManualWins.length > 64) gapManualWins.splice(0, gapManualWins.length - 32);
        }
      }
    };
  }
  const gcMinorMask = (gcConst.NODE_PERFORMANCE_GC_MINOR || 1) | (gcConst.NODE_PERFORMANCE_GC_MINOR_MARK_SWEEP || 2);
  const obs = new PerformanceObserver(list => {
    for (const e of list.getEntries()) {
      const start = e.startTime, dur = e.duration, end = start + dur;
      const kind = e.detail ? e.detail.kind : e.kind;
      const isMinor = !!(kind & gcMinorMask);
      gcEvents.push({ start, end, dur, isMinor });
    }
    if (gcEvents.length > 256) gcEvents.splice(0, gcEvents.length - 128);
  });
  try { obs.observe({ entryTypes: ['gc'] }); } catch (e) {}
  const matchGc = (rec) => {
    const winStart = rec.prevEnd || rec.pStart;
    for (let i = 0; i < gcEvents.length; i++) {
      const g = gcEvents[i];
      if (g.end < winStart || g.start > rec.pEnd) continue;
      const inFrameOv = Math.max(0, Math.min(rec.pEnd, g.end) - Math.max(rec.pStart, g.start));
      let inGapOv = rec.prevEnd ? Math.max(0, Math.min(rec.pStart, g.end) - Math.max(rec.prevEnd, g.start)) : 0;
      if (inGapOv > 0 && gapManualWins.length) {
        const gs = Math.max(rec.prevEnd, g.start), ge = Math.min(rec.pStart, g.end);
        for (let j = 0; j < gapManualWins.length; j++) {
          const w = gapManualWins[j];
          const ov = Math.max(0, Math.min(ge, w.end) - Math.max(gs, w.start));
          if (ov > 0) inGapOv = Math.max(0, inGapOv - ov);
        }
      }
      if (inFrameOv > 0) {
        if (g.isMinor) rec.scavengeMs += inFrameOv;
        else rec.markSweepMs += inFrameOv;
      }
      if (inGapOv > 0) rec.gapGcMs += inGapOv;
    }
    // prune old GC events older than earliest still-pending frame (or current pEnd)
    const cut = pendingSpikes.length ? (pendingSpikes[0].prevEnd || pendingSpikes[0].pStart) : rec.pEnd;
    while (gcEvents.length && gcEvents[0].end < cut - 50) gcEvents.shift();
    while (gapManualWins.length && gapManualWins[0].end < cut - 50) gapManualWins.shift();
  };
  const emitSpike = (rec) => {
    if (rec._flushed) return;
    rec._flushed = true;
    matchGc(rec);
    const out = {
      t: rec.t, scene: rec.scene, mapId: rec.mapId,
      changing: rec.changing ? 1 : 0, loading: rec.loading ? 1 : 0,
      drew: rec.drew,
      frameMs: +rec.frameMs.toFixed(2), dtMs: +rec.dtMs.toFixed(2),
      updN: rec.updN, updMs: +rec.updMs.toFixed(2),
      renderMs: +rec.renderMs.toFixed(2), ovRenderMs: +rec.ovRenderMs.toFixed(2), swapMs: +rec.swapMs.toFixed(2),
      nonDrawN: rec.nonDrawN, nonDrawMs: +rec.nonDrawMs.toFixed(2),
      scavengeMs: +rec.scavengeMs.toFixed(2), markSweepMs: +rec.markSweepMs.toFixed(2),
      gapGcMs: +rec.gapGcMs.toFixed(2), manualGcMs: +rec.manualGcMs.toFixed(2),
      decodePngN: rec.decodePngN, decodePngMs: +rec.decodePngMs.toFixed(2),
      decodeJpegN: rec.decodeJpegN, decodeJpegMs: +rec.decodeJpegMs.toFixed(2),
      decodeWebpN: rec.decodeWebpN, decodeWebpMs: +rec.decodeWebpMs.toFixed(2),
      fsReadN: rec.fsReadN, fsReadMs: +rec.fsReadMs.toFixed(2),
      texImageCvN: rec.texImageCvN, texImageCvMs: +rec.texImageCvMs.toFixed(2),
      texSubImageCvN: rec.texSubImageCvN, texSubImageCvMs: +rec.texSubImageCvMs.toFixed(2),
      hitGc: rec.hitGc ? 1 : 0, hitTrim: rec.hitTrim ? 1 : 0,
    };
    console.log('SPIKE ' + JSON.stringify(out));
  };
  let nonDrawN = 0, nonDrawMs = 0, ndChanging = false, ndLoading = false, prevDrawCh = false, prevDrawLd = false, ndHitGc = false, ndManualGcMs = 0, gapTrimHit = false;
  _spk = {
    updN: 0, updMs: 0, renderMs: 0, ovRenderMs: 0,
    decodePngN: 0, decodePngMs: 0, decodeJpegN: 0, decodeJpegMs: 0, decodeWebpN: 0, decodeWebpMs: 0,
    fsReadN: 0, fsReadMs: 0, texImageCvN: 0, texImageCvMs: 0, texSubImageCvN: 0, texSubImageCvMs: 0,
    hitGc: false, manualGcMs: 0, hitTrim: false,
    pStart: 0, prevEnd: 0, hooksDone: false, dtHist,
    markTrim() {
      if (inFrame) this.hitTrim = true;
      else gapTrimHit = true;
    },
    begin(pStart) {
      inFrame = true;
      this.updN = 0; this.updMs = 0; this.renderMs = 0; this.ovRenderMs = 0;
      this.decodePngN = 0; this.decodePngMs = 0; this.decodeJpegN = 0; this.decodeJpegMs = 0; this.decodeWebpN = 0; this.decodeWebpMs = 0;
      this.fsReadN = 0; this.fsReadMs = 0; this.texImageCvN = 0; this.texImageCvMs = 0; this.texSubImageCvN = 0; this.texSubImageCvMs = 0;
      this.hitGc = gapManualHit; this.manualGcMs = gapManualMs; this.hitTrim = gapTrimHit;
      gapManualHit = false; gapManualMs = 0; gapTrimHit = false;
      this.pStart = pStart;
    },
    end(pEnd, drew, frameMs, dtMs, swapMs, scene, mapId, changing, loading) {
      inFrame = false;
      if (drew && dtMs > 0 && dtMs < 5000) dtHist.push(dtMs);
      const curCh = !!changing, curLd = !!loading;
      const ownCh = curCh || ndChanging;
      const ownLd = curLd || ndLoading;
      const effCh = drew ? (ownCh || prevDrawCh) : curCh;
      const effLd = drew ? (ownLd || prevDrawLd) : curLd;
      const effHitGc = drew ? (ndHitGc || this.hitGc) : this.hitGc;
      const effManualGcMs = drew ? (ndManualGcMs + this.manualGcMs) : this.manualGcMs;
      const ndN = drew ? nonDrawN : 0;
      const ndMs = drew ? nonDrawMs : 0;
      if (drew) {
        nonDrawN = 0; nonDrawMs = 0; ndChanging = false; ndLoading = false;
        prevDrawCh = ownCh; prevDrawLd = ownLd;
        ndHitGc = false; ndManualGcMs = 0;
      } else {
        nonDrawN++; nonDrawMs += frameMs;
        if (curCh) ndChanging = true; if (curLd) ndLoading = true;
        if (this.hitGc) ndHitGc = true; ndManualGcMs += this.manualGcMs;
      }
      const isSpike = frameMs >= SPIKE_MS || (drew && dtMs >= SPIKE_MS && dtMs < 5000);
      if (isSpike) {
        const rec = {
          t: +((Date.now() - T0) / 1000).toFixed(2),
          scene, mapId, changing: effCh, loading: effLd, drew: drew ? 1 : 0,
          pStart: this.pStart, pEnd, prevEnd: prevEndPerf,
          frameMs, dtMs, updN: this.updN, updMs: this.updMs, renderMs: this.renderMs, ovRenderMs: this.ovRenderMs, swapMs,
          nonDrawN: ndN, nonDrawMs: ndMs,
          scavengeMs: 0, markSweepMs: 0, gapGcMs: 0, manualGcMs: effManualGcMs,
          decodePngN: this.decodePngN, decodePngMs: this.decodePngMs,
          decodeJpegN: this.decodeJpegN, decodeJpegMs: this.decodeJpegMs,
          decodeWebpN: this.decodeWebpN, decodeWebpMs: this.decodeWebpMs,
          fsReadN: this.fsReadN, fsReadMs: this.fsReadMs,
          texImageCvN: this.texImageCvN, texImageCvMs: this.texImageCvMs,
          texSubImageCvN: this.texSubImageCvN, texSubImageCvMs: this.texSubImageCvMs,
          hitGc: effHitGc, hitTrim: this.hitTrim, _flushed: false,
        };
        pendingSpikes.push(rec);
        const tmr = setTimeout(() => {
          const idx = pendingSpikes.indexOf(rec);
          if (idx >= 0) pendingSpikes.splice(idx, 1);
          emitSpike(rec);
        }, 0);
        if (tmr.unref) tmr.unref();
      }
      prevEndPerf = pEnd;
    },
    flushAll() {
      while (pendingSpikes.length) emitSpike(pendingSpikes.shift());
      try { obs.disconnect(); } catch (e) {}
    },
    reset() {
      dtHist.length = 0;
      pendingSpikes.length = 0;
      gcEvents.length = 0;
      gapManualWins.length = 0;
      inFrame = false;
      gapManualHit = false;
      gapManualMs = 0;
      nonDrawN = 0;
      nonDrawMs = 0;
      ndChanging = false;
      ndLoading = false;
      prevDrawCh = false;
      prevDrawLd = false;
      ndHitGc = false;
      ndManualGcMs = 0;
      gapTrimHit = false;
      prevEndPerf = performance.now();
      return +((Date.now() - T0) / 1000).toFixed(2);
    },
    summary() {
      this.flushAll();
      if (!dtHist.length) return null;
      const s = dtHist.slice().sort((a, b) => a - b);
      const q = p => +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2);
      const avg = +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(2);
      return { thresholdMs: SPIKE_MS, frames: s.length, avgMs: avg, fps: +(1000 / avg).toFixed(2), p50: q(0.5), p95: q(0.95), p99: q(0.99), maxMs: +s[s.length - 1].toFixed(2) };
    },
  };
  globalThis.__pmzSpikeReset = () => _spk.reset();
  globalThis.__pmzSpikeSummary = () => _spk.summary();
}
const vfs = require(path.join(PMZRT_DIR, 'vfs.js')).createVfs({ gameDir: GAME, srcDir: GAMESRC, patchesDir: PATCH_FALLBACK_DIR, keepPatches: KEEP_PATCHES, fsMod: fs });
const vfsFs = vfs.createFsProxy();
const MV = vfs.existsSync(path.join(GAME, 'js', 'rpg_core.js'));   // RPG Maker MV (PIXI v4, rpg_*.js) instead of MZ (PIXI v5, rmmz_*.js)
const OUT = process.env.OUT || path.join(BETA_DIR, 'pmzrun-result.txt');
const AT_SEED = process.env.PMZ_SEED || process.env.AT_SEED || '';
if (AT_SEED !== '') {
  let _s = (parseInt(AT_SEED, 10) >>> 0) || 0x9e3779b9;
  Math.random = function () {
    _s = (_s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(_s ^ (_s >>> 15), 1 | _s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const HOLD = (parseFloat(process.env.HOLD) || 10) * 1000;
const SHOT = process.env.SHOT || '/opt/beta/shots/title-beta.png';   // = /storage/pocketmz/beta/shots on the device (bind-mounted by run-pmzrun.sh)
const SHOT3 = process.env.SHOT3 || '/opt/beta/shots/map-beta.png';
const SHOT4 = process.env.SHOT4 || '/opt/beta/shots/map-beta-play.png';
const SHOT5 = process.env.SHOT5 || '/opt/beta/shots/map-beta-walk.png';
const SHOT2 = process.env.SHOT2 || SHOT.replace(/title-beta/, 'options-beta');
const GLDEBUG = process.env.PMZ_GLDEBUG === '1';
// MODE=test (default): scripted harness, physical input only logged. MODE=play: boot and run the game normally (quit: Select+Start / window close).
const PLAY = process.env.MODE === 'play';
const PROBE_FILE = process.env.PMZ_PROBE_FILE || '';
// PMZ_GUARD=1 (set by pocketmz-run.sh when the game is started on β, play mode only): runtime compatibility guard. Boot problems (uncaught error / unhandled
// rejection, a failed plugin that is not whitelisted, a GL error, no first scene after Scene_Boot within PMZ_GUARD_BOOT_SEC = 40 s) and COMPAT events during play
// (video, m4a/mp4/... files) end the run with exit code 3 after writing the reason to PMZ_FAIL_FILE; the launcher then marks the game "β not OK" and starts it on NW.js.
// PMZ_GUARD_FORCE=<text> (test): fail with that reason once the first scene is reached.
const GUARD = PLAY && process.env.PMZ_GUARD === '1';
const GUARD_BOOT_SEC = parseFloat(process.env.PMZ_GUARD_BOOT_SEC) || 40;
const GUARD_PLUGIN_OK = /^(Text2Frame)\b/;       // plugins that fail in β but are harmless (Text2Frame is a dev tool that wants require.main)
let guardBooted = false, guardFailed = false;
function guardFail(reason) {
  if (!GUARD || guardFailed) return; guardFailed = true;
  reason = String(reason).replace(/\s+/g, ' ').slice(0, 300);
  console.log('GUARD FAIL (exit 3): ' + reason);
  const f = proc.env.PMZ_FAIL_FILE; if (f) { try { fs.writeFileSync(f, reason + '\n'); } catch (e) {} }
  const t0 = Date.now(), done = () => { try { if (globalThis.localStorage && globalThis.localStorage.flush) globalThis.localStorage.flush(); } catch (_) {} try { pmz.shutdown(); } catch (e) {} proc.exit(3); };
  // a save in flight (async pako + write) is finished first, as on a normal quit
  const wait = () => { let n = 0; try { n = (pendingSaves || 0) + (activeSaveWrites || 0); } catch (e) {} if (n > 0 && Date.now() - t0 < 5000) setTimeout(wait, 50); else done(); };
  wait();
}
// Save directory (NW style: <game>/save/). Tests default to a temp dir and never touch the real one; SAVE_DIR overrides in both modes.
const SAVE_DIR = (process.env.SAVE_DIR || (PLAY ? path.join(GAME, 'save') : '/tmp/pmz-save-test')).replace(/\/*$/, '/');
const GPTK_FILE = process.env.PMZ_GPTK || '';       // fallback button map (per-game override > global default)
const USER_GPTK = process.env.PMZ_USER_GPTK || '';  // live user button map in the thin copy (/game/pocketmz.gptk), edited by PocketMZ_Menu
const pmz = require(path.join(PMZRT_DIR, 'pmzrt.node'));
const webgl = require(path.join(PMZRT_DIR, 'webgl.js'));
const memguard = require(path.join(PMZRT_DIR, 'memguard.js'));
const TOUCH = process.env.TOUCH !== '0';        // touch every page of fake canvas/image buffers so RSS counts them
// PMZ_NOQUIT=1 (autotests): pad quit combos, the PocketMZ menu's quit entry and nw.App.quit() are ignored (only a window close / MAXSEC ends the run)
const NOQUIT = process.env.PMZ_NOQUIT === '1';
// PocketMZ_Debug (REPL) / PMZ_GLOBAL_REQUIRE=1: a global `require` (not `process`: Utils.isNwjs() stays false) like NW.js has it, for the injected autotest driver
const GLOBAL_REQUIRE = process.env.PMZ_GLOBAL_REQUIRE === '1' || KEEP_PATCHES.includes('PocketMZ_Debug');
const T0 = Date.now();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1) + 's', ...a);

// ---------- memory measurement ----------
const acct = { canvasLive: 0, canvasCount: 0, imageLive: 0, imageCount: 0, canvasEver: 0, imageEver: 0, blobCount: 0, blobBytes: 0 };
const failedPlugins = [], loadedPlugins = [], otherErrors = [];
function readProc() {
  const r = {};
  try {
    for (const l of fs.readFileSync('/proc/self/status', 'utf8').split('\n')) {
      const m = /^(VmRSS|RssAnon|RssFile|RssShmem|VmSwap):\s+(\d+)/.exec(l);
      if (m) r[m[1]] = +m[2] / 1024;
    }
  } catch (e) {}
  try {
    for (const l of fs.readFileSync('/proc/self/smaps_rollup', 'utf8').split('\n')) {
      const m = /^(Pss|Pss_Anon|Pss_File):\s+(\d+)/.exec(l);
      if (m) r[m[1]] = +m[2] / 1024;
    }
  } catch (e) {}
  return r;
}
const results = {};
const MB = n => (n / 1048576);
async function measure(label, extra) {
  if (global.gc) { gc(); await sleep(100); gc(); await sleep(150); gc(); }
  const mu = proc.memoryUsage(), p = readProc();
  const r = Object.assign({
    t: (Date.now() - T0) / 1000,
    rss: MB(mu.rss), heapTotal: MB(mu.heapTotal), heapUsed: MB(mu.heapUsed), external: MB(mu.external), arrayBuffers: MB(mu.arrayBuffers),
    VmRSS: p.VmRSS, RssAnon: p.RssAnon, RssFile: p.RssFile, VmSwap: p.VmSwap, Pss_Anon: p.Pss_Anon,
    canvasMB: MB(acct.canvasLive), canvasN: acct.canvasCount, imageMB: MB(acct.imageLive), imageN: acct.imageCount,
    plugins: loadedPlugins.length, failed: failedPlugins.length,
  }, extra || {});
  results[label] = r;
  log('MEASURE', label, JSON.stringify(r, (k, v) => typeof v === 'number' ? +v.toFixed(1) : v));
  return r;
}

// memory guard (soft shrink + graceful termination with save-in-flight protection)
let shrinkDeferred = false;
function shrinkCaches(opts) {
  const o = opts || {};
  const inFrameNow = (typeof _pmzLoopInFrame !== 'undefined' && _pmzLoopInFrame) || !!globalThis.__pmzInFrame;
  if (inFrameNow) {
    if (!shrinkDeferred && typeof setImmediate === 'function') {
      shrinkDeferred = true;
      setImmediate(() => {
        shrinkDeferred = false;
        try { shrinkCaches(o); } catch (e) {}
      });
    }
    return { skipped: 'inFrame', deferred: true, csFreed: 0, poolCleared: false, imgDropped: 0, didGc: false };
  }
  const readMi = () => {
    try { return memguard.parseMemInfo(fs.readFileSync('/proc/meminfo', 'utf8')); } catch (e) { return null; }
  };
  const miBefore = (o.availMB !== undefined && o.swapTotalMB !== undefined) ? null : readMi();
  const availBefore = o.availMB !== undefined ? o.availMB : (miBefore && miBefore.memAvailableKB !== null ? miBefore.memAvailableKB / 1024 : null);
  const swapTotalMB = o.swapTotalMB !== undefined ? o.swapTotalMB : (miBefore && miBefore.swapTotalKB !== null && miBefore.swapTotalKB !== undefined ? miBefore.swapTotalKB / 1024 : null);
  const isSwapless = swapTotalMB === 0;
  const swapBefore = o.procSwapMB !== undefined ? o.procSwapMB : memguard.readProcessSwapMB(fs);
  const heapBefore = proc.memoryUsage().heapUsed / 1048576;

  const isCritical = availBefore !== null && availBefore < 160;
  let csFreed = 0;
  let csKeepBytes = 0;
  try {
    if (typeof c2d !== 'undefined' && c2d && typeof c2d.trimImageSurfaces === 'function') {
      if (o.trimTargetBytes !== undefined) {
        csKeepBytes = Math.max(0, Number(o.trimTargetBytes) || 0);
      } else if (isCritical) {
        csKeepBytes = 0;
      } else {
        const stats = typeof c2d.getImageSurfaceStats === 'function' ? c2d.getImageSurfaceStats() : null;
        const maxBytes = stats && stats.maxBytes > 0 ? stats.maxBytes : 20 * 1024 * 1024;
        csKeepBytes = Math.floor(maxBytes * 0.4); // 常规软收缩保留 40% 热池（默认 20MB -> 8MB）
      }
      csFreed = c2d.trimImageSurfaces(csKeepBytes) || 0;
    }
  } catch (e) {}

  let poolCleared = false;
  let rendererRef = null;
  try {
    if (typeof Graphics !== 'undefined' && Graphics) {
      rendererRef = (typeof MV !== 'undefined' && MV)
        ? Graphics._renderer
        : ((Graphics.app && Graphics.app.renderer) || Graphics._renderer);
      if (rendererRef && rendererRef.filter && rendererRef.filter.texturePool && typeof rendererRef.filter.texturePool.clear === 'function') {
        rendererRef.filter.texturePool.clear(true);
        poolCleared = true;
      }
      if (rendererRef && rendererRef.filterManager && typeof rendererRef.filterManager.emptyPool === 'function') {
        rendererRef.filterManager.emptyPool();
        poolCleared = true;
      }
    }
  } catch (e) {}

  // Count textures before bitmap eviction too: Bitmap.destroy can remove them
  // synchronously. PIXI 5's legacy textureManager getter warns on access.
  let managed = null;
  try {
    const textures = rendererRef && rendererRef.texture && rendererRef.texture.managedTextures;
    if (Array.isArray(textures)) managed = textures;
    else {
      const tm = rendererRef && rendererRef.textureManager;
      if (tm && Array.isArray(tm._managedTextures)) managed = tm._managedTextures;
    }
  } catch (_) {}
  const texBefore = managed ? managed.length : null;
  let imgDropped = 0;
  let orphanDropped = 0;
  try {
    if (typeof ImageManager !== 'undefined' && ImageManager && typeof ImageManager.gkdTrimCache === 'function') {
      // acct.imageLive counts RGBA bytes; both engines trim in pixels.
      const megaPx = 1024 * 1024;
      const imgBudgetLimit = (isSwapless ? 8 : 16) * megaPx * 4;
      const overImgBudget = typeof acct !== 'undefined' && acct && acct.imageLive > imgBudgetLimit;
      const forceSwaplessLow = isSwapless && availBefore !== null && availBefore < 120;
      if (isCritical || o.forceImgTrim || overImgBudget || forceSwaplessLow) {
        const imgBudgetPx = o.urgent ? 4 * megaPx : forceSwaplessLow ? 6 * megaPx :
          isSwapless ? 8 * megaPx : isCritical ? 12 * megaPx : undefined;
        imgDropped = (imgBudgetPx !== undefined ? ImageManager.gkdTrimCache(imgBudgetPx) : ImageManager.gkdTrimCache()) || 0;
        orphanDropped = (ImageManager._pmzOrphanDrop | 0) || 0;
      }
    }
  } catch (e) {}

  let texDropped = 0;
  let texManagedAfter = null;
  try {
    const tgc = rendererRef && rendererRef.textureGC;
    if (tgc && typeof tgc.run === 'function' && (isCritical || o.urgent || imgDropped > 0 || orphanDropped > 0)) {
      const origMaxIdle = tgc.maxIdle;
      try {
        tgc.maxIdle = (isCritical || o.urgent) ? Math.min(origMaxIdle, 30) : Math.min(origMaxIdle, 120);
        tgc.run();
      } finally {
        tgc.maxIdle = origMaxIdle;
      }
    }
  } catch (e) {}
  if (managed) {
    texManagedAfter = managed.length;
    texDropped = Math.max(0, texBefore - texManagedAfter);
    if (texDropped > 0 && typeof mainGL !== 'undefined' && mainGL && typeof mainGL.flush === 'function') {
      try { mainGL.flush(); } catch (e) {}
    }
  }

  let didGc = false;
  if (o.runGc || (isSwapless && (imgDropped > 0 || texDropped > 0))) {
    if (typeof global.gc === 'function') {
      try { global.gc(); didGc = true; } catch (e) {}
    }
    if (typeof pmz !== 'undefined' && pmz && typeof pmz.mallocTrim === 'function') {
      try { pmz.mallocTrim(); } catch (e) {}
    }
  }

  if (typeof _spk !== 'undefined' && _spk) {
    if (typeof _spk.markTrim === 'function') _spk.markTrim();
    else _spk.hitTrim = true;
  }

  const miAfter = readMi();
  const availAfter = miAfter && miAfter.memAvailableKB !== null ? miAfter.memAvailableKB / 1024 : availBefore;
  const swapAfter = memguard.readProcessSwapMB(fs);
  const muAfter = proc.memoryUsage();
  const heapAfter = muAfter.heapUsed / 1048576;
  const rssMB = muAfter && Number.isFinite(muAfter.rss) ? (muAfter.rss / 1048576) : null;
  const abMB = muAfter && Number.isFinite(muAfter.arrayBuffers) ? (muAfter.arrayBuffers / 1048576) : null;
  const pixMB = (typeof acct !== 'undefined' && acct && Number.isFinite(acct.imageLive)) ? (acct.imageLive / 1048576) : null;
  const cvMB = (typeof acct !== 'undefined' && acct && Number.isFinite(acct.canvasLive)) ? (acct.canvasLive / 1048576) : null;
  let auMB = null;
  try {
    if (typeof pmz !== 'undefined' && pmz && typeof pmz.auStats === 'function') {
      const as = pmz.auStats(0);
      if (as && Number.isFinite(as.bufferBytes)) auMB = as.bufferBytes / 1048576;
    }
  } catch (e) {}
  let pssMB = null;
  try {
    if (typeof readProc === 'function') {
      const pr = readProc();
      if (pr && Number.isFinite(pr.Pss)) pssMB = pr.Pss;
    }
  } catch (e) {}
  let icDiag = null;
  try {
    if (typeof ImageManager !== 'undefined' && ImageManager && ImageManager._imageCache && ImageManager._imageCache._items) {
      const items = ImageManager._imageCache._items;
      const keys = Object.keys(items);
      let pxSum = 0, resCnt = 0;
      for (let i = 0; i < keys.length; i++) {
        const it = items[keys[i]];
        const b = it && it.bitmap;
        if (b) pxSum += (b.width | 0) * (b.height | 0);
        if (it && (it.reservationId || (b && typeof b.isReserved === 'function' && b.isReserved()))) resCnt++;
      }
      icDiag = (pxSum / 1e6).toFixed(1) + '/' + resCnt + '/' + keys.length;
    }
  } catch (e) {}
  let cvCnt = null;
  let cvTop = null;
  try {
    if (typeof liveCanvasHeld !== 'undefined' && liveCanvasHeld) {
      const byDim = new Map();
      let activeCnt = 0;
      for (const h of liveCanvasHeld) {
        if (!h || !(h.n > 0)) continue;
        activeCnt++;
        const k = (h.w | 0) + 'x' + (h.h | 0);
        const cur = byDim.get(k);
        if (cur) { cur.cnt++; cur.bytes += h.n; }
        else byDim.set(k, { k, cnt: 1, bytes: h.n });
      }
      cvCnt = activeCnt;
      if (byDim.size > 0) {
        const top = Array.from(byDim.values()).sort((a, b) => b.bytes - a.bytes).slice(0, 3);
        cvTop = top.map(x => x.k + 'x' + x.cnt).join(',');
      }
    }
  } catch (e) {}
  const blobCnt = (typeof acct !== 'undefined' && acct && Number.isFinite(acct.blobCount)) ? acct.blobCount : 0;
  const blobMB = (typeof acct !== 'undefined' && acct && Number.isFinite(acct.blobBytes)) ? (acct.blobBytes / 1048576) : 0;
  const fmt0 = v => (v !== null && Number.isFinite(v) ? v.toFixed(0) : '?');
  const fmt1 = v => (v !== null && Number.isFinite(v) ? v.toFixed(1) : '?');
  const fmtDash = v => (v !== null && Number.isFinite(v) ? v.toFixed(1) : '-');
  const reason = o.reason || 'manual';
  log(
    'MEMGUARD shrink[' + reason + ']: avail=' + fmt0(availBefore) + '->' + fmt0(availAfter) + 'MB' +
    ' swap=' + fmt1(swapBefore) + '->' + fmt1(swapAfter) + 'MB' +
    ' heap=' + fmt1(heapBefore) + '->' + fmt1(heapAfter) + 'MB' +
    ' csFreed=' + (csFreed / 1048576).toFixed(1) + 'MB' +
    (csKeepBytes > 0 ? ' csKeep=' + (csKeepBytes / 1048576).toFixed(0) + 'MB' : '') +
    (poolCleared ? ' pool=1' : '') +
    (imgDropped > 0 ? ' imgDrop=' + imgDropped : '') +
    (orphanDropped > 0 ? ' orphanDrop=' + orphanDropped : '') +
    (texManagedAfter !== null ? ' texDrop=' + texDropped + '/' + texManagedAfter : '') +
    (didGc ? ' gc=1' : '') +
    ' rss=' + fmtDash(rssMB) + ' ab=' + fmtDash(abMB) + ' pix=' + fmtDash(pixMB) + ' cv=' + fmtDash(cvMB) + ' au=' + fmtDash(auMB) + ' pss=' + fmtDash(pssMB) +
    (icDiag !== null ? ' ic=' + icDiag : '') +
    (cvCnt !== null ? ' cvCnt=' + cvCnt : '') +
    (cvTop !== null ? ' cvTop=' + cvTop : '') +
    ' blob=' + blobCnt + '/' + blobMB.toFixed(1)
  );
  return { skipped: null, deferred: false, csFreed, csKeepBytes, poolCleared, imgDropped, orphanDropped, texDropped, texManagedAfter, didGc, availBefore, availAfter, swapBefore, swapAfter, heapBefore, heapAfter, rssMB, abMB, pixMB, cvMB, auMB, pssMB, icDiag, cvCnt, cvTop };
}
globalThis.__pmzShrinkCaches = shrinkCaches;

const memGuard = memguard.createMemGuard({
  softMB: proc.env.PMZ_MEM_SOFT_MB !== undefined && proc.env.PMZ_MEM_SOFT_MB !== '' ? parseFloat(proc.env.PMZ_MEM_SOFT_MB) : 200,
  hardMB: proc.env.PMZ_MEM_HARD_MB !== undefined && proc.env.PMZ_MEM_HARD_MB !== '' ? parseFloat(proc.env.PMZ_MEM_HARD_MB) : 120,
  swapHardMB: proc.env.PMZ_SWAP_HARD_MB !== undefined && proc.env.PMZ_SWAP_HARD_MB !== '' ? parseFloat(proc.env.PMZ_SWAP_HARD_MB) : 120,
  shrinkCooldownMs: proc.env.PMZ_MEM_COOLDOWN_MS !== undefined && proc.env.PMZ_MEM_COOLDOWN_MS !== '' ? parseFloat(proc.env.PMZ_MEM_COOLDOWN_MS) : 25000,
  swaplessCritMB: 115,
  swapSoftInitMB: 150,
  swapSoftStepMB: 48,
  swapSoftResetMB: 120,
  swapSoftAvailMB: 300,
  readMemInfo: () => memguard.parseMemInfo(fs.readFileSync('/proc/meminfo', 'utf8')),
  readProcSwapMB: () => memguard.readProcessSwapMB(fs),
  onShrink: ({ availMB, swapMB, swapTotalMB, procSwapMB, watermarkMB, reason, urgent }) => {
    const heapMB = proc.memoryUsage().heapUsed / 1048576;
    const isSwapless = swapTotalMB === 0;
    const gcAvailLimit = isSwapless ? 195 : 180;
    const runGc = !!urgent || heapMB > 120 || availMB < gcAvailLimit;
    shrinkCaches({ reason, availMB, swapMB, swapTotalMB, procSwapMB, watermarkMB, urgent, runGc, forceImgTrim: !!urgent, trimTargetBytes: urgent ? 0 : undefined });
  },
  getPendingSaves: () => pendingSaves + activeSaveWrites,
  onTerminate: ({ availMB, swapMB }) => {
    console.log('MEMGUARD: low memory avail=' + availMB.toFixed(0) + 'MB swapFree=' + (Number.isFinite(swapMB) ? swapMB.toFixed(0) : '?') + 'MB, shutting down');
    try {
      const mi = fs.readFileSync('/proc/meminfo', 'utf8').split('\n').filter(l => /^(MemTotal|MemFree|MemAvailable|SwapTotal|SwapFree):/.test(l)).join(' | ');
      if (mi) console.log('MEMGUARD meminfo:', mi);
    } catch (e) {}
    const killTimer = setTimeout(() => proc.kill(proc.pid, 'SIGKILL'), 1500);
    if (killTimer.unref) killTimer.unref();
    try { if (globalThis.localStorage && globalThis.localStorage.flush) globalThis.localStorage.flush(); } catch (_) {}
    try { pmz.shutdown(); } catch (e) {}
    proc.exit(137);
  },
  log,
});
setInterval(() => {
  try {
    memGuard.tick();
    if (typeof PROBE_FILE !== 'undefined' && PROBE_FILE) {
      const mi = memguard.parseMemInfo(fs.readFileSync('/proc/meminfo', 'utf8'));
      const scene = typeof SceneManager !== 'undefined' && SceneManager._scene;
      log('MEMPROBE scene=' + (scene ? scene.constructor.name : '-') +
        ' pix=' + MB(acct.imageLive).toFixed(1) + ' rss=' + MB(proc.memoryUsage().rss).toFixed(1) +
        ' avail=' + (mi.memAvailableKB / 1024).toFixed(1));
    }
  } catch (e) {}
}, 1000).unref();
proc.on('uncaughtException', e => { otherErrors.push('uncaught: ' + (e && e.stack || e)); log('UNCAUGHT', e && e.stack || e); if (!guardBooted) guardFail('uncaught error at boot: ' + String(e && e.stack || e).split('\n').slice(0, 2).join(' ')); });
proc.on('unhandledRejection', e => { otherErrors.push('unhandled: ' + (e && e.stack || e)); log('UNHANDLED', e && e.stack || e); if (!guardBooted) guardFail('unhandled rejection at boot: ' + String(e && e.stack || e).split('\n').slice(0, 2).join(' ')); });

// hide Node's `process` from the page code (emscripten libs would take their Node path); we use `proc`
Object.defineProperty(globalThis, 'process', { value: undefined, writable: true, configurable: true });
// ---------- helpers ----------
const noop = function () {};
function makeNoopProxy(extra) {
  const f = function () {};
  const p = new Proxy(f, {
    get(t, k) {
      if (extra && k in extra) return extra[k];
      if (k === 'then' || typeof k === 'symbol') return undefined;
      return p;
    },
    set() { return true; },
    apply() { return p; },
    construct() { return p; },
  });
  return p;
}
function resolvePath(u) {
  u = String(u);
  if (u.startsWith('file://')) u = u.slice(7);
  u = u.replace(/\\/g, '/');
  const q = u.indexOf('?');
  if (q >= 0) u = u.slice(0, q);
  const decodeSafe = s => {
    try { return decodeURIComponent(s); } catch (e) { try { return decodeURI(s); } catch (e2) { return s; } }
  };
  const toAbs = s => s.startsWith('/') ? s : path.join(GAME, s);
  const h = u.indexOf('#');
  if (h >= 0) {
    const full = toAbs(decodeSafe(u));
    if (typeof vfs !== 'undefined' && vfs && vfs.existsSync(full)) return full;
    u = u.slice(0, h);
  }
  return toAbs(decodeSafe(u));
}
function touch(buf) {
  if (!TOUCH) return;
  const u8 = new Uint8Array(buf);
  for (let i = 0; i < u8.length; i += 4096) u8[i] = 1;
}
const liveCanvasHeld = new Set();
const canvasReg = new FinalizationRegistry(h => { liveCanvasHeld.delete(h); acct.canvasLive -= h.n; acct.canvasCount--; });
const imageReg = new FinalizationRegistry(h => { acct.imageLive -= h.n; acct.imageCount--; });
// --- module: beta/src/10-window-loop-probe.js ---
// ---------- GL window + frame loop ----------
const warned = new Set(), warnings = [], glMessages = [], frames = [], runtimeStubs = new Set();
function warnOnce(m) { if (!warned.has(m)) { warned.add(m); warnings.push(m); log('WARN', m); } }
function stubWarn(name) { if (!runtimeStubs.has(name)) { runtimeStubs.add(name); warnOnce('runtime stub: ' + name); } }
let glInfo = null, mainGL = null, mainCanvas = null, shotPending = null, shotInfo = null, lastFrameStart = 0, nextTickAt = 0, lastGameDrewAt = 0, pp = null;
function ensurePostProc() {
  if (!pp) pp = require(path.join(PMZRT_DIR, 'postproc.js')).create({ pmz, getGL: () => mainGL, getDrawable: () => glInfo, onLog: (...a) => log(...a) });
  return pp;
}
if (proc.env.PMZ_SHADER && proc.env.PMZ_SHADER !== 'off') ensurePostProc().setMode(proc.env.PMZ_SHADER);
const shotInfos = {};
const timings = {};
function initWindow() {
  const t0 = nowMs();
  const winW = Math.max(1, parseInt(proc.env.PMZ_WIN_W || '', 10) || 640);
  const winH = Math.max(1, parseInt(proc.env.PMZ_WIN_H || '', 10) || 480);
  glInfo = pmz.init({ width: winW, height: winH, fullscreen: true, vsync: true, title: 'pmzrun' });
  timings.windowInitMs = nowMs() - t0;
  log('window', JSON.stringify(glInfo), 'init ' + timings.windowInitMs.toFixed(0) + ' ms');
  pmz.glClearColor(0, 0, 0, 1); pmz.glClear(pmz.COLOR_BUFFER_BIT); pmz.swap();
  frameLoop();
}
let debugInstalled = false, glDebugStats = null;
function createMainGL(canvas, attrs, probe) {
  if (GLDEBUG && !debugInstalled) { debugInstalled = true; glDebugStats = webgl.installDebug(pmz, m => { glMessages.push(m); log(m); }); }
  const gl = new webgl.WebGLRenderingContext(canvas, attrs, {
    pmz, drawableWidth: glInfo.drawableWidth, drawableHeight: glInfo.drawableHeight,
    es3: glInfo.es3, hasVao: glInfo.hasVao, hasInstancing: glInfo.hasInstancing,
    hasInvalidateFramebuffer: glInfo.hasInvalidateFramebuffer,
    fboInvalidate: proc.env.PMZ_FBO_INVALIDATE !== '0' && String(proc.env.PMZ_FBO_INVALIDATE || 'on').toLowerCase() !== 'off',
    gpuWorkarounds: proc.env.PMZ_GPU_WORKAROUNDS || '',
    forceOrphan: proc.env.PMZ_ORPHAN === '1',
    glMemWeight: proc.env.PMZ_GL_MEM_WEIGHT !== undefined && proc.env.PMZ_GL_MEM_WEIGHT !== '' ? parseFloat(proc.env.PMZ_GL_MEM_WEIGHT) : 0.5,
    displayMode: typeof currentDisplayMode === 'function' ? currentDisplayMode() : 'fit',
    panelRegion: typeof dualGameRegion === 'function' ? dualGameRegion() : null,
    getLogicSize: () => (typeof Graphics !== 'undefined' && Graphics.width > 0 && Graphics.height > 0 ? { width: Graphics.width, height: Graphics.height } : null),
    onWarn: warnOnce, probe: !!probe,
  });
  if (probe) return gl;
  mainGL = gl;
  mainCanvas = canvas;
  log('WebGL context created for ' + canvas.width + 'x' + canvas.height + ' canvas, window ' + glInfo.drawableWidth + 'x' + glInfo.drawableHeight + ', attrs ' + JSON.stringify(attrs) + ', caps ' + JSON.stringify(gl.caps));
  return mainGL;
}
let vidGl = null;
function vidEnsureGL(gl) {
  if (vidGl && vidGl.prog) return vidGl;
  if (!pmz || typeof pmz.createProgram !== 'function') return null;
  const vsSrc = 'attribute vec2 aPos; uniform vec4 uRect; varying vec2 vUv; void main() { vUv = aPos; gl_Position = vec4(uRect.x + aPos.x * uRect.z, uRect.y + aPos.y * uRect.w, 0.0, 1.0); }';
  const fsSrc = 'precision mediump float; varying vec2 vUv; uniform sampler2D uTex; void main() { gl_FragColor = texture2D(uTex, vUv); }';
  const vs = pmz.createShader(0x8B31);
  pmz.shaderSource(vs, vsSrc);
  pmz.compileShader(vs);
  if (!pmz.getShaderParameter(vs, 0x8B81)) { try { pmz.deleteShader(vs); } catch (_) {} return null; }
  const fs = pmz.createShader(0x8B30);
  pmz.shaderSource(fs, fsSrc);
  pmz.compileShader(fs);
  if (!pmz.getShaderParameter(fs, 0x8B81)) { try { pmz.deleteShader(vs); pmz.deleteShader(fs); } catch (_) {} return null; }
  const prog = pmz.createProgram();
  pmz.attachShader(prog, vs);
  pmz.attachShader(prog, fs);
  if (typeof pmz.bindAttribLocation === 'function') pmz.bindAttribLocation(prog, 0, 'aPos');
  pmz.linkProgram(prog);
  if (!pmz.getProgramParameter(prog, 0x8B82)) {
    try { pmz.deleteProgram(prog); pmz.deleteShader(vs); pmz.deleteShader(fs); } catch (_) {}
    return null;
  }
  const uRect = pmz.getUniformLocation(prog, 'uRect');
  const uTex = pmz.getUniformLocation(prog, 'uTex');
  const useVao = !!(gl && gl._hasVao && typeof pmz.createVertexArray === 'function' && typeof pmz.bindVertexArray === 'function');
  const prevAb = gl && gl._bound && gl._bound.ab ? gl._bound.ab._id : 0;
  let prevVaoId = 0;
  if (useVao) {
    prevVaoId = (gl._bound && gl._bound.vao) ? (gl._bound.vao._id || 0) : 0;
    if (!prevVaoId && typeof pmz.getIntegerv === 'function') {
      try { prevVaoId = pmz.getIntegerv(0x85B5, 1)[0] || 0; } catch (_) {}
    }
  }
  let vao = 0;
  if (useVao) {
    vao = pmz.createVertexArray();
    pmz.bindVertexArray(vao);
  }
  const vbo = pmz.createBuffer();
  pmz.bindBuffer(0x8892, vbo);
  pmz.bufferData(0x8892, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), 0x88E4);
  if (vao) {
    pmz.enableVertexAttribArray(0);
    pmz.vertexAttribPointer(0, 2, 0x1406, false, 0, 0);
    pmz.bindVertexArray(prevVaoId);
  }
  pmz.bindBuffer(0x8892, prevAb);
  const prevAct = gl ? (gl._activeUnit || 0) : 0;
  pmz.activeTexture(0x84C0);
  const prevTex0 = gl && gl._bound && gl._bound.tex2d && gl._bound.tex2d[0] ? gl._bound.tex2d[0]._id : 0;
  const tex = pmz.createTexture();
  pmz.bindTexture(0x0DE1, tex);
  pmz.texParameteri(0x0DE1, 0x2801, 0x2601);
  pmz.texParameteri(0x0DE1, 0x2800, 0x2601);
  pmz.texParameteri(0x0DE1, 0x2802, 0x812F);
  pmz.texParameteri(0x0DE1, 0x2803, 0x812F);
  pmz.bindTexture(0x0DE1, prevTex0);
  if (prevAct !== 0) pmz.activeTexture(0x84C0 + prevAct);
  vidGl = { vs, fs, prog, uRect, uTex, vao, vbo, tex, lastVidId: 0, lastSeq: 0, lastW: 0, lastH: 0 };
  return vidGl;
}
function drawFullscreenVideo(vid) {
  if (!vid || !vid._vidId) return false;
  const reg = (typeof dualGameRegion === 'function') ? dualGameRegion() : null;
  if (!reg) {
    if (pmz.vidDrawFullscreen && glInfo) {
      pmz.vidDrawFullscreen(vid._vidId, glInfo.drawableWidth, glInfo.drawableHeight);
      return true;
    }
    return false;
  }
  if (typeof pmz.vidUploadTex !== 'function' || typeof pmz.vidState !== 'function') return false;
  const st = pmz.vidState(vid._vidId);
  if (!st || !st.ready) return false;
  const gl = mainGL;
  const vg = vidEnsureGL(gl);
  if (!vg) return false;
  const rx = Math.round(reg.x), ry = Math.round(reg.glY), rw = Math.round(reg.width), rh = Math.round(reg.height);
  if (rw <= 0 || rh <= 0) return false;

  const prevFb = gl ? (gl._fb ? gl._fb._id : (gl._defaultFboId || 0)) : 0;
  const prevProg = gl && gl._bound && gl._bound.prog ? gl._bound.prog._id : 0;
  const prevAb = gl && gl._bound && gl._bound.ab ? gl._bound.ab._id : 0;
  const canBindVao = typeof pmz.bindVertexArray === 'function';
  const useVao = !!(gl && gl._hasVao && canBindVao && vg.vao);
  let prevVaoId = 0;
  if (useVao) {
    prevVaoId = (gl._bound && gl._bound.vao) ? (gl._bound.vao._id || 0) : 0;
    if (!prevVaoId && typeof pmz.getIntegerv === 'function') {
      try { prevVaoId = pmz.getIntegerv(0x85B5, 1)[0] || 0; } catch (_) {}
    }
  }
  const curVaoObj = gl ? ((gl._bound && gl._bound.vao) ? gl._bound.vao : gl._defVao) : null;
  const prevAttr0En = !!(curVaoObj && curVaoObj._attribEnabled && curVaoObj._attribEnabled[0]);
  const prevAttr0 = (curVaoObj && curVaoObj._attribState) ? curVaoObj._attribState[0] : null;
  const prevActUnit = gl ? (gl._activeUnit || 0) : 0;
  pmz.activeTexture(0x84C0);
  const prevTex0 = gl && gl._bound && gl._bound.tex2d && gl._bound.tex2d[0] ? gl._bound.tex2d[0]._id : 0;
  const hasCap = !!(gl && typeof gl.isEnabled === 'function');
  const prevScissor = hasCap ? gl.isEnabled(0x0C11) : (typeof pmz.isEnabled === 'function' ? pmz.isEnabled(0x0C11) : false);
  const prevBlend = hasCap ? gl.isEnabled(0x0BE2) : (typeof pmz.isEnabled === 'function' ? pmz.isEnabled(0x0BE2) : false);
  const prevDepth = hasCap ? gl.isEnabled(0x0B71) : (typeof pmz.isEnabled === 'function' ? pmz.isEnabled(0x0B71) : false);
  const prevStencil = hasCap ? gl.isEnabled(0x0B90) : (typeof pmz.isEnabled === 'function' ? pmz.isEnabled(0x0B90) : false);
  const prevCull = hasCap ? gl.isEnabled(0x0B44) : (typeof pmz.isEnabled === 'function' ? pmz.isEnabled(0x0B44) : false);
  const prevColorMask = gl && Array.isArray(gl._colorMask) ? gl._colorMask.slice(0, 4) : [true, true, true, true];
  const prevClearColor = gl && Array.isArray(gl._clearColor) ? gl._clearColor.slice(0, 4) : [0, 0, 0, 1];

  pmz.bindFramebuffer(0x8D40, 0);
  pmz.bindTexture(0x0DE1, vg.tex);
  const seq = st.frameSeq | 0;
  const ow = st.outWidth || vid.videoWidth || 0;
  const oh = st.outHeight || vid.videoHeight || 0;
  if (vg.lastVidId !== vid._vidId || vg.lastSeq !== seq || vg.lastW !== ow || vg.lastH !== oh) {
    const isSub = (vg.lastVidId === vid._vidId && vg.lastW === ow && vg.lastH === oh && vg.lastSeq > 0);
    if (pmz.vidUploadTex(vid._vidId, 0x0DE1, 0, 0x1908, 0x1908, 0x1401, false, false, isSub, 0, 0)) {
      vg.lastVidId = vid._vidId;
      vg.lastSeq = seq || 1;
      vg.lastW = ow;
      vg.lastH = oh;
    }
  }

  pmz.enable(0x0C11);
  pmz.scissor(rx, ry, rw, rh);
  pmz.disable(0x0BE2);
  pmz.disable(0x0B71);
  pmz.disable(0x0B90);
  pmz.disable(0x0B44);
  if (typeof pmz.colorMask === 'function') pmz.colorMask(true, true, true, true);
  pmz.viewport(rx, ry, rw, rh);
  pmz.clearColor(0, 0, 0, 1);
  pmz.clear(0x4000);
  pmz.clearColor(prevClearColor[0], prevClearColor[1], prevClearColor[2], prevClearColor[3]);

  const sw = st.width || vid.videoWidth || rw;
  const sh = st.height || vid.videoHeight || rh;
  const sc = Math.min(rw / sw, rh / sh);
  const dw = Math.max(1, Math.round(sw * sc));
  const dh = Math.max(1, Math.round(sh * sc));
  const dx = rx + Math.floor((rw - dw) / 2);
  const dy = ry + Math.floor((rh - dh) / 2);
  pmz.viewport(dx, dy, dw, dh);

  pmz.useProgram(vg.prog);
  if (vg.uTex >= 0) pmz.uniform1i(vg.uTex, 0);
  if (vg.uRect >= 0) pmz.uniform4f(vg.uRect, -1, 1, 2, -2);
  if (useVao) {
    pmz.bindVertexArray(vg.vao);
  } else {
    if (canBindVao && prevVaoId) pmz.bindVertexArray(0);
    pmz.bindBuffer(0x8892, vg.vbo);
    pmz.enableVertexAttribArray(0);
    pmz.vertexAttribPointer(0, 2, 0x1406, false, 0, 0);
  }
  pmz.drawArrays(0x0005, 0, 4);

  if (useVao) {
    pmz.bindVertexArray(prevVaoId);
  } else {
    if (prevAttr0 && prevAttr0.buf && !prevAttr0.buf._deleted && prevAttr0.buf._id) {
      pmz.bindBuffer(0x8892, prevAttr0.buf._id);
      pmz.vertexAttribPointer(0, prevAttr0.size, prevAttr0.type, !!prevAttr0.normalized, prevAttr0.stride || 0, prevAttr0.offset || 0);
    }
    if (!prevAttr0En && typeof pmz.disableVertexAttribArray === 'function') {
      pmz.disableVertexAttribArray(0);
    }
  }
  pmz.bindBuffer(0x8892, prevAb);
  pmz.useProgram(prevProg);
  pmz.bindTexture(0x0DE1, prevTex0);
  if (prevActUnit !== 0) pmz.activeTexture(0x84C0 + prevActUnit);
  if (prevColorMask && typeof pmz.colorMask === 'function') {
    pmz.colorMask(!!prevColorMask[0], !!prevColorMask[1], !!prevColorMask[2], !!prevColorMask[3]);
  }
  if (prevBlend) pmz.enable(0x0BE2);
  if (prevDepth) pmz.enable(0x0B71);
  if (prevStencil) pmz.enable(0x0B90);
  if (prevCull) pmz.enable(0x0B44);
  if (prevScissor) pmz.enable(0x0C11); else pmz.disable(0x0C11);
  pmz.bindFramebuffer(0x8D40, prevFb);
  if (gl && typeof gl._applyViewport === 'function') gl._applyViewport();
  if (gl && typeof gl._applyScissor === 'function') gl._applyScissor();
  return true;
}
// one frame: SDL events, requestAnimationFrame callbacks (engine tick + PIXI render), swap (blocks until vblank)
let _spkUpdDepth = 0, _spkRenderDepth = 0, _pmzLoopInFrame = false, _pmzLastMemScene = null;
function frameLoop() {
  const tStart = nowMs();
  if (wa) wa.pump();   // onended of finished audio sources
  pumpVideos();        // step active <video> elements (loadeddata / timeupdate / ended)
  for (const e of pmz.pollEvents()) {
    if (e.type === 'quit') { log('quit event'); if (PLAY) { requestQuit('window close'); continue; } return finish(5); }
    if (PLAY) { if (INPUTLOG && e.type !== 'axis') log('sdl ' + JSON.stringify(e)); try { handleInput(e); } catch (err) { otherErrors.push('input: ' + (err && err.stack ? err.stack : err)); log('INPUT ERROR', err && err.stack ? err.stack : err); } continue; }
    // test runner: button/key presses never end the test (an accidental touch must not abort it); only a window-close event
    // does. The run ends by itself (MAXSEC / timeout in run-pmzrun.sh).
    if (e.type === 'keydown' || e.type === 'buttondown' || e.type === 'controlleradded' || e.type === 'controllerremoved') log('input ignored ' + JSON.stringify(e));
  }
  if (typeof quitting !== 'undefined' && quitting) {
    rafPending.clear();
    return;
  }
  if (typeof dualStepTimers === 'function') dualStepTimers(tStart);
  stepVirtualMouse(tStart);
  const fsVid = visibleFullscreenVideo();
  if (rafPending.size || fsVid) {
    _pmzLoopInFrame = true;
    let vsyncLocked = false, tEnd = tStart;
    try {
      if (_spk) {
        _spk.begin(performance.now());
        if (typeof SceneManager !== 'undefined' && SceneManager.updateMain && !SceneManager.updateMain._pmzSpk) {
          const origUm = SceneManager.updateMain;
          SceneManager.updateMain = function () {
            if (_spkUpdDepth++ > 0) {
              try { return origUm.apply(this, arguments); } finally { _spkUpdDepth--; }
            }
            const t = nowMs();
            try { return origUm.apply(this, arguments); }
            finally { _spkUpdDepth--; _spk.updN++; _spk.updMs += nowMs() - t; }
          };
          SceneManager.updateMain._pmzSpk = true;
        }
        if (typeof Graphics !== 'undefined') {
          const R = MV ? Graphics._renderer : (Graphics.app && Graphics.app.renderer);
          if (R && typeof R.render === 'function' && !R.render._pmzSpk) {
            const origRr = R.render;
            R.render = function () {
              if (_spkRenderDepth++ > 0) {
                try { return origRr.apply(this, arguments); } finally { _spkRenderDepth--; }
              }
              const t = nowMs();
              try { return origRr.apply(this, arguments); }
              finally { _spkRenderDepth--; _spk.renderMs += nowMs() - t; }
            };
            R.render._pmzSpk = true;
          }
        }
        if (typeof ImageManager !== 'undefined' && ImageManager.gkdTrimCache && !ImageManager.gkdTrimCache._pmzSpk) {
          const origTrim = ImageManager.gkdTrimCache;
          ImageManager.gkdTrimCache = function () {
            if (typeof _spk.markTrim === 'function') _spk.markTrim();
            else _spk.hitTrim = true;
            return origTrim.apply(this, arguments);
          };
          ImageManager.gkdTrimCache._pmzSpk = true;
        }
      }
      if (!nextTickAt || tStart - nextTickAt > 50) nextTickAt = tStart;
      nextTickAt += 1000 / 60;
      const dualActive = (typeof dualGameRegion === 'function' && !!dualGameRegion());
      const rsMode = (typeof getRenderScaleMode === 'function' ? getRenderScaleMode() : null) || proc.env.POCKETMZ_ES_RENDER_SCALE || proc.env.POCKETMZ_RENDER_SCALE || 'screen';
      const wantPass = (rsMode === 'native' || rsMode === '0.75');
      if (wantPass || pp) {
        const pInst = ensurePostProc();
        if (pInst && typeof pInst.setScalePass === 'function') {
          const sm = (typeof globalThis.PMZ_SMOOTH === 'boolean') ? globalThis.PMZ_SMOOTH : (proc.env.POCKETMZ_ES_SMOOTH !== '0' && proc.env.POCKETMZ_SMOOTH !== '0');
          pInst.setScalePass(wantPass, sm);
        }
      }
      const ppActive = !!(pp && pp.active);
      if (typeof dualApplyPendingMode === 'function') dualApplyPendingMode();
      if (mainGL && typeof mainGL.clearPendingLetterbox === 'function') {
        if (dualActive && (!ppActive || pp.mode === 'passthrough')) {
          mainGL._pendingLazyClear = (mainGL._clearFrames > 0);
        } else {
          mainGL._pendingLazyClear = false;
          mainGL.clearPendingLetterbox();
        }
      }
      if (ppActive) pp.beginFrame();
      if (mainGL) mainGL._defaultFbDirty = false;
      const cbs = [...rafPending.values()]; rafPending.clear(); const ts = performance.now();
      for (const f of cbs) { try { f(ts); } catch (e) { otherErrors.push('raf: ' + e.stack); log('RAF ERROR', e && e.stack); } }
      let drew = !!(mainGL && mainGL._defaultFbDirty);
      const hasFsVid = !!(fsVid && (pmz.vidDrawFullscreen || pmz.vidUploadTex));
      if (hasFsVid) drew = true;
      if (drew) lastGameDrewAt = tStart;
      let ovSwapped = false;
      if (!ppActive && !hasFsVid) {
        try { ovSwapped = !!overlayFrame(drew, tStart); } catch (e) { if (!overlayFrame.failed) { overlayFrame.failed = 1; otherErrors.push('overlay: ' + e.stack); log('OVERLAY ERROR', e && e.stack); } }
      }
      const ovPostNeed = (ppActive || hasFsVid) && typeof ovPostDrawCheck === 'function' && ovPostDrawCheck(drew, tStart);
      const wasDualMenuOpen = !!(typeof dualState !== 'undefined' && dualState.menuWasOpen);
      const dualDirty = (typeof dualNeedsDraw === 'function') ? !!dualNeedsDraw() : false;
      const menuPaused = (typeof isMenuOpen === 'function' && isMenuOpen());
      let suppressEmptyDualSwap = dualActive && (!ppActive || pp.mode === 'passthrough') && !menuPaused && !drew && !ovSwapped && !ovPostNeed && !dualDirty && frames.length > 0;
      let deferModeADualSwap = false;
      if (dualActive && dualDirty && !drew && !ovSwapped && !ovPostNeed &&
          !menuPaused && !ppActive && !hasFsVid && !shotPending && frames.length > 0 &&
          typeof dualCanCoalesceModeA === 'function' && dualCanCoalesceModeA(wasDualMenuOpen)) {
        const idleMs = lastGameDrewAt > 0 ? (tStart - lastGameDrewAt) : Infinity;
        if (idleMs <= 120) {
          deferModeADualSwap = true;
        } else if (typeof repaintTopForDualIdle === 'function' && !repaintTopForDualIdle() && idleMs <= 500) {
          deferModeADualSwap = true;
        }
      }
      if (deferModeADualSwap) suppressEmptyDualSwap = true;
      const tJs = nowMs();
      tEnd = tJs;
      if ((drew || ovSwapped || dualDirty || ovPostNeed) && !suppressEmptyDualSwap) {
        if (ppActive) pp.present();
        if (hasFsVid) drawFullscreenVideo(fsVid);
        if (ppActive || hasFsVid) {
          const savedDefFbo = mainGL ? mainGL._defaultFboId : 0;
          if (mainGL) { mainGL._defaultFboId = 0; if (!mainGL._fb) pmz.bindFramebuffer(0x8D40, 0); }
          try { ovSwapped = !!overlayFrame(drew, tStart, true); } catch (e) { if (!overlayFrame.failed) { overlayFrame.failed = 1; otherErrors.push('overlay: ' + e.stack); log('OVERLAY ERROR', e && e.stack); } }
          if (!drew && !ovSwapped && ov && ovWasVis && mainGL && typeof ovComputeLayout === 'function' && typeof ovDrawDirect === 'function') {
            try { ovDrawDirect(mainGL, ovComputeLayout()); } catch (_) {}
          }
          if (mainGL) { mainGL._defaultFboId = savedDefFbo; }
        }
        if (typeof dualPresent === 'function') dualPresent(drew);
        if (shotPending) takeShot();
        pmz.swap();
        tEnd = nowMs();
        if (PLAY && frames.length > 4000) frames.splice(0, 2000);   // play mode runs for hours
        const fdt = lastFrameStart ? tStart - lastFrameStart : 0;
        const fjs = tJs - tStart, fsw = tEnd - tJs;
        vsyncLocked = fsw >= 1.5;
        frames.push({ t: tEnd, dt: fdt, js: fjs, swap: fsw });
        if (_spk) {
          const st = probeCurState();
          _spk.end(performance.now(), true, tEnd - tStart, fdt, fsw, st.scene, st.mapId, st.changing, st.loading);
        }
        if (PROBE_FILE && frames.length > 1) probeOnFrame(fdt, fjs, fsw, false);
        if (frames.length === 1) { timings.firstFrameAt = proc.uptime(); log('first frame'); }
        lastFrameStart = tStart;
      } else {
        if (_spk) {
          const st = probeCurState();
          _spk.end(performance.now(), false, tJs - tStart, 0, 0, st.scene, st.mapId, st.changing, st.loading);
        }
        if (PROBE_FILE && tJs - tStart >= 100) {
          probeOnFrame(tJs - tStart, tJs - tStart, 0, true);
        }
      }
      const _curMemSc = typeof SceneManager !== 'undefined' ? SceneManager._scene : null;
      if (_curMemSc && _curMemSc !== _pmzLastMemScene) {
        _pmzLastMemScene = _curMemSc;
        if (typeof memGuard !== 'undefined' && memGuard && typeof memGuard.resetSwapWatermark === 'function') {
          memGuard.resetSwapWatermark();
        }
      }
    } finally { _pmzLoopInFrame = false; }
    if (vsyncLocked) {
      nextTickAt = tEnd;
      setImmediate(frameLoop);
    } else {
      const rem = nextTickAt - tEnd;
      if (rem > 1.5) setTimeout(frameLoop, Math.round(rem));
      else { if (rem < -50) nextTickAt = tEnd; setImmediate(frameLoop); }
    }
  } else { lastFrameStart = 0; nextTickAt = 0; setTimeout(frameLoop, 4); }   // nothing asked to render: just keep polling
}
// screenshot of the window (before swap, so the back buffer still holds the frame): saved as PNG
function takeShot() {
  const SHOTP = shotPending; shotPending = null;
  const w = glInfo.drawableWidth, h = glInfo.drawableHeight, buf = new Uint8Array(w * h * 4);
  mainGL.bindFramebuffer(mainGL.FRAMEBUFFER, null);
  pmz.readPixels(0, 0, w, h, mainGL.RGBA, mainGL.UNSIGNED_BYTE, buf);
  let lit = 0, r = 0, g = 0, b = 0;
  for (let i = 0; i < buf.length; i += 4) if (buf[i] | buf[i + 1] | buf[i + 2]) { lit++; r += buf[i]; g += buf[i + 1]; b += buf[i + 2]; }
  fs.mkdirSync(path.dirname(SHOTP), { recursive: true });
  pmz.writePng(SHOTP, w, h, buf, true);
  shotInfo = shotInfos[SHOTP] = { path: SHOTP, width: w, height: h, nonBlackPct: +(100 * lit / (w * h)).toFixed(1), meanRGB: lit ? [r / lit, g / lit, b / lit].map(v => +v.toFixed(0)) : [0, 0, 0] };
  log('screenshot', JSON.stringify(shotInfo));
}
function frameStats(t0, t1) {
  const fr = frames.filter(f => f.t >= t0 && f.t <= t1 && f.dt > 0 && f.dt < 500);
  if (!fr.length) return null;
  const dts = fr.map(f => f.dt).sort((a, b) => a - b), avg = a => a.reduce((x, y) => x + y, 0) / a.length, q = p => dts[Math.min(dts.length - 1, Math.floor(p * dts.length))];
  return { frames: fr.length, fps: +(1000 / avg(dts)).toFixed(1), avgMs: +avg(dts).toFixed(2), p50: +q(0.5).toFixed(2), p95: +q(0.95).toFixed(2), p99: +q(0.99).toFixed(2), maxMs: +dts[dts.length - 1].toFixed(2),
    over20: dts.filter(d => d > 20).length, over33: dts.filter(d => d > 33).length, jsAvgMs: +avg(fr.map(f => f.js)).toFixed(2), swapAvgMs: +avg(fr.map(f => f.swap)).toFixed(2) };
}

// ---------- continuous + event-driven telemetry probe (when PMZ_PROBE_FILE is set) ----------
let probeLastT = nowMs(), probeScene = '', probeMap = -1;
const probePendingEvents = [];
function probeCurState() {
  let scene = '', mapId = 0, changing = false, loading = false;
  try {
    if (typeof SceneManager !== 'undefined') {
      const sc = SceneManager._scene;
      if (sc && sc.constructor) scene = sc.constructor.name || '';
      if (typeof SceneManager.isSceneChanging === 'function' && SceneManager.isSceneChanging()) changing = true;
      if (sc && typeof sc.isReady === 'function' && !sc.isReady()) loading = true;
    }
  } catch (e) {}
  try { if (typeof $gameMap !== 'undefined' && $gameMap && typeof $gameMap.mapId === 'function') mapId = $gameMap.mapId() || 0; } catch (e) {}
  try { if (!loading && typeof ImageManager !== 'undefined' && typeof ImageManager.isReady === 'function' && !ImageManager.isReady()) loading = true; } catch (e) {}
  return { scene, mapId, changing, loading };
}
function probeOnFrame(dt, js, swap, noDraw) {
  const st = probeCurState();
  if (dt >= 100 && probePendingEvents.length < 200) {
    probePendingEvents.push({
      ev: 'stutter', ts: +(Date.now() / 1000).toFixed(2), up: +proc.uptime().toFixed(2),
      dt: +dt.toFixed(1), js: +js.toFixed(1), swap: +swap.toFixed(1), noDraw: noDraw ? 1 : undefined,
      scene: st.scene, mapId: st.mapId, heapMB: +(proc.memoryUsage().heapUsed / 1048576).toFixed(1),
    });
  }
  if (st.scene !== probeScene || st.mapId !== probeMap) {
    if (probePendingEvents.length < 200) {
      probePendingEvents.push({
        ev: 'scene', ts: +(Date.now() / 1000).toFixed(2), up: +proc.uptime().toFixed(2),
        from: probeScene, to: st.scene, mapFrom: probeMap, mapTo: st.mapId,
        heapMB: +(proc.memoryUsage().heapUsed / 1048576).toFixed(1),
        canvasMB: +MB(acct.canvasLive).toFixed(1), canvasN: acct.canvasCount,
        imageMB: +MB(acct.imageLive).toFixed(1), imageN: acct.imageCount,
        glGc: mainGL && mainGL._gcStats ? Object.assign({}, mainGL._gcStats) : null,
      });
    }
    probeScene = st.scene;
    probeMap = st.mapId;
  }
}
function flushProbe() {
  if (!PROBE_FILE) return;
  try {
    const t0 = probeLastT, t1 = nowMs();
    probeLastT = t1;
    const fr = frames.filter(f => f.t > t0 && f.t <= t1 && f.dt > 0 && f.dt < 2000);
    let win = null;
    if (fr.length) {
      const dts = fr.map(f => f.dt).sort((a, b) => a - b);
      const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
      const q = p => dts[Math.min(dts.length - 1, Math.floor(p * dts.length))];
      win = {
        n: fr.length, fps: +(1000 / avg(dts)).toFixed(1), avgMs: +avg(dts).toFixed(2),
        p50: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), p99: +q(0.99).toFixed(1), maxMs: +dts[dts.length - 1].toFixed(1),
        over33: dts.filter(d => d > 33).length, over50: dts.filter(d => d > 50).length, over100: dts.filter(d => d > 100).length,
        jsAvg: +avg(fr.map(f => f.js)).toFixed(2), swapAvg: +avg(fr.map(f => f.swap)).toFixed(2),
      };
    }
    const st = probeCurState(), mu = proc.memoryUsage();
    let auBufMB = null, auOver50 = null;
    try {
      if (pmz.auStats) {
        const as = pmz.auStats();
        if (as) { auBufMB = +MB(as.bufferBytes || 0).toFixed(1); auOver50 = as.over50pct || 0; }
      }
    } catch (e) {}
    const lines = probePendingEvents.splice(0, probePendingEvents.length).map(e => JSON.stringify(e));
    lines.push(JSON.stringify({
      ev: 'win', ts: +(Date.now() / 1000).toFixed(2), up: +proc.uptime().toFixed(2),
      scene: st.scene, mapId: st.mapId, win,
      heapMB: +MB(mu.heapUsed).toFixed(1), extMB: +MB(mu.external).toFixed(1), abMB: +MB(mu.arrayBuffers).toFixed(1),
      canvasMB: +MB(acct.canvasLive).toFixed(1), canvasN: acct.canvasCount,
      imageMB: +MB(acct.imageLive).toFixed(1), imageN: acct.imageCount,
      glGc: mainGL && mainGL._gcStats ? Object.assign({}, mainGL._gcStats) : null,
      stubs: (runtimeStubs.size || (mainGL && mainGL.stubs.size)) ? [...Array.from(runtimeStubs), ...(mainGL ? Array.from(mainGL.stubs, s => 'gl:' + s) : [])] : undefined,
      glErrs: typeof glMessages !== 'undefined' ? glMessages.length : 0,
      otherErrs: typeof otherErrors !== 'undefined' ? otherErrors.length : 0,
      snaps: globalThis.PMZ_IMG ? (globalThis.PMZ_IMG.snaps || 0) : 0,
      auBufMB, auOver50,
    }));
    fs.appendFileSync(PROBE_FILE, lines.join('\n') + '\n');
  } catch (e) {}
}
if (PROBE_FILE) setInterval(flushProbe, 5000).unref();
// --- module: beta/src/20-dom-media.js ---
// ---------- DOM shims ----------
const listenersOf = o => o._ls || (o._ls = {});
function addL(o, t, f) { (listenersOf(o)[t] || (listenersOf(o)[t] = [])).push(f); }
function remL(o, t, f) { const a = listenersOf(o)[t]; if (a) { const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); } }
function fire(o, t, ev) {
  ev = ev || {}; ev.type = t; if (!ev.target) ev.target = o;
  const h = o['on' + t]; if (typeof h === 'function') { try { h.call(o, ev); } catch (e) { otherErrors.push(t + ' handler: ' + e.stack); log('HANDLER ERR', t, String(e.stack).slice(0, 500)); } }
  for (const f of (listenersOf(o)[t] || []).slice()) { if (ev._stop) break; try { f.call(o, ev); } catch (e) { otherErrors.push(t + ' listener: ' + e.stack); log('LISTENER ERR', t, String(e.stack).slice(0, 500)); } }
}
function canvasScreenRect(c) {
  const dw = (glInfo && glInfo.drawableWidth) || 640, dh = (glInfo && glInfo.drawableHeight) || 480;
  const cw = (c && c.width) || (typeof Graphics !== 'undefined' && Graphics.width) || dw;
  const ch = (c && c.height) || (typeof Graphics !== 'undefined' && Graphics.height) || dh;
  const gw = (typeof Graphics !== 'undefined' && Graphics.width > 0) ? Graphics.width : cw;
  const gh = (typeof Graphics !== 'undefined' && Graphics.height > 0) ? Graphics.height : ch;
  const mode = typeof currentDisplayMode === 'function' ? currentDisplayMode() : 'fit';
  const reg = typeof dualGameRegion === 'function' ? dualGameRegion() : null;
  const r = webgl.computeDisplayRect(dw, dh, cw, ch, gw, gh, mode, reg);
  const left = Math.round(r.left), top = Math.round(r.top), width = Math.round(r.width), height = Math.round(r.height);
  return { left, top, right: left + width, bottom: top + height, width, height };
}
const ids = {};
class FakeElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase(); this.nodeName = this.tagName; this.children = []; this.childNodes = this.children;
    this.parentNode = null; this._attrs = {}; this.style = { setProperty: noop, removeProperty: noop }; this.dataset = {};
    this.classList = { add: noop, remove: noop, toggle: noop, contains: () => false };
    this._html = ''; this._text = ''; this.id = '';
    if (this.tagName === 'INPUT' || this.tagName === 'TEXTAREA') {
      this.value = ''; this.type = 'text'; this.maxLength = -1; this.placeholder = '';
      this.disabled = false; this.readOnly = false;
    }
  }
  appendChild(c) {
    c.parentNode = this; this.children.push(c);
    if (c.id) ids[c.id] = c;
    if (c.tagName === 'SCRIPT' && c.src) enqueueScript(c);
    return c;
  }
  insertBefore(c) { return this.appendChild(c); }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; if (c.id && ids[c.id] === c) delete ids[c.id]; return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  get firstChild() { return this.children[0] || null; }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); this.children.length = 0; }   // like the DOM: assigning text drops the children (PocketMZ_Menu redraws with box.textContent = "")
  get innerHTML() { return this._html; }
  set innerHTML(v) {
    const html = String(v == null ? '' : v);
    this._html = html;
    while (this.children.length) this.removeChild(this.children[0]);
    if (!html) return;
    const tagRe = /<(input|textarea|button)\b([^>]*)>/gi;
    const attrRe = /([a-zA-Z0-9_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>/]+)))?/g;
    let m;
    while ((m = tagRe.exec(html)) !== null) {
      const el = new FakeElement(m[1]);
      const attrs = m[2] || '';
      let am;
      attrRe.lastIndex = 0;
      while ((am = attrRe.exec(attrs)) !== null) {
        const ak = am[1];
        if (!ak || ak === '/') continue;
        const av = am[2] !== undefined ? am[2] : am[3] !== undefined ? am[3] : am[4] !== undefined ? am[4] : '';
        el.setAttribute(ak, av);
      }
      this.appendChild(el);
    }
  }
  get outerHTML() { return '<' + this.tagName.toLowerCase() + ' id="' + this.id + '">' + this._html + '</' + this.tagName.toLowerCase() + '>'; }
  setAttribute(k, v) {
    const lk = String(k).toLowerCase();
    this._attrs[k] = v;
    if (lk !== k) this._attrs[lk] = v;
    if (lk === 'id') { this.id = String(v); ids[this.id] = this; }
    else if (lk === 'name') this.name = String(v);
    else if (lk === 'value') this.value = String(v);
    else if (lk === 'maxlength') { const n = Number(v); if (!isNaN(n)) this.maxLength = n; }
    else if (lk === 'disabled') this.disabled = true;
    else if (lk === 'readonly') this.readOnly = true;
    else if (lk === 'type') this.type = String(v);
    else if (lk === 'placeholder') this.placeholder = String(v);
  }
  getAttribute(k) { return this._attrs[k] === undefined ? null : this._attrs[k]; }
  removeAttribute(k) {
    const lk = String(k).toLowerCase();
    delete this._attrs[k];
    if (lk !== k) delete this._attrs[lk];
    if (lk === 'disabled') this.disabled = false;
    else if (lk === 'readonly') this.readOnly = false;
    else if (lk === 'maxlength') this.maxLength = -1;
    else if (lk === 'type') this.type = 'text';
    else if (lk === 'placeholder') this.placeholder = '';
  }
  addEventListener(t, f) { addL(this, t, f); }
  removeEventListener(t, f) { remL(this, t, f); }
  dispatchEvent(ev) { fire(this, ev.type, ev); return true; }
  getBoundingClientRect() { return this === mainCanvas ? canvasScreenRect(this) : { left: 0, top: 0, right: 640, bottom: 480, width: 640, height: 480 }; }
  focus() {
    doc.activeElement = this;
    fire(this, 'focus');
    if ((this.tagName === 'INPUT' || this.tagName === 'TEXTAREA') && !this.disabled && !this.readOnly && typeof globalThis.__pmzOpenIme === 'function') {
      globalThis.__pmzOpenIme(this);
    }
  }
  blur() {
    if (doc.activeElement === this) doc.activeElement = bodyEl;
    fire(this, 'blur');
  }
  click() {
    fire(this, 'click', { target: this, currentTarget: this, preventDefault: noop, stopPropagation: noop, stopImmediatePropagation: noop });
  }
  scrollIntoView() {}
  querySelector(sel) { const s = String(sel || '').trim(); if (!s) return null; if (s[0] === '#') return ids[s.slice(1)] || null; const m = this.getElementsByTagName(s); return m[0] || null; } querySelectorAll() { const r = []; r.item = i => r[i] || null; return r; }
  // tree walk (MV Utils.canReadGameFiles() asks for the last <script>; _modifyExistingElements for '*'; Graphics.loadFont for head.item(0))
  getElementsByTagName(tag) { const t = String(tag).toUpperCase(), r = []; const walk = n => { for (const c of n.children || []) { if (t === '*' || c.tagName === t) r.push(c); walk(c); } }; walk(this); r.item = i => r[i] || null; return r; }
  get offsetLeft() { return this === mainCanvas ? canvasScreenRect(this).left : 0; }
  get offsetTop() { return this === mainCanvas ? canvasScreenRect(this).top : 0; }
  get offsetWidth() { return this === mainCanvas ? canvasScreenRect(this).width : 640; }
  get offsetHeight() { return this === mainCanvas ? canvasScreenRect(this).height : 480; }
  get clientWidth() { return this.offsetWidth; } get clientHeight() { return this.offsetHeight; }
}
// features β does not have (video, m4a): logged as "COMPAT <kind>: <detail>" (once per kind+detail), counted in the final summary and written to PMZ_COMPAT_FILE
// (a launcher can read it to prefer NW.js for that game); the engine carries on (video = finished at once, m4a = missing audio file)
const compatSeen = {};
function compat(kind, detail) {
  const k = kind + ': ' + detail; if (compatSeen[k]) return; compatSeen[k] = 1;
  log('COMPAT ' + k);
  if (GUARD) guardFail('COMPAT ' + k);   // a skipped cutscene / missing BGM is worse than a restart on NW.js
  const f = proc.env.PMZ_COMPAT_FILE; if (f) { try { fs.appendFileSync(f, k + '\n'); } catch (e) {} }
}
const MEDIA_UNSUPPORTED = /(?!)/;   // png/jpg/webp/gif, audio (.ogg/.m4a/.rpgmvm/.mp3/.aac/.wav), and <video> (.mp4/.webm/.ogv/.mov) are natively decoded in pmzrt
const activeVideos = new Set();
function visibleFullscreenVideo() {
  for (const v of activeVideos) {
    if (v._vidId <= 0 || v.readyState < 2 || v.ended || !v.parentNode) continue;
    const st = v.style;
    if (st.display === 'none' || st.visibility === 'hidden') continue;
    const op = st.opacity;
    if (op !== undefined && op !== '' && !(Number(op) > 0)) continue;
    return v;
  }
  return null;
}
function pumpVideos() {
  if (!activeVideos.size || !pmz.vidState) return;
  for (const v of [...activeVideos]) {
    if (v._vidId <= 0) continue;
    const st = pmz.vidState(v._vidId);
    if (!st) continue;
    v._curTime = st.time;
    if (st.ready && !v._loadedFired) {
      v._loadedFired = true; v.readyState = 4;
      v.videoWidth = st.outWidth || st.width; v.videoHeight = st.outHeight || st.height;
      fire(v, 'loadedmetadata'); fire(v, 'loadeddata'); fire(v, 'canplay'); fire(v, 'canplaythrough');
    }
    if (st.ended && !v._endedFired) {
      v._endedFired = true; v.paused = true; v.ended = true;
      fire(v, 'ended');
    }
  }
}
class FakeMedia extends FakeElement {
  constructor(tag) {
    super(tag);
    this._vol = 1; this._muted = false; this._loop = false; this._curTime = 0;
    this.duration = 0; this.paused = true; this.ended = false; this.readyState = 0;
    this.videoWidth = 0; this.videoHeight = 0; this._src = ''; this._vidId = 0;
    this._loadedFired = false; this._endedFired = false; this.autoplay = false;
  }
  get src() { return this._src; }
  set src(u) {
    const s = String(u || '');
    if (s !== this._src) { this._closeVid(); this.readyState = 0; this._loadedFired = false; this._endedFired = false; }
    this._src = s;
    if (this.tagName === 'VIDEO' && this._src && this.autoplay) this.load();
  }
  get volume() { return this._vol; }
  set volume(v) { this._vol = Math.max(0, Math.min(1, Number(v) || 0)); if (this._vidId > 0 && pmz.vidSetVolume) pmz.vidSetVolume(this._vidId, this._vol); }
  get muted() { return this._muted; }
  set muted(m) { this._muted = !!m; if (this._vidId > 0 && pmz.vidSetMuted) pmz.vidSetMuted(this._vidId, this._muted); }
  get loop() { return this._loop; }
  set loop(l) { this._loop = !!l; if (this._vidId > 0 && pmz.vidSetLoop) pmz.vidSetLoop(this._vidId, this._loop); }
  get currentTime() { return this._curTime; }
  set currentTime(t) {
    const s = Math.max(0, Number(t) || 0); this._curTime = s; this.ended = false; this._endedFired = false;
    if (this._vidId > 0 && pmz.vidSeek) pmz.vidSeek(this._vidId, s);
  }
  _closeVid() {
    if (this._vidId > 0) { if (pmz.vidClose) pmz.vidClose(this._vidId); this._vidId = 0; }
    activeVideos.delete(this);
  }
  load() {
    if (this.tagName !== 'VIDEO') return;
    this._closeVid();
    this.readyState = 0; this.paused = true; this.ended = false; this._loadedFired = false; this._endedFired = false; this._curTime = 0;
    const raw = this._src;
    if (!raw || !pmz.vidOpen) return;
    let srcArg = null;
    if (raw.startsWith('blob:')) {
      const b = blobs.get(raw);
      if (b && b._data) srcArg = b._data;
    } else {
      let p = resolvePath(raw);
      if (!vfs.existsSync(p)) {
        const alt = p.replace(/\.webm$/i, '.mp4');
        const alt2 = p.replace(/\.mp4$/i, '.webm');
        if (alt !== p && vfs.existsSync(alt)) p = alt;
        else if (alt2 !== p && vfs.existsSync(alt2)) p = alt2;
      }
      if (vfs.existsSync(p)) srcArg = vfs.resolvePath(p);
    }
    if (!srcArg) {
      log('VIDEO missing:', raw);
      setImmediate(() => fire(this, 'error'));
      return;
    }
    const vReg = (typeof dualGameRegion === 'function') ? dualGameRegion() : null;
    const maxW = (vReg && vReg.width) || (glInfo && glInfo.drawableWidth) || 640;
    const maxH = (vReg && vReg.height) || (glInfo && glInfo.drawableHeight) || 480;
    const r = pmz.vidOpen(srcArg, maxW, maxH);
    if (!r || r.error || !r.id) {
      log('VIDEO open failed:', raw, r && r.error);
      setImmediate(() => fire(this, 'error'));
      return;
    }
    this._vidId = r.id;
    this.videoWidth = r.outWidth || r.width || 0;
    this.videoHeight = r.outHeight || r.height || 0;
    this.duration = r.duration || 0;
    pmz.vidSetVolume(this._vidId, this._vol);
    pmz.vidSetMuted(this._vidId, this._muted);
    pmz.vidSetLoop(this._vidId, this._loop);
    activeVideos.add(this);
    log('VIDEO open', raw, r.width + 'x' + r.height + ' -> ' + this.videoWidth + 'x' + this.videoHeight, 'dur=' + this.duration.toFixed(1) + 's', 'audio=' + r.hasAudio);
  }
  play() {
    if (this.tagName === 'VIDEO') {
      if (this._vidId <= 0 && this._src) this.load();
      if (this._vidId > 0 && pmz.vidPlay) {
        this.paused = false; this.ended = false; this._endedFired = false;
        pmz.vidPlay(this._vidId);
      }
    }
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
    if (this._vidId > 0 && pmz.vidPause) pmz.vidPause(this._vidId);
  }
  canPlayType(t) {
    return /ogg|vorbis|mp4|aac|m4a|mpeg|mp3|wav|webm|vp8|vp9|h264|avc1/i.test(t || '') ? 'probably' : '';
  }
}
class FakeBlob {
  constructor(parts, opts) {
    const bufs = (parts || []).map(p => p instanceof ArrayBuffer ? Buffer.from(p) : ArrayBuffer.isView(p) ? Buffer.from(p.buffer, p.byteOffset, p.byteLength) : Buffer.from(String(p)));
    this._data = Buffer.concat(bufs); this.size = this._data.length; this.type = (opts && opts.type) || '';
  }
  arrayBuffer() { const b = this._data; return Promise.resolve(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); }
  text() { return Promise.resolve(this._data.toString('utf8')); }
  slice() { return this; }
}
const blobs = new Map(); let blobSeq = 0;
const blobSize = b => (b && b._data && Number.isFinite(b._data.length)) ? b._data.length : (b && Number.isFinite(b.size) ? b.size : 0);
URL.createObjectURL = b => {
  const u = 'blob:null/' + (++blobSeq);
  blobs.set(u, b);
  if (typeof acct !== 'undefined' && acct) {
    acct.blobCount = (acct.blobCount || 0) + 1;
    acct.blobBytes = (acct.blobBytes || 0) + blobSize(b);
  }
  return u;
};
URL.revokeObjectURL = u => {
  const b = blobs.get(u);
  if (b !== undefined) {
    blobs.delete(u);
    if (typeof acct !== 'undefined' && acct) {
      acct.blobCount = Math.max(0, (acct.blobCount || 0) - 1);
      acct.blobBytes = Math.max(0, (acct.blobBytes || 0) - blobSize(b));
    }
  }
};

const prof = {};
if (proc.env.PMZ_PROF) for (const k of Object.keys(pmz)) if (proc.env.PMZ_PROF === 'all' ? typeof pmz[k] === 'function' && !/^(swap|poll|shutdown|writePng)/.test(k) : /^(cv|texImageCv|font)/.test(k)) {   // PMZ_PROF=1: per-function call count + time of the canvas natives
  const f = pmz[k], st = prof[k] = { n: 0, ms: 0 };
  pmz[k] = function () { const t = nowMs(); try { return f.apply(this, arguments); } finally { st.n++; st.ms += nowMs() - t; } };
}
if (_spk) {
  for (const [fn, nK, mK] of [
    ['decodePng', 'decodePngN', 'decodePngMs'],
    ['decodeJpeg', 'decodeJpegN', 'decodeJpegMs'],
    ['decodeWebp', 'decodeWebpN', 'decodeWebpMs'],
  ]) {
    if (typeof pmz[fn] === 'function') {
      const orig = pmz[fn];
      pmz[fn] = function () { const t = nowMs(); try { return orig.apply(this, arguments); } finally { _spk[nK]++; _spk[mK] += nowMs() - t; } };
    }
  }
  if (typeof pmz.texImageCv === 'function') {
    const origTex = pmz.texImageCv;
    pmz.texImageCv = function () {
      const isSub = !!arguments[8];
      const t = nowMs();
      try { return origTex.apply(this, arguments); }
      finally {
        if (isSub) { _spk.texSubImageCvN++; _spk.texSubImageCvMs += nowMs() - t; }
        else { _spk.texImageCvN++; _spk.texImageCvMs += nowMs() - t; }
      }
    };
  }
}
const c2d = require(path.join(PMZRT_DIR, 'canvas2d.js')).create({
  pmz, FakeElement, resolvePath: u => vfs.resolvePath(resolvePath(u)), makeBlob: (parts, type) => new FakeBlob(parts, { type }), pid: proc.pid, warn: warnOnce,
  csCacheMaxBytes: proc.env.PMZ_CS_CACHE_MB !== undefined && proc.env.PMZ_CS_CACHE_MB !== '' ? parseFloat(proc.env.PMZ_CS_CACHE_MB) * 1024 * 1024 : 20 * 1024 * 1024,
  // only one GL context exists (the SDL window): it belongs to the game canvas. Other canvases (PIXI's isWebGLSupported() and
  // shader-introspection test contexts) get a 'probe' wrapper on the same GL context that never touches viewport state.
  createGL: (canvas, attrs) => createMainGL(canvas, attrs, String(canvas.id).toLowerCase() !== 'gamecanvas'),   // MZ 'gameCanvas', MV 'GameCanvas'
  onCreate: canvas => { canvas._held = { n: 0, w: 0, h: 0 }; liveCanvasHeld.add(canvas._held); canvasReg.register(canvas, canvas._held); acct.canvasCount++; },
  onSize: (canvas, n) => { acct.canvasLive += n - canvas._held.n; canvas._held.n = n; canvas._held.w = canvas._w | 0; canvas._held.h = canvas._h | 0; if (n > 0) acct.canvasEver += n; },
});
function pngSize(buf) {
  if (buf.length >= 24 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
  return null;
}
// png / jpg / webp / gif by magic bytes
function imageKind(b) {
  if (!b || b.length < 6) return null;
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return 'gif';
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp';
  return null;
}
class FakeImage extends FakeElement {
  // _pix = { width, height, data: RGBA8 non-premultiplied } is what webgl.js uploads (texImage2D with an Image source)
  constructor() { super('img'); this._src = ''; this.width = 0; this.height = 0; this.naturalWidth = 0; this.naturalHeight = 0; this.complete = false; this._pix = null; this._animTimer = null; this._held = { n: 0 }; imageReg.register(this, this._held); acct.imageCount++; }
  _stopAnim() { if (this._animTimer) { clearTimeout(this._animTimer); this._animTimer = null; } }
  _releasePix() {
    c2d.dropImageSurface(this);
    this._pix = null;
    if (this._held.n) { acct.imageLive -= this._held.n; this._held.n = 0; }
  }
  get src() { return this._src; }
  set src(v) {
    const next = (v === null || v === undefined) ? '' : String(v);
    if (next && next === this._src && (this.complete || this._pix)) return;
    this._src = next; this.complete = false; this._stopAnim();
    this._releasePix();
    if (!this._src) return;   // src = '' releases the pixels
    const done = (data, err) => {
      if (err) {
        if (this._src && this._src.startsWith('blob:')) URL.revokeObjectURL(this._src);
        this.complete = true; this.error = true; fire(this, 'error'); return;
      }
      let pix; const kind = imageKind(data);
      if (kind) {
        try { pix = kind === 'png' ? pmz.decodePng(data) : kind === 'jpg' ? pmz.decodeJpeg(data) : kind === 'gif' ? pmz.decodeGif(data) : pmz.decodeWebp(data); }
        catch (e) {
          if (this._src && this._src.startsWith('blob:')) URL.revokeObjectURL(this._src);
          log(kind.toUpperCase() + ' decode failed:', String(this._src).slice(0, 80), e.message); this.complete = true; this.error = true; fire(this, 'error'); return;
        }
      } else { warnOnce('unsupported image format (' + (data && data.length >= 4 ? 'magic ' + Buffer.from(data.buffer, data.byteOffset, 4).toString('hex') : 'empty') + ', only png/jpg/webp/gif): ' + String(this._src).slice(0, 60)); pix = { width: 1, height: 1, data: new Uint8Array(4) }; }
      this._pix = pix; this.width = this.naturalWidth = pix.width; this.height = this.naturalHeight = pix.height;
      if (pix.frames && pix.frames.length > 1) {
        const selfRef = new WeakRef(this);
        const frames = pix.frames;
        const w = pix.width, h = pix.height;
        let fi = 0;
        const step = () => {
          const self = selfRef.deref();
          if (!self || !self._pix || self._pix.frames !== frames) return;
          fi = (fi + 1) % frames.length;
          c2d.dropImageSurface(self);
          self._pix = { width: w, height: h, data: frames[fi].data, frames };
          const t = setTimeout(step, Math.max(16, frames[fi].delayMs || 100));
          if (t.unref) t.unref();
          self._animTimer = t;
        };
        const t = setTimeout(step, Math.max(16, frames[0].delayMs || 100));
        if (t.unref) t.unref();
        this._animTimer = t;
      }
      const n = pix.data.length;
      acct.imageLive += n - this._held.n; this._held.n = n; acct.imageEver += n;
      this.complete = true; fire(this, 'load');
    };
    const s = this._src;
    if (s.startsWith('blob:')) {
      const b = blobs.get(s);
      setImmediate(() => b ? done(b._data) : done(null, true));
    } else if (s.startsWith('data:')) {
      setImmediate(() => { const i = s.indexOf('base64,'); done(i >= 0 ? Buffer.from(s.slice(i + 7), 'base64') : Buffer.alloc(0)); });
    } else if (s) {
      vfsReadQueued(resolvePath(s), (e, d) => e ? done(null, true) : done(d));
    }
  }
  decode() { return Promise.resolve(); }
}
const VFS_MAX_INFLIGHT = Math.max(1, parseInt((typeof proc !== 'undefined' && proc.env && proc.env.PMZ_VFS_CONCURRENCY) || '6', 10) || 6);
let vfsInflight = 0;
const vfsReadQueue = [];
function drainVfsReadQueue() {
  while (vfsInflight < VFS_MAX_INFLIGHT && vfsReadQueue.length > 0) {
    const job = vfsReadQueue.shift();
    vfsInflight++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      vfsInflight = Math.max(0, vfsInflight - 1);
      drainVfsReadQueue();
    };
    try {
      vfs.readFile(job.path, (e, d) => {
        release();
        job.cb(e, d);
      });
    } catch (err) {
      release();
      job.cb(err);
    }
  }
}
function vfsReadQueued(p, cb) {
  vfsReadQueue.push({ path: p, cb });
  drainVfsReadQueue();
}
function readFileWithAudioFallback(p, cb) {
  vfsReadQueued(p, (e, d) => {
    if (!e || e.code !== 'ENOENT') return cb(e, d);
    let alts = null;
    if (/\.ogg$/i.test(p)) alts = [p.slice(0, -4) + '.m4a', p.slice(0, -4) + '.mp3', p.slice(0, -4) + '.wav'];
    else if (/\.ogg_$/i.test(p)) alts = [p.slice(0, -5) + '.m4a_', p.slice(0, -5) + '.ogg', p.slice(0, -5) + '.m4a'];
    else if (/\.m4a_$/i.test(p)) alts = [p.slice(0, -5) + '.ogg_', p.slice(0, -5) + '.ogg', p.slice(0, -5) + '.m4a'];
    else if (/\.rpgmvo$/i.test(p)) alts = [p.slice(0, -7) + '.rpgmvm', p.slice(0, -7) + '.ogg'];
    else if (/\.m4a$/i.test(p)) alts = [p.slice(0, -4) + '.ogg'];
    else if (/\.rpgmvm$/i.test(p)) alts = [p.slice(0, -7) + '.rpgmvo', p.slice(0, -7) + '.ogg'];
    if (alts) {
      for (const a of alts) { if (vfs.existsSync(a)) return vfsReadQueued(a, cb); }
    }
    cb(e, d);
  });
}
class FakeXHR {
  constructor() { this.readyState = 0; this.status = 0; this.responseType = ''; this.response = null; this.responseText = ''; this.responseXML = null; this._h = {}; }
  open(m, url) { this._url = url; this.readyState = 1; }
  setRequestHeader() {} overrideMimeType() {} abort() {} getResponseHeader() { return null; }
  addEventListener(t, f) { addL(this, t, f); }
  send() {
    if (MEDIA_UNSUPPORTED.test(String(this._url))) compat('media-file', String(this._url).slice(0, 80));
    readFileWithAudioFallback(resolvePath(this._url), (e, d) => {
      if (e) {
        if (/(^|\/)(audio|movies)\//.test(String(this._url))) {
          let disp = String(this._url);
          try { disp = decodeURI(disp); } catch (_) {}
          warnOnce('missing ' + (/(^|\/)movies\//.test(String(this._url)) ? 'movie' : 'audio') + ' file: ' + disp.slice(-70));
        }
        this.status = 404; this.readyState = 4; fire(this, 'readystatechange'); fire(this, 'error'); return;
      }
      this.status = 200; this.readyState = 4;
      if (this.responseType === 'arraybuffer') this.response = d.buffer.slice(d.byteOffset, d.byteOffset + d.length);
      else {
        let s = d.toString('utf8'); if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
        this.responseText = s;
        if (this.responseType === 'json') { try { this.response = JSON.parse(s); } catch (x) { this.response = null; } }
        else if (this.responseType === 'document' || /\.xml(\?|#|$)/i.test(String(this._url || ''))) {
          try { this.responseXML = new DOMParser().parseFromString(s, 'text/xml'); } catch (x) { this.responseXML = null; }
          this.response = this.responseType === 'document' ? this.responseXML : s;
        } else this.response = s;
      }
      fire(this, 'readystatechange'); fire(this, 'load');
    });
  }
}
function fakeFetch(url) {
  if (MEDIA_UNSUPPORTED.test(String(url))) compat('media-file', String(url).slice(0, 80));
  return new Promise((res, rej) => readFileWithAudioFallback(resolvePath(url), (e, d) => {
    if (e) return res({ ok: false, status: 404, statusText: 'Not Found', arrayBuffer: () => Promise.reject(e), text: () => Promise.reject(e), json: () => Promise.reject(e) });
    const ab = () => d.buffer.slice(d.byteOffset, d.byteOffset + d.length);
    res({ ok: true, status: 200, headers: { get: () => null }, arrayBuffer: () => Promise.resolve(ab()), text: () => Promise.resolve(d.toString('utf8')), json: () => Promise.resolve(JSON.parse(d.toString('utf8'))), clone() { return this; } });
  }));
}
const FakeFontFace = c2d.FontFace;
// emscripten (effekseer.min.js) prefers WebAssembly.instantiateStreaming(fetch(url)): our fetch result is no Response, so give it a Response-compatible path
if (typeof WebAssembly.instantiateStreaming === 'function') WebAssembly.instantiateStreaming = async (src, imports) => WebAssembly.instantiate(await (await src).arrayBuffer(), imports);
// --- module: beta/src/30-scripts-globals.js ---
// ---------- script loading (sequential, like async=false) ----------
const queue = []; let pumping = false, mainDone = false;
function enqueueScript(el) { queue.push(el); if (!pumping) setImmediate(pump); }
async function pump() {
  if (pumping) return; pumping = true;
  while (queue.length) await runScript(queue.shift());
  pumping = false;
  if (mainDone && !global.__loadFired) {
    global.__loadFired = true;
    onAllScriptsLoaded();
  }
}
function scriptName(p) { return path.basename(p, '.js'); }
let stockSpriteUpdate = null;
async function runScript(el) {
  const file = resolvePath(el.src);
  let code;
  const isPlugin = file.replace(/\\/g, '/').includes('/js/plugins/') && !file.endsWith('plugins.js');
  const name = scriptName(file);
  try { code = await vfs.readFilePromises(file, 'utf8'); }
  catch (e) {
    if (isPlugin && name.startsWith(SKIP_PREFIX)) { try { code = await fs.promises.readFile(path.join(PATCH_FALLBACK_DIR, name + '.js'), 'utf8'); log('plugin ' + name + ' from ' + PATCH_FALLBACK_DIR); } catch (e2) {} }
    if (code === undefined) { fire(el, 'error'); return; }
  }
  if (name === 'vorbisdecoder') { await new Promise(r => setImmediate(r)); fire(el, 'load'); return; }   // JS/wasm Ogg decoder (needs Worker): skipped, decodeAudioData decodes natively (pmzrt_audio.c)
  document.currentScript = el;
  // emscripten libs sniff `process` and would take their Node path (require/__dirname): hide it during load so they use the web path (XHR)
  const hideProc = false, realProc = null;
  const compatOn = patchProcess.env.POCKETMZ_COMPAT_MODE === '1';
  if (isPlugin && name.startsWith('SoR_MiniMap') && !compatOn &&
      String(patchProcess.env.POCKETMZ_SOR_MINIMAP_FIX || 'on').toLowerCase() !== 'off') {
    const sorRe = /function\s+FindSymbolFromEvID\s*\(\s*ev\s*\)\s*\{\s*return\s+\$gameMap\.events\(\)\.find\s*\(\s*(?:elem|\(\s*elem\s*\))\s*=>\s*elem\._eventId\s*==\s*ev\.eid\s*\)\s*;?\s*\}/;
    if (sorRe.test(code)) {
      code = code.replace(sorRe, 'function FindSymbolFromEvID(ev){return ($gameMap&&$gameMap._pmzFindEv)?$gameMap._pmzFindEv(ev.eid):$gameMap.events().find(elem=>elem._eventId==ev.eid);}');
    }
  }
  const preApngSpriteUpd = (isPlugin && name === 'ApngPicture' && typeof globalThis.Sprite === 'function') ? globalThis.Sprite.prototype.update : null;
  try {
    if (hideProc) globalThis.process = undefined;
    if (isPlugin && name.startsWith(SKIP_PREFIX)) {
      // PocketMZ_* patches were written for NW.js (window.require / process.env / nw.__dirname, guarded by checks): they get those three names and a
      // window whose require/process/nw are the same, as function parameters (not globals: engine and other plugins keep seeing a plain browser)
      const fn = vm.runInThisContext('(function (window, require, process, nw) {' + code + '\n})', { filename: file });
      fn.call(globalThis, patchWindow, require, patchProcess, nwShim); loadedPlugins.push(name);
    } else {
      vm.runInThisContext(code, { filename: file });
      if (isPlugin) loadedPlugins.push(name);
      if (preApngSpriteUpd && globalThis.Sprite && globalThis.Sprite.prototype.update !== preApngSpriteUpd) {
        globalThis.__pmzApngHook = { stock: stockSpriteUpdate, pre: preApngSpriteUpd, post: globalThis.Sprite.prototype.update };
      }
    }
  }
  catch (e) {
    if (isPlugin && e instanceof ReferenceError) {
      const m = /^([A-Za-z_$][\w$]*) is not defined$/.exec(String(e.message || ''));
      const re = m ? new RegExp('\\bfor\\s*\\(\\s*' + m[1] + '\\s+(in|of)\\b') : null;
      if (re && re.test(code)) {
        try {
          const fixed = code.replace(re, 'for (let ' + m[1] + ' $1');
          vm.runInThisContext(fixed, { filename: file });
          loadedPlugins.push(name);
          log('PATCHED plugin ' + name + ': added let to undeclared loop var ' + m[1]);
          document.currentScript = null;
          try { await afterScript(name); } catch (e2) { otherErrors.push('hook ' + name + ': ' + e2.stack); }
          await new Promise(r => setImmediate(r));
          if (name === (MV ? 'main' : 'plugins')) mainDone = true;
          fire(el, 'load');
          return;
        } catch (eRetry) { e = eRetry; }
      }
    }
    if (isPlugin) failedPlugins.push(name + ': ' + (e && e.message)); else otherErrors.push('script ' + name + ': ' + (e && e.stack)); log("SCRIPT ERROR", name, String(e && e.message).slice(0, 200));
    if (!guardBooted && !GUARD_PLUGIN_OK.test(name)) guardFail((isPlugin ? 'plugin ' : 'script ') + name + ' failed: ' + String(e && e.message).slice(0, 150)); }
  finally { if (hideProc) globalThis.process = realProc; }
  document.currentScript = null;
  try { await afterScript(name); } catch (e) { otherErrors.push('hook ' + name + ': ' + e.stack); }
  await new Promise(r => setImmediate(r));
  if (name === (MV ? 'main' : 'plugins')) mainDone = true;   // MV: main.js (PluginManager.setup) queues the plugin scripts; MZ: plugins.js
  fire(el, 'load');
}
async function afterScript(name) {
  if (name === 'pixi') {
    log('PIXI ' + PIXI.VERSION);
    // real PIXI.Application / renderer. MZ swallows exceptions of its constructor (Graphics._createPixiApp), so log them here.
    const RealApp = PIXI.Application;
    if (RealApp && !MV) PIXI.Application = class extends RealApp { constructor(o) { try { super(o); } catch (e) { log('PIXI.Application FAILED', e && e.stack || e); otherErrors.push('PIXI.Application: ' + (e && e.stack)); throw e; } } };
    await measure('baseline_shims_pixi');
  }
  if (name === 'rmmz_core') { Utils.canUseWebGL = () => true; stockSpriteUpdate = globalThis.Sprite ? globalThis.Sprite.prototype.update : null; }
  if (name === 'effekseer.min') {
    if (typeof effekseer !== 'undefined' && EFK_FAKE) effekseer.createContext = () => makeFakeEffekseerContext();
  }
  if (name === 'plugins') {
    // Report effective VFS parameters before plugin code can capture or mutate them.
    for (const pl of $plugins) {
      if (pl && pl.status && /^LL_StandingPicture(MV)?$/.test(pl.name)) {
        const params = pl.parameters || {};
        log('plugins.js: ' + pl.name + ' bootCachePictures=' + params.bootCachePictures + ' catheBootPicture=' + params.catheBootPicture);
      }
    }
    const before = $plugins.length;
    $plugins = $plugins.filter(p => !p.name.startsWith(SKIP_PREFIX) || KEEP_PATCHES.includes(p.name));
    if (KEEP_PATCHES.includes('PocketMZ_Debug') && !$plugins.some(p => p.name === 'PocketMZ_Debug')) $plugins.push({ name: 'PocketMZ_Debug', status: true, description: '', parameters: {} });   // like pocketmz-run.sh in dev mode
    log('plugins.js: ' + before + ' entries, ' + $plugins.length + ' after dropping ' + SKIP_PREFIX + '* (kept: ' + (KEEP_PATCHES.join(',') || 'none') + ')');
  }
}
// Effekseer stand-in: nothing is drawn, but a played effect "exists" for as long as the real one does, because MZ's Sprite_Animation (and so battle
// flow) waits for handle.exists to turn false. Lifetimes (update() calls at speed 1) were measured once with the real Effekseer under NW.js
// (effect-lifetimes.json, 80 effects from a reference MZ game; unknown effects 90). update(dt) is called once per logic frame by SceneManager.
const EFK_FAKE = proc.env.PMZ_EFFEKSEER === 'fake';   // default: the game's real effekseer.min.js + effekseer.wasm (WebAssembly in Node, GL on our WebGL layer)
let effLife = {}; const EFF_ADD = proc.env.PMZ_EFFECT_ADD !== undefined && proc.env.PMZ_EFFECT_ADD !== '' ? +proc.env.PMZ_EFFECT_ADD : 1;   // + frames: the real animation ended 1 frame later in the NW.js autotest (calibrated against the seeded trace)
try { effLife = JSON.parse(fs.readFileSync(path.join(BETA_DIR, 'effect-lifetimes.json'), 'utf8')); } catch (e) { log('effect-lifetimes.json missing: all effects last 90 frames'); }
function makeFakeEffekseerContext() {
  const handles = new Set();
  const newHandle = life => {
    const st = { t: 0, life: life + EFF_ADD, speed: 1, stopped: false };
    const h = makeNoopProxy({
      get exists() { return !st.stopped && st.t < st.life; },
      setSpeed(v) { st.speed = +v > 0 ? +v : 1; },
      stop() { st.stopped = true; handles.delete(st); },
      _st: st,
    });
    handles.add(st); return h;
  };
  const ctx = makeNoopProxy({
    loadEffect(url, scale, onload) {
      let n = ''; try { n = decodeURIComponent(path.basename(String(url).split('?')[0], '.efkefc')); } catch (e) {}
      const e = { isLoaded: true, url, _life: effLife[n] !== undefined ? effLife[n] : 90 }; if (onload) setImmediate(onload); return e;
    },
    releaseEffect: noop,
    play(effect) { return newHandle(effect && effect._life || 90); },
    update(dt) { const d = dt === undefined ? 1 : dt; for (const st of handles) { st.t += d * st.speed; if (st.t >= st.life) handles.delete(st); } },
    stopAll() { for (const st of handles) st.stopped = true; handles.clear(); },
  });
  return ctx;
}

// ---------- globals ----------
const winListeners = {};
function def(k, v) { Object.defineProperty(globalThis, k, { value: v, writable: true, configurable: true, enumerable: true }); }
def('window', globalThis); def('self', globalThis); def('top', globalThis); def('parent', globalThis);
const navLang = proc.env.POCKETMZ_LANG || 'ja';
def('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', platform: 'Linux aarch64', language: navLang, languages: [navLang], maxTouchPoints: 0, hardwareConcurrency: 4, getGamepads: () => [], vendor: 'Google Inc.', mediaDevices: undefined });
def('location', { href: 'file://' + GAME + '/index.html', protocol: 'file:', host: '', hostname: '', pathname: GAME + '/index.html', search: '', hash: '', origin: 'file://', reload: noop });
def('addEventListener', (t, f) => addL(winListeners, t, f)); def('removeEventListener', (t, f) => remL(winListeners, t, f));
def('dispatchEvent', ev => { fire(winListeners, ev.type, ev); });
const getDW = () => {
  if (typeof dualPanelSize === 'function') { const s = dualPanelSize(); if (s) return s.w; }
  return (typeof glInfo !== 'undefined' && glInfo && glInfo.drawableWidth > 0) ? glInfo.drawableWidth : 640;
};
const getDH = () => {
  if (typeof dualPanelSize === 'function') { const s = dualPanelSize(); if (s) return s.h; }
  return (typeof glInfo !== 'undefined' && glInfo && glInfo.drawableHeight > 0) ? glInfo.drawableHeight : 480;
};
function defDyn(k, getter) { Object.defineProperty(globalThis, k, { get: getter, configurable: true, enumerable: true }); }
defDyn('innerWidth', getDW); defDyn('innerHeight', getDH); defDyn('outerWidth', getDW); defDyn('outerHeight', getDH); def('devicePixelRatio', 1);
def('screen', {
  get width() { return getDW(); },
  get height() { return getDH(); },
  get availWidth() { return getDW(); },
  get availHeight() { return getDH(); },
});
def('scrollTo', noop); def('focus', noop); def('alert', noop); def('close', noop); def('open', noop);
def('getComputedStyle', () => new Proxy({}, { get: () => '' }));
def('matchMedia', () => ({ matches: false, addListener: noop, removeListener: noop, addEventListener: noop }));
// requestAnimationFrame is serviced by frameLoop() (below): run callbacks, swap (vsync), poll SDL events
const rafPending = new Map(); let rafSeq = 0;
def('requestAnimationFrame', f => { const id = ++rafSeq; rafPending.set(id, f); return id; }); def('cancelAnimationFrame', id => { rafPending.delete(id); });
def('WebGLRenderingContext', webgl.WebGLRenderingContext);
def('requestIdleCallback', f => setTimeout(() => f({ timeRemaining: () => 10 }), 1));
const _origSetTimeout = globalThis.setTimeout;
const _origSetInterval = globalThis.setInterval;
function wrapStringTimer(origFn) {
  return function (cb, delay, ...args) {
    if (typeof cb === 'string') {
      const code = cb;
      cb = () => {
        try { vm.runInThisContext(code, { filename: 'pmz-timer-eval.js' }); }
        catch (e) { if (typeof log === 'function') log('TIMER EVAL ERR ' + (e && e.message)); }
      };
    }
    return origFn(cb, delay, ...args);
  };
}
def('setTimeout', wrapStringTimer(_origSetTimeout));
def('setInterval', wrapStringTimer(_origSetInterval));
const webcompat = require(path.join(PMZRT_DIR, 'webcompat.js'));
const PMZWorker = webcompat.createWorkerClass({
  baseDir: GAME,
  srcDir: GAMESRC,
  blobUrls: blobs,
  maxWorkers: Number(proc.env.PMZ_MAX_WORKERS) || 2,
  resolveFilePath: u => vfs.resolvePath(resolvePath(u)),
  readFileSync: (p, enc) => vfs.readFileSync(p, enc || 'utf8'),
});
def('HTMLElement', FakeElement); def('HTMLCanvasElement', c2d.HTMLCanvasElement); def('CanvasRenderingContext2D', c2d.CanvasRenderingContext2D); def('ImageData', c2d.ImageData); def('CanvasGradient', c2d.CanvasGradient); def('CanvasPattern', c2d.CanvasPattern); def('HTMLImageElement', FakeImage); def('Image', FakeImage); def('XMLDocument', webcompat.XMLDocument); def('DOMParser', webcompat.DOMParser); def('Worker', PMZWorker);
def('HTMLVideoElement', FakeMedia); def('HTMLAudioElement', FakeMedia); def('Audio', FakeMedia);
def('Blob', FakeBlob); def('XMLHttpRequest', FakeXHR); def('fetch', fakeFetch); def('FontFace', FakeFontFace);
def('MediaRecorder', class MediaRecorder { constructor() { this.state = 'inactive'; stubWarn('MediaRecorder'); } static isTypeSupported() { return false; } start() { stubWarn('MediaRecorder'); } stop() {} pause() {} resume() {} addEventListener() {} removeEventListener() {} });
def('MediaStream', class MediaStream { constructor(t) { this._tracks = t || []; } getTracks() { return this._tracks; } getVideoTracks() { return []; } getAudioTracks() { return []; } });
def('FinalizationRegistry', FinalizationRegistry);
def('localStorage', webcompat.createPersistentStorage(path.join(SAVE_DIR, 'pmz_localstorage.json')));
def('sessionStorage', webcompat.createMemoryStorage());
def('indexedDB', new Proxy({}, {
  get(_, prop) {
    stubWarn('indexedDB.' + String(prop));
    if (prop === 'open' || prop === 'deleteDatabase') {
      return () => {
        const req = { result: null, error: new Error('indexedDB unsupported'), onerror: null, onsuccess: null, onupgradeneeded: null };
        setImmediate(() => { if (typeof req.onerror === 'function') req.onerror({ target: req }); });
        return req;
      };
    }
    if (prop === 'cmp') return () => 0;
    return undefined;
  }
}));
let displayMode = webgl.normalizeDisplayMode(proc.env.POCKETMZ_ES_DISPLAY_MODE || proc.env.POCKETMZ_DISPLAY_MODE || 'fit');
function currentDisplayMode() { return displayMode; }
def('PMZ_applyDisplayMode', mode => {
  displayMode = webgl.normalizeDisplayMode(mode);
  if (mainGL && typeof mainGL.setDisplayMode === 'function') mainGL.setDisplayMode(displayMode);
  if (typeof ensureMousePos === 'function') ensureMousePos();
  globalThis.PMZ_FORCE_REDRAW = true;
  return displayMode;
});
def('PMZ_applyShader', mode => {
  const m = ensurePostProc().setMode(mode);
  globalThis.PMZ_FORCE_REDRAW = true;
  return m;
});
let hostRenderScaleMode = '';
function normHostRenderScale(mode) {
  return (mode === 'native' || mode === '0.75') ? mode : 'screen';
}
function getRenderScaleMode() {
  return hostRenderScaleMode || proc.env.POCKETMZ_ES_RENDER_SCALE || proc.env.POCKETMZ_RENDER_SCALE || 'screen';
}
def('PMZ_applyRenderScaleHost', mode => {
  hostRenderScaleMode = normHostRenderScale(mode);
  globalThis.__pmzRenderScaleMode = hostRenderScaleMode;
  globalThis.PMZ_FORCE_REDRAW = true;
  return hostRenderScaleMode;
});
// audio: context stub so MZ believes WebAudio exists; AudioManager buffers are replaced after the engine loads (see onAllScriptsLoaded)
// M2-2: real WebAudio subset (pmzrt/webaudio.js over the C mixer + SDL audio). PMZ_AUDIO=off: the old stub (silent, dummy buffers; for baselines).
const AUDIO_ON = proc.env.PMZ_AUDIO !== 'off';
let wa = null;
if (AUDIO_ON) {
  const vol = parseFloat(proc.env.PMZ_VOLUME);   // run-pmzrun.sh: 0.3 in test mode, 1.0 in play mode
  wa = require(path.join(PMZRT_DIR, 'webaudio.js')).create({ pmz, log, warn: warnOnce, volume: vol >= 0 ? vol : 1, dump: proc.env.PMZ_AUDIO_DUMP || '', env: proc.env });
  def('AudioContext', wa.AudioContext); def('AudioBuffer', wa.AudioBuffer);
} else def('AudioContext', class { constructor() { return makeNoopProxy({ state: 'running', currentTime: 0, sampleRate: 44100, decodeAudioData: () => Promise.resolve(makeNoopProxy({ duration: 1, length: 1, numberOfChannels: 2, sampleRate: 44100 })) }); } });
def('webkitAudioContext', globalThis.AudioContext);
const bodyEl = new FakeElement('body'), headEl = new FakeElement('head'), htmlEl = new FakeElement('html');
const doc = Object.assign(new FakeElement('#document'), {
  body: bodyEl, head: headEl, documentElement: htmlEl, activeElement: bodyEl, currentScript: null, readyState: 'complete', visibilityState: 'visible', hidden: false, title: '',
  fonts: c2d.fontSet,
  createElement(tag) {
    tag = String(tag).toLowerCase();
    if (tag === 'canvas') return new c2d.HTMLCanvasElement();
    if (tag === 'img') return new FakeImage();
    if (tag === 'video' || tag === 'audio') return new FakeMedia(tag);
    if (tag === 'style') {
      const el = new FakeElement('style');
      el.sheet = {
        cssRules: [],
        insertRule(rule, idx) {
          const r = String(rule || '');
          this.cssRules.splice(idx || 0, 0, { cssText: r });
          if (/@font-face\b/i.test(r)) {
            const fam = /font-family\s*:\s*([^;}\n]+)/i.exec(r);
            const src = /url\(\s*(?:"([^"]+)"|'([^']+)'|([^)]+))\s*\)/i.exec(r);
            if (fam && src) {
              const rawPart = (src[1] !== undefined ? src[1] : (src[2] !== undefined ? src[2] : (src[3] || '').trim())).replace(/\\/g, '/').split('?')[0];
              let absFile;
              if (path.isAbsolute(rawPart)) {
                absFile = rawPart;
                try { absFile = decodeURIComponent(rawPart); } catch (_) { try { absFile = decodeURI(rawPart); } catch (_2) {} }
              } else {
                absFile = resolvePath(rawPart);
              }
              const file = vfs.resolvePath(absFile);
              try {
                const f = new FakeFontFace(fam[1], 'url("' + file.replace(/"/g, '\\"') + '")', { _resolvedPath: file });
                c2d.fontSet.add(f);
                f.load().then(() => log('font ' + f.family + ' <- ' + path.basename(file)))
                  .catch(e => log('font ' + fam[1].trim() + ' failed: ' + (e && e.message)));
              } catch (e) {}
            }
          }
          return idx || 0;
        },
        deleteRule(idx) { this.cssRules.splice(idx || 0, 1); },
      };
      return el;
    }
    return new FakeElement(tag);
  },
  createElementNS(ns, tag) { return this.createElement(tag); },
  createTextNode(t) { return new FakeElement('#text'); },
  getElementById(id) { return ids[id] || null; },
  hasFocus: () => true,
});
htmlEl.appendChild(headEl); htmlEl.appendChild(bodyEl); doc.appendChild(htmlEl);   // tree for getElementsByTagName
def('document', doc);
for (const k of ['Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'TouchEvent']) if (!(k in globalThis)) def(k, class {});


// ---------- HTML overlay (PocketMZ_Menu layers) ----------
// There is no DOM/CSS here: overlay.js draws what the menu builds (panel, fps box, toast, hint) onto a 640x480 canvas, which is rendered with PIXI on
// top of the game after Graphics.render (window space -> game space: the game canvas is letterboxed into the window by webgl.js).
let ov = null, ovTexDirty = false, fpsTexDirty = false;
let ovGl = null;
function ovEnsureGL(gl) {
  if (ovGl && ovGl.prog) return ovGl;
  if (!gl || !pmz || typeof pmz.createProgram !== 'function') return null;
  const vsSrc = 'attribute vec2 aPos; uniform vec4 uRect; varying vec2 vUv; void main() { vUv = aPos; gl_Position = vec4(uRect.x + aPos.x * uRect.z, uRect.y + aPos.y * uRect.w, 0.0, 1.0); }';
  const fsSrc = 'precision mediump float; varying vec2 vUv; uniform sampler2D uTex; void main() { gl_FragColor = texture2D(uTex, vUv); }';
  const vs = pmz.createShader(0x8B31);
  pmz.shaderSource(vs, vsSrc);
  pmz.compileShader(vs);
  if (!pmz.getShaderParameter(vs, 0x8B81)) { try { pmz.deleteShader(vs); } catch (_) {} return null; }
  const fs = pmz.createShader(0x8B30);
  pmz.shaderSource(fs, fsSrc);
  pmz.compileShader(fs);
  if (!pmz.getShaderParameter(fs, 0x8B81)) { try { pmz.deleteShader(vs); pmz.deleteShader(fs); } catch (_) {} return null; }
  const prog = pmz.createProgram();
  pmz.attachShader(prog, vs);
  pmz.attachShader(prog, fs);
  if (typeof pmz.bindAttribLocation === 'function') pmz.bindAttribLocation(prog, 0, 'aPos');
  pmz.linkProgram(prog);
  if (!pmz.getProgramParameter(prog, 0x8B82)) {
    try { pmz.deleteProgram(prog); pmz.deleteShader(vs); pmz.deleteShader(fs); } catch (_) {}
    return null;
  }
  const uRect = pmz.getUniformLocation(prog, 'uRect');
  const uTex = pmz.getUniformLocation(prog, 'uTex');
  const useVao = !!(gl._hasVao && typeof pmz.createVertexArray === 'function' && typeof pmz.bindVertexArray === 'function');
  const prevAb = gl._bound && gl._bound.ab ? gl._bound.ab._id : 0;
  let prevVaoId = 0;
  if (useVao) {
    prevVaoId = (gl._bound && gl._bound.vao) ? (gl._bound.vao._id || 0) : 0;
    if (!prevVaoId && typeof pmz.getIntegerv === 'function') {
      try { prevVaoId = pmz.getIntegerv(0x85B5, 1)[0] || 0; } catch (_) {}
    }
  }
  let vao = 0;
  if (useVao) {
    vao = pmz.createVertexArray();
    pmz.bindVertexArray(vao);
  }
  const vbo = pmz.createBuffer();
  pmz.bindBuffer(0x8892, vbo);
  pmz.bufferData(0x8892, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), 0x88E4);
  if (vao) {
    pmz.enableVertexAttribArray(0);
    pmz.vertexAttribPointer(0, 2, 0x1406, false, 0, 0);
    pmz.bindVertexArray(prevVaoId);
  }
  pmz.bindBuffer(0x8892, prevAb);
  const mkTex = () => {
    const t = pmz.createTexture();
    pmz.bindTexture(0x0DE1, t);
    pmz.texParameteri(0x0DE1, 0x2801, 0x2601);
    pmz.texParameteri(0x0DE1, 0x2800, 0x2601);
    pmz.texParameteri(0x0DE1, 0x2802, 0x812F);
    pmz.texParameteri(0x0DE1, 0x2803, 0x812F);
    return t;
  };
  const prevAct = gl._activeUnit || 0;
  pmz.activeTexture(0x84C0);
  const prevTex0 = gl._bound && gl._bound.tex2d && gl._bound.tex2d[0] ? gl._bound.tex2d[0]._id : 0;
  const mainTex = mkTex();
  const fpsTexId = (ov && ov.fpsCanvas) ? mkTex() : 0;
  pmz.bindTexture(0x0DE1, prevTex0);
  if (prevAct !== 0) pmz.activeTexture(0x84C0 + prevAct);
  ovGl = { vs, fs, prog, uRect, uTex, vao, vbo, mainTex, fpsTexId };
  return ovGl;
}
function ovUploadCanvasTex(gl, texId, cv) {
  if (!texId || !cv) return;
  if (cv._cv && typeof pmz.texImageCv === 'function') {
    pmz.texImageCv(0x0DE1, 0, 0x1908, 0x1908, 0x1401, cv._cv, false, true, false, 0, 0, texId, 0);
  } else if (cv._cv && typeof pmz.cvReadRGBA === 'function') {
    const rgba = pmz.cvReadRGBA(cv._cv);
    if (rgba) {
      pmz.pixelStorei(0x0CF5, 1);
      pmz.texImage2D(0x0DE1, 0, 0x1908, cv.width | 0, cv.height | 0, 0, 0x1908, 0x1401, rgba, false, true);
      pmz.pixelStorei(0x0CF5, gl._align || 4);
    }
  }
}
function ovComputeLayout() {
  const reg = (typeof dualGameRegion === 'function') ? dualGameRegion() : null;
  const dw = reg ? reg.width : ((typeof glInfo !== 'undefined' && glInfo && glInfo.drawableWidth) || ov.W || 640);
  const dh = reg ? reg.height : ((typeof glInfo !== 'undefined' && glInfo && glInfo.drawableHeight) || ov.H || 480);
  const rx = reg ? reg.x : 0, ry = reg ? reg.y : 0;
  const ws = Math.min(dw / ov.W, dh / ov.H);
  const lx = (dw - ov.W * ws) / 2, ly = (dh - ov.H * ws) / 2;
  if (typeof ov.setTransform === 'function') ov.setTransform(rx + lx, ry + ly, ws);
  return { reg, dw, dh, lx, ly, ws };
}
function ovDrawDirect(gl, layout) {
  const og = ovEnsureGL(gl);
  if (!og) return;
  const t0 = typeof _spk !== 'undefined' && _spk ? nowMs() : 0;
  try {
    const prevFb = gl._fb ? gl._fb._id : (gl._defaultFboId || 0);
    const prevProg = gl._bound && gl._bound.prog ? gl._bound.prog._id : 0;
    const prevAb = gl._bound && gl._bound.ab ? gl._bound.ab._id : 0;
    const canBindVao = typeof pmz.bindVertexArray === 'function';
    const useVao = !!(gl._hasVao && canBindVao);
    let prevVaoId = 0;
    if (useVao) {
      prevVaoId = (gl._bound && gl._bound.vao) ? (gl._bound.vao._id || 0) : 0;
      if (!prevVaoId && typeof pmz.getIntegerv === 'function') {
        try { prevVaoId = pmz.getIntegerv(0x85B5, 1)[0] || 0; } catch (_) {}
      }
    }
    const prevActUnit = gl._activeUnit || 0;
    pmz.activeTexture(0x84C0);
    const prevTex0 = gl._bound && gl._bound.tex2d && gl._bound.tex2d[0] ? gl._bound.tex2d[0]._id : 0;
    const hasCap = typeof gl.isEnabled === 'function';
    const prevScissor = hasCap ? gl.isEnabled(0x0C11) : pmz.isEnabled(0x0C11);
    const prevBlend = hasCap ? gl.isEnabled(0x0BE2) : pmz.isEnabled(0x0BE2);
    const prevDepth = hasCap ? gl.isEnabled(0x0B71) : pmz.isEnabled(0x0B71);
    const prevStencil = hasCap ? gl.isEnabled(0x0B90) : pmz.isEnabled(0x0B90);
    const prevCull = hasCap ? gl.isEnabled(0x0B44) : pmz.isEnabled(0x0B44);
    const prevBlendArr = Array.isArray(gl._blend) ? gl._blend.slice(0, 4) : null;
    const prevColorMask = Array.isArray(gl._colorMask) ? gl._colorMask.slice(0, 4) : null;

    pmz.bindFramebuffer(0x8D40, 0);
    pmz.disable(0x0C11);
    pmz.disable(0x0B71);
    pmz.disable(0x0B90);
    pmz.disable(0x0B44);
    pmz.enable(0x0BE2);
    pmz.blendFunc(1, 0x0303);
    if (typeof pmz.colorMask === 'function') pmz.colorMask(true, true, true, true);

    const { reg, dw, dh, lx, ly, ws } = layout;
    if (reg) pmz.viewport(Math.round(reg.x), Math.round(reg.glY), Math.round(reg.width), Math.round(reg.height));
    else pmz.viewport(0, 0, dw, dh);

    pmz.useProgram(og.prog);
    if (og.uTex >= 0) pmz.uniform1i(og.uTex, 0);
    const curVaoObj = (gl._bound && gl._bound.vao) ? gl._bound.vao : gl._defVao;
    const prevAttr0En = !!(curVaoObj && curVaoObj._attribEnabled && curVaoObj._attribEnabled[0]);
    const prevAttr0 = (curVaoObj && curVaoObj._attribState) ? curVaoObj._attribState[0] : null;
    if (og.vao && useVao) {
      pmz.bindVertexArray(og.vao);
    } else {
      if (canBindVao && (useVao || prevVaoId)) pmz.bindVertexArray(0);
      pmz.bindBuffer(0x8892, og.vbo);
      pmz.enableVertexAttribArray(0);
      pmz.vertexAttribPointer(0, 2, 0x1406, false, 0, 0);
    }

    const drawQuad = (texId, px, py, pw, ph) => {
      const nx = (px / dw) * 2 - 1;
      const ny = 1 - (py / dh) * 2;
      const nw = (pw / dw) * 2;
      const nh = -(ph / dh) * 2;
      pmz.bindTexture(0x0DE1, texId);
      if (og.uRect >= 0) pmz.uniform4f(og.uRect, nx, ny, nw, nh);
      pmz.drawArrays(0x0005, 0, 4);
    };

    if (ovTexDirty) {
      pmz.bindTexture(0x0DE1, og.mainTex);
      ovUploadCanvasTex(gl, og.mainTex, ov.canvas);
      ovTexDirty = false;
    }
    if (fpsTexDirty && og.fpsTexId && ov.fpsCanvas) {
      pmz.bindTexture(0x0DE1, og.fpsTexId);
      ovUploadCanvasTex(gl, og.fpsTexId, ov.fpsCanvas);
      fpsTexDirty = false;
    }

    if (ov.hasMainContent !== false) {
      drawQuad(og.mainTex, lx, ly, ov.W * ws, ov.H * ws);
    }
    if (ov.fpsVisible && og.fpsTexId) {
      const fr = ov.fpsRect || { x: 4, y: 4, w: ov.fpsW || 160, h: ov.fpsH || 32 };
      drawQuad(og.fpsTexId, lx + fr.x * ws, ly + fr.y * ws, fr.w * ws, fr.h * ws);
    }

    if (useVao && og.vao) {
      pmz.bindVertexArray(prevVaoId);
    } else {
      if (prevAttr0 && prevAttr0.buf && !prevAttr0.buf._deleted && prevAttr0.buf._id) {
        pmz.bindBuffer(0x8892, prevAttr0.buf._id);
        pmz.vertexAttribPointer(0, prevAttr0.size, prevAttr0.type, !!prevAttr0.normalized, prevAttr0.stride || 0, prevAttr0.offset || 0);
      }
      if (!prevAttr0En && typeof pmz.disableVertexAttribArray === 'function') {
        pmz.disableVertexAttribArray(0);
      }
    }
    pmz.bindBuffer(0x8892, prevAb);
    pmz.useProgram(prevProg);
    pmz.bindTexture(0x0DE1, prevTex0);
    if (prevActUnit !== 0) pmz.activeTexture(0x84C0 + prevActUnit);
    if (prevBlendArr) {
      pmz.blendFuncSeparate(prevBlendArr[0], prevBlendArr[1], prevBlendArr[2], prevBlendArr[3]);
    }
    if (prevBlend) pmz.enable(0x0BE2); else pmz.disable(0x0BE2);
    if (prevColorMask && typeof pmz.colorMask === 'function') {
      pmz.colorMask(!!prevColorMask[0], !!prevColorMask[1], !!prevColorMask[2], !!prevColorMask[3]);
    }
    if (prevDepth) pmz.enable(0x0B71);
    if (prevStencil) pmz.enable(0x0B90);
    if (prevCull) pmz.enable(0x0B44);
    if (prevScissor) pmz.enable(0x0C11);
    pmz.bindFramebuffer(0x8D40, prevFb);
    if (typeof gl._applyViewport === 'function') gl._applyViewport();
  } finally {
    if (t0) _spk.ovRenderMs += nowMs() - t0;
  }
}
function ovPostDrawCheck(gameDrew, now) {
  if (gameDrew) return false;
  if (!ov) return false;
  if (globalThis.PMZ_FORCE_REDRAW) return true;
  const sig = ovScanSig(doc, getCursor);
  if (!sig.hasAny) return ovWasVis;
  if (sig.inter !== ovLastInterSig) return true;
  return (now - lastGameDrewAt) > 120 && sig.fps === ovLastFpsSig && sig.hasAny;
}
let ovLastInterSig = '', ovLastFpsSig = '', ovWasVis = false;
function ovText(el) {
  let t = el.textContent || '';
  if (!t && el.children) for (const c of el.children) t += ovText(c);
  return String(t);
}
function ovScanSig(doc, getCursor) {
  const sTrim = v => String(v == null ? '' : v).trim();
  const cur = getCursor ? getCursor() : null;
  let inter = '', fps = '', hasAny = !!cur;
  const kids = (doc && doc.body && doc.body.children) || [];
  for (let i = 0; i < kids.length; i++) {
    const el = kids[i];
    if (!el || el.hidden) continue;
    const st = el.style || {}, css = String(st.cssText || '');
    const disp = sTrim(st.display !== undefined && st.display !== '' ? st.display : (/display\s*:\s*([^;]+)/i.exec(css) || [])[1]);
    const vis = sTrim(st.visibility !== undefined && st.visibility !== '' ? st.visibility : (/visibility\s*:\s*([^;]+)/i.exec(css) || [])[1]);
    const op = sTrim(st.opacity !== undefined && st.opacity !== '' ? st.opacity : (/opacity\s*:\s*([^;]+)/i.exec(css) || [])[1]);
    if (disp === 'none' || vis === 'hidden' || op === '0') continue;
    if (el.id === 'pmzMenu') {
      hasAny = true;
      inter += '#M' + JSON.stringify((function dump(e) { return [e.className, ovText(e), (e.children || []).map(dump)]; })(el));
      continue;
    }
    if (el.tagName !== 'DIV' && el.tagName !== 'SPAN' && el.tagName !== 'IMG' && el.tagName !== 'BUTTON') continue;
    const pos = sTrim(st.position !== undefined && st.position !== '' ? st.position : (/position\s*:\s*([^;]+)/i.exec(css) || [])[1]);
    if (!/^(fixed|absolute)$/i.test(pos)) continue;
    hasAny = true;
    const txt = ovText(el);
    const left = sTrim(st.left !== undefined && st.left !== '' ? st.left : (/left\s*:\s*([^;]+)/i.exec(css) || [])[1]);
    const top = sTrim(st.top !== undefined && st.top !== '' ? st.top : (/top\s*:\s*([^;]+)/i.exec(css) || [])[1]);
    const isFps = el.tagName === 'DIV' &&
      (el.id === 'pmzFps' || (left === '4px' && top === '4px')) &&
      /^\d+\s+fps(?:\s+[×x][\d.]+)?$/i.test(txt.trim());
    if (isFps) {
      inter += '#FPS:' + css + '|' + left + '|' + top;
      fps += '#' + txt;
    } else {
      inter += '#F:' + el.tagName + '|' + txt + '|' + css + '|' + (el.src || '') + '|' + (el.complete ? 1 : 0);
    }
  }
  if (cur) inter += '@' + cur.x + ',' + cur.y + ',' + (cur.down ? 1 : 0);
  return { inter, fps, hasAny };
}
function overlayFrame(gameDrew, now, postPresent) {
  if (typeof PIXI === 'undefined' || typeof Graphics === 'undefined') return false;
  if (MV ? !(Graphics._renderer && Graphics._renderer.gl) : !(Graphics.app && Graphics.app.renderer)) return false;   // MV: PIXI v4 Graphics._renderer (WebGLRenderer)
  if (!ov) {
    if (!gameDrew) return false;
    const getViewport = () => {
      const gw = (typeof Graphics !== 'undefined' && Graphics.width) || 640;
      const gh = (typeof Graphics !== 'undefined' && Graphics.height) || 480;
      const s = Math.min(640 / gw, 480 / gh);
      const vw = Math.round(gw * s), vh = Math.round(gh * s);
      const x0 = Math.max(0, Math.floor((640 - vw) / 2));
      const y0 = Math.max(0, Math.floor((480 - vh) / 2));
      return { x0, y0, w: Math.min(640 - x0 * 2, vw), h: Math.min(480 - y0 * 2, vh) };
    };
    ov = require(path.join(BETA_DIR, 'overlay.js')).create({ doc, getCursor, getViewport });
    ovUpdateTransform();
    ovEnsureGL(mainGL);
  }
  function ovUpdateTransform() {
    if (typeof ov.setTransform === 'function') {
      const dw0 = (typeof glInfo !== 'undefined' && glInfo && glInfo.drawableWidth) || ov.W || 640;
      const dh0 = (typeof glInfo !== 'undefined' && glInfo && glInfo.drawableHeight) || ov.H || 480;
      const ws0 = Math.min(dw0 / ov.W, dh0 / ov.H);
      ov.setTransform((dw0 - ov.W * ws0) / 2, (dh0 - ov.H * ws0) / 2, ws0);
    }
  }
  if (typeof dualMenuSuppressOverlay === 'function' && dualMenuSuppressOverlay()) {
    if (ov && ovWasVis) {
      ovWasVis = false; ovLastInterSig = ''; ovLastFpsSig = '';
      if (mainGL && typeof mainGL.clearPendingLetterbox === 'function') {
        mainGL._clearFrames = Math.max(mainGL._clearFrames || 0, 2);
      }
      return true;
    }
    return false;
  }
  const forceRedraw = !gameDrew && !!globalThis.PMZ_FORCE_REDRAW;
  if (forceRedraw) globalThis.PMZ_FORCE_REDRAW = false;
  const sig = ovScanSig(doc, getCursor);
  const fpsOnlyDeferred = !gameDrew && !forceRedraw && ovWasVis && sig.hasAny && sig.fps !== ovLastFpsSig && sig.inter === ovLastInterSig;
  if (fpsOnlyDeferred) return false;
  const st = ov.update({ deferFps: !gameDrew && !forceRedraw });
  if (st === 'draw') {
    if (ov.mainCanvasDirty !== false) ovTexDirty = true;
    if (ov.fpsVisible && ov.fpsCanvas) fpsTexDirty = true;
  }
  if (!gameDrew && !forceRedraw && st === 'draw' && ov.fpsOnlyChange) return false;
  ovLastInterSig = sig.inter;
  ovLastFpsSig = sig.fps;
  ovWasVis = sig.hasAny;
  const renderOv = (protoRender, R, obj, rt, clear) => {
    const t = typeof _spk !== 'undefined' && _spk ? nowMs() : 0;
    try { protoRender.call(R, obj, rt, clear); }
    finally { if (t) _spk.ovRenderMs += nowMs() - t; }
  };
  if (!gameDrew) {
    if (!forceRedraw && typeof isDualDirectTouchActive === 'function' && isDualDirectTouchActive() && !ov.domChanged) return false;
    // Redraw + swap while idle/paused when interactive DOM overlay changed (menu/toast/cursor), forced by async resmooth, or cursor moved while idle >120ms.
    // Pure FPS counter refreshes are deferred to the next gameDrew frame (avoiding full-scene protoRender + overlay redraw).
    if (!forceRedraw && st !== 'draw' && st !== 'hide') return false;
    if (!forceRedraw && st === 'draw' && ov.fpsOnlyChange) return false;
    if (!forceRedraw && !ov.domChanged && (now - lastGameDrewAt) <= 120) return false;
    const R = MV ? Graphics._renderer : Graphics.app.renderer, last = R._lastObjectRendered;
    const curScene = typeof SceneManager !== 'undefined' && SceneManager._scene;
    const canRedrawLast = !postPresent && last && (!curScene || last === curScene);
    const protoRender = (MV ? PIXI.WebGLRenderer : PIXI.Renderer).prototype.render;
    if (canRedrawLast) {
      try { renderOv(protoRender, R, last); }
      catch (e) {
        if (MV && R.currentRenderer && R.currentRenderer.sprites) R.currentRenderer.currentIndex = 0;
        log('overlay backdrop redraw skipped: ' + (e && e.message));
      }
      R._lastObjectRendered = last;
    } else if (!postPresent) {
      if (!ov.domChanged && !forceRedraw) return false;
      pmz.glClearColor(0, 0, 0, 1); pmz.glClear(pmz.COLOR_BUFFER_BIT);
    }
    if (st === 'draw' || st === 'same') {
      const layout = ovComputeLayout();
      if (mainGL) ovDrawDirect(mainGL, layout);
      R._lastObjectRendered = canRedrawLast ? last : null;
      overlayFrame.n = (overlayFrame.n || 0) + 1;
    }
    return true;
  }
  if (st !== 'draw' && st !== 'same') return false;
  const layout = ovComputeLayout();
  if (mainGL) ovDrawDirect(mainGL, layout);
  overlayFrame.n = (overlayFrame.n || 0) + 1;
  return false;
}
function repaintTopForDualIdle() {
  if (typeof PIXI === 'undefined' || typeof Graphics === 'undefined') return false;
  if (MV ? !(Graphics._renderer && Graphics._renderer.gl) : !(Graphics.app && Graphics.app.renderer)) return false;
  const R = MV ? Graphics._renderer : Graphics.app.renderer;
  const last = R && R._lastObjectRendered;
  const curScene = typeof SceneManager !== 'undefined' && SceneManager._scene;
  if (!last || (curScene && last !== curScene)) return false;
  const protoRender = (MV ? PIXI.WebGLRenderer : PIXI.Renderer).prototype.render;
  const t = typeof _spk !== 'undefined' && _spk ? nowMs() : 0;
  try {
    protoRender.call(R, last);
  } catch (e) {
    if (MV && R.currentRenderer && R.currentRenderer.sprites) R.currentRenderer.currentIndex = 0;
    log('dual idle top redraw skipped: ' + (e && e.message));
    return false;
  } finally {
    if (t) _spk.ovRenderMs += nowMs() - t;
  }
  R._lastObjectRendered = last;
  if (ov && ovWasVis && mainGL) {
    const layout = ovComputeLayout();
    ovDrawDirect(mainGL, layout);
    R._lastObjectRendered = last;
  }
  return true;
}
// --- module: beta/src/40-input-mouse.js ---
// ---------- input: SDL events -> engine keyboard & virtual mouse events ----------
// Physical events (play mode) and scripted ones (tests) both go through handleInput(), which turns them into keydown/keyup and
// mousemove/mousedown/mouseup events on `document` / canvas (rmmz/rpg Input & TouchInput listen there).
// Pad buttons follow the exact same gptk map as the NW.js runtime (live-reloaded when edited in PocketMZ_Menu).
const INPUTLOG = proc.env.PMZ_INPUTLOG === '1';
const HANDHELD_HOTKEYS = proc.env.POCKETMZ_HANDHELD_HOTKEYS === '1';
const JSKEY = { enter: 13, return: 13, ok: 13, esc: 27, escape: 27, cancel: 27, shift: 16, ctrl: 17, alt: 18, space: 32, tab: 9, backspace: 8, pageup: 33, pagedown: 34, home: 36, end: 35,
  left: 37, up: 38, right: 39, down: 40, insert: 45, delete: 46 };
for (let i = 0; i < 26; i++) JSKEY[String.fromCharCode(97 + i)] = 65 + i;
for (let i = 0; i < 10; i++) JSKEY[String(i)] = 48 + i;
for (let i = 1; i <= 12; i++) JSKEY['f' + i] = 111 + i;
const KEYNAME = { 13: 'Enter', 27: 'Escape', 16: 'Shift', 17: 'Control', 18: 'Alt', 32: ' ', 9: 'Tab', 8: 'Backspace', 33: 'PageUp', 34: 'PageDown', 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown', 45: 'Insert', 112: 'F1', 113: 'F2', 114: 'F3', 115: 'F4', 116: 'F5', 117: 'F6', 118: 'F7', 119: 'F8', 120: 'F9', 121: 'F10', 122: 'F11', 123: 'F12' };
const KEYCODE_STR = { 13: 'Enter', 27: 'Escape', 16: 'ShiftLeft', 17: 'ControlLeft', 18: 'AltLeft', 32: 'Space', 9: 'Tab', 8: 'Backspace', 33: 'PageUp', 34: 'PageDown', 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown', 45: 'Insert', 112: 'F1', 113: 'F2', 114: 'F3', 115: 'F4', 116: 'F5', 117: 'F6', 118: 'F7', 119: 'F8', 120: 'F9', 121: 'F10', 122: 'F11', 123: 'F12' };
for (let i = 0; i < 26; i++) KEYCODE_STR[65 + i] = 'Key' + String.fromCharCode(65 + i);
for (let i = 0; i < 10; i++) KEYCODE_STR[48 + i] = 'Digit' + String(i);
const GPTK_BTN = { a: 'a', b: 'b', x: 'x', y: 'y', back: 'back', start: 'start', l1: 'leftshoulder', r1: 'rightshoulder', l2: 'lefttrigger', r2: 'righttrigger', l3: 'leftstick', r3: 'rightstick',
  up: 'dpup', down: 'dpdown', left: 'dpleft', right: 'dpright' };
const DEFAULT_GPTK_TEXT = 'back = shift\nstart = esc\na = enter\nb = esc\nx = d\ny = shift\nl1 = pageup\nr1 = pagedown\nl2 = s\nr2 = a\nl3 = mouse_right\nr3 = mouse_left\nup = up\ndown = down\nleft = left\nright = right\nleft_analog_up = up\nleft_analog_down = down\nleft_analog_left = left\nleft_analog_right = right\nright_analog_up = mouse_movement_up\nright_analog_down = mouse_movement_down\nright_analog_left = mouse_movement_left\nright_analog_right = mouse_movement_right\ndeadzone_mode = scaled_radial\ndeadzone = 7200\ndeadzone_scale = 6\nmouse_scale = 5400\n';
const gptkBaseKeys = {};
const gptkBaseMouse = {};
const inputMap = {};      // effective SDL controller button/trigger name (or 'stick:up' ...) -> JS keyCode
const mouseBtnMap = {};   // effective SDL controller button/trigger name -> 'left' | 'right'
const rightStickMap = {}; // 'up'|'down'|'left'|'right' -> JS keyCode (when rightStickMode === 'keys')
let rightStickMode = 'mouse';   // 'mouse' | 'keys' | 'none'
let mouseSpeedScale = 1.0;
const inputCfg = { keyMap: {}, touchSensitivity: 1.0, stickDeadzone: 0.25, cursorSpeed: 1.0 };

function applyEffectiveInputMap() {
  for (const k of Object.keys(inputMap)) delete inputMap[k];
  for (const k of Object.keys(mouseBtnMap)) delete mouseBtnMap[k];
  Object.assign(inputMap, gptkBaseKeys);
  Object.assign(mouseBtnMap, gptkBaseMouse);
  const km = inputCfg.keyMap;
  if (km && typeof km === 'object') {
    for (const [btnId, rawVal] of Object.entries(km)) {
      const slot = GPTK_BTN[String(btnId).toLowerCase()];
      if (!slot) continue;
      delete inputMap[slot];
      delete mouseBtnMap[slot];
      const v = String(rawVal || '').toLowerCase().trim();
      if (!v || v === 'nothing' || v === '\\"' || v === '"') continue;
      if (v === 'mouse_left') mouseBtnMap[slot] = 'left';
      else if (v === 'mouse_right') mouseBtnMap[slot] = 'right';
      else if (JSKEY[v]) inputMap[slot] = JSKEY[v];
    }
  }
}

function loadGptk() {
  for (const k of Object.keys(gptkBaseKeys)) delete gptkBaseKeys[k];
  for (const k of Object.keys(gptkBaseMouse)) delete gptkBaseMouse[k];
  for (const k of Object.keys(rightStickMap)) delete rightStickMap[k];
  rightStickMode = 'none';
  mouseSpeedScale = 1.0;
  let text = '', src = 'default';
  if (USER_GPTK && fs.existsSync(USER_GPTK)) {
    try { text = fs.readFileSync(USER_GPTK, 'utf8'); src = USER_GPTK; } catch (e) {}
  }
  if (!text && GPTK_FILE) {
    try { text = fs.readFileSync(GPTK_FILE, 'utf8'); src = GPTK_FILE; } catch (e) {}
  }
  if (!text) { log('INPUT: no gptk (' + (USER_GPTK || GPTK_FILE) + '), built-in default'); text = DEFAULT_GPTK_TEXT; }
  const noKey = v => v === '\\"' || v === '"' || v === '' || v === 'nothing';
  let sawRight = false;
  for (const rawLine of text.split(/\r?\n/)) {
    if (/^\s*[#;]/.test(rawLine)) continue;
    const line = rawLine.replace(/\s+#.*$/, '');
    const m = /^\s*([a-z0-9_]+)\s*=\s*(.*?)\s*$/i.exec(line); if (!m) continue;
    const n = m[1].toLowerCase(), v = m[2].toLowerCase();
    if (n === 'deadzone_scale') {
      const ds = parseFloat(v);
      if (isFinite(ds) && ds > 0) mouseSpeedScale = Math.max(0.3, Math.min(2.5, ds / 6));
      continue;
    }
    if (n.startsWith('deadzone') || n === 'mouse_scale' || n === 'mouse_delay' || n === 'mouse_slow_scale' || n === 'dpad_mouse_step') continue;
    const ra = /^right_analog_(up|down|left|right)$/.exec(n);
    if (ra) {
      sawRight = true;
      if (v.startsWith('mouse_movement')) rightStickMode = 'mouse';
      else if (noKey(v)) { if (rightStickMode !== 'mouse' && rightStickMode !== 'keys') rightStickMode = 'none'; }
      else if (JSKEY[v]) { rightStickMode = 'keys'; rightStickMap[ra[1]] = JSKEY[v]; }
      continue;
    }
    const sa = /^left_analog_(up|down|left|right)$/.exec(n);
    if (sa) { if (!noKey(v) && JSKEY[v]) gptkBaseKeys['stick:' + sa[1]] = JSKEY[v]; continue; }
    const slot = GPTK_BTN[n];
    if (!slot || noKey(v)) continue;
    if (v === 'mouse_left') gptkBaseMouse[slot] = 'left';
    else if (v === 'mouse_right') gptkBaseMouse[slot] = 'right';
    else if (JSKEY[v]) gptkBaseKeys[slot] = JSKEY[v];
  }
  if (!sawRight) rightStickMode = 'mouse';
  applyEffectiveInputMap();
  log('INPUT map (' + src + '): keys=' + JSON.stringify(inputMap) + ' mouse=' + JSON.stringify(mouseBtnMap) + ' rstick=' + rightStickMode + ' mspeed=' + mouseSpeedScale.toFixed(2));
}
function gptkStamp() {
  if (!USER_GPTK) return 'none';
  try { const s = fs.statSync(USER_GPTK); return s.mtimeMs + ':' + s.size; } catch (e) { return 'none'; }
}
function watchUserGptk() {
  if (!PLAY || !USER_GPTK) return;
  let last = gptkStamp();
  setInterval(() => {
    const cur = gptkStamp();
    if (cur === last) return;
    last = cur;
    releaseAllKeys();
    releaseAllMouse();
    loadGptk();
  }, 1000).unref();
}

const keySources = new Map();   // keyCode -> Set of sources holding it (a key is down while any source holds it)
const btnDown = new Set();      // currently held gamepad button names (Select+X / Select+Start combos)
const stick = { up: false, down: false, left: false, right: false };
const rstick = { up: false, down: false, left: false, right: false };
const trig = { lefttrigger: false, righttrigger: false };
const inputStats = { keydown: 0, keyup: 0, swallowed: 0, mousemove: 0, mousedown: 0, mouseup: 0 };
const isMenuOpen = () => !!(ids.pmzMenu && !ids.pmzMenu.hidden);
const isMenuBlockingInput = () => isMenuOpen() && !(globalThis.__pmzLiveSplit && globalThis.__pmzLiveSplit.active && globalThis.__pmzLiveSplit.focus === 'game');

// ---------- virtual mouse (right stick + L3/R3 + Select+L1 toggle + physical USB/BT mouse) ----------
const vmouse = {
  x: 320, y: 240, rx: 0, ry: 0, lx: 0, ly: 0,
  left: false, right: false,
  btnSources: { left: new Set(), right: new Set() },
  visibleUntil: 0, lastStep: 0, initedPos: false, lastIntX: -1, lastIntY: -1,
};
let vmouseMode = false;
const dpadMouse = { up: false, down: false, left: false, right: false };
function resetVirtualMouseMotion() {
  vmouse.lx = 0; vmouse.ly = 0; vmouse.rx = 0; vmouse.ry = 0;
  vmouse.visibleUntil = 0;
  dpadMouse.up = dpadMouse.down = dpadMouse.left = dpadMouse.right = false;
}
function setVirtualMouseMode(on, silent) {
  const next = !!on;
  if (next && typeof isDualStickMouseDisabled === 'function' && isDualStickMouseDisabled()) {
    vmouseMode = false;
    resetVirtualMouseMotion();
    return false;
  }
  if (next === vmouseMode) return vmouseMode;
  vmouseMode = next;
  releaseAllKeys();
  releaseAllMouse();
  resetVirtualMouseMotion();
  for (const dir of ['up', 'down', 'left', 'right']) stick[dir] = false;
  const now = nowMs();
  if (vmouseMode) {
    ensureMousePos();
    vmouse.visibleUntil = now + 3000;
    moveMouseTo(vmouse.x, vmouse.y, now, true);
  }
  if (!silent) {
    const menuApi = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
    if (menuApi && typeof menuApi.command === 'function') {
      try { menuApi.command('vmouse ' + (vmouseMode ? '1' : '0')); } catch (e) {}
    }
  }
  log('INPUT: vmouseMode=' + (vmouseMode ? '1' : '0'));
  return vmouseMode;
}
globalThis.__pmzVmouse = {
  get: () => vmouseMode,
  set: (v, silent) => setVirtualMouseMode(v, silent),
  toggle: () => setVirtualMouseMode(!vmouseMode),
};
function mouseBounds() {
  const dw = (glInfo && glInfo.drawableWidth) || 640, dh = (glInfo && glInfo.drawableHeight) || 480;
  const b = mainCanvas ? canvasScreenRect(mainCanvas) : { left: 0, top: 0, right: dw, bottom: dh, width: dw, height: dh };
  const left = Math.max(0, b.left), top = Math.max(0, b.top);
  const right = Math.min(dw, b.right), bottom = Math.min(dh, b.bottom);
  if (right <= left || bottom <= top) return { left: 0, top: 0, right: dw, bottom: dh, width: dw, height: dh };
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}
function ensureMousePos() {
  const b = mouseBounds();
  if (!vmouse.initedPos) {
    vmouse.x = b.left + b.width / 2;
    vmouse.y = b.top + b.height / 2;
    vmouse.initedPos = true;
  } else {
    vmouse.x = Math.max(b.left, Math.min(b.right - 1, vmouse.x));
    vmouse.y = Math.max(b.top, Math.min(b.bottom - 1, vmouse.y));
  }
}
function fireMouse(type, btn, extra) {
  const x = Math.round(vmouse.x), y = Math.round(vmouse.y);
  const buttons = (vmouse.left ? 1 : 0) | (vmouse.right ? 2 : 0);
  const target = mainCanvas || doc;
  const ev = Object.assign({
    type, target, currentTarget: target,
    clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y,
    offsetX: mainCanvas ? x - mainCanvas.offsetLeft : x,
    offsetY: mainCanvas ? y - mainCanvas.offsetTop : y,
    button: btn, buttons, which: btn === 0 ? 1 : btn === 2 ? 3 : 0,
    ctrlKey: false, shiftKey: false, altKey: false, metaKey: false,
    defaultPrevented: false, _stop: false, _stopProp: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this._stopProp = true; },
    stopImmediatePropagation() { this._stop = true; this._stopProp = true; },
  }, extra);
  if (type in inputStats) inputStats[type]++;
  if (mainCanvas) fire(mainCanvas, type, ev);
  if (!ev._stopProp) fire(doc, type, ev);
  if (!ev._stopProp) fire(winListeners, type, ev);
}
function moveMouseTo(nx, ny, now, forceFire, silentCursor, suppressMove) {
  const b = mouseBounds();
  vmouse.initedPos = true;
  vmouse.x = Math.max(b.left, Math.min(b.right - 1, nx));
  vmouse.y = Math.max(b.top, Math.min(b.bottom - 1, ny));
  if (!silentCursor) vmouse.visibleUntil = now + 3000;
  const ix = Math.round(vmouse.x), iy = Math.round(vmouse.y);
  if (suppressMove) {
    vmouse.lastIntX = ix; vmouse.lastIntY = iy;
  } else if (forceFire || ix !== vmouse.lastIntX || iy !== vmouse.lastIntY) {
    vmouse.lastIntX = ix; vmouse.lastIntY = iy;
    fireMouse('mousemove', 0);
  }
}
function mousePress(src, which, silentCursor) {
  if (which === 'left' && typeof ov !== 'undefined' && ov && ov.hitTargets && ov.hitTargets.length) {
    ensureMousePos();
    const dw = (glInfo && glInfo.drawableWidth) || ov.W || 640;
    const dh = (glInfo && glInfo.drawableHeight) || ov.H || 480;
    const ox = vmouse.x * (ov.W / dw), oy = vmouse.y * (ov.H / dh);
    for (let i = ov.hitTargets.length - 1; i >= 0; i--) {
      const h = ov.hitTargets[i];
      if (ox >= h.x && ox <= h.x + h.w && oy >= h.y && oy <= h.y + h.h) {
        if (typeof h.el.click === 'function') h.el.click();
        return;
      }
    }
  }
  if (isMenuBlockingInput()) return;
  const s = vmouse.btnSources[which]; if (!s) return;
  const first = s.size === 0; s.add(src);
  if (!first) return;
  ensureMousePos();
  const now = nowMs();
  if (!silentCursor) vmouse.visibleUntil = now + 3000;
  vmouse[which] = true;
  fireMouse('mousemove', 0);
  fireMouse('mousedown', which === 'left' ? 0 : 2);
}
function mouseRelease(src, which, silentCursor) {
  const s = vmouse.btnSources[which]; if (!s || !s.delete(src)) return;
  if (s.size > 0) return;
  if (!vmouse[which]) return;
  vmouse[which] = false;
  if (!silentCursor) vmouse.visibleUntil = nowMs() + 3000;
  fireMouse('mouseup', which === 'left' ? 0 : 2);
}
function releaseAllMouse() {
  for (const which of ['left', 'right']) {
    const s = vmouse.btnSources[which];
    if (s.size || vmouse[which]) {
      s.clear();
      if (vmouse[which]) { vmouse[which] = false; fireMouse('mouseup', which === 'left' ? 0 : 2); }
    }
  }
}
function stepVirtualMouse(now) {
  const dt = vmouse.lastStep ? Math.min(0.05, Math.max(0, (now - vmouse.lastStep) / 1000)) : 0;
  vmouse.lastStep = now;
  if (typeof isDualStickMouseDisabled === 'function' && isDualStickMouseDisabled()) return;
  if (isMenuBlockingInput()) {
    if (vmouse.left || vmouse.right) releaseAllMouse();
    return;
  }
  const effCursorSpeed = Math.max(0.3, Math.min(3.0, mouseSpeedScale * (Number(inputCfg.cursorSpeed) || 1.0)));
  const stickDZ = Math.max(0.1, Math.min(0.45, Number(inputCfg.stickDeadzone) || 0.25));
  if (dt <= 0) return;
  if (vmouseMode) {
    const dx = (dpadMouse.right ? 1 : 0) - (dpadMouse.left ? 1 : 0);
    const dy = (dpadMouse.down ? 1 : 0) - (dpadMouse.up ? 1 : 0);
    if (dx || dy) {
      const mag = Math.hypot(dx, dy);
      const speed = 360 * effCursorSpeed;
      ensureMousePos();
      moveMouseTo(vmouse.x + (dx / mag) * speed * dt, vmouse.y + (dy / mag) * speed * dt, now, false);
      return;
    }
    const lnx = vmouse.lx / 32767, lny = vmouse.ly / 32767;
    const lmag = Math.hypot(lnx, lny);
    if (lmag > stickDZ) {
      ensureMousePos();
      const t = Math.min(1, (lmag - stickDZ) / (1 - stickDZ));
      const speed = (55 + 305 * t * t) * effCursorSpeed;
      moveMouseTo(vmouse.x + (lnx / lmag) * speed * dt, vmouse.y + (lny / lmag) * speed * dt, now, false);
    }
    return;
  }
  if (rightStickMode !== 'mouse') return;
  const nx = vmouse.rx / 32767, ny = vmouse.ry / 32767;
  const mag = Math.hypot(nx, ny);
  if (mag <= stickDZ) return;
  ensureMousePos();
  const t = Math.min(1, (mag - stickDZ) / (1 - stickDZ));
  const speed = (55 + 305 * t * t) * effCursorSpeed;   // ~360 px/s at normal
  moveMouseTo(vmouse.x + (nx / mag) * speed * dt, vmouse.y + (ny / mag) * speed * dt, now, false);
}
globalThis.__pmzApplyInputConfig = function(cfg) {
  if (!cfg || typeof cfg !== 'object') return;
  if (cfg.keyMap !== undefined) {
    inputCfg.keyMap = (cfg.keyMap && typeof cfg.keyMap === 'object' && !Array.isArray(cfg.keyMap)) ? Object.assign({}, cfg.keyMap) : {};
  }
  if (typeof cfg.touchSensitivity === 'number' && isFinite(cfg.touchSensitivity)) {
    inputCfg.touchSensitivity = Math.max(0.4, Math.min(2.5, cfg.touchSensitivity));
    if (typeof dualState !== 'undefined' && dualState) dualState.touchSensitivity = inputCfg.touchSensitivity;
  }
  if (typeof cfg.stickDeadzone === 'number' && isFinite(cfg.stickDeadzone)) {
    inputCfg.stickDeadzone = Math.max(0.1, Math.min(0.45, cfg.stickDeadzone));
  }
  if (typeof cfg.cursorSpeed === 'number' && isFinite(cfg.cursorSpeed)) {
    inputCfg.cursorSpeed = Math.max(0.4, Math.min(2.5, cfg.cursorSpeed));
  }
  releaseAllKeys();
  releaseAllMouse();
  applyEffectiveInputMap();
};
globalThis.__pmzReleaseInputKeys = function() {
  releaseAllKeys();
  releaseAllMouse();
};
function getCursor() {
  if (isMenuBlockingInput()) return null;
  if (typeof isDualDirectTouchActive === 'function' && isDualDirectTouchActive()) return null;
  if (!vmouseMode && nowMs() > vmouse.visibleUntil) return null;
  ensureMousePos();
  return { x: Math.round(vmouse.x), y: Math.round(vmouse.y), down: vmouse.left || vmouse.right };
}

function fireKey(type, code) {
  const keyStr = KEYNAME[code] || String.fromCharCode(code).toLowerCase();
  const codeStr = KEYCODE_STR[code] || '';
  const ev = { keyCode: code, which: code, key: keyStr, code: codeStr, ctrlKey: code === 17, shiftKey: code === 16, altKey: code === 18, metaKey: false, repeat: false, preventDefault: noop, stopPropagation: noop };
  ev._stop = false; ev.stopImmediatePropagation = () => { ev._stop = true; };
  inputStats[type]++;
  fire(winListeners, type, ev);   // window listeners first (PocketMZ_Menu captures keys there); stopImmediatePropagation keeps the key from the engine
  if (!ev._stop) { ev.target = doc; fire(doc, type, ev); }
}
function keyPress(src, code) { let s = keySources.get(code); if (!s) keySources.set(code, s = new Set()); const first = s.size === 0; s.add(src); if (first) fireKey('keydown', code); }
function keyRelease(src, code) { const s = keySources.get(code); if (!s || !s.delete(src)) return; if (s.size === 0) fireKey('keyup', code); }
function releaseAllKeys() { for (const [code, s] of keySources) if (s.size) { s.clear(); fireKey('keyup', code); } }
function handleMapped(slot, down) {
  const k = inputMap[slot];
  if (k) { (down ? keyPress : keyRelease)('btn:' + slot, k); return; }
  const mb = mouseBtnMap[slot];
  if (mb) (down ? mousePress : mouseRelease)('btn:' + slot, mb);
}
function sdlKeyToJs(sym) {
  if (sym >= 97 && sym <= 122) return sym - 32; if (sym >= 48 && sym <= 57) return sym;
  const t = { 13: 13, 27: 27, 32: 32, 8: 8, 9: 9, 0x40000052: 38, 0x40000051: 40, 0x40000050: 37, 0x4000004F: 39, 0x4000004B: 33, 0x4000004E: 34, 0x400000E1: 16, 0x400000E5: 16, 0x400000E0: 17, 0x400000E4: 17, 0x400000E2: 18, 0x400000E6: 18, 0x40000049: 45, 0x4000004A: 36, 0x4000004D: 35 };
  if (t[sym]) return t[sym];
  if (sym >= 0x4000003A && sym <= 0x40000045) return 112 + sym - 0x4000003A;   // F1..F12
  return 0;
}
function quitCombo() { if (PLAY && !NOQUIT) requestQuit('Select+Start'); else log('INPUT: Select+Start (ignored in ' + (PLAY ? 'PMZ_NOQUIT' : 'test') + ' mode)'); }
function toggleMenuCombo() {
  if (!PLAY) return;
  const menuApi = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
  if (menuApi && typeof menuApi.command === 'function') {
    try { menuApi.command('menu'); } catch (e) {}
  }
}
function checkMsgToggleKey(btn) {
  const menuApi = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
  if (menuApi && typeof menuApi.state === 'function') {
    try { if (menuApi.state().open) return false; } catch (_) {}
  }
  const msgApi = globalThis.PMZ_MSG_ASSIST || (globalThis.window && globalThis.window.PMZ_MSG_ASSIST);
  if (!msgApi || typeof msgApi.getConfig !== 'function') return false;
  const cfg = msgApi.getConfig();
  const selHeld = btnDown.has('back');
  let evKey = null;
  if (btn === 'righttrigger') evKey = selHeld ? 'select+r2' : 'r2';
  else if (btn === 'lefttrigger') evKey = selHeld ? 'select+l2' : 'l2';
  else if (btn === 'rightshoulder' && selHeld) evKey = 'select+r1';
  if (!evKey) return false;
  if (cfg.skipToggleKey && cfg.skipToggleKey !== 'off' && evKey === cfg.skipToggleKey) {
    if (typeof msgApi.toggleSkip === 'function') msgApi.toggleSkip(true);
    return true;
  }
  if (cfg.autoToggleKey && cfg.autoToggleKey !== 'off' && evKey === cfg.autoToggleKey) {
    if (typeof msgApi.toggleAuto === 'function') msgApi.toggleAuto(true);
    return true;
  }
  return false;
}
function titleCombo() {
  if (!PLAY) return;
  const menuApi = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
  if (menuApi && typeof menuApi.command === 'function') {
    try { menuApi.command('title'); } catch (e) {}
  }
}
function handleInput(e) {
  switch (e.type) {
    case 'controlleradded': log('INPUT: controller added ' + e.name); return;
    case 'controllerremoved': btnDown.clear(); log('INPUT: controller removed'); return;
    case 'buttondown': case 'buttonup': {
      const down = e.type === 'buttondown', b = e.button;
      if (down) {
        const firstDown = !btnDown.has(b);
        btnDown.add(b);
        if (!HANDHELD_HOTKEYS && firstDown) {
          if (typeof dualCheckCombo === 'function' && dualCheckCombo(b, true, btnDown)) {
            releaseAllKeys(); releaseAllMouse();
            return;
          }
          if ((b === 'start' && btnDown.has('back')) || (b === 'back' && btnDown.has('start'))) {
            releaseAllKeys(); releaseAllMouse();
            quitCombo();
            return;
          }
          if ((b === 'x' && btnDown.has('back')) || (b === 'back' && btnDown.has('x'))) {
            releaseAllKeys(); releaseAllMouse();
            toggleMenuCombo();
            return;
          }
          if ((b === 'y' && btnDown.has('back')) || (b === 'back' && btnDown.has('y'))) {
            releaseAllKeys(); releaseAllMouse();
            titleCombo();
            return;
          }
          if ((b === 'leftshoulder' && btnDown.has('back')) || (b === 'back' && btnDown.has('leftshoulder'))) {
            if (typeof isDualStickMouseDisabled === 'function' && isDualStickMouseDisabled()) return;
            if (typeof setVirtualMouseMode === 'function') setVirtualMouseMode(!vmouseMode);
            return;
          }
          if (checkMsgToggleKey(b)) {
            return;
          }
        }
      } else {
        btnDown.delete(b);
      }
      if (isMenuBlockingInput()) {
        const MENU_BYPASS = { a: 13, b: 27, leftshoulder: 33, rightshoulder: 34, dpup: 38, dpdown: 40, dpleft: 37, dpright: 39, x: 88, y: 89 };
        if (MENU_BYPASS[b]) {
          (down ? keyPress : keyRelease)('menu:' + b, MENU_BYPASS[b]);
          return;
        }
      }
      if (typeof vmouseMode !== 'undefined' && vmouseMode && !isMenuBlockingInput()) {
        if (b === 'dpup' || b === 'dpdown' || b === 'dpleft' || b === 'dpright') {
          dpadMouse[b.slice(2)] = down;
          return;
        }
        if (b === 'a') { (down ? mousePress : mouseRelease)('vmouse:a', 'left'); return; }
        if (b === 'b') { (down ? mousePress : mouseRelease)('vmouse:b', 'right'); return; }
      }
      handleMapped(b, down);
      return; }
    case 'axis': {
      const v = e.value, a = e.axis;
      if (a === 'lefttrigger' || a === 'righttrigger') {
        const on = trig[a] ? v > 8000 : v > 16000; if (on === trig[a]) return; trig[a] = on;
        if (on && checkMsgToggleKey(a)) return;
        handleMapped(a, on); return;
      }
      if (a === 'leftx' || a === 'lefty') {
        const neg = a === 'leftx' ? 'left' : 'up', pos = a === 'leftx' ? 'right' : 'down';
        const stickDZ = Math.max(0.1, Math.min(0.45, Number(inputCfg.stickDeadzone) || 0.25));
        const digOn = Math.round(32767 * Math.max(0.2, Math.min(0.85, stickDZ * 2)));
        const digOff = Math.round(digOn * 0.7);
        const stickMouseBlocked = (typeof isDualStickMouseDisabled === 'function' && isDualStickMouseDisabled());
        if (!stickMouseBlocked && typeof vmouseMode !== 'undefined' && vmouseMode && !isMenuBlockingInput()) {
          if (typeof vmouse !== 'undefined') { if (a === 'leftx') vmouse.lx = v; else vmouse.ly = v; }
          for (const dir of [neg, pos]) {
            if (stick[dir]) { stick[dir] = false; const k = inputMap['stick:' + dir]; if (k) keyRelease('stick:' + dir, k); }
          }
          return;
        }
        if (typeof vmouse !== 'undefined') { vmouse.lx = 0; vmouse.ly = 0; }
        const MENU_STICK = { left: 37, up: 38, right: 39, down: 40 };
        const menuOpen = isMenuBlockingInput();
        for (const [dir, active] of [[neg, v < -(stick[neg] ? digOff : digOn)], [pos, v > (stick[pos] ? digOff : digOn)]]) {
          if (active === stick[dir]) continue; stick[dir] = active;
          const k = menuOpen ? MENU_STICK[dir] : inputMap['stick:' + dir];
          if (k) (active ? keyPress : keyRelease)('stick:' + dir, k);
        }
        return;
      }
      if (a === 'rightx' || a === 'righty') {
        const stickDZ = Math.max(0.1, Math.min(0.45, Number(inputCfg.stickDeadzone) || 0.25));
        const digOn = Math.round(32767 * Math.max(0.2, Math.min(0.85, stickDZ * 2)));
        const digOff = Math.round(digOn * 0.7);
        const stickMouseBlocked = (typeof isDualStickMouseDisabled === 'function' && isDualStickMouseDisabled());
        if (stickMouseBlocked) { vmouse.rx = 0; vmouse.ry = 0; }
        else { if (a === 'rightx') vmouse.rx = v; else vmouse.ry = v; }
        if (rightStickMode === 'keys') {
          const neg = a === 'rightx' ? 'left' : 'up', pos = a === 'rightx' ? 'right' : 'down';
          for (const [dir, active] of [[neg, v < -(rstick[neg] ? digOff : digOn)], [pos, v > (rstick[pos] ? digOff : digOn)]]) {
            if (active === rstick[dir]) continue; rstick[dir] = active;
            const k = rightStickMap[dir]; if (k) (active ? keyPress : keyRelease)('rstick:' + dir, k);
          }
        }
        return;
      }
      return; }
    case 'syskey': {
      if (typeof dualHandleSysKey === 'function') {
        if (dualHandleSysKey(e, btnDown)) { releaseAllKeys(); releaseAllMouse(); }
      }
      return; }
    case 'touchstart': case 'touchmove': case 'touchend': {
      if (typeof dualHandleTouch === 'function') dualHandleTouch(e);
      return; }
    case 'mousemove': {
      if (!isMenuBlockingInput()) moveMouseTo(e.x, e.y, nowMs(), false);
      return; }
    case 'mousedown': case 'mouseup': {
      const down = e.type === 'mousedown';
      const which = e.button === 1 ? 'left' : e.button === 3 ? 'right' : null;
      if (!which) return;
      if (down) {
        if (!isMenuBlockingInput()) moveMouseTo(e.x, e.y, nowMs(), false);
        else if (which === 'left' && e.x !== undefined && e.y !== undefined) { vmouse.x = Number(e.x) || 0; vmouse.y = Number(e.y) || 0; }
      }
      (down ? mousePress : mouseRelease)('sdlmouse:' + which, which);
      return; }
    case 'wheel': {
      if (isMenuBlockingInput()) return;
      fireMouse('wheel', 0, { deltaX: -(e.dx || 0) * 40, deltaY: -(e.dy || 0) * 40, wheelDelta: (e.dy || 0) * 120 });
      return; }
    case 'keydown': case 'keyup': {
      const down = e.type === 'keydown'; if (e.repeat) return;
      const k = sdlKeyToJs(e.keycode); if (k) (down ? keyPress : keyRelease)('key:' + e.keycode, k);
      return; }
  }
}
// play mode: leave after Select+Start / window close; saves in flight (async pako + file write) are finished first
let pendingSaves = 0, activeSaveWrites = 0, quitting = false;
async function requestQuit(why, opts) {
  if (quitting) return; quitting = true; log('QUIT requested: ' + why);
  const maxWaitMs = (opts && typeof opts.maxWaitMs === 'number') ? opts.maxWaitMs : 8000;
  const exitCode = (opts && opts.exitCode !== undefined) ? opts.exitCode : 0;
  try { if (globalThis.localStorage && globalThis.localStorage.flush) globalThis.localStorage.flush(); } catch (_) {}
  const t0 = Date.now(); while ((pendingSaves + activeSaveWrites) > 0 && Date.now() - t0 < maxWaitMs) await sleep(50);
  if ((pendingSaves + activeSaveWrites) > 0) log('QUIT: ' + (pendingSaves + activeSaveWrites) + ' save(s) still pending after ' + maxWaitMs + ' ms');
  try { if (globalThis.localStorage && globalThis.localStorage.flush) globalThis.localStorage.flush(); } catch (_) {}
  try { if (globalThis.Worker && globalThis.Worker.terminateAll) await globalThis.Worker.terminateAll(); } catch (_) {}
  finish(exitCode);
}
if (PLAY) {
  const onTermSignal = sig => {
    log('SIGNAL received: ' + sig);
    requestQuit('signal:' + sig, { maxWaitMs: 2500, exitCode: 0 });
  };
  try { proc.on('SIGTERM', () => onTermSignal('SIGTERM')); } catch (_) {}
  try { proc.on('SIGINT', () => onTermSignal('SIGINT')); } catch (_) {}
}
// NW.js stand-ins for the PocketMZ_* patches (see runScript): `nw` (__dirname = the thin copy, App.quit = leave like F2+Start), a `process` that
// adds process.mainModule.filename (the page file, as in NW.js: patches take its dirname as the thin copy), and the window that carries them.
const nwShim = {
  __dirname: MV ? path.dirname(GAME) : GAME, /* the thin copy root (MV: the folder above www/) */ App: { argv: [], dataPath: '/tmp', quit() { if (PLAY && !NOQUIT) requestQuit('nw.App.quit'); else log('nw.App.quit ignored (' + (PLAY ? 'PMZ_NOQUIT' : 'test mode') + ')'); } },
  Window: { get: () => makeNoopProxy() },
};
const patchProcess = new Proxy(proc, { get(t, k) { if (k === 'mainModule') return { filename: resolvePath('index.html') }; const v = t[k]; return typeof v === 'function' ? v.bind(t) : v; } });
const patchWindow = new Proxy(globalThis, {
  get(t, k) { return k === 'require' ? (n => n === 'fs' ? vfsFs : require(n)) : k === 'process' ? patchProcess : k === 'nw' ? nwShim : t[k]; },
  set(t, k, v) { t[k] = v; return true; },
});
// NW-style local-file saves. Utils.isNwjs() stays false here (no global require/process for the page), so StorageManager is switched to
// its local mode by hand: same files, same format (<dir>/fileN.rmmzsave, config/global.rmmzsave) as the NW.js runtime.
function patchStorage() {
  fs.mkdirSync(SAVE_DIR, { recursive: true });
  const S = StorageManager;
  if (MV) {   // MV: <dir>/file1.rpgsave, config.rpgsave, global.rpgsave (LZString base64), same files as NW.js; the engine's own versions call require('fs')
    S.isLocalMode = () => true;
    S.localFileDirectoryPath = () => SAVE_DIR;
    S.saveToLocalFile = function (id, json) {
      fs.mkdirSync(SAVE_DIR, { recursive: true });
      activeSaveWrites++;
      try { memguard.atomicWriteFileSync(fs, this.localFilePath(id), LZString.compressToBase64(json)); }
      finally { activeSaveWrites--; }
    };
    S.saveToLocalFile._pmzAtomic = true;
    const rd = f => fs.existsSync(f) ? fs.readFileSync(f, { encoding: 'utf8' }) : null;
    S.loadFromLocalFile = function (id) { return LZString.decompressFromBase64(rd(this.localFilePath(id))); };
    S.loadFromLocalBackupFile = function (id) { return LZString.decompressFromBase64(rd(this.localFilePath(id) + '.bak')); };
    S.localFileBackupExists = function (id) { return fs.existsSync(this.localFilePath(id) + '.bak'); };
    S.localFileExists = function (id) { return fs.existsSync(this.localFilePath(id)); };
    S.removeLocalFile = function (id) { const f = this.localFilePath(id); if (fs.existsSync(f)) fs.unlinkSync(f); };
    S.backup = function () {};
    S.cleanBackup = function () {};
    S.restoreBackup = function () {};
    S.backupExists = function () { return false; };
    log('SAVES: local mode (MV), dir ' + SAVE_DIR);
    return;
  }
  try {
    for (const fn of fs.readdirSync(SAVE_DIR)) {
      const m = /^(.+\.rmmzsave)_$/i.exec(fn);
      if (!m) continue;
      const bakPath = path.join(SAVE_DIR, fn);
      const livePath = path.join(SAVE_DIR, m[1]);
      try {
        const bakSt = fs.statSync(bakPath);
        if (!bakSt || !bakSt.isFile() || !(bakSt.size > 0)) continue;
        let liveOk = false;
        if (fs.existsSync(livePath)) {
          const liveSt = fs.statSync(livePath);
          if (liveSt && liveSt.isFile() && liveSt.size > 0) liveOk = true;
        }
        if (!liveOk) {
          fs.renameSync(bakPath, livePath);
          log('SAVES: recovered orphaned backup ' + fn + ' -> ' + m[1]);
        }
      } catch (_) {}
    }
  } catch (_) {}
  S.isLocalMode = () => true;
  S.fileDirectoryPath = () => SAVE_DIR;
  S.fsMkdir = p => { if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true }); };
  S.fsRename = (a, b) => { if (fs.existsSync(a)) fs.renameSync(a, b); };
  S.fsUnlink = p => { if (fs.existsSync(p)) fs.unlinkSync(p); };
  S.fsReadFile = p => fs.existsSync(p) ? fs.readFileSync(p, { encoding: 'utf8' }) : null;
  S.fsWriteFile = (p, d) => {
    activeSaveWrites++;
    try { memguard.atomicWriteFileSync(fs, p, d); }
    finally { activeSaveWrites--; }
  };
  S.fsWriteFile._pmzAtomic = true;
  S.saveToLocalFile = function (saveName, zip) {
    return new Promise((resolve, reject) => {
      try {
        fs.mkdirSync(SAVE_DIR, { recursive: true });
        S.fsWriteFile(S.filePath(saveName), zip);
        resolve();
      } catch (e) {
        reject(e);
      }
    });
  };
  S.saveToLocalFile._pmzAtomic = true;
  S.localFileExists = n => fs.existsSync(S.filePath(n));
  const so = S.saveObject;
  S.saveObject = function () { pendingSaves++; return so.apply(this, arguments).finally(() => { pendingSaves--; }); };
  log('SAVES: local mode, dir ' + SAVE_DIR);
}

(async () => {
  await measure('bare_node');
  loadGptk();
  watchUserGptk();
  initWindow();   // before shims are used by anything; process + this script only
  if (MV) await bootIndexHtml();   // MV: index.html lists every script (PIXI v4, rpg_*.js, plugins.js, main.js) and the font stylesheet
  else {
    // MZ: load main.js like index.html does (it loads the rest itself)
    const mainEl = new FakeElement('script'); mainEl.src = 'file://' + path.join(GAME, 'js', 'main.js'); mainEl.type = 'text/javascript';
    bodyEl.appendChild(mainEl);
  }
})();
// MV: do what the browser does with the game's index.html: @font-face rules of its stylesheets (loaded before the first script; MV's own
// "is GameFont loaded" check is document.fonts.check(), always true here), then <script src> in order.
async function bootIndexHtml() {
  // MV plugins assume NW.js (require('fs'), process.mainModule.filename, nw.gui) without asking Utils.isNwjs(), so MV gets the NW globals too (like
  // α): Utils.isNwjs() is true, StorageManager's own local-file mode works (patchStorage only redirects the folder). PMZ_NWJS=0: browser-only globals.
  if (proc.env.PMZ_NWJS !== '0') {
    const gui = { Window: { get: () => makeNoopProxy() }, App: nwShim.App, Shell: { openExternal: noop, openItem: noop, showItemInFolder: noop } };
    def('require', n => n === 'nw.gui' ? gui : n === 'fs' ? vfsFs : require(n)); def('process', patchProcess); def('nw', nwShim);
  }
  const html = vfs.readFileSync(path.join(GAME, 'index.html'), 'utf8');
  const attr = (tag, name) => { const m = new RegExp('\\b' + name + '\\s*=\\s*(["\'])(.*?)\\1', 'i').exec(tag); return m ? m[2] : null; };
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
    const href = /stylesheet/i.test(attr(tag, 'rel') || '') && attr(tag, 'href'); if (!href) continue;
    let css = ''; try { css = vfs.readFileSync(resolvePath(href), 'utf8'); } catch (e) { log('index.html: stylesheet ' + href + ' not readable'); continue; }
    const dir = path.dirname(resolvePath(href));
    for (const m of css.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
      const fam = /font-family\s*:\s*([^;]+)/i.exec(m[1]), src = /url\(\s*(?:"([^"]+)"|'([^']+)'|([^)]+))\s*\)/i.exec(m[1]);
      if (!fam || !src) continue;
      const rawPart = (src[1] !== undefined ? src[1] : (src[2] !== undefined ? src[2] : (src[3] || '').trim())).replace(/\\/g, '/').split('?')[0];
      let dec = rawPart;
      try { dec = decodeURIComponent(rawPart); } catch (_) { try { dec = decodeURI(rawPart); } catch (_2) {} }
      const absFile = path.isAbsolute(dec) ? dec : path.join(dir, dec);
      const file = vfs.resolvePath(absFile);
      try { const f = new FakeFontFace(fam[1], 'url("' + file.replace(/"/g, '\\"') + '")', { _resolvedPath: file }); document.fonts.add(f); await f.load(); log('font ' + f.family + ' <- ' + path.basename(file)); }
      catch (e) { log('font ' + fam[1].trim() + ' failed: ' + (e && e.message)); }
    }
  }
  for (const tag of html.match(/<script\b[^>]*>/gi) || []) {
    const src = attr(tag, 'src'); if (!src) continue;
    const el = new FakeElement('script'); el.src = src; el.type = 'text/javascript'; bodyEl.appendChild(el);
  }
}
// --- module: beta/src/45-dualscreen.js ---
// ---------- BananaOS dual-screen (1024x1536) viewport isolation, GT911 touch & Mode A/B/C/D (D1+D2) ----------
const DUAL_ENABLED = proc.env.PMZ_DUAL_SCREEN === '1';
const DUAL_W = Math.max(1, parseInt(proc.env.PMZ_WIN_W || '', 10) || 1024);
const DUAL_TOTAL_H = Math.max(2, parseInt(proc.env.PMZ_WIN_H || '', 10) || 1536);
const DUAL_PANEL_H = Math.floor(DUAL_TOTAL_H / 2);
const DUAL_TOP_BL_PATH = proc.env.PMZ_TOP_BL_POWER || '';
const DUAL_BOT_BL_PATH = proc.env.PMZ_BOT_BL_POWER || proc.env.PMZ_BOT_BL_PATH || '';

const DUAL_TOP_REG = { x: 0, y: 0, width: DUAL_W, height: DUAL_PANEL_H, glY: DUAL_PANEL_H };
const DUAL_BOT_REG = { x: 0, y: DUAL_PANEL_H, width: DUAL_W, height: DUAL_PANEL_H, glY: 0 };

const DUAL_BAR_Y = DUAL_PANEL_H - 124; // y=644..756 on 1024x768 bottom panel
const DUAL_QUICK_Y = DUAL_BAR_Y - 78;
const DUAL_QUICK_H = 64;
const DUAL_BAR_H = 112;
const DUAL_BTN_GAP = 14;
const DUAL_BTN_PAD = 16;
const DUAL_BTN_COUNT = 5;
const DUAL_BTN_W = Math.floor((DUAL_W - DUAL_BTN_PAD * 2 - DUAL_BTN_GAP * (DUAL_BTN_COUNT - 1)) / DUAL_BTN_COUNT); // 187px each

const DUAL_TP_SENS = 1.4;
const DUAL_TAP_MS = 220;
const DUAL_TAP_DIST = 12;
const DUAL_TOUCH_DEADZONE_PX = 8;
const DUAL_DBL_TAP_MS = 250;
const DUAL_SWITCH_DEBOUNCE_MS = 350;

const dualState = {
  active: DUAL_ENABLED,
  mode: 'A',          // 'A' (top game + 5-btn touchpad), 'B' (bot direct touch + top off), 'C' (bot off), 'D1' (bot game menu + top freeze), 'D2' (top game + bot static menu freeze)
  pendingMode: null,
  switchLockUntil: 0,
  speed: 1,           // 1 | 2 | 3
  touchSensitivity: 1.0,
  dirty: true,
  forceFrames: 4,
  clearBothFrames: 0,
  btnHover: -1,
  swallowUntilUp: false,
  touchDown: false,
  touchBtn: -1,       // 0..4 for mode A bar, -2 for corner capsule
  downAt: 0,
  startX: 0,
  startY: 0,
  lastX: 0,
  lastY: 0,
  anchorX: 0,
  anchorY: 0,
  deadzoneBroken: false,
  moved: false,
  totalDist: 0,
  lastTapAt: 0,
  dragActive: false,
  twoFingerSeen: false,
  twoFingerDownAt: 0,
  pendingTapReleaseAt: 0,
  pendingTapWhich: null,
  cursorNx: -1,
  cursorNy: -1,
  topBlOff: false,
  blOff: false,
  uUvRect: -1,
  modeAEmpty: false,
  modeAContentRect: null,
  menuWasOpen: false,
  menuSig: '',
  menuScroll: 0,
  menuRows: [],
  menuDragActive: false,
  menuDragMoved: 0,
  menuDragLastY: 0,
  menuAnchorY: 0,
  menuDeadzoneBroken: false,
  menuDownAt: 0,
  glReady: false,
  glFailed: false,
  prog: 0,
  vbo: 0,
  vao: 0,
  tex: 0,
  uTex: -1,
  uFlipY: -1,
  uAlpha: -1,
  pillActiveSince: 0,
  canvas: null,
  ctx: null,
  bCornerCanvas: null,
  bCornerTex: 0,
  d1CornerCanvas: null,
  d1CornerTex: 0,
  d2CornerCanvas: null,
  d2CornerTex: 0,
  d2NoticeCanvas: null,
  d2NoticeTex: 0,
  d2NoticeUntil: 0,
  // Mode D freeze textures & state snapshot
  topFreezeTex: 0,
  topFreezeFromGL: true,
  botFreezeTex: 0,
  botFreezeFromGL: true,
  menuGameFreezeTex: 0,
  menuGameFreezeFromGL: true,
  hasMenuGameFreeze: false,
  hasBotFreeze: false,
  savedMenuState: null,
  pendingRestoreMenu: false,
  pendingMenuEnter: false,
  pendingMenuDeadline: 0,
  pendingMenuPrevMode: 'A',
  enteredMenuScene: false,
  captureTopPending: false,
  captureBotPending: false,
  afterCaptureAction: null,
  d1MaskBotUntilReady: false,
  d1MenuReadyForPresent: false,
  d2MaskTopUntilReady: false,
  d2TopReadyForPresent: false,
  lastSceneName: '',
  sysKeyDown: { back: false, menu: false },
};

function dualCornerPillAlpha(now) {
  const t = (now === undefined) ? nowMs() : now;
  const elapsed = Math.max(0, t - (dualState.pillActiveSince || 0));
  if (elapsed <= 2500) return 0.85;
  if (elapsed >= 3100) return 0.15;
  return 0.85 - ((elapsed - 2500) / 600) * 0.70;
}

function dualTouchCornerPill(now) {
  dualState.pillActiveSince = (now === undefined) ? nowMs() : now;
}

function isGameOnBottom() {
  return !!(dualState.active && (dualState.mode === 'B' || dualState.mode === 'D1'));
}

function isDualStickMouseDisabled() {
  return !!(dualState.active && proc.env.PMZ_DUAL_STICK_MOUSE !== '1');
}

function isDualDirectTouchActive() {
  return !!(dualState.active && (dualState.mode === 'B' || dualState.mode === 'D1') && !(typeof isMenuOpen === 'function' && isMenuOpen()));
}

function isMenuScene(sc) {
  if (!sc) return false;
  try {
    const smb = typeof Scene_MenuBase !== 'undefined' ? Scene_MenuBase : (globalThis.Scene_MenuBase || (globalThis.window && globalThis.window.Scene_MenuBase));
    if (typeof smb === 'function' && (sc instanceof smb)) return true;
  } catch (e) {}
  const nm = (sc.constructor && sc.constructor.name) ? String(sc.constructor.name) : '';
  if (!nm || nm === 'Scene_Map' || nm === 'Scene_Title' || nm === 'Scene_Boot' || nm === 'Scene_Battle') return false;
  return /(Menu|Item|Skill|Equip|Status|Options|Save|Load|Shop|Name)/i.test(nm);
}

function dualPanelSize() {
  return dualState.active ? { w: DUAL_W, h: DUAL_PANEL_H } : null;
}

function dualGameRegion() {
  if (!dualState.active) return null;
  return isGameOnBottom() ? DUAL_BOT_REG : DUAL_TOP_REG;
}

function dualSubRegion() {
  if (!dualState.active) return null;
  return isGameOnBottom() ? DUAL_TOP_REG : DUAL_BOT_REG;
}

function dualSetBacklight(on) {
  const wantOff = !on;
  if (dualState.blOff === wantOff) return;
  dualState.blOff = wantOff;
  if (!DUAL_BOT_BL_PATH) return;
  try { fs.writeFileSync(DUAL_BOT_BL_PATH, on ? '0\n' : '4\n'); } catch (e) {}
}

function dualSetTopBacklight(on, force) {
  const wantOff = !on;
  if (!force && dualState.topBlOff === wantOff) return;
  dualState.topBlOff = wantOff;
  if (!DUAL_TOP_BL_PATH) return;
  try { fs.writeFileSync(DUAL_TOP_BL_PATH, on ? '0\n' : '4\n'); } catch (e) {}
}
if (DUAL_ENABLED) {
  dualSetTopBacklight(true, true);
}

function dualGetSpeed() {
  const cheatsApi = globalThis.PMZ_CHEATS || (globalThis.window && globalThis.window.PMZ_CHEATS);
  if (cheatsApi && typeof cheatsApi.getSpeed === 'function') return cheatsApi.getSpeed();
  return dualState.speed || 1;
}

function dualSetSpeed(next) {
  const v = Math.max(1, Math.min(4, Number(next) || 1));
  const cheatsApi = globalThis.PMZ_CHEATS || (globalThis.window && globalThis.window.PMZ_CHEATS);
  if (cheatsApi && typeof cheatsApi.setSpeed === 'function') {
    cheatsApi.setSpeed(v);
    dualState.speed = typeof cheatsApi.getSpeed === 'function' ? cheatsApi.getSpeed() : v;
    return dualState.speed;
  }
  dualState.speed = v;
  return v;
}

function dualCanOpenGameMenu() {
  try {
    if (typeof SceneManager === 'undefined' || !SceneManager._scene) return false;
    if (typeof Scene_Map === 'undefined' || !(SceneManager._scene instanceof Scene_Map)) return false;
    if (typeof $gameParty === 'undefined' || !$gameParty) return false;
    if (typeof $gameParty.exists === 'function' && !$gameParty.exists()) return false;
    if (Array.isArray($gameParty._actors) && $gameParty._actors.length === 0) return false;
    if (typeof $gameMap !== 'undefined' && $gameMap && typeof $gameMap.isEventRunning === 'function' && $gameMap.isEventRunning()) return false;
    if (typeof $gameSystem !== 'undefined' && $gameSystem && typeof $gameSystem.isMenuEnabled === 'function' && !$gameSystem.isMenuEnabled()) return false;
    return true;
  } catch (e) {
    return false;
  }
}

function dualSnapshotMenuState() {
  try {
    if (typeof SceneManager === 'undefined' || !SceneManager._scene) return null;
    const sc = SceneManager._scene;
    const ctorName = (sc.constructor && sc.constructor.name) ? sc.constructor.name : 'Scene_Menu';
    let actorId = 0;
    try {
      if (typeof $gameParty !== 'undefined' && $gameParty && typeof $gameParty.menuActor === 'function') {
        const act = $gameParty.menuActor();
        if (act && typeof act.actorId === 'function') actorId = act.actorId();
      }
    } catch (e) {}
    const readIdx = (win) => (win && typeof win.index === 'function') ? (win.index() | 0) : -1;
    return {
      ctorName,
      actorId,
      indices: {
        cmd: readIdx(sc._commandWindow),
        cat: readIdx(sc._categoryWindow),
        item: readIdx(sc._itemWindow),
        skillType: readIdx(sc._skillTypeWindow),
        skill: readIdx(sc._skillWindow),
        slot: readIdx(sc._slotWindow),
        equipItem: readIdx(sc._equipItemWindow),
      },
    };
  } catch (e) {
    return null;
  }
}

function dualRestoreSavedMenuScene(snap) {
  try {
    if (typeof SceneManager === 'undefined' || typeof Scene_Menu === 'undefined') return false;
    let targetCtor = Scene_Menu;
    if (snap && snap.ctorName && snap.ctorName !== 'Scene_Menu') {
      const cand = globalThis[snap.ctorName];
      if (typeof cand === 'function' && typeof Scene_MenuBase !== 'undefined' && (cand.prototype instanceof Scene_MenuBase || cand === Scene_MenuBase)) {
        targetCtor = cand;
      }
    }
    if (snap && snap.actorId > 0 && typeof $gameParty !== 'undefined' && $gameParty && typeof $gameActors !== 'undefined' && $gameActors) {
      try {
        const act = $gameActors.actor(snap.actorId);
        if (act && typeof $gameParty.setMenuActor === 'function') $gameParty.setMenuActor(act);
      } catch (e) {}
    }
    // Build clean parent stack so pressing B returns cleanly to Scene_Menu -> Scene_Map
    if (Array.isArray(SceneManager._stack)) {
      while (SceneManager._stack.length > 0 && SceneManager._stack[SceneManager._stack.length - 1] !== Scene_Map) {
        SceneManager._stack.pop();
      }
      if (SceneManager._stack.length === 0 && typeof Scene_Map !== 'undefined') {
        SceneManager._stack.push(Scene_Map);
      }
      if (targetCtor !== Scene_Menu) {
        SceneManager._stack.push(Scene_Menu);
      }
    }
    SceneManager.goto(targetCtor);
    dualState.pendingRestoreMenu = !!snap;
    return true;
  } catch (e) {
    log('DUAL restore menu scene failed, fallback to Scene_Menu: ' + (e && e.stack ? e.stack : e));
    try {
      if (typeof SceneManager !== 'undefined' && typeof Scene_Menu !== 'undefined') {
        SceneManager.push(Scene_Menu);
        dualState.pendingRestoreMenu = false;
        return true;
      }
    } catch (e2) {}
    return false;
  }
}

function dualSuppressFade(sc) {
  if (!sc) return;
  try {
    if (typeof sc._fadeDuration === 'number' && sc._fadeDuration > 0) sc._fadeDuration = 0;
    if (typeof sc._fadeOpacity === 'number' && sc._fadeOpacity > 0) sc._fadeOpacity = 0;
    if (typeof sc.updateFade === 'function' && sc._fadeSprite && typeof sc._fadeSprite.opacity === 'number') {
      sc._fadeSprite.opacity = 0;
    }
  } catch (e) {}
}

function dualApplySavedWindowIndices() {
  if (!dualState.pendingRestoreMenu || !dualState.savedMenuState) return;
  try {
    if (typeof SceneManager === 'undefined' || !SceneManager._scene) return;
    const sc = SceneManager._scene;
    if (typeof sc.isStarted === 'function' && !sc.isStarted()) return;
    dualState.pendingRestoreMenu = false;
    dualSuppressFade(sc);
    const idx = dualState.savedMenuState.indices || {};
    const setIdx = (win, v) => {
      if (win && v >= 0 && typeof win.select === 'function') {
        try {
          win.select(v);
          if (typeof win.refresh === 'function') win.refresh();
          if (typeof win.updateCursor === 'function') win.updateCursor();
        } catch (e) {}
      }
    };
    setIdx(sc._commandWindow, idx.cmd);
    setIdx(sc._categoryWindow, idx.cat);
    setIdx(sc._itemWindow, idx.item);
    setIdx(sc._skillTypeWindow, idx.skillType);
    setIdx(sc._skillWindow, idx.skill);
    setIdx(sc._slotWindow, idx.slot);
    setIdx(sc._equipItemWindow, idx.equipItem);
  } catch (e) {
    dualState.pendingRestoreMenu = false;
  }
}

function dualReturnToMapFromMenu() {
  try {
    if (typeof SceneManager === 'undefined' || typeof Scene_Map === 'undefined') return;
    if (Array.isArray(SceneManager._stack)) {
      SceneManager._stack.length = 0;
    }
    SceneManager.goto(Scene_Map);
  } catch (e) {
    log('DUAL return to map error: ' + (e && e.stack ? e.stack : e));
  }
}

function dualReleaseFreezeTex(prop) {
  const tex = dualState[prop];
  if (tex) {
    if (typeof pmz !== 'undefined' && pmz && typeof pmz.deleteTexture === 'function') {
      try { pmz.deleteTexture(tex); } catch (_) {}
    }
    dualState[prop] = 0;
  }
}

function dualUploadCanvasTex(texId, cv, w, h) {
  pmz.bindTexture(0x0DE1, texId);
  if (cv && cv._cv && typeof pmz.texImageCv === 'function') {
    pmz.texImageCv(0x0DE1, 0, 0x1908, 0x1908, 0x1401, cv._cv, false, false, false, 0, 0, texId, 0);
    return;
  }
  const ctx = (cv && cv.getContext) ? cv.getContext('2d') : dualState.ctx;
  const bytes = ctx.getImageData(0, 0, w, h).data;
  pmz.texImage2D(0x0DE1, 0, 0x1908, w, h, 0, 0x1908, 0x1401, bytes);
}

function dualClearModeDCache() {
  dualState.hasBotFreeze = false;
  dualState.hasMenuGameFreeze = false;
  dualState.savedMenuState = null;
  dualState.pendingRestoreMenu = false;
  dualReleaseFreezeTex('topFreezeTex');
  dualReleaseFreezeTex('botFreezeTex');
  dualReleaseFreezeTex('menuGameFreezeTex');
}

function dualSetMode(next) {
  if (!dualState.active) return;
  if (next !== 'A' && next !== 'B' && next !== 'C' && next !== 'D1' && next !== 'D2') next = 'A';
  const now = nowMs();
  if (now < dualState.switchLockUntil) return;
  if (dualState.mode === next && !dualState.pendingMode) return;
  dualState.switchLockUntil = now + DUAL_SWITCH_DEBOUNCE_MS;
  dualState.pendingMode = next;
}

function dualEnterModeDFromA() {
  if (!dualState.active) return;
  const now = nowMs();
  if (now < dualState.switchLockUntil) return;
  if (typeof SceneManager !== 'undefined' && isMenuScene(SceneManager._scene)) {
    dualState.enteredMenuScene = true;
    dualState.pendingMenuEnter = false;
    dualSetMode('D1');
    return;
  }
  if (dualState.hasBotFreeze) {
    dualSetMode('D2');
    return;
  }
  if (!dualCanOpenGameMenu()) {
    dualState.d2NoticeUntil = now + 2000;
    dualTouchCornerPill(now);
    dualState.dirty = true;
    dualState.forceFrames = 2;
    return;
  }
  dualState.switchLockUntil = now + DUAL_SWITCH_DEBOUNCE_MS;
  dualState.pendingMenuEnter = true;
  dualState.pendingMenuDeadline = now + 2000;
  dualState.pendingMenuPrevMode = dualState.mode;
  dualState.enteredMenuScene = false;
  dualState.captureTopPending = true;
  dualState.afterCaptureAction = () => {
    try {
      const sm = typeof SceneManager !== 'undefined' ? SceneManager : globalThis.SceneManager;
      const scMenu = typeof Scene_Menu !== 'undefined' ? Scene_Menu : globalThis.Scene_Menu;
      if (sm && scMenu) sm.push(scMenu);
    } catch (e) {}
    log('[DS] state A->D1 (pending)');
    dualState.pendingMode = 'D1';
  };
  dualState.forceFrames = 4;
}

function dualLockMenuToD2() {
  if (!dualState.active || dualState.mode !== 'D1') return;
  const now = nowMs();
  if (now < dualState.switchLockUntil) return;
  dualState.switchLockUntil = now + DUAL_SWITCH_DEBOUNCE_MS;
  dualState.pendingMenuEnter = false;
  dualState.enteredMenuScene = false;
  dualState.savedMenuState = dualSnapshotMenuState();
  dualState.captureBotPending = true;
  dualState.afterCaptureAction = () => {
    dualState.hasBotFreeze = true;
    dualReturnToMapFromMenu();
    dualState.d2MaskTopUntilReady = !!dualState.topFreezeTex;
    dualState.d2TopReadyForPresent = false;
    dualState.pendingMode = 'D2';
  };
  dualState.forceFrames = 4;
}

function dualUnlockD2ToD1() {
  if (!dualState.active || dualState.mode !== 'D2') return;
  const now = nowMs();
  if (now < dualState.switchLockUntil) return;
  if (!dualCanOpenGameMenu()) {
    dualState.d2NoticeUntil = now + 2000;
    dualTouchCornerPill(now);
    dualState.dirty = true;
    dualState.forceFrames = 2;
    return;
  }
  dualState.switchLockUntil = now + DUAL_SWITCH_DEBOUNCE_MS;
  dualState.pendingMenuEnter = true;
  dualState.pendingMenuDeadline = now + 2000;
  dualState.pendingMenuPrevMode = 'D2';
  dualState.enteredMenuScene = false;
  dualState.captureTopPending = true;
  dualState.afterCaptureAction = () => {
    if (dualRestoreSavedMenuScene(dualState.savedMenuState)) {
      log('[DS] state D2->D1 (pending)');
      dualState.d1MaskBotUntilReady = !!(dualState.hasBotFreeze && dualState.botFreezeTex);
      dualState.d1MenuReadyForPresent = false;
      dualState.pendingMode = 'D1';
    } else {
      dualState.pendingMenuEnter = false;
    }
  };
  dualState.forceFrames = 4;
}

function dualApplyPendingMode() {
  if (!dualState.active) return;

  // Auto-clean saved menu cache when returning to Scene_Title
  try {
    if (typeof SceneManager !== 'undefined' && SceneManager._scene) {
      const sname = SceneManager._scene.constructor ? SceneManager._scene.constructor.name : '';
      if (sname && sname !== dualState.lastSceneName) {
        dualState.lastSceneName = sname;
        if (sname === 'Scene_Title' || sname === 'Scene_Load') {
          dualClearModeDCache();
          dualState.pendingMenuEnter = false;
          dualState.enteredMenuScene = false;
          if (dualState.mode === 'D1' || dualState.mode === 'D2') dualState.pendingMode = 'A';
        }
      }
    }
  } catch (e) {}

  // In D2, fallback capture if a plugin skipped _nextScene and jumped directly to a menu scene
  if (dualState.mode === 'D2' && !dualState.pendingMode) {
    try {
      const sm = typeof SceneManager !== 'undefined' ? SceneManager : globalThis.SceneManager;
      if (sm && isMenuScene(sm._scene)) {
        log('[DS] D2 fallback captured _scene -> D1');
        dualState.enteredMenuScene = true;
        dualState.pendingMenuEnter = false;
        if (!dualState.topFreezeTex && sm._backgroundBitmap && sm._backgroundBitmap._canvas) {
          try {
            const bgC = sm._backgroundBitmap._canvas;
            const bgCtx = bgC.getContext && bgC.getContext('2d');
            if (bgCtx && dualEnsureGL()) {
              if (!dualState.topFreezeTex) dualState.topFreezeTex = pmz.createTexture();
              pmz.bindTexture(0x0DE1, dualState.topFreezeTex);
              pmz.texParameteri(0x0DE1, 0x2801, 0x2601);
              pmz.texParameteri(0x0DE1, 0x2800, 0x2601);
              pmz.texParameteri(0x0DE1, 0x2802, 0x812F);
              pmz.texParameteri(0x0DE1, 0x2803, 0x812F);
              dualUploadCanvasTex(dualState.topFreezeTex, bgC, bgC.width, bgC.height);
              dualState.topFreezeFromGL = false;
            }
          } catch (e2) {}
        }
        dualState.pendingMode = 'D1';
      }
    } catch (e) {}
  }

  // In D1, manage transition lock -> enteredMenuScene -> return to D2 only after real menu exit
  if (dualState.mode === 'D1' && !dualState.pendingMode && !dualState.captureBotPending) {
    dualApplySavedWindowIndices();
    try {
      const curSc = (typeof SceneManager !== 'undefined') ? SceneManager._scene : null;
      if (isMenuScene(curSc)) {
        const started = (typeof curSc.isStarted !== 'function' || curSc.isStarted());
        if (started && !dualState.pendingRestoreMenu) {
          dualSuppressFade(curSc);
          if (dualState.d1MaskBotUntilReady) dualState.d1MenuReadyForPresent = true;
        }
        if (!dualState.enteredMenuScene) {
          dualState.enteredMenuScene = true;
          dualState.pendingMenuEnter = false;
          const sn = (curSc && curSc.constructor && curSc.constructor.name) ? curSc.constructor.name : 'Menu';
          log('[DS] state D1 (' + sn + ') gameOnBottom=' + isGameOnBottom());
        }
      } else if (dualState.pendingMenuEnter) {
        if (nowMs() >= dualState.pendingMenuDeadline) {
          dualState.pendingMenuEnter = false;
          dualState.d1MaskBotUntilReady = false;
          dualState.d1MenuReadyForPresent = false;
          const fb = dualState.pendingMenuPrevMode || 'A';
          log('[DS] timeout waiting menu -> fallback ' + fb);
          dualState.pendingMode = fb;
        }
      } else if (dualState.enteredMenuScene) {
        dualState.enteredMenuScene = false;
        dualState.d2MaskTopUntilReady = !!dualState.topFreezeTex;
        dualState.d2TopReadyForPresent = false;
        dualState.pendingMode = 'D2';
      }
    } catch (e) {}
  }

  // In D2, unmask top screen only once Scene_Map is ready
  if (dualState.mode === 'D2' && !dualState.pendingMode && dualState.d2MaskTopUntilReady) {
    try {
      const curSc = (typeof SceneManager !== 'undefined') ? SceneManager._scene : null;
      const scMap = typeof Scene_Map !== 'undefined' ? Scene_Map : globalThis.Scene_Map;
      if (curSc && scMap && (curSc instanceof scMap) && (typeof curSc.isStarted !== 'function' || curSc.isStarted())) {
        dualSuppressFade(curSc);
        dualState.d2TopReadyForPresent = true;
      }
    } catch (e) {}
  }

  if (!dualState.pendingMode) return;
  const next = dualState.pendingMode;
  dualState.pendingMode = null;
  if (dualState.mode === next) return;
  try {
    dualReleaseActiveMouse();
    const prevMode = dualState.mode;
    const prevBottom = isGameOnBottom();
    dualState.mode = next;
    if ((prevMode === 'D1' || prevMode === 'D2') && (next === 'A' || next === 'B' || next === 'C')) {
      dualClearModeDCache();
    }
    if (next !== 'D1') {
      dualState.pendingMenuEnter = false;
      dualState.enteredMenuScene = false;
      dualState.d1MaskBotUntilReady = false;
      dualState.d1MenuReadyForPresent = false;
    } else {
      try {
        dualApplySavedWindowIndices();
        const curSc = (typeof SceneManager !== 'undefined') ? SceneManager._scene : null;
        if (isMenuScene(curSc) && (typeof curSc.isStarted !== 'function' || curSc.isStarted()) && !dualState.pendingRestoreMenu) {
          dualSuppressFade(curSc);
          if (dualState.d1MaskBotUntilReady) dualState.d1MenuReadyForPresent = true;
        }
      } catch (e) {}
    }
    if (next !== 'D2') {
      dualState.d2MaskTopUntilReady = false;
      dualState.d2TopReadyForPresent = false;
    } else if (dualState.d2MaskTopUntilReady) {
      try {
        const curSc = (typeof SceneManager !== 'undefined') ? SceneManager._scene : null;
        const scMap = typeof Scene_Map !== 'undefined' ? Scene_Map : globalThis.Scene_Map;
        if (curSc && scMap && (curSc instanceof scMap) && (typeof curSc.isStarted !== 'function' || curSc.isStarted())) {
          dualSuppressFade(curSc);
          dualState.d2TopReadyForPresent = true;
        }
      } catch (e) {}
    }
    dualSetTopBacklight(next !== 'B');
    dualSetBacklight(next !== 'C');
    if ((next === 'B' || next === 'D1') && typeof vmouse !== 'undefined' && vmouse) {
      vmouse.visibleUntil = 0;
    }
    if (next === 'D2') {
      if (typeof setVirtualMouseMode === 'function' && typeof vmouseMode !== 'undefined' && vmouseMode) {
        setVirtualMouseMode(false, true);
      }
      if (typeof resetVirtualMouseMotion === 'function') {
        resetVirtualMouseMotion();
      } else if (typeof vmouse !== 'undefined' && vmouse) {
        vmouse.visibleUntil = 0; vmouse.lx = 0; vmouse.ly = 0; vmouse.rx = 0; vmouse.ry = 0;
      }
    }
    if (next === 'B' || next === 'D1' || next === 'D2') {
      dualTouchCornerPill();
    }
    const nextBottom = isGameOnBottom();
    if (prevBottom !== nextBottom && mainGL && typeof mainGL.setPanelRegion === 'function') {
      mainGL.setPanelRegion(dualGameRegion());
      if (typeof ensureMousePos === 'function') ensureMousePos();
    }
    dualState.clearBothFrames = 4;
    dualState.dirty = true;
    dualState.forceFrames = 4;
    log('[DS] mode -> ' + next + ' gameOnBottom=' + nextBottom);
  } catch (e) {
    log('DUAL mode switch error: ' + (e && e.stack ? e.stack : e));
  }
}

function dualTriggerExclusiveHotkey() {
  if (!dualState.active) return;
  if (dualState.mode === 'D1') dualLockMenuToD2();
  else if (dualState.mode === 'D2') dualSetMode('A');
  else if (dualState.mode === 'A') dualEnterModeDFromA();
}

function dualCheckCombo(btn, down, btnDown) {
  if (!dualState.active || !down) return false;
  if (btn === 'y' && btnDown.has('leftshoulder') && btnDown.has('rightshoulder')) {
    dualTriggerExclusiveHotkey();
    return true;
  }
  return false;
}

function isDualLiveSplitActive() {
  const ls = globalThis.__pmzLiveSplit;
  return !!(ls && ls.active);
}

function isDualQuickBarEnabled() {
  const ls = globalThis.__pmzLiveSplit;
  if (ls) return !!(ls.showCheats && ls.dsQuickBar);
  const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
  return !!(m && m.settings && m.settings.showCheats && m.settings.dsQuickBar);
}

function dualHandleSysKey(e, btnDown) {
  if (!dualState.active) return false;
  const down = !!e.down;
  if (e.key === 'back' || e.key === 'menu') {
    const wasDown = !!dualState.sysKeyDown[e.key];
    dualState.sysKeyDown[e.key] = down;
    if (!down || wasDown) return e.key === 'back';
    if (btnDown && btnDown.has('rightshoulder')) {
      dualTriggerExclusiveHotkey();
      return true;
    }
    if (e.key === 'back') {
      if (typeof isMenuOpen === 'function' && isMenuOpen()) {
        if (isDualLiveSplitActive()) {
          const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
          if (m && typeof m.toggleLiveSplitFocus === 'function') m.toggleLiveSplitFocus();
        } else {
          dualMenuTapKey(27);
        }
        dualState.dirty = true;
        dualState.forceFrames = 3;
        return true;
      }
      if (dualState.mode === 'D1') {
        dualLockMenuToD2();
        return true;
      }
      if (dualState.mode === 'D2' || dualState.mode === 'B') {
        dualSetMode('A');
        return true;
      }
      return false;
    }
  }
  return false;
}

function dualHitButtonA(x, y) {
  if (y < DUAL_BAR_Y || y > DUAL_BAR_Y + DUAL_BAR_H) return -1;
  for (let i = 0; i < DUAL_BTN_COUNT; i++) {
    const bx = DUAL_BTN_PAD + i * (DUAL_BTN_W + DUAL_BTN_GAP);
    if (x >= bx && x <= bx + DUAL_BTN_W) return i;
  }
  return -1;
}

function dualHitQuickA(x, y) {
  if (!isDualQuickBarEnabled()) return -1;
  if (y < DUAL_QUICK_Y || y > DUAL_QUICK_Y + DUAL_QUICK_H) return -1;
  for (let i = 0; i < DUAL_BTN_COUNT; i++) {
    const bx = DUAL_BTN_PAD + i * (DUAL_BTN_W + DUAL_BTN_GAP);
    if (x >= bx && x <= bx + DUAL_BTN_W) return i;
  }
  return -1;
}

function dualTriggerQuickA(idx) {
  const cheatsApi = globalThis.PMZ_CHEATS || (globalThis.window && globalThis.window.PMZ_CHEATS);
  if (!cheatsApi) return;
  if (idx === 0) {
    const cur = dualGetSpeed();
    const next = cur >= 4 ? 1 : cur + 1;
    dualSetSpeed(next);
  } else if (idx === 1) {
    const msgApi = globalThis.PMZ_MSG_ASSIST || (globalThis.window && globalThis.window.PMZ_MSG_ASSIST);
    if (msgApi && typeof msgApi.cycleMode === 'function') {
      msgApi.cycleMode();
    } else if (cheatsApi.state) {
      cheatsApi.state.fastForward = !cheatsApi.state.fastForward;
    }
  } else if (idx === 2 && cheatsApi.state) {
    cheatsApi.state.godMode = !cheatsApi.state.godMode;
  } else if (idx === 3 && cheatsApi.state) {
    cheatsApi.state.noclip = !cheatsApi.state.noclip;
  } else if (idx === 4 && cheatsApi.actions && typeof cheatsApi.actions.fullHeal === 'function') {
    cheatsApi.actions.fullHeal();
  }
  dualState.dirty = true;
  dualState.forceFrames = 2;
}

function dualHitCornerCapsule(x, y) {
  return x >= DUAL_W - 156 && x <= DUAL_W && y >= 0 && y <= 64;
}

function dualTriggerButtonA(idx) {
  if (idx === 0) {
    const menuApi = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
    if (menuApi && typeof menuApi.command === 'function') {
      try { menuApi.command('menu'); } catch (e) {}
    }
  } else if (idx === 1) {
    dualEnterModeDFromA();
  } else if (idx === 2) {
    dualSetMode('B');
  } else if (idx === 3) {
    const cur = dualGetSpeed();
    const next = cur === 1 ? 2 : (cur === 2 ? 3 : 1);
    dualSetSpeed(next);
    dualState.dirty = true;
    dualState.forceFrames = 3;
  } else if (idx === 4) {
    dualSetMode('C');
  }
}

function dualSyncCursorIndicator() {
  const b = mouseBounds();
  dualState.cursorNx = Math.max(0, Math.min(1, (vmouse.x - b.left) / Math.max(1, b.width - 1)));
  dualState.cursorNy = Math.max(0, Math.min(1, (vmouse.y - b.top) / Math.max(1, b.height - 1)));
}

function dualMapDirectToGame(tx, ty) {
  const b = mouseBounds();
  const gx = DUAL_BOT_REG.x + tx;
  const gy = DUAL_BOT_REG.y + ty;
  return {
    gx: Math.max(b.left, Math.min(b.right - 1, gx)),
    gy: Math.max(b.top, Math.min(b.bottom - 1, gy)),
  };
}

function dualReleaseActiveMouse() {
  const silent = isDualDirectTouchActive();
  if (dualState.pendingTapWhich) {
    const w = dualState.pendingTapWhich;
    dualState.pendingTapWhich = null;
    dualState.pendingTapReleaseAt = 0;
    mouseRelease('dualtouch:tap:' + w, w, silent);
  }
  if (dualState.dragActive) {
    dualState.dragActive = false;
    mouseRelease('dualtouch:drag', 'left', silent);
  }
  if (dualState.touchDown) {
    dualState.touchDown = false;
    mouseRelease('dualtouch:left', 'left', true);
  }
}

function dualStepTimers(now) {
  if (!dualState.active) return;
  if (dualState.pendingTapWhich && now >= dualState.pendingTapReleaseAt) {
    const w = dualState.pendingTapWhich;
    dualState.pendingTapWhich = null;
    dualState.pendingTapReleaseAt = 0;
    mouseRelease('dualtouch:tap:' + w, w);
  }
  if (dualState.d2NoticeUntil > 0 && now >= dualState.d2NoticeUntil) {
    dualState.d2NoticeUntil = 0;
    dualState.dirty = true;
    dualState.forceFrames = 2;
  }
}

function dualMenuSuppressOverlay() {
  return !!(dualState.active && typeof isMenuOpen === 'function' && isMenuOpen());
}

function dualReadDomText(el) {
  if (!el) return '';
  if (el._text !== undefined && el._text !== '') return String(el._text);
  if (el.textContent !== undefined && el.textContent !== '') return String(el.textContent);
  let out = '';
  if (Array.isArray(el.children)) {
    for (const c of el.children) out += dualReadDomText(c);
  }
  return out;
}

function dualParseMenuDom() {
  const res = { title: 'PocketMZ', notes: [], rows: [], selIdx: -1, numcur: '', numdisp: '', numbtns: [], pager: null, sig: '' };
  if (typeof doc === 'undefined' || !doc || typeof doc.getElementById !== 'function') return res;
  const layer = doc.getElementById('pmzMenu');
  if (!layer || !layer.children || !layer.children[0]) return res;
  const box = layer.children[0];
  const walk = (list) => {
    for (const el of (list || [])) {
      const cls = String((el.className != null ? el.className : (el._attrs && el._attrs.class)) || '');
      const tag = String(el.tagName || '').toUpperCase();
      if (tag === 'H1') {
        res.title = dualReadDomText(el).trim() || 'PocketMZ';
      } else if (cls.includes('numcur')) {
        res.numcur = dualReadDomText(el).trim();
      } else if (cls.includes('numdisp')) {
        res.numdisp = dualReadDomText(el).trim();
      } else if (cls.includes('numgrid')) {
        for (const b of (el.children || [])) {
          const bc = String((b.className != null ? b.className : (b._attrs && b._attrs.class)) || '');
          if (bc.includes('numbtn')) {
            res.numbtns.push({ text: dualReadDomText(b).trim(), sel: bc.includes('sel'), act: bc.includes('act') });
          }
        }
      } else if (cls.includes('row')) {
        const ch = el.children || [];
        const lab = (ch[0] ? dualReadDomText(ch[0]) : dualReadDomText(el)).trim();
        let val = '';
        if (ch[1]) {
          const c1Cls = String((ch[1].className != null ? ch[1].className : (ch[1]._attrs && ch[1]._attrs.class)) || '');
          if (!c1Cls.includes('fav-btn')) val = dualReadDomText(ch[1]).trim();
        }
        const sel = cls.includes('sel');
        const dim = cls.includes('dim');
        const ds = el.dataset || {};
        const isPageRow = ds.pageRow === '1';
        const fav = ds.fav === '1' ? true : (ds.fav === '0' ? false : null);
        if (sel) res.selIdx = res.rows.length;
        res.rows.push({ lab, val, sel, dim, isPageRow, fav });
      } else if (cls.includes('pmz-pager')) {
        const ds = el.dataset || {};
        const ch = el.children || [];
        const pCls = String((ch[0] && (ch[0].className != null ? ch[0].className : (ch[0]._attrs && ch[0]._attrs.class))) || '');
        const nCls = String((ch[2] && (ch[2].className != null ? ch[2].className : (ch[2]._attrs && ch[2]._attrs.class))) || '');
        res.pager = {
          cur: parseInt(ds.curPage, 10) || 0,
          total: parseInt(ds.totalPages, 10) || 1,
          prevText: ch[0] ? dualReadDomText(ch[0]).trim() : '[L1 上一页]',
          midText: ch[1] ? dualReadDomText(ch[1]).trim() : '',
          nextText: ch[2] ? dualReadDomText(ch[2]).trim() : '[下一页 R1]',
          hasPrev: !pCls.includes('dim'),
          hasNext: !nCls.includes('dim'),
        };
      } else if (cls.includes('ask') || cls.includes('note')) {
        const t = dualReadDomText(el).trim();
        if (t) res.notes.push(t);
      } else if (cls.includes('list')) {
        walk(el.children);
      }
    }
  };
  walk(box.children);
  res.liveSplit = isDualLiveSplitActive();
  const ls = globalThis.__pmzLiveSplit;
  res.liveFocus = (ls && ls.focus) || 'cheat';
  res.focusBanner = (ls && ls.focusBanner) || '';
  res.closeLabel = (ls && ls.closeLabel) || '关闭同显';
  res.sig = (res.liveSplit ? 'LS:' + res.liveFocus + '|' : '') + res.title + '|' + (res.pager ? (res.pager.cur + '/' + res.pager.total + '|') : '') + res.numcur + '|' + res.numdisp + '|' + res.numbtns.map(b => (b.sel ? '*' : '') + b.text).join(',') + '|' + res.notes.join(';') + '|' + res.rows.map(r => (r.sel ? '*' : '') + (r.dim ? '~' : '') + (r.fav === true ? '★' : r.fav === false ? '☆' : '') + r.lab + '=' + r.val).join('|');
  return res;
}

function dualMenuTapKey(code) {
  if (typeof fireKey !== 'function') return;
  fireKey('keydown', code);
  fireKey('keyup', code);
}

function dualGetMenuLayout(parsed) {
  const listY0 = 68;
  const barY = DUAL_PANEL_H - 76;
  const hasNotes = !!(parsed && parsed.notes && parsed.notes.length > 0);
  const hasPager = !!(parsed && parsed.pager && parsed.pager.total > 1);
  const pagerH = hasPager ? 44 : 0;
  const pagerY = barY - pagerH - 6;
  const availBottom = hasPager ? pagerY : barY;
  const listBottom = hasNotes ? (availBottom - 26) : (availBottom - 6);
  const rowH = hasPager ? (hasNotes ? 60 : 56) : 60;
  const maxVis = Math.max(1, Math.floor((listBottom - listY0) / rowH));
  return { listY0, barY, pagerY, pagerH, hasPager, listBottom, rowH, maxVis };
}

function dualHandleMenuTouch(e) {
  const tx = Number(e.x) || 0, ty = Number(e.y) || 0;
  const now = nowMs();
  if (e.type === 'touchstart') {
    dualState.menuDragActive = true;
    dualState.menuDragMoved = 0;
    dualState.menuDragLastY = ty;
    dualState.menuAnchorY = ty;
    dualState.menuDeadzoneBroken = false;
    dualState.menuDownAt = now;
    dualState.menuPageHolding = false;
    const parsed = dualParseMenuDom();
    if (parsed.numbtns.length === 0) {
      const lay = dualGetMenuLayout(parsed);
      if (ty >= lay.listY0 && ty < lay.listBottom) {
        const first = Math.floor(dualState.menuScroll);
        const hitIdx = first + Math.floor((ty - lay.listY0) / lay.rowH);
        const row = parsed.rows[hitIdx];
        if (row && row.isPageRow && (hitIdx - first) < lay.maxVis) {
          const valRight = (row.fav !== null) ? (DUAL_W - 104) : (DUAL_W - 44);
          const valLeft = valRight - 260;
          if (tx >= valLeft && tx < valLeft + 68) {
            const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
            if (m && typeof m.startPageRepeat === 'function') { m.startPageRepeat(-1, 'touch:page'); dualState.menuPageHolding = true; dualState.dirty = true; dualState.forceFrames = 3; }
          } else if (tx > valRight - 68 && tx <= valRight) {
            const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
            if (m && typeof m.startPageRepeat === 'function') { m.startPageRepeat(1, 'touch:page'); dualState.menuPageHolding = true; dualState.dirty = true; dualState.forceFrames = 3; }
          }
        }
      }
    }
    return;
  }
  if (e.type === 'touchmove' && dualState.menuDragActive) {
    if (!dualState.menuDeadzoneBroken) {
      if (Math.abs(ty - dualState.menuAnchorY) <= DUAL_TOUCH_DEADZONE_PX) return;
      dualState.menuDeadzoneBroken = true;
      dualState.menuDragLastY = dualState.menuAnchorY;
      if (dualState.menuPageHolding) {
        dualState.menuPageHolding = false;
        const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
        if (m && typeof m.stopPageRepeat === 'function') m.stopPageRepeat();
      }
    }
    const dy = ty - dualState.menuDragLastY;
    dualState.menuDragMoved += Math.abs(dy);
    dualState.menuDragLastY = ty;
    const parsed = dualParseMenuDom();
    const lay = dualGetMenuLayout(parsed);
    const maxScr = Math.max(0, dualState.menuRows.length - lay.maxVis);
    if (ty >= lay.listY0 && ty < lay.barY && maxScr > 0) {
      dualState.menuScroll = Math.max(0, Math.min(maxScr, dualState.menuScroll - dy / lay.rowH));
      dualState.dirty = true;
    }
    return;
  }
  if ((e.type === 'touchend' || e.type === 'touchcancel') && dualState.menuDragActive) {
    dualState.menuDragActive = false;
    if (dualState.menuPageHolding) {
      dualState.menuPageHolding = false;
      const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
      if (m && typeof m.stopPageRepeat === 'function') m.stopPageRepeat();
      dualState.dirty = true;
      dualState.forceFrames = 3;
      return;
    }
    if (e.type === 'touchcancel' || dualState.menuDragMoved > 18 || (now - dualState.menuDownAt) > 450) return;
    const hitY = dualState.menuDeadzoneBroken ? ty : dualState.menuAnchorY;
    if (isDualLiveSplitActive() && hitY < 64) {
      const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
      if (tx >= DUAL_W - 158) {
        if (m && typeof m.exitLiveSplit === 'function') m.exitLiveSplit();
      } else {
        if (m && typeof m.toggleLiveSplitFocus === 'function') m.toggleLiveSplitFocus();
      }
      dualState.dirty = true;
      dualState.forceFrames = 3;
      return;
    }

    const barY = DUAL_PANEL_H - 76;
    if (hitY >= barY) {
      if (tx < DUAL_W / 2) dualMenuTapKey(13);
      else dualMenuTapKey(27);
      dualState.dirty = true;
      dualState.forceFrames = 3;
      return;
    }
    const parsed = dualParseMenuDom();
    const layCheck = dualGetMenuLayout(parsed);
    if (layCheck.hasPager && hitY >= layCheck.pagerY && hitY < layCheck.pagerY + layCheck.pagerH) {
      if (tx < DUAL_W * 0.36 && parsed.pager.hasPrev) {
        dualMenuTapKey(33); // PageUp / L1
      } else if (tx > DUAL_W * 0.64 && parsed.pager.hasNext) {
        dualMenuTapKey(34); // PageDown / R1
      }
      dualState.dirty = true;
      dualState.forceFrames = 3;
      return;
    }
    if (parsed.numbtns.length > 0) {
      const cols = 6, gap = 10, x0 = 20, y0 = 194, cellW = Math.floor((DUAL_W - 40 - gap * (cols - 1)) / cols), cellH = 112;
      if (tx >= x0 && hitY >= y0 && hitY < barY) {
        const col = Math.floor((tx - x0) / (cellW + gap));
        const row = Math.floor((hitY - y0) / (cellH + gap));
        const inCellX = (tx - x0) - col * (cellW + gap);
        const inCellY = (hitY - y0) - row * (cellH + gap);
        const nidx = row * cols + col;
        if (col >= 0 && col < cols && row >= 0 && inCellX <= cellW && inCellY <= cellH && nidx >= 0 && nidx < parsed.numbtns.length) {
          if (typeof window !== 'undefined' && window.PMZ_MENU && window.PMZ_MENU.numpad && typeof window.PMZ_MENU.numpad.tapIndex === 'function') {
            window.PMZ_MENU.numpad.tapIndex(nidx);
          } else {
            const curSel = Math.max(0, parsed.numbtns.findIndex(b => b.sel));
            const dr = Math.floor(nidx / cols) - Math.floor(curSel / cols);
            const dc = (nidx % cols) - (curSel % cols);
            if (dr > 0) for (let i = 0; i < dr; i++) dualMenuTapKey(40);
            else if (dr < 0) for (let i = 0; i < -dr; i++) dualMenuTapKey(38);
            if (dc > 0) for (let i = 0; i < dc; i++) dualMenuTapKey(39);
            else if (dc < 0) for (let i = 0; i < -dc; i++) dualMenuTapKey(37);
            dualMenuTapKey(13);
          }
          dualState.dirty = true;
          dualState.forceFrames = 3;
        }
      }
      return;
    }
    const lay = dualGetMenuLayout(parsed);
    const listY0 = lay.listY0;
    const rowH = lay.rowH;
    if (hitY >= listY0 && hitY < lay.listBottom) {
      const first = Math.floor(dualState.menuScroll);
      const hitIdx = first + Math.floor((hitY - listY0) / rowH);
      if (hitIdx >= 0 && hitIdx < parsed.rows.length && (hitIdx - first) < lay.maxVis) {
        const row = parsed.rows[hitIdx];
        const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
        if (row && row.fav !== null && tx >= DUAL_W - 96) {
          if (m && typeof m.toggleRowFav === 'function') {
            m.toggleRowFav(hitIdx);
            dualState.dirty = true;
            dualState.forceFrames = 3;
            return;
          }
        }
        if (row && row.isPageRow) {
          if (m && typeof m.openJumpPage === 'function') {
            m.openJumpPage();
            dualState.dirty = true;
            dualState.forceFrames = 3;
            return;
          }
        }
        if (parsed.liveSplit && parsed.liveFocus === 'game') {
          if (m && typeof m.touchRowInGameFocus === 'function') {
            m.touchRowInGameFocus(hitIdx);
            dualState.dirty = true;
            dualState.forceFrames = 3;
            return;
          }
        }
        const curIdx = parsed.selIdx >= 0 ? parsed.selIdx : 0;
        const diff = hitIdx - curIdx;
        if (diff > 0) for (let i = 0; i < diff; i++) dualMenuTapKey(40);
        else if (diff < 0) for (let i = 0; i < -diff; i++) dualMenuTapKey(38);

        const valRight = (row && row.fav !== null) ? (DUAL_W - 104) : (DUAL_W - 44);
        const valLeft = valRight - 260;
        if (row && row.val && tx >= valLeft && tx <= valRight) {
          dualMenuTapKey(tx < (valLeft + valRight) / 2 ? 37 : 39);
        } else if (hitIdx === curIdx || !row.val) {
          dualMenuTapKey(13);
        }
        dualState.dirty = true;
        dualState.forceFrames = 3;
      }
    }
  }
}

function dualHandleTouch(e) {
  if (!dualState.active) return;
  const tx = Number(e.x) || 0, ty = Number(e.y) || 0;
  const now = nowMs();

  if (dualState.mode === 'C') {
    if (e.type === 'touchstart') {
      dualSetMode('A');
      dualState.swallowUntilUp = true;
    } else if (e.type === 'touchend') {
      dualState.swallowUntilUp = false;
    }
    return;
  }

  if (dualState.swallowUntilUp) {
    if (e.type === 'touchend') {
      dualState.swallowUntilUp = false;
      dualState.downAt = 0;
      dualState.moved = false;
      dualState.deadzoneBroken = false;
      dualState.totalDist = 0;
      dualState.lastTapAt = 0;
    }
    return;
  }

  if (typeof isMenuOpen === 'function' && isMenuOpen()) {
    dualHandleMenuTouch(e);
    return;
  }

  if (e.type === 'touchstart') {
    if (dualState.mode === 'D2') {
      if (dualHitCornerCapsule(tx, ty)) {
        dualState.touchBtn = -2;
        dualTouchCornerPill(now);
      } else {
        dualState.touchBtn = -3;
      }
      return;
    }

    if (dualState.mode === 'A') {
      const qbtn = dualHitQuickA(tx, ty);
      if (qbtn >= 0) {
        dualState.quickTouchBtn = qbtn;
        dualState.dirty = true;
        dualState.forceFrames = 2;
        return;
      }
      const btn = dualHitButtonA(tx, ty);
      if (btn >= 0) {
        dualState.touchBtn = btn;
        dualState.btnHover = btn;
        dualState.dirty = true;
        dualState.forceFrames = 2;
        return;
      }
      if (ty >= (isDualQuickBarEnabled() ? DUAL_QUICK_Y : DUAL_BAR_Y)) {
        dualState.swallowUntilUp = true;
        return;
      }

      dualState.downAt = now;
      dualState.startX = tx;
      dualState.startY = ty;
      dualState.lastX = tx;
      dualState.lastY = ty;
      dualState.anchorX = tx;
      dualState.anchorY = ty;
      dualState.deadzoneBroken = false;
      dualState.moved = false;
      dualState.totalDist = 0;
      dualState.twoFingerSeen = !!e.twoFinger;
      dualState.twoFingerDownAt = e.twoFinger ? now : 0;

      ensureMousePos();
      if (!e.twoFinger && dualState.lastTapAt > 0 && (now - dualState.lastTapAt) <= DUAL_DBL_TAP_MS) {
        dualState.dragActive = true;
        dualState.lastTapAt = 0;
        try { mousePress('dualtouch:drag', 'left'); } catch (err) {}
      } else {
        dualState.dragActive = false;
        dualState.lastTapAt = 0;
      }
      dualSyncCursorIndicator();
      dualState.dirty = true;
      return;
    }

    // Mode B or Mode D1: bottom direct touch
    if (dualHitCornerCapsule(tx, ty)) {
      dualState.touchBtn = -2;
      dualTouchCornerPill(now);
      return;
    }
    if (e.twoFinger) {
      dualReleaseActiveMouse();
      dualState.twoFingerSeen = true;
      dualState.twoFingerDownAt = now;
      return;
    }
    dualState.anchorX = tx;
    dualState.anchorY = ty;
    dualState.deadzoneBroken = false;
    const pt = dualMapDirectToGame(tx, ty);
    try { moveMouseTo(pt.gx, pt.gy, now, false, true, true); } catch (err) {}
    dualState.touchDown = true;
    try { mousePress('dualtouch:left', 'left', true); } catch (err) {}
    return;
  }

  if (e.type === 'touchmove') {
    if (dualState.touchBtn >= 0 || dualState.touchBtn === -2 || dualState.touchBtn === -3) return;
    if (e.twoFinger) {
      if (!dualState.twoFingerSeen) {
        dualState.twoFingerSeen = true;
        dualState.twoFingerDownAt = now;
      }
      if (dualState.dragActive) {
        dualState.dragActive = false;
        mouseRelease('dualtouch:drag', 'left');
      }
      return;
    }
    if (dualState.mode === 'A') {
      if (dualState.twoFingerSeen) return;
      if (!dualState.deadzoneBroken) {
        const anchorDist = Math.hypot(tx - dualState.anchorX, ty - dualState.anchorY);
        if (anchorDist <= DUAL_TOUCH_DEADZONE_PX) return;
        dualState.deadzoneBroken = true;
        dualState.moved = true;
        dualState.lastX = dualState.anchorX;
        dualState.lastY = dualState.anchorY;
      }
      const tpSens = DUAL_TP_SENS * (Number(dualState.touchSensitivity) || 1.0);
      const dx = (tx - dualState.lastX) * tpSens;
      const dy = (ty - dualState.lastY) * tpSens;
      dualState.totalDist += Math.hypot(tx - dualState.lastX, ty - dualState.lastY);
      dualState.lastX = tx;
      dualState.lastY = ty;
      ensureMousePos();
      try { moveMouseTo(vmouse.x + dx, vmouse.y + dy, now, false); } catch (err) {}
      dualSyncCursorIndicator();
      dualState.dirty = true;
      return;
    }
    // Mode B / D1
    if (dualState.twoFingerSeen || !dualState.touchDown) return;
    if (dualHitCornerCapsule(tx, ty)) return;
    if (!dualState.deadzoneBroken) {
      if (Math.hypot(tx - dualState.anchorX, ty - dualState.anchorY) <= DUAL_TOUCH_DEADZONE_PX) return;
      dualState.deadzoneBroken = true;
    }
    const pt = dualMapDirectToGame(tx, ty);
    try { moveMouseTo(pt.gx, pt.gy, now, false, true); } catch (err) {}
    return;
  }

  if (e.type === 'touchend') {
    if (dualState.quickTouchBtn >= 0) {
      const qbtn = dualState.quickTouchBtn;
      dualState.quickTouchBtn = -1;
      dualState.dirty = true;
      dualState.forceFrames = 2;
      if (dualHitQuickA(tx, ty) === qbtn) dualTriggerQuickA(qbtn);
      return;
    }
    if (dualState.touchBtn >= 0) {
      const btn = dualState.touchBtn;
      dualState.touchBtn = -1;
      dualState.btnHover = -1;
      dualState.dirty = true;
      dualState.forceFrames = 2;
      if (dualHitButtonA(tx, ty) === btn) dualTriggerButtonA(btn);
      return;
    }
    if (dualState.touchBtn === -2) {
      dualState.touchBtn = -1;
      if (dualHitCornerCapsule(tx, ty)) {
        if (dualState.mode === 'B' || dualState.mode === 'D2') dualSetMode('A');
        else if (dualState.mode === 'D1') dualLockMenuToD2();
      }
      return;
    }
    if (dualState.touchBtn === -3) {
      dualState.touchBtn = -1;
      if (dualState.mode === 'D2' && !dualHitCornerCapsule(tx, ty)) {
        dualUnlockD2ToD1();
      }
      return;
    }

    if (dualState.twoFingerSeen) {
      const dt2 = now - dualState.twoFingerDownAt;
      dualState.twoFingerSeen = false;
      dualState.twoFingerDownAt = 0;
      if (dt2 <= 350) {
        const silent = isDualDirectTouchActive();
        ensureMousePos();
        if (dualState.pendingTapWhich) {
          mouseRelease('dualtouch:tap:' + dualState.pendingTapWhich, dualState.pendingTapWhich, silent);
        }
        dualState.pendingTapWhich = 'right';
        dualState.pendingTapReleaseAt = now + 35;
        mousePress('dualtouch:tap:right', 'right', silent);
      }
      return;
    }

    if (dualState.mode === 'A') {
      if (dualState.dragActive) {
        dualState.dragActive = false;
        dualState.lastTapAt = 0;
        try { mouseRelease('dualtouch:drag', 'left'); } catch (err) {}
      } else if (!dualState.moved && dualState.downAt > 0 && (now - dualState.downAt) <= DUAL_TAP_MS && dualState.totalDist <= DUAL_TAP_DIST) {
        ensureMousePos();
        if (dualState.pendingTapWhich) {
          mouseRelease('dualtouch:tap:' + dualState.pendingTapWhich, dualState.pendingTapWhich);
        }
        dualState.pendingTapWhich = 'left';
        dualState.pendingTapReleaseAt = now + 35;
        dualState.lastTapAt = now;
        mousePress('dualtouch:tap:left', 'left');
      } else {
        dualState.lastTapAt = 0;
      }
      dualState.downAt = 0;
      dualState.moved = false;
      dualState.deadzoneBroken = false;
      dualState.totalDist = 0;
      dualState.dirty = true;
      dualState.forceFrames = 2;
      return;
    }

    // Mode B / D1
    if (dualState.touchDown) {
      dualState.touchDown = false;
      if (!dualState.deadzoneBroken) {
        const pt = dualMapDirectToGame(dualState.anchorX, dualState.anchorY);
        moveMouseTo(pt.gx, pt.gy, now, false, true);
      }
      mouseRelease('dualtouch:left', 'left', true);
    }
  }
}

function dualNeedsDraw() {
  if (!dualState.active) return false;
  if (dualState.pendingMode || dualState.captureTopPending || dualState.captureBotPending) return true;
  const menuNow = (typeof isMenuOpen === 'function') && isMenuOpen();
    if (menuNow) {
    if (dualState.mode === 'C') { dualSetMode('A'); return true; }
    const parsed = dualParseMenuDom();
    const lay = dualGetMenuLayout(parsed);
    if (!dualState.menuWasOpen || parsed.sig !== dualState.menuSig) {
      dualState.menuWasOpen = true;
      dualState.menuSig = parsed.sig;
      dualState.menuRows = parsed.rows;
      if (parsed.selIdx >= 0) {
        if (parsed.selIdx < Math.floor(dualState.menuScroll)) dualState.menuScroll = parsed.selIdx;
        else if (parsed.selIdx >= Math.floor(dualState.menuScroll) + lay.maxVis) dualState.menuScroll = parsed.selIdx - (lay.maxVis - 1);
      }
      dualState.dirty = true;
      dualState.forceFrames = 3;
    }
    return dualState.dirty || dualState.forceFrames > 0;
  } else if (dualState.menuWasOpen) {
    dualState.menuWasOpen = false;
    dualState.hasMenuGameFreeze = false;
    dualState.menuSig = '';
    dualState.menuScroll = 0;
    dualState.dirty = true;
    dualState.forceFrames = 4;
    if (mainGL) mainGL._clearFrames = Math.max(mainGL._clearFrames || 0, 3);
    return true;
  }
  if (dualState.mode === 'C') return false;
  if (dualState.pendingMenuEnter || dualState.d1MaskBotUntilReady || dualState.d2MaskTopUntilReady) return true;
  return dualState.dirty || dualState.forceFrames > 0 || dualState.clearBothFrames > 0;
}

function dualCanCoalesceModeA(wasMenuOpen) {
  if (!dualState.active || dualState.mode !== 'A') return false;
  if (wasMenuOpen || dualState.menuWasOpen) return false;
  if (typeof isMenuOpen === 'function' && isMenuOpen()) return false;
  if (dualState.pendingMode || dualState.captureTopPending || dualState.captureBotPending) return false;
  if (dualState.pendingMenuEnter || dualState.d1MaskBotUntilReady || dualState.d2MaskTopUntilReady) return false;
  if (dualState.clearBothFrames > 0) return false;
  if (mainGL && mainGL._clearFrames > 0) return false;
  return true;
}

function dualEnsureGL() {
  if (dualState.glReady) return true;
  if (dualState.glFailed) return false;
  const gl = mainGL;
  if (!gl) return false;
  try {
    const prevFb = gl._fb ? gl._fb._id : (gl._defaultFboId || 0);
    const prevProg = gl._bound && gl._bound.prog ? gl._bound.prog._id : 0;
    const prevAb = gl._bound && gl._bound.ab ? gl._bound.ab._id : 0;
    const canVao = typeof pmz.createVertexArray === 'function' && typeof pmz.bindVertexArray === 'function';
    const useVao = !!(gl._hasVao && canVao);
    const prevVaoId = (useVao && gl._bound && gl._bound.vao) ? (gl._bound.vao._id || 0) : 0;
    const prevActUnit = gl._activeUnit || 0;
    pmz.activeTexture(0x84C0);
    const prevTex0 = gl._bound && gl._bound.tex2d && gl._bound.tex2d[0] ? gl._bound.tex2d[0]._id : 0;

    const vsSrc = 'attribute vec2 a_pos; uniform float u_flipY; uniform vec4 u_uvRect; varying vec2 v_uv; void main(){ vec2 b=vec2(a_pos.x*0.5+0.5, u_flipY > 0.5 ? (a_pos.y*0.5+0.5) : (0.5-a_pos.y*0.5)); v_uv=u_uvRect.xy + b * u_uvRect.zw; gl_Position=vec4(a_pos,0.0,1.0); }';
    const fsSrc = 'precision mediump float; uniform sampler2D u_tex; uniform float u_alpha; varying vec2 v_uv; void main(){ gl_FragColor=texture2D(u_tex, v_uv) * vec4(1.0, 1.0, 1.0, u_alpha); }';
    const vs = pmz.createShader(0x8B31), fs = pmz.createShader(0x8B30);
    pmz.shaderSource(vs, vsSrc); pmz.compileShader(vs);
    pmz.shaderSource(fs, fsSrc); pmz.compileShader(fs);
    const prog = pmz.createProgram();
    pmz.attachShader(prog, vs); pmz.attachShader(prog, fs);
    pmz.bindAttribLocation(prog, 0, 'a_pos');
    pmz.linkProgram(prog);
    pmz.deleteShader(vs); pmz.deleteShader(fs);
    if (!pmz.getProgramParameter(prog, 0x8B82)) {
      pmz.deleteProgram(prog);
      pmz.useProgram(prevProg);
      pmz.activeTexture(0x84C0 + prevActUnit);
      dualState.glFailed = true;
      return false;
    }

    const vbo = pmz.createBuffer();
    let vao = 0;
    if (useVao) {
      vao = pmz.createVertexArray();
      pmz.bindVertexArray(vao);
      pmz.bindBuffer(0x8892, vbo);
      pmz.bufferData(0x8892, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), 0x88E4);
      pmz.enableVertexAttribArray(0);
      pmz.vertexAttribPointer(0, 2, 0x1406, false, 8, 0);
      pmz.bindVertexArray(prevVaoId);
    } else {
      pmz.bindBuffer(0x8892, vbo);
      pmz.bufferData(0x8892, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), 0x88E4);
    }

    const mkTex = () => {
      const t = pmz.createTexture();
      pmz.bindTexture(0x0DE1, t);
      pmz.texParameteri(0x0DE1, 0x2801, 0x2601);
      pmz.texParameteri(0x0DE1, 0x2800, 0x2601);
      pmz.texParameteri(0x0DE1, 0x2802, 0x812F);
      pmz.texParameteri(0x0DE1, 0x2803, 0x812F);
      return t;
    };

    const tex = mkTex();

    pmz.bindBuffer(0x8892, prevAb);
    pmz.bindTexture(0x0DE1, prevTex0);
    pmz.activeTexture(0x84C0 + prevActUnit);
    pmz.useProgram(prevProg);
    pmz.bindFramebuffer(0x8D40, prevFb);

    const canvas = doc.createElement('canvas');
    canvas.width = DUAL_W;
    canvas.height = DUAL_PANEL_H;
    const ctx = canvas.getContext('2d');

    dualState.prog = prog;
    dualState.vbo = vbo;
    dualState.vao = vao;
    dualState.tex = tex;
    dualState.uTex = pmz.getUniformLocation(prog, 'u_tex');
    dualState.uFlipY = pmz.getUniformLocation(prog, 'u_flipY');
    dualState.uAlpha = pmz.getUniformLocation(prog, 'u_alpha');
    dualState.uUvRect = pmz.getUniformLocation(prog, 'u_uvRect');
    dualState.canvas = canvas;
    dualState.ctx = ctx;
    dualState.glReady = true;
    return true;
  } catch (e) {
    dualState.glFailed = true;
    log('DUAL GL init failed: ' + e);
    return false;
  }
}

function dualCaptureRegionToTex(texProp, reg) {
  let tex = dualState[texProp];
  if (!tex) {
    tex = pmz.createTexture();
    pmz.bindTexture(0x0DE1, tex);
    pmz.texParameteri(0x0DE1, 0x2801, 0x2601);
    pmz.texParameteri(0x0DE1, 0x2800, 0x2601);
    pmz.texParameteri(0x0DE1, 0x2802, 0x812F);
    pmz.texParameteri(0x0DE1, 0x2803, 0x812F);
    pmz.texImage2D(0x0DE1, 0, 0x1908, reg.width, reg.height, 0, 0x1908, 0x1401, null);
    dualState[texProp] = tex;
  } else {
    pmz.bindTexture(0x0DE1, tex);
  }
  pmz.bindFramebuffer(0x8D40, 0);
  pmz.copyTexSubImage2D(0x0DE1, 0, 0, 0, reg.x | 0, reg.glY | 0, reg.width | 0, reg.height | 0);
  if (texProp === 'topFreezeTex') dualState.topFreezeFromGL = true;
  else if (texProp === 'botFreezeTex') dualState.botFreezeFromGL = true;
}

function dualRedrawCanvas() {
  const ctx = dualState.ctx;
  if (!ctx) return;
  const W = DUAL_W, H = DUAL_PANEL_H;
  ctx.clearRect(0, 0, W, H);

  if (dualState.menuWasOpen || (typeof isMenuOpen === 'function' && isMenuOpen())) {
    const parsed = dualParseMenuDom();
    dualState.menuRows = parsed.rows;
    ctx.fillStyle = '#181a20';
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = parsed.liveSplit ? (parsed.liveFocus === 'game' ? '#1a202c' : '#284574') : '#1f2531';
    ctx.fillRect(0, 0, W, 62);
    ctx.fillStyle = parsed.liveSplit && parsed.liveFocus === 'cheat' ? '#5c9eff' : '#343e50';
    ctx.fillRect(0, 61, W, 1);
    if (parsed.liveSplit) {
      ctx.fillStyle = parsed.liveFocus === 'game' ? '#cbd5e1' : '#ffffff';
      ctx.font = 'bold 21px sans-serif';
      ctx.fillText(parsed.focusBanner, 24, 39);
      ctx.fillStyle = '#3b242c';
      ctx.fillRect(W - 156, 10, 140, 42);
      ctx.strokeStyle = '#7b3e4e';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(W - 156, 10, 140, 42);
      ctx.fillStyle = '#ffd0db';
      ctx.font = 'bold 18px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(parsed.closeLabel, W - 86, 37);
      ctx.textAlign = 'left';
    } else {
      ctx.fillStyle = '#f2bd38';
      ctx.font = 'bold 24px sans-serif';
      ctx.fillText('PocketMZ 菜单  >  ' + parsed.title + '   [模式: ' + dualState.mode + ']', 28, 39);
      ctx.fillStyle = '#9aa8bf';
      ctx.font = '16px sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText('物理[返回]: 锁页/回上屏  |  R1+返回: 切模式', W - 24, 38);
      ctx.textAlign = 'left';
    }

    if (parsed.notes.length > 0) {
      const layN = dualGetMenuLayout(parsed);
      const noteY = layN.hasPager ? (layN.pagerY - 8) : (H - 92);
      ctx.fillStyle = '#9aa8bf';
      ctx.font = '18px sans-serif';
      ctx.fillText(parsed.notes[0], 28, noteY);
    }

    if (parsed.numbtns.length > 0) {
      ctx.fillStyle = '#9aa8bf';
      ctx.font = '20px sans-serif';
      ctx.fillText(parsed.numcur, 28, 94);
      ctx.fillStyle = '#11141c';
      ctx.fillRect(20, 108, W - 40, 66);
      ctx.strokeStyle = '#343e50';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(20, 108, W - 40, 66);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 34px sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(parsed.numdisp || '0', W - 36, 152);
      ctx.textAlign = 'left';

      const cols = 6, gap = 10, x0 = 20, y0 = 194, cellW = Math.floor((W - 40 - gap * (cols - 1)) / cols), cellH = 112;
      for (let i = 0; i < parsed.numbtns.length; i++) {
        const b = parsed.numbtns[i];
        const col = i % cols, row = Math.floor(i / cols);
        const bx = x0 + col * (cellW + gap), by = y0 + row * (cellH + gap);
        ctx.fillStyle = b.sel ? '#f2bd38' : (b.act ? '#2d3b54' : '#1f2531');
        ctx.fillRect(bx, by, cellW, cellH);
        if (!b.sel) {
          ctx.strokeStyle = '#343e50';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(bx, by, cellW, cellH);
        }
        ctx.fillStyle = b.sel ? '#121418' : '#e8eef7';
        ctx.font = 'bold 24px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(b.text, bx + cellW / 2, by + cellH / 2 + 8);
      }
      ctx.textAlign = 'left';
    } else {
      const lay = dualGetMenuLayout(parsed);
      const listY0 = lay.listY0, rowH = lay.rowH, maxVis = lay.maxVis;
      const maxScr = Math.max(0, parsed.rows.length - maxVis);
      dualState.menuScroll = Math.max(0, Math.min(maxScr, dualState.menuScroll));
      const first = Math.floor(dualState.menuScroll);
      for (let vi = 0; vi < Math.min(maxVis, parsed.rows.length - first); vi++) {
        const idx = first + vi;
        const r = parsed.rows[idx];
        const ry = listY0 + vi * rowH;
        ctx.fillStyle = r.sel ? '#f2bd38' : '#1f2531';
        ctx.fillRect(20, ry + 4, W - 44, rowH - 8);
        if (!r.sel) {
          ctx.strokeStyle = '#343e50';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(20, ry + 4, W - 44, rowH - 8);
        }
        ctx.fillStyle = r.sel ? '#121418' : (r.dim ? '#6c778b' : '#e8eef7');
        ctx.font = 'bold 21px sans-serif';
        ctx.fillText(r.lab, 42, ry + Math.round(rowH * 0.62));
        if (r.val) {
          const valW = 260;
          const valX = (r.fav !== null && r.fav !== undefined) ? (W - 104 - valW) : (W - 44 - valW);
          ctx.fillStyle = r.sel ? '#1e2430' : '#283142';
          ctx.fillRect(valX, ry + 8, valW, rowH - 16);
          ctx.fillStyle = r.sel ? '#f2bd38' : '#e8eef7';
          ctx.font = 'bold 19px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(r.isPageRow ? ('‹  ' + r.val + '  ›') : ('<  ' + r.val + '  >'), valX + valW / 2, ry + Math.round(rowH * 0.62));
          ctx.textAlign = 'left';
        }
        if (r.fav !== null && r.fav !== undefined) {
          ctx.fillStyle = r.fav ? '#3e3315' : '#283142';
          ctx.fillRect(W - 96, ry + 8, 58, rowH - 16);
          ctx.fillStyle = r.fav ? '#ffd24d' : '#8b99b0';
          ctx.font = 'bold 24px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(r.fav ? '★' : '☆', W - 67, ry + Math.round(rowH * 0.66));
          ctx.textAlign = 'left';
        }
      }
      if (parsed.rows.length > maxVis) {
        const trackX = W - 14, trackY = listY0 + 4, trackH = maxVis * rowH - 8;
        ctx.fillStyle = '#252b38';
        ctx.fillRect(trackX, trackY, 6, trackH);
        const thumbH = Math.max(24, Math.round(trackH * maxVis / parsed.rows.length));
        const thumbY = trackY + Math.round((trackH - thumbH) * (maxScr > 0 ? first / maxScr : 0));
        ctx.fillStyle = '#5c9eff';
        ctx.fillRect(trackX, thumbY, 6, thumbH);
        ctx.fillStyle = '#9aa8bf';
        ctx.font = 'bold 14px sans-serif';
        ctx.textAlign = 'right';
        if (first > 0) ctx.fillText('▲', W - 20, listY0 + 14);
        if (first + maxVis < parsed.rows.length) ctx.fillText('▼', W - 20, listY0 + maxVis * rowH - 4);
        ctx.textAlign = 'left';
      }
    }

    const layP = dualGetMenuLayout(parsed);
    if (layP.hasPager && parsed.pager) {
      const pg = parsed.pager;
      const py = layP.pagerY, ph = layP.pagerH;
      const bw = Math.floor((W - 200) / 2);
      // Prev button
      ctx.fillStyle = pg.hasPrev ? '#263248' : '#181c24';
      ctx.fillRect(20, py, bw, ph);
      ctx.strokeStyle = pg.hasPrev ? '#4f8cff' : '#2a303f';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(20, py, bw, ph);
      ctx.fillStyle = pg.hasPrev ? '#ffffff' : '#5c667a';
      ctx.font = 'bold 19px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(pg.prevText, 20 + bw / 2, py + ph / 2 + 7);
      // Center indicator
      ctx.fillStyle = '#f2bd38';
      ctx.font = 'bold 19px sans-serif';
      ctx.fillText(pg.midText, W / 2, py + ph / 2 + 7);
      // Next button
      const nx = W - 20 - bw;
      ctx.fillStyle = pg.hasNext ? '#263248' : '#181c24';
      ctx.fillRect(nx, py, bw, ph);
      ctx.strokeStyle = pg.hasNext ? '#4f8cff' : '#2a303f';
      ctx.strokeRect(nx, py, bw, ph);
      ctx.fillStyle = pg.hasNext ? '#ffffff' : '#5c667a';
      ctx.fillText(pg.nextText, nx + bw / 2, py + ph / 2 + 7);
      ctx.textAlign = 'left';
    }

    const barY = H - 76;
    ctx.fillStyle = '#1f2531';
    ctx.fillRect(0, barY, W, 76);
    ctx.fillStyle = '#343e50';
    ctx.fillRect(0, barY, W, 1);
    const mBtns = ['[A / 轻点] 确认', '[B / 轻点] 返回'];
    const mbw = Math.floor((W - 48) / 2);
    for (let i = 0; i < 2; i++) {
      const bx = 16 + i * (mbw + 16);
      ctx.fillStyle = '#283142';
      ctx.fillRect(bx, barY + 12, mbw, 52);
      ctx.strokeStyle = '#3d495e';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(bx, barY + 12, mbw, 52);
      ctx.fillStyle = '#e8eef7';
      ctx.font = 'bold 20px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(mBtns[i], bx + mbw / 2, barY + 45);
    }
    ctx.textAlign = 'left';
    return;
  }

  // Mode A: pure dark base + compact bottom bar (zero full-screen texture fill when idle)
  ctx.fillStyle = '#0d1118';
  ctx.fillRect(0, 0, W, H);

  if (dualState.blOff || dualState.botOff) {
    dualState.modeAEmpty = true;
    dualState.modeAContentRect = null;
    return;
  }

  const quickOn = isDualQuickBarEnabled();
  const hasTouchFeedback = (dualState.cursorNx >= 0 && dualState.cursorNy >= 0) || !!dualState.dragActive;
  const padX = 16, padY = 16, padW = W - 32, padH = (quickOn ? DUAL_QUICK_Y : DUAL_BAR_Y) - 28;
  if (hasTouchFeedback) {
    ctx.fillStyle = '#141a24';
    ctx.fillRect(padX, padY, padW, padH);
    ctx.strokeStyle = '#2b3547';
    ctx.lineWidth = 2;
    ctx.strokeRect(padX, padY, padW, padH);

    ctx.fillStyle = '#5c6b82';
    ctx.font = '20px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('相对触控板：滑动仅移光标 | 轻点 = 左键 | 双击按住 = 拖拽 | 双指轻点 = 右键', W / 2, padY + padH / 2 + 6);
    ctx.textAlign = 'left';

    const cx = padX + Math.max(0, dualState.cursorNx) * padW;
    const cy = padY + Math.max(0, dualState.cursorNy) * padH;
    ctx.beginPath();
    ctx.arc(cx, cy, 22, 0, Math.PI * 2);
    ctx.fillStyle = dualState.dragActive ? 'rgba(255, 176, 64, 0.28)' : 'rgba(79, 140, 255, 0.22)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fillStyle = dualState.dragActive ? '#ffb040' : '#4f8cff';
    ctx.fill();
    dualState.modeAEmpty = false;
    dualState.modeAContentRect = null;
  } else {
    const contentTop = quickOn ? (DUAL_QUICK_Y - 8) : (DUAL_BAR_Y - 10);
    dualState.modeAEmpty = false;
    dualState.modeAContentRect = { x: 0, y: contentTop, w: W, h: H - contentTop };
  }

  if (quickOn) {
    const cheatsApi = globalThis.PMZ_CHEATS || (globalThis.window && globalThis.window.PMZ_CHEATS);
    const cState = cheatsApi && cheatsApi.state;
    const cSpd = cheatsApi && typeof cheatsApi.getSpeed === 'function' ? cheatsApi.getSpeed() : dualState.speed;
    const msgApi = globalThis.PMZ_MSG_ASSIST || (globalThis.window && globalThis.window.PMZ_MSG_ASSIST);
    const mMode = msgApi && typeof msgApi.getMode === 'function' ? msgApi.getMode() : ((cState && cState.fastForward) ? 'skip' : 'off');
    const qLabels = [
      '倍速: ' + cSpd + 'x',
      mMode === 'auto' ? '对话: AUTO' : mMode === 'skip' ? '对话: SKIP' : '对话: 关',
      '无敌: ' + (cState && cState.godMode ? '开' : '关'),
      '穿墙: ' + (cState && cState.noclip ? '开' : '关'),
      '满状态',
    ];
    const qActive = [cSpd > 1, mMode !== 'off', !!(cState && cState.godMode), !!(cState && cState.noclip), false];
    for (let i = 0; i < DUAL_BTN_COUNT; i++) {
      const bx = DUAL_BTN_PAD + i * (DUAL_BTN_W + DUAL_BTN_GAP);
      const on = qActive[i] || dualState.quickTouchBtn === i;
      ctx.fillStyle = on ? '#284574' : '#18202c';
      ctx.fillRect(bx, DUAL_QUICK_Y, DUAL_BTN_W, DUAL_QUICK_H);
      ctx.strokeStyle = on ? '#5c9eff' : '#2b3547';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(bx, DUAL_QUICK_Y, DUAL_BTN_W, DUAL_QUICK_H);
      ctx.fillStyle = on ? '#ffffff' : '#cbd5e1';
      ctx.font = 'bold 18px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(qLabels[i], bx + DUAL_BTN_W / 2, DUAL_QUICK_Y + DUAL_QUICK_H / 2 + 6);
    }
    ctx.textAlign = 'left';
  }

  const curSpd = dualGetSpeed();
  const labels = [
    '菜单',
    '游戏菜单',
    '切下屏',
    '加速: ' + curSpd + 'x',
    '息屏',
  ];
  for (let i = 0; i < DUAL_BTN_COUNT; i++) {
    const bx = DUAL_BTN_PAD + i * (DUAL_BTN_W + DUAL_BTN_GAP);
    const active = (dualState.btnHover === i) || (i === 3 && curSpd > 1) || (i === 1 && dualState.hasBotFreeze);
    ctx.fillStyle = active ? '#284574' : '#1b2433';
    ctx.fillRect(bx, DUAL_BAR_Y, DUAL_BTN_W, DUAL_BAR_H);
    ctx.strokeStyle = active ? '#5c9eff' : '#334157';
    ctx.lineWidth = 2;
    ctx.strokeRect(bx, DUAL_BAR_Y, DUAL_BTN_W, DUAL_BAR_H);
    ctx.fillStyle = '#e8eef7';
    ctx.font = 'bold 21px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(labels[i], bx + DUAL_BTN_W / 2, DUAL_BAR_Y + DUAL_BAR_H / 2 + 8);
  }
  ctx.textAlign = 'left';
}

function dualSaveGLState(gl) {
  const canBindVao = typeof pmz.bindVertexArray === 'function';
  const useVao = !!(gl._hasVao && canBindVao);
  const curVaoObj = (gl._bound && gl._bound.vao) ? gl._bound.vao : gl._defVao;
  const prevActUnit = gl._activeUnit || 0;
  pmz.activeTexture(0x84C0);
  const prevTex0 = gl._bound && gl._bound.tex2d && gl._bound.tex2d[0] ? gl._bound.tex2d[0]._id : 0;
  const bl = Array.isArray(gl._blend) ? gl._blend : [1, 0, 1, 0];
  return {
    prevFb: gl._fb ? gl._fb._id : (gl._defaultFboId || 0),
    prevProg: gl._bound && gl._bound.prog ? gl._bound.prog._id : 0,
    prevAb: gl._bound && gl._bound.ab ? gl._bound.ab._id : 0,
    canBindVao,
    useVao,
    prevVaoId: (useVao && gl._bound && gl._bound.vao) ? (gl._bound.vao._id || 0) : 0,
    prevAttr0En: !!(curVaoObj && curVaoObj._attribEnabled && curVaoObj._attribEnabled[0]),
    prevAttr0: (curVaoObj && curVaoObj._attribState) ? curVaoObj._attribState[0] : null,
    prevActUnit,
    prevTex0,
    prevScissor: typeof gl.isEnabled === 'function' ? gl.isEnabled(0x0C11) : pmz.isEnabled(0x0C11),
    prevBlend: typeof gl.isEnabled === 'function' ? gl.isEnabled(0x0BE2) : pmz.isEnabled(0x0BE2),
    prevDepth: typeof gl.isEnabled === 'function' ? gl.isEnabled(0x0B71) : pmz.isEnabled(0x0B71),
    prevStencil: typeof gl.isEnabled === 'function' ? gl.isEnabled(0x0B90) : pmz.isEnabled(0x0B90),
    prevCull: typeof gl.isEnabled === 'function' ? gl.isEnabled(0x0B44) : pmz.isEnabled(0x0B44),
    prevBlendSrcRgb: bl[0],
    prevBlendDstRgb: bl[1],
    prevBlendSrcA: bl[2],
    prevBlendDstA: bl[3],
    prevColorMask: Array.isArray(gl._colorMask) ? gl._colorMask.slice(0, 4) : [true, true, true, true],
    prevClearColor: Array.isArray(gl._clearColor) ? gl._clearColor.slice(0, 4) : [0, 0, 0, 1],
  };
}

function dualRestoreGLState(gl, st) {
  if (st.useVao && dualState.vao) {
    pmz.bindVertexArray(st.prevVaoId);
  } else {
    if (st.prevAttr0 && st.prevAttr0.buf && !st.prevAttr0.buf._deleted && st.prevAttr0.buf._id) {
      pmz.bindBuffer(0x8892, st.prevAttr0.buf._id);
      pmz.vertexAttribPointer(0, st.prevAttr0.size, st.prevAttr0.type, st.prevAttr0.normalized, st.prevAttr0.stride, st.prevAttr0.offset);
    }
    if (!st.prevAttr0En && typeof pmz.disableVertexAttribArray === 'function') {
      pmz.disableVertexAttribArray(0);
    }
  }
  pmz.bindBuffer(0x8892, st.prevAb);
  pmz.useProgram(st.prevProg);
  pmz.bindTexture(0x0DE1, st.prevTex0);
  pmz.activeTexture(0x84C0 + st.prevActUnit);
  if (typeof pmz.blendFuncSeparate === 'function') {
    pmz.blendFuncSeparate(st.prevBlendSrcRgb, st.prevBlendDstRgb, st.prevBlendSrcA, st.prevBlendDstA);
  }
  if (st.prevColorMask && typeof pmz.colorMask === 'function') {
    pmz.colorMask(!!st.prevColorMask[0], !!st.prevColorMask[1], !!st.prevColorMask[2], !!st.prevColorMask[3]);
  }
  if (st.prevBlend) pmz.enable(0x0BE2); else pmz.disable(0x0BE2);
  if (st.prevDepth) pmz.enable(0x0B71); else pmz.disable(0x0B71);
  if (st.prevStencil) pmz.enable(0x0B90); else pmz.disable(0x0B90);
  if (st.prevCull) pmz.enable(0x0B44); else pmz.disable(0x0B44);
  if (st.prevScissor) pmz.enable(0x0C11); else pmz.disable(0x0C11);
  pmz.bindFramebuffer(0x8D40, st.prevFb);
  if (typeof gl._applyViewport === 'function') gl._applyViewport();
  if (typeof gl._applyScissor === 'function') gl._applyScissor();
}

function dualDrawQuad(st, texId, x, y, w, h, blend, flipY, alpha, uvRect) {
  const rx = Math.round(x), ry = Math.round(y), rw = Math.round(w), rh = Math.round(h);
  pmz.bindFramebuffer(0x8D40, 0);
  pmz.enable(0x0C11);
  pmz.scissor(rx, ry, rw, rh);
  pmz.viewport(rx, ry, rw, rh);
  if (blend) { pmz.enable(0x0BE2); pmz.blendFunc(0x0302, 0x0303); }
  else pmz.disable(0x0BE2);
  pmz.disable(0x0B71);
  pmz.disable(0x0B90);
  pmz.disable(0x0B44);
  if (typeof pmz.colorMask === 'function') pmz.colorMask(true, true, true, true);

  pmz.useProgram(dualState.prog);
  pmz.bindTexture(0x0DE1, texId);
  if (dualState.uTex >= 0) pmz.uniform1i(dualState.uTex, 0);
  if (dualState.uFlipY >= 0 && typeof pmz.uniform1f === 'function') pmz.uniform1f(dualState.uFlipY, flipY ? 1.0 : 0.0);
  if (dualState.uAlpha >= 0 && typeof pmz.uniform1f === 'function') pmz.uniform1f(dualState.uAlpha, alpha === undefined ? 1.0 : alpha);
  if (dualState.uUvRect >= 0 && typeof pmz.uniform4f === 'function') {
    const ur = uvRect || [0, 0, 1, 1];
    pmz.uniform4f(dualState.uUvRect, ur[0], ur[1], ur[2], ur[3]);
  }

  if (st.useVao && dualState.vao) {
    pmz.bindVertexArray(dualState.vao);
  } else {
    if (st.canBindVao && st.prevVaoId) pmz.bindVertexArray(0);
    pmz.bindBuffer(0x8892, dualState.vbo);
    pmz.enableVertexAttribArray(0);
    pmz.vertexAttribPointer(0, 2, 0x1406, false, 8, 0);
  }
  pmz.drawArrays(0x0005, 0, 4);
}

function dualMakeCapsuleTex(propCanvas, propTex, label, bg, stroke, width, height) {
  if (dualState[propTex]) return dualState[propTex];
  const ch = height || 36;
  const c = doc.createElement('canvas'); c.width = width || 120; c.height = ch;
  const x = c.getContext('2d');
  x.fillStyle = bg || 'rgba(20, 26, 36, 0.90)'; x.fillRect(0, 0, c.width, ch);
  x.strokeStyle = stroke || 'rgba(92, 158, 255, 0.90)'; x.lineWidth = 2; x.strokeRect(1, 1, c.width - 2, ch - 2);
  x.fillStyle = '#e8eef7'; x.font = 'bold 17px sans-serif'; x.textAlign = 'center';
  x.fillText(label, c.width / 2, Math.round(ch / 2) + 6);
  dualState[propCanvas] = c;
  const t = pmz.createTexture();
  pmz.bindTexture(0x0DE1, t);
  pmz.texParameteri(0x0DE1, 0x2801, 0x2601);
  pmz.texParameteri(0x0DE1, 0x2800, 0x2601);
  pmz.texParameteri(0x0DE1, 0x2802, 0x812F);
  pmz.texParameteri(0x0DE1, 0x2803, 0x812F);
  dualUploadCanvasTex(t, c, c.width, ch);
  dualState[propTex] = t;
  return t;
}

function dualPresent(frameDrew) {
  if (!dualState.active || dualState.mode === 'C') return;
  const gl = mainGL;
  if (!gl) return;
  const canCapture = (frameDrew === undefined) ? true : !!frameDrew;
  try {
    if (!dualEnsureGL()) return;

    const st = dualSaveGLState(gl);

    // 1. Frame-boundary VRAM captures before swapWindow (only on valid rendered frames)
    if (canCapture && dualState.captureTopPending) {
      dualState.captureTopPending = false;
      dualCaptureRegionToTex('topFreezeTex', DUAL_TOP_REG);
    }
    if (canCapture && dualState.captureBotPending) {
      dualState.captureBotPending = false;
      dualCaptureRegionToTex('botFreezeTex', DUAL_BOT_REG);
    }

    // In D2, detect _nextScene -> menu (e.g. player pressed B button on map) BEFORE swapWindow
    if (canCapture && dualState.mode === 'D2' && !dualState.pendingMode && !dualState.afterCaptureAction) {
      try {
        const sm = typeof SceneManager !== 'undefined' ? SceneManager : globalThis.SceneManager;
        if (sm && sm._nextScene && isMenuScene(sm._nextScene)) {
          log('[DS] D2 detected _nextScene menu -> capture top & switch D1');
          dualCaptureRegionToTex('topFreezeTex', DUAL_TOP_REG);
          dualState.pendingMenuEnter = true;
          dualState.pendingMenuDeadline = nowMs() + 2000;
          dualState.pendingMenuPrevMode = 'D2';
          dualState.enteredMenuScene = false;
          dualState.d1MaskBotUntilReady = !!(dualState.hasBotFreeze && dualState.botFreezeTex);
          dualState.d1MenuReadyForPresent = false;
          dualState.pendingMode = 'D1';
        }
      } catch (e) {}
    }

    // In D1, if player backed out via B button (_nextScene -> Scene_Map) and no botFreeze yet, capture last menu frame
    if (canCapture && dualState.mode === 'D1' && !dualState.hasBotFreeze && !dualState.afterCaptureAction) {
      try {
        const sm = typeof SceneManager !== 'undefined' ? SceneManager : globalThis.SceneManager;
        const scMap = typeof Scene_Map !== 'undefined' ? Scene_Map : globalThis.Scene_Map;
        if (sm && sm._nextScene && scMap && (sm._nextScene instanceof scMap)) {
          dualCaptureRegionToTex('botFreezeTex', DUAL_BOT_REG);
          dualState.hasBotFreeze = true;
        }
      } catch (e) {}
    }

    if (dualState.clearBothFrames > 0) {
      if (dualState.mode === 'B') {
        pmz.bindFramebuffer(0x8D40, 0);
        pmz.enable(0x0C11);
        pmz.scissor(Math.round(DUAL_TOP_REG.x), Math.round(DUAL_TOP_REG.glY), Math.round(DUAL_TOP_REG.width), Math.round(DUAL_TOP_REG.height));
        pmz.viewport(Math.round(DUAL_TOP_REG.x), Math.round(DUAL_TOP_REG.glY), Math.round(DUAL_TOP_REG.width), Math.round(DUAL_TOP_REG.height));
        const cc = pmz.getFloatv(0x0C22, 4);
        pmz.clearColor(0, 0, 0, 1);
        pmz.clear(0x4000);
        pmz.clearColor(cc[0], cc[1], cc[2], cc[3]);
      }
      dualState.clearBothFrames--;
    }

    const menuOpenNow = dualState.menuWasOpen || (typeof isMenuOpen === 'function' && isMenuOpen());
    if (menuOpenNow) {
      if (isDualLiveSplitActive()) {
        dualState.hasMenuGameFreeze = false;
      } else if (!dualState.hasMenuGameFreeze && !isGameOnBottom() && canCapture) {
        dualCaptureRegionToTex('menuGameFreezeTex', DUAL_TOP_REG);
        dualState.menuGameFreezeFromGL = true;
        dualState.hasMenuGameFreeze = true;
      } else if (dualState.hasMenuGameFreeze && dualState.menuGameFreezeTex && !isGameOnBottom()) {
        dualDrawQuad(st, dualState.menuGameFreezeTex, DUAL_TOP_REG.x, DUAL_TOP_REG.glY, DUAL_TOP_REG.width, DUAL_TOP_REG.height, false, !!dualState.menuGameFreezeFromGL);
      }
      if (dualState.dirty) {
        dualRedrawCanvas();
        dualState.dirty = false;
        dualUploadCanvasTex(dualState.tex, dualState.canvas, DUAL_W, DUAL_PANEL_H);
      }
      dualDrawQuad(st, dualState.tex, DUAL_BOT_REG.x, DUAL_BOT_REG.glY, DUAL_BOT_REG.width, DUAL_BOT_REG.height, false, false);
    } else if (dualState.mode === 'A') {
      if (dualState.hasMenuGameFreeze || dualState.menuGameFreezeTex) {
        dualState.hasMenuGameFreeze = false;
        dualReleaseFreezeTex('menuGameFreezeTex');
      }
      if (dualState.dirty) {
        dualRedrawCanvas();
        dualState.dirty = false;
        if (!dualState.modeAEmpty) {
          dualUploadCanvasTex(dualState.tex, dualState.canvas, DUAL_W, DUAL_PANEL_H);
        }
      }
      if (dualState.modeAEmpty) {
        pmz.bindFramebuffer(0x8D40, 0);
        pmz.enable(0x0C11);
        pmz.scissor(Math.round(DUAL_BOT_REG.x), Math.round(DUAL_BOT_REG.glY), Math.round(DUAL_BOT_REG.width), Math.round(DUAL_BOT_REG.height));
        pmz.viewport(Math.round(DUAL_BOT_REG.x), Math.round(DUAL_BOT_REG.glY), Math.round(DUAL_BOT_REG.width), Math.round(DUAL_BOT_REG.height));
        pmz.disable(0x0BE2);
        if (typeof pmz.clearColor === 'function') pmz.clearColor(13 / 255, 17 / 255, 24 / 255, 1);
        if (typeof pmz.clear === 'function') pmz.clear(0x4000);
        if (typeof pmz.clearColor === 'function') pmz.clearColor(st.prevClearColor[0], st.prevClearColor[1], st.prevClearColor[2], st.prevClearColor[3]);
      } else if (dualState.modeAContentRect && (dualState.modeAContentRect.w * dualState.modeAContentRect.h) < (DUAL_W * DUAL_PANEL_H * 0.65)) {
        const cr = dualState.modeAContentRect;
        pmz.bindFramebuffer(0x8D40, 0);
        pmz.enable(0x0C11);
        pmz.scissor(Math.round(DUAL_BOT_REG.x), Math.round(DUAL_BOT_REG.glY), Math.round(DUAL_BOT_REG.width), Math.round(DUAL_BOT_REG.height));
        pmz.viewport(Math.round(DUAL_BOT_REG.x), Math.round(DUAL_BOT_REG.glY), Math.round(DUAL_BOT_REG.width), Math.round(DUAL_BOT_REG.height));
        pmz.disable(0x0BE2);
        if (typeof pmz.clearColor === 'function') pmz.clearColor(13 / 255, 17 / 255, 24 / 255, 1);
        if (typeof pmz.clear === 'function') pmz.clear(0x4000);
        if (typeof pmz.clearColor === 'function') pmz.clearColor(st.prevClearColor[0], st.prevClearColor[1], st.prevClearColor[2], st.prevClearColor[3]);
        const sx = DUAL_BOT_REG.width / DUAL_W;
        const sy = DUAL_BOT_REG.height / DUAL_PANEL_H;
        const qx = DUAL_BOT_REG.x + cr.x * sx;
        const qh = cr.h * sy;
        const qy = DUAL_BOT_REG.glY + (DUAL_PANEL_H - cr.y - cr.h) * sy;
        const uvRect = [cr.x / DUAL_W, cr.y / DUAL_PANEL_H, cr.w / DUAL_W, cr.h / DUAL_PANEL_H];
        dualDrawQuad(st, dualState.tex, qx, qy, cr.w * sx, qh, false, false, 1.0, uvRect);
      } else {
        dualDrawQuad(st, dualState.tex, DUAL_BOT_REG.x, DUAL_BOT_REG.glY, DUAL_BOT_REG.width, DUAL_BOT_REG.height, false, false);
      }
    } else if (dualState.mode === 'B') {
      dualState.dirty = false;
      const bTex = dualMakeCapsuleTex('bCornerCanvas', 'bCornerTex', '切回上屏', 'rgba(20,26,36,0.92)', 'rgba(92,158,255,0.95)', 116, 36);
      dualDrawQuad(st, bTex, DUAL_W - 124, DUAL_PANEL_H - 44, 116, 36, true, false, dualCornerPillAlpha());
    } else if (dualState.mode === 'D1') {
      dualState.dirty = false;
      if (dualState.topFreezeTex) {
        dualDrawQuad(st, dualState.topFreezeTex, DUAL_TOP_REG.x, DUAL_TOP_REG.glY, DUAL_TOP_REG.width, DUAL_TOP_REG.height, false, !!dualState.topFreezeFromGL, 1.0);
      }
      if (dualState.d1MaskBotUntilReady) {
        if (dualState.d1MenuReadyForPresent) {
          dualState.d1MaskBotUntilReady = false;
          dualState.d1MenuReadyForPresent = false;
        } else if (dualState.hasBotFreeze && dualState.botFreezeTex) {
          dualDrawQuad(st, dualState.botFreezeTex, DUAL_BOT_REG.x, DUAL_BOT_REG.glY, DUAL_BOT_REG.width, DUAL_BOT_REG.height, false, !!dualState.botFreezeFromGL, 1.0);
        }
      }
      const d1Tex = dualMakeCapsuleTex('d1CornerCanvas', 'd1CornerTex', '锁页回上', 'rgba(20,26,36,0.92)', 'rgba(242,189,56,0.95)', 116, 36);
      dualDrawQuad(st, d1Tex, DUAL_W - 124, DUAL_PANEL_H - 44, 116, 36, true, false, dualCornerPillAlpha());
    } else if (dualState.mode === 'D2') {
      dualState.dirty = false;
      if (dualState.d2MaskTopUntilReady) {
        if (dualState.d2TopReadyForPresent) {
          dualState.d2MaskTopUntilReady = false;
          dualState.d2TopReadyForPresent = false;
        } else if (dualState.topFreezeTex) {
          dualDrawQuad(st, dualState.topFreezeTex, DUAL_TOP_REG.x, DUAL_TOP_REG.glY, DUAL_TOP_REG.width, DUAL_TOP_REG.height, false, !!dualState.topFreezeFromGL, 1.0);
        }
      }
      if (dualState.hasBotFreeze && dualState.botFreezeTex) {
        dualDrawQuad(st, dualState.botFreezeTex, DUAL_BOT_REG.x, DUAL_BOT_REG.glY, DUAL_BOT_REG.width, DUAL_BOT_REG.height, false, !!dualState.botFreezeFromGL, 1.0);
      } else {
        pmz.bindFramebuffer(0x8D40, 0);
        pmz.enable(0x0C11);
        pmz.scissor(Math.round(DUAL_BOT_REG.x), Math.round(DUAL_BOT_REG.glY), Math.round(DUAL_BOT_REG.width), Math.round(DUAL_BOT_REG.height));
        pmz.viewport(Math.round(DUAL_BOT_REG.x), Math.round(DUAL_BOT_REG.glY), Math.round(DUAL_BOT_REG.width), Math.round(DUAL_BOT_REG.height));
        const cc2 = pmz.getFloatv(0x0C22, 4);
        pmz.clearColor(0, 0, 0, 1);
        pmz.clear(0x4000);
        pmz.clearColor(cc2[0], cc2[1], cc2[2], cc2[3]);
      }
      const d2Tex = dualMakeCapsuleTex('d2CornerCanvas', 'd2CornerTex', '返回', 'rgba(20,26,36,0.92)', 'rgba(92,158,255,0.95)', 88, 36);
      dualDrawQuad(st, d2Tex, DUAL_W - 96, DUAL_PANEL_H - 44, 88, 36, true, false, dualCornerPillAlpha());
      if (dualState.d2NoticeUntil > 0 && nowMs() < dualState.d2NoticeUntil) {
        const nTex = dualMakeCapsuleTex('d2NoticeCanvas', 'd2NoticeTex', '当前不可打开菜单', 'rgba(40,22,22,0.92)', 'rgba(242,100,100,0.95)', 200, 36);
        dualDrawQuad(st, nTex, DUAL_W - 308, DUAL_PANEL_H - 44, 200, 36, true, false, 1.0);
      }
    }

    dualRestoreGLState(gl, st);
    if (dualState.forceFrames > 0) dualState.forceFrames--;

    if (canCapture && dualState.afterCaptureAction) {
      const fn = dualState.afterCaptureAction;
      dualState.afterCaptureAction = null;
      fn();
    }
  } catch (e) {
    log('DUAL present error: ' + (e && e.stack ? e.stack : e));
  }
}
// ---------- once all scripts (core + plugins) have loaded ----------
function onAllScriptsLoaded() {
  log('all scripts loaded: plugins ok ' + loadedPlugins.length + ', failed ' + failedPlugins.length);
  // PMZ_AUDIO=off: audio memory is excluded, buffers are dummies
  if (!AUDIO_ON) AudioManager.createBuffer = function (folder, name) {
    const b = makeNoopProxy({ isReady: () => true, isError: () => false, isPlaying: () => false, addLoadListener: f => f(b), name, volume: 1, pitch: 1, pan: 0, url: folder + name, retry: noop });
    return b;
  };
  const origPrint = Graphics.printError;
  Graphics.printError = function (name, msg, error) { log("Graphics.printError", name, String(msg).slice(0, 300), String(error && error.stack || "").slice(0, 600)); otherErrors.push('printError ' + name + ' ' + msg); try { return origPrint.apply(this, arguments); } catch (e) {} };
  patchStorage();
  if (GLOBAL_REQUIRE && typeof globalThis.require !== 'function') { def('require', require); log('global require defined (dev/test: PocketMZ_Debug)'); }
  try { performance.memory; if (!performance.memory) Object.defineProperty(performance, 'memory', { get: () => ({ usedJSHeapSize: proc.memoryUsage().heapUsed, totalJSHeapSize: proc.memoryUsage().heapTotal, jsHeapSizeLimit: 256 << 20 }) }); } catch (e) {}
  if (c2d.fontSet && !c2d.fontSet[Symbol.iterator]) try { c2d.fontSet[Symbol.iterator] = function* () {}; } catch (e) {}   // PocketMZ_Debug: [...document.fonts]
  if (typeof globalThis.onload === 'function') { try { globalThis.onload({ type: 'load', target: globalThis }); } catch (e) { otherErrors.push('window.onload: ' + e.stack); log('ONLOAD ERR', String(e.stack).slice(0, 500)); } }   // MV main.js: window.onload = SceneManager.run(Scene_Boot)
  fire(winListeners, 'load');   // -> Main.onWindowLoad -> effekseer.initRuntime -> SceneManager.run(Scene_Boot)
  (PLAY ? playDrive() : drive()).catch(e => { log('DRIVE FAILED', e && e.stack || e); otherErrors.push('drive: ' + (e && e.stack)); finish(1); });
}

async function until(fn, ms, what) {
  const t0 = Date.now();
  for (;;) {
    let ok = false;
    try { ok = fn(); } catch (e) {}
    if (ok) return;
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for ' + what + ' (scene=' + (SceneManager._scene && SceneManager._scene.constructor.name) + ')');
    await sleep(100);
    if ((Date.now() - t0) % 5000 < 100) { let st = ''; try { st = 'scene=' + (SceneManager._scene && SceneManager._scene.constructor.name) + ' main.xhr=' + main.xhrSucceeded + ' main.err=' + (main.error && main.error.message) + ' efk=' + typeof effekseer; } catch (e) { st = 'n/a ' + e.message; } log('waiting for ' + what + ' ' + st); }
  }
}
const sceneActive = cls => () => { const s = SceneManager._scene; return s instanceof cls && s.isActive() && ImageManager.isReady(); };

async function takeShotTo(p) {
  shotInfo = null; shotPending = p;
  await until(() => shotInfo, 5000, 'screenshot ' + p);
}
// micro benchmarks inside the run (title scene is up): Bitmap.drawText and measureText with the game's main font
async function bench() {
  const r = {};
  let face = 'rmmz-mainfont'; try { face = $gameSystem.mainFontFace(); } catch (e) {}
  const bm = new Bitmap(640, 48); bm.fontFace = face; bm.fontSize = 26; bm.textColor = '#ffffff'; bm.outlineColor = 'rgba(0, 0, 0, 0.5)'; bm.outlineWidth = 4;
  const txt = 'テスト文字列 Test 123';
  bm.drawText(txt, 0, 0, 640, 48, 'left');   // warm-up (font lookup, glyph cache)
  const tt0 = pmz.textTimes ? pmz.textTimes() : [0, 0, 0];
  let t0 = nowMs(); for (let i = 0; i < 300; i++) bm.drawText(txt, 0, 0, 640, 48, 'left'); r.drawText300Ms = +(nowMs() - t0).toFixed(1);
  if (pmz.textTimes) { const tt1 = pmz.textTimes(); r.strokeN = tt1[0] - tt0[0]; r.layoutPathUsPerCall = +((tt1[1] - tt0[1]) / (r.strokeN || 1)).toFixed(0); r.strokeUsPerCall = +((tt1[2] - tt0[2]) / (r.strokeN || 1)).toFixed(0); if (pmz.textCacheStats) r.textCache = pmz.textCacheStats().join('/'); }
  const ctx = bm.context; ctx.font = bm._makeFontNameText();
  t0 = nowMs(); let wsum = 0; for (let i = 0; i < 2000; i++) wsum += ctx.measureText(txt + (i % 7)).width; r.measureText2000Ms = +(nowMs() - t0).toFixed(1);
  t0 = nowMs(); for (let i = 0; i < 2000; i++) wsum += bm.measureTextWidth(txt); r.measureTextWidth2000Ms = +(nowMs() - t0).toFixed(1);
  r.width = +(wsum / 4000).toFixed(2); r.font = ctx.font;
  bm.destroy && bm.destroy();
  timings.bench = r; log('BENCH', JSON.stringify(r));
}

async function drive() {
  // wait for Main.initEffekseerRuntime -> Scene_Boot
  await until(() => typeof SceneManager !== 'undefined' && SceneManager._scene, 120000, 'first scene');
  log('first scene', SceneManager._scene.constructor.name);
  await until(sceneActive(Scene_Title), 180000, 'Scene_Title');
  timings.titleAt = proc.uptime(); log('title reached');
  if (proc.env.SAVETEST === '1') { await saveTestStage(); return finish(0); }
  if (proc.env.INPUTTEST === '1') { await inputTestStage(); return finish(0); }
  if (proc.env.AUDIOTEST === '1') { await audioTestStage(); return finish(T.fails ? 1 : 0); }
  if (proc.env.PMZ_MTEST === '1') { log('MTEST ' + vm.runInThisContext(fs.readFileSync('/opt/beta/mtest.js', 'utf8'))); await bench(); return finish(0); }
  if (proc.env.PMZ_BATTLE === '1') { await battleStage(); return finish(0); }
  const tTitle = nowMs();
  await sleep(HOLD - 1500);
  await takeShotTo(SHOT);
  await sleep(1500);
  const tEnd = nowMs();
  timings.titleStats = frameStats(tTitle + 1000, tEnd);   // skip the first second (texture uploads / settling)
  timings.rssRawAtTitle = readProc();                     // before the gc in measure()
  await measure('title', { scene: SceneManager._scene.constructor.name });
  await bench();
  // options window (stock Scene_Options pushed from the title)
  const profSnap = () => Object.fromEntries(Object.entries(prof).map(([k, v]) => [k, { n: v.n, ms: v.ms }]));
  const p0 = profSnap(), tPush = nowMs(), f0 = frames.length;
  SceneManager.push(Scene_Options);
  await until(() => SceneManager._scene instanceof Scene_Options && SceneManager._scene.isActive() && ImageManager.isReady(), 15000, 'Scene_Options');
  {  // scene-open cost: push -> active (the frames in between include scene create, window contents, fade-in)
    const fr = frames.slice(f0).map(f => +f.dt.toFixed(1)); const p1 = profSnap();
    const d = Object.entries(p1).map(([k, v]) => [k, v.n - (p0[k] ? p0[k].n : 0), v.ms - (p0[k] ? p0[k].ms : 0)]).filter(e => e[1]).sort((a, b) => b[2] - a[2]).slice(0, 8);
    timings.optionsOpen = { ms: +(nowMs() - tPush).toFixed(0), frames: fr.length, longest: Math.max(0, ...fr), native: d.map(e => e[0] + ' ' + e[1] + '/' + e[2].toFixed(0)).join(', ') };
    log('OPTIONS_OPEN', JSON.stringify(timings.optionsOpen));
  }
  if (proc.env.PMZ_NOBLUR === '1') { const sp = SceneManager._scene._backgroundSprite; if (sp) sp.filters = null; log('PMZ_NOBLUR: background blur filter removed'); }
  const tOpt = nowMs();
  await sleep(2000);
  await takeShotTo(SHOT2);
  await sleep(1500);
  timings.optionsStats = frameStats(tOpt + 1000, nowMs());
  await measure('options', { scene: SceneManager._scene.constructor.name });
  SceneManager.pop(); await sleep(800);
  await mapStage();
  finish(0);
}


// PMZ_BATTLE=1: scripted battle (no title/options/map stages): enter Scene_Battle, play real Effekseer animations on the first enemy, screenshot during one
// (PMZ_BATTLE_SHOT, default /opt/beta/shots/battle-beta-N.png), then measure fps / natives over PMZ_BATTLE_SEC seconds of repeated animations.
async function battleStage() {
  DataManager.setupNewGame();
  const tid = +(proc.env.PMZ_TROOP || 0) || ($dataTroops.find(t => t && t.members && t.members.length) || {}).id;
  const have = a => a && a.effectName && fs.existsSync(path.join(GAME, 'effects', a.effectName + '.efkefc'));
  const aid = +(proc.env.PMZ_ANIM || 0) || ($dataAnimations.find(have) || {}).id;
  log('BATTLE troop ' + tid + ' anim ' + aid + ' ' + ($dataAnimations[aid] && $dataAnimations[aid].effectName));
  const tB = nowMs();
  BattleManager.setup(tid, true, false);
  SceneManager.goto(Scene_Battle);
  await until(() => SceneManager._scene instanceof Scene_Battle && SceneManager._scene.isActive() && ImageManager.isReady(), 60000, 'Scene_Battle');
  timings.battleOpenMs = +(nowMs() - tB).toFixed(0); log('BATTLE_OPEN ' + timings.battleOpenMs + ' ms, enemies ' + $gameTroop.members().length + ', party ' + $gameParty.members().length);
  await sleep(3000);
  const spriteset = () => SceneManager._scene._spriteset, target = () => $gameTroop.members()[0] || $gameParty.members()[0];
  const play = async () => { $gameTemp.requestAnimation([target()], aid); const t0 = nowMs(); await until(() => spriteset().isAnimationPlaying(), 5000, 'animation start'); return t0; };
  const base = proc.env.PMZ_BATTLE_SHOT || '/opt/beta/shots/battle-beta.png';
  if (proc.env.PMZ_FREEZE) {   // PMZ_FREEZE=N: stop Effekseer's update after N updates since the request (the effect stays drawn at that frame), screenshot, release: same frame as in NW.js (beta/nw-battle-freeze.js)
    const N = +proc.env.PMZ_FREEZE, E = Graphics.effekseer, up = E.update; let cnt = 0, counting = false, frozen = false;
    const hasHandle = () => { try { return spriteset()._animationSprites.some(a => a._handle); } catch (e) { return false; } };   // count from the moment the effect is really playing (NW.js loads effects asynchronously, later than here)
    E.update = function () { if (frozen) return; if (counting && hasHandle() && ++cnt >= N) frozen = true; return up.apply(this, arguments); };
    for (let i = 1; i <= 2; i++) {
      cnt = 0; frozen = false; counting = true; await play();
      await until(() => frozen, 5000, 'effekseer freeze'); await sleep(600);
      await takeShotTo(base.replace(/\.png$/, '-freeze' + i + '.png'));
      frozen = false; counting = false; await until(() => !spriteset().isAnimationPlaying(), 20000, 'animation end'); await sleep(500);
    }
    E.update = up; return;
  }
  for (let i = 1; i <= 3; i++) {
    await play(); await sleep(150 + 100 * i);
    await takeShotTo(base.replace(/\.png$/, '-' + i + '.png'));
    const t0 = nowMs(); await until(() => !spriteset().isAnimationPlaying(), 20000, 'animation end'); log('ANIM ' + i + ' ended ' + (nowMs() - t0).toFixed(0) + ' ms after the shot');
    await sleep(500);
  }
  const sec = +(proc.env.PMZ_BATTLE_SEC || 12) * 1000, q0 = JSON.parse(JSON.stringify(prof)), g0 = frames.length, tM = nowMs(), cp = proc.env.PMZ_CPUPROF === '1' ? await cpuProfStart() : null;
  if (proc.env.PMZ_BATTLE_REAL === '1') {   // a real fight: pulse OK (Attack -> first enemy) for the whole window, new battle when it ends
    let pulses = 0, rounds = 0;
    while (nowMs() - tM < sec) {
      if (!(SceneManager._scene instanceof Scene_Battle)) { await sleep(300); continue; }
      Input._currentState.ok = true; await sleep(80); Input._currentState.ok = false; await sleep(100); pulses++;
      if (BattleManager.isBattleEnd && BattleManager.isBattleEnd() && pulses % 5 === 0) { rounds++; BattleManager.setup(tid, true, false); SceneManager.goto(Scene_Battle); await sleep(2500); }
    }
    log('BATTLE_REAL pulses ' + pulses + ' new battles ' + rounds);
  } else
  while (nowMs() - tM < sec) { await play(); await until(() => !spriteset().isAnimationPlaying(), 20000, 'animation end'); }
  const nf = frames.length - g0; const d = Object.entries(prof).map(([k, v]) => [k, v.n - (q0[k] ? q0[k].n : 0), v.ms - (q0[k] ? q0[k].ms : 0)]).filter(e => e[1]).sort((x, y) => y[2] - x[2]).slice(0, 16);
  if (d.length) log('BATTLE_NATIVE per frame (' + nf + ' frames): total ' + (d.reduce((t, e) => t + e[2], 0) / nf).toFixed(1) + 'ms; ' + d.map(e => e[0] + ' ' + (e[1] / nf).toFixed(1) + '/' + (e[2] / nf).toFixed(2) + 'ms').join(', '));
  if (cp) await cpuProfStop(cp);
  timings.battleStats = frameStats(tM, nowMs()); log('BATTLE_STATS ' + JSON.stringify(timings.battleStats) + (pmz.textCacheStats ? ' textCache=' + pmz.textCacheStats().join('/') : ''));
  await measure('battle', { scene: SceneManager._scene && SceneManager._scene.constructor.name });
}

function cpuProfStart() {
  const insp = require('inspector'); const ses = new insp.Session(); ses.connect();
  return new Promise(r => ses.post('Profiler.enable', () => ses.post('Profiler.setSamplingInterval', { interval: 500 }, () => ses.post('Profiler.start', () => r(ses)))));
}
function cpuProfStop(ses) {
  return new Promise(r => ses.post('Profiler.stop', (e, { profile }) => {
    const self = new Map(), byId = new Map(); profile.nodes.forEach(n => byId.set(n.id, n));
    const dt = profile.timeDeltas; let tot = 0;
    profile.samples.forEach((id, i) => { const n = byId.get(id), cf = n.callFrame, k = (cf.functionName || '(anon)') + ' ' + cf.url.split('/').slice(-2).join('/') + ':' + cf.lineNumber; self.set(k, (self.get(k) || 0) + dt[i]); tot += dt[i]; });
    const byFile = new Map(); self.forEach((v, k) => { const f = k.replace(/^.*? (\S+):-?\d+$/, '$1'); byFile.set(f, (byFile.get(f) || 0) + v); });
    log('CPUPROF by file: ' + [...byFile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(e => e[0] + ' ' + (e[1] / 1000).toFixed(0)).join(', '));
    const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25);
    log('CPUPROF total ' + (tot / 1000).toFixed(0) + ' ms\n' + top.map(e => '  ' + (e[1] / 1000).toFixed(0) + ' ms ' + e[0]).join('\n'));
    r();
  }));
}
// M1-5: new game -> Scene_Map exactly like Scene_Title.commandNewGame, hold, measure
async function mapStage() {
  await until(sceneActive(Scene_Title), 10000, 'Scene_Title (after options)');
  const tNew = nowMs();
  DataManager.setupNewGame();
  try { SceneManager._scene._commandWindow.close(); } catch (e) {}
  SceneManager._scene.fadeOutAll();
  SceneManager.goto(Scene_Map);
  await until(() => SceneManager._scene instanceof Scene_Map && SceneManager._scene.isActive() && $gamePlayer && $gameMap && $gameMap.mapId() > 0, 30000, 'Scene_Map');
  timings.mapOpenMs = +(nowMs() - tNew).toFixed(0);
  const info = () => ({ mapId: $gameMap.mapId(), x: $gamePlayer.x, y: $gamePlayer.y, msgBusy: $gameMessage.isBusy(), interpreter: $gameMap._interpreter.isRunning(), scene: SceneManager._scene.constructor.name });
  timings.mapInfoOpen = info(); log('MAP_OPEN', JSON.stringify(timings.mapInfoOpen));
  let mtStat = null;
  if (proc.env.PMZ_CPUPROF === '1') {   // who calls measureText, with what
    const P = Object.getPrototypeOf(new Bitmap(4, 4).context), orig = P.measureText; mtStat = { n: 0, ms: 0, by: {} };
    P.measureText = function (t) {
      const a = nowMs(); const r = orig.call(this, t); const d = nowMs() - a; mtStat.n++; mtStat.ms += d;
      const st = (new Error().stack || '').split('\n').slice(2, 5).map(l => l.trim().replace(/^at /, '').replace(/\(?file:\/\/\/game\//, '(')).join(' < ');
      const e = mtStat.by[st] || (mtStat.by[st] = { n: 0, ms: 0, ex: String(t).slice(0, 30), font: this.font }); e.n++; e.ms += d; return r;
    };
  }
  const pSnap0 = JSON.parse(JSON.stringify(prof)), f0 = frames.length;
  const tMap = nowMs(); const cp = proc.env.PMZ_CPUPROF === '1' ? await cpuProfStart() : null;
  await sleep(+(proc.env.MAPHOLD || 10000) - 2500);
  await takeShotTo(SHOT3);
  await sleep(2500);
  timings.mapStats = frameStats(tMap + 1000, nowMs());
  { const nf = frames.length - f0; const d = Object.entries(prof).map(([k, v]) => [k, v.n - (pSnap0[k] ? pSnap0[k].n : 0), v.ms - (pSnap0[k] ? pSnap0[k].ms : 0)]).filter(e => e[1]).sort((a, b) => b[2] - a[2]).slice(0, 14);
    if (d.length) log('MAP_NATIVE per frame (' + nf + ' frames): ' + d.map(e => e[0] + ' ' + (e[1] / nf).toFixed(1) + '/' + (e[2] / nf).toFixed(2) + 'ms').join(', ')); }
  if (cp) await cpuProfStop(cp);
  if (mtStat) log('MEASURETEXT n ' + mtStat.n + ' ms ' + mtStat.ms.toFixed(0) + '\n' + Object.entries(mtStat.by).sort((a, b) => b[1].ms - a[1].ms).slice(0, 8).map(e => '  ' + e[1].n + ' ' + e[1].ms.toFixed(0) + 'ms "' + e[1].ex + '" ' + e[1].font + ' @ ' + e[0].slice(0, 400)).join('\n'));
  timings.mapInfo = info(); log('MAP_INFO', JSON.stringify(timings.mapInfo));
  await measure('map', { scene: SceneManager._scene.constructor.name });
  // teleport to a real map (the opening is a long chain of questions on a black map), settle, measure still + walking
  if (proc.env.TELEPORT !== '0') {
    const tid = +(proc.env.TELEPORT || 11);
    $gameMap.events().forEach(e => e.erase()); $gameMessage.clear(); $gameMap._interpreter.clear(); $gamePlayer.reserveTransfer(tid, 10, 10, 2, 0);
    await sleep(500);
    for (let i = 0; i < 4; i++) { await sleep(1000); const sc = SceneManager._scene; log('TP_STATE', JSON.stringify({ scene: sc.constructor.name, map: $gameMap.mapId(), transferring: $gamePlayer.isTransferring(), msgBusy: $gameMessage.isBusy(), msgWinOpen: sc._messageWindow && sc._messageWindow.isOpen && sc._messageWindow.isOpen(), choiceOpen: sc._messageWindow && sc._messageWindow._choiceListWindow.isOpen(), interp: $gameMap._interpreter.isRunning(), changing: SceneManager.isSceneChanging(), imgReady: ImageManager.isReady(), fade: $gameScreen.brightness && sc._fadeSprite && sc._fadeSprite.opacity })); }
    await until(() => SceneManager._scene instanceof Scene_Map && SceneManager._scene.isActive() && !SceneManager.isSceneChanging() && $gameMap.mapId() === tid && ImageManager.isReady() && !$gamePlayer.isTransferring(), 40000, 'teleport');
    if (!$gameMap.isPassable($gamePlayer.x, $gamePlayer.y, 2)) {   // nearest passable tile
      let best = null; for (let y = 0; y < $gameMap.height(); y++) for (let x = 0; x < $gameMap.width(); x++) if ($gameMap.isPassable(x, y, 2) && $gameMap.isPassable(x, y, 6) && $gameMap.isPassable(x + 1, y, 6) && $gameMap.isPassable(x + 2, y, 6)) { const d = Math.abs(x - $gameMap.width() / 2) + Math.abs(y - $gameMap.height() / 2); if (!best || d < best.d) best = { x, y, d }; }
      if (best) $gamePlayer.locate(best.x, best.y);
    }
    await sleep(2500);
    timings.teleport = { map: $gameMap.mapId(), w: $gameMap.width(), h: $gameMap.height(), x: $gamePlayer.x, y: $gamePlayer.y, events: $gameMap.events().length, tileset: $gameMap.tilesetId(), msgBusy: $gameMessage.isBusy(), interp: $gameMap._interpreter.isRunning() };
    log('TELEPORT', JSON.stringify(timings.teleport));
    // profile the still town map (no screenshot inside the window): PMZ_PROF=all -> GL natives per frame, PMZ_CPUPROF2=1 -> JS self time
    { const q0 = JSON.parse(JSON.stringify(prof)), g0 = frames.length, cp2 = proc.env.PMZ_CPUPROF2 === '1' ? await cpuProfStart() : null;
      await sleep(3000);
      const nf = frames.length - g0; const d = Object.entries(prof).map(([k, v]) => [k, v.n - (q0[k] ? q0[k].n : 0), v.ms - (q0[k] ? q0[k].ms : 0)]).filter(e => e[1]).sort((x, y) => y[2] - x[2]).slice(0, 16);
      if (d.length) log('MAP2_NATIVE per frame (' + nf + ' frames): total ' + (d.reduce((t, e) => t + e[2], 0) / nf).toFixed(1) + 'ms; ' + d.map(e => e[0] + ' ' + (e[1] / nf).toFixed(1) + '/' + (e[2] / nf).toFixed(2) + 'ms').join(', '));
      if (cp2) await cpuProfStop(cp2); }
    const tS = nowMs(); await sleep(1500); await takeShotTo(SHOT4); await sleep(2500);
    timings.mapPlayStats = frameStats(tS + 1000, nowMs());
    await measure('map2', { scene: SceneManager._scene.constructor.name });
    const px = $gamePlayer.x, tW = nowMs(), w0 = JSON.parse(JSON.stringify(prof)), wf0 = frames.length, cp3 = proc.env.PMZ_CPUPROF3 === '1' ? await cpuProfStart() : null;
    Input._currentState.right = true; await sleep(4000); Input._currentState.right = false;
    { const nf = frames.length - wf0; const d = Object.entries(prof).map(([k, v]) => [k, v.n - (w0[k] ? w0[k].n : 0), v.ms - (w0[k] ? w0[k].ms : 0)]).filter(e => e[1]).sort((x, y) => y[2] - x[2]).slice(0, 16);
      if (d.length) log('WALK_NATIVE per frame (' + nf + ' frames): total ' + (d.reduce((t, e) => t + e[2], 0) / nf).toFixed(1) + 'ms; ' + d.map(e => e[0] + ' ' + (e[1] / nf).toFixed(1) + '/' + (e[2] / nf).toFixed(2) + 'ms').join(', '));
      if (cp3) await cpuProfStop(cp3); }
    await sleep(200);
    timings.walkStats = frameStats(tW + 200, nowMs() - 200); timings.walk = { dx: $gamePlayer.x - px, x: $gamePlayer.x, y: $gamePlayer.y };
    await sleep(800); await takeShotTo(SHOT5);
  }
  // advance the opening event (press OK) until the interpreter is idle, then measure the real map
  if (proc.env.MAPADV === '1') {
    const tAdv = nowMs(); let idleSince = 0, presses = 0;
    for (;;) {
      Input._currentState.ok = true; await sleep(100); Input._currentState.ok = false; presses++; await sleep(120);
      if ($gameMessage.isChoice() && presses % 4 === 0) { const w = SceneManager._scene._messageWindow._choiceListWindow; if (presses % 25 === 0) log('CHOICE_STATE', JSON.stringify({ active: w.active, open: w.isOpen(), idx: w.index(), items: w.maxItems(), okEnabled: w.isOkEnabled(), okTrig: w.isOkTriggered && w.isOkTriggered(), choices: $gameMessage.choices() })); { w.select(w.maxItems() - 1); w.processOk(); } }
      const idle = !$gameMessage.isBusy() && !$gameMap._interpreter.isRunning() && !SceneManager.isSceneChanging() && SceneManager._scene instanceof Scene_Map;
      if (idle) { if (!idleSince) idleSince = nowMs(); if (nowMs() - idleSince > 1500) break; } else idleSince = 0;
      if (nowMs() - tAdv > 55000) { log('MAP_ADV timeout'); break; }
    }
    timings.mapAdv = { ms: +(nowMs() - tAdv).toFixed(0), presses, info: info() }; log('MAP_ADV', JSON.stringify(timings.mapAdv));
    await sleep(2000);
    const tP = nowMs(); await sleep(1500); await takeShotTo(SHOT4); await sleep(2500);
    timings.mapPlayStats = frameStats(tP + 1000, nowMs());
    await measure('map2', { scene: SceneManager._scene.constructor.name });
  }
}


// PMZ_PROFLOG=1 (play mode, e.g. under the autotest): every ~10 s an 8 s window -> log line with scene, fps, JS/native split and the top natives per frame
// (needs PMZ_PROF=all); PMZ_CPUPROF=1 adds a JS CPU profile of the windows that fall into Scene_Battle.
async function profLoop() {
  const snap = () => JSON.parse(JSON.stringify(prof));
  for (;;) {
    await sleep(2000);
    const sc = sceneName(), q0 = snap(), g0 = frames.length, t0 = nowMs();
    const cp = proc.env.PMZ_CPUPROF === '1' && sc === 'Scene_Battle' ? await cpuProfStart() : null;
    let tp = null, origDT = null;   // PMZ_TEXTPROF=1: who calls Bitmap.drawText (battle windows)
    if (proc.env.PMZ_TEXTPROF === '1' && sc === 'Scene_Battle') {
      tp = { n: 0, by: {} }; origDT = Bitmap.prototype.drawText;
      Bitmap.prototype.drawText = function (text) {
        tp.n++; const st = (new Error().stack || '').split('\n').slice(2, 6).map(l => l.trim().replace(/^at /, '').replace(/\(?file:\/\/\/game\//, '(').replace(/js\/plugins\//, '')).join(' < ');
        const e = tp.by[st] || (tp.by[st] = { n: 0, ex: String(text).slice(0, 20) + '|' + this.width + 'x' + this.height }); e.n++; return origDT.apply(this, arguments);
      };
    }
    await sleep(8000);
    if (tp) { Bitmap.prototype.drawText = origDT; log('TEXTPROF drawText calls ' + tp.n + ' in 8 s\n' + Object.entries(tp.by).sort((a, b) => b[1].n - a[1].n).slice(0, 8).map(e => '  ' + e[1].n + ' "' + e[1].ex + '" ' + e[0]).join('\n')); }
    const nf = frames.length - g0, st = frameStats(t0, nowMs());
    const d = Object.entries(prof).map(([k, v]) => [k, v.n - (q0[k] ? q0[k].n : 0), v.ms - (q0[k] ? q0[k].ms : 0)]).filter(e => e[1]).sort((x, y) => y[2] - x[2]).slice(0, 10);
    log('PROFWIN scene=' + sc + '->' + sceneName() + ' ' + (st ? 'fps ' + st.fps + ' avg ' + st.avgMs + 'ms js ' + st.jsAvgMs + 'ms swap ' + st.swapAvgMs + 'ms p95 ' + st.p95 + ' max ' + st.maxMs : 'no frames') + ' | natives/frame ' + (d.reduce((t, e) => t + e[2], 0) / Math.max(1, nf)).toFixed(1) + 'ms: ' + d.map(e => e[0] + ' ' + (e[1] / Math.max(1, nf)).toFixed(1) + '/' + (e[2] / Math.max(1, nf)).toFixed(2)).join(', '));
    if (cp) await cpuProfStop(cp);
  }
}

// guard (PMZ_GUARD=1): watches the boot. Booted = the scene after Scene_Boot exists; a GL error (read once, they stick until read) or a timeout fails it.
let _bench = null;
function _readProcStatusMB(key) {
  try {
    const s = fs.readFileSync('/proc/self/status', 'utf8');
    const m = s.match(new RegExp('^' + key + ':\\s*(\\d+)\\s*kB', 'm'));
    return m ? +(Number(m[1]) / 1024).toFixed(2) : null;
  } catch (_) { return null; }
}
function _emitBenchMetrics() {
  if (!_bench || _bench.emitted) return;
  _bench.emitted = true;
  const dts = _bench.dts.slice().sort((a, b) => a - b);
  let avgFps = 0, p01Fps = 0, minFps = 0;
  if (dts.length) {
    const sum = dts.reduce((a, b) => a + b, 0);
    avgFps = +(1000 / (sum / dts.length)).toFixed(2);
    const p99Dt = dts[Math.min(dts.length - 1, Math.floor(dts.length * 0.99))];
    const maxDt = dts[dts.length - 1];
    p01Fps = +(1000 / Math.max(0.1, p99Dt)).toFixed(2);
    minFps = +(1000 / Math.max(0.1, maxDt)).toFixed(2);
  }
  const vmHwm = _readProcStatusMB('VmHWM');
  const vmRss = _readProcStatusMB('VmRSS');
  const vmSwap = _readProcStatusMB('VmSwap');
  const rssSteadyMB = vmRss !== null ? vmRss : +(proc.memoryUsage().rss / 1048576).toFixed(2);
  const rssPeakMB = vmHwm !== null ? vmHwm : (_bench.rssPeakMB !== null ? _bench.rssPeakMB : rssSteadyMB);
  const swapPeakMB = _bench.swapPeakMB !== null ? _bench.swapPeakMB : vmSwap;
  const payload = {
    engine: MV ? 'mv' : 'mz',
    bootMs: _bench.bootMs,
    avgFps,
    p01Fps,
    minFps,
    sampleFrames: dts.length,
    rssPeakMB,
    rssSteadyMB,
    swapPeakMB,
    jsErrors: otherErrors.length,
  };
  console.log('[PMZ-BENCH] ' + JSON.stringify(payload));
}
function _startBenchMetrics() {
  if (proc.env.POCKETMZ_BENCH_METRICS !== '1') return;
  _bench = { bootMs: null, warmAt: 0, lastIdx: frames.length, dts: [], rssPeakMB: null, swapPeakMB: null, emitted: false };
  const tStart = nowMs();
  const autoQuitMs = Number(proc.env.POCKETMZ_BENCH_AUTOQUIT_MS || 0);
  const iv = setInterval(() => {
    if (!_bench || _bench.emitted) return clearInterval(iv);
    const sc = typeof SceneManager !== 'undefined' && SceneManager._scene && SceneManager._scene.constructor && SceneManager._scene.constructor.name;
    const now = nowMs();
    if (_bench.bootMs === null && sc && sc !== 'Scene_Boot') {
      _bench.bootMs = Math.round(proc.uptime() * 1000);
      _bench.warmAt = now + 3000;
      _bench.lastIdx = frames.length;
    }
    const rss = _readProcStatusMB('VmRSS');
    if (rss !== null && (_bench.rssPeakMB === null || rss > _bench.rssPeakMB)) _bench.rssPeakMB = rss;
    const sw = _readProcStatusMB('VmSwap');
    if (sw !== null && (_bench.swapPeakMB === null || sw > _bench.swapPeakMB)) _bench.swapPeakMB = sw;
    if (_bench.warmAt && now >= _bench.warmAt) {
      for (let i = Math.max(1, _bench.lastIdx); i < frames.length; i++) {
        const dt = frames[i].t - frames[i - 1].t;
        if (dt > 0 && dt < 2000) _bench.dts.push(dt);
      }
      _bench.lastIdx = frames.length;
    }
    if (autoQuitMs > 0 && (now - tStart) >= autoQuitMs) {
      clearInterval(iv);
      _emitBenchMetrics();
      finish(0);
    }
  }, 500);
}
function guardBoot() {
  const t0 = Date.now(), timer = setInterval(() => {
    if (guardFailed) return clearInterval(timer);
    const sc = typeof SceneManager !== 'undefined' && SceneManager._scene && SceneManager._scene.constructor.name;
    if (sc && sc !== 'Scene_Boot') {
      clearInterval(timer);
      const errs = []; let e, n = 0; while ((e = pmz.getError()) && n++ < 8) errs.push('0x' + e.toString(16));
      if (errs.length) return guardFail('GL error at boot: ' + errs.join(','));
      guardBooted = true; log('GUARD boot ok: scene ' + sc + ' after ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
      if (proc.env.PMZ_GUARD_FORCE) guardFail('forced: ' + proc.env.PMZ_GUARD_FORCE);
    } else if (Date.now() - t0 > GUARD_BOOT_SEC * 1000) { clearInterval(timer); guardFail('no scene after Scene_Boot within ' + GUARD_BOOT_SEC + ' s (scene ' + sc + ')'); }
  }, 200);
}
// play mode: the engine runs by itself (Scene_Boot -> title ...); we only wait for the first scene so errors show up in the log
async function playDrive() {
  if (GUARD) guardBoot();
  _startBenchMetrics();
  await until(() => typeof SceneManager !== 'undefined' && SceneManager._scene, 120000, 'first scene');
  log('PLAY: first scene ' + SceneManager._scene.constructor.name + ', saves in ' + SAVE_DIR + '; quit with ' + (HANDHELD_HOTKEYS ? 'F2+Start' : 'Select+Start'));
  if (proc.env.PMZ_PROFLOG === '1') profLoop().catch(e => log('profLoop failed', e && e.stack));
  if (proc.env.PMZ_PLAYSELFTEST === '1') {   // self-ending check of the play-mode quit path (needs SAVE_DIR: never the real save dir)
    if (!proc.env.SAVE_DIR) { log('PLAYSELFTEST needs SAVE_DIR'); return finish(2); }
    setTimeout(() => { log('PLAYSELFTEST watchdog'); finish(9); }, 60000);
    await until(sceneActive(Scene_Title), 60000, 'Scene_Title'); await sleep(1500);
    ConfigManager.save(); handleInput({ type: 'buttondown', button: 'back' }); handleInput({ type: 'buttondown', button: 'start' });   // save in flight + Select+Start
    log('PLAYSELFTEST: Select+Start injected, pendingSaves ' + pendingSaves);
  }
}

// ---------- scripted tests (MODE=test) ----------
const T = { fails: 0 };
function check(name, ok, detail) { if (!ok) T.fails++; log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? ' ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : '')); return ok; }
const sceneName = () => SceneManager._scene && SceneManager._scene.constructor.name;
const mapReady = id => () => SceneManager._scene instanceof Scene_Map && SceneManager._scene.isActive() && !SceneManager.isSceneChanging() && $gameMap.mapId() === id && ImageManager.isReady() && !$gamePlayer.isTransferring();

// SAVETEST=1: (a) load the newest alpha save of the (copied) SAVE_DIR, (b) save to a new slot, compare formats, load it back
async function saveTestStage() {
  const dir = StorageManager.fileDirectoryPath();
  check('save dir is the test dir', dir === SAVE_DIR && dir !== path.join(GAME, 'save') + '/', dir);
  const files = fs.readdirSync(dir).sort(); log('SAVETEST files: ' + files.join(', '));
  const raw = {}; for (const f of files) raw[f] = fs.readFileSync(dir + f, 'utf8');
  DataManager.loadGlobalInfo(); await until(() => DataManager._globalInfo, 5000, 'global info');
  const gi = DataManager._globalInfo; log('SAVETEST globalInfo: ' + JSON.stringify(gi.map(x => x && { title: x.title, chars: x.characters && x.characters.length, playtime: x.playtime, ts: x.timestamp })));
  const alphaIds = gi.map((x, i) => x && i > 0 ? i : 0).filter(i => i && StorageManager.exists('file' + i));
  let loadedSlot = 0;
  if (!alphaIds.length) log('SAVETEST: no alpha saves in the test dir, part (a) skipped');
  else {
    const id = loadedSlot = DataManager.latestSavefileId(); log('SAVETEST newest slot ' + id);
    const alphaJson = JSON.parse(await StorageManager.zipToJson(raw['file' + id + '.rmmzsave']));
    await DataManager.loadGame(id);
    const info = { map: $gameMap.mapId(), x: $gamePlayer.x, y: $gamePlayer.y, gold: $gameParty.gold(), members: $gameParty.members().map(a => a.name() + ' L' + a.level), playtime: $gameSystem.playtimeText() };
    log('SAVETEST loaded ' + JSON.stringify(info));
    check('loaded map id matches the save file', $gameMap.mapId() === alphaJson.map._mapId, { fileMap: alphaJson.map._mapId });
    check('party has members', $gameParty.members().length > 0);
    check('gold matches the save file', $gameParty.gold() === alphaJson.party._gold, { fileGold: alphaJson.party._gold });
    log('SAVETEST versionId save ' + $gameSystem.versionId() + ' data ' + $dataSystem.versionId);
    { // pure round trip: save straight after the load (no scene change) and compare the sizes per key with the file we loaded
      await DataManager.saveGame(6); while (pendingSaves > 0) await sleep(20);
      const j6 = JSON.parse(await StorageManager.zipToJson(fs.readFileSync(dir + 'file6.rmmzsave', 'utf8')));
      const same = Object.keys(alphaJson).every(k => JSON.stringify(alphaJson[k]) === JSON.stringify(j6[k]));
      const diff = Object.keys(alphaJson).filter(k => JSON.stringify(alphaJson[k]) !== JSON.stringify(j6[k]));
      check('load -> save round trip reproduces the alpha save content', same || diff.every(k => ['system', 'screen', 'player'].includes(k)), { differing: diff.map(k => k + ' ' + JSON.stringify(alphaJson[k]).length + '/' + JSON.stringify(j6[k]).length) });
    }
    if ($gameSystem.versionId() !== $dataSystem.versionId) { $gamePlayer.reserveTransfer($gameMap.mapId(), $gamePlayer.x, $gamePlayer.y); $gamePlayer.requestMapReload(); }
    SceneManager.goto(Scene_Map);
    await until(() => SceneManager._scene instanceof Scene_Map && SceneManager._scene.isActive() && !SceneManager.isSceneChanging() && ImageManager.isReady() && !$gamePlayer.isTransferring(), 40000, 'Scene_Map after load');
    await sleep(2500); await takeShotTo('/opt/beta/shots/save-loaded.png');
    const sh = shotInfos['/opt/beta/shots/save-loaded.png'];
    check('map shown after load', sh.nonBlackPct > 20, sh);
  }
  // (b) save into a fresh slot of the test dir
  if (!$gameParty || !$gameParty.members) { log('SAVETEST: no game loaded, starting a new game for part (b)'); DataManager.setupNewGame(); }
  const SLOT = 7, before = { map: $gameMap.mapId ? $gameMap.mapId() : 0, gold: $gameParty.gold(), members: $gameParty.members().map(a => a.actorId()) };
  if (typeof $gameSystem.onBeforeSave === 'function') $gameSystem.onBeforeSave();
  await DataManager.saveGame(SLOT);
  { const t0 = Date.now(); while (pendingSaves > 0 && Date.now() - t0 < 3000) await sleep(20); check('save finished, global info write flushed (pendingSaves -> 0)', pendingSaves === 0, { waitedMs: Date.now() - t0 }); }
  const nf = dir + 'file' + SLOT + '.rmmzsave'; check('new save file exists', fs.existsSync(nf));
  const nraw = fs.readFileSync(nf, 'utf8'), njson = JSON.parse(await StorageManager.zipToJson(nraw));
  const ref = loadedSlot ? 'file' + loadedSlot + '.rmmzsave' : files.filter(f => /^file\d+\.rmmzsave$/.test(f))[0];
  if (ref) {
    const rjson = JSON.parse(await StorageManager.zipToJson(raw[ref]));
    const rk = Object.keys(rjson).sort().join(','), nk = Object.keys(njson).sort().join(',');
    check('top-level keys equal alpha (' + ref + ')', rk === nk, nk);
    const tm = k => Object.keys(rjson[k] || {}).sort().join(',') === Object.keys(njson[k] || {}).sort().join(',');
    check('system/party/map/player sub-keys equal', ['system', 'party', 'map', 'player', 'screen', 'timer', 'switches', 'variables'].filter(k => k in rjson).every(k => typeof rjson[k] === typeof njson[k]) && tm('party') && tm('player'));
    const zh = t => [...t.slice(0, 2)].map(c => c.charCodeAt(0).toString(16)).join(' ');   // zlib header bytes of the pako 'to: string' output
    check('same container (zlib header, utf8 text file)', zh(raw[ref]) === zh(nraw) && fs.statSync(nf).size > nraw.length, { alphaHeader: zh(raw[ref]), newHeader: zh(nraw), alphaChars: raw[ref].length, newChars: nraw.length });
    const sz = o => Object.fromEntries(Object.keys(o).map(k => [k, JSON.stringify(o[k]).length]));
    log('SAVETEST json bytes per key alpha ' + JSON.stringify(sz(rjson)) + ' new ' + JSON.stringify(sz(njson)));
  } else log('SAVETEST: no alpha file to compare the format with');
  // load it back
  await DataManager.loadGame(SLOT);
  check('reload of the new slot', $gameParty.gold() === before.gold && JSON.stringify($gameParty.members().map(a => a.actorId())) === JSON.stringify(before.members), { gold: $gameParty.gold() });
  const gi2 = await StorageManager.loadObject('global'); check('global info lists the new slot', !!gi2[SLOT], gi2[SLOT] && gi2[SLOT].title);
  log('SAVETEST done, fails ' + T.fails);
}

// INPUTTEST=1: scripted SDL-equivalent events through handleInput(): walk, dead zone, F2 swallow, menu open/close
async function inputTestStage() {
  const press = (b, ms) => { handleInput({ type: 'buttondown', button: b }); return sleep(ms || 120).then(() => handleInput({ type: 'buttonup', button: b })); };
  DataManager.setupNewGame(); SceneManager.goto(Scene_Map);
  await until(() => SceneManager._scene instanceof Scene_Map && SceneManager._scene.isActive() && $gamePlayer && $gameMap.mapId() > 0, 30000, 'Scene_Map');
  $gameMap.events().forEach(e => e.erase()); $gameMessage.clear(); $gameMap._interpreter.clear(); $gamePlayer.reserveTransfer(11, 10, 10, 2, 0);
  await sleep(500); await until(mapReady(11), 40000, 'map 11');
  if (!$gameMap.isPassable($gamePlayer.x, $gamePlayer.y, 2)) {
    let best = null; for (let y = 0; y < $gameMap.height(); y++) for (let x = 0; x < $gameMap.width(); x++) if ($gameMap.isPassable(x, y, 2) && $gameMap.isPassable(x, y, 6) && $gameMap.isPassable(x + 1, y, 6) && $gameMap.isPassable(x + 2, y, 6) && $gameMap.isPassable(x, y, 4)) { const d = Math.abs(x - $gameMap.width() / 2) + Math.abs(y - $gameMap.height() / 2); if (!best || d < best.d) best = { x, y, d }; }
    if (best) $gamePlayer.locate(best.x, best.y);
  }
  await sleep(2000);
  log('INPUTTEST map ' + $gameMap.mapId() + ' at ' + $gamePlayer.x + ',' + $gamePlayer.y + ' map: ' + JSON.stringify(inputMap));
  // 1. dpad right moves the player
  let x0 = $gamePlayer.x; handleInput({ type: 'buttondown', button: 'dpright' }); await sleep(900); handleInput({ type: 'buttonup', button: 'dpright' }); await sleep(500);
  check('dpad right moves the player right', $gamePlayer.x > x0, { from: x0, to: $gamePlayer.x });
  // 2. stick left moves it back; a small deflection (dead zone) does not
  let x1 = $gamePlayer.x; handleInput({ type: 'axis', axis: 'leftx', value: 6000 }); await sleep(600); handleInput({ type: 'axis', axis: 'leftx', value: 0 }); await sleep(300);
  check('stick inside the dead zone does not move', $gamePlayer.x === x1 && !Input.isPressed('right'), { x: $gamePlayer.x });
  handleInput({ type: 'axis', axis: 'leftx', value: -30000 }); await sleep(250); const heldLeft = Input.isPressed('left'); await sleep(650); handleInput({ type: 'axis', axis: 'leftx', value: 0 }); await sleep(500);
  check('stick left moves the player left', $gamePlayer.x < x1 && heldLeft && !Input.isPressed('left'), { from: x1, to: $gamePlayer.x });
  // 3. dpad + stick share a key: releasing one keeps it down
  handleInput({ type: 'buttondown', button: 'dpup' }); handleInput({ type: 'axis', axis: 'lefty', value: -30000 }); handleInput({ type: 'buttonup', button: 'dpup' }); await sleep(100);
  const upStill = Input.isPressed('up'); handleInput({ type: 'axis', axis: 'lefty', value: 0 }); await sleep(100);
  check('shared key stays down until the last source is released', upStill && !Input.isPressed('up'));
  await sleep(600);
  // 4. Select+Start does not quit in test mode
  handleInput({ type: 'buttondown', button: 'back' }); await sleep(100);
  handleInput({ type: 'buttondown', button: 'start' }); await sleep(100); handleInput({ type: 'buttonup', button: 'start' });
  handleInput({ type: 'buttonup', button: 'back' }); await sleep(100);
  check('Select+Start does not quit in test mode', sceneName() === 'Scene_Map');
  // 5. B (esc) opens the menu, B closes it; Start does too; keyboard Escape works
  const menuCycle = async (open, close, label) => {
    await until(() => SceneManager._scene instanceof Scene_Map && SceneManager._scene.isActive() && !SceneManager.isSceneChanging(), 10000, 'map before ' + label);
    if (label === 'pad B (esc)') { log('DIAG isMenuCalled=' + String(Scene_Map.prototype.isMenuCalled).replace(/\s+/g, ' ').slice(0, 300) + ' | updateCallMenu=' + String(Scene_Map.prototype.updateCallMenu).replace(/\s+/g, ' ').slice(0, 500) + ' | isMenuEnabled=' + String(Scene_Map.prototype.isMenuEnabled).replace(/\s+/g, ' ').slice(0, 200) + ' | canMove=' + String(Game_Player.prototype.canMove).replace(/\s+/g, ' ').slice(0, 300)); }
    const dg = () => ({ esc: Input.isPressed('escape'), trig: Input.isTriggered('menu'), mcalled: SceneManager._scene.isMenuCalled(), canMove: $gamePlayer.canMove(), ev: $gameMap.isEventRunning(), fol: $gamePlayer.areFollowersGathering(), route: $gamePlayer.isMoveRouteForcing(), tr: $gamePlayer.isTransferring() });
    // this game's menu key starts a common event (CommonEventOpen); stock games push Scene_Menu
    await open(); log('DIAG after open ' + JSON.stringify(dg())); const t0 = Date.now(); let ok = false; while (Date.now() - t0 < 6000) { if (SceneManager._scene instanceof Scene_Menu ? SceneManager._scene.isActive() && ImageManager.isReady() : $gameMap.isEventRunning() && SceneManager._scene instanceof Scene_Map) { ok = true; break; } await sleep(100); }
    check(label + ': menu opened', ok, ok ? sceneName() : { scene: sceneName(), msg: $gameMessage.isBusy(), interp: $gameMap._interpreter.isRunning(), menuEnabled: $gameSystem.isMenuEnabled(), menuCalled: SceneManager._scene.isMenuCalled && SceneManager._scene.isMenuCalled(), esc: Input.isPressed('escape'), disabled: SceneManager._scene.isMenuEnabled && SceneManager._scene.isMenuEnabled(), moving: $gamePlayer.isMoving(), canMove: $gamePlayer.canMove() }); if (!ok) return;
    log('MENU kind ' + sceneName() + ' ev=' + $gameMap.isEventRunning() + ' msg=' + $gameMessage.isBusy() + ' choice=' + $gameMessage.isChoice()); await sleep(1200); await close(); const t1 = Date.now(); let back = false; while (Date.now() - t1 < 6000) { if (SceneManager._scene instanceof Scene_Map && SceneManager._scene.isActive() && !SceneManager.isSceneChanging() && !$gameMap.isEventRunning() && !$gameMessage.isBusy()) { back = true; break; } await sleep(100); }
    check(label + ': back on the map', back, sceneName());
    await sleep(400);
  };
  await menuCycle(() => press('b', 150), () => press('b', 150), 'pad B (esc)');
  await menuCycle(() => press('start', 150), () => press('start', 150), 'pad Start (esc)');
  const kb = (sym, ms) => { handleInput({ type: 'keydown', keycode: sym, repeat: 0 }); return sleep(ms || 150).then(() => handleInput({ type: 'keyup', keycode: sym, repeat: 0 })); };
  await menuCycle(() => kb(27, 150), () => kb(27, 150), 'keyboard Escape');
  // stock Scene_Menu (the game's own menu is a common event): opened by code, closed by pad B (cancel)
  SceneManager.push(Scene_Menu); await until(() => SceneManager._scene instanceof Scene_Menu && SceneManager._scene.isActive() && ImageManager.isReady(), 10000, 'Scene_Menu'); await sleep(700);
  await press('b', 150); { const t1 = Date.now(); let back = false; while (Date.now() - t1 < 6000) { if (SceneManager._scene instanceof Scene_Map && SceneManager._scene.isActive() && !SceneManager.isSceneChanging()) { back = true; break; } await sleep(100); } check('stock Scene_Menu closes with pad B', back, sceneName()); }
  await sleep(600);
  x0 = $gamePlayer.x; await kb(0x4000004F, 700); await sleep(500);   // SDLK_RIGHT
  check('keyboard arrow right moves the player', $gamePlayer.x > x0, { from: x0, to: $gamePlayer.x });
  check('no keys left held', [...keySources.values()].every(s => s.size === 0));
  log('INPUTTEST done, fails ' + T.fails + ' stats ' + JSON.stringify(inputStats));
}

// AUDIOTEST=1 (needs PMZ_AUDIO_DUMP for the sample checks): title BGM audible, SE on cursor move, seamless forced loop compared sample by
// sample with the decoded PCM, fade-out, BGM change (fade out + new BGM) without clicks, mixer cost
async function audioTestStage() {
  const R = wa.rate, st0 = () => wa.stats(true);
  const cap = (f, n) => pmz.auCaptureRead(Math.max(0, f), n);
  log('AUDIOTEST device ' + JSON.stringify(wa.info));
  check('audio device open and callbacks running', wa.hasDevice && wa.stats(false).callbacks > 0, wa.stats(false));
  // 1. title BGM
  await until(() => wa.playingCount() > 0, 20000, 'title BGM playing (decoded)');
  st0(); await sleep(2500); let st = wa.stats(false);
  check('title BGM is audible (non-silent RMS at the mixer)', st.rms > 0.005, { rms: +st.rms.toFixed(4), peak: +st.peak.toFixed(3), bgm: AudioManager._currentBgm && AudioManager._currentBgm.name });
  // 2. SE on cursor move
  st0(); AudioManager.stopBgm(); await sleep(300); st0();
  for (let i = 0; i < 3; i++) { SoundManager.playCursor(); await sleep(450); }
  st = wa.stats(false);
  check('SE (cursor) is audible', st.peak > 0.01, { peak: +st.peak.toFixed(3), rms: +st.rms.toFixed(4), active: wa.playingCount() });
  // 3. forced loop through the engine's WebAudio: loop 1.0 s .. 2.3 s of the file
  const name = proc.env.AUDIOTEST_BGM || 'Battle2';
  const buf = AudioManager.createBuffer('bgm/', name);
  await until(() => buf.isReady() && buf._isLoaded, 20000, 'bgm decoded');
  const ab = buf._buffers[0], sr = ab.sampleRate, ch0 = ab.getChannelData(0), ch1 = ab.numberOfChannels > 1 ? ab.getChannelData(1) : ch0;
  buf._loopStartTime = 1.0; buf._loopLengthTime = 1.3; buf.volume = 1;
  await sleep(300);
  const ls = Math.round(1.0 * sr), le = Math.round(2.3 * sr), step = sr / R;
  const capBefore = wa.stats(false).capFrames;
  buf.play(true, 0);
  const startF = Math.round(buf._startTime * R), master = WebAudio._masterVolume;
  log('AUDIOTEST loop: file ' + name + ' sr ' + sr + ' out rate ' + R + ' start frame ' + startF + ' master ' + master + ' loopStartTime ' + buf._loopStartTime + ' len ' + buf._loopLengthTime);
  await sleep(5500);
  const N = Math.round(5.0 * R), out = cap(startF, N);
  const expected = (i0 => { const e = new Float32Array(N * 2); let pos = 0; const get = (c, i) => (c ? ch1 : ch0)[i];
    for (let i = 0; i < N; i++) { if (pos >= le) { const ll = le - ls; pos -= ll * Math.floor((pos - ls) / ll); } const ip = Math.floor(pos), fr = pos - ip; let i1 = ip + 1; if (i1 >= le) i1 = ls + (i1 - le);
      for (let c = 0; c < 2; c++) e[2 * i + c] = fr === 0 ? get(c, ip) : get(c, ip) + (get(c, i1) - get(c, ip)) * fr; pos += step; }
    return e; })();
  let num = 0, den = 0; for (let i = 0; i < out.length; i++) { num += out[i] * expected[i]; den += expected[i] * expected[i]; }
  const scale = num / den; let maxErr = 0, zr = 0, maxZr = 0; for (let i = 0; i < N; i++) { for (let c = 0; c < 2; c++) maxErr = Math.max(maxErr, Math.abs(out[2 * i + c] - scale * expected[2 * i + c])); if (out[2 * i] === 0 && out[2 * i + 1] === 0) { if (++zr > maxZr) maxZr = zr; } else zr = 0; }
  const loops = Math.floor((N - 0) / ((le - ls) / step));
  check('forced loop is sample exact over ' + loops + ' loop points (fit scale ' + scale.toFixed(4) + ' = BGM vol x master)', maxErr < 1e-5 && Math.abs(scale - master) < 0.02, { maxErr, scale, master });
  check('no run of zero samples at the loop points', maxZr < 32, { maxZr });
  // 4. fade out (engine fadeOut: setValueAtTime + linearRamp), exact envelope check
  const ct = WebAudio._currentTime(), i0 = Math.round(ct * R), fd = 1.5;
  buf.fadeOut(fd); await sleep(2000);
  const NF = Math.round(fd * R) + 2000, outF = cap(i0, NF);
  // expected continues the same loop: position at frame i0 is (i0 - startF)
  let maxDev = 0, maxJump = 0, srcJump = 0;
  { let pos = (i0 - startF) * step; const ll = le - ls; if (pos >= le) pos -= ll * Math.floor((pos - ls) / ll);
    let prev = 0, prevE = 0;
    for (let i = 0; i < NF; i++) { if (pos >= le) pos -= ll * Math.floor((pos - ls) / ll); const ip = Math.floor(pos), fr = pos - ip; let i1 = ip + 1; if (i1 >= le) i1 = ls + (i1 - le);
      const e = (ch0[ip] + (ch0[i1] - ch0[ip]) * fr) * scale * Math.max(0, 1 - i / (fd * R)); maxDev = Math.max(maxDev, Math.abs(outF[2 * i] - e));
      if (i) { maxJump = Math.max(maxJump, Math.abs(outF[2 * i] - prev)); srcJump = Math.max(srcJump, Math.abs(e - prevE)); } prev = outF[2 * i]; prevE = e; pos += step; } }
  const tail = outF.subarray(2 * Math.round(fd * R) + 200); let tailMax = 0; for (const v of tail) tailMax = Math.max(tailMax, Math.abs(v));
  check('fade-out follows the exact linear ramp (no clicks), silent afterwards', maxDev < 1e-4 && tailMax < 1e-6, { maxDev, maxJump: +maxJump.toFixed(4), expectedMaxJump: +srcJump.toFixed(4), tailMax });
  buf.stop();
  // 5. BGM change like a map transfer: fadeOutBgm(1) then playBgm of another file
  AudioManager.playBgm({ name, volume: 90, pitch: 100, pan: 0 }); await sleep(2500);
  const c5 = WebAudio._currentTime(); AudioManager.fadeOutBgm(1); await sleep(300);
  AudioManager.playBgm({ name: proc.env.AUDIOTEST_BGM2 || 'Dungeon6', volume: 90, pitch: 100, pan: 0 }); await sleep(3500);
  const w5 = cap(Math.round(c5 * R), Math.round(4.0 * R)); let pk = 0, mj = 0; for (let i = 0; i < w5.length; i++) { pk = Math.max(pk, Math.abs(w5[i])); if (i > 1) mj = Math.max(mj, Math.abs(w5[i] - w5[i - 2])); }
  check('BGM change (fade out + new BGM): audible, no step larger than 0.5 of peak', pk > 0.05 && mj < 0.5 * pk + 0.05, { peak: +pk.toFixed(3), maxSampleJump: +mj.toFixed(3), now: AudioManager._currentBgm && AudioManager._currentBgm.name });
  AudioManager.stopAll();
  const sf = wa.stats(false);
  log('AUDIOTEST mixer ' + JSON.stringify({ callbacks: sf.callbacks, avgUs: +sf.avgUs.toFixed(0), maxUs: +sf.maxUs.toFixed(0), blockUs: +sf.blockUs.toFixed(0), over50pct: sf.over50pct, buffers: sf.buffers, bufferMB: +(sf.bufferBytes / 1048576).toFixed(1) }));
  log('AUDIOTEST done, fails ' + T.fails);
}

function finish(code) {
  if (finish.done) return; finish.done = true;
  try { if (globalThis.localStorage && globalThis.localStorage.flush) globalThis.localStorage.flush(); } catch (_) {}
  try { if (globalThis.Worker && globalThis.Worker.terminateAll) globalThis.Worker.terminateAll(); } catch (_) {}
  try { if (typeof c2d !== 'undefined' && c2d && typeof c2d.cleanupTmpFonts === 'function') c2d.cleanupTmpFonts(); } catch (_) {}
  if (_spk) { const ss = _spk.summary(); if (ss) console.log('SPIKE_SUMMARY ' + JSON.stringify(ss)); }
  if (_bench && !_bench.emitted) _emitBenchMetrics();
  if (PLAY) { console.log('play mode ended, code ' + code + ', input ' + JSON.stringify(inputStats) + ', otherErrors ' + otherErrors.length + (otherErrors.length ? '\n  ' + otherErrors.slice(0, 5).map(x => String(x).split('\n').slice(0, 2).join(' | ').slice(0, 300)).join('\n  ') : '')); try { pmz.shutdown(); } catch (e) {} proc.exit(code); }
  const f = (v, d) => (typeof v === 'number' ? v.toFixed(d === undefined ? 1 : d) : String(v));
  let out = 'pmzrun result (MB unless noted) - plain Node ' + proc.version + ', real PIXI ' + (typeof PIXI !== 'undefined' ? PIXI.VERSION : '?') + ' on pmzrt WebGL1 (' + (glInfo && glInfo.glRenderer) + ', ' + (glInfo && glInfo.glVersion) + ')\n';
  out += 'exit code ' + code + (code ? ' (scene=' + (typeof SceneManager !== 'undefined' && SceneManager._scene && SceneManager._scene.constructor.name) + ')' : '') + '\n';
  out += 'timings (s since process start): ' + JSON.stringify(Object.assign({}, timings, { windowInitMs: undefined, titleStats: undefined, rssRawAtTitle: undefined }), (k, v) => typeof v === 'number' ? +v.toFixed(2) : v) + '; window init ' + f(timings.windowInitMs, 0) + ' ms\n';
  out += 'title frame stats: ' + JSON.stringify(timings.titleStats) + '\n';
  const rr = timings.rssRawAtTitle, m = results.title;
  if (rr) out += 'RSS at title before gc: VmRSS ' + f(rr.VmRSS) + ' RssAnon ' + f(rr.RssAnon) + ' RssFile ' + f(rr.RssFile) + ' VmSwap ' + f(rr.VmSwap) + ' Pss_Anon ' + f(rr.Pss_Anon) + '\n';
  if (m) out += 'RSS at title after gc:  VmRSS ' + f(m.VmRSS) + ' RssAnon ' + f(m.RssAnon) + ' RssFile ' + f(m.RssFile) + ' heapUsed ' + f(m.heapUsed) + ' external ' + f(m.external) + ' arrayBuffers ' + f(m.arrayBuffers) + ' decoded images live ' + f(m.imageMB) + ' (' + m.imageN + ') canvases ' + f(m.canvasMB) + ' (' + m.canvasN + ')\n';
  out += 'options frame stats: ' + JSON.stringify(timings.optionsStats) + '\n';
  out += 'map open ms ' + timings.mapOpenMs + ' info ' + JSON.stringify(timings.mapInfoOpen) + ' -> ' + JSON.stringify(timings.mapInfo) + '\n' + 'map frame stats: ' + JSON.stringify(timings.mapStats) + '\n';
  const mm = results.map; if (mm) out += 'RSS at map after gc: VmRSS ' + f(mm.VmRSS) + ' RssAnon ' + f(mm.RssAnon) + ' RssFile ' + f(mm.RssFile) + ' heapUsed ' + f(mm.heapUsed) + ' canvases ' + f(mm.canvasMB) + ' (' + mm.canvasN + ') images ' + f(mm.imageMB) + '\n';
  out += 'map after advance: ' + JSON.stringify(timings.mapAdv) + '\n' + 'map play frame stats: ' + JSON.stringify(timings.mapPlayStats) + '\n';
  const m2 = results.map2; if (m2) out += 'RSS at map2 after gc: VmRSS ' + f(m2.VmRSS) + ' RssAnon ' + f(m2.RssAnon) + ' canvases ' + f(m2.canvasMB) + ' (' + m2.canvasN + ')\n';
  out += 'teleport: ' + JSON.stringify(timings.teleport) + '\nwalk: ' + JSON.stringify(timings.walk) + ' ' + JSON.stringify(timings.walkStats) + '\n';
  out += 'bench: ' + JSON.stringify(timings.bench) + '\n';
  if (wa) out += 'audio: ' + JSON.stringify(wa.info) + ' stats ' + JSON.stringify(wa.stats(false)) + '\n';
  const mo = results.options; if (mo) out += 'RSS at options after gc: VmRSS ' + f(mo.VmRSS) + ' RssAnon ' + f(mo.RssAnon) + ' RssFile ' + f(mo.RssFile) + ' canvases live ' + f(mo.canvasMB) + ' (' + mo.canvasN + ')\n';
  out += 'screenshots: ' + JSON.stringify(shotInfos) + '\n';
  if (Object.keys(prof).length) out += 'native profile (n, ms): ' + Object.entries(prof).filter(e => e[1].n).sort((a, b) => b[1].ms - a[1].ms).slice(0, 14).map(e => e[0] + ' ' + e[1].n + '/' + e[1].ms.toFixed(0)).join(', ') + '\n';
  out += 'GL stubs/unsupported hit (' + (mainGL ? mainGL.stubs.size : 0) + '): ' + (mainGL ? [...mainGL.stubs].join('; ') : '') + '\n';
  out += 'GL errors (debug=' + GLDEBUG + (glDebugStats ? ', ' + glDebugStats.calls + ' calls checked' : '') + ', ' + glMessages.length + '):\n' + glMessages.map(x => '  ' + x.slice(0, 300)).join('\n') + '\n';
  out += 'compat (' + Object.keys(compatSeen).length + '): ' + Object.keys(compatSeen).join(' | ') + '\n';
  out += 'warnings (' + warnings.length + '): ' + warnings.map(x => x.slice(0, 200)).join(' | ') + '\n';
  out += 'failed plugins (' + failedPlugins.length + '):\n' + failedPlugins.map(x => '  ' + x).join('\n') + '\n';
  out += 'other errors (' + otherErrors.length + ', first 15):\n' + otherErrors.slice(0, 15).map(x => '  ' + String(x).split('\n').slice(0, 3).join(' | ').slice(0, 300)).join('\n') + '\n';
  const muEnd = proc.memoryUsage();
  const csStats = (typeof c2d !== 'undefined' && c2d.getImageSurfaceStats) ? c2d.getImageSurfaceStats() : { bytes: 0 };
  const tracePayload = {
    seed: AT_SEED || null,
    engine: MV ? 'MV' : 'MZ',
    plugins: loadedPlugins,
    failed: failedPlugins,
    titleScene: results.title && results.title.scene || null,
    optionsScene: results.options && results.options.scene || null,
    mapOpen: timings.mapInfoOpen || null,
    mapEnd: timings.mapInfo || null,
  };
  const traceHash = crypto.createHash('sha256').update(JSON.stringify(tracePayload)).digest('hex').slice(0, 16);
  const ciSummary = {
    exitCode: code,
    seed: AT_SEED || null,
    engine: MV ? 'MV' : 'MZ',
    glRenderer: glInfo ? glInfo.glRenderer : null,
    plugins: loadedPlugins.length,
    failed: failedPlugins.length,
    glStubs: mainGL ? mainGL.stubs.size : 0,
    rtStubs: runtimeStubs.size,
    glErrors: glMessages.length,
    otherErrors: otherErrors.length,
    externalMB: +(muEnd.external / 1048576).toFixed(2),
    glMemMB: mainGL ? +(mainGL._glMemBytes / 1048576).toFixed(2) : 0,
    csCacheMB: +(csStats.bytes / 1048576).toFixed(2),
    mapId: timings.mapInfo ? timings.mapInfo.mapId : null,
    scene: (typeof SceneManager !== 'undefined' && SceneManager._scene && SceneManager._scene.constructor) ? SceneManager._scene.constructor.name : null,
    traceHash,
  };
  out += 'CI_SUMMARY ' + JSON.stringify(ciSummary) + '\n';
  console.log('\n' + out);
  try { fs.writeFileSync(OUT, out); } catch (e) { console.log('cannot write ' + OUT + ': ' + e.message); }
  try { pmz.shutdown(); } catch (e) {}
  proc.exit(code);
}
const MAXSEC = parseFloat(proc.env.MAXSEC) || 55;
if (!PLAY) setTimeout(() => { log('WATCHDOG: no result within ' + MAXSEC + ' s'); finish(9); }, MAXSEC * 1000);
