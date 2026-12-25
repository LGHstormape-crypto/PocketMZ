#!/usr/bin/env bash
# Sync runtime files from repo to BananaOS (RG DS Plus) using tools/release-manifest.json.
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

find_py() {
  for c in "${PYTHON:-}" python3 python "/c/Users/storm/AppData/Local/Python/bin/python.exe"; do
    [ -n "$c" ] || continue
    "$c" -c "import sys" >/dev/null 2>&1 && { printf '%s\n' "$c"; return 0; }
  done
  echo "ERROR: usable python3/python not found" >&2
  return 1
}
PY="$(find_py)"
MANIFEST="$REPO/tools/release-manifest.json"
RM_PY="$REPO/tools/release_manifest.py"

"$PY" "$RM_PY" --repo "$REPO" --manifest "$MANIFEST" validate --require-native

SSH_OPTS=(-i "$SSH_KEY" -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=10 -o ServerAliveCountMax=3 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null)
REMOTE="${TARGET_USER}@${TARGET_HOST}"

rsh() {
  ssh "${SSH_OPTS[@]}" "$REMOTE" "timeout -k 5 45 sh -s"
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
if [ -d "$REMOTE_DATA/beta/rt" ]; then
  mount -o loop,ro "$REMOTE_DATA/beta-runtime.sqfs" "$REMOTE_DATA/beta/rt" 2>/dev/null || true
fi
if dmesg | tail -n 25 | grep -qiE 'zlib decompression failed|SQUASHFS error: Failed to read block'; then
  echo "ERROR: SquashFS read error in dmesg" >&2
  exit 1
fi
EOF
fi

to_py_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi
}
REPO_PY="$(to_py_path "$REPO")"
MANIFEST_PY="$(to_py_path "$MANIFEST")"
SSH_KEY_PY="$(to_py_path "$SSH_KEY")"
SQFS_PATH_PY="$(to_py_path "$SQFS_PATH")"

SYNC_OUTER=0
case "${REMOTE_DATA%/}" in
  */PocketMZ/data)
    if rsh <<EOF | grep -qx 'OUTER_OK'
[ -d "${REMOTE_DATA%/}/.." ] && echo OUTER_OK
EOF
    then
      SYNC_OUTER=1
    fi
    ;;
esac

echo "[sync-bananaos] Streaming manifest-driven runtime files to $REMOTE:$REMOTE_DATA (sync_outer=$SYNC_OUTER)..."
LOCAL_MANIFEST="$(MSYS_NO_PATHCONV=1 "$PY" - "$REPO_PY" "$MANIFEST_PY" "$REMOTE_DATA" "$SSH_KEY_PY" "$REMOTE" "$WITH_SQFS" "$SQFS_PATH_PY" "$SYNC_OUTER" <<'PY'
import base64, hashlib, io, json, os, posixpath, subprocess, sys, tarfile

repo, mf_path, remote_data, ssh_key, remote, with_sqfs, sqfs_path, sync_outer = sys.argv[1:9]
sys.path.insert(0, os.path.join(repo, "tools"))
from release_manifest import load_manifest, resolve_data_entries

manifest = load_manifest(mf_path)
pairs = resolve_data_entries(repo, manifest, include_native=True, include_optional=False)
pairs.append(("tools/release-manifest.json", "release-manifest.json"))
if sync_outer == "1":
    pairs.append(("scripts/VERSION", "VERSION"))

exec_dsts = sorted(
    ex[len("PocketMZ/data/"):]
    for ex in manifest.get("executables", [])
    if ex.startswith("PocketMZ/data/")
)
pe = manifest.get("port_entry", {})
pe_src = pe.get("src", "scripts/ports/PocketMZ.sh")
pe_dst = pe.get("dst", "PocketMZ.sh")

outer_pairs = []
if sync_outer == "1":
    outer_pairs.append((pe_src, f"__PMZ_OUTER__/ports/{pe_dst}"))
    outer_pairs.append(("scripts/VERSION", "__PMZ_OUTER__/pkg/VERSION"))

# Stream clean tar directly to remote_data (base64-encoded python avoids Windows/BusyBox quote issues)
remote_extract = (
    "import json, os, posixpath, sys, tarfile\n"
    f"root = posixpath.normpath({remote_data!r})\n"
    "pkg_dir = posixpath.dirname(root)\n"
    "ports_dir = posixpath.dirname(pkg_dir)\n"
    f"exec_dsts = set({json.dumps(exec_dsts)})\n"
    "os.makedirs(root, exist_ok=True)\n"
    "with tarfile.open(fileobj=sys.stdin.buffer, mode='r|') as tf:\n"
    "    for m in tf:\n"
    "        rel = posixpath.normpath(m.name.replace('\\\\', '/'))\n"
    "        if rel.startswith('/') or rel == '..' or rel.startswith('../') or '/../' in rel:\n"
    "            raise RuntimeError('Unsafe tar path: ' + m.name)\n"
    "        if not m.isfile():\n"
    "            continue\n"
    "        is_exec = False\n"
    "        if rel.startswith('__PMZ_OUTER__/ports/'):\n"
    "            sub = rel[len('__PMZ_OUTER__/ports/'):]\n"
    "            dest = posixpath.join(ports_dir, sub)\n"
    "            is_exec = True\n"
    "        elif rel.startswith('__PMZ_OUTER__/pkg/'):\n"
    "            sub = rel[len('__PMZ_OUTER__/pkg/'):]\n"
    "            dest = posixpath.join(pkg_dir, sub)\n"
    "        else:\n"
    "            dest = posixpath.join(root, rel)\n"
    "            is_exec = (rel in exec_dsts) or rel.endswith('.sh')\n"
    "        os.makedirs(os.path.dirname(dest), exist_ok=True)\n"
    "        tmp = dest + '.pmzsync.tmp'\n"
    "        with open(tmp, 'wb') as out:\n"
    "            src = tf.extractfile(m)\n"
    "            while True:\n"
    "                chunk = src.read(65536)\n"
    "                if not chunk: break\n"
    "                out.write(chunk)\n"
    "        if is_exec:\n"
    "            try:\n"
    "                os.chmod(tmp, 0o755)\n"
    "            except OSError:\n"
    "                pass\n"
    "        os.replace(tmp, dest)\n"
)
b64 = base64.b64encode(remote_extract.encode("utf-8")).decode("ascii")
ssh_cmd = [
    "ssh", "-i", ssh_key, "-o", "BatchMode=yes", "-o", "ConnectTimeout=10",
    "-o", "ServerAliveInterval=10", "-o", "ServerAliveCountMax=3",
    "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null",
    remote, f"python3 -c \"import base64; exec(base64.b64decode('{b64}').decode())\"",
]
proc = subprocess.Popen(ssh_cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
try:
    with tarfile.open(fileobj=proc.stdin, mode="w|", format=tarfile.PAX_FORMAT) as tf:
        for src_rel, dst_rel in pairs + outer_pairs:
            fp = os.path.join(repo, src_rel.replace("/", os.sep))
            ti = tf.gettarinfo(fp, arcname=dst_rel)
            with open(fp, "rb") as f:
                tf.addfile(ti, f)
    proc.stdin.close()
except Exception:
    try: proc.stdin.close()
    except Exception: pass
    out, err = proc.communicate()
    sys.stderr.write(err.decode("utf-8", "replace") + out.decode("utf-8", "replace"))
    raise
out, err = proc.communicate()
if proc.returncode != 0:
    sys.stderr.write(err.decode("utf-8", "replace") + out.decode("utf-8", "replace"))
    sys.exit(proc.returncode)

def md5_of(path):
    h = hashlib.md5()
    with open(path, "rb") as f:
        while True:
            c = f.read(1048576)
            if not c: break
            h.update(c)
    return h.hexdigest()

lines = []
if with_sqfs == "1":
    lines.append(f"{md5_of(sqfs_path)}  beta-runtime.sqfs")
for src_rel, dst_rel in pairs + outer_pairs:
    lines.append(f"{md5_of(os.path.join(repo, src_rel.replace('/', os.sep)))}  {dst_rel}")
print("\n".join(sorted(lines)))
PY
)"

echo "[sync-bananaos] Verifying MD5 parity..."
REMOTE_MANIFEST="$(MSYS_NO_PATHCONV=1 "$PY" - "$REPO_PY" "$MANIFEST_PY" "$REMOTE_DATA" "$SSH_KEY_PY" "$REMOTE" "$WITH_SQFS" "$SYNC_OUTER" <<'PY'
import base64, json, os, subprocess, sys
repo, mf_path, remote_data, ssh_key, remote, with_sqfs, sync_outer = sys.argv[1:8]
sys.path.insert(0, os.path.join(repo, "tools"))
from release_manifest import load_manifest, resolve_data_entries

manifest = load_manifest(mf_path)
pairs = resolve_data_entries(repo, manifest, include_native=True, include_optional=False)
dsts = [d for _, d in pairs] + ["release-manifest.json"]
if sync_outer == "1":
    dsts.append("VERSION")
if with_sqfs == "1":
    dsts.append("beta-runtime.sqfs")
pe_dst = manifest.get("port_entry", {}).get("dst", "PocketMZ.sh")
remote_py = (
    "import hashlib, json, os, posixpath\n"
    f"root = posixpath.normpath({remote_data!r})\n"
    "pkg_dir = posixpath.dirname(root)\n"
    "ports_dir = posixpath.dirname(pkg_dir)\n"
    f"dsts = {json.dumps(dsts)}\n"
    f"sync_outer = {sync_outer!r}\n"
    f"pe_dst = {pe_dst!r}\n"
    "targets = [(rel, os.path.join(root, rel)) for rel in dsts]\n"
    "if sync_outer == '1':\n"
    "    targets.append(('__PMZ_OUTER__/ports/' + pe_dst, posixpath.join(ports_dir, pe_dst)))\n"
    "    targets.append(('__PMZ_OUTER__/pkg/VERSION', posixpath.join(pkg_dir, 'VERSION')))\n"
    "out = []\n"
    "for label, p in targets:\n"
    "    h = hashlib.md5()\n"
    "    with open(p, 'rb') as f:\n"
    "        while True:\n"
    "            c = f.read(1048576)\n"
    "            if not c: break\n"
    "            h.update(c)\n"
    "    out.append(h.hexdigest() + '  ' + label)\n"
    "print('\\n'.join(sorted(out)))\n"
)
b64 = base64.b64encode(remote_py.encode("utf-8")).decode("ascii")
p = subprocess.run(
    ["ssh", "-i", ssh_key, "-o", "BatchMode=yes", "-o", "ConnectTimeout=10",
     "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null",
     remote, f"python3 -c \"import base64; exec(base64.b64decode('{b64}').decode())\""],
    capture_output=True, text=True, timeout=45
)
if p.returncode != 0:
    sys.stderr.write(p.stderr)
    sys.exit(p.returncode)
print(p.stdout.strip())
PY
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
TMP_RT=""
TMP_CHK="/tmp/pmz_sync_chk"
cleanup() {
  if [ -n "\$TMP_RT" ]; then
    umount "\$TMP_RT/mnt" 2>/dev/null || true
    umount "\$TMP_RT" 2>/dev/null || true
    rm -rf "\$TMP_RT"
  else
    umount "\$RT/mnt" 2>/dev/null || true
  fi
  rm -rf "\$TMP_CHK"
}
trap cleanup EXIT
mkdir -p "\$TMP_CHK/pmzrt"
cp "$REMOTE_DATA/beta/pmzrun.js" "\$TMP_CHK/pmzrun.js"
cp "$REMOTE_DATA/beta/overlay.js" "\$TMP_CHK/overlay.js"
cp "$REMOTE_DATA/patches/PocketMZ_"*.js "\$TMP_CHK/"
cp "$REMOTE_DATA/beta/pmzrt/pmzrt.node" "\$TMP_CHK/pmzrt/pmzrt.node"
if [ -d "\$RT/mnt" ]; then
  TARGET_RT="\$RT"
else
  TMP_RT="/tmp/pmz_rt_chk_\$\$"
  mkdir -p "\$TMP_RT"
  mount -t squashfs -o loop,ro "$REMOTE_DATA/beta-runtime.sqfs" "\$TMP_RT"
  TARGET_RT="\$TMP_RT"
fi
mount --bind "\$TMP_CHK" "\$TARGET_RT/mnt"
chroot "\$TARGET_RT" /usr/bin/node --check /mnt/pmzrun.js
chroot "\$TARGET_RT" /usr/bin/node --check /mnt/overlay.js
for f in "\$TMP_CHK"/PocketMZ_*.js; do
  chroot "\$TARGET_RT" /usr/bin/node --check "/mnt/\$(basename "\$f")"
done
chroot "\$TARGET_RT" /usr/bin/node -e "const p=require('/mnt/pmzrt/pmzrt.node'); if (typeof p.mallocTrim!=='function'||typeof p.rgbaDownsample!=='function') process.exit(1); console.log('CHROOT_VERIFY_OK', typeof p.mallocTrim, typeof p.rgbaDownsample);"
EOF
echo "[sync-bananaos] ALL DONE."
