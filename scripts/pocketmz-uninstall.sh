#!/bin/sh
# Remove the RPG Maker MV/MZ runtime. Any unmigrated saves are merged into /storage/roms/savestates/rpgmz/<id>/save/
# (game-card saves in /storage/roms/savestates/rpgmz/ and original games stay untouched).
PMZ="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
[ -f "$PMZ/pocketmz-env.sh" ] && . "$PMZ/pocketmz-env.sh"
RZ="${POCKETMZ_DATA:-/storage/pocketmz}"
ROMS_BASE="${POCKETMZ_ROMS:-/storage/roms}"
SAVE_BASE="${POCKETMZ_SAVE_BASE:-$ROMS_BASE/savestates/rpgmz}"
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
echo "saves kept in $SAVE_BASE (unmigrated saves merged there):"
for g in "$RZ"/games/*/; do
  [ -d "$g" ] || continue
  _gp="${g%/}"
  id="${_gp##*/}"
  for s in "$g/game/save" "$g/game/www/save"; do
    [ -d "$s" ] && [ -n "$(ls -A "$s" 2>/dev/null)" ] && echo "  $id: $(ls "$s" | wc -l) files"
  done
done
echo "Ports entries:"; grep -l "^# pocketmz:" "$ROMS_BASE"/ports/*.sh 2>/dev/null | sed 's/^/  /'
echo "launchers:"; ls "$ROMS_BASE"/rpgmz/*.rpgmz 2>/dev/null | sed 's/^/  /'
echo "delete: $RZ ($(du -sh "$RZ" 2>/dev/null | cut -f1))"
[ "$1" = --yes ] || { echo "run again with --yes to do it"; exit 0; }

for g in "$RZ"/games/*/; do
  [ -d "$g" ] || continue
  _gp="${g%/}"
  id="${_gp##*/}"
  for s in "$g/game/save" "$g/game/www/save"; do
    if [ -d "$s" ] && [ -n "$(ls -A "$s" 2>/dev/null)" ]; then
      mkdir -p "$SAVE_BASE/$id/save"
      for f in "$s"/* "$s"/.[!.]*; do [ -e "$f" ] && [ ! -e "$SAVE_BASE/$id/save/${f##*/}" ] && cp -r "$f" "$SAVE_BASE/$id/save/"; done
    fi
  done
done
echo "saves kept in $SAVE_BASE"
# Clean legacy per-game Ports entries if any existed from older installs
for pf in "$ROMS_BASE"/ports/*.sh; do grep -q "^# pocketmz:" "$pf" 2>/dev/null && rm -f "$pf"; done
sh "$RZ/pocketmz-chroot.sh" umount all 2>/dev/null
PMZ_MNT_TARGET="$RZ/" awk 'function u(s,r,i,c,b){b="\134";r="";for(i=1;i<=length(s);i++){c=substr(s,i,4);if(c==b"040"){r=r" ";i+=3}else if(c==b"011"){r=r"\t";i+=3}else if(c==b"012"){r=r"\n";i+=3}else if(c==b"134"){r=r b;i+=3}else r=r substr(s,i,1)}return r} index(u($2),ENVIRON["PMZ_MNT_TARGET"])==1{f=1;exit} END{exit !f}' /proc/mounts && { echo "still mounted under $RZ - reboot and run again" >&2; exit 1; }
rm -rf "$RZ"
echo "removed $RZ"
