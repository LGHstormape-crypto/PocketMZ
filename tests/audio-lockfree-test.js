'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const rtDir = process.env.PMZ_RT_DIR || path.resolve(__dirname, '../beta/pmzrt');
  const pmz = require(path.join(rtDir, 'pmzrt.node'));
  const oggFile = process.argv[2] || '';
  const tmpWav = path.join(os.tmpdir(), 'pmz-lf-audio-' + process.pid + '.wav');

  try {
    const info = pmz.auInit(1.0, tmpWav, 44100, 512);
    assert.ok(info && info.ok, 'auInit ok: ' + JSON.stringify(info));
    const R = info.rate;

    // 1. SPSC burst stress test with PCM buffer
    const len = Math.round(0.2 * R);
    const pcm = new Float32Array(len);
    for (let i = 0; i < len; i++) pcm[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / R);
    const bufId = pmz.auBufCreate(1, len, R);
    pmz.auBufWrite(bufId, 0, pcm, 0);

    const master = pmz.auNode(0);
    pmz.auConnect(master, 0);
    pmz.auParam(master, 0, 0, 1.0, 0, 0);

    pmz.auStats(1);
    const srcs = [];
    const now0 = pmz.auTime();
    for (let i = 0; i < 40; i++) {
      const g = pmz.auNode(0);
      const p = pmz.auNode(1);
      const s = pmz.auNode(2);
      pmz.auConnect(p, master);
      pmz.auConnect(g, p);
      pmz.auConnect(s, g);
      pmz.auPan(p, (i % 3) - 1, 0, 1);
      pmz.auParam(g, 0, 0, 0.02, 0, 0);
      pmz.auParam(g, 0, 1, 0.05, now0 + 0.1, 0);
      pmz.auParam(s, 1, 0, 1.0, 0, 0);
      assert.strictEqual(pmz.auStart(s, bufId, now0 + 0.02, 0, 0.15, 0, 0, 0), true);
      pmz.auStop(s, now0 + 0.14);
      srcs.push(s, g, p);
    }

    await sleep(350);
    const st1 = pmz.auStats(0);
    assert.strictEqual(st1.lockless, 1);
    assert.ok(st1.spscPushed >= 300, 'spscPushed >= 300: ' + st1.spscPushed);
    assert.ok(st1.spscDrained >= st1.spscPushed, 'spscDrained >= spscPushed: ' + JSON.stringify(st1));
    assert.strictEqual(st1.over50pct, 0, 'no over50pct in SPSC burst: ' + JSON.stringify(st1));
    assert.ok(st1.rms > 0.01, 'non-zero mixed RMS: ' + st1.rms);

    const ended = pmz.auEnded();
    assert.ok(Array.isArray(ended) && ended.length > 0, 'auEnded delivered');
    for (const id of srcs) pmz.auFree(id);
    pmz.auBufFree(bufId);
    await sleep(60);

    // 2. Streaming Ogg Vorbis async prefetcher + loop-seam accuracy test
    if (oggFile && fs.existsSync(oggFile)) {
      let raw = fs.readFileSync(oggFile);
      const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length);
      const dec = await pmz.auDecode(ab);
      assert.ok(dec.length > dec.sampleRate * 8, 'expected >8s streaming Ogg');

      const stPre = pmz.auStats(1);
      assert.ok(stPre.streamBuffers >= 1, 'streaming Ogg buffer created');

      const ch = dec.numberOfChannels;
      const sr = dec.sampleRate;
      const refL = pmz.auBufRead(dec.id, 0, 0, dec.length);
      const refR = pmz.auBufRead(dec.id, ch > 1 ? 1 : 0, 0, dec.length);

      const sm = pmz.auNode(0);
      const ss = pmz.auNode(2);
      pmz.auConnect(sm, 0);
      pmz.auConnect(ss, sm);
      pmz.auParam(sm, 0, 0, 1.0, 0, 0);

      const ls = Math.round(0.5 * sr);
      const le = Math.round(1.8 * sr);
      const tStart = pmz.auTime() + 0.15;
      const startF = Math.round(tStart * R);
      assert.strictEqual(pmz.auStart(ss, dec.id, tStart, 0, -1, 1, ls / sr, le / sr), true);

      await sleep(2400);
      const stStr = pmz.auStats(0);
      assert.ok(stStr.streamAsyncFills >= 1, 'expected async stream fills >= 1: ' + JSON.stringify(stStr));
      assert.strictEqual(stStr.streamSyncFallbacks, 0, 'expected 0 sync fallbacks: ' + JSON.stringify(stStr));
      assert.strictEqual(stStr.over50pct, 0, 'expected 0 over50pct during streaming: ' + JSON.stringify(stStr));

      const cap = pmz.auCaptureRead(startF, Math.round(2.0 * R));
      const N = cap.length / 2;
      const step = sr / R;
      let pos = 0, maxErr = 0;
      for (let i = 0; i < N; i++) {
        if (pos >= le) { const ll = le - ls; pos -= ll * Math.floor((pos - ls) / ll); }
        const ip = Math.floor(pos), fr = pos - ip;
        let i1 = ip + 1; if (i1 >= le) i1 = ls + (i1 - le);
        const eL = fr === 0 ? refL[ip] : refL[ip] + (refL[i1] - refL[ip]) * fr;
        const eR = fr === 0 ? refR[ip] : refR[ip] + (refR[i1] - refR[ip]) * fr;
        const err = Math.max(Math.abs(cap[2 * i] - eL), Math.abs(cap[2 * i + 1] - eR));
        if (err > maxErr) maxErr = err;
        pos += step;
      }
      assert.ok(maxErr < 1e-4, 'loop-seam streaming sample accuracy maxErr=' + maxErr);
      pmz.auStop(ss, 0);
      pmz.auFree(ss);
      pmz.auFree(sm);
      pmz.auBufFree(dec.id);
      console.log('[test-audio-lockfree] Ogg streaming OK maxErr=' + maxErr.toExponential(2), JSON.stringify({
        asyncFills: stStr.streamAsyncFills,
        syncFallbacks: stStr.streamSyncFallbacks,
        avgUs: stStr.avgUs,
        maxUs: stStr.maxUs,
        over50pct: stStr.over50pct,
      }));
    }

    pmz.auClose();
    console.log('[test-audio-lockfree] OK');
  } finally {
    try { fs.unlinkSync(tmpWav); } catch (_) {}
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
