'use strict';
// postproc.js - zero-overhead-when-off single-pass GLES2 post-processing shader (sharp, lcd, crt, cas)
const MODES = ['off', 'sharp', 'lcd', 'crt', 'cas'];

const VERTEX_SRC = [
  'attribute vec2 a_pos;',
  'varying vec2 v_uv;',
  'void main() {',
  '  v_uv = a_pos * 0.5 + 0.5;',
  '  gl_Position = vec4(a_pos, 0.0, 1.0);',
  '}',
].join('\n');

const PREC_HEADER = [
  '#ifdef GL_FRAGMENT_PRECISION_HIGH',
  'precision highp float;',
  '#else',
  'precision mediump float;',
  '#endif',
].join('\n');

function fragmentSource(mode) {
  if (mode === 'passthrough') {
    return [
      '#ifdef GL_FRAGMENT_PRECISION_HIGH',
      'precision highp float;',
      '#else',
      'precision mediump float;',
      '#endif',
      'uniform sampler2D u_tex;',
      'uniform vec2 uSrcSize;',
      'uniform vec2 uDstSize;',
      'varying vec2 v_uv;',
      'void main() {',
      '  vec2 src = max(uSrcSize, vec2(1.0));',
      '  vec2 texel = v_uv * src;',
      '  vec2 i = floor(texel - 0.5);',
      '  vec2 f = (texel - 0.5) - i;',
      '  vec2 scale = max(uDstSize / src, vec2(1.0));',
      '  vec2 sharpScale = max(scale * 1.5, vec2(2.0));',
      '  vec2 w = clamp((f - 0.5) * sharpScale + 0.5, 0.0, 1.0);',
      '  vec2 uv = (i + 0.5 + w) / src;',
      '  gl_FragColor = texture2D(u_tex, uv);',
      '}',
    ].join('\n');
  }
  if (mode === 'sharp') {
    return [
      PREC_HEADER,
      'uniform sampler2D u_tex;',
      'uniform vec2 u_texSize;',
      'uniform vec2 u_outSize;',
      'varying vec2 v_uv;',
      'void main() {',
      '  vec2 scale = max(vec2(1.0), floor(u_outSize / max(u_texSize, vec2(1.0)) + 0.5));',
      '  vec2 texel = v_uv * u_texSize;',
      '  vec2 fl = floor(texel);',
      '  vec2 fr = texel - fl;',
      '  vec2 w = clamp((fr - 0.5) * scale + 0.5, 0.0, 1.0);',
      '  vec2 uv = (fl + w) / u_texSize;',
      '  gl_FragColor = texture2D(u_tex, uv);',
      '}',
    ].join('\n');
  }
  if (mode === 'lcd') {
    return [
      PREC_HEADER,
      'uniform sampler2D u_tex;',
      'uniform vec2 u_texSize;',
      'uniform vec2 u_outSize;',
      'varying vec2 v_uv;',
      'void main() {',
      '  vec4 c = texture2D(u_tex, v_uv);',
      '  vec2 p = fract(v_uv * u_texSize);',
      '  float gx = smoothstep(0.0, 0.12, p.x) * (1.0 - smoothstep(0.88, 1.0, p.x));',
      '  float gy = smoothstep(0.0, 0.12, p.y) * (1.0 - smoothstep(0.88, 1.0, p.y));',
      '  float grid = mix(0.82, 1.0, gx * gy);',
      '  gl_FragColor = vec4(c.rgb * grid, c.a);',
      '}',
    ].join('\n');
  }
  if (mode === 'crt') {
    return [
      PREC_HEADER,
      'uniform sampler2D u_tex;',
      'uniform vec2 u_texSize;',
      'uniform vec2 u_outSize;',
      'varying vec2 v_uv;',
      'void main() {',
      '  vec4 c = texture2D(u_tex, v_uv);',
      '  float scan = 0.88 + 0.12 * cos(v_uv.y * u_texSize.y * 6.2831853);',
      '  vec2 d = v_uv - 0.5;',
      '  float vig = clamp(1.0 - dot(d, d) * 0.45, 0.7, 1.0);',
      '  gl_FragColor = vec4(c.rgb * scan * vig, c.a);',
      '}',
    ].join('\n');
  }
  if (mode === 'cas') {
    return [
      PREC_HEADER,
      'uniform sampler2D u_tex;',
      'uniform vec2 u_texSize;',
      'uniform vec2 u_outSize;',
      'varying vec2 v_uv;',
      'void main() {',
      '  vec2 px = 1.0 / max(u_texSize, vec2(1.0));',
      '  vec3 c = texture2D(u_tex, v_uv).rgb;',
      '  vec3 n = texture2D(u_tex, v_uv + vec2(0.0, -px.y)).rgb;',
      '  vec3 s = texture2D(u_tex, v_uv + vec2(0.0,  px.y)).rgb;',
      '  vec3 w = texture2D(u_tex, v_uv + vec2(-px.x, 0.0)).rgb;',
      '  vec3 e = texture2D(u_tex, v_uv + vec2( px.x, 0.0)).rgb;',
      '  vec3 mn = min(c, min(min(n, s), min(w, e)));',
      '  vec3 mx = max(c, max(max(n, s), max(w, e)));',
      '  vec3 sharp = clamp(c + (c - 0.25 * (n + s + w + e)) * 0.35, mn, mx);',
      '  gl_FragColor = vec4(sharp, 1.0);',
      '}',
    ].join('\n');
  }
  return null;
}

function create({ pmz, getGL, getDrawable, onLog = () => {} }) {
  let mode = 'off', shaderMode = 'off', scalePass = false, scaleSmooth = true;
  let fbo = 0, tex = 0, rb = 0, vbo = 0, ppVao = 0, prog = 0, vs = 0, fs = 0;
  let uTex = -1, uTexSize = -1, uOutSize = -1, uSrcSize = -1, uDstSize = -1;
  let texW = 0, texH = 0, texFilter = 0x2601, compiledMode = '';

  function currentVaoId(gl) {
    if (gl && gl._bound && gl._bound.vao) return gl._bound.vao._id || 0;
    if (gl && gl._hasVao && typeof pmz.getIntegerv === 'function') {
      try { return pmz.getIntegerv(0x85B5, 1)[0] || 0; } catch (_) {}
    }
    return 0;
  }

  function dispose() {
    const gl = getGL();
    if (gl) gl._defaultFboId = 0;
    if (ppVao) { try { if (typeof pmz.deleteVertexArray === 'function') pmz.deleteVertexArray(ppVao); } catch (_) {} ppVao = 0; }
    if (fbo) { try { pmz.deleteFramebuffer(fbo); } catch (_) {} fbo = 0; }
    if (tex) { try { pmz.deleteTexture(tex); } catch (_) {} tex = 0; }
    if (rb) { try { pmz.deleteRenderbuffer(rb); } catch (_) {} rb = 0; }
    if (vbo) { try { pmz.deleteBuffer(vbo); } catch (_) {} vbo = 0; }
    if (prog) { try { pmz.deleteProgram(prog); } catch (_) {} prog = 0; }
    if (vs) { try { pmz.deleteShader(vs); } catch (_) {} vs = 0; }
    if (fs) { try { pmz.deleteShader(fs); } catch (_) {} fs = 0; }
    texW = 0; texH = 0; compiledMode = '';
    uTex = -1; uTexSize = -1; uOutSize = -1; uSrcSize = -1; uDstSize = -1;
    if (gl) {
      if (!gl._fb) {
        try { pmz.bindFramebuffer(0x8D40, 0); } catch (_) {}
      }
      gl._clearFrames = 3;
      if (typeof gl._applyViewport === 'function') gl._applyViewport();
      if (typeof gl._applyScissor === 'function') gl._applyScissor();
    }
  }

  function ensureResources(gl, cw, ch) {
    const useVao = !!(gl && gl._hasVao && typeof pmz.createVertexArray === 'function' && typeof pmz.bindVertexArray === 'function');
    if (!vbo) {
      vbo = pmz.createBuffer();
      const prevAb = gl._bound && gl._bound.ab ? gl._bound.ab._id : 0;
      const prevVaoId = useVao ? currentVaoId(gl) : 0;
      if (useVao && !ppVao) {
        ppVao = pmz.createVertexArray();
        pmz.bindVertexArray(ppVao);
      }
      pmz.bindBuffer(0x8892, vbo);
      pmz.bufferData(0x8892, new Float32Array([-1, -1, 3, -1, -1, 3]), 0x88E4);
      if (ppVao) {
        pmz.enableVertexAttribArray(0);
        pmz.vertexAttribPointer(0, 2, 0x1406, false, 0, 0);
        pmz.bindVertexArray(prevVaoId);
      }
      pmz.bindBuffer(0x8892, prevAb);
    } else if (useVao && !ppVao) {
      const prevAb = gl._bound && gl._bound.ab ? gl._bound.ab._id : 0;
      const prevVaoId = currentVaoId(gl);
      ppVao = pmz.createVertexArray();
      pmz.bindVertexArray(ppVao);
      pmz.bindBuffer(0x8892, vbo);
      pmz.enableVertexAttribArray(0);
      pmz.vertexAttribPointer(0, 2, 0x1406, false, 0, 0);
      pmz.bindVertexArray(prevVaoId);
      pmz.bindBuffer(0x8892, prevAb);
    }
    if (compiledMode !== mode) {
      if (prog) { try { pmz.deleteProgram(prog); } catch (_) {} prog = 0; }
      if (vs) { try { pmz.deleteShader(vs); } catch (_) {} vs = 0; }
      if (fs) { try { pmz.deleteShader(fs); } catch (_) {} fs = 0; }
      const fsrc = fragmentSource(mode);
      if (!fsrc) return false;
      vs = pmz.createShader(0x8B31);
      pmz.shaderSource(vs, VERTEX_SRC);
      pmz.compileShader(vs);
      if (!pmz.getShaderParameter(vs, 0x8B81)) {
        onLog('postproc VS compile failed: ' + pmz.getShaderInfoLog(vs));
        dispose(); mode = 'off'; return false;
      }
      fs = pmz.createShader(0x8B30);
      pmz.shaderSource(fs, fsrc);
      pmz.compileShader(fs);
      if (!pmz.getShaderParameter(fs, 0x8B81)) {
        onLog('postproc FS compile failed (' + mode + '): ' + pmz.getShaderInfoLog(fs));
        dispose(); mode = 'off'; return false;
      }
      prog = pmz.createProgram();
      pmz.attachShader(prog, vs);
      pmz.attachShader(prog, fs);
      pmz.bindAttribLocation(prog, 0, 'a_pos');
      pmz.linkProgram(prog);
      if (!pmz.getProgramParameter(prog, 0x8B82)) {
        onLog('postproc link failed (' + mode + '): ' + pmz.getProgramInfoLog(prog));
        dispose(); mode = 'off'; return false;
      }
      uTex = pmz.getUniformLocation(prog, 'u_tex');
      uTexSize = pmz.getUniformLocation(prog, 'u_texSize');
      uOutSize = pmz.getUniformLocation(prog, 'u_outSize');
      uSrcSize = pmz.getUniformLocation(prog, 'uSrcSize');
      uDstSize = pmz.getUniformLocation(prog, 'uDstSize');
      compiledMode = mode;
    }
    if (!fbo || texW !== cw || texH !== ch) {
      const prevFb = gl._fb ? gl._fb._id : (gl._defaultFboId || 0);
      const prevActUnit = gl._activeUnit || 0;
      const prevTex = gl._bound && gl._bound.tex2d && gl._bound.tex2d[prevActUnit] ? gl._bound.tex2d[prevActUnit]._id : 0;
      const prevRb = gl._bound && gl._bound.rb ? gl._bound.rb._id : 0;
      if (!fbo) fbo = pmz.createFramebuffer();
      if (!tex) tex = pmz.createTexture();
      if (!rb) rb = pmz.createRenderbuffer();

      pmz.bindTexture(0x0DE1, tex);
      pmz.texParameteri(0x0DE1, 0x2801, 0x2601);
      pmz.texParameteri(0x0DE1, 0x2800, 0x2601);
      texFilter = 0x2601;
      pmz.texParameteri(0x0DE1, 0x2802, 0x812F);
      pmz.texParameteri(0x0DE1, 0x2803, 0x812F);
      pmz.texImage2D(0x0DE1, 0, 0x1908, cw, ch, 0, 0x1908, 0x1401, null);

      pmz.bindRenderbuffer(0x8D41, rb);
      pmz.renderbufferStorage(0x8D41, 0x8D48, cw, ch);

      pmz.bindFramebuffer(0x8D40, fbo);
      pmz.framebufferTexture2D(0x8D40, 0x8CE0, 0x0DE1, tex, 0);
      pmz.framebufferRenderbuffer(0x8D40, 0x8D20, 0x8D41, rb);
      const prevCc = Array.isArray(gl._clearColor) ? gl._clearColor : [0, 0, 0, 1];
      if (typeof pmz.clearColor === 'function') pmz.clearColor(0, 0, 0, 1);
      if (typeof pmz.clear === 'function') pmz.clear(0x4000 | 0x0400);
      if (typeof pmz.clearColor === 'function') pmz.clearColor(prevCc[0], prevCc[1], prevCc[2], prevCc[3]);

      pmz.bindRenderbuffer(0x8D41, prevRb);
      pmz.bindTexture(0x0DE1, prevTex);
      pmz.bindFramebuffer(0x8D40, prevFb);
      texW = cw; texH = ch;
    }
    gl._defaultFboId = fbo;
    if (typeof gl._applyViewport === 'function') gl._applyViewport();
    if (typeof gl._applyScissor === 'function') gl._applyScissor();
    return true;
  }

  const updateEffMode = () => {
    const next = shaderMode !== 'off' ? shaderMode : (scalePass ? 'passthrough' : 'off');
    if (next === mode) return mode;
    mode = next;
    if (mode === 'off') dispose();
    return mode;
  };
  const api = {
    get mode() { return mode; },
    get shaderMode() { return shaderMode; },
    get scalePass() { return scalePass; },
    get active() { return mode !== 'off'; },
    setMode(m) {
      shaderMode = (m !== 'passthrough' && MODES.includes(m)) ? m : 'off';
      return updateEffMode();
    },
    setScalePass(on, smooth) {
      scalePass = !!on;
      if (smooth !== undefined) scaleSmooth = !!smooth;
      return updateEffMode();
    },
    beginFrame() {
      if (mode === 'off') return false;
      const gl = getGL();
      if (!gl || !gl.canvas) return false;
      const cw = Math.max(1, gl.canvas.width | 0);
      const ch = Math.max(1, gl.canvas.height | 0);
      if (!ensureResources(gl, cw, ch)) return false;
      if (!gl._fb) {
        pmz.bindFramebuffer(0x8D40, fbo);
      }
      return true;
    },
    present() {
      if (mode === 'off' || !fbo || !prog) return false;
      const gl = getGL();
      if (!gl || !gl.canvas) return false;
      const dr = getDrawable ? getDrawable() : { width: 640, height: 480 };
      const dw = dr.width || 640, dh = dr.height || 480;
      const cw = texW || gl.canvas.width || 640, ch = texH || gl.canvas.height || 480;
      const drRect = gl._displayRect ? gl._displayRect() : null;
      const m = gl._map(0, 0, cw, ch);
      const wantFilter = mode === 'passthrough'
        ? (scaleSmooth ? 0x2601 : 0x2600)
        : ((drRect && drRect.sampling === 'nearest') ? 0x2600 : 0x2601);

      const prevFb = gl._fb ? gl._fb._id : (gl._defaultFboId || 0);
      const prevProg = gl._bound && gl._bound.prog ? gl._bound.prog._id : 0;
      const prevAb = gl._bound && gl._bound.ab ? gl._bound.ab._id : 0;
      const canBindVao = typeof pmz.bindVertexArray === 'function';
      const useVao = !!(gl._hasVao && canBindVao);
      const prevVaoId = useVao ? currentVaoId(gl) : 0;
      const prevActUnit = gl._activeUnit || 0;
      pmz.activeTexture(0x84C0);
      const prevTex0 = gl._bound && gl._bound.tex2d && gl._bound.tex2d[0] ? gl._bound.tex2d[0]._id : 0;
      const hasCap = typeof gl.isEnabled === 'function';
      const prevScissor = hasCap ? gl.isEnabled(0x0C11) : pmz.isEnabled(0x0C11);
      const prevBlend = hasCap ? gl.isEnabled(0x0BE2) : pmz.isEnabled(0x0BE2);
      const prevDepth = hasCap ? gl.isEnabled(0x0B71) : pmz.isEnabled(0x0B71);
      const prevStencil = hasCap ? gl.isEnabled(0x0B90) : pmz.isEnabled(0x0B90);
      const prevCull = hasCap ? gl.isEnabled(0x0B44) : pmz.isEnabled(0x0B44);
      const prevColorMask = Array.isArray(gl._colorMask) ? gl._colorMask.slice(0, 4) : [true, true, true, true];
      const prevClearColor = Array.isArray(gl._clearColor) ? gl._clearColor.slice(0, 4) : [0, 0, 0, 1];

      pmz.bindFramebuffer(0x8D40, 0);
      const reg = gl._panelRegion;
      if (reg) {
        pmz.enable(0x0C11);
        pmz.scissor(Math.round(reg.x), Math.round(reg.glY), Math.round(reg.width), Math.round(reg.height));
      } else if (prevScissor) {
        pmz.disable(0x0C11);
      }
      if (prevBlend) pmz.disable(0x0BE2);
      if (prevDepth) pmz.disable(0x0B71);
      if (prevStencil) pmz.disable(0x0B90);
      if (prevCull) pmz.disable(0x0B44);
      if (typeof pmz.colorMask === 'function') pmz.colorMask(true, true, true, true);

      if (reg) {
        pmz.viewport(Math.round(reg.x), Math.round(reg.glY), Math.round(reg.width), Math.round(reg.height));
      } else {
        pmz.viewport(0, 0, dw, dh);
      }
      pmz.clearColor(0, 0, 0, 1);
      pmz.clear(0x4000);
      pmz.clearColor(prevClearColor[0], prevClearColor[1], prevClearColor[2], prevClearColor[3]);

      pmz.viewport(m[0], m[1], m[2], m[3]);
      pmz.useProgram(prog);
      pmz.bindTexture(0x0DE1, tex);
      if (texFilter !== wantFilter) {
        pmz.texParameteri(0x0DE1, 0x2801, wantFilter);
        pmz.texParameteri(0x0DE1, 0x2800, wantFilter);
        texFilter = wantFilter;
      }
      if (uTex >= 0) pmz.uniform1i(uTex, 0);
      if (uTexSize >= 0) pmz.uniform2f(uTexSize, cw, ch);
      if (uOutSize >= 0) pmz.uniform2f(uOutSize, m[2], m[3]);
      if (uSrcSize >= 0) pmz.uniform2f(uSrcSize, cw, ch);
      if (uDstSize >= 0) pmz.uniform2f(uDstSize, m[2], m[3]);

      const curVaoObj = (gl._bound && gl._bound.vao) ? gl._bound.vao : gl._defVao;
      const prevAttr0En = !!(curVaoObj && curVaoObj._attribEnabled && curVaoObj._attribEnabled[0]);
      const prevAttr0 = (curVaoObj && curVaoObj._attribState) ? curVaoObj._attribState[0] : null;

      if (useVao && ppVao) {
        pmz.bindVertexArray(ppVao);
      } else {
        if (canBindVao && (useVao || prevVaoId)) pmz.bindVertexArray(0);
        pmz.bindBuffer(0x8892, vbo);
        pmz.enableVertexAttribArray(0);
        pmz.vertexAttribPointer(0, 2, 0x1406, false, 0, 0);
      }
      pmz.drawArrays(0x0004, 0, 3);

      if (useVao && ppVao) {
        pmz.bindVertexArray(prevVaoId);
      } else {
        if (prevAttr0 && prevAttr0.buf && !prevAttr0.buf._deleted && prevAttr0.buf._id) {
          pmz.bindBuffer(0x8892, prevAttr0.buf._id);
          pmz.vertexAttribPointer(0, prevAttr0.size, prevAttr0.type, prevAttr0.normalized, prevAttr0.stride, prevAttr0.offset);
        }
        if (!prevAttr0En && typeof pmz.disableVertexAttribArray === 'function') {
          pmz.disableVertexAttribArray(0);
        }
      }
      pmz.bindBuffer(0x8892, prevAb);
      pmz.bindTexture(0x0DE1, prevTex0);
      pmz.activeTexture(0x84C0 + prevActUnit);
      pmz.useProgram(prevProg);
      if (prevColorMask && typeof pmz.colorMask === 'function') {
        pmz.colorMask(!!prevColorMask[0], !!prevColorMask[1], !!prevColorMask[2], !!prevColorMask[3]);
      }
      if (prevCull) pmz.enable(0x0B44);
      if (prevScissor) pmz.enable(0x0C11);
      else if (reg) pmz.disable(0x0C11);
      if (prevBlend) pmz.enable(0x0BE2);
      if (prevDepth) pmz.enable(0x0B71);
      if (prevStencil) pmz.enable(0x0B90);
      pmz.bindFramebuffer(0x8D40, prevFb);
      gl._applyViewport();
      gl._applyScissor();
      return true;
    },
    dispose,
  };
  return api;
}

module.exports = { MODES, VERTEX_SRC, fragmentSource, create };
