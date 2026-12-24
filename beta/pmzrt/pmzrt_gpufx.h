// pmzrt_gpufx.h - GLES2 zero-readback radial-gradient lighting & Dual-Pass Kawase blur.
// Included by pmzrt_canvas.c (after CvStop/GpuOp definitions and with pmzrt_gl.h + g_inited/g_has_vao in scope).
#ifndef PMZRT_GPUFX_H
#define PMZRT_GPUFX_H

#ifndef GL_VERTEX_ARRAY_BINDING
#define GL_VERTEX_ARRAY_BINDING 0x85B5
#endif
#ifndef GL_VERTEX_ATTRIB_ARRAY_BUFFER_BINDING
#define GL_VERTEX_ATTRIB_ARRAY_BUFFER_BINDING 0x889F
#endif
#ifndef GL_BLEND_EQUATION_RGB
#define GL_BLEND_EQUATION_RGB 0x8009
#endif
#ifndef GL_BLEND_EQUATION_ALPHA
#define GL_BLEND_EQUATION_ALPHA 0x883D
#endif
#ifndef GL_BLEND_SRC_RGB
#define GL_BLEND_SRC_RGB 0x80C9
#endif
#ifndef GL_BLEND_DST_RGB
#define GL_BLEND_DST_RGB 0x80C8
#endif
#ifndef GL_BLEND_SRC_ALPHA
#define GL_BLEND_SRC_ALPHA 0x80CB
#endif
#ifndef GL_BLEND_DST_ALPHA
#define GL_BLEND_DST_ALPHA 0x80CA
#endif

#define GPUFX_MAX_MIPS 5

static double g_fxRadialFrames, g_fxRadialOps, g_fxBlurGpu, g_fxBlurCpu, g_fxBlurZeroReadback, g_fxFallbacks;

typedef struct {
  int inited, failed;
  GLuint fbo, vbo, vao;
  GLuint solidProg, radialProg, downProg, upProg, blitProg;
  // solidProg uniforms
  GLint sRect, sCanvas, sColor, sClip;
  // radialProg uniforms
  GLint rRect, rCanvas, rC0, rC1, rR0, rR1, rConcentric, rAlpha, rNStops, rStopPos, rStopCol, rClip;
  // kawase down/up uniforms
  GLint dTex, dHp, dZero;
  GLint uTex, uHp;
  // blitProg uniforms
  GLint bQx, bQy, bCanvas, bUv, bTex, bAlpha;
  // scratch mip chain + surfTex
  GLuint mipTex[GPUFX_MAX_MIPS];
  int mipW[GPUFX_MAX_MIPS], mipH[GPUFX_MAX_MIPS];
  GLuint surfTex;
  int surfW, surfH;
  uint8_t *readBuf;
  size_t readCap;
} GpuFxCtx;

static GpuFxCtx g_fx;

typedef struct {
  GLint fb, prog, abuf, vao, activeTex, tex0;
  GLint vp[4];
  GLboolean scissor, depth, stencil, cull, blend;
  GLint bSrcRgb, bDstRgb, bSrcA, bDstA, bEqRgb, bEqA;
  GLboolean colorMask[4];
  GLfloat clearCol[4];
  GLint unpackAlign, packAlign;
  // Attrib 0 backup when VAO is unavailable or default VAO (0) is bound
  GLint a0Saved;
  GLint a0Enabled, a0Size, a0Type, a0Norm, a0Stride, a0Buf;
  void *a0Ptr;
} GpuFxState;

static void gpufx_state_save(GpuFxState *s) {
  memset(s, 0, sizeof *s);
  glGetIntegerv(GL_FRAMEBUFFER_BINDING, &s->fb);
  glGetIntegerv(GL_CURRENT_PROGRAM, &s->prog);
  glGetIntegerv(GL_ARRAY_BUFFER_BINDING, &s->abuf);
  if (g_has_vao) glGetIntegerv(GL_VERTEX_ARRAY_BINDING, &s->vao);
  if (!g_has_vao || s->vao == 0) {
    s->a0Saved = 1;
    glGetVertexAttribiv(0, GL_VERTEX_ATTRIB_ARRAY_ENABLED, &s->a0Enabled);
    glGetVertexAttribiv(0, GL_VERTEX_ATTRIB_ARRAY_SIZE, &s->a0Size);
    glGetVertexAttribiv(0, GL_VERTEX_ATTRIB_ARRAY_TYPE, &s->a0Type);
    glGetVertexAttribiv(0, GL_VERTEX_ATTRIB_ARRAY_NORMALIZED, &s->a0Norm);
    glGetVertexAttribiv(0, GL_VERTEX_ATTRIB_ARRAY_STRIDE, &s->a0Stride);
    glGetVertexAttribiv(0, GL_VERTEX_ATTRIB_ARRAY_BUFFER_BINDING, &s->a0Buf);
    glGetVertexAttribPointerv(0, GL_VERTEX_ATTRIB_ARRAY_POINTER, &s->a0Ptr);
  }
  glGetIntegerv(GL_ACTIVE_TEXTURE, &s->activeTex);
  glActiveTexture(GL_TEXTURE0);
  glGetIntegerv(GL_TEXTURE_BINDING_2D, &s->tex0);
  glGetIntegerv(GL_VIEWPORT, s->vp);
  s->scissor = glIsEnabled(GL_SCISSOR_TEST);
  s->depth = glIsEnabled(GL_DEPTH_TEST);
  s->stencil = glIsEnabled(GL_STENCIL_TEST);
  s->cull = glIsEnabled(GL_CULL_FACE);
  s->blend = glIsEnabled(GL_BLEND);
  glGetIntegerv(GL_BLEND_SRC_RGB, &s->bSrcRgb);
  glGetIntegerv(GL_BLEND_DST_RGB, &s->bDstRgb);
  glGetIntegerv(GL_BLEND_SRC_ALPHA, &s->bSrcA);
  glGetIntegerv(GL_BLEND_DST_ALPHA, &s->bDstA);
  glGetIntegerv(GL_BLEND_EQUATION_RGB, &s->bEqRgb);
  glGetIntegerv(GL_BLEND_EQUATION_ALPHA, &s->bEqA);
  glGetBooleanv(GL_COLOR_WRITEMASK, s->colorMask);
  glGetFloatv(GL_COLOR_CLEAR_VALUE, s->clearCol);
  glGetIntegerv(GL_UNPACK_ALIGNMENT, &s->unpackAlign);
  glGetIntegerv(GL_PACK_ALIGNMENT, &s->packAlign);
}

static void gpufx_state_restore(const GpuFxState *s) {
  glBindFramebuffer(GL_FRAMEBUFFER, (GLuint)s->fb);
  glUseProgram((GLuint)s->prog);
  if (g_has_vao) glBindVertexArray((GLuint)s->vao);
  if (s->a0Saved) {
    glBindBuffer(GL_ARRAY_BUFFER, (GLuint)s->a0Buf);
    glVertexAttribPointer(0, s->a0Size > 0 ? s->a0Size : 4, s->a0Type ? (GLenum)s->a0Type : GL_FLOAT,
                          s->a0Norm ? GL_TRUE : GL_FALSE, s->a0Stride, s->a0Ptr);
    if (s->a0Enabled) glEnableVertexAttribArray(0);
    else glDisableVertexAttribArray(0);
  }
  glBindBuffer(GL_ARRAY_BUFFER, (GLuint)s->abuf);
  glActiveTexture(GL_TEXTURE0);
  glBindTexture(GL_TEXTURE_2D, (GLuint)s->tex0);
  glActiveTexture((GLenum)s->activeTex);
  glViewport(s->vp[0], s->vp[1], s->vp[2], s->vp[3]);
  if (s->scissor) glEnable(GL_SCISSOR_TEST); else glDisable(GL_SCISSOR_TEST);
  if (s->depth) glEnable(GL_DEPTH_TEST); else glDisable(GL_DEPTH_TEST);
  if (s->stencil) glEnable(GL_STENCIL_TEST); else glDisable(GL_STENCIL_TEST);
  if (s->cull) glEnable(GL_CULL_FACE); else glDisable(GL_CULL_FACE);
  if (s->blend) glEnable(GL_BLEND); else glDisable(GL_BLEND);
  glBlendFuncSeparate((GLenum)s->bSrcRgb, (GLenum)s->bDstRgb, (GLenum)s->bSrcA, (GLenum)s->bDstA);
  glBlendEquationSeparate((GLenum)s->bEqRgb, (GLenum)s->bEqA);
  glColorMask(s->colorMask[0], s->colorMask[1], s->colorMask[2], s->colorMask[3]);
  glClearColor(s->clearCol[0], s->clearCol[1], s->clearCol[2], s->clearCol[3]);
  glPixelStorei(GL_UNPACK_ALIGNMENT, s->unpackAlign > 0 ? s->unpackAlign : 4);
  glPixelStorei(GL_PACK_ALIGNMENT, s->packAlign > 0 ? s->packAlign : 4);
}

static GLuint gpufx_compile(GLenum type, const char *src) {
  GLuint sh = glCreateShader(type);
  if (!sh) return 0;
  glShaderSource(sh, 1, &src, NULL);
  glCompileShader(sh);
  GLint ok = 0;
  glGetShaderiv(sh, GL_COMPILE_STATUS, &ok);
  if (!ok) {
    glDeleteShader(sh);
    return 0;
  }
  return sh;
}

static GLuint gpufx_link(const char *vsrc, const char *fsrc) {
  GLuint vs = gpufx_compile(GL_VERTEX_SHADER, vsrc);
  GLuint fs = gpufx_compile(GL_FRAGMENT_SHADER, fsrc);
  if (!vs || !fs) {
    if (vs) glDeleteShader(vs);
    if (fs) glDeleteShader(fs);
    return 0;
  }
  GLuint p = glCreateProgram();
  if (!p) { glDeleteShader(vs); glDeleteShader(fs); return 0; }
  glAttachShader(p, vs);
  glAttachShader(p, fs);
  glBindAttribLocation(p, 0, "a_pos");
  glLinkProgram(p);
  glDeleteShader(vs);
  glDeleteShader(fs);
  GLint ok = 0;
  glGetProgramiv(p, GL_LINK_STATUS, &ok);
  if (!ok) {
    glDeleteProgram(p);
    return 0;
  }
  return p;
}

static void gpufx_shutdown(void) {
  if (!g_fx.inited) return;
  if (g_inited) {
    if (g_fx.solidProg) glDeleteProgram(g_fx.solidProg);
    if (g_fx.radialProg) glDeleteProgram(g_fx.radialProg);
    if (g_fx.downProg) glDeleteProgram(g_fx.downProg);
    if (g_fx.upProg) glDeleteProgram(g_fx.upProg);
    if (g_fx.blitProg) glDeleteProgram(g_fx.blitProg);
    if (g_fx.vbo) glDeleteBuffers(1, &g_fx.vbo);
    if (g_fx.vao && g_has_vao) glDeleteVertexArrays(1, &g_fx.vao);
    if (g_fx.fbo) glDeleteFramebuffers(1, &g_fx.fbo);
    for (int i = 0; i < GPUFX_MAX_MIPS; i++) {
      if (g_fx.mipTex[i]) glDeleteTextures(1, &g_fx.mipTex[i]);
    }
    if (g_fx.surfTex) glDeleteTextures(1, &g_fx.surfTex);
  }
  free(g_fx.readBuf);
  memset(&g_fx, 0, sizeof g_fx);
}

static int gpufx_init(void) {
  if (g_fx.inited) return !g_fx.failed;
  if (!g_inited) return 0;
  g_fx.inited = 1;

  static const char *QUAD_RECT_VS =
    "attribute vec2 a_pos;\n"
    "uniform vec4 u_rect;\n"
    "uniform vec2 u_canvas;\n"
    "void main() {\n"
    "  vec2 px = u_rect.xy + a_pos * u_rect.zw;\n"
    "  gl_Position = vec4((px / u_canvas) * 2.0 - 1.0, 0.0, 1.0);\n"
    "}\n";

  static const char *SOLID_FS =
    "#ifdef GL_FRAGMENT_PRECISION_HIGH\n"
    "precision highp float;\n"
    "#else\n"
    "precision mediump float;\n"
    "#endif\n"
    "uniform vec4 u_color;\n"
    "uniform vec3 u_clip;\n"
    "void main() {\n"
    "  if (u_clip.z > 0.0 && length(gl_FragCoord.xy - u_clip.xy) > u_clip.z) discard;\n"
    "  gl_FragColor = u_color;\n"
    "}\n";

  static const char *RADIAL_FS =
    "#ifdef GL_FRAGMENT_PRECISION_HIGH\n"
    "precision highp float;\n"
    "#else\n"
    "precision mediump float;\n"
    "#endif\n"
    "uniform vec2 u_c0, u_c1;\n"
    "uniform float u_r0, u_r1, u_concentric, u_alpha;\n"
    "uniform int u_nstops;\n"
    "uniform float u_stopPos[8];\n"
    "uniform vec4 u_stopCol[8];\n"
    "uniform vec3 u_clip;\n"
    "void main() {\n"
    "  vec2 p = gl_FragCoord.xy;\n"
    "  if (u_clip.z > 0.0 && length(p - u_clip.xy) > u_clip.z) discard;\n"
    "  float t = 0.0;\n"
    "  if (u_concentric > 0.5) {\n"
    "    t = (length(p - u_c0) - u_r0) / max(u_r1 - u_r0, 1e-6);\n"
    "  } else {\n"
    "    vec2 cd = u_c1 - u_c0;\n"
    "    float dr = u_r1 - u_r0;\n"
    "    vec2 pd = p - u_c0;\n"
    "    float A = dot(cd, cd) - dr * dr;\n"
    "    float B = dot(pd, cd) + u_r0 * dr;\n"
    "    float C = dot(pd, pd) - u_r0 * u_r0;\n"
    "    if (abs(A) < 1e-5) {\n"
    "      if (abs(B) < 1e-6) discard;\n"
    "      t = C / (2.0 * B);\n"
    "      if (u_r0 + t * dr < 0.0) discard;\n"
    "    } else {\n"
    "      float disc = B * B - A * C;\n"
    "      if (disc < 0.0) discard;\n"
    "      float sq = sqrt(disc);\n"
    "      float t1 = (B + sq) / A;\n"
    "      float t2 = (B - sq) / A;\n"
    "      float tmax = max(t1, t2);\n"
    "      float tmin = min(t1, t2);\n"
    "      if (u_r0 + tmax * dr >= 0.0) t = tmax;\n"
    "      else if (u_r0 + tmin * dr >= 0.0) t = tmin;\n"
    "      else discard;\n"
    "    }\n"
    "  }\n"
    "  t = clamp(t, 0.0, 1.0);\n"
    "  vec4 col = u_stopCol[0];\n"
    "  if (t > u_stopPos[0]) {\n"
    "    for (int i = 1; i < 8; i++) {\n"
    "      if (i < u_nstops) {\n"
    "        float p0 = u_stopPos[i - 1];\n"
    "        float p1 = u_stopPos[i];\n"
    "        if (t <= p1) {\n"
    "          float f = (p1 <= p0) ? step(p1, t) : clamp((t - p0) / (p1 - p0), 0.0, 1.0);\n"
    "          col = mix(u_stopCol[i - 1], u_stopCol[i], f);\n"
    "          break;\n"
    "        }\n"
    "        col = u_stopCol[i];\n"
    "      }\n"
    "    }\n"
    "  }\n"
    "  float a = col.a * u_alpha;\n"
    "  gl_FragColor = vec4(col.rgb * a, a);\n"
    "}\n";

  static const char *FULL_VS =
    "attribute vec2 a_pos;\n"
    "varying vec2 v_uv;\n"
    "void main() {\n"
    "  v_uv = a_pos;\n"
    "  gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0);\n"
    "}\n";

  static const char *KAWASE_DOWN_FS =
    "#ifdef GL_FRAGMENT_PRECISION_HIGH\n"
    "precision highp float;\n"
    "#else\n"
    "precision mediump float;\n"
    "#endif\n"
    "uniform sampler2D u_tex;\n"
    "uniform vec2 u_hp;\n"
    "uniform float u_zero;\n"
    "varying vec2 v_uv;\n"
    "vec4 sampleSafe(vec2 uv) {\n"
    "  vec4 c = texture2D(u_tex, clamp(uv, 0.0, 1.0));\n"
    "  if (u_zero > 0.5 && (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0)) return vec4(0.0);\n"
    "  return c;\n"
    "}\n"
    "void main() {\n"
    "  vec4 sum = sampleSafe(v_uv) * 4.0;\n"
    "  sum += sampleSafe(v_uv - u_hp);\n"
    "  sum += sampleSafe(v_uv + u_hp);\n"
    "  sum += sampleSafe(v_uv + vec2(u_hp.x, -u_hp.y));\n"
    "  sum += sampleSafe(v_uv + vec2(-u_hp.x, u_hp.y));\n"
    "  gl_FragColor = sum * 0.125;\n"
    "}\n";

  static const char *KAWASE_UP_FS =
    "#ifdef GL_FRAGMENT_PRECISION_HIGH\n"
    "precision highp float;\n"
    "#else\n"
    "precision mediump float;\n"
    "#endif\n"
    "uniform sampler2D u_tex;\n"
    "uniform vec2 u_hp;\n"
    "varying vec2 v_uv;\n"
    "void main() {\n"
    "  vec4 sum = texture2D(u_tex, v_uv + vec2(-u_hp.x * 2.0, 0.0));\n"
    "  sum += texture2D(u_tex, v_uv + vec2(u_hp.x * 2.0, 0.0));\n"
    "  sum += texture2D(u_tex, v_uv + vec2(0.0, -u_hp.y * 2.0));\n"
    "  sum += texture2D(u_tex, v_uv + vec2(0.0, u_hp.y * 2.0));\n"
    "  sum += texture2D(u_tex, v_uv + vec2(-u_hp.x, u_hp.y)) * 2.0;\n"
    "  sum += texture2D(u_tex, v_uv + vec2(u_hp.x, u_hp.y)) * 2.0;\n"
    "  sum += texture2D(u_tex, v_uv + vec2(-u_hp.x, -u_hp.y)) * 2.0;\n"
    "  sum += texture2D(u_tex, v_uv + vec2(u_hp.x, -u_hp.y)) * 2.0;\n"
    "  gl_FragColor = sum / 12.0;\n"
    "}\n";

  static const char *BLIT_VS =
    "attribute vec2 a_pos;\n"
    "uniform vec4 u_qx, u_qy, u_uv;\n"
    "uniform vec2 u_canvas;\n"
    "varying vec2 v_uv;\n"
    "void main() {\n"
    "  float topX = mix(u_qx.x, u_qx.y, a_pos.x);\n"
    "  float botX = mix(u_qx.z, u_qx.w, a_pos.x);\n"
    "  float topY = mix(u_qy.x, u_qy.y, a_pos.x);\n"
    "  float botY = mix(u_qy.z, u_qy.w, a_pos.x);\n"
    "  vec2 px = vec2(mix(topX, botX, a_pos.y), mix(topY, botY, a_pos.y));\n"
    "  v_uv = u_uv.xy + a_pos * u_uv.zw;\n"
    "  gl_Position = vec4((px / u_canvas) * 2.0 - 1.0, 0.0, 1.0);\n"
    "}\n";

  static const char *BLIT_FS =
    "#ifdef GL_FRAGMENT_PRECISION_HIGH\n"
    "precision highp float;\n"
    "#else\n"
    "precision mediump float;\n"
    "#endif\n"
    "uniform sampler2D u_tex;\n"
    "uniform float u_alpha;\n"
    "varying vec2 v_uv;\n"
    "void main() {\n"
    "  vec4 c = texture2D(u_tex, v_uv);\n"
    "  gl_FragColor = vec4(c.b, c.g, c.r, c.a) * u_alpha;\n"
    "}\n";

  g_fx.solidProg = gpufx_link(QUAD_RECT_VS, SOLID_FS);
  g_fx.radialProg = gpufx_link(QUAD_RECT_VS, RADIAL_FS);
  g_fx.downProg = gpufx_link(FULL_VS, KAWASE_DOWN_FS);
  g_fx.upProg = gpufx_link(FULL_VS, KAWASE_UP_FS);
  g_fx.blitProg = gpufx_link(BLIT_VS, BLIT_FS);
  if (!g_fx.solidProg || !g_fx.radialProg || !g_fx.downProg || !g_fx.upProg || !g_fx.blitProg) {
    g_fx.failed = 1;
    return 0;
  }

  g_fx.sRect = glGetUniformLocation(g_fx.solidProg, "u_rect");
  g_fx.sCanvas = glGetUniformLocation(g_fx.solidProg, "u_canvas");
  g_fx.sColor = glGetUniformLocation(g_fx.solidProg, "u_color");
  g_fx.sClip = glGetUniformLocation(g_fx.solidProg, "u_clip");

  g_fx.rRect = glGetUniformLocation(g_fx.radialProg, "u_rect");
  g_fx.rCanvas = glGetUniformLocation(g_fx.radialProg, "u_canvas");
  g_fx.rC0 = glGetUniformLocation(g_fx.radialProg, "u_c0");
  g_fx.rC1 = glGetUniformLocation(g_fx.radialProg, "u_c1");
  g_fx.rR0 = glGetUniformLocation(g_fx.radialProg, "u_r0");
  g_fx.rR1 = glGetUniformLocation(g_fx.radialProg, "u_r1");
  g_fx.rConcentric = glGetUniformLocation(g_fx.radialProg, "u_concentric");
  g_fx.rAlpha = glGetUniformLocation(g_fx.radialProg, "u_alpha");
  g_fx.rNStops = glGetUniformLocation(g_fx.radialProg, "u_nstops");
  g_fx.rStopPos = glGetUniformLocation(g_fx.radialProg, "u_stopPos");
  g_fx.rStopCol = glGetUniformLocation(g_fx.radialProg, "u_stopCol");
  g_fx.rClip = glGetUniformLocation(g_fx.radialProg, "u_clip");

  g_fx.dTex = glGetUniformLocation(g_fx.downProg, "u_tex");
  g_fx.dHp = glGetUniformLocation(g_fx.downProg, "u_hp");
  g_fx.dZero = glGetUniformLocation(g_fx.downProg, "u_zero");

  g_fx.uTex = glGetUniformLocation(g_fx.upProg, "u_tex");
  g_fx.uHp = glGetUniformLocation(g_fx.upProg, "u_hp");

  g_fx.bQx = glGetUniformLocation(g_fx.blitProg, "u_qx");
  g_fx.bQy = glGetUniformLocation(g_fx.blitProg, "u_qy");
  g_fx.bCanvas = glGetUniformLocation(g_fx.blitProg, "u_canvas");
  g_fx.bUv = glGetUniformLocation(g_fx.blitProg, "u_uv");
  g_fx.bTex = glGetUniformLocation(g_fx.blitProg, "u_tex");
  g_fx.bAlpha = glGetUniformLocation(g_fx.blitProg, "u_alpha");

  static const float kQuad[8] = { 0.f, 0.f, 1.f, 0.f, 0.f, 1.f, 1.f, 1.f };
  glGenBuffers(1, &g_fx.vbo);
  glGenFramebuffers(1, &g_fx.fbo);
  if (g_has_vao) glGenVertexArrays(1, &g_fx.vao);

  GpuFxState st;
  gpufx_state_save(&st);
  if (g_has_vao && g_fx.vao) glBindVertexArray(g_fx.vao);
  glBindBuffer(GL_ARRAY_BUFFER, g_fx.vbo);
  glBufferData(GL_ARRAY_BUFFER, sizeof kQuad, kQuad, GL_STATIC_DRAW);
  if (g_has_vao && g_fx.vao) {
    glEnableVertexAttribArray(0);
    glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 0, 0);
  }
  gpufx_state_restore(&st);
  return 1;
}

static void gpufx_bind_quad(void) {
  if (g_has_vao && g_fx.vao) {
    glBindVertexArray(g_fx.vao);
  } else {
    glBindBuffer(GL_ARRAY_BUFFER, g_fx.vbo);
    glEnableVertexAttribArray(0);
    glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 0, 0);
  }
}

static void gpufx_set_blend(int blendOp) {
  if (blendOp == GPU_BLEND_SOURCE) {
    glDisable(GL_BLEND);
    return;
  }
  glEnable(GL_BLEND);
  glBlendEquationSeparate(GL_FUNC_ADD, GL_FUNC_ADD);
  if (blendOp == GPU_BLEND_ADD) {
    glBlendFuncSeparate(GL_ONE, GL_ONE, GL_ONE, GL_ONE);
  } else if (blendOp == GPU_BLEND_DEST_OUT) {
    glBlendFuncSeparate(GL_ZERO, GL_ONE_MINUS_SRC_ALPHA, GL_ZERO, GL_ONE_MINUS_SRC_ALPHA);
  } else {
    glBlendFuncSeparate(GL_ONE, GL_ONE_MINUS_SRC_ALPHA, GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
  }
}

static int gpufx_ensure_mip(int idx, int w, int h) {
  if (idx < 0 || idx >= GPUFX_MAX_MIPS) return 0;
  if (!g_fx.mipTex[idx]) {
    glGenTextures(1, &g_fx.mipTex[idx]);
    glBindTexture(GL_TEXTURE_2D, g_fx.mipTex[idx]);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    g_fx.mipW[idx] = 0; g_fx.mipH[idx] = 0;
  } else {
    glBindTexture(GL_TEXTURE_2D, g_fx.mipTex[idx]);
  }
  if (g_fx.mipW[idx] != w || g_fx.mipH[idx] != h) {
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    g_fx.mipW[idx] = w; g_fx.mipH[idx] = h;
  }
  return 1;
}

// Assumes GL state is already saved, texture unit 0 is active, and g_fx.fbo + quad are ready.
static int gpufx_kawase_tex_inplace(GLuint texId, int w, int h, float sigma) {
  if (!texId || w < 2 || h < 2 || sigma < 0.3f) return 0;
  int levels;
  float off;
  if (sigma < 1.5f) { levels = 1; off = sigma * 0.6f; }
  else if (sigma < 4.0f) { levels = 2; off = sigma * 0.35f; }
  else if (sigma < 10.0f) { levels = 3; off = sigma * 0.25f; }
  else { levels = 4; off = fminf(sigma * 0.2f, 4.0f); }
  if (off < 0.35f) off = 0.35f;

  int mw[GPUFX_MAX_MIPS], mh[GPUFX_MAX_MIPS];
  int cw = w, ch = h, used = 0;
  for (int i = 0; i < levels; i++) {
    int nw = cw / 2, nh = ch / 2;
    if (nw < 4 || nh < 4) break;
    mw[i] = nw; mh[i] = nh;
    cw = nw; ch = nh;
    used++;
  }
  if (used == 0) return 0;

  glDisable(GL_BLEND);
  glBindTexture(GL_TEXTURE_2D, texId);
  GLint oldMin = GL_LINEAR, oldMag = GL_LINEAR, oldWs = GL_CLAMP_TO_EDGE, oldWt = GL_CLAMP_TO_EDGE;
  glGetTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, &oldMin);
  glGetTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, &oldMag);
  glGetTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, &oldWs);
  glGetTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, &oldWt);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);

  int ok = 0;
  glUseProgram(g_fx.downProg);
  glUniform1i(g_fx.dTex, 0);
  GLuint srcTex = texId;
  int srcW = w, srcH = h;
  for (int i = 0; i < used; i++) {
    if (!gpufx_ensure_mip(i, mw[i], mh[i])) goto cleanup;
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, g_fx.mipTex[i], 0);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) goto cleanup;
    glViewport(0, 0, mw[i], mh[i]);
    glBindTexture(GL_TEXTURE_2D, srcTex);
    glUniform2f(g_fx.dHp, off / (float)srcW, off / (float)srcH);
    glUniform1f(g_fx.dZero, i == 0 ? 1.0f : 0.0f);
    glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
    srcTex = g_fx.mipTex[i];
    srcW = mw[i]; srcH = mh[i];
  }

  glUseProgram(g_fx.upProg);
  glUniform1i(g_fx.uTex, 0);
  for (int i = used - 1; i >= 0; i--) {
    GLuint dstTex = (i == 0) ? texId : g_fx.mipTex[i - 1];
    int dstW = (i == 0) ? w : mw[i - 1];
    int dstH = (i == 0) ? h : mh[i - 1];
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, dstTex, 0);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) goto cleanup;
    glViewport(0, 0, dstW, dstH);
    glBindTexture(GL_TEXTURE_2D, g_fx.mipTex[i]);
    glUniform2f(g_fx.uHp, off / (float)dstW, off / (float)dstH);
    glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
  }
  ok = 1;

cleanup:
  glBindTexture(GL_TEXTURE_2D, texId);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, oldMin);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, oldMag);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, oldWs);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, oldWt);
  return ok;
}

static int gpufx_render_ops_to_tex(GLuint texId, int w, int h, int alreadyRgba, int clearAll, const GpuOp *ops, int nops) {
  if (!texId || w <= 0 || h <= 0 || !gpufx_init()) return 0;
  GpuFxState st;
  gpufx_state_save(&st);

  glActiveTexture(GL_TEXTURE0);
  glBindTexture(GL_TEXTURE_2D, texId);
  if (!alreadyRgba) {
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
  }
  glBindFramebuffer(GL_FRAMEBUFFER, g_fx.fbo);
  glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, texId, 0);
  if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) {
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, 0, 0);
    gpufx_state_restore(&st);
    return 0;
  }

  glViewport(0, 0, w, h);
  glDisable(GL_SCISSOR_TEST);
  glDisable(GL_DEPTH_TEST);
  glDisable(GL_STENCIL_TEST);
  glDisable(GL_CULL_FACE);
  glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
  gpufx_bind_quad();

  if (clearAll) {
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
  }

  for (int i = 0; i < nops; i++) {
    const GpuOp *op = &ops[i];
    if (op->kind == GPU_OP_CLEAR) {
      gpufx_set_blend(GPU_BLEND_SOURCE);
      glUseProgram(g_fx.solidProg);
      glUniform4f(g_fx.sRect, op->x, op->y, op->w, op->h);
      glUniform2f(g_fx.sCanvas, (float)w, (float)h);
      glUniform4f(g_fx.sColor, 0.0f, 0.0f, 0.0f, 0.0f);
      glUniform3f(g_fx.sClip, 0.0f, 0.0f, 0.0f);
      glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
    } else if (op->kind == GPU_OP_SOLID) {
      float a = op->rgba[3] * op->alpha;
      gpufx_set_blend(op->blendOp);
      glUseProgram(g_fx.solidProg);
      glUniform4f(g_fx.sRect, op->x, op->y, op->w, op->h);
      glUniform2f(g_fx.sCanvas, (float)w, (float)h);
      glUniform4f(g_fx.sColor, op->rgba[0] * a, op->rgba[1] * a, op->rgba[2] * a, a);
      glUniform3f(g_fx.sClip, op->cx, op->cy, op->hasCircle ? op->cr : 0.0f);
      glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
    } else if (op->kind == GPU_OP_RADIAL) {
      if (op->nstops <= 0) continue;
      float pos[8] = {0};
      float col[32] = {0};
      int ns = op->nstops > CV_MAX_STOPS ? CV_MAX_STOPS : op->nstops;
      for (int k = 0; k < ns; k++) {
        pos[k] = op->stops[k].off;
        col[k * 4 + 0] = op->stops[k].r;
        col[k * 4 + 1] = op->stops[k].g;
        col[k * 4 + 2] = op->stops[k].b;
        col[k * 4 + 3] = op->stops[k].a;
      }
      int conc = (fabsf(op->gx1 - op->gx0) < 1e-3f && fabsf(op->gy1 - op->gy0) < 1e-3f) ? 1 : 0;
      gpufx_set_blend(op->blendOp);
      glUseProgram(g_fx.radialProg);
      glUniform4f(g_fx.rRect, op->x, op->y, op->w, op->h);
      glUniform2f(g_fx.rCanvas, (float)w, (float)h);
      glUniform2f(g_fx.rC0, op->gx0, op->gy0);
      glUniform2f(g_fx.rC1, op->gx1, op->gy1);
      glUniform1f(g_fx.rR0, op->gr0);
      glUniform1f(g_fx.rR1, op->gr1);
      glUniform1f(g_fx.rConcentric, conc ? 1.0f : 0.0f);
      glUniform1f(g_fx.rAlpha, op->alpha);
      glUniform1i(g_fx.rNStops, ns);
      glUniform1fv(g_fx.rStopPos, 8, pos);
      glUniform4fv(g_fx.rStopCol, 8, col);
      glUniform3f(g_fx.rClip, op->cx, op->cy, op->hasCircle ? op->cr : 0.0f);
      glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
    } else if (op->kind == GPU_OP_BLUR) {
      if (!gpufx_kawase_tex_inplace(texId, w, h, op->blurSigma)) {
        glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, 0, 0);
        gpufx_state_restore(&st);
        return 0;
      }
      g_fxBlurZeroReadback++;
      glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, texId, 0);
      glViewport(0, 0, w, h);
    } else if (op->kind == GPU_OP_BLIT && op->blit && op->blit->surf) {
      GpuBlitTex *bt = op->blit;
      if (!bt->tex) {
        cairo_surface_flush(bt->surf);
        const uint8_t *sd = cairo_image_surface_get_data(bt->surf);
        int sst = cairo_image_surface_get_stride(bt->surf);
        if (!sd || sst != bt->w * 4) continue;
        glGenTextures(1, &bt->tex);
        glBindTexture(GL_TEXTURE_2D, bt->tex);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
        glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, bt->w, bt->h, 0, GL_RGBA, GL_UNSIGNED_BYTE, sd);
      } else {
        glBindTexture(GL_TEXTURE_2D, bt->tex);
      }
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, op->smooth ? GL_LINEAR : GL_NEAREST);
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, op->smooth ? GL_LINEAR : GL_NEAREST);
      gpufx_set_blend(op->blendOp);
      glUseProgram(g_fx.blitProg);
      glUniform4f(g_fx.bQx, op->qx[0], op->qx[1], op->qx[2], op->qx[3]);
      glUniform4f(g_fx.bQy, op->qy[0], op->qy[1], op->qy[2], op->qy[3]);
      glUniform2f(g_fx.bCanvas, (float)w, (float)h);
      glUniform4f(g_fx.bUv, op->u0, op->v0, op->u1 - op->u0, op->v1 - op->v0);
      glUniform1i(g_fx.bTex, 0);
      glUniform1f(g_fx.bAlpha, op->alpha);
      glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
    }
  }

  glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, 0, 0);
  gpufx_state_restore(&st);
  return 1;
}

static int gpufx_kawase_surface(uint8_t *data, int stride, int surfW, int surfH, int rx, int ry, int rw, int rh, double sigma) {
  (void)surfW; (void)surfH;
  if (!data || rw < 4 || rh < 4 || sigma < 0.3 || !gpufx_init()) return 0;
  size_t need = (size_t)rw * (size_t)rh * 4u;
  if (need > g_fx.readCap) {
    uint8_t *nb = realloc(g_fx.readBuf, need);
    if (!nb) return 0;
    g_fx.readBuf = nb;
    g_fx.readCap = need;
  }
  const uint8_t *packPtr = NULL;
  if (rx == 0 && rw * 4 == stride) {
    packPtr = data + (size_t)ry * (size_t)stride;
  } else {
    for (int y = 0; y < rh; y++) {
      memcpy(g_fx.readBuf + (size_t)y * (size_t)rw * 4u,
             data + (size_t)(ry + y) * (size_t)stride + (size_t)rx * 4u,
             (size_t)rw * 4u);
    }
    packPtr = g_fx.readBuf;
  }

  GpuFxState st;
  gpufx_state_save(&st);
  glActiveTexture(GL_TEXTURE0);
  if (!g_fx.surfTex) {
    glGenTextures(1, &g_fx.surfTex);
    glBindTexture(GL_TEXTURE_2D, g_fx.surfTex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
  } else {
    glBindTexture(GL_TEXTURE_2D, g_fx.surfTex);
  }
  glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
  glPixelStorei(GL_PACK_ALIGNMENT, 4);
  if (g_fx.surfW != rw || g_fx.surfH != rh) {
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, rw, rh, 0, GL_RGBA, GL_UNSIGNED_BYTE, packPtr);
    g_fx.surfW = rw; g_fx.surfH = rh;
  } else {
    glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, rw, rh, GL_RGBA, GL_UNSIGNED_BYTE, packPtr);
  }

  glBindFramebuffer(GL_FRAMEBUFFER, g_fx.fbo);
  glDisable(GL_SCISSOR_TEST);
  glDisable(GL_DEPTH_TEST);
  glDisable(GL_STENCIL_TEST);
  glDisable(GL_CULL_FACE);
  glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
  gpufx_bind_quad();

  if (!gpufx_kawase_tex_inplace(g_fx.surfTex, rw, rh, (float)sigma)) {
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, 0, 0);
    gpufx_state_restore(&st);
    return 0;
  }

  glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, g_fx.surfTex, 0);
  if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) {
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, 0, 0);
    gpufx_state_restore(&st);
    return 0;
  }
  glReadPixels(0, 0, rw, rh, GL_RGBA, GL_UNSIGNED_BYTE, g_fx.readBuf);
  glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, 0, 0);
  gpufx_state_restore(&st);

  for (int y = 0; y < rh; y++) {
    memcpy(data + (size_t)(ry + y) * (size_t)stride + (size_t)rx * 4u,
           g_fx.readBuf + (size_t)y * (size_t)rw * 4u,
           (size_t)rw * 4u);
  }
  return 1;
}

#endif
