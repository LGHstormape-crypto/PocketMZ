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
    assert.strictEqual(pmz.getError(), 0, 'no GL errors');
    gl.deleteTexture(tex);
    console.log('[bench-heavy] verify OK', JSON.stringify(st));
  }

  if (doAb) {
    function runSuite(bgra, dirty) {
      pmz.cvSetUploadOpts(bgra, dirty);
      pmz.cvResetUploadStats();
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
      const stats = pmz.cvUploadStats();
      gl.deleteTexture(tex);
      return { hudMs, fullMs, textMs, lightMs, stats };
    }

    const base = runSuite(false, false);
    const opt = runSuite(true, true);
    console.log('[bench-heavy] A/B', JSON.stringify({ glRenderer: glInfo.glRenderer, hasBgra: glInfo.hasBgra, base, opt }));
  }

  gl.deleteBuffer(vbo);
  gl.deleteProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  pmz.shutdown();
}

main();
