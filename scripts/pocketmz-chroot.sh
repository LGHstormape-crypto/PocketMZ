#!/bin/sh
# Mount the Debian chroot used to run RPG Maker MV/MZ games and run a command in it.
# Usage: pocketmz-chroot.sh mount | umount [all] | run <cmd...> | shell
# Root: <program dir>/rootfs.sqfs (read-only image, fast cold start) when present, mounted on
#       <data dir>/root-sqfs (data dir = POCKETMZ_DATA, default /storage/pocketmz),
#       else the maintenance directory /storage/pocketmz/rootfs (POCKETMZ_USE_DIR=1 forces it,
#       use that for apt; then rebuild the image with pocketmz-pack.sh).
# Binds: /root = /storage/pocketmz/home (browser profile, writable), /game = POCKETMZ_GAME (thin copy),
#        /gamesrc = POCKETMZ_SRC (original game, read-only), plus /dev /proc /sys /run /tmp.
# Locale is always C.UTF-8: ES passes LANG=zh_CN.UTF-8, which the chroot does not have ->
# glibc falls back to ASCII and Chromium cannot open files with Japanese names.
# malloc: decode threads (WebAudio, images) grew 64 MB glibc arenas that never shrink (renderer
# anon +60 MB per minute in battles); few arenas + a fixed mmap threshold return big blocks.
PMZ="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"   # program files: rootfs.sqfs
RZ="${POCKETMZ_DATA:-/storage/pocketmz}"                 # data: mount points, home/, rootfs/ (maintenance)
while [ "${RZ#*//}" != "$RZ" ]; do RZ="${RZ%%//*}/${RZ#*//}"; done
[ "$RZ" != "/" ] && RZ="${RZ%/}"
# dev hook: file $RZ/dev-root = "dir" (use the directory) or the path of a test image
[ -f "$RZ/dev-root" ] && { read -r DEVROOT < "$RZ/dev-root"; [ "$DEVROOT" = dir ] && POCKETMZ_USE_DIR=1; }
if [ -n "$DEVROOT" ] && [ "$DEVROOT" != dir ]; then ROOT="$RZ/root-test"; IMAGE="$DEVROOT"
elif [ -n "$POCKETMZ_ROOT" ]; then ROOT="$POCKETMZ_ROOT"
elif [ -f "$PMZ/rootfs.sqfs" ] && [ "$POCKETMZ_USE_DIR" != 1 ]; then ROOT="$RZ/root-sqfs"; IMAGE="$PMZ/rootfs.sqfs"
else ROOT="$RZ/rootfs"; fi

is_mounted() {
  PMZ_MNT_TARGET="$1" awk '
    function unesc(s,r,i,c,b) { b="\134"; r=""; for(i=1;i<=length(s);i++){c=substr(s,i,4); if(c==b"040"){r=r" ";i+=3} else if(c==b"011"){r=r"\t";i+=3} else if(c==b"012"){r=r"\n";i+=3} else if(c==b"134"){r=r b;i+=3} else r=r substr(s,i,1)} return r }
    BEGIN { t = ENVIRON["PMZ_MNT_TARGET"] }
    unesc($2) == t { f=1; exit }
    END { exit !f }
  ' /proc/mounts 2>/dev/null
}

umount_tree() { # unmount <mountpoint> and any submounts under it, deepest first
  local p="$1" m old_ifs="$IFS"
  IFS='
'
  for m in $(PMZ_MNT_TARGET="$p" awk '
    function unesc(s,r,i,c,b) { b="\134"; r=""; for(i=1;i<=length(s);i++){c=substr(s,i,4); if(c==b"040"){r=r" ";i+=3} else if(c==b"011"){r=r"\t";i+=3} else if(c==b"012"){r=r"\n";i+=3} else if(c==b"134"){r=r b;i+=3} else r=r substr(s,i,1)} return r }
    BEGIN { p = ENVIRON["PMZ_MNT_TARGET"] }
    { u = unesc($2); if (u == p || index(u, p "/") == 1) print u }
  ' /proc/mounts 2>/dev/null | sort -r); do
    umount "$m"
  done
  IFS="$old_ifs"
}

bind_to() { # <host dir> <chroot dir> [ro]
  local target="$ROOT/$2"
  [ -d "$target" ] || mkdir -p "$target"
  is_mounted "$target" && umount_tree "$target"
  mount --bind "$1" "$target" || return 1
  if [ "$3" = ro ]; then mount -o remount,bind,ro "$target" 2>/dev/null || true; fi
  return 0
}

do_mount() {
  if [ -n "$IMAGE" ] && ! is_mounted "$ROOT"; then
    mkdir -p "$ROOT"
    mount -t squashfs -o loop,ro "$IMAGE" "$ROOT" || exit 1
  fi
  for d in dev dev/pts dev/shm proc sys run tmp; do
    [ -d "/$d" ] || continue
    [ -d "$ROOT/$d" ] || mkdir -p "$ROOT/$d" 2>/dev/null || true
    is_mounted "$ROOT/$d" || mount --bind "/$d" "$ROOT/$d" 2>/dev/null || true
  done
  [ -z "$IMAGE" ] && cp -f /etc/resolv.conf "$ROOT/etc/resolv.conf" 2>/dev/null
  mkdir -p "$RZ/home"
  is_mounted "$ROOT/root" || mount --bind "$RZ/home" "$ROOT/root"
  # Pass through host ALSA configs for pure-ALSA CFWs (ArkOS / muOS / BananaOS)
  _pmz_asound_src=""
  if [ -f /etc/asound.conf ]; then
    _pmz_missing_alsa_lib=0
    for _alib in $(sed -n 's/.*lib[[:space:]]*"\([^"]*\)".*/\1/p' /etc/asound.conf 2>/dev/null); do
      [ -e "$ROOT$_alib" ] || _pmz_missing_alsa_lib=1
    done
    if [ "$_pmz_missing_alsa_lib" = 1 ] || [ -f /run/banana/asound.conf ]; then
      _pmz_asound_src="/tmp/pmz-asound-hw.conf"
      _pmz_asound_rc="/tmp/pmz-asound-rc.conf"
      _pmz_bt_mac=""
      _pmz_bt_prof=""
      if grep -q "type bluealsa" /etc/asound.conf 2>/dev/null; then
        _pmz_bt_mac=$(sed -n 's/.*type bluealsa[^}]*device[[:space:]]*"\([0-9A-Fa-f:]\{17\}\)".*/\1/p' /etc/asound.conf 2>/dev/null | head -n 1)
        _pmz_bt_prof=$(sed -n 's/.*type bluealsa[^}]*profile[[:space:]]*"\([A-Za-z0-9_-]*\)".*/\1/p' /etc/asound.conf 2>/dev/null | head -n 1)
        _pmz_bt_prof="${_pmz_bt_prof:-a2dp}"
      fi
      if [ -n "$_pmz_bt_mac" ]; then
        if [ ! -f /tmp/pmz-bluealsa.conf ] && [ -f /etc/alsa/conf.d/20-bluealsa.conf ]; then
          cp -f /etc/alsa/conf.d/20-bluealsa.conf /tmp/pmz-bluealsa.conf 2>/dev/null || true
        fi
        _pmz_bt_inc=""
        if [ -f /tmp/pmz-bluealsa.conf ]; then
          _pmz_bt_inc="</tmp/pmz-bluealsa.conf>"
        elif [ -f "$ROOT/etc/alsa/conf.d/20-bluealsa.conf" ]; then
          _pmz_bt_inc="</etc/alsa/conf.d/20-bluealsa.conf>"
        fi
        printf 'pcm.!default { type plug slave.pcm { type bluealsa device "%s" profile "%s" } }\nctl.!default { type hw card 1 }\n' "$_pmz_bt_mac" "$_pmz_bt_prof" > "$_pmz_asound_rc"
        { printf '</usr/share/alsa/alsa.conf>\n'; [ -n "$_pmz_bt_inc" ] && printf '%s\n' "$_pmz_bt_inc"; cat "$_pmz_asound_rc"; } > "$_pmz_asound_src"
      else
        _pmz_card=$(sed -n 's/.*playback\.pcm.*slave\.pcm[[:space:]]*"hw:\([0-9][0-9]*\)".*/\1/p' /etc/asound.conf 2>/dev/null | head -n 1)
        [ -z "$_pmz_card" ] && _pmz_card=$(sed -n 's/.*ctl\.!default.*card[[:space:]]*\([0-9][0-9]*\).*/\1/p' /etc/asound.conf 2>/dev/null | head -n 1)
        [ -z "$_pmz_card" ] && _pmz_card=$(sed -n 's/.*"hw:\([0-9][0-9]*\)".*/\1/p' /etc/asound.conf 2>/dev/null | head -n 1)
        if command -v amixer >/dev/null 2>&1; then
          if amixer -c 0 cget "name=Headphones Jack" 2>/dev/null | grep -q "values=on"; then
            _pmz_card=0
          fi
        fi
        _pmz_card="${_pmz_card:-0}"
        printf 'pcm.!default { type plug slave { pcm "hw:%s" format S16_LE channels 2 rate 48000 } }\nctl.!default { type hw card %s }\n' "$_pmz_card" "$_pmz_card" > "$_pmz_asound_rc"
        { printf '</usr/share/alsa/alsa.conf>\ndefaults.ctl.card %s\ndefaults.pcm.card %s\n' "$_pmz_card" "$_pmz_card"; cat "$_pmz_asound_rc"; } > "$_pmz_asound_src"
      fi
    else
      rm -f /tmp/pmz-asound-hw.conf /tmp/pmz-asound-rc.conf
      _pmz_asound_src="/etc/asound.conf"
      _pmz_asound_rc="/etc/asound.conf"
    fi
    if [ -e "$ROOT/etc/asound.conf" ]; then
      is_mounted "$ROOT/etc/asound.conf" || { mount --bind "$_pmz_asound_rc" "$ROOT/etc/asound.conf" 2>/dev/null && mount -o remount,bind,ro "$ROOT/etc/asound.conf" 2>/dev/null || true; }
    elif [ -w "$ROOT/etc" ]; then
      cp -f "$_pmz_asound_rc" "$ROOT/etc/asound.conf" 2>/dev/null || true
    fi
  fi
  _pmz_asoundrc=""
  for _arc in "${PMZ_ORIG_USER_HOME:-}/.asoundrc" "${HOME:-}/.asoundrc"; do
    [ -n "$_arc" ] && [ -f "$_arc" ] && { _pmz_asoundrc="$_arc"; break; }
  done
  if [ -n "$_pmz_asoundrc" ]; then
    cp -f "$_pmz_asoundrc" "$RZ/home/.asoundrc" 2>/dev/null || true
  elif [ -n "${_pmz_asound_rc:-}" ] && [ ! -e "$ROOT/etc/asound.conf" ]; then
    cp -f "$_pmz_asound_rc" "$RZ/home/.asoundrc" 2>/dev/null || true
  fi
  [ -n "$POCKETMZ_GAME" ] && bind_to "$POCKETMZ_GAME" game
  if [ -n "$POCKETMZ_GAME" ] && [ -n "$POCKETMZ_SAVE_DIR" ]; then
    mkdir -p "$POCKETMZ_SAVE_DIR" "$POCKETMZ_GAME/${POCKETMZ_WEB}save" || { echo "ERROR: failed to create save mount dirs: $POCKETMZ_SAVE_DIR" >&2; return 1; }
    bind_to "$POCKETMZ_SAVE_DIR" "game/${POCKETMZ_WEB}save" || { echo "ERROR: failed to bind-mount save dir: $POCKETMZ_SAVE_DIR" >&2; return 1; }
    is_mounted "$ROOT/game/${POCKETMZ_WEB}save" || { echo "ERROR: save dir not mounted after bind: $POCKETMZ_SAVE_DIR" >&2; return 1; }
  fi
  if [ -n "$POCKETMZ_GAME" ] && [ -n "$POCKETMZ_BACKUP_DIR" ]; then
    mkdir -p "$POCKETMZ_BACKUP_DIR" "$POCKETMZ_GAME/save-backups"
    bind_to "$POCKETMZ_BACKUP_DIR" "game/save-backups"
  fi
  if [ -n "${POCKETMZ_BACKUP_BINDS:-}" ]; then
    _old_ifs="$IFS"
    IFS='|'
    for _pair in $POCKETMZ_BACKUP_BINDS; do
      _vid="${_pair%%=*}"
      _vhp="${_pair#*=}"
      case "$_vid" in ""|*[!A-Za-z0-9_-]*) continue ;; esac
      [ -n "$_vhp" ] || continue
      mkdir -p "$_vhp" "$ROOT/tmp/pmz-backup-vols/$_vid" 2>/dev/null || continue
      bind_to "$_vhp" "tmp/pmz-backup-vols/$_vid"
    done
    IFS="$_old_ifs"
  fi
  if [ -n "$POCKETMZ_GAME" ] && [ -n "$POCKETMZ_CACHE_DIR" ]; then
    mkdir -p "$POCKETMZ_CACHE_DIR" "$POCKETMZ_GAME/${POCKETMZ_WEB}pmz-cache"
    bind_to "$POCKETMZ_CACHE_DIR" "game/${POCKETMZ_WEB}pmz-cache"
  fi
  [ -n "$POCKETMZ_SRC" ] && bind_to "$POCKETMZ_SRC" gamesrc ro
  return 0
}

do_umount() {
  for r in ${POCKETMZ_ROOT:+"$POCKETMZ_ROOT"} "$RZ/root-sqfs" "$RZ/root-test" "$RZ/rootfs" "$RZ/beta/rt" "$RZ/beta/root24" "$RZ/beta/root"; do
    [ -n "$r" ] || continue
    _old_ifs="$IFS"
    IFS='
'
    for _hm in $(PMZ_MNT_TARGET="$r/tmp/pmz-hostgl/" PMZ_VOL_TARGET="$r/tmp/pmz-backup-vols/" PMZ_BETA_TARGET="$r/opt/beta/" awk '
      function unesc(s,r,i,c,b) { b="\134"; r=""; for(i=1;i<=length(s);i++){c=substr(s,i,4); if(c==b"040"){r=r" ";i+=3} else if(c==b"011"){r=r"\t";i+=3} else if(c==b"012"){r=r"\n";i+=3} else if(c==b"134"){r=r b;i+=3} else r=r substr(s,i,1)} return r }
      BEGIN { p = ENVIRON["PMZ_MNT_TARGET"]; v = ENVIRON["PMZ_VOL_TARGET"]; ob = ENVIRON["PMZ_BETA_TARGET"] }
      { u = unesc($2); if (index(u, p) == 1 || index(u, v) == 1 || index(u, ob) == 1) print u }
    ' /proc/mounts 2>/dev/null | sort -r); do
      umount -l "$_hm" 2>/dev/null || true
    done
    rmdir "$r/tmp/pmz-backup-vols"/* "$r/tmp/pmz-backup-vols" 2>/dev/null || true
    IFS="$_old_ifs"
    for d in etc/asound.conf tmp/pmz-bluealsa.conf game/www/save game/save game/save-backups game/www/pmz-cache game/pmz-cache root gamesrc game tmp/pmz-patches tmp/pmz-hostgl tmp run sys proc dev/shm dev/pts dev; do
      is_mounted "$r/$d" && umount -l "$r/$d"
    done
  done
  # Clean stale session mount logs / inner launch scripts from dead host PIDs
  for _st in /tmp/pmz-session-mounts-* /tmp/pmz-launch-*.sh; do
    [ -f "$_st" ] || continue
    _spid="${_st##*-}"
    _spid="${_spid%.sh}"
    case "$_spid" in
      ''|*[!0-9]*) continue ;;
    esac
    kill -0 "$_spid" 2>/dev/null || rm -f "$_st" 2>/dev/null || true
  done
  # The image stays mounted (read-only, costs nothing): its cached pages make the next start
  # faster. "umount all" also detaches it (needed before pocketmz-pack.sh rewrites it).
  [ "$1" = all ] && for r in "$RZ/root-sqfs" "$RZ/root-test"; do is_mounted "$r" && umount -l "$r"; done
  return 0
}

case "$1" in
  mount) do_mount || exit 1 ;;
  umount) do_umount "$2" ;;
  run) shift
       if [ "${PMZ_CHROOT_MOUNTED:-0}" != 1 ] || ! is_mounted "$ROOT/proc" || { [ -n "$POCKETMZ_GAME" ] && ! is_mounted "$ROOT/game"; }; then
         do_mount || exit 1
       fi
       # env -i keeps the game environment clean; exported POCKETMZ_* switches (games/<id>/env, tests)
       # go in as NAME=value arguments after the defaults below, so they win
       for n in $(env | sed -n 's/^\(POCKETMZ_[A-Za-z0-9_]*\)=.*/\1/p'); do eval "v=\${$n}"; set -- "$n=$v" "$@"; done
        _ps="${PULSE_SERVER:-}"
        case "$_ps" in
          unix:*) [ -S "${_ps#unix:}" ] || _ps="" ;;
        esac
        if [ -z "$_ps" ]; then
          _xrd="${XDG_RUNTIME_DIR:-/var/run/0-runtime-dir}"
          for _ps_cand in "$_xrd/pulse/native" "${PMZ_ORIG_XDG_RUNTIME_DIR:-}/pulse/native" /run/user/*/pulse/native /run/pulse/native /tmp/pulse-socket; do
            if [ -n "$_ps_cand" ] && [ -S "$_ps_cand" ]; then
              _ps="unix:$_ps_cand"
              break
            fi
          done
        fi
        exec chroot "$ROOT" /usr/bin/env -i HOME=/root PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
          MALLOC_ARENA_MAX=2 MALLOC_MMAP_THRESHOLD_=131072 MALLOC_TRIM_THRESHOLD_=131072 \
          POCKETMZ_RENDER_SCALE="${POCKETMZ_RENDER_SCALE:-auto}" POCKETMZ_DISPLAY_MODE="${POCKETMZ_DISPLAY_MODE:-fit}" POCKETMZ_IMG_SCALE="${POCKETMZ_IMG_SCALE:-auto}" POCKETMZ_UI_LANG="${POCKETMZ_UI_LANG:-zh_CN}" TZ="${TZ:-UTC}" POCKETMZ_DEFAULT_FPS="${POCKETMZ_DEFAULT_FPS:-30}" LANG=C.UTF-8 LC_ALL=C.UTF-8 LANGUAGE="${POCKETMZ_LANG:-ja}" FC_LANG="${POCKETMZ_LANG:-ja}" XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/var/run/0-runtime-dir}" \
          WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-1}" DISPLAY="${DISPLAY:-:0.0}" \
          DBUS_SESSION_BUS_ADDRESS="unix:path=${XDG_RUNTIME_DIR:-/var/run/0-runtime-dir}/bus" \
          ${_ps:+PULSE_SERVER="$_ps"} \
          ${SDL_AUDIODRIVER:+SDL_AUDIODRIVER="$SDL_AUDIODRIVER"} \
          "$@" ;;
  shell) do_mount; exec chroot "$ROOT" /bin/bash -l ;;
  *) echo "usage: $0 mount|umount|run <cmd>|shell" >&2; exit 2 ;;
esac
