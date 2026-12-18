#!/bin/sh
# Pack the PortMaster release package (β runtime default + NW.js fallback).
# Usage: pocketmz-bundle.sh [dir]   default /storage/PocketMZ-ports-<version>
#        Produces <dir>/PocketMZ.sh + <dir>/PocketMZ/{pocketmz.tar, VERSION}
#        Copy both PocketMZ.sh and PocketMZ/ into roms/ports/ and start PocketMZ from Ports.
set -e
RZ=/storage/pocketmz
VER=$(cat "$RZ/VERSION" 2>/dev/null || date +%Y%m%d)
[ "$1" = --ports ] && shift
BETA_ONLY=0
[ "$1" = --beta-only ] && { BETA_ONLY=1; shift; }
PORTS="${1:-/storage/PocketMZ-ports-$VER}"
OUT="$PORTS/PocketMZ/pocketmz.tar"
mkdir -p "$PORTS/PocketMZ"
[ "$BETA_ONLY" = 1 ] || [ -f "$RZ/rootfs.sqfs" ] || { echo "no $RZ/rootfs.sqfs" >&2; exit 1; }
BETA_IMG="$RZ/beta-runtime.sqfs"
if [ "$BETA_ONLY" = 1 ]; then
  BETA_IMG="${POCKETMZ_BETA_STANDALONE:-$RZ/beta-runtime-standalone.sqfs}"
  [ -f "$BETA_IMG" ] || { echo "no standalone beta image at $BETA_IMG (build with beta/beta-image.sh --standalone)" >&2; exit 1; }
  echo "Verifying standalone beta image ($BETA_IMG)..."
  SOLO_MNT="/tmp/pmz-bundle-solo-$$"
  mkdir -p "$SOLO_MNT"
  mount -t squashfs -o loop,ro "$BETA_IMG" "$SOLO_MNT" || { rmdir "$SOLO_MNT" 2>/dev/null || true; echo "standalone squashfs mount failed" >&2; exit 1; }
  solo_cleanup() { umount "$SOLO_MNT" 2>/dev/null || true; rmdir "$SOLO_MNT" 2>/dev/null || true; }
  trap solo_cleanup EXIT
  [ -e "$SOLO_MNT/bin/sh" ] && [ -x "$SOLO_MNT/usr/bin/node" ] && [ -f "$SOLO_MNT/opt/beta/pmzrt/pmzrt.node" ] && [ -f "$SOLO_MNT/usr/share/X11/xkb/rules/evdev" ] || { echo "GATE FAILED: missing /bin/sh, node, pmzrt.node, or /usr/share/X11/xkb/rules/evdev in $BETA_IMG" >&2; exit 1; }
  for _w in /usr/lib/aarch64-linux-gnu/libpthread.so.0 /usr/lib/aarch64-linux-gnu/libdl.so.2 /usr/share/alsa; do
    [ -e "$SOLO_MNT$_w" ] || echo "WARN: standalone image missing $_w"
  done
  if { chroot "$SOLO_MNT" /lib/ld-linux-aarch64.so.1 --list /usr/bin/node;
       chroot "$SOLO_MNT" /lib/ld-linux-aarch64.so.1 --list /opt/beta/pmzrt/pmzrt.node;
       chroot "$SOLO_MNT" /lib/ld-linux-aarch64.so.1 --list /usr/lib/aarch64-linux-gnu/libEGL_mesa.so.0; } | grep -i 'not found'; then
    echo "GATE FAILED: missing shared libraries in $BETA_IMG" >&2; exit 1
  fi
  chroot "$SOLO_MNT" /usr/bin/node --check /opt/beta/pmzrun.js || { echo "GATE FAILED: pmzrun.js syntax error in $BETA_IMG" >&2; exit 1; }
  for _m in vfs.js canvas2d.js webgl.js webaudio.js webcompat.js postproc.js memguard.js; do
    chroot "$SOLO_MNT" /usr/bin/node --check "/opt/beta/pmzrt/$_m" || { echo "GATE FAILED: missing/invalid /opt/beta/pmzrt/$_m in $BETA_IMG" >&2; exit 1; }
  done
  chroot "$SOLO_MNT" /usr/bin/node -e "for (const m of ['pmzrt.node','vfs.js','canvas2d.js','webgl.js','webaudio.js','webcompat.js','postproc.js','memguard.js']) require.resolve('/opt/beta/pmzrt/' + m); require('/opt/beta/pmzrt/pmzrt.node'); console.log('SOLO_PMZRT_OK')" || { echo "GATE FAILED: node cannot load pmzrt.node/modules in $BETA_IMG" >&2; exit 1; }
  solo_cleanup
  trap - EXIT
else
  [ -f "$BETA_IMG" ] || { echo "no $BETA_IMG (build with beta/beta-image.sh)" >&2; exit 1; }
fi
cd "$RZ"
LIST=""
[ "$BETA_ONLY" = 1 ] || LIST="rootfs.sqfs beta-runtime.sqfs"
for f in VERSION patches launcher vendor ports README.md LICENSE THIRD-PARTY.txt pocketmz.gptk \
         pocketmz-env.sh pocketmz-run.sh pocketmz-menu.sh pocketmz-mkgame.sh pocketmz-chroot.sh pocketmz-install.sh pocketmz-maint.sh \
         pocketmz-uninstall.sh pocketmz-betascan.sh pocketmz-pack.sh pocketmz-licenses.sh pocketmz-audio-quirk.sh \
         pocketmz-launcher.py pocketmz-library.py pocketmz_meta.py pocketmz_scrape.py pocketmz-pad.py pocketmz-fonts.py \
         beta/beta-mount.sh beta/run-pmzrun.sh beta/beta-version.sh beta/pmz-quirks.sh; do
  [ -e "$f" ] || { echo "missing $RZ/$f" >&2; exit 1; }
  LIST="$LIST $f"
done
[ -f pocketmz-probe.py ] && LIST="$LIST pocketmz-probe.py"
[ -f pocketmz-cache-trim.py ] && LIST="$LIST pocketmz-cache-trim.py"
[ -f pocketmz-sysinfo.sh ] && LIST="$LIST pocketmz-sysinfo.sh"
[ -f THIRD_PARTY_LICENSES.md ] && LIST="$LIST THIRD_PARTY_LICENSES.md"
if [ "$BETA_ONLY" = 1 ]; then
  STAGE_TAR="/tmp/pmz-beta-bundle-$$"
  rm -rf "$STAGE_TAR" && mkdir -p "$STAGE_TAR"
  cp -f "$BETA_IMG" "$STAGE_TAR/beta-runtime.sqfs"
  for f in $LIST; do
    mkdir -p "$STAGE_TAR/$(dirname "$f")"
    cp -a "$RZ/$f" "$STAGE_TAR/$f"
  done
  tar -cf "$OUT" --exclude=launcher/library --exclude=launcher/dev-sample --exclude=patches/PocketMZ_Debug.js --exclude=.handheld-hotkeys --exclude=pocketmz-hotkeys.py -C "$STAGE_TAR" beta-runtime.sqfs $LIST
  rm -rf "$STAGE_TAR"
else
  tar -cf "$OUT" --exclude=launcher/library --exclude=launcher/dev-sample --exclude=patches/PocketMZ_Debug.js --exclude=.handheld-hotkeys --exclude=pocketmz-hotkeys.py $LIST
fi
cp "$RZ/VERSION" "$PORTS/PocketMZ/VERSION"
cp "$RZ/ports/PocketMZ.sh" "$PORTS/PocketMZ.sh"
chmod +x "$PORTS/PocketMZ.sh"
echo "Ports package: $PORTS (copy PocketMZ.sh and PocketMZ/ into roms/ports/)"
ls -la "$OUT"
