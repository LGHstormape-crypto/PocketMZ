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
