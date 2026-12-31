// pmzrt: native rendering/input backend (N-API, plain C). M1-2 skeleton: SDL2 window + GLES2 context,
// event polling, a test triangle. The real WebGL1 binding comes next.
#define NAPI_VERSION 8
#include <node_api.h>
#include <SDL.h>
#include "pmzrt_gl.h"
#include <png.h>
#include <stdio.h>
#include <setjmp.h>
#include <jpeglib.h>
#include <webp/decode.h>
#include "pmzrt_gif.h"
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <math.h>
#include <stdio.h>
#include <fcntl.h>
#include <unistd.h>
#include <errno.h>
#include <ctype.h>
#include <linux/input.h>
#ifdef __GLIBC__
#include <malloc.h>
#endif

#ifndef GL_BGRA_EXT
#define GL_BGRA_EXT 0x80E1
#endif

static SDL_Window *g_win;
static SDL_GLContext g_ctx;
static int g_inited, g_es3, g_has_bgra, g_fbo_invalidate = 1, g_max_tex_size = 0;

// Independent non-blocking evdev MT Type-B touchscreen reader (for BananaOS bottom panel GT911)
#define PMZ_TS_SLOTS 8
static int g_ts_fd = -1, g_ts_cur_slot = 0, g_ts_num_slots = PMZ_TS_SLOTS;
static int g_ts_min_x = 0, g_ts_max_x = 1023, g_ts_min_y = 0, g_ts_max_y = 767;
static int g_ts_out_w = 1024, g_ts_out_h = 768;
static char g_ts_name[128] = "";
static struct { int active; int id; int x; int y; } g_ts_slots[PMZ_TS_SLOTS];
static int g_ts_prev_cnt = 0, g_ts_prev_slot = -1, g_ts_prev_x = 0, g_ts_prev_y = 0, g_ts_prev_two = 0;

static int str_contains_ci(const char *hay, const char *needle) {
  if (!hay || !needle || !needle[0]) return 0;
  size_t nlen = strlen(needle);
  for (const char *p = hay; *p; p++) {
    size_t i = 0;
    while (i < nlen && p[i] && tolower((unsigned char)p[i]) == tolower((unsigned char)needle[i])) i++;
    if (i == nlen) return 1;
  }
  return 0;
}

static int ts_bit_set(const uint8_t *bits, int bit) {
  return (bits[bit >> 3] >> (bit & 7)) & 1;
}

static int ts_norm(int v, int mn, int mx, int out_sz) {
  int span = mx - mn + 1;
  if (span <= 1) return 0;
  int r = (int)(((int64_t)(v - mn) * out_sz) / span);
  if (r < 0) r = 0;
  if (r >= out_sz) r = out_sz - 1;
  return r;
}

static void pmz_touch_reset_state(void) {
  g_ts_cur_slot = 0;
  g_ts_num_slots = PMZ_TS_SLOTS;
  memset(g_ts_slots, 0, sizeof g_ts_slots);
  for (int s = 0; s < PMZ_TS_SLOTS; s++) g_ts_slots[s].id = -1;
  g_ts_prev_cnt = 0; g_ts_prev_slot = -1;
  g_ts_prev_x = 0; g_ts_prev_y = 0; g_ts_prev_two = 0;
}

#ifndef SYN_DROPPED
#define SYN_DROPPED 3
#endif

static void pmz_touch_query_slot_caps(void) {
  struct input_absinfo slot_info = {0};
  if (g_ts_fd >= 0 && ioctl(g_ts_fd, EVIOCGABS(ABS_MT_SLOT), &slot_info) == 0) {
    int nslots = (slot_info.maximum >= 0) ? (slot_info.maximum + 1) : PMZ_TS_SLOTS;
    if (nslots < 1) nslots = 1;
    if (nslots > PMZ_TS_SLOTS) nslots = PMZ_TS_SLOTS;
    g_ts_num_slots = nslots;
    int sv = slot_info.value;
    g_ts_cur_slot = (sv >= 0 && sv < g_ts_num_slots) ? sv : 0;
  } else {
    g_ts_num_slots = PMZ_TS_SLOTS;
    g_ts_cur_slot = 0;
  }
}

static int pmz_touch_sync_slots(void) {
  if (g_ts_fd < 0) return 0;
  pmz_touch_query_slot_caps();
  int nslots = (g_ts_num_slots >= 1 && g_ts_num_slots <= PMZ_TS_SLOTS) ? g_ts_num_slots : PMZ_TS_SLOTS;
  struct { uint32_t code; int32_t values[PMZ_TS_SLOTS]; } req;
  req.code = ABS_MT_TRACKING_ID;
  for (int s = 0; s < PMZ_TS_SLOTS; s++) req.values[s] = -1;
  if (ioctl(g_ts_fd, EVIOCGMTSLOTS(sizeof req), &req) < 0) return 0;
  int32_t tids[PMZ_TS_SLOTS];
  memcpy(tids, req.values, sizeof tids);

  memset(&req, 0, sizeof req);
  req.code = ABS_MT_POSITION_X;
  int has_x = (ioctl(g_ts_fd, EVIOCGMTSLOTS(sizeof req), &req) == 0);
  int32_t xs[PMZ_TS_SLOTS];
  if (has_x) memcpy(xs, req.values, sizeof xs);

  memset(&req, 0, sizeof req);
  req.code = ABS_MT_POSITION_Y;
  int has_y = (ioctl(g_ts_fd, EVIOCGMTSLOTS(sizeof req), &req) == 0);
  int32_t ys[PMZ_TS_SLOTS];
  if (has_y) memcpy(ys, req.values, sizeof ys);

  for (int s = 0; s < nslots; s++) {
    if (tids[s] >= 0) {
      g_ts_slots[s].active = 1;
      g_ts_slots[s].id = tids[s];
      if (has_x) g_ts_slots[s].x = ts_norm(xs[s], g_ts_min_x, g_ts_max_x, g_ts_out_w);
      if (has_y) g_ts_slots[s].y = ts_norm(ys[s], g_ts_min_y, g_ts_max_y, g_ts_out_h);
    } else {
      g_ts_slots[s].active = 0;
      g_ts_slots[s].id = -1;
      g_ts_slots[s].x = 0;
      g_ts_slots[s].y = 0;
    }
  }
  for (int s = nslots; s < PMZ_TS_SLOTS; s++) {
    g_ts_slots[s].active = 0;
    g_ts_slots[s].id = -1;
    g_ts_slots[s].x = 0;
    g_ts_slots[s].y = 0;
  }
  return 1;
}

static int g_sk_fds[4] = { -1, -1, -1, -1 };
static int g_sk_nfds = 0;

static void pmz_syskey_close(void) {
  for (int i = 0; i < g_sk_nfds; i++) {
    if (g_sk_fds[i] >= 0) { close(g_sk_fds[i]); g_sk_fds[i] = -1; }
  }
  g_sk_nfds = 0;
}

static void pmz_syskey_open(void) {
  pmz_syskey_close();
  const char *dual = getenv("PMZ_DUAL_SCREEN");
  const char *ev = getenv("PMZ_EVDEV_TOUCH");
  if (!((dual && dual[0] == '1') || (ev && ev[0] == '1'))) return;
  for (int i = 0; i < 32 && g_sk_nfds < 4; i++) {
    char path[64];
    snprintf(path, sizeof path, "/dev/input/event%d", i);
    int fd = open(path, O_RDONLY | O_NONBLOCK);
    if (fd < 0) continue;
    char nm[128] = "";
    if (ioctl(fd, EVIOCGNAME(sizeof nm), nm) < 0) { close(fd); continue; }
    if (!str_contains_ci(nm, "adc-keys-back") && !str_contains_ci(nm, "retrogame_joypad")) { close(fd); continue; }
    g_sk_fds[g_sk_nfds++] = fd;
  }
}

static void pmz_touch_close(void) {
  if (g_ts_fd >= 0) { close(g_ts_fd); g_ts_fd = -1; }
  g_ts_name[0] = '\0';
  pmz_touch_reset_state();
  pmz_syskey_close();
}

static void pmz_touch_open(void) {
  pmz_touch_close();
  const char *dual = getenv("PMZ_DUAL_SCREEN");
  const char *ev = getenv("PMZ_EVDEV_TOUCH");
  if (!((dual && dual[0] == '1') || (ev && ev[0] == '1'))) return;
  const char *ww = getenv("PMZ_WIN_W");
  if (ww && atoi(ww) > 0) g_ts_out_w = atoi(ww);
  const char *wh = getenv("PMZ_WIN_H");
  if (wh && atoi(wh) > 0) g_ts_out_h = atoi(wh) / 2;
  for (int i = 0; i < 32; i++) {
    char path[64];
    snprintf(path, sizeof path, "/dev/input/event%d", i);
    int fd = open(path, O_RDONLY | O_NONBLOCK);
    if (fd < 0) continue;
    char nm[128] = "";
    if (ioctl(fd, EVIOCGNAME(sizeof nm), nm) < 0) { close(fd); continue; }
    if (!str_contains_ci(nm, "touchscreen") && !str_contains_ci(nm, "goodix")) { close(fd); continue; }
    uint8_t abs_bits[(ABS_MAX / 8) + 1] = {0};
    if (ioctl(fd, EVIOCGBIT(EV_ABS, sizeof abs_bits), abs_bits) < 0) { close(fd); continue; }
    if (!ts_bit_set(abs_bits, ABS_MT_POSITION_X) || !ts_bit_set(abs_bits, ABS_MT_POSITION_Y)) { close(fd); continue; }
    struct input_absinfo ax = {0}, ay = {0};
    if (ioctl(fd, EVIOCGABS(ABS_MT_POSITION_X), &ax) == 0 && ax.maximum > ax.minimum) {
      g_ts_min_x = ax.minimum; g_ts_max_x = ax.maximum;
    }
    if (ioctl(fd, EVIOCGABS(ABS_MT_POSITION_Y), &ay) == 0 && ay.maximum > ay.minimum) {
      g_ts_min_y = ay.minimum; g_ts_max_y = ay.maximum;
    }
    g_ts_fd = fd;
    snprintf(g_ts_name, sizeof g_ts_name, "%s", nm);
    pmz_touch_query_slot_caps();
    if (pmz_touch_sync_slots()) {
      int cnt = 0, pslot = -1;
      for (int s = 0; s < g_ts_num_slots; s++) if (g_ts_slots[s].active) { cnt++; if (pslot < 0) pslot = s; }
      g_ts_prev_cnt = cnt; g_ts_prev_slot = pslot;
      if (pslot >= 0) { g_ts_prev_x = g_ts_slots[pslot].x; g_ts_prev_y = g_ts_slots[pslot].y; }
      g_ts_prev_two = cnt >= 2 ? 1 : 0;
    }
    break;
  }
  pmz_syskey_open();
}

static int has_gl_ext(const char *exts, const char *name) {
  if (!exts || !name) return 0;
  size_t nlen = strlen(name);
  const char *p = exts;
  while ((p = strstr(p, name)) != NULL) {
    if ((p == exts || p[-1] == ' ') && (p[nlen] == '\0' || p[nlen] == ' ')) return 1;
    p += nlen;
  }
  return 0;
}

#define CHECK(call) do { napi_status s_ = (call); if (s_ != napi_ok) { napi_throw_error(env, NULL, "napi call failed: " #call); return NULL; } } while (0)

static napi_value throw_sdl(napi_env env, const char *what) {
  char buf[512];
  snprintf(buf, sizeof buf, "%s: %s", what, SDL_GetError());
  napi_throw_error(env, NULL, buf);
  return NULL;
}

static void set_str(napi_env env, napi_value o, const char *k, const char *v) {
  napi_value s; napi_create_string_utf8(env, v ? v : "", NAPI_AUTO_LENGTH, &s); napi_set_named_property(env, o, k, s);
}
static void set_int(napi_env env, napi_value o, const char *k, double v) {
  napi_value n; napi_create_double(env, v, &n); napi_set_named_property(env, o, k, n);
}

static int get_int_prop(napi_env env, napi_value o, const char *k, int def) {
  bool has = false; napi_has_named_property(env, o, k, &has);
  if (!has) return def;
  napi_value v; napi_get_named_property(env, o, k, &v);
  napi_valuetype t; napi_typeof(env, v, &t);
  if (t == napi_boolean) { bool b; napi_get_value_bool(env, v, &b); return b; }
  if (t == napi_number) { int32_t i; napi_get_value_int32(env, v, &i); return i; }
  return def;
}

static napi_value Init_(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1], opts;
  CHECK(napi_get_cb_info(env, info, &argc, argv, NULL, NULL));
  if (g_inited) { napi_throw_error(env, NULL, "already initialised"); return NULL; }
  opts = argc > 0 ? argv[0] : NULL;
  int w = 640, h = 480, fs = 1, vsync = 1; char title[128] = "pmzrt";
  if (opts) {
    w = get_int_prop(env, opts, "width", w); h = get_int_prop(env, opts, "height", h);
    fs = get_int_prop(env, opts, "fullscreen", fs); vsync = get_int_prop(env, opts, "vsync", vsync);
    bool has = false; napi_has_named_property(env, opts, "title", &has);
    if (has) { napi_value t; size_t n; napi_get_named_property(env, opts, "title", &t); napi_get_value_string_utf8(env, t, title, sizeof title, &n); }
  }
  SDL_SetHint("SDL_VIDEO_WAYLAND_WMCLASS", "pmzrt");
  SDL_SetHint("SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS", "1");
  SDL_SetHint("SDL_TOUCH_MOUSE_EVENTS", "0");
  SDL_SetHint("SDL_MOUSE_TOUCH_EVENTS", "0");
  if (SDL_Init(SDL_INIT_VIDEO | SDL_INIT_GAMECONTROLLER | SDL_INIT_EVENTS) != 0) return throw_sdl(env, "SDL_Init");
  const char *gcdb = getenv("SDL_GAMECONTROLLERCONFIG_FILE");
  if (gcdb && gcdb[0]) SDL_GameControllerAddMappingsFromFile(gcdb);
  const char *gcfg = getenv("SDL_GAMECONTROLLERCONFIG");
  if (gcfg && gcfg[0]) SDL_GameControllerAddMapping(gcfg);
  const char *gles_env = getenv("PMZ_GLES");
  int force_es2 = gles_env && gles_env[0] == '2';
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_ES);
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, force_es2 ? 2 : 3);   // ES 3.0 when available; PMZ_GLES=2 forces ES 2.0
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 0);
  SDL_GL_SetAttribute(SDL_GL_RED_SIZE, 8); SDL_GL_SetAttribute(SDL_GL_GREEN_SIZE, 8);
  SDL_GL_SetAttribute(SDL_GL_BLUE_SIZE, 8); SDL_GL_SetAttribute(SDL_GL_ALPHA_SIZE, 8);
  SDL_GL_SetAttribute(SDL_GL_DEPTH_SIZE, 0); SDL_GL_SetAttribute(SDL_GL_STENCIL_SIZE, 8);
  SDL_GL_SetAttribute(SDL_GL_MULTISAMPLEBUFFERS, 0); SDL_GL_SetAttribute(SDL_GL_MULTISAMPLESAMPLES, 0);
  const char *panels_env = getenv("SDL_BANANA_PANELS");
  const char *dual_env = getenv("PMZ_DUAL_SCREEN");
  int is_dual_stack = (panels_env && panels_env[0]) || (dual_env && dual_env[0] == '1');
  Uint32 flags = SDL_WINDOW_OPENGL | SDL_WINDOW_SHOWN | ((fs && !is_dual_stack) ? SDL_WINDOW_FULLSCREEN_DESKTOP : 0);
  g_win = SDL_CreateWindow(title, SDL_WINDOWPOS_UNDEFINED, SDL_WINDOWPOS_UNDEFINED, w, h, flags);
  if (!g_win) { napi_value e = throw_sdl(env, "SDL_CreateWindow"); SDL_Quit(); return e; }
  g_ctx = SDL_GL_CreateContext(g_win);
  g_es3 = (!force_es2) && (g_ctx != NULL);
  if (!g_ctx && !force_es2) {   // fall back to a plain ES 2.0 context
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 2);
    g_ctx = SDL_GL_CreateContext(g_win);
    g_es3 = 0;
  }
  if (!g_ctx) { napi_value e = throw_sdl(env, "SDL_GL_CreateContext"); SDL_DestroyWindow(g_win); g_win = NULL; SDL_Quit(); return e; }
  const char *missing = pmz_gl_load(g_es3);
  if (missing) {
    char buf[256]; snprintf(buf, sizeof buf, "pmz_gl_load: missing GLES symbol %s", missing);
    SDL_GL_DeleteContext(g_ctx); g_ctx = NULL; SDL_DestroyWindow(g_win); g_win = NULL; SDL_Quit();
    napi_throw_error(env, NULL, buf); return NULL;
  }
  const char *gl_ver = (const char *)glGetString(GL_VERSION);
  if (g_es3 && (!gl_ver || !strstr(gl_ver, "OpenGL ES 3."))) { g_es3 = 0; pmz_gl_load(0); }
  g_has_bgra = has_gl_ext((const char *)glGetString(GL_EXTENSIONS), "GL_EXT_texture_format_BGRA8888");
  const char *fbo_inv_env = getenv("PMZ_FBO_INVALIDATE");
  g_fbo_invalidate = !(fbo_inv_env && (fbo_inv_env[0] == '0' || !strcmp(fbo_inv_env, "off")));
  GLint max_tex = 0; glGetIntegerv(GL_MAX_TEXTURE_SIZE, &max_tex);
  const char *max_tex_env = getenv("PMZ_MAX_TEX_SIZE");
  if (max_tex_env && atoi(max_tex_env) >= 64) g_max_tex_size = atoi(max_tex_env);
  else g_max_tex_size = (max_tex >= 512) ? (int)max_tex : 2048;
  SDL_GL_SetSwapInterval(vsync ? 1 : 0);
  int nj = SDL_NumJoysticks();
  char *gc_map = NULL;
  for (int i = 0; i < nj; i++) if (SDL_IsGameController(i)) {
    SDL_GameController *c = SDL_GameControllerOpen(i);
    if (c && !gc_map) gc_map = SDL_GameControllerMapping(c);
  }
  g_inited = 1;
  pmz_touch_open();

  napi_value r; CHECK(napi_create_object(env, &r));
  set_str(env, r, "driver", SDL_GetCurrentVideoDriver());
  set_str(env, r, "glVendor", (const char *)glGetString(GL_VENDOR));
  set_str(env, r, "glRenderer", (const char *)glGetString(GL_RENDERER));
  set_str(env, r, "glVersion", gl_ver);
  int dw = 0, dh = 0; SDL_GL_GetDrawableSize(g_win, &dw, &dh);
  set_int(env, r, "drawableWidth", dw); set_int(env, r, "drawableHeight", dh);
  set_int(env, r, "joysticks", nj);
  if (gc_map) { set_str(env, r, "controllerMapping", gc_map); SDL_free(gc_map); }
  set_int(env, r, "es3", g_es3);
  set_int(env, r, "hasVao", g_has_vao);
  set_int(env, r, "hasInstancing", g_has_instancing);
  set_int(env, r, "hasBgra", g_has_bgra);
  set_int(env, r, "hasInvalidateFramebuffer", g_es3 && g_has_invalidate_fb && g_fbo_invalidate);
  GLint stencil_bits = 0; glGetIntegerv(GL_STENCIL_BITS, &stencil_bits);
  set_int(env, r, "stencilBits", stencil_bits);
  set_int(env, r, "maxTexSize", g_max_tex_size);
  return r;
}

static void push(napi_env env, napi_value arr, uint32_t *n, napi_value o) { napi_set_element(env, arr, (*n)++, o); }

static void pmz_touch_emit(napi_env env, napi_value arr, uint32_t *n, const char *type, int x, int y, int cnt, int two) {
  napi_value o;
  if (napi_create_object(env, &o) != napi_ok) return;
  set_str(env, o, "type", type);
  set_int(env, o, "x", x);
  set_int(env, o, "y", y);
  set_int(env, o, "activeCount", cnt);
  set_int(env, o, "twoFinger", two ? 1 : 0);
  push(env, arr, n, o);
}

static void pmz_syskey_poll(napi_env env, napi_value arr, uint32_t *n) {
  struct input_event evs[32];
  for (int k = 0; k < g_sk_nfds; k++) {
    int fd = g_sk_fds[k];
    if (fd < 0) continue;
    for (;;) {
      ssize_t rd = read(fd, evs, sizeof evs);
      if (rd <= 0) break;
      int nev = (int)(rd / sizeof(struct input_event));
      for (int i = 0; i < nev; i++) {
        struct input_event *ev = &evs[i];
        if (ev->type == EV_KEY && (ev->value == 0 || ev->value == 1)) {
          const char *kname = NULL;
          if (ev->code == 0x135) kname = "back";
          else if (ev->code == 0x13c) kname = "menu";
          if (kname) {
            napi_value o;
            if (napi_create_object(env, &o) == napi_ok) {
              set_str(env, o, "type", "syskey");
              set_str(env, o, "key", kname);
              set_int(env, o, "code", ev->code);
              set_int(env, o, "down", ev->value);
              push(env, arr, n, o);
            }
          }
        }
      }
    }
  }
}

static void pmz_touch_poll(napi_env env, napi_value arr, uint32_t *n) {
  pmz_syskey_poll(env, arr, n);
  if (g_ts_fd < 0) return;
  struct input_event evs[64];
  for (;;) {
    ssize_t rd = read(g_ts_fd, evs, sizeof evs);
    if (rd < 0) {
      if (errno == EAGAIN || errno == EWOULDBLOCK) break;
      if (g_ts_prev_cnt > 0) pmz_touch_emit(env, arr, n, "touchend", g_ts_prev_x, g_ts_prev_y, 0, g_ts_prev_two);
      pmz_touch_close();
      break;
    }
    if (rd == 0) break;
    int nev = (int)(rd / sizeof(struct input_event));
    for (int i = 0; i < nev; i++) {
      struct input_event *ev = &evs[i];
      if (ev->type == EV_ABS) {
        if (ev->code == ABS_MT_SLOT) {
          g_ts_cur_slot = (ev->value >= 0 && ev->value < g_ts_num_slots) ? ev->value : -1;
        } else if (g_ts_cur_slot >= 0 && g_ts_cur_slot < g_ts_num_slots) {
          if (ev->code == ABS_MT_TRACKING_ID) {
            if (ev->value >= 0) { g_ts_slots[g_ts_cur_slot].active = 1; g_ts_slots[g_ts_cur_slot].id = ev->value; }
            else { g_ts_slots[g_ts_cur_slot].active = 0; g_ts_slots[g_ts_cur_slot].id = -1; }
          } else if (ev->code == ABS_MT_POSITION_X) {
            g_ts_slots[g_ts_cur_slot].x = ts_norm(ev->value, g_ts_min_x, g_ts_max_x, g_ts_out_w);
          } else if (ev->code == ABS_MT_POSITION_Y) {
            g_ts_slots[g_ts_cur_slot].y = ts_norm(ev->value, g_ts_min_y, g_ts_max_y, g_ts_out_h);
          }
        }
      } else if (ev->type == EV_SYN && ev->code == SYN_DROPPED) {
        if (pmz_touch_sync_slots()) {
          int cnt = 0, pslot = -1;
          for (int s = 0; s < g_ts_num_slots; s++) if (g_ts_slots[s].active) cnt++;
          if (cnt == 0 && g_ts_prev_cnt > 0) {
            pmz_touch_emit(env, arr, n, "touchend", g_ts_prev_x, g_ts_prev_y, 0, g_ts_prev_two);
            g_ts_prev_cnt = 0; g_ts_prev_slot = -1; g_ts_prev_two = 0;
          } else if (cnt > 0) {
            if (g_ts_prev_slot >= 0 && g_ts_prev_slot < g_ts_num_slots && g_ts_slots[g_ts_prev_slot].active) {
              pslot = g_ts_prev_slot;
            } else {
              for (int s = 0; s < g_ts_num_slots; s++) if (g_ts_slots[s].active) { pslot = s; break; }
            }
            g_ts_prev_cnt = cnt; g_ts_prev_slot = pslot;
            if (pslot >= 0) { g_ts_prev_x = g_ts_slots[pslot].x; g_ts_prev_y = g_ts_slots[pslot].y; }
            g_ts_prev_two = cnt >= 2 ? 1 : 0;
          }
        } else {
          if (g_ts_prev_cnt > 0) pmz_touch_emit(env, arr, n, "touchend", g_ts_prev_x, g_ts_prev_y, 0, g_ts_prev_two);
          pmz_touch_reset_state();
        }
      } else if (ev->type == EV_SYN && ev->code == SYN_REPORT) {
        int cnt = 0, pslot = -1;
        for (int s = 0; s < g_ts_num_slots; s++) if (g_ts_slots[s].active) cnt++;
        if (g_ts_prev_slot >= 0 && g_ts_prev_slot < g_ts_num_slots && g_ts_slots[g_ts_prev_slot].active) {
          pslot = g_ts_prev_slot;
        } else {
          for (int s = 0; s < g_ts_num_slots; s++) if (g_ts_slots[s].active) { pslot = s; break; }
        }
        int px = (pslot >= 0) ? g_ts_slots[pslot].x : g_ts_prev_x;
        int py = (pslot >= 0) ? g_ts_slots[pslot].y : g_ts_prev_y;
        int two = cnt >= 2 ? 1 : 0;
        if (g_ts_prev_cnt == 0 && cnt > 0) {
          pmz_touch_emit(env, arr, n, "touchstart", px, py, cnt, two);
        } else if (g_ts_prev_cnt > 0 && cnt > 0) {
          if (px != g_ts_prev_x || py != g_ts_prev_y || cnt != g_ts_prev_cnt || two != g_ts_prev_two) {
            pmz_touch_emit(env, arr, n, "touchmove", px, py, cnt, two);
          }
        } else if (g_ts_prev_cnt > 0 && cnt == 0) {
          pmz_touch_emit(env, arr, n, "touchend", g_ts_prev_x, g_ts_prev_y, 0, g_ts_prev_two);
        }
        g_ts_prev_cnt = cnt; g_ts_prev_slot = pslot;
        g_ts_prev_x = px; g_ts_prev_y = py; g_ts_prev_two = two;
      }
    }
  }
}

static napi_value TouchInfo(napi_env env, napi_callback_info info) {
  napi_value o; CHECK(napi_create_object(env, &o));
  set_int(env, o, "fd", g_ts_fd);
  set_str(env, o, "name", g_ts_name);
  set_int(env, o, "minX", g_ts_min_x); set_int(env, o, "maxX", g_ts_max_x);
  set_int(env, o, "minY", g_ts_min_y); set_int(env, o, "maxY", g_ts_max_y);
  set_int(env, o, "outW", g_ts_out_w); set_int(env, o, "outH", g_ts_out_h);
  set_int(env, o, "numSlots", g_ts_num_slots);
  set_int(env, o, "activeCount", g_ts_prev_cnt);
  return o;
}

static napi_value PollEvents(napi_env env, napi_callback_info info) {
  napi_value arr; CHECK(napi_create_array(env, &arr));
  uint32_t n = 0; SDL_Event e;
  while (SDL_PollEvent(&e)) {
    napi_value o; napi_create_object(env, &o);
    switch (e.type) {
    case SDL_QUIT: set_str(env, o, "type", "quit"); break;
    case SDL_KEYDOWN: case SDL_KEYUP:
      set_str(env, o, "type", e.type == SDL_KEYDOWN ? "keydown" : "keyup");
      set_int(env, o, "keycode", e.key.keysym.sym);
      set_str(env, o, "scancode", SDL_GetScancodeName(e.key.keysym.scancode));
      set_int(env, o, "repeat", e.key.repeat); break;
    case SDL_CONTROLLERBUTTONDOWN: case SDL_CONTROLLERBUTTONUP:
      set_str(env, o, "type", e.type == SDL_CONTROLLERBUTTONDOWN ? "buttondown" : "buttonup");
      set_str(env, o, "button", SDL_GameControllerGetStringForButton((SDL_GameControllerButton)e.cbutton.button));
      set_int(env, o, "which", e.cbutton.which); break;
    case SDL_CONTROLLERAXISMOTION:
      set_str(env, o, "type", "axis");
      set_str(env, o, "axis", SDL_GameControllerGetStringForAxis((SDL_GameControllerAxis)e.caxis.axis));
      set_int(env, o, "value", e.caxis.value); set_int(env, o, "which", e.caxis.which); break;
    case SDL_CONTROLLERDEVICEADDED: {
      SDL_JoystickID jid = SDL_JoystickGetDeviceInstanceID(e.cdevice.which);
      SDL_GameController *c = (jid >= 0) ? SDL_GameControllerFromInstanceID(jid) : NULL;
      if (!c) c = SDL_GameControllerOpen(e.cdevice.which);
      set_str(env, o, "type", "controlleradded");
      set_str(env, o, "name", c ? SDL_GameControllerName(c) : "(open failed)");
      set_int(env, o, "which", e.cdevice.which); break; }
    case SDL_CONTROLLERDEVICEREMOVED: {
      SDL_GameController *c = SDL_GameControllerFromInstanceID(e.cdevice.which);
      set_str(env, o, "type", "controllerremoved"); set_int(env, o, "which", e.cdevice.which);
      if (c) SDL_GameControllerClose(c);
      break; }
    case SDL_MOUSEMOTION:
      if (e.motion.which == SDL_TOUCH_MOUSEID) continue;
      set_str(env, o, "type", "mousemove");
      set_int(env, o, "x", e.motion.x); set_int(env, o, "y", e.motion.y); break;
    case SDL_MOUSEBUTTONDOWN: case SDL_MOUSEBUTTONUP:
      if (e.button.which == SDL_TOUCH_MOUSEID) continue;
      set_str(env, o, "type", e.type == SDL_MOUSEBUTTONDOWN ? "mousedown" : "mouseup");
      set_int(env, o, "button", e.button.button);
      set_int(env, o, "x", e.button.x); set_int(env, o, "y", e.button.y); break;
    case SDL_MOUSEWHEEL:
      set_str(env, o, "type", "wheel");
      set_int(env, o, "dx", e.wheel.x); set_int(env, o, "dy", e.wheel.y); break;
    case SDL_WINDOWEVENT: {
      const char *nm = NULL;
      switch (e.window.event) {
      case SDL_WINDOWEVENT_FOCUS_GAINED: nm = "focus"; break;
      case SDL_WINDOWEVENT_FOCUS_LOST: nm = "blur"; break;
      case SDL_WINDOWEVENT_RESIZED: nm = "resize"; break;
      case SDL_WINDOWEVENT_SIZE_CHANGED: nm = "sizechanged"; break;
      case SDL_WINDOWEVENT_CLOSE: nm = "close"; break;
      }
      if (!nm) continue;
      set_str(env, o, "type", "window"); set_str(env, o, "event", nm);
      set_int(env, o, "data1", e.window.data1); set_int(env, o, "data2", e.window.data2); break; }
    default: continue;
    }
    push(env, arr, &n, o);
  }
  pmz_touch_poll(env, arr, &n);
  return arr;
}

static napi_value Swap(napi_env env, napi_callback_info info) {
  if (g_win) SDL_GL_SwapWindow(g_win);
  return NULL;
}

static GLuint g_prog, g_vbo; static GLint g_uAngle = -1;
static void au_close(void);
static void vid_close_all(napi_env env);
static void gpufx_shutdown(void);
static void buf_cache_reset(void);
static void pmz_shutdown_internal(napi_env env) {
  pmz_touch_close();
  vid_close_all(env);
  au_close();
  gpufx_shutdown();
  buf_cache_reset();
  if (g_inited) {
    if (g_prog && glDeleteProgram) { glDeleteProgram(g_prog); }
    if (g_vbo && glDeleteBuffers) { glDeleteBuffers(1, &g_vbo); }
  }
  g_prog = 0; g_vbo = 0; g_uAngle = -1;
  if (g_ctx) { SDL_GL_DeleteContext(g_ctx); g_ctx = NULL; }
  if (g_win) { SDL_DestroyWindow(g_win); g_win = NULL; }
  if (g_inited) { SDL_Quit(); g_inited = 0; }
}
static void pmz_env_cleanup(void *arg) {
  (void)arg;
  pmz_shutdown_internal(NULL);
}
static napi_value Shutdown(napi_env env, napi_callback_info info) {
  (void)info;
  pmz_shutdown_internal(env);
  return NULL;
}

static double arg_d(napi_env env, napi_value *argv, size_t argc, size_t i) {
  double d = 0; if (i < argc) napi_get_value_double(env, argv[i], &d); return d;
}

// WebIDL ToUint32: avoid ARM64 FCVTZU saturating negative doubles (e.g. ~0 / -1) to 0
static inline GLuint argu(double d) {
  if (!isfinite(d)) return 0u;
  if (d >= 0.0 && d < 4294967296.0) return (GLuint)(uint32_t)d;
  double m = fmod(trunc(d), 4294967296.0);
  return (GLuint)(uint32_t)(int64_t)m;
}

static napi_value GlClearColor(napi_env env, napi_callback_info info) {
  size_t argc = 4; napi_value a[4]; napi_get_cb_info(env, info, &argc, a, NULL, NULL);
  glClearColor((float)arg_d(env, a, argc, 0), (float)arg_d(env, a, argc, 1), (float)arg_d(env, a, argc, 2), (float)arg_d(env, a, argc, 3));
  return NULL;
}
static napi_value GlClear(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value a[1]; napi_get_cb_info(env, info, &argc, a, NULL, NULL);
  glClear((GLbitfield)argu(arg_d(env, a, argc, 0))); return NULL;
}
static napi_value GlViewport(napi_env env, napi_callback_info info) {
  size_t argc = 4; napi_value a[4]; napi_get_cb_info(env, info, &argc, a, NULL, NULL);
  glViewport((int)arg_d(env, a, argc, 0), (int)arg_d(env, a, argc, 1), (int)arg_d(env, a, argc, 2), (int)arg_d(env, a, argc, 3)); return NULL;
}

static GLuint compile(GLenum type, const char *src) {
  GLuint s = glCreateShader(type); glShaderSource(s, 1, &src, NULL); glCompileShader(s);
  GLint ok = 0; glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
  if (!ok) { char log[512]; glGetShaderInfoLog(s, sizeof log, NULL, log); fprintf(stderr, "shader: %s\n", log); }
  return s;
}
static napi_value DrawTestTriangle(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value a[1]; napi_get_cb_info(env, info, &argc, a, NULL, NULL);
  float t = (float)arg_d(env, a, argc, 0);
  if (!g_prog) {
    const char *vs = "attribute vec2 p; attribute vec3 c; uniform float a; varying vec3 vc;\n"
      "void main(){ float s=sin(a), co=cos(a); gl_Position=vec4(co*p.x-s*p.y, (s*p.x+co*p.y)*1.333, 0.0, 1.0); vc=c; }";
    const char *fs = "precision mediump float; varying vec3 vc; void main(){ gl_FragColor=vec4(vc,1.0); }";
    g_prog = glCreateProgram();
    glAttachShader(g_prog, compile(GL_VERTEX_SHADER, vs)); glAttachShader(g_prog, compile(GL_FRAGMENT_SHADER, fs));
    glBindAttribLocation(g_prog, 0, "p"); glBindAttribLocation(g_prog, 1, "c");
    glLinkProgram(g_prog);
    GLint ok = 0; glGetProgramiv(g_prog, GL_LINK_STATUS, &ok);
    if (!ok) { napi_throw_error(env, NULL, "triangle program link failed"); return NULL; }
    g_uAngle = glGetUniformLocation(g_prog, "a");
    static const float v[] = { 0.0f, 0.6f, 1, 0, 0,  -0.52f, -0.3f, 0, 1, 0,  0.52f, -0.3f, 0, 0, 1 };
    glGenBuffers(1, &g_vbo); glBindBuffer(GL_ARRAY_BUFFER, g_vbo); glBufferData(GL_ARRAY_BUFFER, sizeof v, v, GL_STATIC_DRAW);
  }
  glUseProgram(g_prog); glUniform1f(g_uAngle, t);
  glBindBuffer(GL_ARRAY_BUFFER, g_vbo);
  glEnableVertexAttribArray(0); glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 20, (void *)0);
  glEnableVertexAttribArray(1); glVertexAttribPointer(1, 3, GL_FLOAT, GL_FALSE, 20, (void *)8);
  glDrawArrays(GL_TRIANGLES, 0, 3);
  return NULL;
}


// ===================================================================================================
// WebGL1 passthrough: generic GLES calls, one-to-one with WebGLRenderingContext methods (see webgl.js).
// Objects are plain GL names (numbers). Typed arrays are passed zero-copy.
// ===================================================================================================
typedef struct { const char *name; napi_callback fn; } Reg;
static Reg g_regs[512]; static int g_nregs;
static void reg(const char *n, napi_callback f) { g_regs[g_nregs].name = n; g_regs[g_nregs].fn = f; g_nregs++; }

static double argd(napi_env env, napi_value v) {
  napi_valuetype t; if (napi_typeof(env, v, &t) != napi_ok) return 0;
  if (t == napi_number) { double d; napi_get_value_double(env, v, &d); return d; }
  if (t == napi_boolean) { bool b; napi_get_value_bool(env, v, &b); return b; }
  return 0;
}
// Typed array / ArrayBuffer / DataView -> raw pointer + byte length (data pointer already includes the view offset).
static int argbytes(napi_env env, napi_value v, void **p, size_t *len) {
  bool b = false; *p = NULL; *len = 0;
  napi_is_typedarray(env, v, &b);
  if (b) {
    napi_typedarray_type ty; size_t n, off; napi_value ab;
    if (napi_get_typedarray_info(env, v, &ty, &n, p, &ab, &off) != napi_ok) return 0;
    size_t sz = 1;
    switch (ty) { case napi_int16_array: case napi_uint16_array: sz = 2; break;
      case napi_int32_array: case napi_uint32_array: case napi_float32_array: sz = 4; break;
      case napi_float64_array: case napi_bigint64_array: case napi_biguint64_array: sz = 8; break; default: break; }
    *len = n * sz; return 1;
  }
  napi_is_arraybuffer(env, v, &b);
  if (b) return napi_get_arraybuffer_info(env, v, p, len) == napi_ok;
  napi_is_dataview(env, v, &b);
  if (b) { napi_value ab; size_t off; return napi_get_dataview_info(env, v, len, p, &ab, &off) == napi_ok; }
  return 0;
}
static napi_value ret_d(napi_env env, double d) { napi_value r; napi_create_double(env, d, &r); return r; }
static napi_value ret_b(napi_env env, int b) { napi_value r; napi_get_boolean(env, b != 0, &r); return r; }
static napi_value ret_str(napi_env env, const char *s) { napi_value r; napi_create_string_utf8(env, s ? s : "", NAPI_AUTO_LENGTH, &r); return r; }
static napi_value ret_null(napi_env env) { napi_value r; napi_get_null(env, &r); return r; }
static napi_value ret_arr_d(napi_env env, const double *v, int n) {
  napi_value a; napi_create_array_with_length(env, n, &a);
  for (int i = 0; i < n; i++) napi_set_element(env, a, i, ret_d(env, v[i]));
  return a;
}
static char *arg_utf8(napi_env env, napi_value v) {   // malloc'ed copy
  size_t n = 0; if (napi_get_value_string_utf8(env, v, NULL, 0, &n) != napi_ok) return NULL;
  char *s = malloc(n + 1); napi_get_value_string_utf8(env, v, s, n + 1, &n); s[n] = 0; return s;
}

#define BEGIN(n) size_t argc_ = (n); napi_value a_[(n) + 1]; napi_get_cb_info(env, info, &argc_, a_, NULL, NULL); \
  for (size_t i_ = argc_; i_ <= (n); i_++) napi_get_undefined(env, &a_[i_])
#define D(i) argd(env, a_[i])
#define I(i) ((GLint)D(i))
#define U(i) argu(D(i))
#define E(i) ((GLenum)argu(D(i)))
#define F(i) ((GLfloat)D(i))
#define B(i) (D(i) != 0)
#define PTR(i) ((const void *)(uintptr_t)D(i))   // buffer offsets
// DEF: void function; DEFR: the body returns the napi_value itself. Both register themselves for export (variadic: bodies contain commas).
#define DEF(js, n, ...) \
  static napi_value f_##js(napi_env env, napi_callback_info info) { BEGIN(n); __VA_ARGS__; return NULL; } \
  __attribute__((constructor)) static void r_##js(void) { reg(#js, f_##js); }
#define DEFR(js, n, ...) \
  static napi_value f_##js(napi_env env, napi_callback_info info) { BEGIN(n); __VA_ARGS__ } \
  __attribute__((constructor)) static void r_##js(void) { reg(#js, f_##js); }

static int g_unpackAlign = 4, g_packAlign = 4;
static GLenum g_softErr;   // errors we detect ourselves (e.g. too-small pixel buffer), reported by getError

// ---- state ----
DEF(activeTexture, 1, glActiveTexture(E(0)))
DEF(blendColor, 4, glBlendColor(F(0), F(1), F(2), F(3)))
DEF(blendEquation, 1, glBlendEquation(E(0)))
DEF(blendEquationSeparate, 2, glBlendEquationSeparate(E(0), E(1)))
DEF(blendFunc, 2, glBlendFunc(E(0), E(1)))
DEF(blendFuncSeparate, 4, glBlendFuncSeparate(E(0), E(1), E(2), E(3)))
DEF(clear, 1, glClear((GLbitfield)argu(D(0))))
DEF(clearColor, 4, glClearColor(F(0), F(1), F(2), F(3)))
DEF(clearDepth, 1, glClearDepthf(F(0)))
DEF(clearStencil, 1, glClearStencil(I(0)))
DEF(colorMask, 4, glColorMask(B(0), B(1), B(2), B(3)))
DEF(cullFace, 1, glCullFace(E(0)))
DEF(depthFunc, 1, glDepthFunc(E(0)))
DEF(depthMask, 1, glDepthMask(B(0)))
DEF(depthRange, 2, glDepthRangef(F(0), F(1)))
DEF(disable, 1, glDisable(E(0)))
DEF(enable, 1, glEnable(E(0)))
DEF(frontFace, 1, glFrontFace(E(0)))
DEF(hint, 2, glHint(E(0), E(1)))
DEF(lineWidth, 1, glLineWidth(F(0)))
DEF(polygonOffset, 2, glPolygonOffset(F(0), F(1)))
DEF(sampleCoverage, 2, glSampleCoverage(F(0), B(1)))
DEF(scissor, 4, glScissor(I(0), I(1), I(2), I(3)))
DEF(stencilFunc, 3, glStencilFunc(E(0), I(1), U(2)))
DEF(stencilFuncSeparate, 4, glStencilFuncSeparate(E(0), E(1), I(2), U(3)))
DEF(stencilMask, 1, glStencilMask(U(0)))
DEF(stencilMaskSeparate, 2, glStencilMaskSeparate(E(0), U(1)))
DEF(stencilOp, 3, glStencilOp(E(0), E(1), E(2)))
DEF(stencilOpSeparate, 4, glStencilOpSeparate(E(0), E(1), E(2), E(3)))
DEF(viewport, 4, glViewport(I(0), I(1), I(2), I(3)))
DEF(flush, 0, glFlush())
DEF(finish, 0, glFinish())
DEFR(isEnabled, 1, return ret_b(env, glIsEnabled(E(0)));)
DEFR(getError, 0, GLenum e = glGetError(); if (!e && g_softErr) { e = g_softErr; g_softErr = 0; } return ret_d(env, e);)
// FLIP_Y / PREMULTIPLY / COLORSPACE are handled on upload (JS passes the flags), only alignment goes to GL
DEF(pixelStorei, 2, GLenum p = E(0);
  if (p == GL_UNPACK_ALIGNMENT || p == GL_PACK_ALIGNMENT) {
    GLint al = I(1);
    if (al == 1 || al == 2 || al == 4 || al == 8) {
      if (p == GL_UNPACK_ALIGNMENT) g_unpackAlign = al;
      else g_packAlign = al;
      glPixelStorei(p, al);
    } else {
      g_softErr = GL_INVALID_VALUE;
    }
  })

// ---- buffers ----
DEFR(createBuffer, 0, GLuint i = 0; glGenBuffers(1, &i); return ret_d(env, i);)
#define BUF_CACHE_N 256
typedef struct { GLuint id; GLsizeiptr size; GLenum usage; uint8_t state; } BufMeta; // state: 0=empty, 1=used, 2=tombstone
static BufMeta g_bufs[BUF_CACHE_N];
static GLuint g_boundAb;
static void buf_cache_reset(void) { memset(g_bufs, 0, sizeof g_bufs); g_boundAb = 0; }
static BufMeta *buf_cache_find(GLuint id) {
  if (!id) return NULL;
  unsigned h = (id * 2654435761u) & (BUF_CACHE_N - 1);
  for (unsigned i = 0; i < 32; i++) {
    BufMeta *m = &g_bufs[(h + i) & (BUF_CACHE_N - 1)];
    if (m->state == 1 && m->id == id) return m;
    if (m->state == 0) return NULL;
  }
  return NULL;
}
static void buf_cache_set(GLuint id, GLsizeiptr size, GLenum usage) {
  if (!id) return;
  unsigned h = (id * 2654435761u) & (BUF_CACHE_N - 1);
  BufMeta *slot = NULL;
  for (unsigned i = 0; i < 32; i++) {
    BufMeta *m = &g_bufs[(h + i) & (BUF_CACHE_N - 1)];
    if (m->state == 1 && m->id == id) { slot = m; break; }
    if (m->state == 2 && !slot) slot = m;
    if (m->state == 0) { if (!slot) slot = m; break; }
  }
  if (!slot) slot = &g_bufs[h];
  slot->id = id; slot->size = size; slot->usage = usage; slot->state = 1;
}
static void buf_cache_del(GLuint id) {
  if (!id) return;
  if (g_boundAb == id) g_boundAb = 0;
  unsigned h = (id * 2654435761u) & (BUF_CACHE_N - 1);
  for (unsigned i = 0; i < 32; i++) {
    BufMeta *m = &g_bufs[(h + i) & (BUF_CACHE_N - 1)];
    if (m->state == 1 && m->id == id) { m->state = 2; m->id = 0; m->size = 0; return; }
    if (m->state == 0) return;
  }
}
DEF(deleteBuffer, 1, GLuint i = U(0); buf_cache_del(i); if (g_inited) glDeleteBuffers(1, &i))
DEF(bindBuffer, 2, GLenum t = E(0); GLuint b = U(1); if (t == GL_ARRAY_BUFFER) g_boundAb = b; glBindBuffer(t, b))
// bufferData(target, typedArray | byteSize, usage) - only cache ARRAY_BUFFER (ELEMENT_ARRAY_BUFFER binding is VAO-local)
DEF(bufferData, 3, void *p; size_t len; GLenum t = E(0); GLenum u = E(2); GLsizeiptr sz;
  if (argbytes(env, a_[1], &p, &len)) { sz = (GLsizeiptr)len; glBufferData(t, sz, p, u); }
  else { sz = (GLsizeiptr)D(1); glBufferData(t, sz, NULL, u); }
  if (t == GL_ARRAY_BUFFER && g_boundAb) buf_cache_set(g_boundAb, sz, u);)
// bufferSubData at offset 0 (PIXI re-uploads its batch/geometry buffers every frame): orphan via cached size/usage (0 glGet* calls on hit)
static int g_orphan = -1;
DEF(setOrphan, 1, g_orphan = B(0) ? 1 : 0)
DEF(bufferSubData, 3, void *p; size_t len; if (argbytes(env, a_[2], &p, &len)) {
  if (g_orphan < 0) { const char *o = getenv("PMZ_ORPHAN"); g_orphan = !(o && o[0] == '0'); }
  GLenum t = E(0); GLintptr off = (GLintptr)D(1);
  if (g_orphan && off == 0) {
    GLsizeiptr size = 0; GLenum usage = GL_DYNAMIC_DRAW;
    BufMeta *m = (t == GL_ARRAY_BUFFER) ? buf_cache_find(g_boundAb) : NULL;
    if (m) { size = m->size; usage = m->usage; }
    else {
      GLint s0 = 0, u0 = GL_DYNAMIC_DRAW;
      glGetBufferParameteriv(t, GL_BUFFER_SIZE, &s0);
      glGetBufferParameteriv(t, GL_BUFFER_USAGE, &u0);
      size = (GLsizeiptr)s0; usage = (GLenum)u0;
      if (t == GL_ARRAY_BUFFER && g_boundAb && size > 0) buf_cache_set(g_boundAb, size, usage);
    }
    if (size == (GLsizeiptr)len) { glBufferData(t, size, p, usage); return NULL; }
    if (size > (GLsizeiptr)len) { glBufferData(t, size, NULL, usage); }
  }
  glBufferSubData(t, off, (GLsizeiptr)len, p); })
DEFR(getBufferParameter, 2, GLint v = 0; glGetBufferParameteriv(E(0), E(1), &v); return ret_d(env, v);)
DEFR(isBuffer, 1, return ret_b(env, glIsBuffer(U(0)));)

// ---- textures ----
DEFR(createTexture, 0, GLuint i = 0; glGenTextures(1, &i); return ret_d(env, i);)
DEF(deleteTexture, 1, GLuint i = U(0); if (g_inited) glDeleteTextures(1, &i))
DEF(bindTexture, 2, glBindTexture(E(0), U(1)))
DEF(texParameteri, 3, glTexParameteri(E(0), E(1), I(2)))
DEF(texParameterf, 3, glTexParameterf(E(0), E(1), F(2)))
DEFR(getTexParameter, 2, GLint v = 0; glGetTexParameteriv(E(0), E(1), &v); return ret_d(env, v);)
DEF(generateMipmap, 1, glGenerateMipmap(E(0)))
DEFR(isTexture, 1, return ret_b(env, glIsTexture(U(0)));)
DEF(copyTexImage2D, 8, glCopyTexImage2D(E(0), I(1), E(2), I(3), I(4), I(5), I(6), I(7)))
DEF(copyTexSubImage2D, 8, glCopyTexSubImage2D(E(0), I(1), I(2), I(3), I(4), I(5), I(6), I(7)))

static int comps_of(GLenum f) { switch (f) { case GL_RGBA: case GL_BGRA_EXT: return 4; case GL_RGB: return 3; case GL_LUMINANCE_ALPHA: return 2; default: return 1; } }
static int bpp_of(GLenum f, GLenum t) {
  switch (t) {
  case GL_UNSIGNED_BYTE: case GL_BYTE: return comps_of(f);
  case GL_UNSIGNED_SHORT_4_4_4_4: case GL_UNSIGNED_SHORT_5_5_5_1: case GL_UNSIGNED_SHORT_5_6_5: case GL_UNSIGNED_SHORT: return 2;
  case GL_UNSIGNED_INT: return 4;
  case GL_FLOAT: return comps_of(f) * 4;
  case 0x8D61: return comps_of(f) * 2;   // HALF_FLOAT_OES
  default: return comps_of(f);
  }
}
static size_t row_bytes(int w, int bpp, int align) {
  if (w <= 0 || bpp <= 0) return 0;
  if (align < 1) align = 1;
  size_t wu = (size_t)w, bu = (size_t)bpp, au = (size_t)align;
  if (wu > SIZE_MAX / bu) return SIZE_MAX;
  size_t r = wu * bu;
  if (r > SIZE_MAX - (au - 1u)) return SIZE_MAX;
  return (r + au - 1u) / au * au;
}
static size_t bytes_needed(int w, int h, GLenum f, GLenum t, int align) {
  if (w <= 0 || h <= 0) return 0;
  int bpp = bpp_of(f, t);
  size_t rb = row_bytes(w, bpp, align);
  if (rb == SIZE_MAX) return SIZE_MAX;
  size_t last = (size_t)w * (size_t)bpp;
  if (h > 1) {
    size_t hm1 = (size_t)(h - 1);
    if (rb > 0 && hm1 > SIZE_MAX / rb) return SIZE_MAX;
    size_t prev = rb * hm1;
    if (prev > SIZE_MAX - last) return SIZE_MAX;
    return prev + last;
  }
  return last;
}
static inline int tex_dims_valid(int w, int h) {
  int max_dim = (g_max_tex_size > 0 && g_max_tex_size <= 32768) ? g_max_tex_size : 32768;
  return w >= 0 && h >= 0 && w <= max_dim && h <= max_dim;
}
// Apply UNPACK_FLIP_Y / UNPACK_PREMULTIPLY_ALPHA on a copy of the source rows (GLES has neither). Returns src if nothing to do.
static const uint8_t *prep_pixels(const uint8_t *src, int w, int h, GLenum f, GLenum t, int flip, int premul, uint8_t **owned) {
  *owned = NULL;
  int do_pm = premul && (f == GL_RGBA || f == GL_BGRA_EXT) && t == GL_UNSIGNED_BYTE;
  if ((!flip && !do_pm) || w <= 0 || h <= 0) return src;
  int bpp = bpp_of(f, t); size_t rb = row_bytes(w, bpp, g_unpackAlign);
  if (rb == 0 || rb == SIZE_MAX || (size_t)h > SIZE_MAX / rb) return src;
  uint8_t *out = malloc(rb * (size_t)h); if (!out) return src;
  for (int y = 0; y < h; y++) {
    const uint8_t *s = src + (size_t)(flip ? h - 1 - y : y) * rb; uint8_t *d = out + (size_t)y * rb;
    if (do_pm) {
      for (int x = 0; x < w; x++) {
        unsigned a = s[x * 4 + 3];
        d[x * 4] = (uint8_t)((s[x * 4] * a + 127) / 255); d[x * 4 + 1] = (uint8_t)((s[x * 4 + 1] * a + 127) / 255);
        d[x * 4 + 2] = (uint8_t)((s[x * 4 + 2] * a + 127) / 255); d[x * 4 + 3] = (uint8_t)a;
      }
    } else memcpy(d, s, (size_t)w * bpp);
  }
  *owned = out; return out;
}
// texImage2D(target, level, internalformat, width, height, border, format, type, pixels|null, flipY, premultiply)
DEF(texImage2D, 11,
  void *p = NULL; size_t len = 0; int have = argbytes(env, a_[8], &p, &len);
  int w = I(3), h = I(4); GLenum fmt = E(6), ty = E(7); uint8_t *own = NULL;
  if (!tex_dims_valid(w, h)) { g_softErr = GL_INVALID_VALUE; }
  else if (have && len < bytes_needed(w, h, fmt, ty, g_unpackAlign)) { g_softErr = GL_INVALID_OPERATION; }
  else {
    const uint8_t *src = have ? prep_pixels(p, w, h, fmt, ty, B(9), B(10), &own) : NULL;
    glTexImage2D(E(0), I(1), I(2), w, h, I(5), fmt, ty, src); free(own);
  })
// texSubImage2D(target, level, x, y, width, height, format, type, pixels, flipY, premultiply)
DEF(texSubImage2D, 11,
  void *p = NULL; size_t len = 0; int have = argbytes(env, a_[8], &p, &len);
  int w = I(4), h = I(5); GLenum fmt = E(6), ty = E(7); uint8_t *own = NULL;
  if (!tex_dims_valid(w, h)) { g_softErr = GL_INVALID_VALUE; }
  else if (!have || len < bytes_needed(w, h, fmt, ty, g_unpackAlign)) { g_softErr = GL_INVALID_OPERATION; }
  else { const uint8_t *src = prep_pixels(p, w, h, fmt, ty, B(9), B(10), &own);
    glTexSubImage2D(E(0), I(1), I(2), I(3), w, h, fmt, ty, src); free(own); })
DEF(readPixels, 7,
  void *p; size_t len; int w = I(2), h = I(3); GLenum fmt = E(4), ty = E(5);
  if (!tex_dims_valid(w, h)) g_softErr = GL_INVALID_VALUE;
  else if (!argbytes(env, a_[6], &p, &len) || len < bytes_needed(w, h, fmt, ty, g_packAlign)) g_softErr = GL_INVALID_OPERATION;
  else glReadPixels(I(0), I(1), w, h, fmt, ty, p))

// ---- framebuffers / renderbuffers ----
DEFR(createFramebuffer, 0, GLuint i = 0; glGenFramebuffers(1, &i); return ret_d(env, i);)
DEF(deleteFramebuffer, 1, GLuint i = U(0); if (g_inited) glDeleteFramebuffers(1, &i))
DEF(bindFramebuffer, 2, glBindFramebuffer(E(0), U(1)))
DEF(invalidateDepthStencil, 2,
  if (g_es3 && g_fbo_invalidate && glInvalidateFramebuffer) {
    int mask = I(1);
    GLenum atts[2]; GLsizei n = 0;
    if (mask & 1) atts[n++] = GL_DEPTH_ATTACHMENT;
    if (mask & 2) atts[n++] = GL_STENCIL_ATTACHMENT;
    if (n > 0) glInvalidateFramebuffer(E(0), n, atts);
  })
DEF(framebufferTexture2D, 5, glFramebufferTexture2D(E(0), E(1), E(2), U(3), I(4)))
DEF(framebufferRenderbuffer, 4, glFramebufferRenderbuffer(E(0), E(1), E(2), U(3)))
DEFR(checkFramebufferStatus, 1, return ret_d(env, glCheckFramebufferStatus(E(0)));)
DEFR(getFramebufferAttachmentParameter, 3, GLint v = 0; glGetFramebufferAttachmentParameteriv(E(0), E(1), E(2), &v); return ret_d(env, v);)
DEFR(createRenderbuffer, 0, GLuint i = 0; glGenRenderbuffers(1, &i); return ret_d(env, i);)
DEF(deleteRenderbuffer, 1, GLuint i = U(0); if (g_inited) glDeleteRenderbuffers(1, &i))
DEF(bindRenderbuffer, 2, glBindRenderbuffer(E(0), U(1)))
DEF(renderbufferStorage, 4, glRenderbufferStorage(E(0), E(1), I(2), I(3)))
DEFR(getRenderbufferParameter, 2, GLint v = 0; glGetRenderbufferParameteriv(E(0), E(1), &v); return ret_d(env, v);)
DEFR(isFramebuffer, 1, return ret_b(env, glIsFramebuffer(U(0)));)
DEFR(isRenderbuffer, 1, return ret_b(env, glIsRenderbuffer(U(0)));)

// ---- shaders / programs ----
DEFR(createShader, 1, return ret_d(env, glCreateShader(E(0)));)
DEF(deleteShader, 1, if (g_inited) glDeleteShader(U(0)))
DEF(shaderSource, 2, char *s = arg_utf8(env, a_[1]); if (s) { const char *c = s; glShaderSource(U(0), 1, &c, NULL); free(s); })
DEF(compileShader, 1, glCompileShader(U(0)))
DEFR(getShaderParameter, 2, GLint v = 0; glGetShaderiv(U(0), E(1), &v); return ret_d(env, v);)
DEFR(getShaderInfoLog, 1,
  GLint n = 0; glGetShaderiv(U(0), GL_INFO_LOG_LENGTH, &n); char *s = calloc(n + 1, 1); GLsizei l = 0;
  if (n > 0) glGetShaderInfoLog(U(0), n, &l, s); napi_value r = ret_str(env, s); free(s); return r;)
DEFR(isShader, 1, return ret_b(env, glIsShader(U(0)));)
DEFR(getShaderPrecisionFormat, 2, GLint r[2] = {0, 0}; GLint p = 0; glGetShaderPrecisionFormat(E(0), E(1), r, &p); double v[3] = {r[0], r[1], p}; return ret_arr_d(env, v, 3);)
DEFR(createProgram, 0, return ret_d(env, glCreateProgram());)
DEF(deleteProgram, 1, if (g_inited) glDeleteProgram(U(0)))
DEF(attachShader, 2, glAttachShader(U(0), U(1)))
DEF(detachShader, 2, glDetachShader(U(0), U(1)))
DEF(linkProgram, 1, glLinkProgram(U(0)))
DEF(validateProgram, 1, glValidateProgram(U(0)))
DEF(useProgram, 1, glUseProgram(U(0)))
DEFR(isProgram, 1, return ret_b(env, glIsProgram(U(0)));)
DEFR(getProgramParameter, 2, GLint v = 0; glGetProgramiv(U(0), E(1), &v); return ret_d(env, v);)
DEFR(getProgramInfoLog, 1,
  GLint n = 0; glGetProgramiv(U(0), GL_INFO_LOG_LENGTH, &n); char *s = calloc(n + 1, 1); GLsizei l = 0;
  if (n > 0) glGetProgramInfoLog(U(0), n, &l, s); napi_value r = ret_str(env, s); free(s); return r;)
DEF(bindAttribLocation, 3, char *s = arg_utf8(env, a_[2]); if (s) { glBindAttribLocation(U(0), U(1), s); free(s); })
DEFR(getAttribLocation, 2, char *s = arg_utf8(env, a_[1]); GLint r = s ? glGetAttribLocation(U(0), s) : -1; free(s); return ret_d(env, r);)
DEFR(getUniformLocation, 2, char *s = arg_utf8(env, a_[1]); GLint r = s ? glGetUniformLocation(U(0), s) : -1; free(s); return ret_d(env, r);)
static napi_value active_info(napi_env env, GLuint prog, GLuint idx, int uniform) {
  char name[256]; GLsizei len = 0; GLint size = 0; GLenum type = 0; name[0] = 0;
  if (uniform) glGetActiveUniform(prog, idx, sizeof name, &len, &size, &type, name);
  else glGetActiveAttrib(prog, idx, sizeof name, &len, &size, &type, name);
  if (!len) return ret_null(env);
  napi_value o; napi_create_object(env, &o);
  set_str(env, o, "name", name); set_int(env, o, "size", size); set_int(env, o, "type", type); return o;
}
DEFR(getActiveUniform, 2, return active_info(env, U(0), U(1), 1);)
DEFR(getActiveAttrib, 2, return active_info(env, U(0), U(1), 0);)
// getUniform(program, location) -> array of 16 numbers (JS reshapes by uniform type)
DEFR(getUniform, 2, GLfloat v[16] = {0}; glGetUniformfv(U(0), I(1), v); double d[16]; for (int i = 0; i < 16; i++) d[i] = v[i]; return ret_arr_d(env, d, 16);)

// ---- uniforms ----
DEF(uniform1f, 2, glUniform1f(I(0), F(1)))
DEF(uniform2f, 3, glUniform2f(I(0), F(1), F(2)))
DEF(uniform3f, 4, glUniform3f(I(0), F(1), F(2), F(3)))
DEF(uniform4f, 5, glUniform4f(I(0), F(1), F(2), F(3), F(4)))
DEF(uniform1i, 2, glUniform1i(I(0), I(1)))
DEF(uniform2i, 3, glUniform2i(I(0), I(1), I(2)))
DEF(uniform3i, 4, glUniform3i(I(0), I(1), I(2), I(3)))
DEF(uniform4i, 5, glUniform4i(I(0), I(1), I(2), I(3), I(4)))
#define UNIFV(js, glfn, comp, T) DEF(js, 2, void *p; size_t len; if (argbytes(env, a_[1], &p, &len)) glfn(I(0), (GLsizei)(len / ((comp) * sizeof(T))), (const T *)p))
UNIFV(uniform1fv, glUniform1fv, 1, GLfloat) UNIFV(uniform2fv, glUniform2fv, 2, GLfloat) UNIFV(uniform3fv, glUniform3fv, 3, GLfloat) UNIFV(uniform4fv, glUniform4fv, 4, GLfloat)
UNIFV(uniform1iv, glUniform1iv, 1, GLint) UNIFV(uniform2iv, glUniform2iv, 2, GLint) UNIFV(uniform3iv, glUniform3iv, 3, GLint) UNIFV(uniform4iv, glUniform4iv, 4, GLint)
#define UNIFM(js, glfn, n2) DEF(js, 3, void *p; size_t len; if (argbytes(env, a_[2], &p, &len)) glfn(I(0), (GLsizei)(len / ((n2) * sizeof(GLfloat))), B(1), (const GLfloat *)p))
UNIFM(uniformMatrix2fv, glUniformMatrix2fv, 4) UNIFM(uniformMatrix3fv, glUniformMatrix3fv, 9) UNIFM(uniformMatrix4fv, glUniformMatrix4fv, 16)

// ---- vertex attributes / drawing ----
DEF(enableVertexAttribArray, 1, glEnableVertexAttribArray(U(0)))
DEF(disableVertexAttribArray, 1, glDisableVertexAttribArray(U(0)))
DEF(vertexAttribPointer, 6, glVertexAttribPointer(U(0), I(1), E(2), B(3), I(4), PTR(5)))
DEF(vertexAttrib1f, 2, glVertexAttrib1f(U(0), F(1)))
DEF(vertexAttrib2f, 3, glVertexAttrib2f(U(0), F(1), F(2)))
DEF(vertexAttrib3f, 4, glVertexAttrib3f(U(0), F(1), F(2), F(3)))
DEF(vertexAttrib4f, 5, glVertexAttrib4f(U(0), F(1), F(2), F(3), F(4)))
#define ATTRV(js, glfn, comp) DEF(js, 2, void *p; size_t len; if (argbytes(env, a_[1], &p, &len) && len >= (comp) * sizeof(GLfloat)) glfn(U(0), (const GLfloat *)p))
ATTRV(vertexAttrib1fv, glVertexAttrib1fv, 1) ATTRV(vertexAttrib2fv, glVertexAttrib2fv, 2) ATTRV(vertexAttrib3fv, glVertexAttrib3fv, 3) ATTRV(vertexAttrib4fv, glVertexAttrib4fv, 4)
DEFR(getVertexAttrib, 2, GLint v = 0; glGetVertexAttribiv(U(0), E(1), &v); return ret_d(env, v);)
DEFR(getVertexAttribOffset, 2, void *p = NULL; glGetVertexAttribPointerv(U(0), E(1), &p); return ret_d(env, (double)(uintptr_t)p);)
DEF(drawArrays, 3, glDrawArrays(E(0), I(1), I(2)))
DEF(drawElements, 4, glDrawElements(E(0), I(1), E(2), PTR(3)))
DEF(drawArraysInstanced, 4, if (glDrawArraysInstanced) glDrawArraysInstanced(E(0), I(1), I(2), I(3)); else g_softErr = GL_INVALID_OPERATION)
DEF(drawElementsInstanced, 5, if (glDrawElementsInstanced) glDrawElementsInstanced(E(0), I(1), E(2), PTR(3), I(4)); else g_softErr = GL_INVALID_OPERATION)
DEF(vertexAttribDivisor, 2, if (glVertexAttribDivisor) glVertexAttribDivisor(U(0), U(1)); else g_softErr = GL_INVALID_OPERATION)
DEFR(createVertexArray, 0, GLuint i = 0; if (glGenVertexArrays) glGenVertexArrays(1, &i); else g_softErr = GL_INVALID_OPERATION; return ret_d(env, i);)
DEF(deleteVertexArray, 1, GLuint i = U(0); if (g_inited && glDeleteVertexArrays) glDeleteVertexArrays(1, &i))
DEF(bindVertexArray, 1, if (glBindVertexArray) glBindVertexArray(U(0)); else g_softErr = GL_INVALID_OPERATION)
DEFR(isVertexArray, 1, return ret_b(env, glIsVertexArray ? glIsVertexArray(U(0)) : 0);)

// ---- queries ----
DEFR(getString, 1, return ret_str(env, (const char *)glGetString(E(0)));)
DEFR(getIntegerv, 2, GLint v[16] = {0}; int n = I(1); if (n > 16) n = 16; glGetIntegerv(E(0), v); double d[16]; for (int i = 0; i < n; i++) d[i] = v[i]; return ret_arr_d(env, d, n);)
DEFR(getFloatv, 2, GLfloat v[16] = {0}; int n = I(1); if (n > 16) n = 16; glGetFloatv(E(0), v); double d[16]; for (int i = 0; i < n; i++) d[i] = v[i]; return ret_arr_d(env, d, n);)
DEFR(getBooleanv, 2, GLboolean v[16] = {0}; int n = I(1); if (n > 16) n = 16; glGetBooleanv(E(0), v); double d[16]; for (int i = 0; i < n; i++) d[i] = v[i]; return ret_arr_d(env, d, n);)

// ---- PNG ----
static void ext_mem_free_cb(napi_env env, void *data, void *hint) {
  size_t sz = (size_t)(uintptr_t)hint;
  if (sz) { int64_t adj; napi_adjust_external_memory(env, -(int64_t)sz, &adj); }
  free(data);
}
static uint8_t *rgba_downsample(const uint8_t *src, int sw, int sh, int dw, int dh) {
  if (!src || sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return NULL;
  uint8_t *out = malloc((size_t)dw * (size_t)dh * 4);
  if (!out) return NULL;
  for (int y = 0; y < dh; y++) {
    int sy = (int)(((int64_t)y * sh) / dh);
    if (sy >= sh) sy = sh - 1;
    const uint8_t *srow = src + (size_t)sy * (size_t)sw * 4;
    uint8_t *drow = out + (size_t)y * (size_t)dw * 4;
    for (int x = 0; x < dw; x++) {
      int sx = (int)(((int64_t)x * sw) / dw);
      if (sx >= sw) sx = sw - 1;
      memcpy(drow + (size_t)x * 4, srow + (size_t)sx * 4, 4);
    }
  }
  return out;
}
static napi_value rgba_result(napi_env env, uint8_t *buf, size_t size, int w, int h) {
  int orig_w = w, orig_h = h;
  if (g_max_tex_size > 0 && (w > g_max_tex_size || h > g_max_tex_size)) {
    double s = (double)g_max_tex_size / (double)(w > h ? w : h);
    int dw = (int)floor(w * s); if (dw < 1) dw = 1; if (dw > g_max_tex_size) dw = g_max_tex_size;
    int dh = (int)floor(h * s); if (dh < 1) dh = 1; if (dh > g_max_tex_size) dh = g_max_tex_size;
    uint8_t *scaled = rgba_downsample(buf, w, h, dw, dh);
    if (scaled) {
      free(buf);
      buf = scaled;
      size = (size_t)dw * (size_t)dh * 4;
      w = dw;
      h = dh;
    }
  }
  napi_value o, ab, ta; napi_create_object(env, &o);
  if (napi_create_external_arraybuffer(env, buf, size, ext_mem_free_cb, (void *)(uintptr_t)size, &ab) != napi_ok) {
    free(buf);
    napi_throw_error(env, NULL, "rgba_result: failed to create external buffer");
    return NULL;
  }
  if (size) { int64_t adj; napi_adjust_external_memory(env, (int64_t)size, &adj); }
  napi_create_typedarray(env, napi_uint8_array, size, ab, 0, &ta);
  set_int(env, o, "width", w); set_int(env, o, "height", h);
  if (w != orig_w || h != orig_h) { set_int(env, o, "origWidth", orig_w); set_int(env, o, "origHeight", orig_h); }
  napi_set_named_property(env, o, "data", ta);
  return o;
}
DEFR(rgbaDownsample, 5,
  void *p; size_t len;
  if (!argbytes(env, a_[0], &p, &len)) { napi_throw_type_error(env, NULL, "rgbaDownsample: buffer expected"); return NULL; }
  int sw = I(1), sh = I(2), dw = I(3), dh = I(4);
  if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0 || len < (size_t)sw * (size_t)sh * 4) return ret_null(env);
  uint8_t *out = rgba_downsample((const uint8_t *)p, sw, sh, dw, dh);
  if (!out) { napi_throw_error(env, NULL, "rgbaDownsample: out of memory"); return NULL; }
  size_t out_sz = (size_t)dw * (size_t)dh * 4;
  napi_value ab, ta;
  if (napi_create_external_arraybuffer(env, out, out_sz, ext_mem_free_cb, (void *)(uintptr_t)out_sz, &ab) != napi_ok) {
    free(out);
    napi_throw_error(env, NULL, "rgbaDownsample: failed to create external buffer");
    return NULL;
  }
  if (out_sz) { int64_t adj; napi_adjust_external_memory(env, (int64_t)out_sz, &adj); }
  napi_create_typedarray(env, napi_uint8_array, out_sz, ab, 0, &ta);
  return ta;)
DEFR(mallocTrim, 0,
#ifdef __GLIBC__
  return ret_d(env, malloc_trim(0));
#else
  return ret_d(env, 0);
#endif
)
static napi_value AdjustExternalMemory(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value a_[1]; napi_get_cb_info(env, info, &argc, a_, NULL, NULL);
  double delta = argc > 0 ? arg_d(env, a_, argc, 0) : 0;
  if (!isfinite(delta)) delta = 0;
  if (delta > 1e15) delta = 1e15;
  if (delta < -1e15) delta = -1e15;
  int64_t cur = 0;
  napi_adjust_external_memory(env, (int64_t)delta, &cur);
  napi_value r; napi_create_double(env, (double)cur, &r);
  return r;
}
// decodePng(bytes) -> { width, height, data: Uint8Array RGBA non-premultiplied }  (data is an external buffer, freed by GC)
static napi_value DecodePng(napi_env env, napi_callback_info info) {
  BEGIN(1); void *p; size_t len;
  if (!argbytes(env, a_[0], &p, &len)) { napi_throw_type_error(env, NULL, "decodePng: buffer expected"); return NULL; }
  png_image img; memset(&img, 0, sizeof img); img.version = PNG_IMAGE_VERSION;
  if (!png_image_begin_read_from_memory(&img, p, len)) { napi_throw_error(env, NULL, img.message); png_image_free(&img); return NULL; }
  img.format = PNG_FORMAT_RGBA;
  size_t size = PNG_IMAGE_SIZE(img); uint8_t *buf = malloc(size ? size : 1);
  if (!buf) { png_image_free(&img); napi_throw_error(env, NULL, "decodePng: out of memory"); return NULL; }
  if (!png_image_finish_read(&img, NULL, buf, 0, NULL)) { char m[256]; snprintf(m, sizeof m, "%s", img.message); free(buf); png_image_free(&img); napi_throw_error(env, NULL, m); return NULL; }
  return rgba_result(env, buf, size, (int)img.width, (int)img.height);
}

// ---- JPEG / WebP (same result shape as decodePng) ----
struct jerr { struct jpeg_error_mgr pub; jmp_buf jb; char msg[JMSG_LENGTH_MAX]; };
static void jerr_exit(j_common_ptr c) { struct jerr *e = (struct jerr *)c->err; (*c->err->format_message)(c, e->msg); longjmp(e->jb, 1); }
static void jerr_silent(j_common_ptr c, int lvl) {}
// decodeJpeg(bytes) -> { width, height, data RGBA (alpha 255) }; CMYK/YCCK are converted by libjpeg-turbo to RGB
static napi_value DecodeJpeg(napi_env env, napi_callback_info info) {
  BEGIN(1); void *p; size_t len;
  if (!argbytes(env, a_[0], &p, &len)) { napi_throw_type_error(env, NULL, "decodeJpeg: buffer expected"); return NULL; }
  struct jpeg_decompress_struct c; struct jerr je; uint8_t *volatile buf = NULL;
  c.err = jpeg_std_error(&je.pub); je.pub.error_exit = jerr_exit; je.pub.emit_message = jerr_silent; je.msg[0] = 0;
  if (setjmp(je.jb)) { jpeg_destroy_decompress(&c); free(buf); napi_throw_error(env, NULL, je.msg[0] ? je.msg : "decodeJpeg failed"); return NULL; }
  jpeg_create_decompress(&c); jpeg_mem_src(&c, p, len); jpeg_read_header(&c, TRUE);
  c.out_color_space = (c.jpeg_color_space == JCS_CMYK || c.jpeg_color_space == JCS_YCCK) ? JCS_CMYK : JCS_EXT_RGBA;
  if (c.out_color_space == JCS_CMYK) c.out_color_space = JCS_RGB;   // libjpeg-turbo converts YCCK/CMYK -> RGB; expand to RGBA below
  jpeg_start_decompress(&c);
  int w = c.output_width, h = c.output_height, nc = c.output_components; size_t size = (size_t)w * h * 4;
  buf = malloc(size ? size : 1); if (!buf) { jpeg_destroy_decompress(&c); napi_throw_error(env, NULL, "decodeJpeg: out of memory"); return NULL; }
  while (c.output_scanline < c.output_height) {
    uint8_t *row = buf + (size_t)c.output_scanline * w * 4; JSAMPROW rp = row; jpeg_read_scanlines(&c, &rp, 1);
    if (nc == 3) for (int x = w - 1; x >= 0; x--) { row[x * 4 + 3] = 255; row[x * 4 + 2] = row[x * 3 + 2]; row[x * 4 + 1] = row[x * 3 + 1]; row[x * 4] = row[x * 3]; }   // RGB rows were read into the RGBA row: expand in place, back to front
    else if (nc == 1) for (int x = w - 1; x >= 0; x--) { uint8_t g = row[x]; row[x * 4] = row[x * 4 + 1] = row[x * 4 + 2] = g; row[x * 4 + 3] = 255; }
  }
  jpeg_finish_decompress(&c); jpeg_destroy_decompress(&c);
  return rgba_result(env, buf, size, w, h);
}
static napi_value make_ext_u8(napi_env env, uint8_t *buf, size_t size) {
  napi_value ab, ta;
  if (napi_create_external_arraybuffer(env, buf, size, ext_mem_free_cb, (void *)(uintptr_t)size, &ab) != napi_ok) {
    free(buf);
    return NULL;
  }
  if (size) { int64_t adj; napi_adjust_external_memory(env, (int64_t)size, &adj); }
  napi_create_typedarray(env, napi_uint8_array, size, ab, 0, &ta);
  return ta;
}

static uint32_t read_u24_le(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16);
}
static uint32_t read_u32_le(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static int decode_anim_webp(napi_env env, const uint8_t *p, size_t len, napi_value *out_obj) {
  if (len < 22 || memcmp(p, "RIFF", 4) != 0 || memcmp(p + 8, "WEBP", 4) != 0) return 0;
  size_t pos = 12;
  int has_anim = 0, cw = 0, ch = 0;
  while (pos + 8 <= len) {
    const uint8_t *chdr = p + pos;
    uint32_t csz = read_u32_le(chdr + 4);
    size_t pay = pos + 8;
    size_t step = 8u + (size_t)csz + ((csz & 1u) ? 1u : 0u);
    if (pay + csz > len) break;
    if (memcmp(chdr, "VP8X", 4) == 0 && csz >= 10) {
      if (p[pay] & 0x02) {
        has_anim = 1;
        cw = (int)read_u24_le(p + pay + 4) + 1;
        ch = (int)read_u24_le(p + pay + 7) + 1;
      }
      break;
    }
    pos += step;
  }
  if (!has_anim || cw <= 0 || ch <= 0 || cw > 8192 || ch > 8192) return 0;
  size_t frame_bytes = (size_t)cw * (size_t)ch * 4u;
  if (frame_bytes > PMZ_GIF_MAX_BYTES) return 0;

  int out_w = cw, out_h = ch;
  if (g_max_tex_size > 0 && (cw > g_max_tex_size || ch > g_max_tex_size)) {
    double sc = (double)g_max_tex_size / (double)(cw > ch ? cw : ch);
    out_w = (int)floor(cw * sc); if (out_w < 1) out_w = 1; if (out_w > g_max_tex_size) out_w = g_max_tex_size;
    out_h = (int)floor(ch * sc); if (out_h < 1) out_h = 1; if (out_h > g_max_tex_size) out_h = g_max_tex_size;
  }
  size_t out_frame_bytes = (size_t)out_w * (size_t)out_h * 4u;

  uint8_t *canvas = (uint8_t *)calloc(1, frame_bytes);
  if (!canvas) return -1;

  napi_value frames_arr;
  napi_create_array(env, &frames_arr);
  napi_value first_ta = NULL;
  uint32_t fidx = 0;
  size_t total_bytes = 0;

  pos = 12;
  while (pos + 8 <= len && fidx < PMZ_GIF_MAX_FRAMES && total_bytes + out_frame_bytes <= PMZ_GIF_MAX_BYTES) {
    const uint8_t *chdr = p + pos;
    uint32_t csz = read_u32_le(chdr + 4);
    size_t pay = pos + 8;
    size_t step = 8u + (size_t)csz + ((csz & 1u) ? 1u : 0u);
    if (pay + csz > len) break;
    if (memcmp(chdr, "ANMF", 4) == 0 && csz > 16) {
      int fx = (int)read_u24_le(p + pay) * 2;
      int fy = (int)read_u24_le(p + pay + 3) * 2;
      int dur = (int)read_u24_le(p + pay + 12);
      uint8_t flags = p[pay + 15];
      size_t sub_len = csz - 16;
      size_t synth_len = 12 + sub_len;
      uint8_t *synth = (uint8_t *)malloc(synth_len);
      if (!synth) { free(canvas); return -1; }
      memcpy(synth, "RIFF", 4);
      uint32_t riff_sz = (uint32_t)(4 + sub_len);
      synth[4] = (uint8_t)(riff_sz & 0xff);
      synth[5] = (uint8_t)((riff_sz >> 8) & 0xff);
      synth[6] = (uint8_t)((riff_sz >> 16) & 0xff);
      synth[7] = (uint8_t)((riff_sz >> 24) & 0xff);
      memcpy(synth + 8, "WEBP", 4);
      memcpy(synth + 12, p + pay + 16, sub_len);

      int dw = 0, dh = 0;
      if (!WebPGetInfo(synth, synth_len, &dw, &dh) || dw <= 0 || dh <= 0 ||
          dw > 8192 || dh > 8192 || (size_t)dw * (size_t)dh > (64u * 1024u * 1024u)) {
        free(synth);
        pos += step;
        continue;
      }
      uint8_t *dec = WebPDecodeRGBA(synth, synth_len, &dw, &dh);
      free(synth);
      if (!dec) {
        pos += step;
        continue;
      }
      if (dw > 0 && dh > 0 && dw <= 8192 && dh <= 8192) {
        int no_blend = (flags & 0x02) != 0;
        for (int y = 0; y < dh; y++) {
          int cy = fy + y;
          if (cy < 0 || cy >= ch) continue;
          for (int x = 0; x < dw; x++) {
            int cx = fx + x;
            if (cx < 0 || cx >= cw) continue;
            const uint8_t *s = dec + ((size_t)y * (size_t)dw + (size_t)x) * 4u;
            uint8_t *d = canvas + ((size_t)cy * (size_t)cw + (size_t)cx) * 4u;
            if (no_blend || s[3] == 255) {
              d[0] = s[0]; d[1] = s[1]; d[2] = s[2]; d[3] = s[3];
            } else if (s[3] > 0) {
              uint32_t sa = s[3], da = d[3];
              uint32_t oa = sa + ((da * (255u - sa) + 127u) / 255u);
              if (oa > 0) {
                d[0] = (uint8_t)((s[0] * sa + ((d[0] * da * (255u - sa) + 127u) / 255u)) / oa);
                d[1] = (uint8_t)((s[1] * sa + ((d[1] * da * (255u - sa) + 127u) / 255u)) / oa);
                d[2] = (uint8_t)((s[2] * sa + ((d[2] * da * (255u - sa) + 127u) / 255u)) / oa);
                d[3] = (uint8_t)oa;
              }
            }
          }
        }
        uint8_t *snap = NULL;
        if (out_w != cw || out_h != ch) {
          snap = rgba_downsample(canvas, cw, ch, out_w, out_h);
        } else {
          snap = (uint8_t *)malloc(out_frame_bytes ? out_frame_bytes : 1);
          if (snap) memcpy(snap, canvas, out_frame_bytes);
        }
        if (!snap) { WebPFree(dec); free(canvas); return -1; }
        napi_value ta = make_ext_u8(env, snap, out_frame_bytes);
        if (!ta) { WebPFree(dec); free(canvas); return -1; }
        if (!first_ta) first_ta = ta;
        napi_value fobj;
        napi_create_object(env, &fobj);
        napi_set_named_property(env, fobj, "data", ta);
        set_int(env, fobj, "delayMs", dur > 0 ? dur : 100);
        napi_set_element(env, frames_arr, fidx++, fobj);
        total_bytes += out_frame_bytes;

        if (flags & 0x01) {
          for (int y = 0; y < dh; y++) {
            int cy = fy + y;
            if (cy < 0 || cy >= ch) continue;
            for (int x = 0; x < dw; x++) {
              int cx = fx + x;
              if (cx < 0 || cx >= cw) continue;
              uint8_t *d = canvas + ((size_t)cy * (size_t)cw + (size_t)cx) * 4u;
              d[0] = d[1] = d[2] = d[3] = 0;
            }
          }
        }
      }
      WebPFree(dec);
    }
    pos += step;
  }
  free(canvas);
  if (fidx == 0) return 0;

  napi_value o;
  napi_create_object(env, &o);
  set_int(env, o, "width", out_w);
  set_int(env, o, "height", out_h);
  if (out_w != cw || out_h != ch) { set_int(env, o, "origWidth", cw); set_int(env, o, "origHeight", ch); }
  napi_set_named_property(env, o, "data", first_ta);
  napi_set_named_property(env, o, "frames", frames_arr);
  *out_obj = o;
  return 1;
}

// decodeWebp(bytes) -> { width, height, data RGBA non-premultiplied, frames? }
static napi_value DecodeWebp(napi_env env, napi_callback_info info) {
  BEGIN(1); void *p; size_t len;
  if (!argbytes(env, a_[0], &p, &len)) { napi_throw_type_error(env, NULL, "decodeWebp: buffer expected"); return NULL; }
  napi_value anim_obj = NULL;
  int ar = decode_anim_webp(env, (const uint8_t *)p, len, &anim_obj);
  if (ar == 1) return anim_obj;
  if (ar < 0) { napi_throw_error(env, NULL, "decodeWebp: out of memory"); return NULL; }
  int w = 0, h = 0; if (!WebPGetInfo(p, len, &w, &h)) { napi_throw_error(env, NULL, "decodeWebp: not a WebP"); return NULL; }
  uint8_t *rgba = WebPDecodeRGBA(p, len, &w, &h); if (!rgba) { napi_throw_error(env, NULL, "decodeWebp failed"); return NULL; }
  size_t size = (size_t)w * h * 4; uint8_t *buf = malloc(size ? size : 1);   // copy: the WebP buffer must be released with WebPFree, our external buffer with free
  if (!buf) { WebPFree(rgba); napi_throw_error(env, NULL, "decodeWebp: out of memory"); return NULL; }
  memcpy(buf, rgba, size); WebPFree(rgba);
  return rgba_result(env, buf, size, w, h);
}

// decodeGif(bytes) -> { width, height, data, frames: [{ data, delayMs }] }
static napi_value DecodeGif(napi_env env, napi_callback_info info) {
  BEGIN(1); void *p; size_t len;
  if (!argbytes(env, a_[0], &p, &len)) { napi_throw_type_error(env, NULL, "decodeGif: buffer expected"); return NULL; }
  pmz_gif_result_t res;
  if (!pmz_gif_decode((const uint8_t *)p, len, &res)) {
    napi_throw_error(env, NULL, "decodeGif: invalid or unsupported GIF");
    return NULL;
  }
  int out_w = res.width, out_h = res.height;
  if (g_max_tex_size > 0 && (res.width > g_max_tex_size || res.height > g_max_tex_size)) {
    double sc = (double)g_max_tex_size / (double)(res.width > res.height ? res.width : res.height);
    out_w = (int)floor(res.width * sc); if (out_w < 1) out_w = 1; if (out_w > g_max_tex_size) out_w = g_max_tex_size;
    out_h = (int)floor(res.height * sc); if (out_h < 1) out_h = 1; if (out_h > g_max_tex_size) out_h = g_max_tex_size;
  }
  size_t frame_bytes = (size_t)out_w * (size_t)out_h * 4u;
  napi_value o, frames_arr, first_ta = NULL;
  napi_create_object(env, &o);
  napi_create_array_with_length(env, (size_t)res.frame_count, &frames_arr);
  for (int i = 0; i < res.frame_count; i++) {
    uint8_t *buf = res.frames[i].rgba;
    res.frames[i].rgba = NULL;
    if (out_w != res.width || out_h != res.height) {
      uint8_t *scaled = rgba_downsample(buf, res.width, res.height, out_w, out_h);
      free(buf);
      if (!scaled) {
        pmz_gif_free(&res);
        napi_throw_error(env, NULL, "decodeGif: out of memory");
        return NULL;
      }
      buf = scaled;
    }
    napi_value ta = make_ext_u8(env, buf, frame_bytes);
    if (!ta) {
      pmz_gif_free(&res);
      napi_throw_error(env, NULL, "decodeGif: failed to create external buffer");
      return NULL;
    }
    if (i == 0) first_ta = ta;
    napi_value fobj;
    napi_create_object(env, &fobj);
    napi_set_named_property(env, fobj, "data", ta);
    set_int(env, fobj, "delayMs", res.frames[i].delay_ms);
    napi_set_element(env, frames_arr, (uint32_t)i, fobj);
  }
  set_int(env, o, "width", out_w);
  set_int(env, o, "height", out_h);
  if (out_w != res.width || out_h != res.height) { set_int(env, o, "origWidth", res.width); set_int(env, o, "origHeight", res.height); }
  napi_set_named_property(env, o, "data", first_ta);
  napi_set_named_property(env, o, "frames", frames_arr);
  pmz_gif_free(&res);
  return o;
}
// writePng(path, width, height, rgba, flipY): used for screenshots
static napi_value WritePng(napi_env env, napi_callback_info info) {
  BEGIN(5); void *p; size_t len; char *path = arg_utf8(env, a_[0]); int w = I(1), h = I(2), flip = B(4);
  if (!path || w <= 0 || h <= 0 || (size_t)w > SIZE_MAX / 4u || (size_t)h > SIZE_MAX / ((size_t)w * 4u) ||
      !argbytes(env, a_[3], &p, &len) || len < (size_t)w * (size_t)h * 4u) {
    free(path); napi_throw_error(env, NULL, "writePng: bad arguments"); return NULL;
  }
  uint8_t *tmp = NULL; const uint8_t *src = p;
  if (flip) {
    tmp = malloc((size_t)w * (size_t)h * 4u);
    if (!tmp) { free(path); napi_throw_error(env, NULL, "writePng: out of memory"); return NULL; }
    for (int y = 0; y < h; y++) memcpy(tmp + (size_t)y * (size_t)w * 4u, (uint8_t *)p + (size_t)(h - 1 - y) * (size_t)w * 4u, (size_t)w * 4u);
    src = tmp;
  }
  png_image img; memset(&img, 0, sizeof img); img.version = PNG_IMAGE_VERSION; img.width = w; img.height = h; img.format = PNG_FORMAT_RGBA;
  int ok = png_image_write_to_file(&img, path, 0, src, 0, NULL);
  char m[256]; snprintf(m, sizeof m, "writePng: %s", img.message); free(tmp); free(path); png_image_free(&img);
  if (!ok) { napi_throw_error(env, NULL, m); return NULL; }
  return NULL;
}

#include "pmzrt_canvas.c"   // Canvas 2D (Cairo + Pango), registers its exports with DEF
#include "pmzrt_audio.c"    // audio mixer + Ogg/FFmpeg decode (WebAudio backend), registers its exports with DEF
#include "pmzrt_video.c"    // native <video> playback (FFmpeg + GLES2 + audio ring), registers its exports with DEF

#define EXPORT(name, fn) do { napi_value fv_; napi_create_function(env, name, NAPI_AUTO_LENGTH, fn, NULL, &fv_); napi_set_named_property(env, exports, name, fv_); } while (0)
NAPI_MODULE_INIT() {
  au_init_mutexes();
  EXPORT("init", Init_); EXPORT("pollEvents", PollEvents); EXPORT("swap", Swap); EXPORT("shutdown", Shutdown); EXPORT("touchInfo", TouchInfo);
  EXPORT("glClearColor", GlClearColor); EXPORT("glClear", GlClear); EXPORT("glViewport", GlViewport);
  EXPORT("drawTestTriangle", DrawTestTriangle); EXPORT("decodePng", DecodePng); EXPORT("decodeJpeg", DecodeJpeg); EXPORT("decodeWebp", DecodeWebp); EXPORT("decodeGif", DecodeGif); EXPORT("writePng", WritePng); EXPORT("adjustExternalMemory", AdjustExternalMemory);
  for (int i = 0; i < g_nregs; i++) EXPORT(g_regs[i].name, g_regs[i].fn);
  napi_value c; napi_create_int32(env, GL_COLOR_BUFFER_BIT, &c); napi_set_named_property(env, exports, "COLOR_BUFFER_BIT", c);
  napi_add_env_cleanup_hook(env, pmz_env_cleanup, NULL);
  return exports;
}
