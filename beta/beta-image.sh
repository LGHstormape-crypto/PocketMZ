#!/bin/sh
# Build the β runtime image (release): /storage/pocketmz/beta-runtime-<date>.sqfs (+ hard link beta-runtime.sqfs, the name beta-mount.sh rt and the bundle use).
# The image is a squashfs that layers OVER the α rootfs image (overlay: lowerdir = beta image : root-sqfs): only what β needs at run time and
# what is not already identical in α: Node 24 + libnode + its libs, forky libc6 (whole package, ld.so and libc must match), SDL2, sndio, vorbisfile,
# ICU 78 ..., plus /opt/beta (pmzrun.js, overlay.js, effect-lifetimes.json, pmzrt/*.js, pmzrt.node, patches/PocketMZ_Debug.js; no tests, shots, node_modules).
# No compilers, headers, -dev packages, apt lists / caches, docs, man pages, locales.
# Usage (PC):     beta/beta-image.sh        pushes the sources and runs the build on the handheld (needs ssh gkd-rocknix, no game running)
#       (device): beta-image.sh --device    (called by the PC side; source files in /storage/pocketmz/beta/imgsrc)
# Input = the dev overlay root24 (Node 24 + libs from Debian forky, pmzrt.node built there by pmzrt/deploy.sh); compared against α (rootfs.sqfs mounted on root-sqfs).
# How the file list is made: ldd of node + pmzrt.node (+ a few libs SDL / Mesa load with dlopen, +the Node 24 packages) -> owning Debian packages (dpkg info lists)
# -> all their regular files / symlinks except docs, man, locales, headers, .a, pkg-config -> minus files identical in α (same symlink target / same bytes).
# Then ldconfig is run in a scratch overlay (stage : α) to regenerate /etc/ld.so.cache, and ldd + `require(pmzrt.node)` are checked there before squashing.
# Compression is the same as pocketmz-pack.sh uses for rootfs.sqfs (mksquashfs from the root24 chroot, zstd level 15, 128K blocks); override: BETA_IMG_COMP.
H=gkd-rocknix; RZ=/storage/pocketmz; B=$RZ/beta; SRC=$B/imgsrc; W=$B/imgwork
STANDALONE=0; DEVICE=0
for arg in "$@"; do
  case "$arg" in
    --device) DEVICE=1 ;;
    --standalone) STANDALONE=1 ;;
  esac
done
if [ "$DEVICE" != 1 ]; then
  cd "$(dirname "$0")" || exit 1
  ssh $H "rm -rf $SRC; mkdir -p $SRC/pmzrt $SRC/patches" || exit 1
  scp -q pmzrun.js overlay.js effect-lifetimes.json beta-image.sh beta-mount.sh $H:$SRC/ \
    && scp -q $(ls pmzrt/*.js | grep -v '/test-') $H:$SRC/pmzrt/ && scp -q ../patches/PocketMZ_Debug.js $H:$SRC/patches/ || exit 1
  EXTRA_FLAG=""; [ "$STANDALONE" = 1 ] && EXTRA_FLAG=" --standalone"
  ssh $H "sed -i 's/\r\$//' $SRC/*.sh; chmod +x $SRC/beta-image.sh; $SRC/beta-image.sh --device$EXTRA_FLAG"
  exit $?
fi

# ---------------------------------------------------------------- device side
[ -n "$(pidof nw)$(pidof node)" ] && { echo "a game (nw/node) is running, abort"; exit 1; }
DATE=$(date +%Y%m%d); A=$RZ/root-sqfs; ST=$W/stage
if [ "$STANDALONE" = 1 ]; then
  OUT=$RZ/beta-runtime-standalone-$DATE.sqfs; LINK=$RZ/beta-runtime-standalone.sqfs
else
  OUT=$RZ/beta-runtime-$DATE.sqfs; LINK=$RZ/beta-runtime.sqfs
fi
# gzip is required for Linux <4.14 kernels (e.g. Anbernic H700 Stock OS 4.9.170 lacks zstd squashfs)
COMP="${BETA_IMG_COMP:--comp gzip -b 131072}"
[ -f $RZ/rootfs.sqfs ] || { echo "no $RZ/rootfs.sqfs (the image is built against it)"; exit 1; }
grep -q " $A " /proc/mounts || mount -t squashfs -o loop,ro $RZ/rootfs.sqfs $A || exit 1
if [ "$STANDALONE" = 1 ] && [ ! -d "$B/upper24" ] && [ -f "$RZ/beta-runtime.sqfs" ]; then
  mkdir -p $B/rt-img $W/src-ovl
  grep -q " $B/rt-img " /proc/mounts || mount -t squashfs -o loop,ro $RZ/beta-runtime.sqfs $B/rt-img || exit 1
  mount -t overlay overlay -o lowerdir=$B/rt-img:$A $W/src-ovl || exit 1
  R=$W/src-ovl
else
  R=$($B/beta-mount.sh root24) || { echo "root24 not mounted"; exit 1; }
fi
[ -f $R/opt/beta/pmzrt/pmzrt.node ] || { echo "no pmzrt.node in $R (run pmzrt/deploy.sh)"; exit 1; }
rm -rf $ST $W/up $W/work $W/mnt; mkdir -p $ST $W/up $W/work $W/mnt || exit 1
trap 'umount -l $W/mnt 2>/dev/null; umount -l $W/src-ovl 2>/dev/null; rm -rf $W/stage $W/up $W/work $W/mnt $W/src-ovl' EXIT

python3 - "$R" "$A" "$ST" "$SRC" "$W/report.txt" "$STANDALONE" <<'PY' || exit 1
import os, sys, shutil, filecmp, subprocess, time
R, A, ST, SRC, REP, STANDALONE = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5], sys.argv[6] == '1'
def norm(p):
    for d in ('lib', 'bin', 'sbin', 'lib64'):
        if p == '/' + d or p.startswith('/' + d + '/'): return '/usr' + p
    return p
# dpkg: path -> owning packages, package -> paths (if available; absent when building standalone from squashed images)
info = os.path.join(R, 'var/lib/dpkg/info'); own = {}; plist = {}
if os.path.isdir(info):
    for f in os.listdir(info):
        if not f.endswith('.list'): continue
        pk = f[:-5]; plist[pk] = []
        for line in open(os.path.join(info, f), errors='replace'):
            p = norm(line.rstrip('\n')); plist[pk].append(p); own.setdefault(p, []).append(pk)
def ldd(f):
    if not os.path.exists(R + f): return []
    out = subprocess.run(['chroot', R, '/lib/ld-linux-aarch64.so.1', '--list', f], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, universal_newlines=True).stdout
    r = []
    for l in out.splitlines():
        t = l.split('=>')[-1].split()
        if t and t[0].startswith('/'): r.append(norm(os.path.normpath(t[0])))
    return r
libs = set()
ldd_targets = ['/usr/bin/node', '/opt/beta/pmzrt/pmzrt.node']
if STANDALONE:
    ldd_targets += ['/usr/lib/aarch64-linux-gnu/libEGL_mesa.so.0', '/usr/lib/aarch64-linux-gnu/libGLESv2.so.2', '/usr/lib/aarch64-linux-gnu/libSDL2-2.0.so.0']
for f in ldd_targets: libs.update(ldd(f))
pk = set()
for l in libs:
    o = own.get(l) or own.get(norm(os.path.realpath(R + l)[len(R):]))
    if not o: print('WARN no package owns', l)
    else: pk.update(o)
# not in ldd: loaded with dlopen by SDL2 / the Node 24 internals (Mesa/GL lives in α rootfs.sqfs, never pulled from root24)
EXTRA = ('libc6:arm64 libc-bin libssl3t64:arm64 libfreetype6:arm64 nodejs libnode137:arm64 node-acorn node-cjs-module-lexer node-undici node-minimatch '
         'node-brace-expansion node-balanced-match node-xtend libdrm2:arm64 libdecor-0-0:arm64 libdecor-0-plugin-1-cairo:arm64 '
         'libwayland-client0:arm64 libwayland-egl1:arm64 libwayland-cursor0:arm64 libxkbcommon0:arm64 libpulse0:arm64 libasound2t64:arm64').split()
for e in EXTRA:
    for c in (e, e + ':arm64', e.split(':')[0]):
        if c in plist: pk.add(c); break
# Never pull Debian's LLVM-bloated Mesa packages from root24 when α rootfs.sqfs provides Mesa
pk = {k for k in pk if not k.startswith(('libgl1-mesa-dri', 'libegl-mesa0', 'libglx-mesa0', 'libgbm1', 'libllvm', 'libz3-'))}
SKIP = ('/usr/share/doc/', '/usr/share/man/', '/usr/share/info/', '/usr/share/locale/', '/usr/share/lintian/', '/usr/share/bug/', '/usr/share/pkgconfig/',
        '/usr/include/', '/usr/lib/debug/', '/usr/share/gdb/', '/usr/share/bash-completion/', '/usr/share/menu/', '/usr/share/pixmaps/', '/usr/share/zsh/')
def skip(p): return p.startswith(SKIP) or p.endswith('.a') or '/pkgconfig/' in p
def same(p):
    if STANDALONE: return False
    r, a = R + p, A + p
    if os.path.islink(r): return os.path.islink(a) and os.readlink(a) == os.readlink(r)
    return os.path.isfile(a) and not os.path.islink(a) and os.path.getsize(a) == os.path.getsize(r) and filecmp.cmp(r, a, shallow=False)
def mkparents(p):
    d = os.path.dirname(p)
    if d in ('', '/') or os.path.isdir(ST + d): return
    mkparents(d); os.mkdir(ST + d)
    s = os.stat(R + d); os.chmod(ST + d, s.st_mode & 0o7777); os.chown(ST + d, s.st_uid, s.st_gid)
def put(p, src=None):
    mkparents(p)
    if os.path.lexists(ST + p): return
    if src is None and os.path.islink(R + p): os.symlink(os.readlink(R + p), ST + p); os.lchown(ST + p, 0, 0); return
    shutil.copy2(src or R + p, ST + p)
def put_tree(rel_dir):
    src_d = R + rel_dir
    if not os.path.exists(src_d): return
    if os.path.islink(src_d): put(rel_dir); return
    for root, dirs, files in os.walk(src_d):
        rel_root = root[len(R):] or '/'
        if skip(rel_root + '/'): continue
        os.makedirs(ST + rel_root, exist_ok=True)
        for d in dirs:
            dp = os.path.join(rel_root, d)
            if os.path.islink(R + dp): put(dp)
        for fn in files:
            fp = os.path.join(rel_root, fn)
            if not skip(fp): put(fp)
def put_lib_with_target(p):
    if not os.path.lexists(R + p): return
    put(p)
    if os.path.islink(R + p):
        tgt = os.path.realpath(R + p)
        if tgt.startswith(R): put(tgt[len(R):])
tot = 0; rep = []
for k in sorted(pk):
    n = 0; sz = 0
    for p in plist[k]:
        r = R + p
        if skip(p) or not os.path.lexists(r) or (os.path.isdir(r) and not os.path.islink(r)): continue
        if os.path.exists(ST + p) or os.path.islink(ST + p): continue
        if same(p): continue
        put(p); n += 1; sz += 0 if os.path.islink(r) else os.path.getsize(r)
    tot += sz; rep.append((sz, k, n))
if STANDALONE:
    for d in ('/proc', '/sys', '/dev', '/tmp', '/run', '/mnt', '/root', '/game', '/gamesrc'):
        os.makedirs(ST + d, exist_ok=True)
    for sl, tgt in (('/bin', 'usr/bin'), ('/lib', 'usr/lib'), ('/sbin', 'usr/sbin'), ('/var/run', '../run')):
        mkparents(sl)
        if not os.path.lexists(ST + sl): os.symlink(tgt, ST + sl)
    for p in ('/usr/bin/dash', '/usr/bin/sh', '/usr/bin/env', '/usr/bin/node', '/usr/sbin/ldconfig',
              '/etc/passwd', '/etc/group', '/etc/nsswitch.conf', '/etc/hosts', '/etc/ld.so.conf', '/etc/localtime'):
        if os.path.lexists(R + p): put(p)
    for d in ('/etc/ld.so.conf.d', '/etc/fonts', '/etc/ssl', '/usr/share/nodejs', '/usr/share/fonts',
              '/usr/share/fontconfig', '/usr/share/drirc.d', '/usr/share/glvnd', '/usr/share/alsa',
              '/usr/share/X11/xkb', '/usr/lib/aarch64-linux-gnu/alsa-lib', '/usr/lib/aarch64-linux-gnu/gbm'):
        put_tree(d)
    if STANDALONE and not os.path.exists(ST + '/usr/share/alsa') and os.path.isdir('/usr/share/alsa'):
        shutil.copytree('/usr/share/alsa', ST + '/usr/share/alsa', symlinks=True, dirs_exist_ok=True)
    for l in sorted(libs): put_lib_with_target(l)
    lib_dir = R + '/usr/lib/aarch64-linux-gnu'
    for fn in sorted(os.listdir(lib_dir)):
        if any(fn.startswith(pfx) for pfx in ('libgallium', 'libGLdispatch', 'libEGL', 'libGLESv2', 'libgbm', 'libdrm', 'libnss_', 'libpthread.so', 'libdl.so', 'librt.so', 'libudev.so', 'libnode', 'libicu', 'libSDL2', 'libwayland', 'libpulse', 'libasound')):
            put_lib_with_target('/usr/lib/aarch64-linux-gnu/' + fn)
    if os.path.isdir(R + '/usr/lib/aarch64-linux-gnu/pulseaudio'):
        put_tree('/usr/lib/aarch64-linux-gnu/pulseaudio')
rep.sort(reverse=True)
if not os.path.exists(ST + '/usr/share/alsa') and os.path.isdir('/usr/share/alsa'):
    shutil.copytree('/usr/share/alsa', ST + '/usr/share/alsa', symlinks=True, dirs_exist_ok=True)
with open(REP, 'w') as f:
    for sz, k, n in rep:
        if n: f.write('%9.1f KB %5d files  %s\n' % (sz / 1024, n, k))
    f.write('packages: %d, payload %.1f MB\n' % (len(pk), tot / 1048576))
# /opt/beta: sources pushed from the PC + pmzrt.node as built in the overlay
def putf(rel, src):
    p = '/opt/beta/' + rel; mkparents(p); shutil.copyfile(src, ST + p); os.chmod(ST + p, 0o755 if rel.endswith('.node') else 0o644)
for rel in ('pmzrun.js', 'overlay.js', 'effect-lifetimes.json', 'patches/PocketMZ_Debug.js'): putf(rel, os.path.join(SRC, rel))
src_pmzrt = os.path.join(SRC, 'pmzrt')
if os.path.isdir(src_pmzrt):
    for f in sorted(os.listdir(src_pmzrt)):
        if not f.startswith('test-'): putf('pmzrt/' + f, os.path.join(src_pmzrt, f))
REQ_PMZRT_JS = ('vfs.js', 'canvas2d.js', 'webgl.js', 'webaudio.js', 'webcompat.js', 'postproc.js', 'memguard.js')
for req in REQ_PMZRT_JS:
    dst_req = ST + '/opt/beta/pmzrt/' + req
    if not os.path.isfile(dst_req):
        fb = R + '/opt/beta/pmzrt/' + req
        if os.path.isfile(fb):
            putf('pmzrt/' + req, fb)
        else:
            raise SystemExit('MISSING required /opt/beta/pmzrt/' + req)
putf('pmzrt/pmzrt.node', R + '/opt/beta/pmzrt/pmzrt.node')
# Slim decode-only FFmpeg libs (built on BC-250, installed at /opt/beta/ffmpeg/lib)
ff_dir = R + '/opt/beta/ffmpeg/lib'
if os.path.isdir(ff_dir):
    os.makedirs(ST + '/opt/beta/ffmpeg/lib', exist_ok=True)
    for fn in sorted(os.listdir(ff_dir)):
        if '.so' not in fn: continue
        sp, dp = os.path.join(ff_dir, fn), os.path.join(ST + '/opt/beta/ffmpeg/lib', fn)
        if os.path.lexists(dp): continue
        if os.path.islink(sp): os.symlink(os.readlink(sp), dp)
        elif os.path.isfile(sp): shutil.copy2(sp, dp)
    os.makedirs(ST + '/etc/ld.so.conf.d', exist_ok=True)
    open(ST + '/etc/ld.so.conf.d/00-pmz-ffmpeg.conf', 'w').write('/opt/beta/ffmpeg/lib\n')
os.makedirs(ST + '/opt/beta/shots', exist_ok=True)   # mount point of the shots dir (the image is read-only: mkdir -p of an existing dir works)
open(ST + '/opt/beta/IMAGE', 'w').write('beta-runtime%s %s\nbuilt against %s\npackages: %s\n' % ('-standalone' if STANDALONE else '', time.strftime('%Y-%m-%d'), 'standalone' if STANDALONE else 'rootfs.sqfs', ' '.join(sorted(pk))))
PY
cat $W/report.txt | head -25

# scratch overlay (standalone: stage only; diff: stage:α) -> ldconfig (ld.so.cache) -> check node and pmzrt.node load
LOWER="$ST:$A"; [ "$STANDALONE" = 1 ] && LOWER="$ST"
unshare -m sh -c "
  mount --make-rprivate / &&
  mount -t overlay overlay -o lowerdir=$LOWER,upperdir=$W/up,workdir=$W/work $W/mnt &&
  mount --bind /proc $W/mnt/proc && mount --bind /dev $W/mnt/dev && mount --bind /sys $W/mnt/sys &&
  chroot $W/mnt /usr/sbin/ldconfig &&
  if [ '$STANDALONE' = 1 ]; then
    chroot $W/mnt /bin/sh -c 'test -x /usr/bin/node && test -f /opt/beta/pmzrt/pmzrt.node && test -f /usr/share/X11/xkb/rules/evdev' || exit 1
    chroot $W/mnt /bin/sh -c 'for _w in /usr/lib/aarch64-linux-gnu/libpthread.so.0 /usr/lib/aarch64-linux-gnu/libdl.so.2 /usr/lib/aarch64-linux-gnu/librt.so.1 /usr/lib/aarch64-linux-gnu/libudev.so.1 /usr/share/alsa; do [ -e \$_w ] || { echo GATE_FAILED_MISSING_\$_w >&2; exit 1; }; done' || exit 1
  fi &&
  if command -v readelf >/dev/null 2>&1; then
    for _lib in \$(readelf -d $ST/opt/beta/pmzrt/pmzrt.node | sed -n 's/.*Shared library: \[\(.*\)\]/\1/p'); do
      case \$_lib in
        libGL*.so*|libEGL*.so*|libGLES*.so*|libgbm*.so*|libdrm*.so*|libmali*.so*|libc.so.6|libm.so.6|libpthread.so.0|libdl.so.2|librt.so.1|libstdc++.so.6|libgcc_s.so.1|ld-linux-aarch64.so.1) continue ;;
      esac
      find $W/mnt/lib $W/mnt/usr/lib $W/mnt/opt/beta/ffmpeg/lib -name \$_lib 2>/dev/null | grep -q . || { echo GATE_FAILED_MISSING_NEEDED_\$_lib >&2; exit 1; }
    done
  fi &&
  if { chroot $W/mnt /lib/ld-linux-aarch64.so.1 --list /usr/bin/node;
       chroot $W/mnt /lib/ld-linux-aarch64.so.1 --list /opt/beta/pmzrt/pmzrt.node;
       [ '$STANDALONE' != 1 ] || chroot $W/mnt /lib/ld-linux-aarch64.so.1 --list /usr/lib/aarch64-linux-gnu/libEGL_mesa.so.0; } | grep -i 'not found'; then echo 'MISSING LIBS'; exit 1; fi &&
  chroot $W/mnt /usr/bin/node --check /opt/beta/pmzrun.js &&
  for _m in vfs.js canvas2d.js webgl.js webaudio.js webcompat.js postproc.js memguard.js; do
    chroot $W/mnt /usr/bin/node --check \"/opt/beta/pmzrt/\$_m\" || exit 1
  done &&
  chroot $W/mnt /usr/bin/node -e \"for (const m of ['pmzrt.node','vfs.js','canvas2d.js','webgl.js','webaudio.js','webcompat.js','postproc.js','memguard.js']) require.resolve('/opt/beta/pmzrt/' + m); require('/opt/beta/pmzrt/pmzrt.node'); console.log('SOLO_PMZRT_OK', process.version)\"
" || { echo "verification failed"; exit 1; }
[ -z "$(find $W/up -type c)" ] || { echo "whiteouts in the scratch upper dir"; exit 1; }
cp -a $W/up/. $ST/ || exit 1
rm -rf $ST/proc/* $ST/dev/* $ST/sys/* 2>/dev/null

# squash (mksquashfs on host or in $R, else emit stage tar for PC-side mksquashfs)
if command -v mksquashfs >/dev/null 2>&1; then
  mksquashfs $ST $W/out.sqfs -noappend -quiet -no-progress $COMP || { echo "mksquashfs failed"; exit 1; }
elif [ -x "$R/usr/bin/mksquashfs" ]; then
  unshare -m sh -c "mount --make-rprivate / && mount --bind $W $R/mnt && chroot $R /usr/bin/mksquashfs /mnt/stage /mnt/out.sqfs -noappend -quiet -no-progress $COMP" || { echo "mksquashfs failed"; exit 1; }
else
  tar -cf $RZ/beta-runtime-standalone-stage.tar -C $ST . || exit 1
  echo "STAGE_TAR=$RZ/beta-runtime-standalone-stage.tar"
  exit 0
fi
mv -f $W/out.sqfs $OUT && ln -f $OUT $LINK || exit 1
ls -la $OUT $LINK
echo "image: $(du -h $OUT | cut -f1)  ($OUT)"
