#!/bin/sh
# Install (or update) the RPG Maker MV/MZ runtime from an extracted bundle into /storage/pocketmz.
# Usage: sh pocketmz-install.sh [--menu]   (run from the extracted bundle folder)
# Existing games/ (saves), home/ (browser profile) and rootfs/ are kept.
# Includes β runtime (beta-runtime.sqfs + beta/*.sh) and NW.js fallback (rootfs.sqfs).
set -e
FROM=$(cd "$(dirname "$0")" && pwd)
. /etc/profile >/dev/null 2>&1 || true
if [ -f "$FROM/rootfs.sqfs" ]; then
  export POCKETMZ_NEED_SYMLINKS=1
  if [ -n "${POCKETMZ_DATA:-}" ]; then
    mkdir -p "$POCKETMZ_DATA" 2>/dev/null || true
    _ln_test="$POCKETMZ_DATA/.pmz_ln_$$"
    if ln -s . "$_ln_test" 2>/dev/null; then
      rm -f "$_ln_test" 2>/dev/null || true
    else
      rm -f "$_ln_test" 2>/dev/null || true
      unset POCKETMZ_DATA
    fi
  fi
fi
unset _PMZ_ENV_DONE
[ -f "$FROM/pocketmz-env.sh" ] && . "$FROM/pocketmz-env.sh" || true
RZ="${POCKETMZ_DATA:-/storage/pocketmz}"
if command -v pmz_is_game_running >/dev/null 2>&1; then
  pmz_is_game_running && { echo "a game is running - quit it first" >&2; exit 1; }
else
  _pmz_busy=0
  for _pf in /proc/[0-9]*/cmdline; do
    [ -r "$_pf" ] || continue
    case "$(tr '\0' ' ' < "$_pf" 2>/dev/null)" in
      *pmzrun.js*|*/opt/nwjs/nw*) _pmz_busy=1; break ;;
    esac
  done
  if [ "$_pmz_busy" = 0 ] && [ ! -d /proc/1 ]; then
    if pidof nw >/dev/null 2>&1 || { command -v pgrep >/dev/null 2>&1 && pgrep -f '[p]mzrun\.js' >/dev/null 2>&1; }; then
      _pmz_busy=1
    fi
  fi
  if [ "$_pmz_busy" = 1 ]; then
    echo "a game is running - quit it first" >&2
    exit 1
  fi
fi
mkdir -p "$RZ/games" "$RZ/home"
if [ "$FROM" != "$RZ" ]; then
  [ -f "$RZ/pocketmz-chroot.sh" ] && bash "$RZ/pocketmz-chroot.sh" umount all 2>/dev/null || true
  [ -f "$RZ/beta/beta-mount.sh" ] && bash "$RZ/beta/beta-mount.sh" umount 2>/dev/null || true   # unmount before replacing or switching editions
  [ ! -f "$FROM/rootfs.sqfs" ] && [ -f "$RZ/rootfs.sqfs" ] && rm -f "$RZ/rootfs.sqfs"     # switching from dual-core to β-only removes stale rootfs.sqfs
  for f in "$FROM"/*; do
    n=$(basename "$f")
    case "$n" in games|home|rootfs) continue ;; esac
    if [ "$n" = beta ]; then   # β runtime scripts: merge file by file, dev dirs if any stay intact
      [ -f "$RZ/beta/beta-mount.sh" ] && bash "$RZ/beta/beta-mount.sh" umount 2>/dev/null || true
      mkdir -p "$RZ/beta"
      for bf in "$f"/*; do cp -a "$bf" "$RZ/beta/$(basename "$bf").new" && mv -f "$RZ/beta/$(basename "$bf").new" "$RZ/beta/$(basename "$bf")"; done
      continue
    fi
    if [ "$n" = launcher ] && [ -d "$RZ/launcher/library" ]; then   # keep the menu's state and covers
      rm -rf "$RZ/launcher.new"; cp -a "$f" "$RZ/launcher.new"; rm -rf "$RZ/launcher.new/library"
      mv "$RZ/launcher/library" "$RZ/launcher.new/library"; rm -rf "$RZ/launcher"; mv "$RZ/launcher.new" "$RZ/launcher"
      continue
    fi
    rm -rf "$RZ/$n.new"; cp -a "$f" "$RZ/$n.new"; rm -rf "$RZ/$n"; mv "$RZ/$n.new" "$RZ/$n"
  done
  # Force clean library rescan after upgrade so stale scan-cache/library entries cannot linger
  rm -f "$RZ/launcher/library/scan-cache.json" "$RZ/launcher/library/library.json"
fi
chmod +x "$RZ"/*.sh "$RZ"/beta/*.sh 2>/dev/null || true
if [ -f "$RZ/beta-runtime.sqfs" ] && [ -f "$RZ/rootfs.sqfs" ]; then
  echo "Dual-core runtime installed (default: auto -> β first, NW.js fallback)"
elif [ -f "$RZ/beta-runtime.sqfs" ]; then
  echo "β-only standalone runtime installed (supports open & closed GPU drivers)"
fi
rm -f "$RZ/dev"                      # release mode: no debug REPL plugin in the games
rm -f "$RZ/pocketmz-hotkeys.py" "$RZ/gkd-thermal" "$RZ/pocketmz-scan.sh" "$RZ/pocketmz-bootstrap.sh" "$RZ/pocketmz-settings.py"
[ -f "$(dirname "$0")/pocketmz-hotkeys.py" ] || rm -f "$RZ/.handheld-hotkeys"
ROMS_BASE="${POCKETMZ_ROMS:-/storage/roms}"
mkdir -p "$ROMS_BASE/rpgmaker" 2>/dev/null || true
echo "installed in $RZ (roms=$ROMS_BASE). Put MV/MZ game folders in $ROMS_BASE/rpgmaker and start PocketMZ from Ports."
