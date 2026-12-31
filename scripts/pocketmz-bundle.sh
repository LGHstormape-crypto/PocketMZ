#!/bin/sh
# Pack the PortMaster release package (β runtime default + NW.js fallback).
# Reads tools/release-manifest.json (or $RZ/release-manifest.json) as single source of truth.
# Usage: pocketmz-bundle.sh [dir]   default /storage/PocketMZ-ports-<version>
#        Produces <dir>/PocketMZ.sh + <dir>/PocketMZ/{pocketmz.tar, VERSION}
#        Copy both PocketMZ.sh and PocketMZ/ into roms/ports/ and start PocketMZ from Ports.
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
RZ="${POCKETMZ_DATA:-/storage/pocketmz}"
VER=$(cat "$RZ/VERSION" 2>/dev/null || date +%Y%m%d)
[ "$1" = --ports ] && shift
BETA_ONLY=0
[ "$1" = --beta-only ] && { BETA_ONLY=1; shift; }
PORTS="${1:-/storage/PocketMZ-ports-$VER}"
mkdir -p "$PORTS/PocketMZ"
PORTS="$(cd "$PORTS" && pwd)"
OUT="$PORTS/PocketMZ/pocketmz.tar"

MANIFEST=""
for cand in "$RZ/release-manifest.json" "$SCRIPT_DIR/../tools/release-manifest.json"; do
  [ -f "$cand" ] && { MANIFEST="$cand"; break; }
done
[ -n "$MANIFEST" ] || { echo "ERROR: release-manifest.json not found (checked $RZ and $SCRIPT_DIR/../tools)" >&2; exit 1; }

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

STAGE_TAR="/tmp/pmz-beta-bundle-$$"
rm -rf "$STAGE_TAR" && mkdir -p "$STAGE_TAR"
cleanup_stage() { rm -rf "$STAGE_TAR" 2>/dev/null || true; }
trap cleanup_stage EXIT

python3 - "$RZ" "$MANIFEST" "$STAGE_TAR" "$BETA_ONLY" "$BETA_IMG" <<'PY'
import fnmatch, json, os, shutil, sys

rz, mf_path, stage, beta_only, beta_img = sys.argv[1:6]
with open(mf_path, "r", encoding="utf-8") as f:
    mf = json.load(f)

forbidden = mf.get("forbidden_patterns", [])
def is_bad(rel):
    parts = [p for p in rel.replace("\\", "/").split("/") if p]
    base = parts[-1] if parts else rel
    return any(fnmatch.fnmatch(base, pat) or any(fnmatch.fnmatch(p, pat) for p in parts) for pat in forbidden)

def copy_file(src, dst_rel):
    dst = os.path.join(stage, dst_rel)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copy2(src, dst)

copy_file(os.path.join(rz, "VERSION"), "VERSION")
copy_file(mf_path, "release-manifest.json")
copy_file(beta_img, "beta-runtime.sqfs")
if beta_only != "1":
    copy_file(os.path.join(rz, "rootfs.sqfs"), "rootfs.sqfs")

# Required root files (icon-256.png optional on older /storage installs)
for ent in mf.get("root_files", []):
    dst_rel = ent["dst"]
    p = os.path.join(rz, dst_rel)
    if os.path.isfile(p):
        copy_file(p, dst_rel)
    elif dst_rel == "icon-256.png":
        continue
    else:
        raise RuntimeError(f"missing required file: {p}")

# The beta VFS and NW.js both require these overrides before plugins initialize.
with open(os.path.join(stage, "patches", "params.json"), encoding="utf-8") as f:
    if not isinstance(json.load(f), dict):
        raise ValueError("invalid patches/params.json")

# Optional root files (e.g. THIRD-PARTY.txt generated when packing rootfs.sqfs)
for ent in mf.get("optional_root_files", []):
    p = os.path.join(rz, ent["dst"])
    if os.path.isfile(p):
        copy_file(p, ent["dst"])

for fn in mf.get("scripts_runtime", []):
    p = os.path.join(rz, fn)
    if not os.path.isfile(p):
        raise RuntimeError(f"missing runtime script: {p}")
    copy_file(p, fn)

for fn in mf.get("beta_files", []):
    p = os.path.join(rz, "beta", fn)
    if not os.path.isfile(p):
        raise RuntimeError(f"missing beta file: {p}")
    copy_file(p, f"beta/{fn}")

for fn in mf.get("beta_pmzrt_runtime_js", []) + mf.get("beta_pmzrt_native", []):
    p = os.path.join(rz, "beta", "pmzrt", fn)
    if os.path.isfile(p):
        copy_file(p, f"beta/pmzrt/{fn}")

patch_excl = set(mf.get("patches_exclude", []))
pdir = os.path.join(rz, "patches")
if os.path.isdir(pdir):
    for fn in sorted(os.listdir(pdir)):
        if fn.startswith("PocketMZ_") and fn.endswith(".js") and fn not in patch_excl:
            copy_file(os.path.join(pdir, fn), f"patches/{fn}")

for d in mf.get("dirs", []):
    src_root = os.path.join(rz, d["dst"])
    if not os.path.isdir(src_root):
        if d["dst"] == "vendor":
            raise RuntimeError(f"missing required vendor dir: {src_root}")
        continue
    excl = set(d.get("exclude", []))
    for dp, dns, fns in os.walk(src_root):
        dns[:] = sorted(x for x in dns if x not in excl and not is_bad(x))
        for fn in sorted(fns):
            if any(fnmatch.fnmatch(fn, ex) for ex in excl):
                continue
            fp = os.path.join(dp, fn)
            rel_sub = os.path.relpath(fp, src_root).replace("\\", "/")
            if is_bad(rel_sub):
                continue
            copy_file(fp, f"{d['dst']}/{rel_sub}")
PY

(cd "$STAGE_TAR" && tar -cf "$OUT" -- *)
cp "$RZ/VERSION" "$PORTS/PocketMZ/VERSION"
cp "$RZ/ports/PocketMZ.sh" "$PORTS/PocketMZ.sh"
chmod +x "$PORTS/PocketMZ.sh"
echo "Ports package: $PORTS (copy PocketMZ.sh and PocketMZ/ into roms/ports/)"
ls -la "$OUT"
