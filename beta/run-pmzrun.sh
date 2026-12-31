#!/bin/sh
# Run pmzrun.js (real MZ engine + real PIXI on our WebGL1 layer, SDL window) inside the beta overlay chroot.
# Usage: run-pmzrun.sh   env: PMZ_VOLUME PMZ_AUDIO_DUMP PMZ_AUDIO=off AUDIOTEST=1, HOLD=5 (s on title) PMZ_HINT/PMZ_HINTMETRICS/PMZ_AA (text tuning) SHOT PMZ_GLDEBUG=1 TOUCH=0 MAXSEC=50 SHOT=/path.png
# MODE=test (default): scripted harness, 75 s timeout, pad input only logged. MODE=play: run the game normally, no timeout/screenshots (quit: Select+Start or window close; saves in game/save).
#   SAVE_DIR=<dir> (tests default to /tmp/pmz-save-test), SAVETEST=1 / INPUTTEST=1 (scripted stages), PMZ_INPUTLOG=1 (log SDL events)
# Game: PMZ_GAME_ID=<id> (MZ or MV, required); TELEPORT=<map id> (default 0 = stay on the opening map).
# Defaults: PMZ_ROOTDIR=root24 (Node 24 dev overlay; rt = release image, auto = rt else root24), PMZ_PATCHES=Handheld,HandheldMV,PluginFixes,Menu (α patches kept, each checks its engine; add Debug = REPL on :9333 + global require; PMZ_PATCHES= for stock), PMZ_NODEFLAGS=--maglev, PMZ_ORPHAN=1 (buffer orphaning in pmzrt)
# play mode: Select + X toggles PocketMZ_Menu, Select + Start quits.
#   Launcher (pocketmz-run.sh, runtime beta/auto): MODE=play PMZ_GUARD=1 PMZ_FAIL_FILE=<file> PMZ_COMPAT_FILE=<file> POCKETMZ_TITLE=<launcher name>; pmzrun.js exits 3 on a boot problem / COMPAT event and writes the reason to PMZ_FAIL_FILE (PMZ_GUARD_FORCE=<text> = fail on purpose, for tests).
#   PMZ_NOQUIT=1: quit combos / menu quit / nw.App.quit are ignored (autotests). Per-game env (games/<id>/env, pocketmz.json renderScale) and the UI language are passed on like pocketmz-run.sh does.
RZ="${POCKETMZ_DATA:-/storage/pocketmz}"
B="$RZ/beta"
[ -n "$(pidof nw)" ] && { echo "a game (nw) is running, abort"; exit 1; }
export POCKETMZ_ROOT=$(bash "$B/beta-mount.sh" ${PMZ_ROOTDIR:-root24}) || exit 1
# PMZ_ROOTDIR: root24 (default, dev overlay) | root | rt (release image, read-only root) | auto (rt if installed, else root24; what the launcher passes). The release root is read-only:
# pmzrun.js' result file goes to /tmp there (PMZ_OUT overrides); /tmp, /root (home, fontconfig cache), shots and the game folders are bind mounts.
OUTV=$PMZ_OUT; export OUTV; case "$POCKETMZ_ROOT" in */rt) [ -z "$OUTV" ] && OUTV=/tmp/pmzrun-result.txt ;; esac
# game: PMZ_GAME_ID=<id> (MZ or MV). Writable state dir $RZ/games/<id>/game, original folder from POCKETMZ_SRC (VFS).
# MV games keep index.html in www/: GAME=/game/www inside the chroot (pmzrun.js detects MV via VFS).
ID="$PMZ_GAME_ID"; [ -n "$ID" ] || { echo "set PMZ_GAME_ID=<id>" >&2; exit 2; }
G="$RZ/games/$ID"
SRC="${POCKETMZ_SRC:-}"
SRC="${SRC%/}"; [ -d "$SRC" ] || { echo "original folder of $ID not found ($SRC)" >&2; exit 1; }
GAMEDIR=/game; ENG=MZ; WEB=""
if [ ! -f "$SRC/index.html" ] && [ -f "$SRC/www/index.html" ]; then GAMEDIR=/game/www; ENG=MV; WEB="www/"; fi
mkdir -p "$G/game${WEB:+/${WEB%/}}"
export POCKETMZ_GAME="$G/game" POCKETMZ_SRC="$SRC" PMZ_GAMESRC="/gamesrc${WEB:+/${WEB%/}}"
echo "game $ID ($ENG) src=$SRC"; echo "root $POCKETMZ_ROOT"
export GAME=$GAMEDIR TELEPORT="${TELEPORT:-0}"
export POCKETMZ_TOUCH="${TOUCH:-1}" POCKETMZ_GLDEBUG="${PMZ_GLDEBUG:-0}" POCKETMZ_HOLD="${HOLD:-5}" POCKETMZ_MAXSEC="${MAXSEC:-70}"
mkdir -p "$B/shots"
# Wake ES screensaver if active before measuring/running
if [ "$(cat /sys/class/backlight/*/bl_power 2>/dev/null | head -n1)" != 0 ]; then for f in /var/run/emulationstation/scripts/screensaver-stop/*; do [ -x "$f" ] && "$f" >/dev/null 2>&1; done; sleep 1; fi
echo "cpu online: $(cat /sys/devices/system/cpu/online)"
# button map: same lookup order as pocketmz-run.sh (user map in the thin copy > per-game override > default).
# Fallback goes to /tmp/pmz-gptk; PMZ_USER_GPTK points at the live thin-copy file so Select+X menu edits take effect immediately.
GP="$RZ/pocketmz.gptk"
for g in pocketmz.gptk rpgmz.gptk; do [ -f "$G/$g" ] && { GP="$G/$g"; break; }; done
cp "$GP" /tmp/pmz-gptk
# SDL gamecontroller mapping: generate from ES es_input.cfg via pocketmz-pad.py so A/B/X/Y match ES/α
_pmz_pad_cache="/tmp/pmz-gamecontrollerdb.txt"
_pmz_pad_fp="/tmp/pmz-gamecontrollerdb.fp"
_pmz_pad_sig() {
  for _p in "$RZ/pocketmz-pad.py" /storage/.config/emulationstation/es_input.cfg /usr/config/emulationstation/es_input.cfg /userdata/system/configs/emulationstation/es_input.cfg; do
    [ -f "$_p" ] && stat -c '%n:%s:%Y' "$_p" 2>/dev/null
  done
}
_pmz_run_pad_py() {
  _cur_fp="$(_pmz_pad_sig)"
  if [ -s "$_pmz_pad_cache" ] && [ -f "$_pmz_pad_fp" ] && [ "$(cat "$_pmz_pad_fp" 2>/dev/null)" = "$_cur_fp" ]; then
    printf '%s\n' "$_pmz_pad_cache"
    return 0
  fi
  _out_pad=$(python3 "$RZ/pocketmz-pad.py" 2>/dev/null || true)
  if [ -n "$_out_pad" ] && [ -s "$_out_pad" ]; then
    printf '%s\n' "$_cur_fp" > "${_pmz_pad_fp}.tmp" && mv -f "${_pmz_pad_fp}.tmp" "$_pmz_pad_fp" 2>/dev/null || true
    printf '%s\n' "$_out_pad"
  fi
}
GCDB="${SDL_GAMECONTROLLERCONFIG_FILE:-}"
[ -n "$GCDB" ] && [ ! -f "$GCDB" ] && GCDB=""
if [ -z "$GCDB" ]; then
  if [ -f /storage/.config/emulationstation/es_input.cfg ] || [ -f /usr/config/emulationstation/es_input.cfg ] || [ -f /userdata/system/configs/emulationstation/es_input.cfg ]; then
    GCDB=$(_pmz_run_pad_py)
  elif [ -z "${SDL_GAMECONTROLLERCONFIG:-}" ]; then
    GCDB=$(_pmz_run_pad_py)
  fi
fi
[ -n "$GCDB" ] && [ ! -f "$GCDB" ] && GCDB=""
[ -z "$GCDB" ] && [ -f /tmp/pmz-gamecontrollerdb.txt ] && GCDB=/tmp/pmz-gamecontrollerdb.txt
for _gcdb_cand in /storage/.config/SDL-GameControllerDB/gamecontrollerdb.txt /userdata/roms/ports/PortMaster/gamecontrollerdb.txt /mnt/mmc/MUOS/PortMaster/gamecontrollerdb.txt /roms2/ports/PortMaster/gamecontrollerdb.txt; do
  [ -z "$GCDB" ] && [ -f "$_gcdb_cand" ] && GCDB="$_gcdb_cand" && break
done
if [ -n "$GCDB" ] && [ -f "$GCDB" ]; then
  case "$GCDB" in /tmp/*) ;; *) cp "$GCDB" /tmp/pmz-gcdb.txt && GCDB=/tmp/pmz-gcdb.txt ;; esac
elif [ -n "$SDL_GAMECONTROLLERCONFIG" ]; then
  printf '%s\n' "$SDL_GAMECONTROLLERCONFIG" > /tmp/pmz-gcdb.txt && GCDB=/tmp/pmz-gcdb.txt
else
  GCDB=""
fi
export GCDB
# α's per-game settings reach the patches as process.env.POCKETMZ_*: same sources as pocketmz-run.sh (env file, ES override, in-game menu's pocketmz.json, system language)
[ -f "$G/env" ] && { set -a; . "$G/env"; set +a; }
if [ -z "$POCKETMZ_ES_RENDER_SCALE" ]; then
  RS=$(grep -o '"renderScale": *"[a-z0-9.]*"' "$G/game/pocketmz.json" 2>/dev/null | head -1 | cut -d'"' -f4 | tr -d '\r')
  if [ -z "$RS" ] && { [ -z "$POCKETMZ_RENDER_SCALE" ] || [ "$POCKETMZ_RENDER_SCALE" = auto ]; } && [ -f "$RZ/settings.json" ]; then
    RS=$(grep -o '"renderScale": *"[a-z0-9.]*"' "$RZ/settings.json" 2>/dev/null | head -1 | cut -d'"' -f4 | tr -d '\r')
  fi
  case "$RS" in
    off|native) POCKETMZ_RENDER_SCALE=native ;;
    screen|0.75|auto) POCKETMZ_RENDER_SCALE="$RS" ;;
  esac
fi
[ "$POCKETMZ_RENDER_SCALE" = off ] && POCKETMZ_RENDER_SCALE=native
if [ -z "$POCKETMZ_ES_DISPLAY_MODE" ]; then
  DM=$(grep -o '"displayMode": *"[a-z]*"' "$G/game/pocketmz.json" 2>/dev/null | head -1 | cut -d'"' -f4)
  if [ -z "$DM" ] && [ -z "$POCKETMZ_DISPLAY_MODE" ] && [ -f "$RZ/settings.json" ]; then
    DM=$(grep -o '"displayMode": *"[a-z]*"' "$RZ/settings.json" 2>/dev/null | head -1 | cut -d'"' -f4)
  fi
  case "$DM" in fit|cover|integer) POCKETMZ_DISPLAY_MODE=$DM ;; esac
else
  case "$POCKETMZ_ES_DISPLAY_MODE" in fit|cover|integer) POCKETMZ_DISPLAY_MODE=$POCKETMZ_ES_DISPLAY_MODE ;; esac
fi
POCKETMZ_DISPLAY_MODE="${POCKETMZ_DISPLAY_MODE:-fit}"
if [ -z "$POCKETMZ_LANG" ]; then
  WEB=""; [ "$ENG" = MV ] && WEB="www/"
  GLOC=$(grep -o '"locale" *: *"[^"]*"' "$G/game/${WEB}data/System.json" 2>/dev/null | head -1 | sed 's/.*"\([^"]*\)"$/\1/' | tr -cd 'A-Za-z0-9_-')
  POCKETMZ_LANG="${GLOC%%_*}"; POCKETMZ_LANG="${POCKETMZ_LANG:-ja}"
fi
if [ -z "$POCKETMZ_UI_LANG" ] && [ -f "$RZ/settings.json" ]; then
  SL=$(grep -o '"language": *"[^"]*"' "$RZ/settings.json" 2>/dev/null | head -1 | cut -d'"' -f4)
  case "$SL" in zh|en|ja) POCKETMZ_UI_LANG="$SL" ;; esac
fi
. /etc/profile >/dev/null 2>&1 || true; UI_LANG=$(get_setting system.language 2>/dev/null || true); export POCKETMZ_UI_LANG="${POCKETMZ_UI_LANG:-${UI_LANG:-zh_CN}}" POCKETMZ_LANG
if [ -z "$POCKETMZ_SMOOTH" ]; then
  SM=$(grep -o '"smooth": *[a-z]*' "$G/game/pocketmz.json" 2>/dev/null | head -1 | sed 's/.*: *//')
  if [ -z "$SM" ] && [ -f "$RZ/settings.json" ]; then
    SM=$(grep -o '"smooth": *[a-z]*' "$RZ/settings.json" 2>/dev/null | head -1 | sed 's/.*: *//')
  fi
  case "$SM" in true|1|on) POCKETMZ_SMOOTH=1 ;; false|0|off) POCKETMZ_SMOOTH=0 ;; esac
fi
export POCKETMZ_RENDER_SCALE POCKETMZ_DISPLAY_MODE POCKETMZ_ES_DISPLAY_MODE POCKETMZ_IMG_SCALE POCKETMZ_IMG_CACHE POCKETMZ_WIN_SCALE POCKETMZ_GC POCKETMZ_SE_CACHE POCKETMZ_MAP_CACHE POCKETMZ_KEEP_IMAGES POCKETMZ_PRELOAD_SYSTEM POCKETMZ_TILE_ATLAS POCKETMZ_PRELOAD_FIX POCKETMZ_SMOOTH POCKETMZ_ES_RENDER_SCALE POCKETMZ_ES_SMOOTH POCKETMZ_ES_FPS POCKETMZ_ES_SHOW_FPS POCKETMZ_ES_RUNTIME POCKETMZ_ES_STOP_ES POCKETMZ_ES_AUTOSAVE
export MODE=${MODE:-test}; TMO="timeout 75"; [ "$MODE" = play ] && TMO=""
if [ "$MODE" = play ] && [ -z "$SAVE_DIR" ]; then
  [ "$ENG" = MV ] && export POCKETMZ_WEB="www/" || export POCKETMZ_WEB=""
  export POCKETMZ_SAVE_DIR="${POCKETMZ_SAVE_DIR:-${POCKETMZ_SAVE_BASE:-/storage/roms/savestates/rpgmz}/$ID/save}"
  export POCKETMZ_BACKUP_DIR="${POCKETMZ_BACKUP_DIR:-${POCKETMZ_SAVE_BASE:-/storage/roms/savestates/rpgmz}/$ID/save-backups}"
  export POCKETMZ_CACHE_DIR="${POCKETMZ_CACHE_DIR:-${POCKETMZ_SAVE_BASE:-/storage/roms/savestates/rpgmz}/_cache/$ID}"
  mkdir -p "$POCKETMZ_SAVE_DIR" "$POCKETMZ_BACKUP_DIR" "$POCKETMZ_CACHE_DIR"
elif [ "$MODE" != play ]; then
  export POCKETMZ_SAVE_DIR="" POCKETMZ_BACKUP_DIR="" POCKETMZ_CACHE_DIR="" POCKETMZ_WEB=""
fi
# audio: PMZ_VOLUME master knob (default 1.0), PMZ_AUDIO_DUMP=/opt/beta/shots/x.wav writes the mixed output (float32 WAV), PMZ_AUDIO=off = old silent stub
[ -z "$PMZ_VOLUME" ] && export PMZ_VOLUME=1.0   # tests are audible too (user feedback); lower it explicitly if needed
if [ "${POCKETMZ_HANDHELD_HOTKEYS:-0}" = 1 ] || [ -f "$RZ/.handheld-hotkeys" ]; then
  export POCKETMZ_HANDHELD_HOTKEYS=1
else
  export POCKETMZ_HANDHELD_HOTKEYS=0
fi
HK_PID=""
WD_PID=""
BETA_PID=""
BETA_WD_MARKER="${PMZ_BETA_OOM_FILE:-/tmp/pmz-beta-oom-killed}"
PMZ_SESSION_MOUNTS_FILE="/tmp/pmz-session-mounts-$$"
export PMZ_SESSION_MOUNTS_FILE
rm -f "$PMZ_SESSION_MOUNTS_FILE" 2>/dev/null || true
cleanup_beta_mounts() {
  [ -n "${POCKETMZ_ROOT:-}" ] || return 0
  if [ -f "${PMZ_SESSION_MOUNTS_FILE:-}" ]; then
    _old_ifs="$IFS"
    IFS='
'
    for _m in $(awk '{ a[NR]=$0 } END { for (i=NR; i>=1; i--) print a[i] }' "$PMZ_SESSION_MOUNTS_FILE" 2>/dev/null); do
      [ -n "$_m" ] || continue
      PMZ_MNT_TARGET="$_m" awk 'function u(s,r,i,c,b){b="\134";r="";for(i=1;i<=length(s);i++){c=substr(s,i,4);if(c==b"040"){r=r" ";i+=3}else if(c==b"011"){r=r"\t";i+=3}else if(c==b"012"){r=r"\n";i+=3}else if(c==b"134"){r=r b;i+=3}else r=r substr(s,i,1)}return r} u($2)==ENVIRON["PMZ_MNT_TARGET"]{f=1;exit} END{exit !f}' /proc/mounts 2>/dev/null && { umount "$_m" 2>/dev/null || umount -l "$_m" 2>/dev/null || true; }
    done
    IFS="$_old_ifs"
    rm -f "$PMZ_SESSION_MOUNTS_FILE" 2>/dev/null || true
  fi
  [ -f "$RZ/pocketmz-chroot.sh" ] && bash "$RZ/pocketmz-chroot.sh" umount 2>/dev/null || true
}
PMZ_NO_UNSHARE_MOUNTS=0
_PMZ_BETA_CLEANED=0
cleanup_beta() {
  [ "$_PMZ_BETA_CLEANED" = 0 ] || return 0
  _PMZ_BETA_CLEANED=1
  if [ -n "$BETA_PID" ] && kill -0 "$BETA_PID" 2>/dev/null; then
    kill "$BETA_PID" 2>/dev/null || true
    sleep 0.2
    kill -0 "$BETA_PID" 2>/dev/null && kill -9 "$BETA_PID" 2>/dev/null || true
    wait "$BETA_PID" 2>/dev/null || true
    BETA_PID=""
  fi
  if [ -n "$WD_PID" ]; then
    kill "$WD_PID" 2>/dev/null || true
    wait "$WD_PID" 2>/dev/null || true
    WD_PID=""
  fi
  if [ -n "$HK_PID" ]; then
    kill "$HK_PID" 2>/dev/null || true
    wait "$HK_PID" 2>/dev/null || true
    HK_PID=""
  fi
  [ "$PMZ_NO_UNSHARE_MOUNTS" = 1 ] && cleanup_beta_mounts
  if [ -n "${PMZ_TOP_BL_POWER:-}" ] && [ -w "$PMZ_TOP_BL_POWER" ]; then
    echo 0 > "$PMZ_TOP_BL_POWER" 2>/dev/null || true
  fi
  if [ -n "${PMZ_BOT_BL_POWER:-}" ] && [ -w "$PMZ_BOT_BL_POWER" ]; then
    echo 0 > "$PMZ_BOT_BL_POWER" 2>/dev/null || true
  fi
  if [ "${PMZ_HAD_PANEL_OFF:-0}" = 1 ] && [ -n "${PMZ_BOT_BL:-}" ] && [ -w "$PMZ_BOT_BL/bl_power" ]; then
    echo 4 > "$PMZ_BOT_BL/bl_power" 2>/dev/null || true
    printf '%s\n' "$PMZ_BOT_BL" > /run/banana/panel-off 2>/dev/null || true
  fi
  command -v set_kill >/dev/null 2>&1 && set_kill stop 2>/dev/null || true
  rm -rf /tmp/.process-kill-data "${PMZ_INNER_SCRIPT:-}" "${PMZ_SESSION_MOUNTS_FILE:-}" "/tmp/pmz-xkb.tmp.$$" 2>/dev/null || true
}
trap cleanup_beta EXIT
trap 'cleanup_beta; exit 130' INT
trap 'cleanup_beta; exit 143' TERM

# sh (BusyBox ash or bash). Parse procfs in the watchdog process itself:
# a new awk/sleep executable can stall faulting in squashfs pages under pressure.
wd_read_meminfo() {
  _avail="" _stotal="" _sfree=999999
  while read -r _key _value _rest; do
    case "$_key" in
      MemAvailable:) _avail=$((_value / 1024)) ;;
      SwapTotal:) _stotal=$_value ;;
      SwapFree:) _sfree=$((_value / 1024)) ;;
    esac
  done
}
wd_wait() {
  if [ "$_wd_timer" = 1 ]; then
    read -r -t "$1" _unused <&8 || :
  else
    sleep "$1"
  fi
}
wd_sample() {
  wd_read_meminfo < /proc/meminfo || return 1
  [ -n "$_avail" ] || return 1
  _rss=0 _pswap=0
  while read -r _key _value _rest; do
    case "$_key" in
      VmRSS:) _rss=$((_value / 1024)) ;;
      VmSwap:) _pswap=$((_value / 1024)) ;;
    esac
  done < "/proc/$_wd_pid/status" || return 1
  _reason=ok
  if [ "$_avail" -lt "$_wd_crit" ]; then
    _reason=crit-avail
  elif [ "$_avail" -lt "$_wd_avail" ] && {
    { [ "${_stotal:-0}" -gt 0 ] && [ "$_sfree" -lt "$_wd_swapfree" ]; } ||
    [ "$_pswap" -ge "$_wd_pswap" ] || [ "$_rss" -ge "$_wd_rss" ]
  }; then
    _reason=low-avail+pressure
  fi
}

start_beta_watchdog() {
  _wd_pid="$1"
  _wd_avail="${POCKETMZ_BETA_WD_AVAIL:-150}"
  _wd_swapfree="${POCKETMZ_BETA_WD_SWAPFREE:-180}"
  _wd_rss="${POCKETMZ_BETA_WD_RSS_MB:-460}"
  _wd_pswap="${POCKETMZ_BETA_WD_SWAP_MB:-140}"
  wd_read_meminfo < /proc/meminfo
  if [ -n "${POCKETMZ_BETA_WD_CRIT_MB:-}" ]; then
    _wd_crit="$POCKETMZ_BETA_WD_CRIT_MB"
  elif [ "$_stotal" = 0 ] || [ -f /etc/banana/board ] || [ -d /run/banana ]; then
    _wd_crit=110
  else
    _wd_crit=90
  fi
  _wd_streak="${POCKETMZ_BETA_WD_STREAK:-3}"
  _wd_marker="$BETA_WD_MARKER"
  (
    [ -w /sys/fs/cgroup/unified/cgroup.procs ] && sh -c 'echo "$PPID" > /sys/fs/cgroup/unified/cgroup.procs' 2>/dev/null || true
    [ -w /sys/fs/cgroup/cgroup.procs ] && sh -c 'echo "$PPID" > /sys/fs/cgroup/cgroup.procs' 2>/dev/null || true
    [ -w /proc/self/oom_score_adj ] && echo -500 > /proc/self/oom_score_adj 2>/dev/null || true
    # An unlinked read/write FIFO cannot return EOF. Probe read -t first
    # (dash lacks it); never use the game's stdin as a timer.
    _wd_timer=0
    if read -r -t 1 _probe 2>/dev/null <<'WD_PROBE'
ok
WD_PROBE
    then
      _fifo="$PMZ_SESSION_MOUNTS_FILE.wait"
      if mkfifo -m 600 "$_fifo" 2>/dev/null; then
        exec 8<> "$_fifo"
        rm -f "$_fifo"
        _wd_timer=1
      fi
    fi
    _streak=0
    while kill -0 "$_wd_pid" 2>/dev/null; do
      wd_wait 1
      kill -0 "$_wd_pid" 2>/dev/null || break
      wd_sample 2>/dev/null || continue
      if [ "$_reason" != "ok" ] && [ -n "$_reason" ]; then
        _streak=$((_streak + 1))
      else
        _streak=0
      fi
      if [ "$_reason" = crit-avail ] || [ "$_streak" -ge "$_wd_streak" ]; then
        _diag="[beta-watchdog] OOM guard triggered (reason=${_reason}, streak=${_streak}): MemAvailable=${_avail}MB SwapFree=${_sfree}MB VmRSS=${_rss}MB VmSwap=${_pswap}MB pid=${_wd_pid}"
        # The parent checks this marker immediately on child exit. Signal
        # before optional diagnostics, with no external command in between.
        printf '%s\n' "$_diag" > "$_wd_marker"
        kill -TERM "$_wd_pid" 2>/dev/null || true
        _fd_n=0
        for _f in "/proc/$_wd_pid/fd"/*; do
          [ -e "$_f" ] && _fd_n=$((_fd_n + 1))
        done
        _smaps=""
        if [ -r "/proc/$_wd_pid/smaps_rollup" ]; then
          while read -r _key _value _unit; do
            case "$_key" in Rss:|Pss:|Anonymous:) _smaps="$_smaps ${_key%:}=$_value$_unit" ;; esac
          done 2>/dev/null < "/proc/$_wd_pid/smaps_rollup"
        fi
        echo "$_diag fds=$_fd_n smaps=[$_smaps]"
        for _i in 1 2 3; do
          kill -0 "$_wd_pid" 2>/dev/null || break
          wd_wait 1
        done
        if kill -0 "$_wd_pid" 2>/dev/null; then
          echo "[beta-watchdog] pid=${_wd_pid} still alive after SIGTERM, sending SIGKILL"
          kill -KILL "$_wd_pid" 2>/dev/null || true
        fi
        pkill -9 -P "$_wd_pid" 2>/dev/null || true
        break
      fi
    done
  ) &
  WD_PID=$!
}
if [ "$MODE" = play ]; then
  command -v set_kill >/dev/null 2>&1 && set_kill set "-9 MainThread node"
fi
if [ "$MODE" = play ] && [ "${POCKETMZ_HANDHELD_HOTKEYS:-0}" = 1 ] && [ -f "$RZ/pocketmz-hotkeys.py" ]; then
  kill $(pgrep -f pocketmz-hotkeys.py 2>/dev/null) 2>/dev/null || true
  POCKETMZ_TITLE="${POCKETMZ_TITLE:-$ID}" python3 "$RZ/pocketmz-hotkeys.py" >/tmp/pmz-hotkeys.log 2>&1 &
  HK_PID=$!
fi
# Display backend (P4): explicit SDL_VIDEODRIVER wins; else detect Wayland socket -> X11 -> KMS/DRM.
if [ -z "$SDL_VIDEODRIVER" ]; then
  _xr="${XDG_RUNTIME_DIR:-/var/run/0-runtime-dir}"; _wd="${WAYLAND_DISPLAY:-wayland-1}"
  if [ -S "$_xr/$_wd" ]; then SDL_VIDEODRIVER=wayland
  elif [ -n "$DISPLAY" ]; then SDL_VIDEODRIVER=x11
  elif [ -e /dev/dri/card0 ]; then SDL_VIDEODRIVER=kmsdrm
  fi
fi
# Host GPU driver passthrough (P2): POCKETMZ_HOST_GL=auto|1|0 (default auto).
# When the host uses a closed GLES driver (e.g. ROCKNIX libmali: /dev/mali0 or bind-mounted /usr/lib/libEGL.so*),
# bind ONLY the host GL/vendor .so files into a private tmpfs at $POCKETMZ_ROOT/tmp/pmz-hostgl so chroot Mesa
# and host libc are never mixed. On panfrost (open-source Mesa), HOST_GL stays 0.
HOST_GL=0
case "${POCKETMZ_HOST_GL:-auto}" in
  1|on|true) HOST_GL=1 ;;
  0|off|false) HOST_GL=0 ;;
  auto)
    if [ -e /dev/mali0 ] || grep -q ' /usr/lib/libEGL\.so' /proc/mounts 2>/dev/null; then HOST_GL=1
    elif { [ -e /mnt/vendor/lib64/libEGL.so.1 ] || [ -e /mnt/vendor/lib/libEGL.so.1 ] || [ -e /usr/lib/libEGL.so.1 ] || [ -e /usr/lib/aarch64-linux-gnu/libEGL.so.1 ] || [ -e /usr/lib/mali/libEGL.so.1 ]; } && [ ! -d /sys/module/panfrost ] && [ ! -d /sys/bus/platform/drivers/panfrost ] && [ ! -d /sys/module/lima ] && [ ! -d /sys/module/etnaviv ]; then HOST_GL=1
    fi ;;
esac
if [ -z "${PMZ_HOST_SDL:-}" ] && [ -n "${SDL_KMSDRM_FIRST:-}" ] && [ "${SDL_VIDEODRIVER:-}" = "kmsdrm" ]; then
  PMZ_HOST_SDL=1
fi
if [ -z "${PMZ_ALSA_HOTPLUG:-}" ] && [ -f /run/banana/asound.conf ]; then
  PMZ_ALSA_HOTPLUG=1
  PMZ_ALSA_STATE_FILE="${PMZ_ALSA_STATE_FILE:-/run/banana/asound.conf}"
  PMZ_ALSA_CONFIG_OUT="${PMZ_ALSA_CONFIG_OUT:-/tmp/pmz-asound-hw.conf}"
fi
PMZ_DUAL_SCREEN="${PMZ_DUAL_SCREEN:-0}"
PMZ_TOP_BL=""
PMZ_BOT_BL=""
PMZ_TOP_BL_POWER="${PMZ_TOP_BL_POWER:-}"
PMZ_BOT_BL_POWER="${PMZ_BOT_BL_POWER:-}"
PMZ_HAD_PANEL_OFF=0
_pmz_find_bl() {
  _dsi_dt="/proc/device-tree/dsi@$1/panel@0/backlight"
  [ -r "$_dsi_dt" ] || return 1
  _phdl=$(od -An -tx1 "$_dsi_dt" 2>/dev/null | tr -d ' \n')
  for _b in /proc/device-tree/backlight*; do
    [ -n "$_phdl" ] && [ "$(od -An -tx1 "$_b/phandle" 2>/dev/null | tr -d ' \n')" = "$_phdl" ] && { printf '%s\n' "/sys/class/backlight/${_b##*/}"; return 0; }
  done
  return 1
}
if [ "${PMZ_BANANA_DUAL:-1}" != 0 ] && [ -d /sys/class/drm/card0-DSI-1 ] && [ -d /sys/class/drm/card0-DSI-2 ] && { [ -f /etc/banana/board ] || [ -d /run/banana ]; }; then
  PMZ_HOST_SDL=1
  SDL_VIDEODRIVER=offscreen
  SDL_BANANA_PANELS=stack
  SDL_BANANA_TOP="${BANANA_TOP:-DSI-2}"
  PMZ_DUAL_SCREEN=1
  _pmz_mode=$(head -n 1 /sys/class/drm/card0-DSI-1/modes 2>/dev/null)
  _pmz_pw="${_pmz_mode%x*}"; _pmz_ph="${_pmz_mode#*x}"
  case "$_pmz_pw" in ''|*[!0-9]*) _pmz_pw=1024 ;; esac
  case "$_pmz_ph" in ''|*[!0-9]*) _pmz_ph=768 ;; esac
  PMZ_WIN_W="${PMZ_WIN_W:-$_pmz_pw}"
  PMZ_WIN_H="${PMZ_WIN_H:-$((_pmz_ph * 2))}"
  if [ -f /run/banana/panel-off ]; then
    read -r PMZ_BOT_BL < /run/banana/panel-off 2>/dev/null || true
    [ -n "$PMZ_BOT_BL" ] && PMZ_HAD_PANEL_OFF=1
  fi
  [ -z "$PMZ_BOT_BL" ] && PMZ_BOT_BL=$(_pmz_find_bl fe060000 2>/dev/null || true)
  PMZ_TOP_BL=$(_pmz_find_bl fe070000 2>/dev/null || true)
  if [ -n "$PMZ_BOT_BL" ] && [ -w "$PMZ_BOT_BL/bl_power" ]; then
    rm -f /run/banana/panel-off 2>/dev/null || true
    echo 0 > "$PMZ_BOT_BL/bl_power" 2>/dev/null || true
    PMZ_BOT_BL_PATH="$PMZ_BOT_BL/bl_power"
    PMZ_BOT_BL_POWER="$PMZ_BOT_BL/bl_power"
  fi
  if [ -n "$PMZ_TOP_BL" ] && [ -w "$PMZ_TOP_BL/bl_power" ]; then
    echo 0 > "$PMZ_TOP_BL/bl_power" 2>/dev/null || true
    PMZ_TOP_BL_POWER="$PMZ_TOP_BL/bl_power"
  fi
fi
if [ "${PMZ_DUAL_SCREEN:-0}" = 1 ] || [ "${SDL_VIDEODRIVER:-}" = offscreen ] || [ -f /etc/banana/board ] || [ -d /run/banana ]; then
  SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS="${SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS:-1}"
  SDL_TOUCH_MOUSE_EVENTS="${SDL_TOUCH_MOUSE_EVENTS:-0}"
  SDL_MOUSE_TOUCH_EVENTS="${SDL_MOUSE_TOUCH_EVENTS:-0}"
fi
export HOST_GL SDL_VIDEODRIVER RZ PMZ_HOST_SDL PMZ_PMZRUN PMZ_SPIKE_MS PMZ_PROF PMZ_ALSA_HOTPLUG PMZ_ALSA_STATE_FILE PMZ_ALSA_CONFIG_OUT SDL_BANANA_PANELS SDL_BANANA_TOP SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS SDL_TOUCH_MOUSE_EVENTS SDL_MOUSE_TOUCH_EVENTS PMZ_DUAL_SCREEN PMZ_WIN_W PMZ_WIN_H PMZ_BOT_BL PMZ_BOT_BL_PATH PMZ_TOP_BL_POWER PMZ_BOT_BL_POWER PMZ_HAD_PANEL_OFF
if [ -z "$PMZ_PMZRUN" ] && [ -f "$B/pmzrun.js" ]; then
  PMZ_PMZRUN="$B/pmzrun.js"
fi
_pmz_eff="builtin ($POCKETMZ_ROOT/opt/beta/pmzrun.js)"
if [ -n "$PMZ_PMZRUN" ] && [ "$PMZ_PMZRUN" != builtin ] && [ -f "$PMZ_PMZRUN" ]; then
  _pmz_eff="$PMZ_PMZRUN (bind)"
fi
echo "pmzrun: $_pmz_eff | PMZ_SPIKE_MS=${PMZ_SPIKE_MS:-0} | PMZ_PROF=${PMZ_PROF:-default}"
[ "$HOST_GL" = 1 ] && echo "host GL passthrough enabled (video=${SDL_VIDEODRIVER:-auto})"
if [ "$HOST_GL" = 1 ] && [ -z "$SDL_VIDEODRIVER" ] && [ "${PMZ_HOST_SDL:-0}" != 1 ]; then
  echo "note: no Wayland/X11/DRM detected; if SDL video init fails on fbdev/Mali, retry with PMZ_HOST_SDL=1"
fi
if [ -n "${XDG_RUNTIME_DIR:-}" ] && [ ! -e "$POCKETMZ_ROOT$XDG_RUNTIME_DIR" ]; then
  _xrd_real="$(readlink -f "$XDG_RUNTIME_DIR" 2>/dev/null || true)"
  [ -n "$_xrd_real" ] && [ -d "$POCKETMZ_ROOT$_xrd_real" ] && export XDG_RUNTIME_DIR="$_xrd_real"
fi
# Wayland XKB fallback: standalone beta-runtime may omit /usr/share/X11/xkb; cache host XKB under /tmp/pmz-xkb
if [ ! -f "$POCKETMZ_ROOT/usr/share/X11/xkb/rules/evdev" ]; then
  if [ -z "${XKB_CONFIG_ROOT:-}" ] || [ ! -f "$POCKETMZ_ROOT$XKB_CONFIG_ROOT/rules/evdev" ]; then
    for _xkbd in /usr/share/X11/xkb /usr/share/xkb /etc/X11/xkb /usr/local/share/X11/xkb; do
      [ -f "$_xkbd/rules/evdev" ] || continue
      if [ ! -f /tmp/pmz-xkb/rules/evdev ]; then
        _xkbtmp="/tmp/pmz-xkb.tmp.$$"
        rm -rf "$_xkbtmp" 2>/dev/null || true
        if mkdir -p "$_xkbtmp" && cp -a "$_xkbd/." "$_xkbtmp/" 2>/dev/null; then
          rm -rf /tmp/pmz-xkb 2>/dev/null || true
          mv "$_xkbtmp" /tmp/pmz-xkb 2>/dev/null || true
        fi
        rm -rf "$_xkbtmp" 2>/dev/null || true
      fi
      [ -f /tmp/pmz-xkb/rules/evdev ] && export XKB_CONFIG_ROOT=/tmp/pmz-xkb
      break
    done
  fi
fi
# PulseAudio / PipeWire socket fallback: probe XDG_RUNTIME_DIR, original user runtime dir, /run/user/*/pulse/native, /run/pulse/native, /tmp/pulse-socket
if [ -z "${PULSE_SERVER:-}" ]; then
  _pxrd="${XDG_RUNTIME_DIR:-/var/run/0-runtime-dir}"
  for _ps_cand in "$_pxrd/pulse/native" "${PMZ_ORIG_XDG_RUNTIME_DIR:-}/pulse/native" /run/user/*/pulse/native /run/pulse/native /tmp/pulse-socket; do
    if [ -n "$_ps_cand" ] && [ -S "$_ps_cand" ]; then
      export PULSE_SERVER="unix:$_ps_cand"
      break
    fi
  done
fi
# Standalone chroot lacks libudev; use host libudev.so.1 for native evdev when available, else fall back to classic js0
_pmz_has_udev=0
if [ -e "$POCKETMZ_ROOT/usr/lib/aarch64-linux-gnu/libudev.so.1" ] || [ -e "$POCKETMZ_ROOT/lib/aarch64-linux-gnu/libudev.so.1" ]; then
  _pmz_has_udev=1
elif [ "$HOST_GL" = 1 ]; then
  for d in /usr/lib /usr/lib/aarch64-linux-gnu /lib /lib/aarch64-linux-gnu; do
    [ -e "$d/libudev.so.1" ] && { _pmz_has_udev=1; break; }
  done
fi
if [ "$_pmz_has_udev" = 0 ] && [ -z "${SDL_JOYSTICK_DEVICE:-}" ] && [ -e /dev/input/js0 ]; then
  export SDL_JOYSTICK_LINUX_CLASSIC="${SDL_JOYSTICK_LINUX_CLASSIC:-1}"
  export SDL_JOYSTICK_DEVICE=/dev/input/js0
fi
[ -f "$B/pmz-quirks.sh" ] && . "$B/pmz-quirks.sh"
PMZ_INNER_SCRIPT="/tmp/pmz-launch-$$.sh"
cat <<'PMZ_INNER_EOF' > "$PMZ_INNER_SCRIPT"
  record_mount() { [ -n "${PMZ_SESSION_MOUNTS_FILE:-}" ] && printf '%s\n' "$1" >> "$PMZ_SESSION_MOUNTS_FILE"; }
  is_mounted() {
    PMZ_MNT_TARGET="$1" awk '
      function u(s,r,i,c,b){b="\134";r="";for(i=1;i<=length(s);i++){c=substr(s,i,4);if(c==b"040"){r=r" ";i+=3}else if(c==b"011"){r=r"\t";i+=3}else if(c==b"012"){r=r"\n";i+=3}else if(c==b"134"){r=r b;i+=3}else r=r substr(s,i,1)}return r}
      u($2)==ENVIRON["PMZ_MNT_TARGET"]{f=1;exit} END{exit !f}
    ' /proc/mounts 2>/dev/null
  }
  _PMZ_CHROOT_DID_MOUNT=0
  _pmz_ensure_chroot_mount() {
    [ "$_PMZ_CHROOT_DID_MOUNT" = 1 ] && return 0
    bash "$RZ/pocketmz-chroot.sh" mount || exit 1
    _PMZ_CHROOT_DID_MOUNT=1
  }
  mkdir -p "$POCKETMZ_ROOT/opt/beta/shots" 2>/dev/null || true
  if ! is_mounted "$POCKETMZ_ROOT/opt/beta/shots"; then
    mount --bind "$RZ/beta/shots" "$POCKETMZ_ROOT/opt/beta/shots" || exit 1
    record_mount "$POCKETMZ_ROOT/opt/beta/shots"
  fi
  HOSTGL_ENV=""
  if [ "$HOST_GL" = 1 ] || [ "${PMZ_HOST_SDL:-0}" = 1 ]; then
    _pmz_ensure_chroot_mount
    HG="$POCKETMZ_ROOT/tmp/pmz-hostgl"
    mkdir -p "$HG" && mount -t tmpfs -o size=2M tmpfs "$HG" || exit 1
    record_mount "$HG"
    is_elf64() {
      command -v od >/dev/null 2>&1 || return 0
      [ "$(od -An -tx1 -N5 "$1" 2>/dev/null | tr -d " \n")" = "7f454c4602" ]
    }
    if [ "$HOST_GL" = 1 ]; then
      for d in /mnt/vendor/lib64 /mnt/vendor/lib /usr/lib /usr/lib/aarch64-linux-gnu /usr/lib/mali /usr/lib64 /lib /lib/aarch64-linux-gnu; do
        [ -d "$d" ] || continue
        for pat in "libEGL.so*" "libGLESv2.so*" "libGLESv1_CM.so*" "libgbm.so*" "libmali*.so*" "libMali*.so*" "libPVR*.so*" "libIMG*.so*" "libsrv_um*.so*" "libusc*.so*" "libump.so*" "libion.so*" "libudev.so*"; do
          for f in "$d"/$pat; do
            [ -e "$f" ] || [ -L "$f" ] || continue
            bn="${f##*/}"; [ -e "$HG/$bn" ] || [ -L "$HG/$bn" ] && continue
            real="$(readlink -f "$f" 2>/dev/null)"
            [ -f "$real" ] && is_elf64 "$real" || continue
            touch "$HG/$bn" && mount --bind "$real" "$HG/$bn" && { mount -o remount,bind,ro "$HG/$bn" 2>/dev/null; record_mount "$HG/$bn"; }
          done
        done
      done
    fi
    # On fbdev/Mali-only hosts (no Wayland, X11, or DRM), chroot Debian libSDL2 cannot open /dev/fb0 + /dev/mali0;
    # opt-in via PMZ_HOST_SDL=1 to bind host 64-bit libSDL2-2.0.so.0 (pmzrt.node uses classic SDL 2.0.0-2.0.4 symbols).
    if [ "${PMZ_HOST_SDL:-0}" = 1 ] && [ ! -e "$HG/libSDL2-2.0.so.0" ]; then
      for d in /usr/lib /mnt/vendor/lib /usr/lib/aarch64-linux-gnu /lib /lib/aarch64-linux-gnu; do
        [ -e "$d/libSDL2-2.0.so.0" ] || continue
        real="$(readlink -f "$d/libSDL2-2.0.so.0" 2>/dev/null)"
        if [ -f "$real" ] && is_elf64 "$real"; then
          touch "$HG/libSDL2-2.0.so.0" && mount --bind "$real" "$HG/libSDL2-2.0.so.0" && { mount -o remount,bind,ro "$HG/libSDL2-2.0.so.0" 2>/dev/null; record_mount "$HG/libSDL2-2.0.so.0"; }
          break
        fi
      done
    fi
    if [ -f /run/banana/asound.conf ] || [ -f /etc/banana/board ] || [ -d /run/banana ]; then
      for _ba_dir in /usr/lib/alsa-lib /usr/lib/aarch64-linux-gnu/alsa-lib; do
        _ba_so="$_ba_dir/libasound_module_pcm_bluealsa.so"
        [ -e "$_ba_so" ] || continue
        _ba_real="$(readlink -f "$_ba_so" 2>/dev/null)"
        if [ -f "$_ba_real" ] && is_elf64 "$_ba_real"; then
          mkdir -p "$HG/alsa-lib"
          touch "$HG/alsa-lib/libasound_module_pcm_bluealsa.so" && mount --bind "$_ba_real" "$HG/alsa-lib/libasound_module_pcm_bluealsa.so" && { mount -o remount,bind,ro "$HG/alsa-lib/libasound_module_pcm_bluealsa.so" 2>/dev/null; record_mount "$HG/alsa-lib/libasound_module_pcm_bluealsa.so"; }
          ALSA_PLUGIN_DIR=/tmp/pmz-hostgl/alsa-lib
          for _as_dir in /usr/lib /usr/lib/aarch64-linux-gnu /lib /lib/aarch64-linux-gnu; do
            [ -e "$_as_dir/libasound.so.2" ] || continue
            _as_real="$(readlink -f "$_as_dir/libasound.so.2" 2>/dev/null)"
            if [ -f "$_as_real" ] && is_elf64 "$_as_real"; then
              touch "$HG/libasound.so.2" && mount --bind "$_as_real" "$HG/libasound.so.2" && { mount -o remount,bind,ro "$HG/libasound.so.2" 2>/dev/null; record_mount "$HG/libasound.so.2"; }
              break
            fi
          done
          break
        fi
      done
      if [ -f /etc/alsa/conf.d/20-bluealsa.conf ]; then
        touch "$POCKETMZ_ROOT/tmp/pmz-bluealsa.conf" && mount --bind /etc/alsa/conf.d/20-bluealsa.conf "$POCKETMZ_ROOT/tmp/pmz-bluealsa.conf" && { mount -o remount,bind,ro "$POCKETMZ_ROOT/tmp/pmz-bluealsa.conf" 2>/dev/null; record_mount "$POCKETMZ_ROOT/tmp/pmz-bluealsa.conf"; }
      fi
    fi
    [ -e "$HG/libEGL.so.1" ] && [ -z "$SDL_VIDEO_EGL_DRIVER" ] && SDL_VIDEO_EGL_DRIVER=/tmp/pmz-hostgl/libEGL.so.1
    [ -e "$HG/libGLESv2.so.2" ] && [ -z "$SDL_VIDEO_GL_DRIVER" ] && SDL_VIDEO_GL_DRIVER=/tmp/pmz-hostgl/libGLESv2.so.2
    for _stub in libpthread.so.0 libdl.so.2 librt.so.1; do
      [ -e "$POCKETMZ_ROOT/usr/lib/aarch64-linux-gnu/$_stub" ] || [ -e "$POCKETMZ_ROOT/lib/$_stub" ] || [ -e "$HG/$_stub" ] && continue
      for d in /lib /usr/lib /lib/aarch64-linux-gnu /usr/lib/aarch64-linux-gnu; do
        [ -e "$d/$_stub" ] || continue
        real="$(readlink -f "$d/$_stub" 2>/dev/null)"
        [ -f "$real" ] && is_elf64 "$real" || continue
        _sz=$(wc -c < "$real" 2>/dev/null || echo 999999)
        [ "${_sz:-999999}" -lt 32768 ] 2>/dev/null || continue
        cp -f "$real" "$HG/$_stub" && chmod 755 "$HG/$_stub" 2>/dev/null
        break
      done
    done
    HOSTGL_ENV="LD_LIBRARY_PATH=/tmp/pmz-hostgl"
    echo "hostgl libs: $(ls "$HG" 2>/dev/null | paste -sd " " -)"
  fi
  if [ -d "$RZ/patches" ]; then
    _pmz_ensure_chroot_mount
    mkdir -p "$POCKETMZ_ROOT/tmp/pmz-patches" && mount --bind "$RZ/patches" "$POCKETMZ_ROOT/tmp/pmz-patches" && { mount -o remount,bind,ro "$POCKETMZ_ROOT/tmp/pmz-patches" 2>/dev/null; record_mount "$POCKETMZ_ROOT/tmp/pmz-patches"; }
    PMZ_PATCHES_DIR=/tmp/pmz-patches
  fi
  _pmz_bind_ro() {
    [ -f "$1" ] && [ -f "$2" ] || return 0
    if cmp -s "$1" "$2" 2>/dev/null; then return 0; fi
    _pmz_ensure_chroot_mount
    mount --bind "$1" "$2" && { mount -o remount,bind,ro "$2" 2>/dev/null; record_mount "$2"; }
  }
  if [ "${PMZ_PMZRUN:-}" != builtin ]; then
    [ -n "$PMZ_PMZRUN" ] && [ -f "$PMZ_PMZRUN" ] && _pmz_bind_ro "$PMZ_PMZRUN" "$POCKETMZ_ROOT/opt/beta/pmzrun.js"
    _pmz_bind_ro "$RZ/beta/overlay.js" "$POCKETMZ_ROOT/opt/beta/overlay.js"
    for _ov_file in "$RZ/beta/pmzrt"/*.js; do
      [ -f "$_ov_file" ] || continue
      _pmz_bind_ro "$_ov_file" "$POCKETMZ_ROOT/opt/beta/pmzrt/${_ov_file##*/}"
    done
  fi
  _pmz_bind_ro "$RZ/beta/pmzrt/pmzrt.node" "$POCKETMZ_ROOT/opt/beta/pmzrt/pmzrt.node"
  [ -z "${ALSA_CONFIG_PATH:-}" ] && [ -f /tmp/pmz-asound-hw.conf ] && ALSA_CONFIG_PATH=/tmp/pmz-asound-hw.conf
  _swap_kb=""
  while read -r _key _value _rest; do
    if [ "$_key" = SwapTotal: ]; then _swap_kb=$_value; break; fi
  done < /proc/meminfo
  if [ -f /etc/banana/board ] || [ -d /run/banana ] || [ "$_swap_kb" = 0 ]; then
    export MALLOC_ARENA_MAX="${MALLOC_ARENA_MAX:-2}" MALLOC_MMAP_THRESHOLD_="${MALLOC_MMAP_THRESHOLD_:-131072}" MALLOC_TRIM_THRESHOLD_="${MALLOC_TRIM_THRESHOLD_:-131072}"
  fi
  PMZ_CHROOT_MOUNTED="$_PMZ_CHROOT_DID_MOUNT" exec bash "$RZ/pocketmz-chroot.sh" run /usr/bin/env ${HOSTGL_ENV:+"$HOSTGL_ENV"} ${MALLOC_ARENA_MAX:+MALLOC_ARENA_MAX="$MALLOC_ARENA_MAX"} ${MALLOC_MMAP_THRESHOLD_:+MALLOC_MMAP_THRESHOLD_="$MALLOC_MMAP_THRESHOLD_"} ${MALLOC_TRIM_THRESHOLD_:+MALLOC_TRIM_THRESHOLD_="$MALLOC_TRIM_THRESHOLD_"} ${WAYLAND_DISPLAY:+WAYLAND_DISPLAY="$WAYLAND_DISPLAY"} ${XDG_RUNTIME_DIR:+XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR"} ${XKB_CONFIG_ROOT:+XKB_CONFIG_ROOT="$XKB_CONFIG_ROOT"} ${PULSE_SERVER:+PULSE_SERVER="$PULSE_SERVER"} ${ALSA_CONFIG_PATH:+ALSA_CONFIG_PATH="$ALSA_CONFIG_PATH"} ${ALSA_PLUGIN_DIR:+ALSA_PLUGIN_DIR="$ALSA_PLUGIN_DIR"} ${PMZ_ALSA_HOTPLUG:+PMZ_ALSA_HOTPLUG="$PMZ_ALSA_HOTPLUG"} ${PMZ_ALSA_STATE_FILE:+PMZ_ALSA_STATE_FILE="$PMZ_ALSA_STATE_FILE"} ${PMZ_ALSA_CONFIG_OUT:+PMZ_ALSA_CONFIG_OUT="$PMZ_ALSA_CONFIG_OUT"} ${SDL_JOYSTICK_LINUX_CLASSIC:+SDL_JOYSTICK_LINUX_CLASSIC="$SDL_JOYSTICK_LINUX_CLASSIC"} ${SDL_JOYSTICK_DEVICE:+SDL_JOYSTICK_DEVICE="$SDL_JOYSTICK_DEVICE"} ${SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS:+SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS="$SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS"} ${SDL_TOUCH_MOUSE_EVENTS:+SDL_TOUCH_MOUSE_EVENTS="$SDL_TOUCH_MOUSE_EVENTS"} ${SDL_MOUSE_TOUCH_EVENTS:+SDL_MOUSE_TOUCH_EVENTS="$SDL_MOUSE_TOUCH_EVENTS"} ${SDL_GAMECONTROLLERCONFIG:+SDL_GAMECONTROLLERCONFIG="$SDL_GAMECONTROLLERCONFIG"} ${SDL_VIDEODRIVER:+SDL_VIDEODRIVER="$SDL_VIDEODRIVER"} ${SDL_BANANA_PANELS:+SDL_BANANA_PANELS="$SDL_BANANA_PANELS"} ${SDL_BANANA_TOP:+SDL_BANANA_TOP="$SDL_BANANA_TOP"} ${PMZ_DUAL_SCREEN:+PMZ_DUAL_SCREEN="$PMZ_DUAL_SCREEN"} ${PMZ_WIN_W:+PMZ_WIN_W="$PMZ_WIN_W"} ${PMZ_WIN_H:+PMZ_WIN_H="$PMZ_WIN_H"} ${PMZ_BOT_BL_PATH:+PMZ_BOT_BL_PATH="$PMZ_BOT_BL_PATH"} ${PMZ_TOP_BL_POWER:+PMZ_TOP_BL_POWER="$PMZ_TOP_BL_POWER"} ${PMZ_BOT_BL_POWER:+PMZ_BOT_BL_POWER="$PMZ_BOT_BL_POWER"} ${SDL_KMSDRM_FIRST:+SDL_KMSDRM_FIRST="$SDL_KMSDRM_FIRST"} ${SDL_KMSDRM_REQUIRE_DRM_MASTER:+SDL_KMSDRM_REQUIRE_DRM_MASTER="$SDL_KMSDRM_REQUIRE_DRM_MASTER"} ${SDL_VIDEO_FULLSCREEN_DISPLAY:+SDL_VIDEO_FULLSCREEN_DISPLAY="$SDL_VIDEO_FULLSCREEN_DISPLAY"} ${SDL_VIDEO_KMSDRM_CRTCID:+SDL_VIDEO_KMSDRM_CRTCID="$SDL_VIDEO_KMSDRM_CRTCID"} ${SDL_VIDEO_EGL_DRIVER:+SDL_VIDEO_EGL_DRIVER="$SDL_VIDEO_EGL_DRIVER"} ${SDL_VIDEO_GL_DRIVER:+SDL_VIDEO_GL_DRIVER="$SDL_VIDEO_GL_DRIVER"} ${GCDB:+SDL_GAMECONTROLLERCONFIG_FILE="$GCDB"} ${PMZ_PATCHES_DIR:+PMZ_PATCHES_DIR="$PMZ_PATCHES_DIR"} PMZ_GAMESRC="$PMZ_GAMESRC" PMZ_GLES="$PMZ_GLES" PMZ_GPU_WORKAROUNDS="$PMZ_GPU_WORKAROUNDS" mesa_glthread="${mesa_glthread:-false}" ${PAN_MESA_DEBUG:+PAN_MESA_DEBUG="$PAN_MESA_DEBUG"} MODE="$MODE" OUT="$OUTV" SAVE_DIR="$SAVE_DIR" SAVETEST="$SAVETEST" INPUTTEST="$INPUTTEST" PMZ_PLAYSELFTEST="$PMZ_PLAYSELFTEST" PMZ_VOLUME="$PMZ_VOLUME" PMZ_AUDIO="$PMZ_AUDIO" PMZ_AUDIO_DUMP="$PMZ_AUDIO_DUMP" PMZ_AUDIO_RATE="$PMZ_AUDIO_RATE" PMZ_AUDIO_BUF="$PMZ_AUDIO_BUF" AUDIOTEST="$AUDIOTEST" ${SDL_AUDIODRIVER:+SDL_AUDIODRIVER="$SDL_AUDIODRIVER"} PMZ_INPUTLOG="$PMZ_INPUTLOG" PMZ_GPTK=/tmp/pmz-gptk PMZ_USER_GPTK=/game/pocketmz.gptk PMZ_PATCHES="${PMZ_PATCHES-Handheld,HandheldMV,PluginFixes,Menu}" GAME="$GAME" POCKETMZ_HANDHELD_HOTKEYS="$POCKETMZ_HANDHELD_HOTKEYS" PMZ_NOQUIT="$PMZ_NOQUIT" PMZ_GUARD="$PMZ_GUARD" PMZ_GUARD_FORCE="$PMZ_GUARD_FORCE" PMZ_GUARD_BOOT_SEC="$PMZ_GUARD_BOOT_SEC" PMZ_FAIL_FILE="$PMZ_FAIL_FILE" PMZ_COMPAT_FILE="$PMZ_COMPAT_FILE" PMZ_PROBE_FILE="$PMZ_PROBE_FILE" PMZ_GLOBAL_REQUIRE="$PMZ_GLOBAL_REQUIRE" PMZ_EFFECT_ADD="$PMZ_EFFECT_ADD" PMZ_EFFEKSEER="$PMZ_EFFEKSEER" PMZ_BATTLE="$PMZ_BATTLE" PMZ_FREEZE="$PMZ_FREEZE" PMZ_TEXTPROF="$PMZ_TEXTPROF" PMZ_MTEST="$PMZ_MTEST" PMZ_PROFLOG="$PMZ_PROFLOG" PMZ_BATTLE_REAL="$PMZ_BATTLE_REAL" PMZ_BATTLE_SEC="$PMZ_BATTLE_SEC" PMZ_TROOP="$PMZ_TROOP" PMZ_ANIM="$PMZ_ANIM" PMZ_BATTLE_SHOT="$PMZ_BATTLE_SHOT" POCKETMZ_UI_LANG="$POCKETMZ_UI_LANG" POCKETMZ_LANG="$POCKETMZ_LANG" POCKETMZ_SMOOTH="$POCKETMZ_SMOOTH" POCKETMZ_RT_NOW="$POCKETMZ_RT_NOW" POCKETMZ_RT_GLOBAL="$POCKETMZ_RT_GLOBAL" POCKETMZ_BETA_INST="$POCKETMZ_BETA_INST" POCKETMZ_RENDER_SCALE="$POCKETMZ_RENDER_SCALE" POCKETMZ_DISPLAY_MODE="$POCKETMZ_DISPLAY_MODE" POCKETMZ_ES_DISPLAY_MODE="$POCKETMZ_ES_DISPLAY_MODE" POCKETMZ_ES_RENDER_SCALE="$POCKETMZ_ES_RENDER_SCALE" POCKETMZ_ES_SMOOTH="$POCKETMZ_ES_SMOOTH" POCKETMZ_ES_FPS="$POCKETMZ_ES_FPS" POCKETMZ_ES_SHOW_FPS="$POCKETMZ_ES_SHOW_FPS" POCKETMZ_ES_RUNTIME="$POCKETMZ_ES_RUNTIME" POCKETMZ_ES_STOP_ES="$POCKETMZ_ES_STOP_ES" POCKETMZ_ES_AUTOSAVE="$POCKETMZ_ES_AUTOSAVE" POCKETMZ_IMG_SCALE="$POCKETMZ_IMG_SCALE" POCKETMZ_IMG_CACHE="$POCKETMZ_IMG_CACHE" POCKETMZ_WIN_SCALE="$POCKETMZ_WIN_SCALE" POCKETMZ_GC="$POCKETMZ_GC" POCKETMZ_SE_CACHE="$POCKETMZ_SE_CACHE" POCKETMZ_MAP_CACHE="$POCKETMZ_MAP_CACHE" POCKETMZ_KEEP_IMAGES="$POCKETMZ_KEEP_IMAGES" POCKETMZ_PRELOAD_SYSTEM="$POCKETMZ_PRELOAD_SYSTEM" POCKETMZ_TILE_ATLAS="$POCKETMZ_TILE_ATLAS" POCKETMZ_PRELOAD_FIX="$POCKETMZ_PRELOAD_FIX" POCKETMZ_COMPAT_MODE="$POCKETMZ_COMPAT_MODE" POCKETMZ_MAP_REFRESH_GUARD="$POCKETMZ_MAP_REFRESH_GUARD" POCKETMZ_CLOSED_WIN_SKIP="$POCKETMZ_CLOSED_WIN_SKIP" POCKETMZ_EMPTY_CHAR_SKIP="$POCKETMZ_EMPTY_CHAR_SKIP" POCKETMZ_EMPTY_PIC_SKIP="$POCKETMZ_EMPTY_PIC_SKIP" POCKETMZ_TONEFILTER_FIX="$POCKETMZ_TONEFILTER_FIX" POCKETMZ_SKIPBRANCH_CACHE="$POCKETMZ_SKIPBRANCH_CACHE" POCKETMZ_EVENTS_CACHE="$POCKETMZ_EVENTS_CACHE" POCKETMZ_EVENT_DEP_INDEX="$POCKETMZ_EVENT_DEP_INDEX" POCKETMZ_MZ_VISUAL_THROTTLE="$POCKETMZ_MZ_VISUAL_THROTTLE" POCKETMZ_PCB_PROXY_CACHE="$POCKETMZ_PCB_PROXY_CACHE" POCKETMZ_MAPLIGHT_CACHE="$POCKETMZ_MAPLIGHT_CACHE" POCKETMZ_SOR_MINIMAP_FIX="$POCKETMZ_SOR_MINIMAP_FIX" POCKETMZ_SELFSWITCH_CACHE="$POCKETMZ_SELFSWITCH_CACHE" POCKETMZ_CLAMP_OPT="$POCKETMZ_CLAMP_OPT" POCKETMZ_APNG_FAST="$POCKETMZ_APNG_FAST" POCKETMZ_MOG_PARTYHUD_FIX="$POCKETMZ_MOG_PARTYHUD_FIX" POCKETMZ_BLOOM_OPT="$POCKETMZ_BLOOM_OPT" POCKETMZ_ALPHAFILTER_SKIP="$POCKETMZ_ALPHAFILTER_SKIP" POCKETMZ_WLSTENCIL_OFF="$POCKETMZ_WLSTENCIL_OFF" POCKETMZ_WINCLIP_OFF="$POCKETMZ_WINCLIP_OFF" POCKETMZ_BACKCACHE_OFF="$POCKETMZ_BACKCACHE_OFF" PMZ_WLSTENCIL_OFF="$PMZ_WLSTENCIL_OFF" PMZ_WINCLIP_OFF="$PMZ_WINCLIP_OFF" PMZ_BACKCACHE_OFF="$PMZ_BACKCACHE_OFF" PMZ_FBO_INVALIDATE="$PMZ_FBO_INVALIDATE" PMZ_SHADER="$PMZ_SHADER" PMZ_PANGO_LANG="$PMZ_PANGO_LANG" PMZ_MAX_WORKERS="$PMZ_MAX_WORKERS" PMZ_BGRA_UPLOAD="$PMZ_BGRA_UPLOAD" PMZ_DIRTY_UPLOAD="$PMZ_DIRTY_UPLOAD" PMZ_GPU_FX="$PMZ_GPU_FX" PMZ_GPU_BLUR="$PMZ_GPU_BLUR" PMZ_ORPHAN="$PMZ_ORPHAN" PMZ_GL_MEM_WEIGHT="$PMZ_GL_MEM_WEIGHT" PMZ_CS_CACHE_MB="$PMZ_CS_CACHE_MB" PMZ_MEM_SOFT_MB="$PMZ_MEM_SOFT_MB" PMZ_MEM_HARD_MB="$PMZ_MEM_HARD_MB" PMZ_SWAP_HARD_MB="$PMZ_SWAP_HARD_MB" POCKETMZ_DEFAULT_FPS="${POCKETMZ_DEFAULT_FPS:-60}" TOUCH="$POCKETMZ_TOUCH" PMZ_GLDEBUG="$POCKETMZ_GLDEBUG" PMZ_HINT="$PMZ_HINT" PMZ_HINTMETRICS="$PMZ_HINTMETRICS" PMZ_AA="$PMZ_AA" PMZ_PROF="$PMZ_PROF" PMZ_SPIKE_MS="$PMZ_SPIKE_MS" POCKETMZ_BENCH_METRICS="$POCKETMZ_BENCH_METRICS" POCKETMZ_BENCH_AUTOQUIT_MS="$POCKETMZ_BENCH_AUTOQUIT_MS" PMZ_CPUPROF="$PMZ_CPUPROF" PMZ_CPUPROF2="$PMZ_CPUPROF2" PMZ_CPUPROF3="$PMZ_CPUPROF3" PMZ_NOBLUR="$PMZ_NOBLUR" PMZ_TEXT_TOL="$PMZ_TEXT_TOL" SHOT2="${SHOT2:-}" SHOT4="${SHOT4:-/opt/beta/shots/map-beta-play.png}" MAPADV="${MAPADV:-0}" TELEPORT="$TELEPORT" SHOT5="${SHOT5:-/opt/beta/shots/map-beta-walk.png}" SHOT3="${SHOT3:-/opt/beta/shots/map-beta.png}" MAPHOLD="${MAPHOLD:-10000}" SHOT="${SHOT:-/opt/beta/shots/title-beta.png}" HOLD="$POCKETMZ_HOLD" MAXSEC="$POCKETMZ_MAXSEC" /usr/bin/node --max-old-space-size=256 --expose-gc ${PMZ_NODEFLAGS:---maglev} /opt/beta/pmzrun.js
PMZ_INNER_EOF
if command -v unshare >/dev/null 2>&1 && unshare -m sh -c 'mount --make-rprivate /' >/dev/null 2>&1; then
  $TMO unshare -m sh -c 'mount --make-rprivate / || exit 1; exec sh "$1"' _ "$PMZ_INNER_SCRIPT" &
else
  PMZ_NO_UNSHARE_MOUNTS=1
  echo "note: unshare unavailable, running in host mount namespace with reverse umount trap"
  $TMO sh "$PMZ_INNER_SCRIPT" &
fi
BETA_PID=$!
if [ "$MODE" = play ] && [ "${POCKETMZ_BETA_WATCHDOG:-1}" != 0 ] && [ -r /proc/meminfo ]; then
  rm -f "$BETA_WD_MARKER" 2>/dev/null || true
  start_beta_watchdog "$BETA_PID"
fi
wait "$BETA_PID"
RC=$?
exit $RC
