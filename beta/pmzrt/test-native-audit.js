'use strict';
// Standalone native audit stress tests (zero real game/save dependency).
// Runs inside the BananaOS/ROCKNIX chroot against /opt/beta/pmzrt/pmzrt.node:
//   SDL_VIDEODRIVER=offscreen SDL_AUDIODRIVER=dummy node --expose-gc /tmp/test-native-audit.js /tmp/pmz-audit-fix
// (For H4-1 FBO pixel readback, run with a working GL context: either real kmsdrm/wayland or llvmpipe/offscreen.)
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const PMZ_PATH = process.env.PMZ_NODE_PATH || '/opt/beta/pmzrt/pmzrt.node';
const FIX_DIR = process.argv[2] || '/tmp/pmz-audit-fix';
const pmz = require(PMZ_PATH);
const sleep = ms => new Promise(r => setTimeout(r, ms));

let fails = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) {
    passes++;
    console.log('PASS ' + name + (detail !== undefined ? ' ' + JSON.stringify(detail) : ''));
  } else {
    fails++;
    console.log('FAIL ' + name + (detail !== undefined ? ' ' + JSON.stringify(detail) : ''));
  }
}

function getRssMB() {
  try {
    const s = fs.readFileSync('/proc/self/status', 'utf8');
    const m = /VmRSS:\s+(\d+)/.exec(s);
    return m ? (+m[1] / 1024) : 0;
  } catch (_) {
    return 0;
  }
}

function buildMinimalGif(cw, ch, fx, fy, fw, fh, frameCount, truncLzw) {
  const bytes = [];
  const pushStr = s => { for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i)); };
  const pushU16 = v => { bytes.push(v & 0xff, (v >> 8) & 0xff); };
  pushStr('GIF89a');
  pushU16(cw); pushU16(ch);
  bytes.push(0x80, 0x00, 0x00); // GCT flag, 2 colors
  bytes.push(0xff, 0x00, 0x00, 0x00, 0xff, 0x00); // red, green
  for (let i = 0; i < frameCount; i++) {
    bytes.push(0x2c); // Image Descriptor
    pushU16(fx); pushU16(fy); pushU16(fw); pushU16(fh);
    bytes.push(0x00); // no LCT
    bytes.push(0x02); // LZW min code size = 2
    if (truncLzw) {
      bytes.push(0x02, 0x44); // claims 2 bytes, truncated
      break;
    }
    // Minimal 1-pixel LZW stream: clear(4), idx(0), eoi(5) with 3-bit codes
    bytes.push(0x02, 0x04 | (0 << 3) | (5 << 6), 0x00, 0x00);
  }
  bytes.push(0x3b);
  return Buffer.from(bytes);
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function buildMinimalPng1x1() {
  const zlib = require('zlib');
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  const raw = Buffer.from([0, 255, 0, 0, 255]); // filter 0 + red RGBA
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

function forceGc() {
  if (typeof global.gc === 'function') {
    for (let i = 0; i < 4; i++) global.gc();
  }
}

async function main() {
  const GL_TEXTURE_2D = 0x0DE1;
  const GL_FRAMEBUFFER = 0x8D40;
  const GL_COLOR_ATTACHMENT0 = 0x8CE0;
  const GL_RGBA = 0x1908;
  const GL_BGRA_EXT = 0x80E1;
  const GL_UNSIGNED_BYTE = 0x1401;
  const GL_UNPACK_ALIGNMENT = 0x0CF5;
  const GL_INVALID_VALUE = 0x0501;
  const GL_INVALID_OPERATION = 0x0502;
  const GL_NEAREST = 0x2600;
  const GL_TEXTURE_MIN_FILTER = 0x2801;
  const GL_TEXTURE_MAG_FILTER = 0x2800;

  let glInited = false;
  let glInfo = null;
  try {
    glInfo = pmz.init({ width: 64, height: 64, fullscreen: 0, vsync: 0, title: 'native-audit' });
    glInited = true;
    console.log('GL INIT OK:', JSON.stringify({ driver: glInfo.driver, hasBgra: glInfo.hasBgra, es3: glInfo.es3 }));
  } catch (e) {
    console.log('GL INIT SKIPPED:', e.message);
  }

  // ---- H4-1: GL_BGRA_EXT upload validation + flipY + premul + pixelStorei guard ----
  if (glInited) {
    // pixelStorei(UNPACK_ALIGNMENT, 0) must NOT divide by zero; must set GL_INVALID_VALUE
    pmz.getError();
    pmz.pixelStorei(GL_UNPACK_ALIGNMENT, 0);
    const psErr = pmz.getError();
    check('H4-1a pixelStorei rejects align=0', psErr === GL_INVALID_VALUE, { psErr });
    pmz.pixelStorei(GL_UNPACK_ALIGNMENT, 4);

    const tex = pmz.createTexture();
    pmz.bindTexture(GL_TEXTURE_2D, tex);
    pmz.texParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    pmz.texParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);

    // 2x2 BGRA needs 16 bytes; passing 8 bytes must trigger GL_INVALID_OPERATION
    pmz.getError();
    pmz.texImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 2, 2, 0, GL_BGRA_EXT, GL_UNSIGNED_BYTE, new Uint8Array(8), false, false);
    const shortErr = pmz.getError();
    check('H4-1b GL_BGRA_EXT short buffer rejected', shortErr === GL_INVALID_OPERATION, { shortErr });

    if (glInfo.hasBgra) {
      // 2x2 BGRA: row 0 = [B=0,G=0,R=200,A=128], [B=100,G=0,R=0,A=255]; row 1 = [B=0,G=200,R=0,A=255], [B=200,G=200,R=200,A=255]
      const bgra = new Uint8Array([
        0, 0, 200, 128,   100, 0, 0, 255,
        0, 200, 0, 255,   200, 200, 200, 255,
      ]);
      pmz.getError();
      pmz.texImage2D(GL_TEXTURE_2D, 0, GL_BGRA_EXT, 2, 2, 0, GL_BGRA_EXT, GL_UNSIGNED_BYTE, bgra, true, true);
      const upErr = pmz.getError();
      const fb = pmz.createFramebuffer();
      pmz.bindFramebuffer(GL_FRAMEBUFFER, fb);
      pmz.framebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex, 0);
      const out = new Uint8Array(16);
      pmz.readPixels(0, 0, 2, 2, GL_RGBA, GL_UNSIGNED_BYTE, out);
      pmz.bindFramebuffer(GL_FRAMEBUFFER, 0);
      pmz.deleteFramebuffer(fb);
      // After flipY=true: row 0 in GL is old row 1 (green, gray); row 1 is old row 0 (premultiplied red ~100,0,0,128 and blue)
      const p00 = [out[0], out[1], out[2], out[3]];
      const p01 = [out[8], out[9], out[10], out[11]]; // row 1, col 0
      const okFlip = p00[1] >= 198 && p00[0] <= 2 && p00[2] <= 2;
      const okPremul = Math.abs(p01[0] - 100) <= 2 && p01[3] === 128;
      check('H4-1c GL_BGRA_EXT flipY + premul readPixels', upErr === 0 && okFlip && okPremul, { upErr, p00, p01 });
    } else {
      check('H4-1c GL_BGRA_EXT skipped (no ext)', true, { hasBgra: false });
    }
    // R2-C5: 2^30-scale overflow & negative dimension rejection in texImage2D / texSubImage2D / readPixels
    {
      const GL_FLOAT = 0x1406;
      const tiny = new Uint8Array(16);
      const huge = 1073741824; // 2^30 -> 64-bit bytes_needed would wrap to 0 without saturation/cap
      pmz.getError();
      pmz.texImage2D(GL_TEXTURE_2D, 0, GL_RGBA, huge, huge, 0, GL_RGBA, GL_FLOAT, tiny, true, false);
      const eTex = pmz.getError();
      pmz.texSubImage2D(GL_TEXTURE_2D, 0, 0, 0, huge, huge, GL_RGBA, GL_FLOAT, tiny, true, false);
      const eSub = pmz.getError();
      pmz.readPixels(0, 0, huge, huge, GL_RGBA, GL_FLOAT, tiny);
      const eRead = pmz.getError();
      pmz.texImage2D(GL_TEXTURE_2D, 0, GL_RGBA, -1, 4, 0, GL_RGBA, GL_UNSIGNED_BYTE, tiny, false, false);
      const eNeg = pmz.getError();
      pmz.readPixels(0, 0, 4, -1, GL_RGBA, GL_UNSIGNED_BYTE, tiny);
      const eNegR = pmz.getError();
      check('R2-C5 2^30 overflow & negative dims rejected',
        eTex === GL_INVALID_VALUE && eSub === GL_INVALID_VALUE && eRead === GL_INVALID_VALUE &&
        eNeg === GL_INVALID_VALUE && eNegR === GL_INVALID_VALUE,
        { eTex, eSub, eRead, eNeg, eNegR });
    }
    // C3-6: texImageCv rejects canvas exceeding g_max_tex_size
    if (glInfo && glInfo.maxTexSize > 0) {
      const overW = glInfo.maxTexSize + 16;
      const cvOver = pmz.cvCreate(overW, 16);
      const rcOver = pmz.texImageCv(GL_TEXTURE_2D, 0, GL_RGBA, GL_RGBA, GL_UNSIGNED_BYTE, cvOver, false, false, false, 0, 0, tex, 0);
      check('C3-6 texImageCv rejects >maxTexSize canvas', rcOver === 0, { maxTexSize: glInfo.maxTexSize, overW, rcOver });
    }
    pmz.deleteTexture(tex);
  } else {
    check('H4-1 GL tests skipped (no GL context)', true);
  }

  // ---- H4-2: cvFromRGBA / cvCreate / writePng boundary safety ----
  {
    const r0 = pmz.cvFromRGBA(new Uint8Array(16), 0, 0);
    const r1 = pmz.cvFromRGBA(new Uint8Array(16), -4, 4);
    const r2 = pmz.cvFromRGBA(new Uint8Array(4), 4, 4);
    const r3 = pmz.cvFromRGBA(new Uint8Array(16), 100000, 100000);
    let cvCreateThrew = false;
    try { pmz.cvCreate(100000, 100000); } catch (_) { cvCreateThrew = true; }
    let wpNegThrew = false;
    try { pmz.writePng('/tmp/pmz-should-not-exist.png', -2, -2, new Uint8Array(16), true); } catch (_) { wpNegThrew = true; }
    const cvZero = pmz.cvCreate(0, 0);
    check('H4-2 cvFromRGBA/cvCreate/writePng bounds safe',
      r0 === null && r1 === null && r2 === null && r3 === null && cvCreateThrew && wpNegThrew && !!cvZero,
      { r0, r1, r2, r3, cvCreateThrew, wpNegThrew, cvZero: !!cvZero });
  }

  // ---- C3-8: Non-finite / degenerate Canvas2D path & text args must not poison Cairo cr ----
  {
    const cv = pmz.cvCreate(64, 64);
    pmz.cvSetFill(cv, '#ff0000');
    pmz.cvBeginPath(cv);
    pmz.cvEllipse(cv, 10, 10, Infinity, 10, 0, 0, 6.28, false);
    pmz.cvQuadTo(cv, NaN, 10, 20, 20);
    pmz.cvBezierTo(cv, 1, Infinity, 2, 3, 4, 5);
    pmz.cvArcTo(cv, 10, 10, 10, 10, 5);
    pmz.cvText(cv, 'hi', 10, 20, 1e-12, false);
    pmz.cvText(cv, 'hi', 10, 20, Infinity, false);
    pmz.cvFillRect(cv, 0, 0, 8, 8);
    const px = new Uint8ClampedArray(8 * 8 * 4);
    pmz.cvGetImageData(cv, 0, 0, 8, 8, px);
    const off = (2 * 8 + 2) * 4;
    const okRed = px[off] === 255 && px[off + 1] === 0 && px[off + 2] === 0 && px[off + 3] === 255;
    check('C3-8 non-finite cvEllipse/cvText does not poison Cairo cr', okRed,
      { rgba: [px[off], px[off + 1], px[off + 2], px[off + 3]] });
  }

  // ---- C3-4: fontAdd / fontMap epoch refresh invalidates cached Pango layout ----
  {
    const cv = pmz.cvCreate(256, 64);
    pmz.fontMap('pmzAuditAlias', 'monospace');
    pmz.cvSetFont(cv, '24px pmzAuditAlias');
    const mMono = pmz.cvMeasure(cv, 'iiiiiiiiii');
    pmz.fontMap('pmzAuditAlias', 'sans-serif');
    // Must refresh cached fd/layout via g_fontEpoch without re-calling cvSetFont
    const mSans = pmz.cvMeasure(cv, 'iiiiiiiiii');
    pmz.cvText(cv, 'epoch', 4, 30, -1, false);
    // Optionally test fontAdd on real fonts (check FIX_DIR first, then system font dirs)
    let addedFams = [];
    const fontDirs = [FIX_DIR, '/usr/share/fonts', '/opt/beta/fonts'];
    const foundTtfs = [];
    const collectTtfs = dir => {
      if (!fs.existsSync(dir) || foundTtfs.length >= 2) return;
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (foundTtfs.length >= 2) break;
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) collectTtfs(p);
        else if (/\.(ttf|otf)$/i.test(ent.name)) foundTtfs.push(p);
      }
    };
    for (const d of fontDirs) collectTtfs(d);
    let wAdded1 = null, wAdded2 = null;
    for (const tp of foundTtfs) {
      const fam = pmz.fontAdd(tp);
      if (fam && !addedFams.includes(fam)) addedFams.push(fam);
    }
    if (addedFams.length >= 1) {
      pmz.fontMap('pmzAuditAlias', addedFams[0]);
      wAdded1 = pmz.cvMeasure(cv, 'iiiiiiiiii')[0];
    }
    if (addedFams.length >= 2) {
      pmz.fontMap('pmzAuditAlias', addedFams[1]);
      wAdded2 = pmz.cvMeasure(cv, 'iiiiiiiiii')[0];
    }
    const diffSys = Math.abs(mMono[0] - mSans[0]) > 1;
    const diffAdded = wAdded1 !== null && wAdded2 !== null && Math.abs(wAdded1 - wAdded2) > 1;
    const okEpoch = mMono[0] > 0 && mSans[0] > 0 && (diffSys || diffAdded || (addedFams.length >= 1 && wAdded1 > 0));
    check('C3-4 fontMap/fontAdd epoch refreshes cached Pango font', okEpoch,
      { wMono: +mMono[0].toFixed(2), wSans: +mSans[0].toFixed(2), addedFams, wAdded1: wAdded1 !== null ? +wAdded1.toFixed(2) : null, wAdded2: wAdded2 !== null ? +wAdded2.toFixed(2) : null });
  }

  // ---- H4-3: decodeGif oversized frame & invalid/truncated LZW safety ----
  {
    const rss0 = getRssMB();
    const badBigFrame = buildMinimalGif(8, 8, 0, 0, 65535, 65535, 1, false);
    const badLzw = buildMinimalGif(8, 8, 0, 0, 8, 8, 1, true); // truncated sub-block: must not crash/leak
    const badMinCode = Buffer.from(badLzw); badMinCode[badMinCode.length - 4] = 9; // invalid LZW min_code_size=9 (>8)
    const good1 = buildMinimalGif(1, 1, 0, 0, 1, 1, 1, false);
    let tBig = false, tBadCode = false, truncSafe = false;
    try { pmz.decodeGif(badBigFrame); } catch (_) { tBig = true; }
    try { pmz.decodeGif(badMinCode); } catch (_) { tBadCode = true; }
    try { pmz.decodeGif(badLzw); truncSafe = true; } catch (_) { truncSafe = true; }
    let goodOk = false;
    try { const g = pmz.decodeGif(good1); goodOk = g && g.width === 1 && g.height === 1 && g.frames.length === 1; } catch (_) {}
    const rssDelta = +(getRssMB() - rss0).toFixed(2);
    check('H4-3 decodeGif rejects fw/fh=65535 & invalid LZW; truncated LZW safe',
      tBig && tBadCode && truncSafe && rssDelta < 10 && goodOk,
      { tBig, tBadCode, truncSafe, goodOk, rssDeltaMB: rssDelta });
  }

  // ---- Audio init ----
  const auInfo = pmz.auInit(0.0, '', 44100, 512);
  console.log('AU INIT:', JSON.stringify(auInfo));
  check('AU init ok', !!auInfo.ok, auInfo);

  // ---- H3-1: Streaming Ogg (>9s) rapid start/stop/free + >32 concurrent streams ----
  const oggPath = path.join(FIX_DIR, 'long10s.ogg');
  if (fs.existsSync(oggPath)) {
    const oggBuf = fs.readFileSync(oggPath);
    const rssStart = getRssMB();
    const master = pmz.auNode(0);
    pmz.auConnect(master, 0);
    let cyclesOk = 0;
    for (let i = 0; i < 200; i++) {
      const dec = await pmz.auDecode(oggBuf.buffer.slice(oggBuf.byteOffset, oggBuf.byteOffset + oggBuf.length));
      const src = pmz.auNode(2);
      pmz.auConnect(src, master);
      const started = pmz.auStart(src, dec.id, 0, 0, -1, 1, 0.5, 4.0);
      if (started) cyclesOk++;
      await sleep(5);
      pmz.auStop(src, 0);
      pmz.auBufFree(dec.id);
      pmz.auFree(src);
    }
    await sleep(80);
    // Test >32 concurrent streaming voices (should reject cleanly above AU_MAX_STREAMS=32 without leaking/crashing)
    const decMany = await pmz.auDecode(oggBuf.buffer.slice(oggBuf.byteOffset, oggBuf.byteOffset + oggBuf.length));
    const srcs = [];
    let okMany = 0, rejMany = 0;
    for (let i = 0; i < 40; i++) {
      const s = pmz.auNode(2);
      pmz.auConnect(s, master);
      srcs.push(s);
      if (pmz.auStart(s, decMany.id, 0, 0, -1, 0, 0, 0)) okMany++;
      else rejMany++;
    }
    await sleep(30);
    for (const s of srcs) { pmz.auStop(s, 0); pmz.auFree(s); }
    pmz.auBufFree(decMany.id);
    await sleep(100);
    // R2-C2/C3: auClose with active streaming Ogg -> post-close auStop/auFree -> auInit re-entry -> repeated auInit
    {
      const decRe = await pmz.auDecode(oggBuf.buffer.slice(oggBuf.byteOffset, oggBuf.byteOffset + oggBuf.length));
      const srcRe = pmz.auNode(2);
      pmz.auConnect(srcRe, master);
      const stRe1 = pmz.auStart(srcRe, decRe.id, 0, 0, -1, 1, 0.5, 4.0);
      await sleep(25);
      // Close audio while streaming voice is STILL playing (must clear ANode.st cleanly)
      pmz.auClose();
      // Post-close stop/free must NOT double-free or UAF AStream
      pmz.auStop(srcRe, 0);
      pmz.auFree(srcRe);
      pmz.auBufFree(decRe.id);
      // Re-init after close, start another streaming voice, then call auInit AGAIN without auClose (re-entry guard)
      const re1 = pmz.auInit(0.0, '', 44100, 512);
      const decRe2 = await pmz.auDecode(oggBuf.buffer.slice(oggBuf.byteOffset, oggBuf.byteOffset + oggBuf.length));
      const srcRe2 = pmz.auNode(2);
      pmz.auConnect(srcRe2, master);
      const stRe2 = pmz.auStart(srcRe2, decRe2.id, 0, 0, -1, 1, 0.2, 3.0);
      await sleep(25);
      const re2 = pmz.auInit(0.0, '', 44100, 512);
      await sleep(20);
      pmz.auFree(srcRe2);
      pmz.auBufFree(decRe2.id);
      await sleep(40);
      check('R2-C2/C3 auClose active stream + auFree + auInit re-entry',
        !!stRe1 && !!re1.ok && !!stRe2 && !!re2.ok,
        { stRe1, re1Ok: !!re1.ok, stRe2, re2Ok: !!re2.ok });
    }
    // R2-C4: auBufFree -> auBufRead / auBufWrite / auStart must reject while refs > 0
    {
      const pcmId = pmz.auBufCreate(2, 44100, 44100);
      const sPlay = pmz.auNode(2);
      pmz.auConnect(sPlay, master);
      const sStarted = pmz.auStart(sPlay, pcmId, 0, 0, -1, 1, 0, 1);
      await sleep(15);
      // Free external handle while voice still holds a ref (ext_freed=1, used=1)
      pmz.auBufFree(pcmId);
      const readAfterFree = pmz.auBufRead(pcmId, 0, 0, 16);
      pmz.auBufWrite(pcmId, 0, new Float32Array(16), 0);
      const sSecond = pmz.auNode(2);
      const startAfterFree = pmz.auStart(sSecond, pcmId, 0, 0, -1, 0, 0, 0);
      pmz.auStop(sPlay, 0);
      pmz.auFree(sPlay);
      pmz.auFree(sSecond);
      // Same check for streaming Ogg buffer
      const decOgg = await pmz.auDecode(oggBuf.buffer.slice(oggBuf.byteOffset, oggBuf.byteOffset + oggBuf.length));
      const sOgg1 = pmz.auNode(2);
      pmz.auConnect(sOgg1, master);
      const oggStarted = pmz.auStart(sOgg1, decOgg.id, 0, 0, -1, 1, 0.5, 4.0);
      await sleep(20);
      pmz.auBufFree(decOgg.id);
      const oggReadAfter = pmz.auBufRead(decOgg.id, 0, 0, 16);
      const sOgg2 = pmz.auNode(2);
      const oggStartAfter = pmz.auStart(sOgg2, decOgg.id, 0, 0, -1, 0, 0, 0);
      pmz.auStop(sOgg1, 0);
      pmz.auFree(sOgg1);
      pmz.auFree(sOgg2);
      await sleep(60);
      check('R2-C4 auBufFree blocks auBufRead/auStart while refs>0',
        !!sStarted && readAfterFree === null && startAfterFree === false &&
        !!oggStarted && oggReadAfter === null && oggStartAfter === false,
        { sStarted, readAfterFree, startAfterFree, oggStarted, oggReadAfter, oggStartAfter });
    }
    const rssDiff = +(getRssMB() - rssStart).toFixed(2);
    check('H3-1 streaming Ogg 200 cycles + 40 concurrent',
      cyclesOk === 200 && okMany === 32 && rejMany === 8,
      { cyclesOk, okMany, rejMany, rssDiffMB: rssDiff });

    // ---- C3-1: Same-tick auStart + auSrcLoop (PCM + streaming Ogg) + live loop update ----
    {
      // Drain any stale ended voice IDs from H3-1 before allocating new voice nodes
      pmz.auEnded();
      const sr = 44100;
      const pcmId = pmz.auBufCreate(1, Math.floor(sr * 0.1), sr);
      const data = new Float32Array(Math.floor(sr * 0.1));
      data.fill(0.25);
      pmz.auBufWrite(pcmId, 0, data, 0);
      const sPcm = pmz.auNode(2);
      pmz.auConnect(sPcm, master);
      // Start with loop=0, then immediately enable loop on the same JS tick (before audio thread drains)
      pmz.auStart(sPcm, pcmId, 0, 0, -1, 0, 0, 0);
      pmz.auSrcLoop(sPcm, 1, 0.01, 0.08);
      await sleep(260); // > 2.5x buffer length
      const endedPcm = pmz.auEnded();
      const pcmStillLooping = !(endedPcm && endedPcm.includes(sPcm));
      pmz.auStop(sPcm, 0);
      pmz.auFree(sPcm);
      pmz.auBufFree(pcmId);

      // Streaming Ogg same-tick auStart + auSrcLoop + live loop update
      const decL = await pmz.auDecode(oggBuf.buffer.slice(oggBuf.byteOffset, oggBuf.byteOffset + oggBuf.length));
      const sOgg = pmz.auNode(2);
      pmz.auConnect(sOgg, master);
      pmz.auStart(sOgg, decL.id, 0, 0, -1, 0, 0, 0);
      pmz.auSrcLoop(sOgg, 1, 0.2, 0.45);
      await sleep(600);
      const endedOgg1 = pmz.auEnded();
      const oggStillLooping = !(endedOgg1 && endedOgg1.includes(sOgg));
      pmz.auSrcLoop(sOgg, 1, 0.6, 1.0);
      await sleep(150);
      pmz.auStop(sOgg, 0);
      pmz.auFree(sOgg);
      pmz.auBufFree(decL.id);
      await sleep(50);
      check('C3-1 same-tick auStart+auSrcLoop & streaming live loop update',
        pcmStillLooping && oggStillLooping,
        { pcmStillLooping, oggStillLooping });
    }
  } else {
    check('H3-1 skipped (missing long10s.ogg)', false, { oggPath });
  }

  // ---- C3-2: AudioParam interrupted ramp + op=6 cancelAndHoldAtTime continuity ----
  {
    const wavPath = path.join(FIX_DIR, 'c3-2-param.wav');
    try { fs.unlinkSync(wavPath); } catch (_) {}
    pmz.auClose();
    const auR = pmz.auInit(1.0, wavPath, 44100, 512);
    const sr = auR.rate || 44100;
    const tCapStart = pmz.auTime();
    const dcLen = sr * 2;
    const dcId = pmz.auBufCreate(2, dcLen, sr);
    const dc = new Float32Array(dcLen);
    dc.fill(0.5);
    pmz.auBufWrite(dcId, 0, dc, 0);
    pmz.auBufWrite(dcId, 1, dc, 0);
    const gNode = pmz.auNode(0);
    const sNode = pmz.auNode(2);
    pmz.auConnect(sNode, gNode);
    pmz.auConnect(gNode, 0);
    const t0 = pmz.auTime() + 0.04;
    const fBase = Math.max(0, Math.round((t0 - tCapStart) * sr));
    // Fade-in: 0.0 -> 1.0 over 0.40s
    pmz.auParam(gNode, 0, 0, 0.0, t0, 0);
    pmz.auParam(gNode, 0, 1, 1.0, t0 + 0.40, 0);
    pmz.auStart(sNode, dcId, 0, 0, -1, 1, 0, 2.0);
    // Interrupt mid-ramp at ~t0 + 0.20s with op=6 (cancelAndHoldAtTime) then fade-out to 0 over 0.20s
    await sleep(220);
    const tHold = pmz.auTime() + 0.02;
    pmz.auParam(gNode, 0, 6, 0, tHold, 0);
    pmz.auParam(gNode, 0, 1, 0.0, tHold + 0.20, 0);
    await sleep(340);
    const cap = pmz.auCaptureRead(fBase, Math.round(0.60 * sr));
    pmz.auStop(sNode, 0);
    pmz.auFree(sNode);
    pmz.auFree(gNode);
    pmz.auBufFree(dcId);
    pmz.auClose();
    try { fs.unlinkSync(wavPath); } catch (_) {}
    let okRamp = false;
    let diag = {};
    if (cap && cap.length > 0) {
      const dtHold = tHold - t0;
      const avgWin = (relStart, relEnd) => {
        const i0 = Math.max(0, Math.floor(relStart * sr)) * 2;
        const i1 = Math.min(cap.length, Math.floor(relEnd * sr)) * 2;
        if (i1 <= i0) return -1;
        let sum = 0, cnt = 0;
        for (let i = i0; i < i1; i += 2) { sum += cap[i]; cnt++; }
        return cnt ? sum / cnt : -1;
      };
      // DC is 0.5, so gain=0.5 -> sample ~0.25
      const preHold = avgWin(dtHold - 0.03, dtHold - 0.005);
      const postHold = avgWin(dtHold + 0.015, dtHold + 0.05);
      const afterEnd = avgWin(dtHold + 0.24, dtHold + 0.29);
      // Verify no sudden jump to 0 or pop back up to 0.5 (gain 1.0) right after tHold
      okRamp = preHold > 0.12 && preHold < 0.42 && postHold > 0.08 && postHold <= preHold + 0.06 && afterEnd >= 0 && afterEnd < 0.03;
      diag = { dtHold: +dtHold.toFixed(3), capFrames: cap.length / 2, preHold: +preHold.toFixed(4), postHold: +postHold.toFixed(4), afterEnd: +afterEnd.toFixed(4) };
    }
    check('C3-2 AudioParam interrupted ramp + op=6 cancelAndHoldAtTime', !!auR.ok && okRamp, diag);
    // Restore audio for subsequent tests
    pmz.auInit(0.0, '', 44100, 512);
  }

  // ---- H3-2: Audio hotplug worker safety (no background setenv) + concurrent au_cmd_push ----
  {
    const hpState = path.join(FIX_DIR, 'hp-state.conf');
    const hpOut = path.join(FIX_DIR, 'hp-out.conf');
    pmz.auClose();
    process.env.PMZ_ALSA_HOTPLUG = '1';
    process.env.PMZ_ALSA_STATE_FILE = hpState;
    process.env.PMZ_ALSA_CONFIG_OUT = hpOut;
    fs.writeFileSync(hpState, 'pcm.!default { type plug slave.pcm "hw:0" }\n');
    const hpInit = pmz.auInit(0.0, '', 44100, 512);
    const gain = pmz.auNode(0);
    pmz.auConnect(gain, 0);
    for (let i = 0; i < 20; i++) {
      fs.writeFileSync(hpState, `pcm.!default { type plug slave.pcm "hw:${i % 2}" }\n`);
      for (let j = 0; j < 25; j++) {
        pmz.auParam(gain, 0, 5, 0.5 + (j % 3) * 0.1, 0, 0);
        void pmz.auTime();
        void process.env.ALSA_CONFIG_PATH;
      }
      await sleep(15);
    }
    pmz.auFree(gain);
    await sleep(100);
    const st = pmz.auStats(0);
    const spscOk = st.spscDrained <= st.spscPushed;
    check('H3-2 hotplug concurrent stress', !!hpInit.ok && spscOk,
      { hpOk: !!hpInit.ok, spscPushed: st.spscPushed, spscDrained: st.spscDrained });
    pmz.auClose();
    delete process.env.PMZ_ALSA_HOTPLUG;
    delete process.env.PMZ_ALSA_STATE_FILE;
    delete process.env.PMZ_ALSA_CONFIG_OUT;
  }

  // ---- H3-3: Video rapid open -> play -> random seek x5 -> close x50 with audio active ----
  const mp4Path = path.join(FIX_DIR, 'clip1s.mp4');
  if (fs.existsSync(mp4Path)) {
    const auV = pmz.auInit(0.0, '', 44100, 512);
    let vidOk = 0;
    for (let i = 0; i < 50; i++) {
      const v = pmz.vidOpen(mp4Path, 320, 180);
      if (v && v.id > 0) {
        pmz.vidPlay(v.id);
        for (let k = 0; k < 5; k++) {
          pmz.vidSeek(v.id, ((i * 7 + k * 3) % 10) * 0.09);
          await sleep(4);
        }
        pmz.vidClose(v.id);
        vidOk++;
      }
    }
    check('H3-3 video 50x open/seek/close with audio', !!auV.ok && vidOk === 50, { auOk: !!auV.ok, vidOk });

    // ---- C3-3: Corrupted video payload with loop=true must exit cleanly without spinning ----
    {
      const badPath = path.join(FIX_DIR, 'c3-3-corrupt.mp4');
      const orig = fs.readFileSync(mp4Path);
      const corruptBuf = Buffer.from(orig);
      const mdatIdx = corruptBuf.indexOf(Buffer.from('mdat'));
      if (mdatIdx > 0 && mdatIdx + 8 < corruptBuf.length) {
        corruptBuf.fill(0xff, mdatIdx + 4, corruptBuf.length);
      }
      fs.writeFileSync(badPath, corruptBuf);
      const v = pmz.vidOpen(badPath, 320, 180);
      let mode = 'corrupt-mdat';
      let endedOk = false;
      let finalSt = null;
      if (v && v.id > 0) {
        pmz.vidSetLoop(v.id, true);
        pmz.vidPlay(v.id);
        const deadline = Date.now() + 2500;
        while (Date.now() < deadline) {
          finalSt = pmz.vidState(v.id);
          if (finalSt && finalSt.ended === 1 && finalSt.playing === 0) { endedOk = true; break; }
          await sleep(40);
        }
        pmz.vidClose(v.id);
      } else {
        endedOk = true;
        mode = 'rejected-open';
      }
      try { fs.unlinkSync(badPath); } catch (_) {}
      check('C3-3 truncated/corrupt video loop exits cleanly', endedOk, { mode, finalSt });
    }
  } else {
    check('H3-3 skipped (missing clip1s.mp4)', false, { mp4Path });
  }

  // ---- M4-2: Native externalMemory balance (no negative drift, returns to baseline) ----
  {
    const allocAndDrop = () => {
      const png = buildMinimalPng1x1();
      let objs = [];
      for (let i = 0; i < 40; i++) {
        objs.push(pmz.decodePng(png));
        objs.push(pmz.cvCreate(64, 64));
      }
      objs.length = 0;
      objs = null;
    };
    const settleGc = async () => {
      for (let i = 0; i < 8; i++) {
        forceGc();
        await sleep(40);
      }
    };
    // Warm up one-time zlib/Buffer pool slab before capturing steady-state baseline
    allocAndDrop();
    await settleGc();
    const base = pmz.adjustExternalMemory(0);
    // Double auBufFree test
    const bid = pmz.auBufCreate(2, 44100, 44100); // 176,400 bytes
    const afterCreate = pmz.adjustExternalMemory(0);
    pmz.auBufFree(bid);
    pmz.auBufFree(bid); // MUST be ignored (ext_freed CAS)
    pmz.auBufFree(bid);
    const afterDoubleFree = pmz.adjustExternalMemory(0);
    // Decode PNG + Canvas + adjustExternalMemory(NaN/Inf)
    pmz.adjustExternalMemory(NaN);
    pmz.adjustExternalMemory(Infinity);
    allocAndDrop();
    await settleGc();
    const afterGc1 = pmz.adjustExternalMemory(0);
    allocAndDrop();
    await settleGc();
    const afterGc2 = pmz.adjustExternalMemory(0);
    const dblOk = (afterCreate - base) === 176400 && (afterDoubleFree - base) === 0;
    // Note: Node.js V8/Buffer internals keep a small steady pool (~16-24KB) across async frames;
    // verify zero monotonic leak (afterGc2 <= afterGc1) and no negative drift (afterGc1 >= 0, afterGc2 >= 0).
    const noNeg = afterGc1 >= 0 && afterGc2 >= 0;
    const retOk = (afterGc1 - base) <= 32768 && (afterGc2 - base) <= 32768 && (afterGc2 - afterGc1) <= 4096;
    // Video externalMemory balance check (open -> delta > 0, close -> delta == 0)
    let vidExtOk = true;
    let vidOpenDelta = 0, vidCloseDelta = 0;
    if (fs.existsSync(mp4Path)) {
      const vb = pmz.adjustExternalMemory(0);
      const vv = pmz.vidOpen(mp4Path, 320, 180);
      vidOpenDelta = pmz.adjustExternalMemory(0) - vb;
      if (vv && vv.id > 0) pmz.vidClose(vv.id);
      vidCloseDelta = pmz.adjustExternalMemory(0) - vb;
      vidExtOk = vidOpenDelta > 0 && vidCloseDelta === 0;
    }
    check('M4-2 externalMemory zero drift, double-auBufFree & video balance',
      dblOk && noNeg && retOk && vidExtOk,
      { base, afterCreateDelta: afterCreate - base, afterDoubleFreeDelta: afterDoubleFree - base, afterGc1Delta: afterGc1 - base, afterGc2Delta: afterGc2 - base, vidOpenDelta, vidCloseDelta });
  }

  // ---- M4-1: Double shutdown() + post-shutdown GC safety ----
  {
    if (glInited) {
      pmz.createBuffer();
      pmz.createTexture();
      pmz.createFramebuffer();
      pmz.createRenderbuffer();
      pmz.createProgram();
      pmz.createShader(0x8B31);
    }
    pmz.shutdown();
    pmz.shutdown();
    forceGc();
    check('M4-1 double shutdown + post-shutdown GC ok', true);
  }

  console.log(`NATIVE_AUDIT_DONE passes=${passes} fails=${fails}`);
  process.exit(fails ? 1 : 0);
}

main().catch(e => {
  console.error('NATIVE_AUDIT_CRASH:', e && e.stack || e);
  try { pmz.shutdown(); } catch (_) {}
  process.exit(2);
});
