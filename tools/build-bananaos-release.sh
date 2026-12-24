#!/usr/bin/env bash
# Build the zero-SSH portable BananaOS (RG DS Plus) release package:
#   PocketMZ-BananaOS-DS-v<VERSION>.zip
# Driven by the single source-of-truth tools/release-manifest.json.
# Usage:
#   tools/build-bananaos-release.sh --sqfs <base-beta-runtime.sqfs> [--out <dir>] [--version <ver>] [--out-name <file.zip>] [--skip-rebake]
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
VER="$(tr -d ' \t\r\n' < "$REPO_DIR/scripts/VERSION" 2>/dev/null || date +%Y.%m.%d)"
OUT_DIR="$REPO_DIR/dist"
OUT_NAME=""
SQFS_IN=""
SKIP_REBAKE=0

while [ $# -gt 0 ]; do
  case "$1" in
    --sqfs) SQFS_IN="${2:-}"; shift 2 ;;
    --out) OUT_DIR="${2:-}"; shift 2 ;;
    --out-name) OUT_NAME="${2:-}"; shift 2 ;;
    --version) VER="${2:-}"; shift 2 ;;
    --skip-rebake) SKIP_REBAKE=1; shift ;;
    -h|--help)
      echo "Usage: $0 --sqfs <base-beta-runtime.sqfs> [--out <dir>] [--out-name <file.zip>] [--version <ver>] [--skip-rebake]"
      exit 0
      ;;
    *) echo "Unknown arg: $1" >&2; exit 1 ;;
  esac
done

[ -n "$SQFS_IN" ] && [ -f "$SQFS_IN" ] || { echo "ERROR: --sqfs <base-beta-runtime.sqfs> is required" >&2; exit 1; }

find_py() {
  for c in "${PYTHON:-}" python3 python "/c/Users/storm/AppData/Local/Python/bin/python.exe"; do
    [ -n "$c" ] || continue
    "$c" -c "import sys" >/dev/null 2>&1 && { printf '%s\n' "$c"; return 0; }
  done
  echo "ERROR: usable python3/python not found" >&2
  return 1
}
PY="$(find_py)"
MANIFEST="$REPO_DIR/tools/release-manifest.json"
RM_PY="$REPO_DIR/tools/release_manifest.py"

if [ "$SKIP_REBAKE" != 1 ]; then
  for cmd in unsquashfs mksquashfs; do
    command -v "$cmd" >/dev/null 2>&1 || { echo "ERROR: missing required tool: $cmd (use --skip-rebake to reuse existing sqfs)" >&2; exit 1; }
  done
fi

echo "[0/4] Validating release manifest (including native pmzrt.node & vendor/sdl2)..."
"$PY" "$RM_PY" --repo "$REPO_DIR" --manifest "$MANIFEST" validate --require-native

mkdir -p "$OUT_DIR"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/pmz-bananaos-rel-XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

if [ "$SKIP_REBAKE" = 1 ]; then
  echo "[1/4] Reusing existing beta-runtime.sqfs (--skip-rebake): $SQFS_IN"
  cp -f "$SQFS_IN" "$WORK/beta-runtime.sqfs"
else
  echo "[1/4] Baking updated beta-runtime.sqfs from $SQFS_IN..."
  unsquashfs -no-xattrs -q -d "$WORK/sqfs-root" "$SQFS_IN"
  mkdir -p "$WORK/sqfs-root/opt/beta/pmzrt" "$WORK/sqfs-root/opt/beta/patches"
  cp -f "$REPO_DIR/beta/pmzrun.js" "$WORK/sqfs-root/opt/beta/pmzrun.js"
  cp -f "$REPO_DIR/beta/overlay.js" "$WORK/sqfs-root/opt/beta/overlay.js"
  rm -rf "$WORK/sqfs-root/opt/beta/pmzrt/"*
  while IFS= read -r pmzrt_f; do
    [ -n "$pmzrt_f" ] || continue
    cp -f "$REPO_DIR/beta/pmzrt/$pmzrt_f" "$WORK/sqfs-root/opt/beta/pmzrt/$pmzrt_f"
  done < <("$PY" "$RM_PY" --repo "$REPO_DIR" --manifest "$MANIFEST" list --kind pmzrt-runtime | tr -d '\r')
  rm -f "$WORK/sqfs-root/opt/beta/patches/"*.js
  for p in "$REPO_DIR/patches/"PocketMZ_*.js; do
    [ -f "$p" ] || continue
    [ "$(basename "$p")" = "PocketMZ_Debug.js" ] && continue
    cp -f "$p" "$WORK/sqfs-root/opt/beta/patches/"
  done
  mksquashfs "$WORK/sqfs-root" "$WORK/beta-runtime.sqfs" -comp gzip -b 131072 -noappend -all-root -quiet
fi

echo "[2/4] Staging zero-SSH portable BananaOS DS layout from release-manifest.json..."
PKG="$WORK/pkg"
DATA="$PKG/PocketMZ/data"
mkdir -p "$DATA/beta/shots"

printf '%s\n' "$VER" > "$PKG/PocketMZ/VERSION"
printf '%s\n' "$VER" > "$DATA/VERSION"
cp -f "$REPO_DIR/scripts/ports/PocketMZ.sh" "$PKG/PocketMZ.sh"
chmod 755 "$PKG/PocketMZ.sh"
cp -f "$WORK/beta-runtime.sqfs" "$DATA/beta-runtime.sqfs"
cp -f "$MANIFEST" "$DATA/release-manifest.json"

while IFS=$'\t' read -r src_rel dst_rel; do
  [ -n "$src_rel" ] && [ -n "$dst_rel" ] || continue
  mkdir -p "$DATA/$(dirname "$dst_rel")"
  cp -f "$REPO_DIR/$src_rel" "$DATA/$dst_rel"
done < <("$PY" "$RM_PY" --repo "$REPO_DIR" --manifest "$MANIFEST" list --kind pairs | tr -d '\r')

while IFS= read -r ex_rel; do
  [ -n "$ex_rel" ] || continue
  [ -f "$PKG/$ex_rel" ] && chmod 755 "$PKG/$ex_rel"
done < <("$PY" "$RM_PY" --repo "$REPO_DIR" --manifest "$MANIFEST" list --kind executables | tr -d '\r')

echo "[3/4] Running release hygiene gates..."
if [ ! -f "$DATA/vendor/sdl2/__init__.py" ]; then
  echo "GATE FAILED: missing vendor/sdl2/__init__.py in staging" >&2
  exit 1
fi
if [ ! -f "$DATA/beta/pmzrt/pmzrt.node" ]; then
  echo "GATE FAILED: missing beta/pmzrt/pmzrt.node in staging" >&2
  exit 1
fi
if find "$PKG" \( -name '*.c' -o -name '*.h' -o -name 'test-*.js' -o -name 'test-*.sh' -o -name 'build.sh' -o -name 'deploy.sh' -o -name '*libpmz_crash*' -o -name '*pmz-crash*' -o -name '*.bak*' -o -name '*.pyc' -o -name '__pycache__' \) | grep -q .; then
  echo "GATE FAILED: forbidden source/test/debug/cache files found in staging" >&2
  find "$PKG" \( -name '*.c' -o -name '*.h' -o -name 'test-*.js' -o -name 'test-*.sh' -o -name 'build.sh' -o -name 'deploy.sh' -o -name '*libpmz_crash*' -o -name '*pmz-crash*' -o -name '*.bak*' -o -name '*.pyc' -o -name '__pycache__' \) >&2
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

echo "[4/4] Creating zip archive with explicit POSIX permissions..."
ZIP_NAME="${OUT_NAME:-PocketMZ-BananaOS-DS-v${VER}.zip}"
ZIP_PATH="$OUT_DIR/$ZIP_NAME"
"$PY" "$RM_PY" --repo "$REPO_DIR" --manifest "$MANIFEST" zip --src "$PKG" --out "$ZIP_PATH"
ls -lh "$ZIP_PATH"
cat "$ZIP_PATH.sha256"
