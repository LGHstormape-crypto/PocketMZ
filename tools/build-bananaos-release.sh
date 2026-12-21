#!/usr/bin/env bash
# Build the zero-SSH portable BananaOS (RG DS Plus) release package:
#   PocketMZ-BananaOS-DS-v<VERSION>.zip
# Usage:
#   tools/build-bananaos-release.sh --sqfs <base-beta-runtime.sqfs> [--out <dir>] [--version <ver>]
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
VER="$(tr -d ' \t\r\n' < "$REPO_DIR/scripts/VERSION" 2>/dev/null || date +%Y.%m.%d)"
OUT_DIR="$REPO_DIR/dist"
SQFS_IN=""

while [ $# -gt 0 ]; do
  case "$1" in
    --sqfs) SQFS_IN="${2:-}"; shift 2 ;;
    --out) OUT_DIR="${2:-}"; shift 2 ;;
    --version) VER="${2:-}"; shift 2 ;;
    -h|--help)
      echo "Usage: $0 --sqfs <base-beta-runtime.sqfs> [--out <dir>] [--version <ver>]"
      exit 0
      ;;
    *) echo "Unknown arg: $1" >&2; exit 1 ;;
  esac
done

[ -n "$SQFS_IN" ] && [ -f "$SQFS_IN" ] || { echo "ERROR: --sqfs <base-beta-runtime.sqfs> is required" >&2; exit 1; }
for cmd in unsquashfs mksquashfs zip find; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "ERROR: missing required tool: $cmd" >&2; exit 1; }
done

mkdir -p "$OUT_DIR"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/pmz-bananaos-rel-XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

echo "[1/4] Baking updated beta-runtime.sqfs from $SQFS_IN..."
unsquashfs -no-xattrs -q -d "$WORK/sqfs-root" "$SQFS_IN"
mkdir -p "$WORK/sqfs-root/opt/beta/pmzrt" "$WORK/sqfs-root/opt/beta/patches"
cp -f "$REPO_DIR/beta/pmzrun.js" "$WORK/sqfs-root/opt/beta/pmzrun.js"
cp -f "$REPO_DIR/beta/overlay.js" "$WORK/sqfs-root/opt/beta/overlay.js"
cp -a "$REPO_DIR/beta/pmzrt/." "$WORK/sqfs-root/opt/beta/pmzrt/"
rm -f "$WORK/sqfs-root/opt/beta/patches/"*.js
for p in "$REPO_DIR/patches/"PocketMZ_*.js; do
  [ -f "$p" ] || continue
  [ "$(basename "$p")" = "PocketMZ_Debug.js" ] && continue
  cp -f "$p" "$WORK/sqfs-root/opt/beta/patches/"
done
mksquashfs "$WORK/sqfs-root" "$WORK/beta-runtime.sqfs" -comp gzip -b 131072 -noappend -all-root -quiet

echo "[2/4] Staging zero-SSH portable BananaOS DS layout..."
PKG="$WORK/pkg"
DATA="$PKG/PocketMZ/data"
mkdir -p "$DATA/beta/pmzrt" "$DATA/beta/shots" "$DATA/patches" "$DATA/launcher" "$DATA/ports"

printf '%s\n' "$VER" > "$PKG/PocketMZ/VERSION"
printf '%s\n' "$VER" > "$DATA/VERSION"
cp -f "$REPO_DIR/scripts/ports/PocketMZ.sh" "$PKG/PocketMZ.sh"
chmod 755 "$PKG/PocketMZ.sh"

for f in LICENSE README.md pocketmz.gptk; do
  [ -f "$REPO_DIR/scripts/$f" ] && cp -f "$REPO_DIR/scripts/$f" "$DATA/$f"
done
[ -f "$REPO_DIR/assets/icon-256.png" ] && cp -f "$REPO_DIR/assets/icon-256.png" "$DATA/icon-256.png"
[ -f "$REPO_DIR/THIRD_PARTY_LICENSES.md" ] && cp -f "$REPO_DIR/THIRD_PARTY_LICENSES.md" "$DATA/THIRD_PARTY_LICENSES.md"

cp -f "$WORK/beta-runtime.sqfs" "$DATA/beta-runtime.sqfs"

for f in "$REPO_DIR/scripts/"pocketmz-*.sh "$REPO_DIR/scripts/"pocketmz-*.py "$REPO_DIR/scripts/"pocketmz_*.py; do
  [ -f "$f" ] || continue
  bn="$(basename "$f")"
  case "$bn" in
    pocketmz-hotkeys.py|pocketmz-ci.sh) continue ;;
  esac
  cp -f "$f" "$DATA/$bn"
done
chmod 755 "$DATA/"pocketmz-*.sh

for f in beta-mount.sh beta-version.sh pmz-quirks.sh run-pmzrun.sh overlay.js pmzrun.js; do
  cp -f "$REPO_DIR/beta/$f" "$DATA/beta/$f"
done
chmod 755 "$DATA/beta/"*.sh
cp -a "$REPO_DIR/beta/pmzrt/." "$DATA/beta/pmzrt/"

for p in "$REPO_DIR/patches/"PocketMZ_*.js; do
  [ -f "$p" ] || continue
  [ "$(basename "$p")" = "PocketMZ_Debug.js" ] && continue
  cp -f "$p" "$DATA/patches/"
done

if [ -d "$REPO_DIR/scripts/launcher" ]; then
  cp -a "$REPO_DIR/scripts/launcher/." "$DATA/launcher/"
  rm -rf "$DATA/launcher/library" "$DATA/launcher/dev-sample"
fi
if [ -d "$REPO_DIR/scripts/ports" ]; then
  cp -a "$REPO_DIR/scripts/ports/." "$DATA/ports/"
fi

echo "[3/4] Running release hygiene gates..."
if find "$PKG" \( -name '*libpmz_crash*' -o -name '*pmz-crash*' -o -name '*.bak*' -o -name '__pycache__' \) | grep -q .; then
  echo "GATE FAILED: forbidden debug/backup files found in staging" >&2
  exit 1
fi
while IFS= read -r -d '' shf; do
  if grep -q $'\r' "$shf"; then
    echo "GATE FAILED: CRLF found in $shf" >&2
    exit 1
  fi
done < <(find "$PKG" -name '*.sh' -print0)
bash -n "$PKG/PocketMZ.sh"
sh -n "$DATA/beta/run-pmzrun.sh"

echo "[4/4] Creating zip archive..."
ZIP_NAME="PocketMZ-BananaOS-DS-v${VER}.zip"
ZIP_PATH="$OUT_DIR/$ZIP_NAME"
rm -f "$ZIP_PATH" "$ZIP_PATH.sha256"
(cd "$PKG" && zip -q -r "$ZIP_PATH" PocketMZ.sh PocketMZ)
(cd "$OUT_DIR" && sha256sum "$ZIP_NAME" > "$ZIP_NAME.sha256")
ls -lh "$ZIP_PATH"
cat "$ZIP_PATH.sha256"
