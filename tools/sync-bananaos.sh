#!/usr/bin/env bash
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
TARGET_USER="${PMZ_BANANA_USER:-root}"
TARGET_HOST="${PMZ_BANANA_HOST:-192.168.31.23}"
SSH_KEY="${PMZ_BANANA_KEY:-/c/Users/storm/.ssh/gkd_ed25519}"
if [ ! -f "$SSH_KEY" ] && [ -f "C:\\Users\\storm\\.ssh\\gkd_ed25519" ]; then
  SSH_KEY="C:\\Users\\storm\\.ssh\\gkd_ed25519"
fi
REMOTE_DATA="${PMZ_BANANA_DATA:-/data/roms/ports/PocketMZ/data}"
WITH_SQFS=0
FORCE=0
SQFS_PATH="${PMZ_SQFS_PATH:-/d/GKD/移植/dist/beta-runtime.sqfs}"

while [ $# -gt 0 ]; do
  case "$1" in
    --with-sqfs)
      WITH_SQFS=1
      if [ $# -gt 1 ] && [ "${2#-}" = "$2" ]; then SQFS_PATH="$2"; shift; fi
      ;;
    --force) FORCE=1 ;;
    --host) TARGET_HOST="$2"; shift ;;
    --user) TARGET_USER="$2"; shift ;;
    --key) SSH_KEY="$2"; shift ;;
    -h|--help)
      echo "Usage: $0 [--with-sqfs [path]] [--force] [--host ip] [--user user] [--key path]"
      exit 0
      ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
  shift
done

SSH_OPTS=(-i "$SSH_KEY" -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=10 -o ServerAliveCountMax=3 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null)
REMOTE="${TARGET_USER}@${TARGET_HOST}"

rsh() {
  ssh "${SSH_OPTS[@]}" "$REMOTE" "timeout -k 5 25 sh -s"
}

if [ "$FORCE" != 1 ]; then
  RUNNING_PROCS="$(rsh <<'EOF'
pgrep -af 'pmzrun\.js|pocketmz-run\.sh|pocketmz-menu\.sh|PocketMZ\.sh' || true
pidof nw MainThread 2>/dev/null || true
EOF
)"
  if [ -n "${RUNNING_PROCS//[$' \t\r\n']}" ]; then
    echo "ERROR: PocketMZ game/launcher is currently running on $TARGET_HOST:" >&2
    echo "$RUNNING_PROCS" >&2
    echo "Exit the game gracefully before syncing (or pass --force to override)." >&2
    exit 1
  fi
fi

if [ "$WITH_SQFS" = 1 ]; then
  [ -f "$SQFS_PATH" ] || { echo "ERROR: sqfs not found: $SQFS_PATH" >&2; exit 1; }
  echo "[sync-bananaos] Unmounting beta/rt and freeing loop devices..."
  rsh <<EOF
set -e
RT="$REMOTE_DATA/beta/rt"
for mp in \$(awk -v p="\$RT" '\$2 == p || index(\$2, p "/") == 1 { print \$2 }' /proc/mounts | sort -r); do
  umount "\$mp" 2>/dev/null || umount -l "\$mp" 2>/dev/null || true
done
for lp in \$(losetup -a 2>/dev/null | awk -F: '/beta-runtime\.sqfs/{print \$1}'); do
  losetup -d "\$lp" 2>/dev/null || true
done
if mount | grep -q " \$RT"; then echo "ERROR: \$RT still mounted" >&2; exit 1; fi
if losetup -a 2>/dev/null | grep -q "beta-runtime\.sqfs"; then echo "ERROR: loop device still attached" >&2; exit 1; fi
EOF
  echo "[sync-bananaos] Uploading beta-runtime.sqfs..."
  scp -O "${SSH_OPTS[@]}" "$SQFS_PATH" "$REMOTE:$REMOTE_DATA/beta-runtime.sqfs"
  echo "[sync-bananaos] Syncing & remounting beta-runtime.sqfs..."
  rsh <<EOF
set -e
sync
mount -o loop,ro "$REMOTE_DATA/beta-runtime.sqfs" "$REMOTE_DATA/beta/rt"
if dmesg | tail -n 25 | grep -qiE 'zlib decompression failed|SQUASHFS error: Failed to read block'; then
  echo "ERROR: SquashFS read error in dmesg" >&2
  exit 1
fi
EOF
fi

echo "[sync-bananaos] Uploading beta/, patches/, and core scripts..."
scp -O "${SSH_OPTS[@]}" "$REPO/beta/pmzrun.js" "$REPO/beta/overlay.js" "$REPO/beta/run-pmzrun.sh" "$REMOTE:$REMOTE_DATA/beta/"
scp -O "${SSH_OPTS[@]}" "$REPO/beta/pmzrt/"*.js "$REPO/beta/pmzrt/pmzrt.node" "$REMOTE:$REMOTE_DATA/beta/pmzrt/"
scp -O "${SSH_OPTS[@]}" "$REPO/patches/PocketMZ_"*.js "$REMOTE:$REMOTE_DATA/patches/"
scp -O "${SSH_OPTS[@]}" \
  "$REPO/scripts/pocketmz-run.sh" "$REPO/scripts/pocketmz-mkgame.sh" "$REPO/scripts/pocketmz-maint.sh" \
  "$REPO/scripts/pocketmz-env.sh" "$REPO/scripts/pocketmz-chroot.sh" \
  "$REPO/scripts/pocketmz-menu.sh" "$REPO/scripts/pocketmz-library.py" \
  "$REPO/scripts/pocketmz_meta.py" "$REPO/scripts/pocketmz_scrape.py" \
  "$REPO/scripts/pocketmz-launcher-ds.py" "$REPO/scripts/pocketmz-launcher.py" "$REMOTE:$REMOTE_DATA/"

echo "[sync-bananaos] Verifying MD5 parity..."
LOCAL_MANIFEST=""
calc_md5() {
  if command -v md5sum >/dev/null 2>&1; then
    md5sum "$1" | awk '{print $1}'
  else
    python3 -c "import hashlib,sys; print(hashlib.md5(open(sys.argv[1],'rb').read()).hexdigest())" "$1"
  fi
}

FILES_TO_CHECK=(
  "beta/pmzrun.js"
  "beta/overlay.js"
  "beta/run-pmzrun.sh"
  "beta/pmzrt/pmzrt.node"
  "scripts/pocketmz-run.sh"
  "scripts/pocketmz-mkgame.sh"
  "scripts/pocketmz-maint.sh"
  "scripts/pocketmz-env.sh"
  "scripts/pocketmz-chroot.sh"
  "scripts/pocketmz-menu.sh"
  "scripts/pocketmz-library.py"
  "scripts/pocketmz_meta.py"
  "scripts/pocketmz_scrape.py"
  "scripts/pocketmz-launcher-ds.py"
  "scripts/pocketmz-launcher.py"
)
for f in "$REPO/beta/pmzrt/"*.js; do
  FILES_TO_CHECK+=("beta/pmzrt/$(basename "$f")")
done
for f in "$REPO/patches/PocketMZ_"*.js; do
  FILES_TO_CHECK+=("patches/$(basename "$f")")
done
if [ "$WITH_SQFS" = 1 ]; then
  SQFS_MD5="$(calc_md5 "$SQFS_PATH")"
  LOCAL_MANIFEST+="${SQFS_MD5}  beta-runtime.sqfs"$'\n'
fi
for rel in "${FILES_TO_CHECK[@]}"; do
  m="$(calc_md5 "$REPO/$rel")"
  LOCAL_MANIFEST+="${m}  ${rel}"$'\n'
done

REMOTE_MANIFEST="$(rsh <<EOF
python3 - <<'PY'
import hashlib, os
root = "$REMOTE_DATA"
files = [
    "beta/pmzrun.js", "beta/overlay.js", "beta/run-pmzrun.sh", "beta/pmzrt/pmzrt.node",
    "pocketmz-run.sh", "pocketmz-mkgame.sh", "pocketmz-maint.sh", "pocketmz-env.sh", "pocketmz-chroot.sh",
    "pocketmz-menu.sh", "pocketmz-library.py", "pocketmz_meta.py", "pocketmz_scrape.py",
    "pocketmz-launcher-ds.py", "pocketmz-launcher.py",
]
for fn in sorted(os.listdir(root + "/beta/pmzrt")):
    if fn.endswith(".js"): files.append("beta/pmzrt/" + fn)
for fn in sorted(os.listdir(root + "/patches")):
    if fn.startswith("PocketMZ_") and fn.endswith(".js"): files.append("patches/" + fn)
if $WITH_SQFS == 1:
    files.insert(0, "beta-runtime.sqfs")
for rel in files:
    p = os.path.join(root, rel)
    out_rel = "scripts/" + rel if rel in (
        "pocketmz-run.sh", "pocketmz-mkgame.sh", "pocketmz-maint.sh", "pocketmz-env.sh", "pocketmz-chroot.sh",
        "pocketmz-menu.sh", "pocketmz-library.py", "pocketmz_meta.py", "pocketmz_scrape.py",
        "pocketmz-launcher-ds.py", "pocketmz-launcher.py",
    ) else rel
    h = hashlib.md5()
    with open(p, "rb") as f:
        while True:
            c = f.read(1048576)
            if not c: break
            h.update(c)
    print(f"{h.hexdigest()}  {out_rel}")
PY
EOF
)"

LOCAL_SORTED="$(printf '%s\n' "$LOCAL_MANIFEST" | tr -d '\r' | sed '/^$/d' | sort)"
REMOTE_SORTED="$(printf '%s\n' "$REMOTE_MANIFEST" | tr -d '\r' | sed '/^$/d' | sort)"
if [ "$LOCAL_SORTED" != "$REMOTE_SORTED" ]; then
  echo "ERROR: MD5 mismatch between local and BananaOS!" >&2
  diff -u <(printf '%s\n' "$LOCAL_SORTED") <(printf '%s\n' "$REMOTE_SORTED") || true
  exit 1
fi
echo "[sync-bananaos] MD5 100% matched ($(printf '%s\n' "$LOCAL_SORTED" | wc -l) files)."

echo "[sync-bananaos] Running chroot node --check & pmzrt.node load test..."
rsh <<EOF
set -e
RT="$REMOTE_DATA/beta/rt"
mkdir -p /tmp/pmz_sync_chk/pmzrt
trap 'umount "\$RT/mnt" 2>/dev/null || true; rm -rf /tmp/pmz_sync_chk' EXIT
cp "$REMOTE_DATA/beta/pmzrun.js" /tmp/pmz_sync_chk/pmzrun.js
cp "$REMOTE_DATA/beta/overlay.js" /tmp/pmz_sync_chk/overlay.js
cp "$REMOTE_DATA/patches/PocketMZ_"*.js /tmp/pmz_sync_chk/
cp "$REMOTE_DATA/beta/pmzrt/pmzrt.node" /tmp/pmz_sync_chk/pmzrt/pmzrt.node
mount --bind /tmp/pmz_sync_chk "\$RT/mnt"
chroot "\$RT" /usr/bin/node --check /mnt/pmzrun.js
chroot "\$RT" /usr/bin/node --check /mnt/overlay.js
for f in /tmp/pmz_sync_chk/PocketMZ_*.js; do
  chroot "\$RT" /usr/bin/node --check "/mnt/\$(basename "\$f")"
done
chroot "\$RT" /usr/bin/node -e "const p=require('/mnt/pmzrt/pmzrt.node'); if (typeof p.mallocTrim!=='function'||typeof p.rgbaDownsample!=='function') process.exit(1); console.log('CHROOT_VERIFY_OK', typeof p.mallocTrim, typeof p.rgbaDownsample);"
EOF
echo "[sync-bananaos] ALL DONE."
