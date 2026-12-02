'use strict';
const assert = require('assert');
const path = require('path');

function main() {
  const args = new Set(process.argv.slice(2));
  const doVerify = args.has('--verify') || !args.has('--ab');
  const doAb = args.has('--ab');
  const rtDir = process.env.PMZ_RT_DIR || path.resolve(__dirname, '../beta/pmzrt');

  const pmz = require(path.join(rtDir, 'pmzrt.node'));
  const webgl = require(path.join(rtDir, 'webgl.js'));
  const canvas2d = require(path.join(rtDir, 'canvas2d.js'));

  const W = 256, H = 256;
  const glInfo = pmz.init({ width: W, height: H, fullscreen: false, vsync: false, title: 'bench-heavy' });
  let gl = null;
  class FakeEl { constructor(t) { this.tagName = String(t).toUpperCase(); } }
  const c2d = canvas2d.create({ pmz, FakeElement: FakeEl, resolvePath: (p) => p, createGL: (c, a) => gl });
  const mainC = new c2d.HTMLCanvasElement();
  mainC.width = W; mainC.height = H;
  gl = new webgl.WebGLRenderingContext(mainC, {}, {
    pmz, drawableWidth: glInfo.drawableWidth, drawableHeight: glInfo.drawableHeight,
    es3: glInfo.es3, hasVao: glInfo.hasVao, hasInstancing: glInfo.hasInstancing,
    hasInvalidateFramebuffer: glInfo.hasInvalidateFramebuffer,
  });

  // Simple textured quad program for pixel-accuracy readback
  const vs = gl.createShader(gl.VERTEX_SHADER);
  gl.shaderSource(vs, 'attribute vec2 a_pos; varying vec2 v_uv; void main(){ v_uv = vec2(a_pos.x*0.5+0.5, 0.5-a_pos.y*0.5); gl_Position = vec4(a_pos,0.0,1.0); }');
  gl.compileShader(vs);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  gl.shaderSource(fs, 'precision mediump float; uniform sampler2D u_tex; varying vec2 v_uv; void main(){ gl_FragColor = texture2D(u_tex, v_uv); }');
  gl.compileShader(fs);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs); gl.attachShader(prog, fs);
  gl.bindAttribLocation(prog, 0, 'a_pos');
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  function drawAndRead(tex, xCanvas, yCanvas) {
    gl.viewport(0, 0, 128, 128);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const px = new Uint8Array(4);
    const m = gl._map(xCanvas, 128 - 1 - yCanvas, 1, 1);
    pmz.readPixels(m[0], m[1], 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return Array.from(px);
  }

  if (doVerify) {
    pmz.cvSetUploadOpts(true, true);
    pmz.cvResetUploadStats();
    const c = new c2d.HTMLCanvasElement();
    c.width = 128; c.height = 128;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, 64, 128);
    ctx.fillStyle = '#0000ff'; ctx.fillRect(64, 0, 64, 128);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);

    // 1. Full upload (BGRA8888 if supported)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    assert.deepStrictEqual(drawAndRead(tex, 32, 64).slice(0, 3), [255, 0, 0], 'left half red');
    assert.deepStrictEqual(drawAndRead(tex, 96, 64).slice(0, 3), [0, 0, 255], 'right half blue');

    // 2. Partial dirty-rect upload (32x32 green rect -> sub >= 1)
    ctx.fillStyle = '#00ff00'; ctx.fillRect(16, 16, 32, 32);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    assert.deepStrictEqual(drawAndRead(tex, 32, 32).slice(0, 3), [0, 255, 0], 'dirty rect green');
    assert.deepStrictEqual(drawAndRead(tex, 96, 64).slice(0, 3), [0, 0, 255], 'untouched blue');
    let st = pmz.cvUploadStats();
    assert.ok(st.sub >= 1, 'expected dirty-rect sub upload >= 1, got ' + JSON.stringify(st));

    // 3. Clean re-upload -> skip >= 1
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    st = pmz.cvUploadStats();
    assert.ok(st.skip >= 1, 'expected clean skip >= 1, got ' + JSON.stringify(st));

    // 4. Goal 3-C: GPU radial gradient pixel-accuracy vs CPU reference (fillRect + arc)
    const renderRadialSample = (useGpu, withArc) => {
      pmz.cvSetGpuFx(useGpu, useGpu);
      const lc = new c2d.HTMLCanvasElement();
      lc.width = 128; lc.height = 128;
      const lctx = lc.getContext('2d');
      lctx.fillStyle = 'rgba(10, 20, 30, 1)';
      lctx.fillRect(0, 0, 128, 128);
      lctx.globalCompositeOperation = 'lighter';
      const g = lctx.createRadialGradient(64, 64, 4, 64, 64, 52);
      g.addColorStop(0, 'rgba(240, 200, 120, 1)');
      g.addColorStop(0.5, 'rgba(120, 80, 40, 0.5)');
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      lctx.fillStyle = g;
      if (withArc) {
        lctx.beginPath();
        lctx.arc(64, 64, 52, 0, Math.PI * 2);
        lctx.fill();
      } else {
        lctx.fillRect(8, 8, 112, 112);
      }
      const lt = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, lt);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, lc);
      const pts = [
        drawAndRead(lt, 64, 64),
        drawAndRead(lt, 90, 64),
        drawAndRead(lt, 4, 4),
      ];
      gl.deleteTexture(lt);
      return pts;
    };

    pmz.cvResetGpuFxStats();
    const cpuRectPts = renderRadialSample(false, false);
    const gpuRectPts = renderRadialSample(true, false);
    const cpuArcPts = renderRadialSample(false, true);
    const gpuArcPts = renderRadialSample(true, true);
    for (let pi = 0; pi < 3; pi++) {
      for (let ch = 0; ch < 4; ch++) {
        assert.ok(Math.abs(cpuRectPts[pi][ch] - gpuRectPts[pi][ch]) <= 6,
          `radial fillRect mismatch pt=${pi} ch=${ch}: cpu=${cpuRectPts[pi]} gpu=${gpuRectPts[pi]}`);
        assert.ok(Math.abs(cpuArcPts[pi][ch] - gpuArcPts[pi][ch]) <= 6,
          `radial arc mismatch pt=${pi} ch=${ch}: cpu=${cpuArcPts[pi]} gpu=${gpuArcPts[pi]}`);
      }
    }
    let fxSt = pmz.cvGpuFxStats();
    assert.ok(fxSt.radialFrames >= 2, 'expected radialFrames >= 2, got ' + JSON.stringify(fxSt));
    assert.strictEqual(fxSt.fallbacks, 0, 'expected fallbacks === 0 before getImageData');

    // 5. Lazy CPU fallback on getImageData
    pmz.cvSetGpuFx(true, true);
    const fc = new c2d.HTMLCanvasElement();
    fc.width = 128; fc.height = 128;
    const fctx = fc.getContext('2d');
    fctx.clearRect(0, 0, 128, 128);
    const fg = fctx.createRadialGradient(64, 64, 2, 64, 64, 40);
    fg.addColorStop(0, 'rgba(200, 150, 100, 1)');
    fg.addColorStop(1, 'rgba(0, 0, 0, 0)');
    fctx.fillStyle = fg;
    fctx.fillRect(0, 0, 128, 128);
    const centerPx = fctx.getImageData(64, 64, 1, 1).data;
    assert.ok(centerPx[0] >= 190 && centerPx[3] >= 250, 'lazy fallback center pixel: ' + Array.from(centerPx));
    fxSt = pmz.cvGpuFxStats();
    assert.ok(fxSt.fallbacks >= 1, 'expected fallbacks >= 1, got ' + JSON.stringify(fxSt));

    // 6. Zero-readback GPU Kawase blur
    pmz.cvResetGpuFxStats();
    const bc = new c2d.HTMLCanvasElement();
    bc.width = 128; bc.height = 128;
    const bctx = bc.getContext('2d');
    bctx.clearRect(0, 0, 128, 128);
    bctx.filter = 'blur(6px)';
    bctx.fillStyle = '#ffffff';
    bctx.fillRect(32, 32, 64, 64);
    const bt = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, bt);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bc);
    const bCenter = drawAndRead(bt, 64, 64);
    const bHalo = drawAndRead(bt, 28, 64);
    const bCorner = drawAndRead(bt, 2, 2);
    gl.deleteTexture(bt);
    assert.ok(bCenter[0] > 200, 'blur center bright: ' + bCenter);
    assert.ok(bHalo[0] > 20 && bHalo[0] < 245, 'blur halo smooth: ' + bHalo);
    assert.ok(bCorner[0] < 25, 'blur corner dark: ' + bCorner);
    fxSt = pmz.cvGpuFxStats();
    assert.ok(fxSt.blurZeroReadback >= 1, 'expected blurZeroReadback >= 1, got ' + JSON.stringify(fxSt));

    // 7. Surface GPU Kawase blur (fx_end -> blur_image_surface)
    pmz.cvResetGpuFxStats();
    const sc = new c2d.HTMLCanvasElement();
    sc.width = 128; sc.height = 128;
    const sctx = sc.getContext('2d');
    sctx.fillStyle = '#000000';
    sctx.fillRect(0, 0, 128, 128);
    sctx.filter = 'blur(6px)';
    sctx.fillStyle = '#ffffff';
    sctx.fillRect(32, 32, 64, 64);
    const sCenter = sctx.getImageData(64, 64, 1, 1).data;
    const sHalo = sctx.getImageData(28, 64, 1, 1).data;
    assert.ok(sCenter[0] > 200, 'surface blur center bright: ' + Array.from(sCenter));
    assert.ok(sHalo[0] > 15 && sHalo[0] < 245, 'surface blur halo smooth: ' + Array.from(sHalo));
    fxSt = pmz.cvGpuFxStats();
    assert.ok(fxSt.blurGpu >= 1, 'expected blurGpu >= 1, got ' + JSON.stringify(fxSt));

    // 8. Mode7 highp perspective ground shader + 1024x1024 tiled checkerboard
    const m7Vs = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(m7Vs, 'attribute vec2 a_pos; varying vec2 v_uv; void main(){ v_uv = vec2(a_pos.x*0.5+0.5, 0.5-a_pos.y*0.5); gl_Position = vec4(a_pos,0.0,1.0); }');
    gl.compileShader(m7Vs);
    const m7Fs = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(m7Fs, '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\nuniform sampler2D u_tex; uniform float u_phase; varying vec2 v_uv; void main(){ if (v_uv.y < 0.35) { gl_FragColor = vec4(0.05, 0.08, 0.16, 1.0); return; } float z = max(0.05, v_uv.y - 0.3); float u = (v_uv.x - 0.5) / z + u_phase; float v = 0.25 / z + u_phase * 2.0; gl_FragColor = texture2D(u_tex, vec2(fract(u), fract(v))); }');
    gl.compileShader(m7Fs);
    const m7Prog = gl.createProgram();
    gl.attachShader(m7Prog, m7Vs); gl.attachShader(m7Prog, m7Fs);
    gl.bindAttribLocation(m7Prog, 0, 'a_pos');
    gl.linkProgram(m7Prog);
    const m7Tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, m7Tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    const m7Px = new Uint8Array(1024 * 1024 * 4);
    for (let y = 0; y < 1024; y++) {
      for (let x = 0; x < 1024; x++) {
        const idx = (y * 1024 + x) * 4;
        const chk = ((x >> 6) ^ (y >> 6)) & 1;
        m7Px[idx] = chk ? 240 : 30; m7Px[idx + 1] = chk ? 220 : 80; m7Px[idx + 2] = chk ? 40 : 180; m7Px[idx + 3] = 255;
      }
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1024, 1024, 0, gl.RGBA, gl.UNSIGNED_BYTE, m7Px);
    gl.useProgram(m7Prog);
    gl.uniform1f(gl.getUniformLocation(m7Prog, 'u_phase'), 0.0);
    gl.viewport(0, 0, 128, 128);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const m7Sky = new Uint8Array(4), m7Ground = new Uint8Array(4);
    const mSky = gl._map(64, 128 - 1 - 16, 1, 1);
    const mGnd = gl._map(64, 128 - 1 - 96, 1, 1);
    pmz.readPixels(mSky[0], mSky[1], 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, m7Sky);
    pmz.readPixels(mGnd[0], mGnd[1], 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, m7Ground);
    assert.ok(m7Sky[2] > m7Sky[0] && m7Sky[3] === 255, 'mode7 sky pixel: ' + Array.from(m7Sky));
    assert.ok(m7Ground[3] === 255 && (m7Ground[0] >= 200 || m7Ground[2] >= 150), 'mode7 ground pixel: ' + Array.from(m7Ground));
    gl.useProgram(prog);
    gl.deleteTexture(m7Tex);
    gl.deleteProgram(m7Prog); gl.deleteShader(m7Vs); gl.deleteShader(m7Fs);

    // 9. APNG 512x512 RGBA streaming texSubImage2D upload
    const apTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, apTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 512, 512, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const apBuf = new Uint8Array(512 * 512 * 4);
    for (let i = 0; i < apBuf.length; i += 4) { apBuf[i] = 40; apBuf[i + 1] = 220; apBuf[i + 2] = 90; apBuf[i + 3] = 255; }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 512, 512, gl.RGBA, gl.UNSIGNED_BYTE, apBuf);
    const apPx = drawAndRead(apTex, 64, 64);
    assert.deepStrictEqual(apPx.slice(0, 3), [40, 220, 90], 'apng streaming upload');
    gl.deleteTexture(apTex);

    // 10. PIXI 5 texImage2D(null) + texSubImage2D BGRA promotion + non-BGRA partial/full fallback
    pmz.cvResetUploadStats();
    const p5c = new c2d.HTMLCanvasElement();
    p5c.width = 128; p5c.height = 128;
    const p5ctx = p5c.getContext('2d');
    p5ctx.fillStyle = '#ff0000'; p5ctx.fillRect(0, 0, 64, 128);
    p5ctx.fillStyle = '#0000ff'; p5ctx.fillRect(64, 0, 64, 128);
    const p5Tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, p5Tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 128, 128, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, p5c);
    assert.deepStrictEqual(drawAndRead(p5Tex, 32, 64).slice(0, 3), [255, 0, 0], 'p5 bgra left red');
    assert.deepStrictEqual(drawAndRead(p5Tex, 96, 64).slice(0, 3), [0, 0, 255], 'p5 bgra right blue');
    if (glInfo.hasBgra) {
      const p5St = pmz.cvUploadStats();
      assert.ok(p5St.bgra >= 1, 'expected p5 texSubImage2D promotion to BGRA >= 1, got ' + JSON.stringify(p5St));
    }
    // 10a: partial flipY=true canvas sub-upload on BGRA texture
    const subC = new c2d.HTMLCanvasElement();
    subC.width = 32; subC.height = 32;
    const subCtx = subC.getContext('2d');
    subCtx.fillStyle = '#00ff00'; subCtx.fillRect(0, 0, 32, 16);
    subCtx.fillStyle = '#ffff00'; subCtx.fillRect(0, 16, 32, 16);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, subC);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    assert.deepStrictEqual(drawAndRead(p5Tex, 24, 24).slice(0, 3), [255, 255, 0], 'p5 flipY partial top half yellow');
    assert.deepStrictEqual(drawAndRead(p5Tex, 24, 40).slice(0, 3), [0, 255, 0], 'p5 flipY partial bottom half green');
    // 10b: partial 9-arg Uint8Array sub-upload on BGRA texture
    const rawSub = new Uint8Array(16 * 16 * 4);
    for (let i = 0; i < rawSub.length; i += 4) { rawSub[i] = 20; rawSub[i + 1] = 200; rawSub[i + 2] = 240; rawSub[i + 3] = 255; }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 80, 16, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, rawSub);
    assert.deepStrictEqual(drawAndRead(p5Tex, 88, 24).slice(0, 3), [20, 200, 240], 'p5 9-arg partial cyan');
    // 10c: full 9-arg Uint8Array rebuild
    const rawFull = new Uint8Array(128 * 128 * 4);
    for (let i = 0; i < rawFull.length; i += 4) { rawFull[i] = 180; rawFull[i + 1] = 60; rawFull[i + 2] = 220; rawFull[i + 3] = 255; }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 128, 128, gl.RGBA, gl.UNSIGNED_BYTE, rawFull);
    assert.deepStrictEqual(drawAndRead(p5Tex, 64, 64).slice(0, 3), [180, 60, 220], 'p5 9-arg full rebuild');
    assert.strictEqual(pmz.getError(), 0, 'no GL errors after p5 sub-uploads');
    gl.deleteTexture(p5Tex);

    // 11. GPU_OP_BLIT (MPP_MapLight pattern) + surfVer invalidation + CPU fallback
    const frontC = new c2d.HTMLCanvasElement();
    frontC.width = 48; frontC.height = 48;
    const fCtx2 = frontC.getContext('2d');
    fCtx2.fillStyle = 'rgba(0, 240, 120, 1)';
    fCtx2.fillRect(0, 0, 48, 48);

    const renderMapLight = (useGpu) => {
      pmz.cvSetGpuFx(useGpu, useGpu);
      const mc = new c2d.HTMLCanvasElement();
      mc.width = 128; mc.height = 128;
      const mctx = mc.getContext('2d');
      mctx.globalCompositeOperation = 'copy';
      mctx.fillStyle = 'rgba(10, 15, 25, 1)';
      mctx.fillRect(0, 0, 128, 128);
      mctx.globalCompositeOperation = 'lighter';
      for (let k = 0; k < 40; k++) {
        const lx = 24 + ((k * 19) % 80), ly = 24 + ((k * 23) % 80);
        const g = mctx.createRadialGradient(lx, ly, 2, lx, ly, 24);
        g.addColorStop(0, 'rgba(12, 8, 4, 0.5)');
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
        mctx.fillStyle = g;
        mctx.fillRect(lx - 24, ly - 24, 48, 48);
      }
      mctx.save();
      mctx.translate(64, 64);
      mctx.rotate(0.4);
      mctx.globalAlpha = 0.7;
      mctx.drawImage(frontC, -24, -24, 48, 48);
      mctx.restore();
      mctx.globalCompositeOperation = 'source-over';
      const mt = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, mt);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 128, 128, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, mc);
      const pts = [drawAndRead(mt, 64, 64), drawAndRead(mt, 76, 64), drawAndRead(mt, 8, 8)];
      gl.deleteTexture(mt);
      return { pts, mc, mctx };
    };

    pmz.cvResetGpuFxStats();
    const cpuBlit = renderMapLight(false);
    const gpuBlit = renderMapLight(true);
    for (let pi = 0; pi < 3; pi++) {
      for (let ch = 0; ch < 4; ch++) {
        assert.ok(Math.abs(cpuBlit.pts[pi][ch] - gpuBlit.pts[pi][ch]) <= 6,
          `GPU_OP_BLIT mismatch pt=${pi} ch=${ch}: cpu=${cpuBlit.pts[pi]} gpu=${gpuBlit.pts[pi]}`);
      }
    }
    fxSt = pmz.cvGpuFxStats();
    assert.ok(fxSt.radialFrames >= 1, 'expected radialFrames >= 1 for GPU_OP_BLIT, got ' + JSON.stringify(fxSt));
    assert.strictEqual(fxSt.fallbacks, 0, 'expected fallbacks === 0 for GPU_OP_BLIT, got ' + JSON.stringify(fxSt));
    // Verify surfVer invalidation: mutate frontC and re-render
    fCtx2.fillStyle = 'rgba(240, 20, 10, 1)';
    fCtx2.fillRect(0, 0, 48, 48);
    const gpuBlit2 = renderMapLight(true);
    assert.ok(gpuBlit2.pts[0][0] > gpuBlit2.pts[0][1] + 50, 'surfVer invalidation updated blit texture: ' + gpuBlit2.pts[0]);
    // Verify GPU_OP_BLIT CPU fallback via getImageData
    const fbPx = gpuBlit2.mctx.getImageData(64, 64, 1, 1).data;
    assert.ok(fbPx[0] > fbPx[1] + 50 && fbPx[3] >= 250, 'GPU_OP_BLIT CPU fallback pixel: ' + Array.from(fbPx));

    // 12. Buffer cache (#1) with VAO + EBO + deleteBuffer + bufferSubData
    const vao = gl.createVertexArray ? gl.createVertexArray() : null;
    if (vao) gl.bindVertexArray(vao);
    const ab = gl.createBuffer();
    const eb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, ab);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, eb);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 2, 1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    // Equal-size and partial bufferSubData at offset 0
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array([-1, -1, 1, -1]));
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    if (vao) { gl.bindVertexArray(null); gl.deleteVertexArray(vao); }
    gl.deleteBuffer(ab);
    gl.deleteBuffer(eb);
    const ab2 = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, ab2);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.DYNAMIC_DRAW);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
    gl.deleteBuffer(ab2);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // 13. Offscreen FBO depth/stencil discard (glInvalidateFramebuffer) + nested stencil safety
    const fboA = gl.createFramebuffer(), texA = gl.createTexture(), rbA = gl.createRenderbuffer();
    gl.bindTexture(gl.TEXTURE_2D, texA);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 128, 128, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, rbA);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_STENCIL, 128, 128);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboA);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texA, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, rbA);
    assert.strictEqual(gl.checkFramebufferStatus(gl.FRAMEBUFFER), gl.FRAMEBUFFER_COMPLETE, 'fboA complete');
    // Flat-color shader for stencil mask test
    const fcFs = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(fcFs, 'precision mediump float; uniform vec4 u_col; void main(){ gl_FragColor = u_col; }');
    gl.compileShader(fcFs);
    const fcProg = gl.createProgram();
    gl.attachShader(fcProg, vs); gl.attachShader(fcProg, fcFs);
    gl.bindAttribLocation(fcProg, 0, 'a_pos');
    gl.linkProgram(fcProg);
    const uCol = gl.getUniformLocation(fcProg, 'u_col');
    // Render masked green left half + unmasked red background on FBO A; while STENCIL_TEST=true, switch to FBO B & return (nested filter case)
    const fboB = gl.createFramebuffer(), texB = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texB);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 64, 64, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboB);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texB, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboA);
    gl.viewport(0, 0, 128, 128);
    gl.clearColor(1, 0, 0, 1);
    gl.clearStencil(0);
    gl.stencilMask(0xff);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.useProgram(fcProg);
    // Write stencil=1 on left half (x < 64)
    gl.enable(gl.STENCIL_TEST);
    gl.colorMask(false, false, false, false);
    gl.stencilFunc(gl.ALWAYS, 1, 0xff);
    gl.stencilOp(gl.REPLACE, gl.REPLACE, gl.REPLACE);
    gl.viewport(0, 0, 64, 128);
    gl.uniform4f(uCol, 0, 0, 0, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // Switch away to FBO B while STENCIL_TEST is active -> must NOT discard FBO A's stencil!
    gl.colorMask(true, true, true, true);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboB);
    gl.viewport(0, 0, 64, 64);
    gl.clearColor(0, 0, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    // Switch back to FBO A & draw green full-screen gated by stencil == 1
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboA);
    gl.viewport(0, 0, 128, 128);
    gl.stencilFunc(gl.EQUAL, 1, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
    gl.stencilMask(0);
    gl.uniform4f(uCol, 0, 1, 0, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.STENCIL_TEST);
    gl.stencilMask(0xff);
    // Now unbind FBO A with STENCIL_TEST=false -> triggers glInvalidateFramebuffer(DEPTH/STENCIL)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(prog);
    assert.deepStrictEqual(drawAndRead(texA, 32, 64).slice(0, 3), [0, 255, 0], 'fboA left stencil-masked green');
    assert.deepStrictEqual(drawAndRead(texA, 96, 64).slice(0, 3), [255, 0, 0], 'fboA right unmasked red');

    // Negative mask (~0 / -1) regression: test native pmz.stencilFunc / pmz.stencilMask directly (ARM64 FCVTZU check) + gl.* wrapper
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboA);
    gl.viewport(0, 0, 128, 128);
    gl.clearColor(1, 0, 0, 1);
    gl.clearStencil(0);
    pmz.stencilMask(~0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.useProgram(fcProg);
    gl.enable(gl.STENCIL_TEST);
    gl.colorMask(false, false, false, false);
    pmz.stencilFunc(gl.ALWAYS, 1, ~0);
    gl.stencilOp(gl.REPLACE, gl.REPLACE, gl.REPLACE);
    gl.viewport(0, 0, 64, 128);
    gl.uniform4f(uCol, 0, 0, 0, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.colorMask(true, true, true, true);
    gl.viewport(0, 0, 128, 128);
    pmz.stencilFunc(gl.EQUAL, 0, ~0);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
    gl.uniform4f(uCol, 0, 1, 0, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.stencilFunc(gl.EQUAL, 1, ~0);
    gl.uniform4f(uCol, 0, 0, 1, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.STENCIL_TEST);
    gl.stencilMask(~0);
    gl.clearStencil(0);
    gl.clear(gl.STENCIL_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(prog);
    assert.deepStrictEqual(drawAndRead(texA, 32, 64).slice(0, 3), [0, 0, 255], 'neg-mask (~0) stencil==1 left blue');
    assert.deepStrictEqual(drawAndRead(texA, 96, 64).slice(0, 3), [0, 255, 0], 'neg-mask (~0) stencil==0 right green');

    gl.deleteFramebuffer(fboB); gl.deleteTexture(texB);
    gl.deleteFramebuffer(fboA); gl.deleteTexture(texA); gl.deleteRenderbuffer(rbA);
    gl.deleteProgram(fcProg); gl.deleteShader(fcFs);

    assert.strictEqual(pmz.getError(), 0, 'no GL errors');
    gl.deleteTexture(tex);
    console.log('[bench-heavy] verify OK', JSON.stringify({ upload: st, gpuFx: fxSt }));
  }

  if (doAb) {
    function runSuite(bgra, dirty, gpuFx, gpuBlur) {
      pmz.cvSetUploadOpts(bgra, dirty);
      pmz.cvSetGpuFx(gpuFx, gpuBlur);
      pmz.cvResetUploadStats();
      pmz.cvResetGpuFxStats();
      const c = new c2d.HTMLCanvasElement();
      c.width = 512; c.height = 512;
      const ctx = c.getContext('2d');
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
      ctx.fillStyle = '#112233'; ctx.fillRect(0, 0, 512, 512);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);

      const bench = (iters, fn) => {
        const t0 = performance.now();
        for (let i = 0; i < iters; i++) fn(i);
        pmz.finish();
        return +(performance.now() - t0).toFixed(2);
      };
      const hudMs = bench(200, (i) => {
        ctx.fillStyle = (i & 1) ? '#00ff88' : '#ff8800';
        ctx.fillRect(16, 16, 24, 24);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      });
      const fullMs = bench(60, (i) => {
        ctx.fillStyle = (i & 1) ? '#223344' : '#334455';
        ctx.fillRect(0, 0, 512, 512);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      });
      const textMs = bench(30, (i) => {
        ctx.clearRect(0, 0, 512, 512);
        ctx.font = '20px sans-serif';
        ctx.strokeStyle = '#000'; ctx.lineWidth = 3;
        ctx.fillStyle = '#fff';
        for (let l = 0; l < 10; l++) {
          const s = 'Line ' + l + ' tick ' + i;
          ctx.strokeText(s, 20, 30 + l * 28);
          ctx.fillText(s, 20, 30 + l * 28);
        }
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      });
      const lightMs = bench(30, (i) => {
        ctx.clearRect(0, 0, 512, 512);
        const g = ctx.createRadialGradient(256, 256, 8, 256, 256, 180 + (i % 10));
        g.addColorStop(0, 'rgba(255,220,160,0.8)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(64, 64, 384, 384);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      });
      const multiLightMs = bench(30, (i) => {
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = 'rgba(12, 16, 28, 0.92)';
        ctx.fillRect(0, 0, 512, 512);
        ctx.globalCompositeOperation = 'lighter';
        for (let k = 0; k < 6; k++) {
          const lx = 80 + ((k * 73 + i * 3) % 350);
          const ly = 80 + ((k * 97 + i * 2) % 350);
          const g = ctx.createRadialGradient(lx, ly, 6, lx, ly, 110);
          g.addColorStop(0, 'rgba(255,210,140,0.75)');
          g.addColorStop(0.5, 'rgba(255,160,80,0.28)');
          g.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = g;
          ctx.fillRect(lx - 110, ly - 110, 220, 220);
        }
        ctx.globalCompositeOperation = 'source-over';
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      });
      const blurDirectMs = bench(30, () => {
        ctx.clearRect(0, 0, 512, 512);
        ctx.filter = 'blur(8px)';
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(96, 96, 320, 320);
        ctx.filter = 'none';
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      });
      const blurSurfMs = bench(20, () => {
        ctx.fillStyle = '#112233';
        ctx.fillRect(0, 0, 512, 512);
        ctx.filter = 'blur(8px)';
        ctx.fillStyle = '#ffddaa';
        ctx.fillRect(128, 128, 256, 256);
        ctx.filter = 'none';
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      });

      // Mode7 perspective ground-plane (60 frames, 1024x1024 texture)
      const m7Vs = gl.createShader(gl.VERTEX_SHADER);
      gl.shaderSource(m7Vs, 'attribute vec2 a_pos; varying vec2 v_uv; void main(){ v_uv = vec2(a_pos.x*0.5+0.5, 0.5-a_pos.y*0.5); gl_Position = vec4(a_pos,0.0,1.0); }');
      gl.compileShader(m7Vs);
      const m7Fs = gl.createShader(gl.FRAGMENT_SHADER);
      gl.shaderSource(m7Fs, '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\nuniform sampler2D u_tex; uniform float u_phase; varying vec2 v_uv; void main(){ if (v_uv.y < 0.35) { gl_FragColor = vec4(0.05, 0.08, 0.16, 1.0); return; } float z = max(0.05, v_uv.y - 0.3); float u = (v_uv.x - 0.5) / z + u_phase; float v = 0.25 / z + u_phase * 2.0; gl_FragColor = texture2D(u_tex, vec2(fract(u), fract(v))); }');
      gl.compileShader(m7Fs);
      const m7Prog = gl.createProgram();
      gl.attachShader(m7Prog, m7Vs); gl.attachShader(m7Prog, m7Fs);
      gl.bindAttribLocation(m7Prog, 0, 'a_pos');
      gl.linkProgram(m7Prog);
      const m7Tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, m7Tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      const m7Px = new Uint8Array(1024 * 1024 * 4);
      for (let i = 0; i < m7Px.length; i += 4) { m7Px[i] = (i >> 8) & 255; m7Px[i + 1] = 160; m7Px[i + 2] = 90; m7Px[i + 3] = 255; }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1024, 1024, 0, gl.RGBA, gl.UNSIGNED_BYTE, m7Px);
      const uPhase = gl.getUniformLocation(m7Prog, 'u_phase');
      const mode7Ms = bench(60, (i) => {
        gl.useProgram(m7Prog);
        gl.bindTexture(gl.TEXTURE_2D, m7Tex);
        gl.uniform1f(uPhase, i * 0.02);
        gl.viewport(0, 0, W, H);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      });
      gl.useProgram(prog);
      gl.deleteTexture(m7Tex);
      gl.deleteProgram(m7Prog); gl.deleteShader(m7Vs); gl.deleteShader(m7Fs);

      // APNG 512x512 RGBA streaming upload (30 frames across 16 pre-allocated frames)
      const apTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, apTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 512, 512, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const apFrames = Array.from({ length: 16 }, (_, f) => {
        const b = new Uint8Array(512 * 512 * 4);
        b.fill((f * 17) & 255);
        return b;
      });
      const apngMs = bench(30, (i) => {
        gl.bindTexture(gl.TEXTURE_2D, apTex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 512, 512, gl.RGBA, gl.UNSIGNED_BYTE, apFrames[i & 15]);
      });
      gl.deleteTexture(apTex);

      const stats = pmz.cvUploadStats();
      const gpuFxStats = pmz.cvGpuFxStats();
      gl.deleteTexture(tex);
      return { hudMs, fullMs, textMs, lightMs, multiLightMs, blurDirectMs, blurSurfMs, mode7Ms, apngMs, stats, gpuFxStats };
    }

    const base = runSuite(true, true, false, false);
    const opt = runSuite(true, true, true, true);
    console.log('[bench-heavy] A/B', JSON.stringify({ glRenderer: glInfo.glRenderer, hasBgra: glInfo.hasBgra, base, opt }));
  }

  gl.deleteBuffer(vbo);
  gl.deleteProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  pmz.shutdown();
}

main();
