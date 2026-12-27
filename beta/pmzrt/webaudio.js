'use strict';
// webaudio.js - WebAudio subset on top of the pmzrt audio mixer (pmzrt_audio.c). Thin objects: every node, buffer and parameter is an id in C.
// Implemented: AudioContext (currentTime on the sample clock, destination, decodeAudioData for Ogg Vorbis, createBuffer, createGain,
//   createPanner (setPosition, equalpower), createBufferSource (buffer, loop, loopStart, loopEnd, playbackRate, start(when, offset, duration),
//   stop, onended)), AudioParam (value, setValueAtTime, linear/exponential ramps, setTargetAtTime, cancelScheduledValues), AudioBuffer
//   (duration, length, sampleRate, getChannelData (a COPY), copyToChannel, copyFromChannel).
// Stubbed (pass-through or no-op): createBiquadFilter, createAnalyser, createDynamicsCompressor, createStereoPanner, createChannelSplitter/Merger,
//   createDelay, createConvolver, createWaveShaper, createMediaElementSource, createOscillator (silent), listener, resume/suspend/close.
// Buffers keep the file's own sample rate (not resampled to the context rate); the mixer resamples while mixing.
module.exports.create = function ({ pmz, log, warn, volume, dump, env }) {
  const info = pmz.auInit(volume, dump || '', +(env.PMZ_AUDIO_RATE || 44100), +(env.PMZ_AUDIO_BUF || 1024));
  const hasDevice = !!(info && info.ok);
  log('AUDIO ' + JSON.stringify(info));
  if (!hasDevice) warn('audio: no output device (' + (info && info.error) + '), running silent');
  const rate = hasDevice ? info.rate : 44100;
  let silentT0 = Date.now();
  const nodeReg = new FinalizationRegistry(id => { try { pmz.auFree(id); } catch (e) {} });
  const bufReg = new FinalizationRegistry(id => { try { pmz.auBufFree(id); } catch (e) {} });
  const playing = new Map();   // source nodes that are started and not ended (kept alive: the graph does not hold JS references)
  const now = () => hasDevice ? pmz.auTime() : (Date.now() - silentT0) / 1000;

  const AU_NEV = 32;
  class AudioParam {
    constructor(node, which, v) {
      this._n = node; this._w = which; this._v = v; this._ev = [];
      this.defaultValue = v; this.minValue = -3.4e38; this.maxValue = 3.4e38;
    }
    _evalAt(t) {
      const ev = this._ev;
      if (!ev.length) return this._v;
      let i = -1;
      for (let k = 0; k < ev.length; k++) { if (ev[k].t <= t) i = k; else break; }
      if (i + 1 < ev.length) {
        const e = ev[i + 1];
        if (e.type === 1 || e.type === 2) {
          let t0 = e.t0, v0 = e.v0;
          if (i >= 0) {
            const prev = ev[i];
            if (prev.type === 3) {
              const rt = (e.t0 >= prev.t && e.t0 < e.t) ? e.t0 : prev.t;
              t0 = rt;
              v0 = prev.tc > 0 ? prev.v + (prev.v0 - prev.v) * Math.exp(-(rt - prev.t) / prev.tc) : prev.v;
            } else {
              t0 = prev.t;
              v0 = prev.v;
            }
          }
          const span = e.t - t0;
          if (span <= 0) return e.v;
          let f = (t - t0) / span;
          if (f < 0) f = 0;
          if (f > 1) f = 1;
          if (e.type === 1) return v0 + (e.v - v0) * f;
          if (v0 > 0 && e.v > 0) return v0 * Math.pow(e.v / v0, f);
          return v0 + (e.v - v0) * f;
        }
      }
      if (i < 0) return this._v;
      const e = ev[i];
      if (e.type === 3) return e.tc > 0 ? e.v + (e.v0 - e.v) * Math.exp(-(t - e.t) / e.tc) : e.v;
      return e.v;
    }
    _prune(t) {
      const ev = this._ev;
      while (ev.length > 1 && ev[1].t <= t) ev.shift();
      if (ev.length === 1 && ev[0].t <= t) {
        const e = ev[0];
        if (e.type !== 3) { this._v = e.v; ev.length = 0; }
        else if (e.tc <= 0 || t - e.t > 12 * e.tc) { this._v = e.v; ev.length = 0; }
      }
    }
    _insertEv(e) {
      const ev = this._ev;
      if (ev.length >= AU_NEV) ev.shift();
      let k = ev.length;
      while (k > 0 && ev[k - 1].t > e.t) k--;
      ev.splice(k, 0, e);
    }
    _scheduleOp(op, v, t, tc) {
      const cur = now();
      this._prune(cur);
      const e = { t, v, t0: 0, v0: 0, tc, type: op };
      if (op !== 0) {
        const ev = this._ev;
        if (ev.length > 0) {
          const l = ev[ev.length - 1];
          if (l.type === 3) { e.t0 = cur; e.v0 = this._evalAt(cur); }
          else { e.t0 = l.t; e.v0 = l.v; }
        } else {
          e.t0 = cur; e.v0 = this._v;
        }
        if (op === 3) { e.t0 = t; e.v0 = this._evalAt(t); }
      }
      this._insertEv(e);
    }
    get value() {
      const cur = now();
      this._prune(cur);
      return this._evalAt(cur);
    }
    set value(x) {
      this._v = +x;
      this._ev.length = 0;
      pmz.auParam(this._n._id, this._w, 5, +x, 0, 0);
    }
    setValueAtTime(v, t) {
      this._scheduleOp(0, +v, +t, 0);
      pmz.auParam(this._n._id, this._w, 0, +v, +t, 0);
      return this;
    }
    linearRampToValueAtTime(v, t) {
      this._scheduleOp(1, +v, +t, 0);
      pmz.auParam(this._n._id, this._w, 1, +v, +t, 0);
      return this;
    }
    exponentialRampToValueAtTime(v, t) {
      this._scheduleOp(2, +v, +t, 0);
      pmz.auParam(this._n._id, this._w, 2, +v, +t, 0);
      return this;
    }
    setTargetAtTime(v, t, tc) {
      this._scheduleOp(3, +v, +t, +tc);
      pmz.auParam(this._n._id, this._w, 3, +v, +t, +tc);
      return this;
    }
    setValueCurveAtTime(curve, t, d) {
      if (!curve || !curve.length) return this;
      const v = +curve[curve.length - 1];
      const endT = +t + +d;
      this._scheduleOp(0, v, endT, 0);
      pmz.auParam(this._n._id, this._w, 0, v, endT, 0);
      return this;
    }
    cancelScheduledValues(t) {
      const ct = +t;
      const cur = now();
      const hold = this._evalAt(ct);
      let k = 0;
      while (k < this._ev.length && this._ev[k].t < ct) k++;
      this._ev.length = k;
      if (!this._ev.length || this._ev[this._ev.length - 1].t <= cur) {
        this._ev.length = 0;
        this._v = hold;
      }
      pmz.auParam(this._n._id, this._w, 4, 0, ct, 0);
      return this;
    }
    cancelAndHoldAtTime(t) {
      const ct = +t;
      const cur = now();
      const hold = this._evalAt(ct);
      let k = 0;
      while (k < this._ev.length && this._ev[k].t < ct) k++;
      let holdType = 0, holdT0 = ct, holdV0 = hold;
      if (k < this._ev.length && (this._ev[k].type === 1 || this._ev[k].type === 2)) {
        holdType = this._ev[k].type;
        holdT0 = this._ev[k].t0;
        holdV0 = this._ev[k].v0;
      }
      this._ev.length = k;
      if (holdType === 0 && (!this._ev.length || this._ev[this._ev.length - 1].t <= cur)) {
        this._ev.length = 0;
        this._v = hold;
      }
      this._insertEv({ type: holdType, t: ct, v: hold, t0: holdT0, v0: holdV0, tc: 0 });
      pmz.auParam(this._n._id, this._w, 6, 0, ct, 0);
      return this;
    }
  }
  class AudioNode {
    constructor(ctx, type) {
      this.context = ctx; this._id = pmz.auNode(type); this._dests = new Set();
      nodeReg.register(this, this._id);
      this.numberOfInputs = 1; this.numberOfOutputs = 1; this.channelCount = 2; this.channelCountMode = 'max'; this.channelInterpretation = 'speakers';
    }
    connect(dest) {
      if (dest instanceof AudioParam || !dest || dest._id === undefined) return dest;
      pmz.auConnect(this._id, dest._id); this._dests.add(dest); return dest;   // strong reference: a playing chain stays alive
    }
    disconnect(dest) { if (dest && dest._id !== undefined) { pmz.auDisconnect(this._id, dest._id); this._dests.delete(dest); } else { pmz.auDisconnect(this._id, -1); this._dests.clear(); } }
    addEventListener() {} removeEventListener() {}
  }
  class GainNode extends AudioNode { constructor(ctx) { super(ctx, 0); this.gain = new AudioParam(this, 0, 1); } }
  class PannerNode extends AudioNode {
    constructor(ctx) {
      super(ctx, 1);
      this.panningModel = 'equalpower'; this.distanceModel = 'inverse'; this.refDistance = 1; this.maxDistance = 10000; this.rolloffFactor = 1;
      this.coneInnerAngle = 360; this.coneOuterAngle = 360; this.coneOuterGain = 0; this._pos = [0, 0, 1];
      pmz.auPan(this._id, 0, 0, 1);
    }
    setPosition(x, y, z) { this._pos = [x, y, z]; pmz.auPan(this._id, +x, +y, +z); }
    setOrientation() {} setVelocity() {}
  }
  class AudioBufferSourceNode extends AudioNode {
    constructor(ctx, o) {
      super(ctx, 2);
      this.buffer = null; this._loop = false; this._ls = 0; this._le = 0; this._started = false; this.onended = null;
      this._endTimer = null; this._endedFired = false;
      this.playbackRate = new AudioParam(this, 1, 1); this.detune = new AudioParam(this, 0, 0);
    }
    get loop() { return this._loop; } set loop(v) { this._loop = !!v; this._relink(); }
    get loopStart() { return this._ls; } set loopStart(v) { this._ls = +v || 0; this._relink(); }
    get loopEnd() { return this._le; } set loopEnd(v) { this._le = +v || 0; this._relink(); }
    _relink() { if (this._started && hasDevice) pmz.auSrcLoop(this._id, this._loop ? 1 : 0, this._ls, this._le); }
    _clearEndTimer() {
      if (this._endTimer) { clearTimeout(this._endTimer); this._endTimer = null; }
    }
    _finishNode() {
      this._clearEndTimer();
      playing.delete(this._id);
      if (this._endedFired) return;
      this._endedFired = true;
      if (typeof this.onended === 'function') {
        try { this.onended({ type: 'ended', target: this }); } catch (e) { warn('onended: ' + (e && e.message)); }
      }
    }
    start(when, offset, duration) {
      if (this._started) throw new Error('InvalidStateError: start called more than once');
      if (!this.buffer) { this._started = true; return; }   // RPG Maker MV _onTouchStart unlocks audio with an empty buffer
      if (!hasDevice) {
        this._started = true;
        playing.set(this._id, this);
        if (!this._loop) {
          const w = Math.max(0, (+when || 0) - now());
          const off = Math.max(0, +offset || 0);
          const bufDur = Math.max(0, (this.buffer.duration || 0) - off);
          const playDur = duration === undefined ? bufDur : Math.max(0, Math.min(bufDur, +duration));
          const rateVal = Math.max(0.01, Math.abs(this.playbackRate.value || 1));
          const delayMs = Math.max(0, Math.round((w + playDur / rateVal) * 1000));
          this._clearEndTimer();
          const t = setTimeout(() => { this._endTimer = null; this._finishNode(); }, delayMs);
          if (t.unref) t.unref();
          this._endTimer = t;
        }
        return;
      }
      const ok = pmz.auStart(this._id, this.buffer._id, +when || 0, +offset || 0, duration === undefined ? -1 : +duration, this._loop ? 1 : 0, this._ls, this._le);
      if (!ok) return;
      this._started = true; playing.set(this._id, this);
    }
    stop(when) {
      if (!this._started) throw new Error('InvalidStateError: stop before start');
      const w = +when || 0;
      if (!hasDevice) {
        this._clearEndTimer();
        const delayMs = Math.max(0, Math.round((w - now()) * 1000));
        const t = setTimeout(() => { this._endTimer = null; this._finishNode(); }, delayMs);
        if (t.unref) t.unref();
        this._endTimer = t;
        return;
      }
      pmz.auStop(this._id, w);
      const delayMs = Math.max(0, Math.round((w - now()) * 1000)) + 120;
      this._clearEndTimer();
      const t = setTimeout(() => {
        this._endTimer = null;
        if (!playing.has(this._id)) return;
        try { pmz.auStop(this._id, 0); } catch (_) {}
        this._finishNode();
      }, delayMs);
      if (t.unref) t.unref();
      this._endTimer = t;
    }
  }
  class AudioBuffer {
    constructor(o) {
      if (o && o._native) { this._id = o.id; this.sampleRate = o.sampleRate; this.length = o.length; this.numberOfChannels = o.numberOfChannels; }
      else { const n = Math.max(1, o.length | 0), ch = o.numberOfChannels || 1, sr = o.sampleRate || rate; this._id = pmz.auBufCreate(ch, n, sr); this.sampleRate = sr; this.length = n; this.numberOfChannels = Math.min(ch, 2); }
      this.duration = this.length / this.sampleRate;
      bufReg.register(this, this._id);
    }
    getChannelData(ch) { return pmz.auBufRead(this._id, ch | 0, 0, this.length); }   // a copy: writes to it do not reach the mixer
    copyFromChannel(dst, ch, start) { const a = pmz.auBufRead(this._id, ch | 0, start | 0, dst.length); dst.set(a.subarray(0, Math.min(a.length, dst.length))); }
    copyToChannel(src, ch, start) { pmz.auBufWrite(this._id, ch | 0, src, start | 0); }
  }
  class StubNode extends GainNode {   // pass-through node with the common stub properties
    constructor(ctx) { super(ctx); this.frequency = new AudioParam(this, 0, 350); this.Q = new AudioParam(this, 0, 1); this.type = 'lowpass'; this.fftSize = 2048; this.frequencyBinCount = 1024; this.pan = new AudioParam(this, 0, 0); this.threshold = new AudioParam(this, 0, -24); }
    getByteFrequencyData(a) { a.fill(0); } getByteTimeDomainData(a) { a.fill(128); } getFloatFrequencyData(a) { a.fill(-100); } getFloatTimeDomainData(a) { a.fill(0); }
  }
  class AudioContext {
    constructor(opts) {
      this.sampleRate = rate; this.state = 'running'; this.destination = { _id: 0, context: this, numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, maxChannelCount: 2, connect() {}, disconnect() {} };   // node 0 in C
      this.listener = { setPosition() {}, setOrientation() {}, positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 } };
      this.baseLatency = hasDevice ? info.frames / rate : 0; this.outputLatency = this.baseLatency; this.onstatechange = null;
    }
    get currentTime() { return now(); }
    createGain() { return new GainNode(this); }
    createPanner() { return new PannerNode(this); }
    createBufferSource() { return new AudioBufferSourceNode(this); }
    createBuffer(ch, len, sr) { return new AudioBuffer({ numberOfChannels: ch, length: len, sampleRate: sr }); }
    decodeAudioData(data, ok, fail) {
      const p = pmz.auDecode(data).then(r => new AudioBuffer(Object.assign(r, { _native: true })));
      p.then(b => { if (ok) ok(b); }, e => { let m = ''; try { const u = new Uint8Array(data.buffer || data, data.byteOffset || 0, 12); m = Buffer.from(u).toString('latin1').replace(/[^ -~]/g, '.'); } catch (x) {} warn('audio decode failed (' + (e && e.message) + '), header "' + m + '" (Ogg Vorbis only; m4a/wav/mp3 unsupported)'); if (fail) fail(e); });
      return p;
    }
    resume() { return Promise.resolve(); } suspend() { return Promise.resolve(); } close() { return Promise.resolve(); }
    createBiquadFilter() { return new StubNode(this); } createAnalyser() { return new StubNode(this); } createDynamicsCompressor() { return new StubNode(this); }
    createStereoPanner() { return new StubNode(this); } createDelay() { return new StubNode(this); } createConvolver() { return new StubNode(this); } createWaveShaper() { return new StubNode(this); }
    createChannelSplitter() { return new StubNode(this); } createChannelMerger() { return new StubNode(this); }
    createMediaElementSource() { return new StubNode(this); } createOscillator() { const n = new StubNode(this); n.start = n.stop = () => {}; return n; }
    addEventListener() {} removeEventListener() {}
  }
  // per frame: sources that finished fire onended
  function pump() {
    const ended = pmz.auEnded();
    if (!ended) return;
    for (const id of ended) {
      const n = playing.get(id); if (!n) continue;
      n._finishNode();
    }
  }
  return { AudioContext, AudioBuffer, AudioParam, GainNode, PannerNode, AudioBufferSourceNode, pump, info, hasDevice, rate, stats: r => pmz.auStats(r ? 1 : 0), playingCount: () => playing.size };
};
