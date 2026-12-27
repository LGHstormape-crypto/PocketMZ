// pmzrt_audio.c - lock-free SPSC audio mixer behind a WebAudio subset (included by pmzrt.c).
// All sample data lives here as int16 (PCM) or compressed Ogg Vorbis; JS (webaudio.js) holds integer ids.
//   graph: source (int16 PCM or double-buffered Ogg stream) -> gain -> panner -> gain (master) -> destination (id 0)
//   concurrency: JS->callback uses a lock-free SPSC ring (AU_CMD_CAP) + 2-level chunk tables (no realloc races);
//                callback->JS ended notifications use a lock-free SPSC ring (AU_ENDED_CAP);
//                Ogg streaming uses a background prefetch thread with double-buffered 4096-frame slots.
#include <vorbis/vorbisfile.h>
#include <libavformat/avformat.h>
#include <libavcodec/avcodec.h>
#include <libswresample/swresample.h>
#include <libavutil/channel_layout.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

static void vid_mix_audio(float *aL, float *aR, int n, int rate);

#define AU_MAXB 2048        // frames per mixing chunk
#define AU_DEPTH 12         // graph depth limit
#define AU_NEV 32           // automation events per parameter
#define AU_SCHUNK 4096      // decoded frames per streaming slot (~16 KB)
#define AU_STREAM_MIN_SEC 8 // stream Ogg Vorbis longer than this; keep short SEs as full PCM
#define AU_CHUNK_SZ 64
#define AU_MAX_CHUNKS 64
#define AU_CMD_CAP 1024
#define AU_CMD_MASK (AU_CMD_CAP - 1)
#define AU_ENDED_CAP 512
#define AU_ENDED_MASK (AU_ENDED_CAP - 1)
#define AU_MAX_STREAMS 32

typedef struct { const uint8_t *p; size_t n, pos; } AMemR;
static size_t am_read(void *ptr, size_t sz, size_t nm, void *ds) { AMemR *m = ds; size_t want = sz * nm, have = m->n - m->pos; if (want > have) want = have; memcpy(ptr, m->p + m->pos, want); m->pos += want; return sz ? want / sz : 0; }
static int am_seek(void *ds, ogg_int64_t off, int wh) { AMemR *m = ds; int64_t np = wh == SEEK_SET ? off : wh == SEEK_CUR ? (int64_t)m->pos + off : (int64_t)m->n + off; if (np < 0 || np > (int64_t)m->n) return -1; m->pos = np; return 0; }
static int am_close(void *ds) { return 0; }
static long am_tell(void *ds) { return (long)((AMemR *)ds)->pos; }

typedef struct { double t, v, t0, v0, tc; int type; } AEv;     // type 0 set, 1 linear ramp, 2 exponential ramp, 3 setTarget
typedef struct { double v; AEv ev[AU_NEV]; int n; } AParam;
typedef struct { int16_t *d; uint8_t *ogg; size_t ogg_len; int nch; int64_t n; int sr; int refs; int used; uint8_t ext_freed; } ABuf;

typedef struct {
  int16_t pcm[AU_SCHUNK * 2];
  int64_t base;
  int count;
  int ready;
} AStreamSlot;

typedef struct {
  OggVorbis_File vf; AMemR mem; int open; int oc;
  int buf_id;
  AStreamSlot slot[2];
  int cur;
  int64_t total, ls, le;
  int loop;
  int ls_valid; int64_t ls_idx; float ls_L, ls_R;
  int want_slot; int64_t want_pos; int want_pending;
  int loop_dirty; int req_loop; int64_t req_ls, req_le;
  int dead;
  SDL_mutex *vf_mx;
} AStream;

typedef struct {
  int used, type;                        // type 0 gain, 1 panner, 2 source, 3 destination
  AParam p[2];                           // [0] gain, [1] playbackRate
  int *in; int nin, cin;                 // inputs (pull side)
  int out[4]; int nout;
  double pgm[2], pgs[2]; int pneg;       // panner: mono gains L/R, stereo gains L/R, stereo azimuth <= 0
  int vstate;                            // source: 0 not started, 1 playing/scheduled, 2 ended
  int buf; double pos; int64_t startF, stopF, ls, le, endPos; int loop, notify;
  AStream *st;                           // non-NULL for streaming Ogg Vorbis voices
} ANode;

enum {
  AU_CMD_CONNECT = 1,
  AU_CMD_DISCONNECT,
  AU_CMD_PARAM,
  AU_CMD_PAN,
  AU_CMD_START,
  AU_CMD_LOOP,
  AU_CMD_STOP,
  AU_CMD_FREE,
  AU_CMD_BUF_UNREF
};

typedef struct {
  int op;
  int a, b, c;
  double d0, d1, d2, d3, d4, d5;
  int64_t i0, i1, i2, i3;
  void *ptr;
} ACmd;

static SDL_mutex *au_alloc_mx, *au_cap_mx, *au_dev_mx;
static SDL_AudioDeviceID au_dev;
static int au_active, au_reopening;
static char au_cfg_out[512] = "/tmp/pmz-asound-hw.conf";
static int au_rate = 44100, au_blk, au_no_stream;
static int au_want_rate = 44100, au_want_blk = 1024;
static inline int au_get_rate(void) {
  int r = __atomic_load_n(&au_rate, __ATOMIC_ACQUIRE);
  return r > 0 ? r : 44100;
}
// Unidirectional lock order: au_dev_mx -> SDL_LockAudioDevice(au_dev) -> v->mx.
// Never call from au_cb / vid_mix_audio, and never hold while calling SDL_WaitThread.
static void au_init_mutexes(void) {
  if (!au_alloc_mx) au_alloc_mx = SDL_CreateMutex();
  if (!au_cap_mx) au_cap_mx = SDL_CreateMutex();
  if (!au_dev_mx) au_dev_mx = SDL_CreateMutex();
}
static SDL_AudioDeviceID au_audio_lock(void) {
  if (au_dev_mx) SDL_LockMutex(au_dev_mx);
  SDL_AudioDeviceID dev = __atomic_load_n(&au_dev, __ATOMIC_ACQUIRE);
  if (dev) SDL_LockAudioDevice(dev);
  return dev;
}
static void au_audio_unlock(SDL_AudioDeviceID locked_dev) {
  if (locked_dev) SDL_UnlockAudioDevice(locked_dev);
  if (au_dev_mx) SDL_UnlockMutex(au_dev_mx);
}
typedef enum {
  AU_ROUTE_NONE = 0,
  AU_ROUTE_HW = 1,
  AU_ROUTE_BLUEALSA = 2
} AuRouteKind;

typedef struct {
  AuRouteKind kind;
  int card;
  char mac[32];
  char profile[32];
} AuRoute;

static SDL_Thread *au_hotplug_thr;
static volatile int au_hotplug_run;
static AuRoute au_cur_route = { AU_ROUTE_NONE, -1, "", "" };
static double au_vol = 1.0;
static volatile int64_t au_frames;      // frames mixed so far (the clock)

static ABuf  *au_BC[AU_MAX_CHUNKS]; static int au_nB;
static ANode *au_NC[AU_MAX_CHUNKS]; static int au_nN;

static ACmd au_cmds[AU_CMD_CAP];
static uint32_t au_cmd_w, au_cmd_r;
static int64_t au_spsc_pushed, au_spsc_drained;

static int au_ended[AU_ENDED_CAP];
static uint32_t au_ended_w, au_ended_r;

static AStream *au_streams[AU_MAX_STREAMS];
static SDL_Thread *au_stream_thr;
static SDL_sem *au_stream_sem;
static int au_stream_run;
static int64_t au_stream_async_fills, au_stream_sync_fallbacks;

static float au_sc[AU_DEPTH][2][AU_MAXB], au_accL[AU_MAXB], au_accR[AU_MAXB];
static double au_cbNs, au_cbMax; static int64_t au_cbCount, au_cbOver; static double au_sumsq, au_peak; static int64_t au_msamp;
static float *au_cap; static int64_t au_capN, au_capCap; static char au_dumpPath[512];
static int au_inited_sub;

static inline ANode *au_node(int id) {
  int n = __atomic_load_n(&au_nN, __ATOMIC_ACQUIRE);
  if (id < 0 || id >= n) return NULL;
  ANode *blk = __atomic_load_n(&au_NC[id / AU_CHUNK_SZ], __ATOMIC_ACQUIRE);
  return blk ? &blk[id % AU_CHUNK_SZ] : NULL;
}
static inline ABuf *au_buf(int id) {
  int n = __atomic_load_n(&au_nB, __ATOMIC_ACQUIRE);
  if (id < 0 || id >= n) return NULL;
  ABuf *blk = __atomic_load_n(&au_BC[id / AU_CHUNK_SZ], __ATOMIC_ACQUIRE);
  return blk ? &blk[id % AU_CHUNK_SZ] : NULL;
}

// ---- parameters (AudioParam automation) ----
static double ap_eval(const AParam *p, double t) {
  if (p->n == 0) return p->v;
  int i = -1;
  for (int k = 0; k < p->n; k++) { if (p->ev[k].t <= t) i = k; else break; }
  if (i + 1 < p->n) {
    const AEv *e = &p->ev[i + 1];
    if (e->type == 1 || e->type == 2) {
      double t0 = e->t0, v0 = e->v0;
      if (i >= 0) {
        const AEv *prev = &p->ev[i];
        if (prev->type == 3) {
          double rt = (e->t0 >= prev->t && e->t0 < e->t) ? e->t0 : prev->t;
          t0 = rt;
          v0 = prev->tc > 0 ? prev->v + (prev->v0 - prev->v) * exp(-(rt - prev->t) / prev->tc) : prev->v;
        } else {
          t0 = prev->t;
          v0 = prev->v;
        }
      }
      double span = e->t - t0;
      if (span <= 0) return e->v;
      double f = (t - t0) / span; if (f < 0) f = 0; if (f > 1) f = 1;
      if (e->type == 1) return v0 + (e->v - v0) * f;
      if (v0 > 0 && e->v > 0) return v0 * pow(e->v / v0, f);
      return v0 + (e->v - v0) * f;
    }
  }
  if (i < 0) return p->v;
  const AEv *e = &p->ev[i];
  if (e->type == 3) return e->tc > 0 ? e->v + (e->v0 - e->v) * exp(-(t - e->t) / e->tc) : e->v;
  return e->v;
}
static void ap_prune(AParam *p, double t) {
  while (p->n > 1 && p->ev[1].t <= t) { memmove(&p->ev[0], &p->ev[1], (p->n - 1) * sizeof(AEv)); p->n--; }
  if (p->n == 1 && p->ev[0].t <= t) {
    const AEv *e = &p->ev[0];
    if (e->type != 3) { p->v = e->v; p->n = 0; }
    else if (e->tc <= 0 || t - e->t > 12 * e->tc) { p->v = e->v; p->n = 0; }
  }
}
static void ap_op(AParam *p, int op, double v, double t, double tc, double now) {
  if (op == 5) { p->v = v; p->n = 0; return; }
  if (op == 4) {
    double hold = ap_eval(p, t);
    int k = 0; while (k < p->n && p->ev[k].t < t) k++;
    int had_cancelled = (k < p->n);
    p->n = k;
    if (k == 0 && had_cancelled) p->v = hold;
    return;
  }
  if (op == 6) {
    double hold = ap_eval(p, t);
    int k = 0; while (k < p->n && p->ev[k].t < t) k++;
    int hold_type = 0;
    double hold_t0 = t, hold_v0 = hold;
    if (k < p->n && (p->ev[k].type == 1 || p->ev[k].type == 2)) {
      hold_type = p->ev[k].type;
      hold_t0 = p->ev[k].t0;
      hold_v0 = p->ev[k].v0;
    }
    p->n = k;
    if (k == 0 && hold_type == 0) p->v = hold;
    AEv e; memset(&e, 0, sizeof e); e.t = t; e.v = hold; e.t0 = hold_t0; e.v0 = hold_v0; e.type = hold_type;
    if (p->n >= AU_NEV) { memmove(&p->ev[0], &p->ev[1], (AU_NEV - 1) * sizeof(AEv)); p->n--; }
    p->ev[p->n++] = e;
    return;
  }
  int k = p->n; while (k > 0 && p->ev[k - 1].t > t) k--;
  AEv e; memset(&e, 0, sizeof e); e.t = t; e.v = v; e.type = op; e.tc = tc;
  if (op != 0) {
    if (k > 0) { const AEv *l = &p->ev[k - 1]; if (l->type == 3) { e.t0 = now; e.v0 = ap_eval(p, now); } else { e.t0 = l->t; e.v0 = l->v; } }
    else { e.t0 = now; e.v0 = p->v; }
    if (op == 3) { e.t0 = t; e.v0 = ap_eval(p, t); }
  }
  if (p->n >= AU_NEV) { memmove(&p->ev[0], &p->ev[1], (AU_NEV - 1) * sizeof(AEv)); p->n--; if (k > 0) k--; }
  memmove(&p->ev[k + 1], &p->ev[k], (p->n - k) * sizeof(AEv)); p->ev[k] = e; p->n++;
}

// ---- nodes / buffers ----
static int node_alloc(int type) {
  if (au_alloc_mx) SDL_LockMutex(au_alloc_mx);
  int id = -1;
  int nN = __atomic_load_n(&au_nN, __ATOMIC_ACQUIRE);
  for (int i = 1; i < nN; i++) {
    ANode *q = au_node(i);
    if (q && __atomic_load_n(&q->used, __ATOMIC_ACQUIRE) == 0) { id = i; break; }
  }
  if (id < 0) {
    if (nN >= AU_CHUNK_SZ * AU_MAX_CHUNKS) { if (au_alloc_mx) SDL_UnlockMutex(au_alloc_mx); return -1; }
    int c = nN / AU_CHUNK_SZ;
    if (!__atomic_load_n(&au_NC[c], __ATOMIC_ACQUIRE)) {
      ANode *blk = calloc(AU_CHUNK_SZ, sizeof(ANode));
      if (!blk) { if (au_alloc_mx) SDL_UnlockMutex(au_alloc_mx); return -1; }
      __atomic_store_n(&au_NC[c], blk, __ATOMIC_RELEASE);
    }
    id = nN;
    __atomic_store_n(&au_nN, nN + 1, __ATOMIC_RELEASE);
  }
  ANode *n = au_node(id);
  int *old_in = n->in; int old_cin = n->cin;
  memset(n, 0, sizeof *n);
  n->in = old_in; n->cin = old_cin;
  n->type = type; n->p[0].v = 1; n->p[1].v = 1; n->buf = -1; n->stopF = -1; n->endPos = -1;
  n->pgm[0] = n->pgm[1] = 0.70710678; n->pgs[0] = 0; n->pgs[1] = 1; n->pneg = 1;
  __atomic_store_n(&n->used, 1, __ATOMIC_RELEASE);
  if (au_alloc_mx) SDL_UnlockMutex(au_alloc_mx);
  return id;
}

static void buf_unref(int id) {
  ABuf *b = au_buf(id);
  if (!b || !__atomic_load_n(&b->used, __ATOMIC_ACQUIRE)) return;
  if (__atomic_sub_fetch(&b->refs, 1, __ATOMIC_ACQ_REL) <= 0) {
    free(b->d); free(b->ogg); b->d = NULL; b->ogg = NULL;
    b->ogg_len = 0; b->nch = 0; b->n = 0; b->sr = 0; b->refs = 0;
    __atomic_store_n(&b->used, 0, __ATOMIC_RELEASE);
  }
}

static ABuf *buf_try_ref_ex(int id, int allow_ext_freed) {
  ABuf *b = au_buf(id);
  if (!b || !__atomic_load_n(&b->used, __ATOMIC_ACQUIRE)) return NULL;
  if (!allow_ext_freed && __atomic_load_n(&b->ext_freed, __ATOMIC_ACQUIRE)) return NULL;
  int r = __atomic_load_n(&b->refs, __ATOMIC_ACQUIRE);
  while (r > 0) {
    if (!allow_ext_freed && __atomic_load_n(&b->ext_freed, __ATOMIC_ACQUIRE)) return NULL;
    if (__atomic_compare_exchange_n(&b->refs, &r, r + 1, 0, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE)) {
      if (!allow_ext_freed && __atomic_load_n(&b->ext_freed, __ATOMIC_ACQUIRE)) {
        buf_unref(id);
        return NULL;
      }
      return b;
    }
  }
  return NULL;
}

static ABuf *buf_try_ref(int id) {
  return buf_try_ref_ex(id, 0);
}

// ---- double-buffered Ogg Vorbis streaming ----
static void stream_destroy(AStream *s) {
  if (!s) return;
  if (s->open) { ov_clear(&s->vf); s->open = 0; }
  if (s->vf_mx) { SDL_DestroyMutex(s->vf_mx); s->vf_mx = NULL; }
  if (s->buf_id >= 0) { buf_unref(s->buf_id); s->buf_id = -1; }
  free(s);
}

static void stream_retire(AStream *s) {
  if (!s) return;
  if (!__atomic_load_n(&au_stream_run, __ATOMIC_ACQUIRE) || !au_stream_sem) {
    stream_destroy(s);
    return;
  }
  __atomic_store_n(&s->dead, 1, __ATOMIC_RELEASE);
  SDL_SemPost(au_stream_sem);
}

static int stream_register(AStream *s) {
  if (!s) return 0;
  for (int i = 0; i < AU_MAX_STREAMS; i++) {
    AStream *expected = NULL;
    if (__atomic_compare_exchange_n(&au_streams[i], &expected, s, 0, __ATOMIC_ACQ_REL, __ATOMIC_RELAXED)) return 1;
  }
  return 0;
}

static AStream *stream_open(int buf_id, ABuf *b) {
  if (!b || !b->ogg || !b->ogg_len) return NULL;
  AStream *s = calloc(1, sizeof *s);
  if (!s) return NULL;
  s->buf_id = -1;
  s->mem.p = b->ogg; s->mem.n = b->ogg_len; s->mem.pos = 0;
  ov_callbacks cb = { am_read, am_seek, am_close, am_tell };
  if (ov_open_callbacks(&s->mem, &s->vf, NULL, 0, cb) < 0) { free(s); return NULL; }
  s->oc = b->nch > 2 ? 2 : b->nch;
  s->open = 1;
  s->vf_mx = SDL_CreateMutex();
  if (!s->vf_mx) { ov_clear(&s->vf); free(s); return NULL; }
  __atomic_add_fetch(&b->refs, 1, __ATOMIC_ACQ_REL);
  s->buf_id = buf_id;
  return s;
}

static void stream_cache_ls(AStream *s, const ABuf *b, int64_t ls);

static void stream_apply_loop_locked(AStream *s) {
  if (!s || !__atomic_exchange_n(&s->loop_dirty, 0, __ATOMIC_ACQ_REL)) return;
  int new_loop = s->req_loop;
  int64_t new_ls = s->req_ls, new_le = s->req_le;
  int changed = (s->loop != new_loop || s->ls != new_ls || s->le != new_le);
  s->loop = new_loop; s->ls = new_ls; s->le = new_le;
  if (!changed) return;
  for (int k = 0; k < 2; k++) {
    AStreamSlot *sl = &s->slot[k];
    if (__atomic_load_n(&sl->ready, __ATOMIC_ACQUIRE)) {
      int64_t end = sl->base + sl->count;
      if ((s->loop && s->le > s->ls && (end > s->le || sl->base >= s->le)) || (!s->loop && end > s->total)) {
        __atomic_store_n(&sl->ready, 0, __ATOMIC_RELEASE);
      }
    }
  }
  __atomic_store_n(&s->ls_valid, 0, __ATOMIC_RELEASE);
  if (s->loop && s->le > s->ls) {
    ABuf *b = au_buf(s->buf_id);
    if (b) stream_cache_ls(s, b, s->ls);
  }
}

static void stream_fill_slot(AStream *s, int slot_idx, int64_t target) {
  if (!s || !s->open) return;
  stream_apply_loop_locked(s);
  AStreamSlot *sl = &s->slot[slot_idx];
  __atomic_store_n(&sl->ready, 0, __ATOMIC_RELEASE);
  sl->base = target;
  sl->count = 0;
  int64_t cur_pos = target;
  if (s->loop && s->le > s->ls && cur_pos >= s->le) {
    cur_pos = s->ls + (cur_pos - s->ls) % (s->le - s->ls);
    sl->base = cur_pos;
  }
  if (ov_pcm_tell(&s->vf) != cur_pos) {
    if (ov_pcm_seek(&s->vf, cur_pos) != 0) return;
  }
  int bs = 0;
  while (sl->count < AU_SCHUNK) {
    int want = AU_SCHUNK - sl->count;
    if (s->loop && s->le > s->ls && cur_pos < s->le && cur_pos + want > s->le) {
      want = (int)(s->le - cur_pos);
    }
    if (want <= 0) {
      if (s->loop && s->le > s->ls) {
        if (ov_pcm_seek(&s->vf, s->ls) != 0) break;
        cur_pos = s->ls;
        continue;
      }
      break;
    }
    float **pp;
    long got = ov_read_float(&s->vf, &pp, want, &bs);
    if (got == OV_HOLE) continue;
    if (got <= 0) {
      if (s->loop && s->le > s->ls) {
        if (ov_pcm_seek(&s->vf, s->ls) != 0) break;
        cur_pos = s->ls;
        continue;
      }
      break;
    }
    for (int c = 0; c < s->oc; c++) {
      const float *src = pp[c]; int16_t *dst = sl->pcm + sl->count * s->oc + c;
      for (long i = 0; i < got; i++) {
        float v = src[i] * 32768.0f;
        dst[i * s->oc] = v >= 32767 ? 32767 : v <= -32768 ? -32768 : (int16_t)lrintf(v);
      }
    }
    sl->count += (int)got;
    cur_pos += got;
    if (s->loop && s->le > s->ls && cur_pos >= s->le) {
      if (ov_pcm_seek(&s->vf, s->ls) != 0) break;
      cur_pos = s->ls;
    }
  }
  __atomic_store_n(&sl->ready, 1, __ATOMIC_RELEASE);
}

static int SDLCALL au_stream_worker(void *ud) {
  (void)ud;
  while (__atomic_load_n(&au_stream_run, __ATOMIC_ACQUIRE)) {
    int did = 0;
    for (int i = 0; i < AU_MAX_STREAMS; i++) {
      AStream *s = __atomic_load_n(&au_streams[i], __ATOMIC_ACQUIRE);
      if (!s) continue;
      if (__atomic_load_n(&s->dead, __ATOMIC_ACQUIRE)) {
        __atomic_store_n(&au_streams[i], NULL, __ATOMIC_RELEASE);
        stream_destroy(s);
        did = 1;
        continue;
      }
      if (__atomic_load_n(&s->loop_dirty, __ATOMIC_ACQUIRE)) {
        SDL_LockMutex(s->vf_mx);
        if (!__atomic_load_n(&s->dead, __ATOMIC_ACQUIRE)) stream_apply_loop_locked(s);
        SDL_UnlockMutex(s->vf_mx);
        did = 1;
      }
      if (__atomic_load_n(&s->want_pending, __ATOMIC_ACQUIRE)) {
        SDL_LockMutex(s->vf_mx);
        if (!__atomic_load_n(&s->dead, __ATOMIC_ACQUIRE)) {
          int ws = s->want_slot;
          int64_t wp = s->want_pos;
          stream_fill_slot(s, ws, wp);
          __atomic_add_fetch(&au_stream_async_fills, 1, __ATOMIC_RELAXED);
        }
        __atomic_store_n(&s->want_pending, 0, __ATOMIC_RELEASE);
        SDL_UnlockMutex(s->vf_mx);
        did = 1;
      }
    }
    if (!did) SDL_SemWaitTimeout(au_stream_sem, 10);
  }
  return 0;
}

static void stream_request_prefetch(AStream *s, int slot_idx, int64_t pos) {
  if (!s || !au_stream_sem || !__atomic_load_n(&au_stream_run, __ATOMIC_ACQUIRE)) return;
  if (__atomic_load_n(&s->want_pending, __ATOMIC_ACQUIRE)) return;
  if (s->loop && s->le > s->ls && pos >= s->le) pos = s->ls + (pos - s->ls) % (s->le - s->ls);
  if (!s->loop && pos >= s->total) return;
  s->want_slot = slot_idx;
  s->want_pos = pos;
  __atomic_store_n(&s->want_pending, 1, __ATOMIC_RELEASE);
  SDL_SemPost(au_stream_sem);
}

static inline int slot_has(const AStream *s, int slot_idx, int64_t idx, int64_t *off_out) {
  const AStreamSlot *sl = &s->slot[slot_idx];
  if (!__atomic_load_n(&sl->ready, __ATOMIC_ACQUIRE) || sl->count <= 0) return 0;
  if (idx >= sl->base && idx < sl->base + sl->count) {
    *off_out = idx - sl->base;
    return 1;
  }
  if (s->loop && s->le > s->ls) {
    int64_t end = sl->base + sl->count;
    if (end > s->le && idx >= s->ls && idx < s->ls + (end - s->le)) {
      *off_out = (s->le - sl->base) + (idx - s->ls);
      return 1;
    }
  }
  return 0;
}

static void stream_sample(AStream *s, int64_t idx, int64_t total, float *outL, float *outR) {
  if (!s || idx < 0 || idx >= total) { *outL = *outR = 0; return; }
  if (__atomic_load_n(&s->ls_valid, __ATOMIC_ACQUIRE) && !__atomic_load_n(&s->loop_dirty, __ATOMIC_ACQUIRE) && idx == s->ls_idx) { *outL = s->ls_L; *outR = s->ls_R; return; }
  int cur = s->cur, other = cur ^ 1;
  int64_t off = 0;
  if (slot_has(s, cur, idx, &off)) {
    if (off >= s->slot[cur].count / 2 && !__atomic_load_n(&s->slot[other].ready, __ATOMIC_ACQUIRE)) {
      int64_t nxt = s->slot[cur].base + s->slot[cur].count;
      stream_request_prefetch(s, other, nxt);
    }
    const AStreamSlot *sl = &s->slot[cur];
    *outL = (float)sl->pcm[off * s->oc];
    *outR = s->oc == 2 ? (float)sl->pcm[off * s->oc + 1] : *outL;
    return;
  }
  if (slot_has(s, other, idx, &off)) {
    s->cur = other;
    __atomic_store_n(&s->slot[cur].ready, 0, __ATOMIC_RELEASE);
    const AStreamSlot *osl = &s->slot[other];
    int64_t nxt = osl->base + osl->count;
    stream_request_prefetch(s, cur, nxt);
    *outL = (float)osl->pcm[off * s->oc];
    *outR = s->oc == 2 ? (float)osl->pcm[off * s->oc + 1] : *outL;
    return;
  }
  // Rare sync fallback on unexpected seek
  SDL_LockMutex(s->vf_mx);
  stream_fill_slot(s, cur, idx);
  SDL_UnlockMutex(s->vf_mx);
  __atomic_add_fetch(&au_stream_sync_fallbacks, 1, __ATOMIC_RELAXED);
  if (slot_has(s, cur, idx, &off)) {
    const AStreamSlot *sl = &s->slot[cur];
    *outL = (float)sl->pcm[off * s->oc];
    *outR = s->oc == 2 ? (float)sl->pcm[off * s->oc + 1] : *outL;
    stream_request_prefetch(s, other, sl->base + sl->count);
  } else {
    *outL = *outR = 0;
  }
}

static void stream_cache_ls(AStream *s, const ABuf *b, int64_t ls) {
  if (!s || !b || !b->ogg || ls < 0 || ls >= b->n) return;
  if (__atomic_load_n(&s->ls_valid, __ATOMIC_ACQUIRE) && s->ls_idx == ls) return;
  __atomic_store_n(&s->ls_valid, 0, __ATOMIC_RELEASE);
  AMemR m = { b->ogg, b->ogg_len, 0 };
  ov_callbacks cb = { am_read, am_seek, am_close, am_tell };
  OggVorbis_File vf;
  if (ov_open_callbacks(&m, &vf, NULL, 0, cb) < 0) return;
  if (ov_pcm_seek(&vf, ls) == 0) {
    int bs = 0; float **pp;
    for (;;) {
      long got = ov_read_float(&vf, &pp, 1, &bs);
      if (got == OV_HOLE) continue;
      if (got > 0) {
        float v0 = pp[0][0] * 32768.0f;
        int16_t q0 = v0 >= 32767 ? 32767 : v0 <= -32768 ? -32768 : (int16_t)lrintf(v0);
        s->ls_L = (float)q0;
        if (s->oc == 2) {
          float v1 = pp[1][0] * 32768.0f;
          int16_t q1 = v1 >= 32767 ? 32767 : v1 <= -32768 ? -32768 : (int16_t)lrintf(v1);
          s->ls_R = (float)q1;
        } else s->ls_R = s->ls_L;
        s->ls_idx = ls;
        __atomic_store_n(&s->ls_valid, 1, __ATOMIC_RELEASE);
      }
      break;
    }
  }
  ov_clear(&vf);
}

static void unlink_edge(int s, int d) {
  ANode *S = au_node(s), *D = au_node(d);
  if (!S || !D) return;
  for (int i = 0; i < S->nout; i++) if (S->out[i] == d) { S->out[i] = S->out[--S->nout]; break; }
  for (int i = 0; i < D->nin; i++) if (D->in[i] == s) { D->in[i] = D->in[--D->nin]; break; }
}
static void link_edge(int s, int d) {
  ANode *S = au_node(s), *D = au_node(d);
  if (!S || !D || !__atomic_load_n(&S->used, __ATOMIC_ACQUIRE) || !__atomic_load_n(&D->used, __ATOMIC_ACQUIRE) || D->type == 2 || s == d) return;
  for (int i = 0; i < S->nout; i++) if (S->out[i] == d) return;
  if (S->nout >= 4) return;
  if (D->nin >= D->cin) {
    int nc = D->cin ? D->cin * 2 : 4;
    int *ni = realloc(D->in, (size_t)nc * sizeof(int));
    if (!ni) return;
    D->in = ni; D->cin = nc;
  }
  S->out[S->nout++] = d;
  D->in[D->nin++] = s;
}
static void node_release(int id) {
  ANode *n = au_node(id);
  if (!n) return;
  while (n->nout) unlink_edge(id, n->out[0]);
  while (n->nin) unlink_edge(n->in[0], id);
  if (n->st) { stream_retire(n->st); n->st = NULL; }
  if (n->type == 2 && n->vstate == 1) buf_unref(n->buf);
  n->vstate = 2; n->buf = -1;
}
static void voice_end(int id) {
  ANode *n = au_node(id);
  if (!n || n->vstate != 1) return;
  while (n->nout) unlink_edge(id, n->out[0]);
  if (n->st) { stream_retire(n->st); n->st = NULL; }
  buf_unref(n->buf); n->buf = -1; n->vstate = 2;
  if (n->notify) {
    uint32_t w = au_ended_w;
    uint32_t r = __atomic_load_n(&au_ended_r, __ATOMIC_ACQUIRE);
    if ((uint32_t)(w - r) < AU_ENDED_CAP) {
      au_ended[w & AU_ENDED_MASK] = id;
      __atomic_store_n(&au_ended_w, w + 1, __ATOMIC_RELEASE);
    }
  }
}

// ---- SPSC command application (runs on audio callback or JS when !au_dev) ----
static void au_cmd_apply(const ACmd *c) {
  switch (c->op) {
  case AU_CMD_CONNECT: link_edge(c->a, c->b); break;
  case AU_CMD_DISCONNECT: {
    ANode *S = au_node(c->a);
    if (S && S->used) {
      if (c->b < 0) { while (S->nout) unlink_edge(c->a, S->out[0]); }
      else unlink_edge(c->a, c->b);
    }
    break;
  }
  case AU_CMD_PARAM: {
    ANode *n = au_node(c->a);
    if (n && n->used) ap_op(&n->p[c->b ? 1 : 0], c->c, c->d0, c->d1, c->d2, (double)au_frames / au_get_rate());
    break;
  }
  case AU_CMD_PAN: {
    ANode *n = au_node(c->a);
    if (n && n->used) {
      double x = c->d0, z = c->d1;
      double az = atan2(x, fabs(z)) * 180.0 / M_PI;
      double pp = (az + 90) / 180; n->pgm[0] = cos(pp * M_PI / 2); n->pgm[1] = sin(pp * M_PI / 2);
      n->pneg = az <= 0; double p2 = n->pneg ? (az + 90) / 90 : az / 90; n->pgs[0] = cos(p2 * M_PI / 2); n->pgs[1] = sin(p2 * M_PI / 2);
    }
    break;
  }
  case AU_CMD_START: {
    ANode *n = au_node(c->a);
    AStream *ast = (AStream *)c->ptr;
    if (n && n->used && n->type == 2 && n->vstate == 0) {
      n->st = ast; n->buf = c->b; n->vstate = 1; n->notify = 1;
      n->startF = c->i0; n->stopF = -1;
      n->pos = c->d0; n->endPos = c->i1;
      n->loop = c->c != 0; n->ls = c->i2; n->le = c->i3;
    } else {
      if (ast) stream_retire(ast);
      buf_unref(c->b);
    }
    break;
  }
  case AU_CMD_LOOP: {
    ANode *n = au_node(c->a);
    if (n && n->used && n->type == 2 && n->vstate == 1) {
      ABuf *b = au_buf(n->buf);
      if (b && __atomic_load_n(&b->used, __ATOMIC_ACQUIRE)) {
        int loop = c->b != 0;
        int64_t ls = llround(c->d0 * b->sr), le = llround(c->d1 * b->sr);
        if (ls < 0) ls = 0;
        if (le > b->n) le = b->n;
        if (le <= ls) { ls = 0; le = b->n; }
        int changed = (n->loop != loop || n->ls != ls || n->le != le);
        n->loop = loop; n->ls = ls; n->le = le;
        if (n->st && changed) {
          n->st->req_loop = loop;
          n->st->req_ls = ls;
          n->st->req_le = le;
          __atomic_store_n(&n->st->loop_dirty, 1, __ATOMIC_RELEASE);
          if (au_stream_sem) SDL_SemPost(au_stream_sem);
        }
      }
    }
    break;
  }
  case AU_CMD_STOP: {
    ANode *n = au_node(c->a);
    if (n && n->used && n->type == 2 && n->vstate == 1) {
      n->stopF = c->i0;
      if (!__atomic_load_n(&au_active, __ATOMIC_ACQUIRE) && !__atomic_load_n(&au_reopening, __ATOMIC_ACQUIRE)) voice_end(c->a);
    }
    break;
  }
  case AU_CMD_FREE: {
    ANode *n = au_node(c->a);
    if (n && n->used) {
      node_release(c->a);
      __atomic_store_n(&n->used, 0, __ATOMIC_RELEASE);
    }
    break;
  }
  case AU_CMD_BUF_UNREF:
    buf_unref(c->a);
    break;
  }
}

static void au_cmd_drain(void) {
  uint32_t r = au_cmd_r;
  uint32_t w = __atomic_load_n(&au_cmd_w, __ATOMIC_ACQUIRE);
  if (r == w) return;
  int64_t cnt = 0;
  while (r != w) {
    au_cmd_apply(&au_cmds[r & AU_CMD_MASK]);
    r++;
    cnt++;
  }
  __atomic_store_n(&au_cmd_r, r, __ATOMIC_RELEASE);
  __atomic_add_fetch(&au_spsc_drained, cnt, __ATOMIC_RELAXED);
}

static void au_cmd_push(const ACmd *c) {
  __atomic_add_fetch(&au_spsc_pushed, 1, __ATOMIC_RELAXED);
  if (!__atomic_load_n(&au_active, __ATOMIC_ACQUIRE) && !__atomic_load_n(&au_reopening, __ATOMIC_ACQUIRE)) {
    if (au_dev_mx) SDL_LockMutex(au_dev_mx);
    if (!__atomic_load_n(&au_active, __ATOMIC_ACQUIRE)) {
      au_cmd_drain();
      au_cmd_apply(c);
      __atomic_add_fetch(&au_spsc_drained, 1, __ATOMIC_RELAXED);
      if (au_dev_mx) SDL_UnlockMutex(au_dev_mx);
      return;
    }
    if (au_dev_mx) SDL_UnlockMutex(au_dev_mx);
  }
  uint32_t w = au_cmd_w;
  while ((uint32_t)(w - __atomic_load_n(&au_cmd_r, __ATOMIC_ACQUIRE)) >= AU_CMD_CAP) {
    if (!__atomic_load_n(&au_active, __ATOMIC_ACQUIRE) && !__atomic_load_n(&au_reopening, __ATOMIC_ACQUIRE)) {
      if (au_dev_mx) SDL_LockMutex(au_dev_mx);
      if (!__atomic_load_n(&au_active, __ATOMIC_ACQUIRE)) {
        au_cmd_drain();
        au_cmd_apply(c);
        __atomic_add_fetch(&au_spsc_drained, 1, __ATOMIC_RELAXED);
        if (au_dev_mx) SDL_UnlockMutex(au_dev_mx);
        return;
      }
      if (au_dev_mx) SDL_UnlockMutex(au_dev_mx);
    }
    SDL_Delay(1);
  }
  au_cmds[w & AU_CMD_MASK] = *c;
  __atomic_store_n(&au_cmd_w, w + 1, __ATOMIC_RELEASE);
}

// ---- mixing ----
static int voice_mix(int id, float *aL, float *aR, int n, int64_t F0, double t0) {
  ANode *nd = au_node(id);
  if (!nd || nd->vstate != 1) return 0;
  ABuf *b = au_buf(nd->buf);
  if (!b) { voice_end(id); return 0; }
  int i0 = 0, iend = n, stopped = 0;
  if (nd->stopF >= 0 && nd->stopF < F0 + n && nd->stopF <= nd->startF) { voice_end(id); return 0; }
  if (nd->startF >= F0 + n) return b->nch;
  if (nd->startF > F0) i0 = (int)(nd->startF - F0);
  if (nd->stopF >= 0 && nd->stopF < F0 + n) { int64_t s = nd->stopF - F0; iend = s < i0 ? i0 : (int)s; stopped = 1; }
  double rate = ap_eval(&nd->p[1], t0); if (rate < 0) rate = 0;
  int cur_rate = au_get_rate();
  double step = rate * b->sr / cur_rate, pos = nd->pos;
  int64_t len = b->n, ls = nd->ls, le = nd->le, lim = nd->endPos >= 0 && nd->endPos < len ? nd->endPos : len;
  int loop = nd->loop && le > ls; int ended = 0; const int16_t *d = b->d; const float k = 1.0f / 32768.0f; int st = b->nch == 2;
  if (!d) {
    AStream *ast = nd->st;
    if (!ast) { voice_end(id); return 0; }
    for (int i = i0; i < iend; i++) {
      if (loop) { if (pos >= le) { double ll = (double)(le - ls); pos -= ll * floor((pos - ls) / ll); } }
      else if (pos >= lim) { ended = 1; break; }
      int64_t ip = (int64_t)pos; double fr = pos - ip;
      float l, r;
      if (fr == 0) { stream_sample(ast, ip, len, &l, &r); }
      else {
        int64_t i1 = ip + 1;
        if (loop && i1 >= le) i1 = ls + (i1 - le); else if (i1 >= len) i1 = ip;
        float f = (float)fr, l0, r0, l1, r1;
        stream_sample(ast, ip, len, &l0, &r0);
        stream_sample(ast, i1, len, &l1, &r1);
        l = l0 + (l1 - l0) * f; r = r0 + (r1 - r0) * f;
      }
      aL[i] += l * k; aR[i] += r * k;
      pos += step;
    }
  } else {
    for (int i = i0; i < iend; i++) {
      if (loop) { if (pos >= le) { double ll = (double)(le - ls); pos -= ll * floor((pos - ls) / ll); } }
      else if (pos >= lim) { ended = 1; break; }
      int64_t ip = (int64_t)pos; double fr = pos - ip;
      float l, r;
      if (fr == 0) { if (st) { l = d[2 * ip]; r = d[2 * ip + 1]; } else l = r = d[ip]; }
      else {
        int64_t i1 = ip + 1;
        if (loop && i1 >= le) i1 = ls + (i1 - le); else if (i1 >= len) i1 = ip;
        float f = (float)fr;
        if (st) { l = d[2 * ip] + (d[2 * i1] - d[2 * ip]) * f; r = d[2 * ip + 1] + (d[2 * i1 + 1] - d[2 * ip + 1]) * f; }
        else l = r = d[ip] + (d[i1] - d[ip]) * f;
      }
      aL[i] += l * k; aR[i] += r * k;
      pos += step;
    }
  }
  nd->pos = pos;
  if (!loop && !ended && pos >= lim && step > 0) ended = 1;
  if (ended || stopped) voice_end(id);
  return b->nch;
}

static int render_into(int id, float *aL, float *aR, int n, int64_t F0, double t0, int depth) {
  ANode *nd = au_node(id);
  if (!nd || !nd->used || depth >= AU_DEPTH) return 0;
  if (nd->type == 2) return voice_mix(id, aL, aR, n, F0, t0);
  if (nd->type == 3) { int ch = 0; for (int i = nd->nin - 1; i >= 0; i--) {
    if (i >= nd->nin) continue; int c = render_into(nd->in[i], aL, aR, n, F0, t0, depth + 1); if (c > ch) ch = c; } return ch; }
  if (nd->nin == 0) return 0;
  float *tL = au_sc[depth][0], *tR = au_sc[depth][1];
  memset(tL, 0, n * sizeof(float)); memset(tR, 0, n * sizeof(float));
  int ch = 0;
  for (int i = nd->nin - 1; i >= 0; i--) { if (i >= nd->nin) continue; int c = render_into(nd->in[i], tL, tR, n, F0, t0, depth + 1); if (c > ch) ch = c; }
  if (!ch) return 0;
  if (nd->type == 1) {
    if (ch == 1) { float gl = (float)nd->pgm[0], gr = (float)nd->pgm[1]; for (int i = 0; i < n; i++) { aL[i] += tL[i] * gl; aR[i] += tL[i] * gr; } }
    else { float gl = (float)nd->pgs[0], gr = (float)nd->pgs[1];
      if (nd->pneg) for (int i = 0; i < n; i++) { aL[i] += tL[i] + tR[i] * gl; aR[i] += tR[i] * gr; }
      else for (int i = 0; i < n; i++) { aL[i] += tL[i] * gl; aR[i] += tR[i] + tL[i] * gr; } }
    return 2;
  }
  AParam *g = &nd->p[0];
  if (g->n == 0) { float v = (float)g->v; for (int i = 0; i < n; i++) { aL[i] += tL[i] * v; aR[i] += tR[i] * v; } }
  else {
    double inv = 1.0 / au_get_rate();
    for (int i = 0; i < n; i++) { float v = (float)ap_eval(g, (F0 + i) * inv); aL[i] += tL[i] * v; aR[i] += tR[i] * v; }
    ap_prune(g, (F0 + n) * inv);
  }
  return ch;
}

static void au_mix_block(float *out, int n) {
  int cur_rate = au_get_rate();
  int64_t F0 = au_frames; double t0 = (double)F0 / cur_rate;
  memset(au_accL, 0, n * sizeof(float)); memset(au_accR, 0, n * sizeof(float));
  render_into(0, au_accL, au_accR, n, F0, t0, 0);
  vid_mix_audio(au_accL, au_accR, n, cur_rate);
  for (int i = 0; i < n; i++) { out[2 * i] = au_accL[i]; out[2 * i + 1] = au_accR[i]; }
  int nN = __atomic_load_n(&au_nN, __ATOMIC_ACQUIRE);
  for (int s = 1; s < nN; s++) {
    ANode *nd = au_node(s);
    if (nd && nd->used && nd->type == 2 && nd->p[1].n) ap_prune(&nd->p[1], (double)(F0 + n) / cur_rate);
  }
  __atomic_store_n(&au_frames, F0 + n, __ATOMIC_RELEASE);
}

static void SDLCALL au_cb(void *ud, Uint8 *stream, int len) {
  (void)ud;
  struct timespec a, b; clock_gettime(CLOCK_MONOTONIC, &a);
  float *o = (float *)stream; int frames = len / 8;
  au_cmd_drain();
  while (frames > 0) {
    int n = frames < AU_MAXB ? frames : AU_MAXB;
    au_mix_block(o, n);
    if (au_cap) {
      if (au_cap_mx) SDL_LockMutex(au_cap_mx);
      if (au_capN + n * 2 > au_capCap) {
        int64_t newCap = au_capCap * 2 + n * 2;
        float *nc = realloc(au_cap, (size_t)newCap * sizeof(float));
        if (nc) { au_cap = nc; au_capCap = newCap; }
      }
      if (au_cap && au_capN + n * 2 <= au_capCap) { memcpy(au_cap + au_capN, o, n * 2 * sizeof(float)); au_capN += n * 2; }
      if (au_cap_mx) SDL_UnlockMutex(au_cap_mx);
    }
    for (int i = 0; i < n * 2; i++) {
      float v = o[i]; au_sumsq += (double)v * v;
      if (fabsf(v) > au_peak) au_peak = fabsf(v);
      v *= (float)au_vol; o[i] = v > 1 ? 1 : v < -1 ? -1 : v;
    }
    au_msamp += n * 2;
    o += n * 2; frames -= n;
  }
  clock_gettime(CLOCK_MONOTONIC, &b);
  double ns = (b.tv_sec - a.tv_sec) * 1e9 + (b.tv_nsec - a.tv_nsec);
  au_cbNs += ns; if (ns > au_cbMax) au_cbMax = ns; au_cbCount++;
  if (ns > 0.5 * 1e9 * (len / 8) / au_get_rate()) au_cbOver++;
}

// ---- WAV dump & lifecycle ----
static void au_write_dump(void) {
  if (!au_dumpPath[0] || !au_cap) return;
  FILE *f = fopen(au_dumpPath, "wb"); if (!f) return;
  uint32_t dl = (uint32_t)(au_capN * 4), v32; uint16_t v16;
  fwrite("RIFF", 1, 4, f); v32 = 36 + dl; fwrite(&v32, 4, 1, f); fwrite("WAVEfmt ", 1, 8, f);
  v32 = 16; fwrite(&v32, 4, 1, f); v16 = 3; fwrite(&v16, 2, 1, f); v16 = 2; fwrite(&v16, 2, 1, f);
  v32 = au_rate; fwrite(&v32, 4, 1, f); v32 = au_rate * 8; fwrite(&v32, 4, 1, f); v16 = 8; fwrite(&v16, 2, 1, f); v16 = 32; fwrite(&v16, 2, 1, f);
  fwrite("data", 1, 4, f); fwrite(&dl, 4, 1, f); fwrite(au_cap, 4, au_capN, f); fclose(f);
}

// ---- Hotplug switching (BananaOS: BlueALSA <-> hw:0 headphones <-> hw:1 speakers) ----
static int au_is_hex(char c) {
  return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}

static int au_valid_mac(const char *s) {
  if (!s || strlen(s) != 17) return 0;
  for (int i = 0; i < 17; i++) {
    if (i % 3 == 2) {
      if (s[i] != ':') return 0;
    } else if (!au_is_hex(s[i])) {
      return 0;
    }
  }
  return 1;
}

static int au_valid_ident(const char *s) {
  if (!s || !s[0]) return 0;
  for (const char *p = s; *p; p++) {
    char c = *p;
    if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
          (c >= '0' && c <= '9') || c == '_' || c == '-')) {
      return 0;
    }
  }
  return 1;
}

static int au_extract_quoted(const char *hay, const char *key, char *out, size_t out_sz) {
  const char *p = strstr(hay, key);
  if (!p) return 0;
  p += strlen(key);
  while (*p == ' ' || *p == '\t') p++;
  if (*p != '"') return 0;
  p++;
  const char *q = strchr(p, '"');
  if (!q) return 0;
  size_t len = (size_t)(q - p);
  if (len == 0 || len >= out_sz) return 0;
  memcpy(out, p, len);
  out[len] = '\0';
  return 1;
}

static int au_route_eq(const AuRoute *a, const AuRoute *b) {
  if (a->kind != b->kind) return 0;
  if (a->kind == AU_ROUTE_HW) return a->card == b->card;
  if (a->kind == AU_ROUTE_BLUEALSA) {
    return strcmp(a->mac, b->mac) == 0 && strcmp(a->profile, b->profile) == 0;
  }
  return 1;
}

static int au_parse_hw_card(const char *buf) {
  const char *p = strstr(buf, "playback.pcm");
  const char *hw = p ? strstr(p, "\"hw:") : NULL;
  if (hw) return atoi(hw + 4);
  const char *ctl = strstr(buf, "ctl.!default");
  if (ctl) {
    const char *c = strstr(ctl, "card");
    if (c) return atoi(c + 4);
  }
  hw = strstr(buf, "\"hw:");
  return hw ? atoi(hw + 4) : -1;
}

static int au_parse_route_file(const char *path, AuRoute *out) {
  memset(out, 0, sizeof *out);
  out->kind = AU_ROUTE_NONE;
  out->card = -1;
  FILE *f = fopen(path, "r");
  if (!f) return -1;
  char buf[2048];
  size_t n = fread(buf, 1, sizeof buf - 1, f);
  fclose(f);
  buf[n] = '\0';

  int fb_card = au_parse_hw_card(buf);
  const char *pb = strstr(buf, "playback.pcm");
  const char *scope = pb ? pb : buf;
  const char *ba = strstr(scope, "type bluealsa");
  if (!ba && pb) ba = strstr(buf, "type bluealsa");
  if (ba) {
    char mac[32] = "";
    char prof[32] = "a2dp";
    if (au_extract_quoted(ba, "device", mac, sizeof mac) && au_valid_mac(mac)) {
      char pbuf[32] = "";
      if (au_extract_quoted(ba, "profile", pbuf, sizeof pbuf) && au_valid_ident(pbuf)) {
        snprintf(prof, sizeof prof, "%s", pbuf);
      }
      out->kind = AU_ROUTE_BLUEALSA;
      out->card = fb_card >= 0 ? fb_card : 1;
      snprintf(out->mac, sizeof out->mac, "%s", mac);
      snprintf(out->profile, sizeof out->profile, "%s", prof);
      return 0;
    }
  }
  if (fb_card >= 0) {
    out->kind = AU_ROUTE_HW;
    out->card = fb_card;
    return 0;
  }
  return -1;
}

static int au_write_route_conf(const char *out_path, const AuRoute *want, AuRoute *actual) {
  AuRoute eff = *want;
  const char *ba_inc = NULL;
  if (eff.kind == AU_ROUTE_BLUEALSA) {
    if (access("/tmp/pmz-bluealsa.conf", R_OK) == 0) ba_inc = "/tmp/pmz-bluealsa.conf";
    else if (access("/etc/alsa/conf.d/20-bluealsa.conf", R_OK) == 0) ba_inc = "/etc/alsa/conf.d/20-bluealsa.conf";
    else {
      fprintf(stderr, "pmz-audio: bluealsa conf missing, falling back to hw:%d\n", eff.card >= 0 ? eff.card : 1);
      eff.kind = AU_ROUTE_HW;
      if (eff.card < 0) eff.card = 1;
      eff.mac[0] = '\0';
      eff.profile[0] = '\0';
    }
  }
  if (actual) *actual = eff;

  char tmp[512];
  snprintf(tmp, sizeof tmp, "%s.tmp.%d", out_path, (int)getpid());
  FILE *f = fopen(tmp, "w");
  if (!f) return -1;
  if (eff.kind == AU_ROUTE_BLUEALSA) {
    int ctl_card = eff.card >= 0 ? eff.card : 1;
    fprintf(f,
      "</usr/share/alsa/alsa.conf>\n"
      "<%s>\n"
      "pcm.!default { type plug slave.pcm { type bluealsa device \"%s\" profile \"%s\" } }\n"
      "ctl.!default { type hw card %d }\n",
      ba_inc, eff.mac, eff.profile[0] ? eff.profile : "a2dp", ctl_card);
  } else {
    int card = eff.card >= 0 ? eff.card : 0;
    fprintf(f,
      "</usr/share/alsa/alsa.conf>\n"
      "defaults.ctl.card %d\n"
      "defaults.pcm.card %d\n"
      "pcm.!default { type plug slave { pcm \"hw:%d\" format S16_LE channels 2 rate 48000 } }\n"
      "ctl.!default { type hw card %d }\n",
      card, card, card, card);
  }
  fclose(f);
  return rename(tmp, out_path);
}

static int au_reopen_route(const AuRoute *next, const char *cfg_out) {
  AuRoute eff = *next;
  // ALSA_CONFIG_PATH is set once on main thread in auInit(); never call setenv() from worker threads.
  if (au_write_route_conf(cfg_out, next, &eff) != 0) {
    return -1;
  }
  if (!au_dev_mx) return -1;
  SDL_LockMutex(au_dev_mx);
  __atomic_store_n(&au_reopening, 1, __ATOMIC_RELEASE);
  SDL_AudioDeviceID old_dev = __atomic_load_n(&au_dev, __ATOMIC_ACQUIRE);
  if (old_dev) {
    SDL_CloseAudioDevice(old_dev);
    __atomic_store_n(&au_dev, 0, __ATOMIC_RELEASE);
  }
  SDL_AudioSpec w, h;
  SDL_zero(w); w.freq = au_want_rate; w.format = AUDIO_F32SYS; w.channels = 2; w.samples = au_want_blk; w.callback = au_cb;
  SDL_AudioDeviceID ndev = SDL_OpenAudioDevice(NULL, 0, &w, &h, SDL_AUDIO_ALLOW_FREQUENCY_CHANGE | SDL_AUDIO_ALLOW_SAMPLES_CHANGE);
  if (!ndev && eff.kind == AU_ROUTE_BLUEALSA) {
    fprintf(stderr, "pmz-audio: bluealsa open failed (%s), falling back to hw:%d\n", SDL_GetError(), eff.card >= 0 ? eff.card : 1);
    AuRoute fb;
    memset(&fb, 0, sizeof fb);
    fb.kind = AU_ROUTE_HW;
    fb.card = eff.card >= 0 ? eff.card : 1;
    au_write_route_conf(cfg_out, &fb, &eff);
    SDL_zero(w); w.freq = au_want_rate; w.format = AUDIO_F32SYS; w.channels = 2; w.samples = au_want_blk; w.callback = au_cb;
    ndev = SDL_OpenAudioDevice(NULL, 0, &w, &h, SDL_AUDIO_ALLOW_FREQUENCY_CHANGE | SDL_AUDIO_ALLOW_SAMPLES_CHANGE);
  }
  if (ndev) {
    __atomic_store_n(&au_rate, h.freq, __ATOMIC_RELEASE);
    au_blk = h.samples;
    __atomic_store_n(&au_dev, ndev, __ATOMIC_RELEASE);
    __atomic_store_n(&au_active, 1, __ATOMIC_RELEASE);
    SDL_PauseAudioDevice(ndev, 0);
    au_cur_route = eff;
    __atomic_store_n(&au_reopening, 0, __ATOMIC_RELEASE);
  } else {
    __atomic_store_n(&au_active, 0, __ATOMIC_RELEASE);
    __atomic_store_n(&au_reopening, 0, __ATOMIC_RELEASE);
    au_cmd_drain();
  }
  SDL_UnlockMutex(au_dev_mx);
  return ndev ? 0 : -1;
}

static int SDLCALL au_hotplug_worker(void *arg) {
  (void)arg;
  const char *state_file = getenv("PMZ_ALSA_STATE_FILE");
  if (!state_file || !state_file[0]) state_file = "/run/banana/asound.conf";
  const char *cfg_out = au_cfg_out;
  struct stat prev_st;
  memset(&prev_st, 0, sizeof prev_st);
  stat(state_file, &prev_st);
  while (__atomic_load_n(&au_hotplug_run, __ATOMIC_ACQUIRE)) {
    for (int i = 0; i < 5 && __atomic_load_n(&au_hotplug_run, __ATOMIC_ACQUIRE); i++) SDL_Delay(50);
    if (!__atomic_load_n(&au_hotplug_run, __ATOMIC_ACQUIRE)) break;
    struct stat st;
    if (stat(state_file, &st) != 0) continue;
    if (st.st_mtime == prev_st.st_mtime && st.st_size == prev_st.st_size) continue;
    SDL_Delay(50);
    stat(state_file, &prev_st);
    AuRoute next_route;
    if (au_parse_route_file(state_file, &next_route) == 0 && !au_route_eq(&next_route, &au_cur_route)) {
      if (au_reopen_route(&next_route, cfg_out) == 0) {
        if (au_cur_route.kind == AU_ROUTE_BLUEALSA) {
          fprintf(stderr, "pmz-audio: hotplug switched to bluealsa %s (%s)\n", au_cur_route.mac, au_cur_route.profile);
        } else {
          fprintf(stderr, "pmz-audio: hotplug switched to card %d\n", au_cur_route.card);
        }
      }
    }
  }
  return 0;
}

static void au_close(void) {
  if (au_hotplug_thr) {
    __atomic_store_n(&au_hotplug_run, 0, __ATOMIC_RELEASE);
    SDL_WaitThread(au_hotplug_thr, NULL);
    au_hotplug_thr = NULL;
  }
  if (au_dev_mx) SDL_LockMutex(au_dev_mx);
  SDL_AudioDeviceID dev = __atomic_load_n(&au_dev, __ATOMIC_ACQUIRE);
  if (dev) {
    SDL_CloseAudioDevice(dev);
    __atomic_store_n(&au_dev, 0, __ATOMIC_RELEASE);
  }
  __atomic_store_n(&au_active, 0, __ATOMIC_RELEASE);
  __atomic_store_n(&au_reopening, 0, __ATOMIC_RELEASE);
  if (au_dev_mx) SDL_UnlockMutex(au_dev_mx);
  au_cmd_drain();
  int nN = __atomic_load_n(&au_nN, __ATOMIC_ACQUIRE);
  for (int id = 1; id < nN; id++) {
    ANode *nd = au_node(id);
    if (nd && __atomic_load_n(&nd->used, __ATOMIC_ACQUIRE) && nd->type == 2) {
      if (nd->vstate == 1) voice_end(id);
      else if (nd->st) { stream_retire(nd->st); nd->st = NULL; }
    }
  }
  if (au_stream_thr) {
    __atomic_store_n(&au_stream_run, 0, __ATOMIC_RELEASE);
    if (au_stream_sem) SDL_SemPost(au_stream_sem);
    SDL_WaitThread(au_stream_thr, NULL);
    au_stream_thr = NULL;
  }
  for (int i = 0; i < AU_MAX_STREAMS; i++) {
    if (au_streams[i]) { stream_destroy(au_streams[i]); au_streams[i] = NULL; }
  }
  if (au_stream_sem) { SDL_DestroySemaphore(au_stream_sem); au_stream_sem = NULL; }
  au_write_dump();
  if (au_inited_sub) { SDL_QuitSubSystem(SDL_INIT_AUDIO); au_inited_sub = 0; }
}

// auInit(volume, dumpPath, wantRate, wantFrames) -> { rate, frames, driver, device, ok }
DEFR(auInit, 4,
  napi_value o; napi_create_object(env, &o);
  au_init_mutexes();
  if (__atomic_load_n(&au_dev, __ATOMIC_ACQUIRE) || au_inited_sub || au_hotplug_thr || au_stream_thr) {
    au_close();
  }
  if (__atomic_load_n(&au_nN, __ATOMIC_ACQUIRE) == 0) {
    ANode *blk = calloc(AU_CHUNK_SZ, sizeof(ANode));
    blk[0].used = 1; blk[0].type = 3;
    __atomic_store_n(&au_NC[0], blk, __ATOMIC_RELEASE);
    __atomic_store_n(&au_nN, 1, __ATOMIC_RELEASE);
  }
  const char *se = getenv("PMZ_AUDIO_STREAM");
  au_no_stream = (se && (!strcmp(se, "0") || !strcmp(se, "off") || !strcmp(se, "false"))) ? 1 : 0;
  au_vol = D(0); if (!(au_vol >= 0)) au_vol = 1;
  char *dp = a_[1] ? arg_utf8(env, a_[1]) : NULL;
  if (dp && dp[0]) {
    if (au_cap_mx) SDL_LockMutex(au_cap_mx);
    free(au_cap);
    snprintf(au_dumpPath, sizeof au_dumpPath, "%s", dp);
    au_capCap = 1 << 20; au_cap = malloc(au_capCap * sizeof(float)); au_capN = 0;
    if (au_cap_mx) SDL_UnlockMutex(au_cap_mx);
  }
  free(dp);
  int want = (int)D(2); if (want < 8000) want = 44100;
  int blk = (int)D(3); if (blk < 64) blk = 512;
  au_want_rate = want; au_want_blk = blk;
  const char *hp_env = getenv("PMZ_ALSA_HOTPLUG");
  int use_hotplug = (hp_env && !strcmp(hp_env, "1"));
  const char *co = getenv("PMZ_ALSA_CONFIG_OUT");
  if (!co || !co[0]) co = "/tmp/pmz-asound-hw.conf";
  snprintf(au_cfg_out, sizeof au_cfg_out, "%s", co);
  if (use_hotplug) {
    const char *sf = getenv("PMZ_ALSA_STATE_FILE");
    if (!sf || !sf[0]) sf = "/run/banana/asound.conf";
    AuRoute init_route;
    if (au_parse_route_file(sf, &init_route) == 0) {
      AuRoute eff = init_route;
      if (au_write_route_conf(au_cfg_out, &init_route, &eff) == 0) {
        setenv("ALSA_CONFIG_PATH", au_cfg_out, 1);
      }
      au_cur_route = eff;
    } else {
      setenv("ALSA_CONFIG_PATH", au_cfg_out, 1);
    }
  }
  if (!au_stream_sem) au_stream_sem = SDL_CreateSemaphore(0);
  if (!au_stream_thr) {
    __atomic_store_n(&au_stream_run, 1, __ATOMIC_RELEASE);
    au_stream_thr = SDL_CreateThread(au_stream_worker, "pmz-austream", NULL);
  }
  if (SDL_InitSubSystem(SDL_INIT_AUDIO) != 0) { set_str(env, o, "error", SDL_GetError()); set_int(env, o, "ok", 0); return o; }
  au_inited_sub = 1;
  if (au_dev_mx) SDL_LockMutex(au_dev_mx);
  SDL_AudioSpec w, h; SDL_zero(w); w.freq = want; w.format = AUDIO_F32SYS; w.channels = 2; w.samples = blk; w.callback = au_cb;
  SDL_AudioDeviceID dev = SDL_OpenAudioDevice(NULL, 0, &w, &h, SDL_AUDIO_ALLOW_FREQUENCY_CHANGE | SDL_AUDIO_ALLOW_SAMPLES_CHANGE);
  if (!dev && use_hotplug && au_cur_route.kind == AU_ROUTE_BLUEALSA) {
    fprintf(stderr, "pmz-audio: initial bluealsa open failed (%s), falling back to hw:%d\n", SDL_GetError(), au_cur_route.card >= 0 ? au_cur_route.card : 1);
    AuRoute fb;
    memset(&fb, 0, sizeof fb);
    fb.kind = AU_ROUTE_HW;
    fb.card = au_cur_route.card >= 0 ? au_cur_route.card : 1;
    AuRoute eff = fb;
    if (au_write_route_conf(au_cfg_out, &fb, &eff) == 0) setenv("ALSA_CONFIG_PATH", au_cfg_out, 1);
    au_cur_route = eff;
    SDL_zero(w); w.freq = want; w.format = AUDIO_F32SYS; w.channels = 2; w.samples = blk; w.callback = au_cb;
    dev = SDL_OpenAudioDevice(NULL, 0, &w, &h, SDL_AUDIO_ALLOW_FREQUENCY_CHANGE | SDL_AUDIO_ALLOW_SAMPLES_CHANGE);
  }
  if (!dev) {
    if (au_dev_mx) SDL_UnlockMutex(au_dev_mx);
    set_str(env, o, "error", SDL_GetError()); set_int(env, o, "ok", 0); set_int(env, o, "rate", want); return o;
  }
  __atomic_store_n(&au_rate, h.freq, __ATOMIC_RELEASE);
  au_blk = h.samples;
  __atomic_store_n(&au_dev, dev, __ATOMIC_RELEASE);
  __atomic_store_n(&au_active, 1, __ATOMIC_RELEASE);
  SDL_PauseAudioDevice(dev, 0);
  if (au_dev_mx) SDL_UnlockMutex(au_dev_mx);
  if (use_hotplug && !au_hotplug_thr) {
    __atomic_store_n(&au_hotplug_run, 1, __ATOMIC_RELEASE);
    au_hotplug_thr = SDL_CreateThread(au_hotplug_worker, "pmz-auhp", NULL);
  }
  set_int(env, o, "ok", 1); set_int(env, o, "rate", au_get_rate()); set_int(env, o, "frames", au_blk); set_int(env, o, "channels", h.channels); set_int(env, o, "format", h.format); set_int(env, o, "wantRate", want);
  set_str(env, o, "driver", SDL_GetCurrentAudioDriver()); set_str(env, o, "device", SDL_GetAudioDeviceName(0, 0));
  return o;)

DEF(auClose, 0, au_close())
DEFR(auTime, 0, return ret_d(env, (double)__atomic_load_n(&au_frames, __ATOMIC_ACQUIRE) / au_get_rate());)

DEFR(auStats, 1,
  napi_value o; napi_create_object(env, &o);
  set_int(env, o, "callbacks", (double)au_cbCount);
  set_int(env, o, "avgUs", au_cbCount ? au_cbNs / au_cbCount / 1000 : 0);
  set_int(env, o, "maxUs", au_cbMax / 1000);
  set_int(env, o, "over50pct", (double)au_cbOver);
  set_int(env, o, "frames", (double)__atomic_load_n(&au_frames, __ATOMIC_ACQUIRE));
  int cur_rate = au_get_rate();
  set_int(env, o, "blockUs", cur_rate ? 1e6 * au_blk / cur_rate : 0);
  set_int(env, o, "rms", au_msamp ? sqrt(au_sumsq / au_msamp) : 0);
  set_int(env, o, "peak", au_peak);
  set_int(env, o, "capFrames", (double)(au_capN / 2));
  int nb = 0, nsb = 0; double bytes = 0;
  int nB = __atomic_load_n(&au_nB, __ATOMIC_ACQUIRE);
  for (int i = 0; i < nB; i++) {
    ABuf *b = au_buf(i);
    if (b && __atomic_load_n(&b->used, __ATOMIC_ACQUIRE)) {
      nb++;
      if (b->ogg) { nsb++; bytes += (double)b->ogg_len; }
      else bytes += (double)b->n * b->nch * 2;
    }
  }
  int nn = 0, nN = __atomic_load_n(&au_nN, __ATOMIC_ACQUIRE);
  for (int i = 1; i < nN; i++) {
    ANode *nd = au_node(i);
    if (nd && __atomic_load_n(&nd->used, __ATOMIC_ACQUIRE)) nn++;
  }
  set_int(env, o, "buffers", nb); set_int(env, o, "streamBuffers", nsb);
  set_int(env, o, "bufferBytes", bytes); set_int(env, o, "nodes", nn);
  set_int(env, o, "spscPushed", (double)__atomic_load_n(&au_spsc_pushed, __ATOMIC_RELAXED));
  set_int(env, o, "spscDrained", (double)__atomic_load_n(&au_spsc_drained, __ATOMIC_RELAXED));
  set_int(env, o, "streamAsyncFills", (double)__atomic_load_n(&au_stream_async_fills, __ATOMIC_RELAXED));
  set_int(env, o, "streamSyncFallbacks", (double)__atomic_load_n(&au_stream_sync_fallbacks, __ATOMIC_RELAXED));
  set_int(env, o, "lockless", 1);
  if (D(0) != 0) { au_cbNs = au_cbMax = 0; au_cbCount = au_cbOver = 0; au_sumsq = au_peak = 0; au_msamp = 0; }
  return o;)

DEFR(auCaptureRead, 2,
  int64_t s = (int64_t)D(0), n = (int64_t)D(1);
  if (au_cap_mx) SDL_LockMutex(au_cap_mx);
  if (!au_cap || s < 0) { if (au_cap_mx) SDL_UnlockMutex(au_cap_mx); return ret_null(env); }
  if (s * 2 > au_capN) s = au_capN / 2;
  if ((s + n) * 2 > au_capN) n = au_capN / 2 - s;
  napi_value ab, ta; void *p; napi_create_arraybuffer(env, n * 8, &p, &ab);
  memcpy(p, au_cap + s * 2, n * 8);
  if (au_cap_mx) SDL_UnlockMutex(au_cap_mx);
  napi_create_typedarray(env, napi_float32_array, n * 2, ab, 0, &ta);
  return ta;)

// ---- buffers ----
static int buf_alloc(void) {
  if (au_alloc_mx) SDL_LockMutex(au_alloc_mx);
  int id = -1;
  int nB = __atomic_load_n(&au_nB, __ATOMIC_ACQUIRE);
  for (int i = 0; i < nB; i++) {
    ABuf *b = au_buf(i);
    if (b && __atomic_load_n(&b->used, __ATOMIC_ACQUIRE) == 0) { id = i; break; }
  }
  if (id < 0) {
    if (nB >= AU_CHUNK_SZ * AU_MAX_CHUNKS) { if (au_alloc_mx) SDL_UnlockMutex(au_alloc_mx); return -1; }
    int c = nB / AU_CHUNK_SZ;
    if (!__atomic_load_n(&au_BC[c], __ATOMIC_ACQUIRE)) {
      ABuf *blk = calloc(AU_CHUNK_SZ, sizeof(ABuf));
      if (!blk) { if (au_alloc_mx) SDL_UnlockMutex(au_alloc_mx); return -1; }
      __atomic_store_n(&au_BC[c], blk, __ATOMIC_RELEASE);
    }
    id = nB;
    __atomic_store_n(&au_nB, nB + 1, __ATOMIC_RELEASE);
  }
  if (au_alloc_mx) SDL_UnlockMutex(au_alloc_mx);
  return id;
}

static int buf_new(int16_t *d, int nch, int64_t n, int sr) {
  int id = buf_alloc();
  if (id < 0) return -1;
  ABuf *b = au_buf(id);
  memset(b, 0, sizeof(ABuf));
  b->d = d; b->nch = nch; b->n = n; b->sr = sr; b->refs = 1;
  __atomic_store_n(&b->used, 1, __ATOMIC_RELEASE);
  return id;
}
static int buf_new_ogg(uint8_t *ogg, size_t ogg_len, int nch, int64_t n, int sr) {
  int id = buf_alloc();
  if (id < 0) return -1;
  ABuf *b = au_buf(id);
  memset(b, 0, sizeof(ABuf));
  b->ogg = ogg; b->ogg_len = ogg_len; b->nch = nch; b->n = n; b->sr = sr; b->refs = 1;
  __atomic_store_n(&b->used, 1, __ATOMIC_RELEASE);
  return id;
}

DEFR(auBufCreate, 3,
  int nch = (int)D(0); int64_t n = (int64_t)D(1); int sr = (int)D(2);
  if (nch < 1) nch = 1; if (nch > 2) nch = 2; if (n < 1) n = 1;
  int16_t *d = calloc((size_t)n * nch, 2); if (!d) { napi_throw_error(env, NULL, "auBufCreate: out of memory"); return NULL; }
  int id = buf_new(d, nch, n, sr);
  if (id < 0) { free(d); napi_throw_error(env, NULL, "auBufCreate: buffer table full"); return NULL; }
  { int64_t adj_; napi_adjust_external_memory(env, (int64_t)n * nch * 2, &adj_); };
  return ret_d(env, id);)
DEF(auBufWrite, 4,
  void *p; size_t len; int id = (int)D(0), ch = (int)D(1); int64_t st = (int64_t)D(3);
  ABuf *b = buf_try_ref(id);
  if (b) {
    if (argbytes(env, a_[2], &p, &len) && b->d) {
      const float *src = p; int64_t cnt = len / 4;
      if (ch >= 0 && ch < b->nch && st >= 0) { if (st + cnt > b->n) cnt = b->n - st;
        for (int64_t i = 0; i < cnt; i++) { float v = src[i] * 32768.0f; b->d[(st + i) * b->nch + ch] = v >= 32767 ? 32767 : v <= -32768 ? -32768 : (int16_t)lrintf(v); } }
    }
    buf_unref(id);
  })
DEFR(auBufRead, 4,
  int id = (int)D(0), ch = (int)D(1); int64_t st = (int64_t)D(2), cnt = (int64_t)D(3);
  ABuf *b = buf_try_ref(id);
  if (!b) return ret_null(env);
  if (ch < 0 || ch >= b->nch) ch = 0; if (st < 0) st = 0; if (st > b->n) st = b->n; if (cnt < 0) cnt = 0; if (st + cnt > b->n) cnt = b->n - st;
  napi_value ab, ta; float *p; napi_create_arraybuffer(env, cnt * 4, (void **)&p, &ab);
  if (b->d) {
    for (int64_t i = 0; i < cnt; i++) p[i] = b->d[(st + i) * b->nch + ch] / 32768.0f;
  } else if (b->ogg && cnt > 0) {
    memset(p, 0, (size_t)cnt * 4);
    AMemR m = { b->ogg, b->ogg_len, 0 };
    ov_callbacks cb = { am_read, am_seek, am_close, am_tell };
    OggVorbis_File vf;
    if (ov_open_callbacks(&m, &vf, NULL, 0, cb) >= 0) {
      if (ov_pcm_seek(&vf, st) == 0) {
        int64_t pos = 0; int bs = 0;
        while (pos < cnt) {
          float **pp; long ask = (cnt - pos) > 4096 ? 4096 : (long)(cnt - pos);
          long got = ov_read_float(&vf, &pp, (int)ask, &bs);
          if (got == OV_HOLE) continue;
          if (got <= 0) break;
          const float *s = pp[ch];
          for (long i = 0; i < got; i++) {
            float v = s[i] * 32768.0f;
            int16_t q = v >= 32767 ? 32767 : v <= -32768 ? -32768 : (int16_t)lrintf(v);
            p[pos++] = q / 32768.0f;
          }
        }
      }
      ov_clear(&vf);
    }
  }
  buf_unref(id);
  napi_create_typedarray(env, napi_float32_array, cnt, ab, 0, &ta);
  return ta;)
DEF(auBufFree, 1,
  int id = (int)D(0);
  ABuf *b = au_buf(id);
  if (b && __atomic_load_n(&b->used, __ATOMIC_ACQUIRE)) {
    uint8_t expected = 0;
    if (__atomic_compare_exchange_n(&b->ext_freed, &expected, 1, 0, __ATOMIC_ACQ_REL, __ATOMIC_RELAXED)) {
      int64_t by = b->ogg ? (int64_t)b->ogg_len : b->n * b->nch * 2;
      if (by > 0) { int64_t adj_; napi_adjust_external_memory(env, -by, &adj_); }
      ACmd cmd = { .op = AU_CMD_BUF_UNREF, .a = id };
      au_cmd_push(&cmd);
    }
  })

// ---- Ogg Vorbis / FFmpeg decode on a libuv worker thread ----
typedef struct { napi_async_work work; napi_deferred def; uint8_t *src; size_t len; int16_t *pcm; uint8_t *ogg; size_t ogg_len; int64_t frames; int nch, sr; char err[128]; } ADec;
static int ff_am_read(void *op, uint8_t *buf, int sz) {
  AMemR *m = (AMemR *)op;
  if (m->pos >= m->n) return AVERROR_EOF;
  size_t avail = m->n - m->pos; int take = (size_t)sz < avail ? sz : (int)avail;
  memcpy(buf, m->p + m->pos, take); m->pos += take; return take;
}
static int64_t ff_am_seek(void *op, int64_t off, int wh) {
  AMemR *m = (AMemR *)op;
  if (wh == AVSEEK_SIZE) return (int64_t)m->n;
  int64_t np = wh == SEEK_SET ? off : wh == SEEK_CUR ? (int64_t)m->pos + off : (int64_t)m->n + off;
  if (np < 0 || np > (int64_t)m->n) return -1;
  m->pos = (size_t)np; return np;
}
static void adec_ffmpeg(ADec *d) {
  av_log_set_level(AV_LOG_ERROR);
  AMemR m = { d->src, d->len, 0 };
  uint8_t *iob = av_malloc(32768);
  AVIOContext *avio = iob ? avio_alloc_context(iob, 32768, 0, &m, ff_am_read, NULL, ff_am_seek) : NULL;
  AVFormatContext *fmt = avio ? avformat_alloc_context() : NULL;
  if (!fmt) { if (avio) { av_freep(&avio->buffer); avio_context_free(&avio); } else av_free(iob); snprintf(d->err, sizeof d->err, "ffmpeg alloc failed"); return; }
  fmt->pb = avio; fmt->flags |= AVFMT_FLAG_CUSTOM_IO;
  if (avformat_open_input(&fmt, NULL, NULL, NULL) < 0) {
    avformat_free_context(fmt); av_freep(&avio->buffer); avio_context_free(&avio);
    snprintf(d->err, sizeof d->err, "unsupported audio stream"); return;
  }
  AVCodecContext *cc = NULL; struct SwrContext *swr = NULL; AVPacket *pkt = NULL; AVFrame *fr = NULL;
  int16_t *pcm = NULL; int64_t n = 0, cap = 65536; int oc = 2, sr = 44100;
  if (avformat_find_stream_info(fmt, NULL) < 0) { snprintf(d->err, sizeof d->err, "audio stream info failed"); goto fail; }
  const AVCodec *codec = NULL;
  int si = av_find_best_stream(fmt, AVMEDIA_TYPE_AUDIO, -1, -1, &codec, 0);
  if (si < 0 || !codec) { snprintf(d->err, sizeof d->err, "no audio stream"); goto fail; }
  cc = avcodec_alloc_context3(codec);
  if (!cc || avcodec_parameters_to_context(cc, fmt->streams[si]->codecpar) < 0) { snprintf(d->err, sizeof d->err, "audio codec context failed"); goto fail; }
  if (avcodec_open2(cc, codec, NULL) < 0) { snprintf(d->err, sizeof d->err, "audio codec open failed"); goto fail; }
  sr = cc->sample_rate > 0 ? cc->sample_rate : 44100;
  oc = cc->ch_layout.nb_channels == 1 ? 1 : 2;
  AVChannelLayout outL; av_channel_layout_default(&outL, oc);
  if (swr_alloc_set_opts2(&swr, &outL, AV_SAMPLE_FMT_S16, sr, &cc->ch_layout, cc->sample_fmt, sr, 0, NULL) < 0 || swr_init(swr) < 0) {
    av_channel_layout_uninit(&outL); snprintf(d->err, sizeof d->err, "swr init failed"); goto fail;
  }
  av_channel_layout_uninit(&outL);
  if (fmt->duration > 0) { int64_t est = (int64_t)((double)fmt->duration / AV_TIME_BASE * sr) + 4096; if (est > cap && est < 60000000) cap = est; }
  pcm = malloc((size_t)cap * oc * 2);
  pkt = av_packet_alloc(); fr = av_frame_alloc();
  if (!pcm || !pkt || !fr) { snprintf(d->err, sizeof d->err, "out of memory"); goto fail; }
  for (int eof = 0; !eof; ) {
    int r = av_read_frame(fmt, pkt);
    if (r < 0) { eof = 1; avcodec_send_packet(cc, NULL); }
    else {
      if (pkt->stream_index != si) { av_packet_unref(pkt); continue; }
      avcodec_send_packet(cc, pkt); av_packet_unref(pkt);
    }
    while (avcodec_receive_frame(cc, fr) == 0) {
      int outN = (int)av_rescale_rnd(swr_get_delay(swr, sr) + fr->nb_samples, sr, sr, AV_ROUND_UP);
      if (n + outN > cap) { cap = (n + outN) * 2; int16_t *q = realloc(pcm, (size_t)cap * oc * 2); if (!q) { snprintf(d->err, sizeof d->err, "out of memory"); goto fail; } pcm = q; }
      uint8_t *outP[1] = { (uint8_t *)(pcm + n * oc) };
      int got = swr_convert(swr, outP, outN, (const uint8_t **)fr->extended_data, fr->nb_samples);
      if (got > 0) n += got;
    }
  }
  for (;;) {
    int outN = 4096;
    if (n + outN > cap) { cap = (n + outN) * 2; int16_t *q = realloc(pcm, (size_t)cap * oc * 2); if (!q) { snprintf(d->err, sizeof d->err, "out of memory"); goto fail; } pcm = q; }
    uint8_t *outP[1] = { (uint8_t *)(pcm + n * oc) };
    int got = swr_convert(swr, outP, outN, NULL, 0);
    if (got <= 0) break;
    n += got;
  }
  if (n < 1) { snprintf(d->err, sizeof d->err, "empty audio stream"); goto fail; }
  d->pcm = pcm; d->frames = n; d->nch = oc; d->sr = sr; pcm = NULL;
fail:
  free(pcm); av_frame_free(&fr); av_packet_free(&pkt);
  if (swr) swr_free(&swr);
  if (cc) avcodec_free_context(&cc);
  avformat_close_input(&fmt);
  av_freep(&avio->buffer); avio_context_free(&avio);
}
static void adec_exec(napi_env env, void *data) {
  (void)env;
  ADec *d = data; AMemR m = { d->src, d->len, 0 };
  ov_callbacks cb = { am_read, am_seek, am_close, am_tell }; OggVorbis_File vf;
  if (ov_open_callbacks(&m, &vf, NULL, 0, cb) < 0) { adec_ffmpeg(d); return; }
  vorbis_info *vi = ov_info(&vf, -1); int nch = vi->channels, sr = (int)vi->rate;
  ogg_int64_t tot = ov_pcm_total(&vf, -1);
  int oc = nch > 2 ? 2 : nch;
  if (!au_no_stream && ov_seekable(&vf) && tot > (ogg_int64_t)sr * AU_STREAM_MIN_SEC && ov_pcm_seek(&vf, 0) == 0) {
    ov_clear(&vf);
    d->ogg = d->src; d->ogg_len = d->len; d->src = NULL;
    d->frames = tot; d->nch = oc; d->sr = sr;
    return;
  }
  int64_t cap = tot > 0 ? tot : 65536;
  int16_t *pcm = malloc((size_t)cap * oc * 2);
  int64_t n = 0; int bs = 0;
  if (!pcm) { snprintf(d->err, sizeof d->err, "out of memory"); ov_clear(&vf); return; }
  for (;;) {
    float **pp; long got = ov_read_float(&vf, &pp, 4096, &bs);
    if (got == OV_HOLE) continue;
    if (got <= 0) break;
    if (n + got > cap) { cap = (n + got) * 2; int16_t *q = realloc(pcm, (size_t)cap * oc * 2); if (!q) { snprintf(d->err, sizeof d->err, "out of memory"); free(pcm); ov_clear(&vf); return; } pcm = q; }
    for (int c = 0; c < oc; c++) { const float *s = pp[c]; int16_t *o = pcm + n * oc + c;
      for (long i = 0; i < got; i++) { float v = s[i] * 32768.0f; o[i * oc] = v >= 32767 ? 32767 : v <= -32768 ? -32768 : (int16_t)lrintf(v); } }
    n += got;
  }
  ov_clear(&vf);
  if (n < 1) { free(pcm); snprintf(d->err, sizeof d->err, "empty stream"); return; }
  d->pcm = pcm; d->frames = n; d->nch = oc; d->sr = sr;
}
static void adec_done(napi_env env, napi_status st, void *data) {
  (void)st;
  ADec *d = data; napi_value v;
  if (d->pcm || d->ogg) {
    int id = d->ogg ? buf_new_ogg(d->ogg, d->ogg_len, d->nch, d->frames, d->sr) : buf_new(d->pcm, d->nch, d->frames, d->sr);
    if (id < 0) {
      free(d->ogg); free(d->pcm);
      napi_value msg, err; napi_create_string_utf8(env, "audio buffer table full", NAPI_AUTO_LENGTH, &msg); napi_create_error(env, NULL, msg, &err);
      napi_reject_deferred(env, d->def, err);
    } else {
      int64_t ext = d->ogg ? (int64_t)d->ogg_len : d->frames * d->nch * 2;
      { int64_t adj_; napi_adjust_external_memory(env, ext, &adj_); };
      napi_create_object(env, &v); set_int(env, v, "id", id); set_int(env, v, "sampleRate", d->sr); set_int(env, v, "length", (double)d->frames); set_int(env, v, "numberOfChannels", d->nch);
      napi_resolve_deferred(env, d->def, v);
    }
  } else {
    napi_value msg, err; napi_create_string_utf8(env, d->err[0] ? d->err : "decode failed", NAPI_AUTO_LENGTH, &msg); napi_create_error(env, NULL, msg, &err);
    napi_reject_deferred(env, d->def, err);
  }
  napi_delete_async_work(env, d->work); free(d->src); free(d);
}
DEFR(auDecode, 1,
  void *p; size_t len; napi_value promise; ADec *d = calloc(1, sizeof *d);
  if (!d) { napi_throw_error(env, NULL, "decodeAudioData: out of memory"); return NULL; }
  napi_create_promise(env, &d->def, &promise);
  if (!argbytes(env, a_[0], &p, &len) || !len) { napi_value msg, err; napi_create_string_utf8(env, "decodeAudioData: no data", NAPI_AUTO_LENGTH, &msg); napi_create_error(env, NULL, msg, &err); napi_reject_deferred(env, d->def, err); free(d); return promise; }
  d->src = malloc(len);
  if (!d->src) { napi_value msg, err; napi_create_string_utf8(env, "decodeAudioData: out of memory", NAPI_AUTO_LENGTH, &msg); napi_create_error(env, NULL, msg, &err); napi_reject_deferred(env, d->def, err); free(d); return promise; }
  memcpy(d->src, p, len); d->len = len;
  napi_value nm; napi_create_string_utf8(env, "pmzDecode", NAPI_AUTO_LENGTH, &nm);
  napi_create_async_work(env, NULL, nm, adec_exec, adec_done, d, &d->work); napi_queue_async_work(env, d->work);
  return promise;)

// ---- graph commands (SPSC producer) ----
DEFR(auNode, 1, return ret_d(env, node_alloc((int)D(0)));)
DEF(auFree, 1, int id = (int)D(0); if (id > 0) { ACmd cmd = { .op = AU_CMD_FREE, .a = id }; au_cmd_push(&cmd); })
DEF(auConnect, 2, ACmd cmd = { .op = AU_CMD_CONNECT, .a = (int)D(0), .b = (int)D(1) }; au_cmd_push(&cmd);)
DEF(auDisconnect, 2, ACmd cmd = { .op = AU_CMD_DISCONNECT, .a = (int)D(0), .b = (int)D(1) }; au_cmd_push(&cmd);)
DEF(auParam, 6,
  ACmd cmd = { .op = AU_CMD_PARAM, .a = (int)D(0), .b = (int)D(1) ? 1 : 0, .c = (int)D(2), .d0 = D(3), .d1 = D(4), .d2 = D(5) };
  au_cmd_push(&cmd);)
DEF(auPan, 4,
  ACmd cmd = { .op = AU_CMD_PAN, .a = (int)D(0), .d0 = D(1), .d1 = D(3) };
  au_cmd_push(&cmd);)

DEFR(auStart, 8,
  int id = (int)D(0), bi = (int)D(1);
  ANode *n = au_node(id);
  if (!n || !__atomic_load_n(&n->used, __ATOMIC_ACQUIRE) || n->type != 2) {
    return ret_b(env, 0);
  }
  ABuf *b = buf_try_ref(bi);
  if (!b) return ret_b(env, 0);
  int cur_rate = au_get_rate();
  double when = D(2), off = D(3), dur = D(4);
  int64_t startF = when > 0 ? llround(when * cur_rate) : 0;
  double pos = off > 0 ? off * b->sr : 0;
  int64_t endPos = dur >= 0 ? (int64_t)llround((off > 0 ? off : 0) * b->sr + dur * b->sr) : -1;
  int loop = D(5) != 0;
  int64_t ls = llround(D(6) * b->sr), le = llround(D(7) * b->sr);
  if (ls < 0) ls = 0; if (le > b->n) le = b->n; if (le <= ls) { ls = 0; le = b->n; }
  if (loop && pos >= le) pos = ls + fmod(pos - ls, (double)(le - ls));

  AStream *ast = NULL;
  if (b->ogg) {
    ast = stream_open(bi, b);
    if (!ast) { buf_unref(bi); return ret_b(env, 0); }
    ast->total = b->n; ast->loop = loop; ast->ls = ls; ast->le = le;
    if (loop) stream_cache_ls(ast, b, ls);
    int64_t init_pos = (int64_t)pos;
    stream_fill_slot(ast, 0, init_pos);
    if (!stream_register(ast)) {
      stream_destroy(ast);
      buf_unref(bi);
      return ret_b(env, 0);
    }
    stream_request_prefetch(ast, 1, ast->slot[0].base + ast->slot[0].count);
  }
  // Ownership of buf_try_ref(bi) reference transfers to AU_CMD_START.
  ACmd cmd = {
    .op = AU_CMD_START, .a = id, .b = bi, .c = loop,
    .d0 = pos, .i0 = startF, .i1 = endPos, .i2 = ls, .i3 = le, .ptr = ast
  };
  au_cmd_push(&cmd);
  return ret_b(env, 1);)

DEF(auSrcLoop, 4,
  int id = (int)D(0);
  ANode *n = au_node(id);
  if (n && __atomic_load_n(&n->used, __ATOMIC_ACQUIRE) && n->type == 2) {
    double lsSec = D(2), leSec = D(3);
    if (!isfinite(lsSec)) lsSec = 0;
    if (!isfinite(leSec)) leSec = 0;
    ACmd cmd = { .op = AU_CMD_LOOP, .a = id, .b = D(1) != 0 ? 1 : 0, .d0 = lsSec, .d1 = leSec };
    au_cmd_push(&cmd);
  })

DEF(auStop, 2,
  int id = (int)D(0); double when = D(1);
  ACmd cmd = { .op = AU_CMD_STOP, .a = id, .i0 = when > 0 ? llround(when * au_get_rate()) : 0 };
  au_cmd_push(&cmd);)

DEFR(auEnded, 0,
  uint32_t r = au_ended_r;
  uint32_t w = __atomic_load_n(&au_ended_w, __ATOMIC_ACQUIRE);
  if (r == w) return ret_null(env);
  uint32_t cnt = w - r;
  if (cnt > AU_ENDED_CAP) cnt = AU_ENDED_CAP;
  napi_value a; napi_create_array_with_length(env, cnt, &a);
  for (uint32_t i = 0; i < cnt; i++) {
    napi_set_element(env, a, i, ret_d(env, au_ended[(r + i) & AU_ENDED_MASK]));
  }
  __atomic_store_n(&au_ended_r, r + cnt, __ATOMIC_RELEASE);
  return a;)
