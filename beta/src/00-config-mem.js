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
