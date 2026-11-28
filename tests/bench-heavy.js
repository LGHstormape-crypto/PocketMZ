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
      const stats = pmz.cvUploadStats();
      const gpuFxStats = pmz.cvGpuFxStats();
      gl.deleteTexture(tex);
      return { hudMs, fullMs, textMs, lightMs, multiLightMs, blurDirectMs, blurSurfMs, stats, gpuFxStats };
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
