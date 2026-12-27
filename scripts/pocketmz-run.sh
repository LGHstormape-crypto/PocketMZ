#!/bin/bash
# Run an RPG Maker MV/MZ game (β native runtime by default; NW.js arm64 fallback) via PortMaster.
# Usage: pocketmz-run.sh <original game dir> [id]
# The game dir holds index.html (MZ) or package.json + www/index.html (MV). Without an id one is
# derived from the path (DLsite code RJ/VJ######, else folder name + hash), matching pocketmz-library.py.
# The original folder is never written: a thin copy lives in /storage/pocketmz/games/<id>/game
# (saves in /storage/roms/savestates/rpgmz/<id>/save, patches PocketMZ_*.js registered last in js/plugins.js).
#
# POCKETMZ_STOP_ES=0 (default): ES stays running behind the game; the kernel moves it into zram
# (~40-50 MB real) and returning to the menu is instant. POCKETMZ_STOP_ES=1: ES is stopped while
# playing (~50 MB saved, slower return).
# And: pocketmz-run.sh --menu - the PocketMZ game menu (used by pocketmz-menu.sh).
PMZ="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"   # program files (may be read-only)
[ -f "$PMZ/pocketmz-env.sh" ] && . "$PMZ/pocketmz-env.sh"
RZ="${POCKETMZ_DATA:-/storage/pocketmz}"                 # data: games, saves, browser profiles
SRC="${1%/}"; ID="$2"
MENU=""; L=""
[ "$1" = --menu ] && { MENU=1; SRC="$PMZ/launcher"; ID=_menu; }
if [ -z "$MENU" ]; then
  case "$SRC" in
    *.rpgmz)
      [ -f "$SRC" ] || { echo "no launcher $SRC" >&2; exit 1; }
      L="$SRC"
      SRC=$(sed -n 's/^dir=//p' "$L" | head -1 | tr -d '\r'); SRC="${SRC%/}"
      [ -z "$ID" ] && ID=$(sed -n 's/^id=//p' "$L" | head -1 | tr -d '\r')
      [ -d "$SRC" ] || { echo "game folder not found: $SRC (launcher $L)" >&2; exit 1; } ;;
  esac
fi
[ -z "$L" ] && [ -n "$POCKETMZ_LAUNCHER" ] && L="$POCKETMZ_LAUNCHER"
[ -n "$L" ] && export POCKETMZ_LAUNCHER="$L"
sanitize_id() {
  local raw="$1"
  python3 -c 'import hashlib, re, sys
s = sys.argv[1].replace("\r", "").replace("\n", "")
s = re.sub(r"[\\/:*?\"<>|\x00-\x1f\x7f]", "_", s).lstrip(" ").rstrip(" .")
if not s or s in (".", ".."):
    s = "game"
elif len(s.encode("utf-8")) > 180:
    h = hashlib.sha1(s.encode("utf-8")).hexdigest()[:8]
    out, b = [], 0
    for ch in s:
        cb = len(ch.encode("utf-8"))
        if b + cb > 171:
            break
        out.append(ch)
        b += cb
    prefix = "".join(out).rstrip(" .") or "game"
    s = prefix + "_" + h
print(s)' "$raw" 2>/dev/null || {
    local fb
    fb=$(printf '%s' "$raw" | tr '\\/:*?"<>|\t\r\n' '_' | sed 's/^ *//; s/[ .]*$//')
    [ -n "$fb" ] && [ "$fb" != "." ] && [ "$fb" != ".." ] || fb="game"
    printf '%s\n' "$fb"
  }
}
game_id() {
  local p="${1%/}" base parent_p parent
  [ -z "$p" ] && p="/"
  base="${p##*/}"
  case "$base" in
    [Ww][Ww][Ww]|[Gg][Aa][Mm][Ee])
      parent_p="${p%/*}"
      [ "$parent_p" = "$p" ] && parent_p=""
      parent="${parent_p##*/}"
      [ -n "$parent" ] && [ "$parent" != "/" ] && [ "$parent" != "." ] && base="$parent" ;;
  esac
  sanitize_id "$base"
}
if [ -z "$ID" ]; then
  ID=$(game_id "$SRC")
elif [ "$MENU" != 1 ]; then
  ID=$(sanitize_id "$ID")
fi
WEB=""; [ ! -f "$SRC/index.html" ] && [ -f "$SRC/www/index.html" ] && WEB="www/"
LOG="$RZ/games/$ID/run.log"
. /etc/profile >/dev/null 2>&1
[ -f /etc/profile.d/099-freqfunctions ] && . /etc/profile.d/099-freqfunctions >/dev/null 2>&1
# per-game settings: games/<id>/env (shell variables, e.g. POCKETMZ_MEM_MAX=700, POCKETMZ_EXTRA_ARGS=...),
# games/<id>/pocketmz.gptk (button mapping instead of the default pocketmz.gptk)
# exported (set -a): pocketmz-chroot.sh passes every exported POCKETMZ_* variable into the game
[ -f "$RZ/games/$ID/env" ] && { set -a; . "$RZ/games/$ID/env"; set +a; }
# settings written with the old prefix (before the PocketMZ name) still count
for v in STOP_ES MEM_MAX MEM_HIGH SWAP_MAX SWAPPINESS EXTRA_ARGS JS_FLAGS RENDER_SCALE IMG_SCALE SUBSET_FONTS; do
  eval "[ -z \"\$POCKETMZ_$v\" ] && [ -n \"\$RPGMZ_$v\" ] && POCKETMZ_$v=\"\$RPGMZ_$v\""
done
# global defaults from the PocketMZ settings ($RZ/settings.json, written by pocketmz-launcher.py);
# per-game pocketmz.json wins over settings.json.
GSET="$RZ/settings.json"
gset() { [ -f "$GSET" ] && grep -o "\"$1\": *[^,}]*" "$GSET" | head -1 | sed 's/.*: *//; s/"//g; s/ //g' | tr -d '\r'; }
if [ -z "$POCKETMZ_STOP_ES" ] && [ -f "$RZ/games/$ID/game/pocketmz.json" ]; then
  case "$(grep -o '"stopES": *[a-z]*' "$RZ/games/$ID/game/pocketmz.json" | head -1 | sed 's/.*: *//' | tr -d '\r')" in
    true) POCKETMZ_STOP_ES=1 ;; false) POCKETMZ_STOP_ES=0 ;;
  esac
fi
[ -z "$POCKETMZ_STOP_ES" ] && [ "$(gset stopES)" = true ] && POCKETMZ_STOP_ES=1
if [ -z "$POCKETMZ_RENDER_SCALE" ]; then
  _grs=$(gset renderScale)
  case "$_grs" in
    off|native) POCKETMZ_RENDER_SCALE=native ;;
    screen|0.75|auto) POCKETMZ_RENDER_SCALE="$_grs" ;;
  esac
elif [ "$POCKETMZ_RENDER_SCALE" = off ]; then
  POCKETMZ_RENDER_SCALE=native
fi
if [ -z "$POCKETMZ_DISPLAY_MODE" ]; then
  _gdm=$(gset displayMode)
  case "$_gdm" in fit|cover|integer) POCKETMZ_DISPLAY_MODE="$_gdm" ;; esac
fi
_gfps=$(gset defaultFps)
[ -z "$POCKETMZ_DEFAULT_FPS" ] && [ -n "$_gfps" ] && export POCKETMZ_DEFAULT_FPS="$_gfps"
GPTK_MAP="$PMZ/pocketmz.gptk"
for g in pocketmz.gptk rpgmz.gptk; do [ -f "$RZ/games/$ID/$g" ] && { GPTK_MAP="$RZ/games/$ID/$g"; break; }; done
if [ -z "$MENU" ] && { [ "${POCKETMZ_HANDHELD_HOTKEYS:-0}" = 1 ] || [ -f "$RZ/.handheld-hotkeys" ]; }; then
  export POCKETMZ_HANDHELD_HOTKEYS=1
else
  export POCKETMZ_HANDHELD_HOTKEYS=0
fi
[ -f "$RZ/stop-es" ] && POCKETMZ_STOP_ES=1   # dev hook: stop ES (A/B tests through the ES launch API)
[ -n "$MENU" ] && POCKETMZ_STOP_ES=0          # the menu loop waits for each run

# Smooth (bilinear filtering): ES explicit override > game pocketmz.json > PocketMZ settings.json
if [ -z "$MENU" ] && [ -z "$POCKETMZ_SMOOTH" ]; then
  SM=$(grep -o '"smooth": *[a-z]*' "$RZ/games/$ID/game/pocketmz.json" 2>/dev/null | head -1 | sed 's/.*: *//')
  [ -z "$SM" ] && SM=$(gset smooth)
  case "$SM" in
    true|1|on) export POCKETMZ_SMOOTH=1 ;;
    false|0|off) export POCKETMZ_SMOOTH=0 ;;
  esac
fi

if [ -z "$MENU" ] && [ -z "$POCKETMZ_COMPAT_MODE" ] && [ -f "$RZ/games/$ID/game/pocketmz.json" ]; then
  CM=$(grep -o '"compatMode": *[a-z]*' "$RZ/games/$ID/game/pocketmz.json" 2>/dev/null | head -1 | sed 's/.*: *//')
  [ "$CM" = true ] && POCKETMZ_COMPAT_MODE=1
fi
if [ "${POCKETMZ_COMPAT_MODE:-0}" = 1 ]; then
  export POCKETMZ_COMPAT_MODE=1
  for _ck in MAP_REFRESH_GUARD CLOSED_WIN_SKIP EMPTY_CHAR_SKIP EMPTY_PIC_SKIP TONEFILTER_FIX WIN_SCALE TILE_ATLAS SKIPBRANCH_CACHE; do
    eval "[ -z \"\$POCKETMZ_$_ck\" ] && export POCKETMZ_$_ck=off"
  done
fi

if [ -z "$MENU" ] && [ -z "$PMZ_SHADER" ] && [ -f "$RZ/games/$ID/game/pocketmz.json" ]; then
  SH=$(grep -o '"shader": *"[^"]*"' "$RZ/games/$ID/game/pocketmz.json" 2>/dev/null | head -1 | sed 's/.*: *"\([^"]*\)"/\1/')
  case "$SH" in off|sharp|lcd|crt|cas) export PMZ_SHADER="$SH" ;; esac
fi

if [ "${POCKETMZ_STOP_ES:-0}" = 1 ] && [ -z "$POCKETMZ_DETACHED" ] && systemctl is-active essway | grep -qE "^(active|activating|reloading)$"; then
  # Leave ES's process tree (stopping ES would kill it), run as unit pocketmz-<pid>.
  systemctl reset-failed "pocketmz-$$" 2>/dev/null
  systemd-run --unit="pocketmz-$$" --collect --quiet \
    -E POCKETMZ_DETACHED=1 -E HOME="${HOME:-/storage}" -E LANG="${LANG:-C.UTF-8}" \
    -E XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/var/run/0-runtime-dir}" -E WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-1}" \
    -E SWAYSOCK="${SWAYSOCK:-/var/run/0-runtime-dir/sway-ipc.0.sock}" \
    -E POCKETMZ_LAUNCHER="$POCKETMZ_LAUNCHER" -E POCKETMZ_STOP_ES="$POCKETMZ_STOP_ES" \
    -E POCKETMZ_HANDHELD_HOTKEYS="$POCKETMZ_HANDHELD_HOTKEYS" \
    -E SDL_GAMECONTROLLERCONFIG="${SDL_GAMECONTROLLERCONFIG:-}" -E SDL_GAMECONTROLLERCONFIG_FILE="${SDL_GAMECONTROLLERCONFIG_FILE:-}" \
    -E POCKETMZ_EXTRA_ARGS="$POCKETMZ_EXTRA_ARGS" -E POCKETMZ_MEM_MAX="$POCKETMZ_MEM_MAX" -E POCKETMZ_SWAP_MAX="$POCKETMZ_SWAP_MAX" \
    /bin/bash "$0" "$SRC" "$ID" && exit 0
  echo "systemd-run failed, running inside ES" >&2
fi

if [ -f /storage/.config/emulationstation/es_input.cfg ] || [ -f /usr/config/emulationstation/es_input.cfg ] || [ -f /userdata/system/configs/emulationstation/es_input.cfg ]; then
  GCDB=$(python3 "$PMZ/pocketmz-pad.py" 2>/dev/null || true)
  [ -n "$GCDB" ] && [ -f "$GCDB" ] && export SDL_GAMECONTROLLERCONFIG_FILE="$GCDB"
elif [ -z "${SDL_GAMECONTROLLERCONFIG:-}" ] && { [ -z "${SDL_GAMECONTROLLERCONFIG_FILE:-}" ] || [ ! -f "$SDL_GAMECONTROLLERCONFIG_FILE" ]; }; then
  GCDB=$(python3 "$PMZ/pocketmz-pad.py" 2>/dev/null || true)
  [ -n "$GCDB" ] && [ -f "$GCDB" ] && export SDL_GAMECONTROLLERCONFIG_FILE="$GCDB"
fi
GPTOKEYB=$(command -v gptokeyb 2>/dev/null || true)
for _gp_cand in "${controlfolder:+$controlfolder/gptokeyb}" /storage/roms/ports/PortMaster/gptokeyb /roms/ports/PortMaster/gptokeyb /roms2/ports/PortMaster/gptokeyb /userdata/roms/ports/PortMaster/gptokeyb /mnt/mmc/MUOS/PortMaster/gptokeyb /mnt/sdcard/Ports/PortMaster/gptokeyb; do
  [ -z "$GPTOKEYB" ] && [ -n "$_gp_cand" ] && [ -x "$_gp_cand" ] && GPTOKEYB="$_gp_cand" && break
done
if [ "$(id -u 2>/dev/null)" = 0 ]; then
  ESUDO=""
elif [ -z "${ESUDO:-}" ] && command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
  ESUDO="sudo -n"
fi

mkdir -p "$RZ/games/$ID"
exec > "$LOG" 2>&1
echo "start $(date) uptime=$(cut -d' ' -f1 /proc/uptime) src=$SRC"

msg() {
  echo "$1" >&2
  if command -v mako-notify >/dev/null 2>&1; then
    mako-notify "$1" >/dev/null 2>&1 || true
  elif [ -x /usr/bin/sdl2notify ]; then
    /usr/bin/sdl2notify --center "$1" 255 255 255 4 >/dev/null 2>&1 || true
  fi
}

GPU_DRV=$(get_setting gpu.driver 2>/dev/null)

ts() { echo "[$(cut -d' ' -f1 /proc/uptime)] $*"; }

# CPU/GPU/threads/forcepack from ES rpgmz system/per-game setting (default performance when auto); restore afterwards
CPU_GOV_FILE=/sys/devices/system/cpu/cpufreq/policy0/scaling_governor
GPU_GOV_FILE=$(ls -d /sys/class/devfreq/*.gpu 2>/dev/null | head -1)/governor
ORIG_HW_FILE="/tmp/pmz-orig-hw.env"
if [ -r "$ORIG_HW_FILE" ]; then
  . "$ORIG_HW_FILE" 2>/dev/null || true
else
  OLD_CPU_GOV=$(cat "$CPU_GOV_FILE" 2>/dev/null)
  OLD_GPU_GOV=$(cat "$GPU_GOV_FILE" 2>/dev/null)
  OLD_DMC_GOV=$([ -n "${DMC_FREQ:-}" ] && cat "${DMC_FREQ}/governor" 2>/dev/null || true)
  OLD_SWAPPINESS=$(cat /proc/sys/vm/swappiness 2>/dev/null)
  {
    printf "OLD_CPU_GOV='%s'\n" "$(printf '%s' "$OLD_CPU_GOV" | tr -cd 'A-Za-z0-9_-')"
    printf "OLD_GPU_GOV='%s'\n" "$(printf '%s' "$OLD_GPU_GOV" | tr -cd 'A-Za-z0-9_-')"
    printf "OLD_DMC_GOV='%s'\n" "$(printf '%s' "$OLD_DMC_GOV" | tr -cd 'A-Za-z0-9_-')"
    printf "OLD_SWAPPINESS='%s'\n" "$(printf '%s' "$OLD_SWAPPINESS" | tr -cd '0-9')"
  } > "${ORIG_HW_FILE}.tmp.$$" 2>/dev/null && mv -f "${ORIG_HW_FILE}.tmp.$$" "$ORIG_HW_FILE" 2>/dev/null || rm -f "${ORIG_HW_FILE}.tmp.$$" 2>/dev/null
fi
# Reclaim: NW.js drops cold SD code pages unless swappiness is high (applied in NW.js branch below);
# β native runtime keeps V8/shmem in RAM via POCKETMZ_BETA_SWAPPINESS (default 1).
set_swappiness() {
  [ -z "$MENU" ] && [ -w /proc/sys/vm/swappiness ] || return 0
  local target="$1" cur=$(cat /proc/sys/vm/swappiness 2>/dev/null)
  [ -n "$target" ] || return 0
  echo "$target" > /proc/sys/vm/swappiness 2>/dev/null && echo "vm.swappiness: ${cur:-?} -> $target"
}
swap_tune_off() {
  if [ -n "$OLD_SWAPPINESS" ] && [ -w /proc/sys/vm/swappiness ]; then
    echo "$OLD_SWAPPINESS" > /proc/sys/vm/swappiness 2>/dev/null
    OLD_SWAPPINESS=""
  fi
}
HK_PID=""
PLAY_T0=""
PLAY_T1=""
PLAY_DONE=0
pmz_mono_now() {
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import time; print(int(time.monotonic()))' 2>/dev/null && return 0
  fi
  awk '{print int($1)}' /proc/uptime 2>/dev/null || date +%s
}
pmz_play_start() {
  [ -n "$MENU" ] && return 0
  [ -n "$PLAY_T0" ] && return 0
  PLAY_T0="$(pmz_mono_now)"
  PLAY_T1=""
  PLAY_DONE=0
}
pmz_play_finish() {
  [ -n "$MENU" ] && return 0
  [ "$PLAY_DONE" = 1 ] && return 0
  [ -z "$PLAY_T0" ] && return 0
  PLAY_DONE=1
  local t1 dt meta_py meta_json
  t1="${PLAY_T1:-$(pmz_mono_now)}"
  dt=$((t1 - PLAY_T0))
  [ "$dt" -lt 5 ] && return 0
  [ "$dt" -gt 86400 ] && return 0
  meta_py="$PMZ/pocketmz_meta.py"
  [ -f "$meta_py" ] || meta_py="$RZ/pocketmz_meta.py"
  [ -f "$meta_py" ] || return 0
  meta_json="$RZ/launcher/library/library-meta.json"
  if command -v timeout >/dev/null 2>&1; then
    if timeout -k 1 1 true >/dev/null 2>&1; then
      timeout -k 2 3 python3 "$meta_py" record --meta="$meta_json" --id="$ID" --sec="$dt" 2>/dev/null || true
    else
      timeout 3 python3 "$meta_py" record --meta="$meta_json" --id="$ID" --sec="$dt" 2>/dev/null || true
    fi
  else
    python3 "$meta_py" record --meta="$meta_json" --id="$ID" --sec="$dt" 2>/dev/null || true
  fi
}
CLEANED=0
cleanup() {
  [ "$CLEANED" = 1 ] && return 0
  CLEANED=1
  pmz_play_finish
  if [ -n "$HK_PID" ]; then
    kill "$HK_PID" 2>/dev/null || true
    wait "$HK_PID" 2>/dev/null || true
    HK_PID=""
  fi
  $ESUDO kill -9 $(pidof gptokeyb) 2>/dev/null || true
  bash "$PMZ/pocketmz-chroot.sh" umount 2>/dev/null || true
  command -v set_kill >/dev/null 2>&1 && set_kill stop 2>/dev/null || true
  rm -f /tmp/.process-kill-data 2>/dev/null || true
  command -v probe_stop >/dev/null 2>&1 && probe_stop
  swap_tune_off
  if [ -n "$OLD_CPU_GOV" ]; then
    command -v set_cpu_gov >/dev/null && set_cpu_gov "$OLD_CPU_GOV" || echo "$OLD_CPU_GOV" > "$CPU_GOV_FILE" 2>/dev/null
  fi
  [ -n "$OLD_DMC_GOV" ] && [ -n "${DMC_FREQ:-}" ] && echo "$OLD_DMC_GOV" > "${DMC_FREQ}/governor" 2>/dev/null
  [ -n "$OLD_GPU_GOV" ] && echo "$OLD_GPU_GOV" > "$GPU_GOV_FILE" 2>/dev/null
  if command -v onlinethreads >/dev/null; then
    onlinethreads all 1 2>/dev/null || true
  fi
  [ -n "$POCKETMZ_DETACHED" ] && systemctl start essway
  ts "cleanup done"
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

if [ -n "$POCKETMZ_DETACHED" ]; then
  sleep 1                        # let ES finish returning from the port script
  systemctl stop essway && ts "ES stopped"
fi
if command -v onlinethreads >/dev/null; then
  onlinethreads all 1 2>/dev/null || true
fi
if command -v performance >/dev/null; then
  performance
else
  echo performance > "$CPU_GOV_FILE" 2>/dev/null
fi
if command -v gpu_performance_level >/dev/null; then
  gpu_performance_level performance
else
  echo performance > "$GPU_GOV_FILE" 2>/dev/null
fi
echo "hw: cpu=performance gpu=performance online=$(cat /sys/devices/system/cpu/online 2>/dev/null)"

export POCKETMZ_SRC="$SRC" POCKETMZ_GAME="$RZ/games/$ID/game" POCKETMZ_RENDER_SCALE="${POCKETMZ_RENDER_SCALE:-auto}" POCKETMZ_DISPLAY_MODE="${POCKETMZ_DISPLAY_MODE:-fit}"
case "$POCKETMZ_ES_DISPLAY_MODE" in fit|cover|integer) export POCKETMZ_DISPLAY_MODE="$POCKETMZ_ES_DISPLAY_MODE" POCKETMZ_ES_DISPLAY_MODE ;; esac
if [ -n "$MENU" ]; then
  # the menu page runs from the data dir (it keeps its state and covers in launcher/library)
  POCKETMZ_GAME="$RZ/launcher"; mkdir -p "$POCKETMZ_GAME/library"
  [ "$PMZ/launcher" -ef "$POCKETMZ_GAME" ] || cp -rf "$PMZ/launcher/"*.* "$POCKETMZ_GAME/"
else
  # Ensure writable game state dir exists; β uses runtime VFS (no thin copy / symlinks needed),
  # while NW.js (α) builds the thin copy on demand below.
  mkdir -p "$POCKETMZ_GAME/${WEB}"
fi
SRCSIG=""
[ -z "$MENU" ] && SRCSIG=$(find "$SRC/${WEB}data" "$SRC/${WEB}js" "$SRC/${WEB}css" "$SRC/${WEB}index.html" "$SRC/package.json" \
  -type f -exec stat -c '%s %Z %n' {} + 2>/dev/null | md5sum | cut -c1-32)
ensure_thin_copy() {
  [ -n "$MENU" ] && return 0
  local pjs="$POCKETMZ_GAME/${WEB}js/plugins.js" sigf="$POCKETMZ_GAME/.pmz-src" dev_now=0 dev_copy=0
  [ -f "$RZ/dev" ] && dev_now=1
  grep -q '"name":"PocketMZ_Debug"' "$pjs" 2>/dev/null && dev_copy=1
  if [ ! -f "$POCKETMZ_GAME/${WEB}index.html" ] || [ "$dev_now" != "$dev_copy" ] || \
     [ "$SRCSIG" != "$(cat "$sigf" 2>/dev/null)" ] || \
     [ -n "$(find "$PMZ/patches" -newer "$pjs" \( -name 'PocketMZ_*.js' -o -name params.json \) 2>/dev/null)" ]; then
    [ -f "$sigf" ] && [ "$SRCSIG" != "$(cat "$sigf")" ] && echo "original game changed: refreshing the copy"
    bash "$PMZ/pocketmz-mkgame.sh" "$SRC" "$POCKETMZ_GAME" || { msg "游戏复制失败"; sleep 5; exit 1; }
    echo "$SRCSIG" > "$sigf"
  fi
}

is_proc_mounted() {
  PMZ_MNT_TARGET="$1" awk 'function u(s,r,i,c,b){b="\134";r="";for(i=1;i<=length(s);i++){c=substr(s,i,4);if(c==b"040"){r=r" ";i+=3}else if(c==b"011"){r=r"\t";i+=3}else if(c==b"012"){r=r"\n";i+=3}else if(c==b"134"){r=r b;i+=3}else r=r substr(s,i,1)}return r} u($2)==ENVIRON["PMZ_MNT_TARGET"]{f=1;exit} END{exit !f}' /proc/mounts 2>/dev/null
}

# Saves & backups live on the game card (/storage/roms/savestates/rpgmz/<id>/) so OS reflashes never lose them.
# Migrate any legacy saves from the thin copy safely, then bind-mount into chroot via POCKETMZ_SAVE_DIR / POCKETMZ_BACKUP_DIR.
if [ -z "$MENU" ]; then
  SAVE_ROOT=""
  for _sb in "${POCKETMZ_SAVE_BASE:-/storage/roms/savestates/rpgmz}" /run/sd2/roms/savestates/rpgmz /data/roms/savestates/rpgmz /storage/roms/savestates/rpgmz /userdata/roms/savestates/rpgmz; do
    [ -n "$_sb" ] || continue
    if [ -d "$_sb/$ID/save" ] && [ -n "$(ls -A "$_sb/$ID/save" 2>/dev/null)" ]; then
      SAVE_ROOT="$_sb/$ID"
      break
    fi
  done
  if [ -z "$SAVE_ROOT" ]; then
    case "$SRC" in
      /run/sd2/*) SAVE_ROOT="/run/sd2/roms/savestates/rpgmz/$ID" ;;
      /data/*) SAVE_ROOT="/data/roms/savestates/rpgmz/$ID" ;;
      /storage/*) SAVE_ROOT="/storage/roms/savestates/rpgmz/$ID" ;;
      /userdata/*) SAVE_ROOT="/userdata/roms/savestates/rpgmz/$ID" ;;
      *) SAVE_ROOT="${POCKETMZ_SAVE_BASE:-/storage/roms/savestates/rpgmz}/$ID" ;;
    esac
  fi
  SAVEDIR="$SAVE_ROOT/save"
  BKDIR="$SAVE_ROOT/save-backups"
  _pmz_save_writable=0
  if mkdir -p "$SAVEDIR" "$BKDIR" 2>/dev/null; then
    if command -v pmz_can_write >/dev/null 2>&1; then
      pmz_can_write "$SAVEDIR" && _pmz_save_writable=1
    else
      _sw="$SAVEDIR/.pmz_w_$$"
      (: > "$_sw") 2>/dev/null && { rm -f "$_sw" 2>/dev/null; _pmz_save_writable=1; }
      rm -f "$_sw" 2>/dev/null || true
    fi
  fi
  if [ "$_pmz_save_writable" != 1 ]; then
    msg "存档目录不可写（存储卡可能只读或损坏）：$SAVEDIR"
    sleep 4
    exit 1
  fi
  if [ -z "$(ls -A "$SAVEDIR" 2>/dev/null)" ]; then
    _sr_parent="${SAVE_ROOT%/*}"
    for _lsb in /run/sd2/roms/savestates/rpgmz /data/roms/savestates/rpgmz /run/sd2/savestates/rpgmz /data/saves/rpgmz; do
      [ "$_lsb" = "$_sr_parent" ] && continue
      _lsd="$_lsb/$ID/save"
      if [ -d "$_lsd" ] && [ -n "$(ls -A "$_lsd" 2>/dev/null)" ]; then
        for _sf in "$_lsd"/* "$_lsd"/.[!.]*; do
          [ -e "$_sf" ] || continue
          _bn="${_sf##*/}"
          [ -e "$SAVEDIR/$_bn" ] || cp -r "$_sf" "$SAVEDIR/$_bn" 2>/dev/null || true
        done
        echo "copied legacy saves from $_lsd to $SAVEDIR"
        break
      fi
    done
  fi
  OLD_SAVE="$POCKETMZ_GAME/${WEB}save"
  if [ -d "$OLD_SAVE" ] && ! is_proc_mounted "$OLD_SAVE" && [ -n "$(ls -A "$OLD_SAVE" 2>/dev/null)" ]; then
    _has_conflict=0
    for _sf in "$OLD_SAVE"/* "$OLD_SAVE"/.[!.]*; do
      [ -e "$_sf" ] || continue
      _bn="${_sf##*/}"
      if [ -e "$SAVEDIR/$_bn" ]; then
        _has_conflict=1
        break
      fi
    done
    _conflict_bk=""
    [ "$_has_conflict" = 1 ] && _conflict_bk="$BKDIR/$(date +%Y%m%d-%H%M%S)-underlay-conflict"
    for _sf in "$OLD_SAVE"/* "$OLD_SAVE"/.[!.]*; do
      [ -e "$_sf" ] || continue
      _bn="${_sf##*/}"
      if [ -e "$SAVEDIR/$_bn" ]; then
        if mkdir -p "$_conflict_bk" && cp -r "$_sf" "$_conflict_bk/$_bn"; then
          rm -rf "$_sf"
        fi
      else
        if cp -r "$_sf" "$SAVEDIR/$_bn"; then
          rm -rf "$_sf"
        fi
      fi
    done
    echo "migrated legacy saves to $SAVEDIR"
  fi
  OLD_BK="$POCKETMZ_GAME/save-backups"
  if [ -d "$OLD_BK" ] && ! is_proc_mounted "$OLD_BK" && [ -n "$(ls -A "$OLD_BK" 2>/dev/null)" ]; then
    _conflict_bk=""
    for _bf in "$OLD_BK"/* "$OLD_BK"/.[!.]*; do
      [ -e "$_bf" ] || continue
      _bn="${_bf##*/}"
      if [ -e "$BKDIR/$_bn" ]; then
        [ -n "$_conflict_bk" ] || _conflict_bk="$BKDIR/$(date +%Y%m%d-%H%M%S)-underlay-bk-conflict"
        if mkdir -p "$_conflict_bk" && cp -r "$_bf" "$_conflict_bk/$_bn"; then
          rm -rf "$_bf"
        fi
      else
        if cp -r "$_bf" "$BKDIR/$_bn"; then
          rm -rf "$_bf"
        fi
      fi
    done
    echo "migrated legacy save backups to $BKDIR"
  fi
  export POCKETMZ_SAVE_DIR="$SAVEDIR" POCKETMZ_BACKUP_DIR="$BKDIR" POCKETMZ_WEB="$WEB"

  CACHE_BASE="${POCKETMZ_CACHE_BASE:-${POCKETMZ_SAVE_BASE:-/storage/roms/savestates/rpgmz}/_cache}"
  CACHEDIR="$CACHE_BASE/$ID"
  mkdir -p "$CACHEDIR"
  OLD_CACHE="$POCKETMZ_GAME/${WEB}pmz-cache"
  if [ -d "$OLD_CACHE" ] && ! is_proc_mounted "$OLD_CACHE" && [ -n "$(ls -A "$OLD_CACHE" 2>/dev/null)" ]; then
    for _cf in "$OLD_CACHE"/* "$OLD_CACHE"/.[!.]*; do
      [ -e "$_cf" ] || continue
      _cbn="${_cf##*/}"
      if [ -e "$CACHEDIR/$_cbn" ] || cp -r "$_cf" "$CACHEDIR/$_cbn" 2>/dev/null; then
        rm -rf "$_cf" 2>/dev/null || true
      fi
    done
    echo "migrated legacy pmz-cache to $CACHEDIR"
  fi
  export POCKETMZ_CACHE_DIR="$CACHEDIR"
  [ -f "$PMZ/pocketmz-cache-trim.py" ] && python3 "$PMZ/pocketmz-cache-trim.py" "$CACHE_BASE" "${POCKETMZ_CACHE_MAX_MB:-512}" 2>/dev/null || true

  if command -v pmz_detect_storage_vols >/dev/null 2>&1; then
    pmz_detect_storage_vols "$ID" "$SAVEDIR"
  fi
  BKDIR_AUTO="$BKDIR"
  if [ -n "${POCKETMZ_BACKUP_SLOTS:-}" ]; then
    _resolved_bk=$(python3 - "$POCKETMZ_BACKUP_SLOTS" "$POCKETMZ_GAME/pocketmz.json" "$BKDIR" <<'PY' 2>/dev/null || true
import json, os, sys
slots = json.loads(sys.argv[1])
cfg_path, fallback = sys.argv[2], sys.argv[3]
target = "other"
if os.path.isfile(cfg_path):
    try:
        cfg = json.load(open(cfg_path, "r", encoding="utf-8"))
        if isinstance(cfg, dict) and isinstance(cfg.get("backupTarget"), str) and cfg["backupTarget"]:
            target = cfg["backupTarget"]
    except Exception:
        pass
picked = None
if target == "other":
    picked = next((s for s in slots if not s.get("isSameAsSave") and not s.get("readOnly") and s.get("freeMB", 0) >= 50), None)
elif target == "same":
    picked = next((s for s in slots if s.get("isSameAsSave") and not s.get("readOnly") and s.get("freeMB", 0) >= 50), None)
else:
    picked = next((s for s in slots if s.get("id") == target and not s.get("readOnly") and s.get("freeMB", 0) >= 50), None)
if picked is None:
    picked = next((s for s in slots if not s.get("readOnly") and s.get("freeMB", 0) >= 50), None)
if picked and picked.get("hostPath"):
    try:
        os.makedirs(picked["hostPath"], exist_ok=True)
        print(picked["hostPath"])
        sys.exit(0)
    except Exception:
        pass
print(fallback)
PY
)
    [ -n "$_resolved_bk" ] && BKDIR_AUTO="$_resolved_bk"
  fi

  if [ -d "$SAVEDIR" ] && [ -n "$(find "$SAVEDIR" -type f -size +0c ! -name '*.tmp' ! -name '*.pmz.tmp' 2>/dev/null | head -n1)" ]; then
    LASTBK=$(python3 - "$BKDIR_AUTO" <<'PY' 2>/dev/null || true
import os, re, sys
bk = sys.argv[1]
pat = re.compile(r'^\d{8}-\d{6}(?:_\d+)?$')
cands = sorted([d for d in os.listdir(bk) if pat.match(d) and os.path.isdir(os.path.join(bk, d))])
print(os.path.join(bk, cands[-1]) if cands else "")
PY
)
    _pmz_bk_ok=1
    if [ -z "$LASTBK" ] || ! diff -r -x 'snapshot.json' -x '*.pmz.tmp' -x '*.tmp' "$SAVEDIR" "$LASTBK" >/dev/null 2>&1; then
      NEWBK="$BKDIR_AUTO/$(date +%Y%m%d-%H%M%S)"
      if mkdir -p "$NEWBK" && cp -r "$SAVEDIR/." "$NEWBK/"; then
        echo "save backup: $NEWBK"
        python3 - "$NEWBK" <<'PY' 2>/dev/null || true
import json, os, re, sys, time, zlib

d = sys.argv[1]
_B64 = {c: i for i, c in enumerate("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=")}

def lz_b64(s):
    if not s:
        return None
    n, val, pos, idx = len(s), _B64.get(s[0]), 32, 1
    if val is None:
        return None
    dic, enl, ds, nb, res = {0: "", 1: "", 2: ""}, 4, 4, 3, []
    def rb(k):
        nonlocal val, pos, idx
        bits, mp, pw = 0, 1 << k, 1
        while pw != mp:
            rb_v = val & pos
            pos >>= 1
            if pos == 0:
                pos = 32
                if idx < n:
                    val = _B64.get(s[idx])
                    if val is None: return None
                    idx += 1
                elif idx == n:
                    val = 0; idx += 1
                else:
                    return None
            if rb_v > 0: bits |= pw
            pw <<= 1
        return bits
    nxt = rb(2)
    if nxt is None or nxt > 2: return None
    if nxt == 2: return ""
    c = rb(8 if nxt == 0 else 16)
    if c is None: return None
    w = dic[3] = chr(c)
    res.append(w)
    while idx <= n:
        c = rb(nb)
        if c is None: return None
        if c == 0 or c == 1:
            b = rb(8 if c == 0 else 16)
            if b is None: return None
            dic[ds] = chr(b); c = ds; ds += 1; enl -= 1
        elif c == 2:
            return "".join(res)
        if enl == 0: enl = 1 << nb; nb += 1
        ent = dic[c] if c in dic else (w + w[0] if c == ds else None)
        if ent is None: return None
        res.append(ent); dic[ds] = w + ent[0]; ds += 1; enl -= 1; w = ent
        if enl == 0: enl = 1 << nb; nb += 1
    return None

def check_slot_save(path, fn):
    try:
        if os.path.getsize(path) == 0:
            return False
        with open(path, "rb") as sf:
            raw = sf.read().decode("utf-8")
        if fn.lower().endswith(".rmmzsave"):
            dec = zlib.decompress(raw.encode("latin1")).decode("utf-8")
        else:
            dec = lz_b64(raw.strip())
            if not dec:
                return False
        obj = json.loads(dec)
        return isinstance(obj, dict) and {"system", "party", "player"} <= set(obj.keys())
    except Exception:
        return False

slot_re = re.compile(r'^file\d+\.(rmmzsave|rpgsave)$', re.I)
fc, tb, corrupt_files = 0, 0, []
for root, _, files in os.walk(d):
    for fn in sorted(files):
        if fn == "snapshot.json" or fn.endswith((".tmp", ".pmz.tmp")): continue
        p = os.path.join(root, fn)
        fc += 1
        try: tb += os.path.getsize(p)
        except OSError: pass
        if root == d and slot_re.match(fn) and not check_slot_save(p, fn):
            corrupt_files.append(fn)

meta = {"version": 1, "type": "auto", "locked": False, "createdAt": int(time.time() * 1000), "fileCount": fc, "totalBytes": tb}
if corrupt_files:
    meta["corrupt"] = True
    meta["corruptFiles"] = corrupt_files
    print(f"WARN: corrupt save file(s) detected in snapshot {d}: {', '.join(corrupt_files)}")
tmp = os.path.join(d, "snapshot.json.pmz.tmp")
with open(tmp, "w", encoding="utf-8") as f:
    json.dump(meta, f, indent=2)
os.replace(tmp, os.path.join(d, "snapshot.json"))
PY
      else
        rm -rf "$NEWBK" 2>/dev/null || true
        echo "save backup failed (I/O error), skipping rotation"
        _pmz_bk_ok=0
      fi
    fi
    if [ "$_pmz_bk_ok" = 1 ]; then
    python3 - "$BKDIR_AUTO" <<'PY' 2>/dev/null || true
import json, os, re, shutil, sys
bk = sys.argv[1]
pat = re.compile(r'^\d{8}-\d{6}')
groups = {"auto": [], "pre-cheat": [], "before-restore": [], "corrupt": []}
for d in sorted(os.listdir(bk)):
    full = os.path.join(bk, d)
    if not pat.match(d) or not os.path.isdir(full):
        continue
    if d.endswith("-manual"):
        stype, locked = "manual", False
    elif d.endswith("-pre-cheat"):
        stype, locked = "pre-cheat", True
    elif d.endswith("-before-restore"):
        stype, locked = "before-restore", False
    else:
        stype, locked = "auto", False
    is_corrupt = False
    meta_path = os.path.join(full, "snapshot.json")
    if os.path.isfile(meta_path):
        try:
            with open(meta_path, "r", encoding="utf-8") as f:
                meta = json.load(f)
            if isinstance(meta, dict):
                if isinstance(meta.get("type"), str) and meta["type"]:
                    stype = meta["type"]
                if isinstance(meta.get("locked"), bool):
                    locked = meta["locked"]
                is_corrupt = bool(meta.get("corrupt"))
        except Exception:
            pass
    if locked or stype == "manual":
        continue
    if is_corrupt and stype == "auto":
        stype = "corrupt"
    if stype in groups:
        groups[stype].append(full)
limits = {"auto": 5, "pre-cheat": 3, "before-restore": 3, "corrupt": 1}
for stype, items in groups.items():
    lim = limits[stype]
    if len(items) > lim:
        for old in items[:-lim]:
            shutil.rmtree(old, ignore_errors=True)
PY
    fi
  fi
fi

# ---- runtime: auto (default) | beta | nw -------------------------------------------------------------
# "runtime" in the thin copy's pocketmz.json (in-game menu file: F2 menu, item "运行时") wins over the global default in settings.json; POCKETMZ_GAME_RUNTIME (env / games/<id>/env) over both.
# nw = NW.js (α, fallback/unchanged path below). beta = the browser-less runtime (beta/run-pmzrun.sh, MODE=play). auto = beta unless the game has a "β not OK" mark or β is not installed (default).
# Mark: games/<id>/beta-status.json {"ok":false,"reason":..,"beta":<β build>,"game":<game fingerprint (SRCSIG)>,"time":..}; ignored when the β build or the game changed.
# For auto the first launch of a game runs a static scan (pocketmz-betascan.sh: m4a/mp4/webm/gif, movies/, play-movie command, playVideo) and stores the result in the same file (ok:true = scanned, nothing found).
# When β fails (exit 3 = its own boot / COMPAT check, or a crash in the first 45 s) the game is marked and started again on NW.js right here (falls through to the code below); a normal quit ends the script.
# Test hook: POCKETMZ_BETA_FORCE_FAIL=<text> makes β fail on purpose once it reaches the first scene.
pmz_cgroup() {
  # Memory cgroup: when the game outgrows it, only the game is OOM-killed
  # (instead of the whole handheld thrashing in swap). Values in MB, override via env.
  CG=""
  local cg_root=""
  for _cg in /sys/fs/cgroup/unified /sys/fs/cgroup; do
    [ -f "$_cg/cgroup.controllers" ] && { cg_root="$_cg"; break; }
  done
  MEM_MAX="${POCKETMZ_MEM_MAX:-760}" SWAP_MAX="${POCKETMZ_SWAP_MAX:-420}"
  MEM_HIGH="${POCKETMZ_MEM_HIGH:-$MEM_MAX}"   # memory.high below max throttles (slow start)
  if [ -z "$cg_root" ]; then
    echo "cgroup v2 unavailable (kernel $(uname -r)), using /proc/meminfo guard"
    return 0
  fi
  if grep -qw memory "$cg_root/cgroup.subtree_control" 2>/dev/null || \
     echo "+memory" > "$cg_root/cgroup.subtree_control" 2>/dev/null; then
    CG="$cg_root/pocketmz"
    [ -d "$CG" ] && [ -z "$(cat "$CG/cgroup.procs" 2>/dev/null)" ] && rmdir "$CG" 2>/dev/null   # fresh peak/events
    mkdir -p "$CG"
    echo $((MEM_MAX << 20)) > "$CG/memory.max"
    echo $((MEM_HIGH << 20)) > "$CG/memory.high" 2>/dev/null || true
    echo $((SWAP_MAX << 20)) > "$CG/memory.swap.max" 2>/dev/null || true
    echo 1 > "$CG/memory.oom.group" 2>/dev/null || true
    OOM_BEFORE=$(sed -n 's/^oom_kill //p' "$CG/memory.events" 2>/dev/null)
    echo "cgroup $CG high=${MEM_HIGH}M max=${MEM_MAX}M swap=${SWAP_MAX}M (child-only)"
  else
    echo "cgroup v2 memory controller unavailable, using /proc/meminfo guard"
    CG=""
  fi
}
HAS_NW=0
{ [ -f "$PMZ/rootfs.sqfs" ] || [ -d "$RZ/rootfs" ]; } && HAS_NW=1
# BananaOS runs on exFAT (no symlinks for NW.js thin copy) and dual-screen KMSDRM (β-only)
if [ "$HAS_NW" = 1 ] && [ "${POCKETMZ_ALLOW_NW_BANANA:-0}" != 1 ] && { [ -f /etc/banana/board ] || [ -d /run/banana ]; }; then
  echo "BananaOS detected (β-only dual-screen / exFAT): disabling legacy NW.js fallback"
  HAS_NW=0
fi
export POCKETMZ_NW_INST=$HAS_NW

RT=auto
if [ -z "$MENU" ]; then
  RT="${POCKETMZ_GAME_RUNTIME:-$(grep -o '"runtime": *"[a-z]*"' "$POCKETMZ_GAME/pocketmz.json" 2>/dev/null | head -1 | cut -d'"' -f4)}"
  [ -z "$RT" ] && RT=$(gset runtime)
  case "$RT" in nw|beta|auto) ;; *) RT=auto ;; esac
fi
if [ "$HAS_NW" != 1 ] && [ "$RT" = nw ]; then
  echo "NW.js not installed (β-only edition), forcing β"
  RT=beta
fi
BSTAT="$RZ/games/$ID/beta-status.json"
bs_get() { [ -f "$BSTAT" ] && grep -o "\"$1\": *\"[^\"]*\"" "$BSTAT" | head -1 | cut -d'"' -f4; }
bs_write() {   # <true|false> <reason>
  printf '{"ok":%s,"reason":"%s","beta":"%s","game":"%s","time":"%s"}\n' "$1" "$(printf '%s' "$2" | tr -d '"\' | tr '\n\r\t' '   ' | cut -c1-200)" "$BVER" "$SRCSIG" "$(date '+%F %T')" > "$BSTAT.tmp" && mv -f "$BSTAT.tmp" "$BSTAT"
}
# β root: PMZ_ROOTDIR=auto (beta-mount.sh) = the release image beta-runtime.sqfs (read-only overlay on the α image) when installed, else the dev overlay root24 so a development
# handheld keeps working; neither installed -> β is "not installed" below. An explicit PMZ_ROOTDIR in the environment (rt | root24 | root) wins. Only the β branch sets it.
[ "$RT" != nw ] && export PMZ_ROOTDIR="${PMZ_ROOTDIR:-auto}"
if [ "$RT" != nw ]; then
  BVER=$(bash "$RZ/beta/beta-version.sh")
  if [ ! -f "$RZ/beta/run-pmzrun.sh" ] || [ -z "$BVER" ]; then echo "runtime $RT: β not installed, using NW.js"; RT=nw; fi
fi
SET_LANG=$(gset language)
case "$SET_LANG" in
  zh|en|ja) export POCKETMZ_UI_LANG="$SET_LANG" ;;
  *) UI_LANG=$(get_setting system.language 2>/dev/null); export POCKETMZ_UI_LANG="${POCKETMZ_UI_LANG:-${UI_LANG:-${LANG:-zh_CN}}}" ;;
esac

PROBE_PID=""
probe_start() {
  [ -z "$MENU" ] && [ -f "$PMZ/pocketmz-probe.py" ] || return 0
  if [ "$(gset testMode)" = "true" ] || [ -f "$RZ/probe.enabled" ] || [ "${POCKETMZ_TEST_MODE:-0}" = "1" ]; then
    mkdir -p "$RZ/telemetry"
    rm -f /tmp/pmz-engine-probe.jsonl
    export PMZ_PROBE_FILE=/tmp/pmz-engine-probe.jsonl
    _probe_title="${L:-$SRC}"; _probe_title="${_probe_title%/}"; _probe_title="${_probe_title##*/}"; _probe_title="${_probe_title%.rpgmz}"
    python3 "$PMZ/pocketmz-probe.py" --record \
      --out="$RZ/telemetry/$(date +%Y%m%d-%H%M%S)_${ID}_${1}.jsonl" \
      --game="$ID" --title="$_probe_title" --rt="$1" \
      --engine-log=/tmp/pmz-engine-probe.jsonl --interval=5 --watch-pid=$$ \
      > "$RZ/games/$ID/probe.log" 2>&1 &
    PROBE_PID=$!
    echo "telemetry probe started (pid=$PROBE_PID)"
  fi
}
probe_stop() {
  if [ -n "$PROBE_PID" ]; then
    kill -TERM "$PROBE_PID" 2>/dev/null
    wait "$PROBE_PID" 2>/dev/null
    PROBE_PID=""
  fi
  rm -f /tmp/pmz-engine-probe.jsonl
  unset PMZ_PROBE_FILE
}
HK_PID=""
hotkeys_start() {
  [ -z "$MENU" ] && [ "${POCKETMZ_HANDHELD_HOTKEYS:-0}" = 1 ] && [ -f "$PMZ/pocketmz-hotkeys.py" ] || return 0
  kill $(pgrep -f pocketmz-hotkeys.py 2>/dev/null) 2>/dev/null || true
  command -v set_kill >/dev/null 2>&1 && set_kill set "${1:--9 nw}"
  _hk_title="${L:-$SRC}"; _hk_title="${_hk_title%/}"; _hk_title="${_hk_title##*/}"; _hk_title="${_hk_title%.rpgmz}"
  POCKETMZ_TITLE="$_hk_title" python3 "$PMZ/pocketmz-hotkeys.py" >/tmp/pmz-hotkeys.log 2>&1 &
  HK_PID=$!
}
hotkeys_stop() {
  if [ -n "$HK_PID" ]; then
    kill "$HK_PID" 2>/dev/null || true
    wait "$HK_PID" 2>/dev/null || true
    HK_PID=""
    command -v set_kill >/dev/null 2>&1 && set_kill stop 2>/dev/null || true
  fi
}
# facts for the in-game menu's runtime item (the game's root does not see /storage): global default, β installed (image or dev overlay)
case "$(gset runtime)" in nw|beta|auto) export POCKETMZ_RT_GLOBAL="$(gset runtime)" ;; *) export POCKETMZ_RT_GLOBAL=auto ;; esac
if [ -f "$RZ/beta/run-pmzrun.sh" ] && { [ -f "$RZ/beta-runtime.sqfs" ] || [ -d "$RZ/beta/upper24" ]; }; then export POCKETMZ_BETA_INST=1; else export POCKETMZ_BETA_INST=0; fi
if [ "$RT" = auto ]; then
  if [ "$(bs_get beta)" = "$BVER" ] && [ "$(bs_get game)" = "$SRCSIG" ]; then
    if grep -q '"ok": *false' "$BSTAT"; then
      if [ "$HAS_NW" = 1 ]; then echo "runtime auto: β not OK for this game ($(bs_get reason)), using NW.js"; RT=nw; fi
    fi
  else
    _pmz_ms() {
      _d=$(date +%s%N 2>/dev/null)
      case "$_d" in
        ''|*[!0-9]*) awk '{printf "%d\n", $1 * 1000}' /proc/uptime 2>/dev/null || echo $(( $(date +%s) * 1000 )) ;;
        *) echo $((_d / 1000000)) ;;
      esac
    }
    BS_T0=$(_pmz_ms); BS_WHY=$(bash "$PMZ/pocketmz-betascan.sh" "$SRC"); BS_RC=$?
    echo "β scan: rc=$BS_RC $(( $(_pmz_ms) - BS_T0 )) ms ${BS_WHY}"
    if [ $BS_RC -ne 0 ]; then
      bs_write false "scan: $BS_WHY"
      if [ "$HAS_NW" = 1 ]; then RT=nw
      else msg "当前为 β 单核心版，该游戏不兼容 β（$BS_WHY），如需 NW.js 兜底请安装双核心完整版"; sleep 5; exit 1; fi
    else bs_write true "scan ok"; fi
  fi
fi
if [ "$RT" != nw ]; then
  export POCKETMZ_RT_NOW=beta
  echo "runtime: β ($BVER) root: $(bash "$RZ/beta/beta-mount.sh" "$PMZ_ROOTDIR" 2>/dev/null)"
  pmz_cgroup
  # same start-up settings as the NW.js path: render scale from ES or in-game menu file, game locale, locale-independent TZ, 30 fps default (run-pmzrun.sh would use 60)
  if [ -z "$POCKETMZ_ES_RENDER_SCALE" ]; then
    RS=$(grep -o '"renderScale": *"[a-z0-9.]*"' "$POCKETMZ_GAME/pocketmz.json" 2>/dev/null | head -1 | cut -d'"' -f4 | tr -d '\r')
    [ "$RS" = off ] && RS=native
    [ -n "$RS" ] && export POCKETMZ_RENDER_SCALE="$RS"
  fi
  if [ -z "$POCKETMZ_ES_DISPLAY_MODE" ]; then
    DM=$(grep -o '"displayMode": *"[a-z]*"' "$POCKETMZ_GAME/pocketmz.json" 2>/dev/null | head -1 | cut -d'"' -f4 | tr -d '\r')
    case "$DM" in fit|cover|integer) export POCKETMZ_DISPLAY_MODE="$DM" ;; esac
  fi
  GAME_LOCALE=$(grep -o '"locale" *: *"[^"]*"' "$SRC/${WEB}data/System.json" 2>/dev/null | head -1 | sed 's/.*"\([^"]*\)"$/\1/' | tr -cd 'A-Za-z0-9_-')
  [ -z "$GAME_LOCALE" ] && GAME_LOCALE=$(grep -o '"locale" *: *"[^"]*"' "$POCKETMZ_GAME/${WEB}data/System.json" 2>/dev/null | head -1 | sed 's/.*"\([^"]*\)"$/\1/' | tr -cd 'A-Za-z0-9_-')
  GAME_LOCALE="${GAME_LOCALE:-ja_JP}"; export POCKETMZ_LANG="${GAME_LOCALE%%_*}"
  export POCKETMZ_DEFAULT_FPS="${POCKETMZ_DEFAULT_FPS:-30}"
  TZ="${TZ:-$(get_setting system.timezone 2>/dev/null)}"; export TZ="${TZ:-UTC}"
  BFAIL=/tmp/pmz-beta-fail.txt; BETA_WD_MARKER=/tmp/pmz-beta-oom-killed; rm -f "$BFAIL" /tmp/pmz-beta-compat.txt "$BETA_WD_MARKER"
  set_swappiness "${POCKETMZ_BETA_SWAPPINESS:-1}"
  echo 1 > /proc/sys/kernel/print-fatal-signals 2>/dev/null || true
  echo 1 > /proc/sys/debug/exception-trace 2>/dev/null || true
  probe_start beta
  hotkeys_start "MainThread node"
  pmz_play_start
  ts "beta start"; BT0=$SECONDS
  _beta_title="${L:-$SRC}"; _beta_title="${_beta_title%/}"; _beta_title="${_beta_title##*/}"; _beta_title="${_beta_title%.rpgmz}"
  PMZ_CG="$CG" POCKETMZ_TITLE="$_beta_title" MODE=play PMZ_GAME_ID="$ID" PMZ_GUARD=1 PMZ_GUARD_FORCE="$(printf %s "$POCKETMZ_BETA_FORCE_FAIL" | tr -c "A-Za-z0-9._-" _)" \
    PMZ_FAIL_FILE="$BFAIL" PMZ_COMPAT_FILE=/tmp/pmz-beta-compat.txt PMZ_BETA_OOM_FILE="$BETA_WD_MARKER" \
    sh -c '[ -n "$PMZ_CG" ] && echo $$ > "$PMZ_CG/cgroup.procs" 2>/dev/null || true; exec sh "$1"' _ "$RZ/beta/run-pmzrun.sh"
  BRC=$?; BDT=$((SECONDS - BT0)); PLAY_T1="$(pmz_mono_now)"
  ts "beta exit $BRC after ${BDT}s"
  hotkeys_stop
  probe_stop
  if [ -f "$BETA_WD_MARKER" ]; then
    pmz_play_finish
    echo "β stopped by memory watchdog ($(head -c 240 "$BETA_WD_MARKER" 2>/dev/null)) - skipping NW.js fallback"
    rm -f "$BETA_WD_MARKER" "$BFAIL" /tmp/pmz-beta-compat.txt
    if [ -n "$CG" ] && [ -f "$CG/memory.events" ]; then
      echo "cgroup peak: $(cat "$CG/memory.peak" 2>/dev/null) events: $(tr '\n' ' ' < "$CG/memory.events")"
    fi
    msg "内存不足，游戏已退出（已跳过 NW.js 回退）"; sleep 4
    exit 1
  fi
  BWHY=""
  if [ $BRC -eq 3 ]; then BWHY="$(head -c 300 "$BFAIL" 2>/dev/null)"; [ -z "$BWHY" ] && BWHY="exit 3"
  elif [ $BRC -ne 0 ] && [ $BDT -lt 45 ]; then
    case $BRC in 130|137|143) ;; *) BWHY="crash (exit $BRC) ${BDT}s after start" ;; esac   # SIGINT/KILL/TERM = the user's quit combo or the system, not a β failure
  fi
  rm -f "$BFAIL" /tmp/pmz-beta-compat.txt
  if [ -z "$BWHY" ]; then
    pmz_play_finish
    if [ -n "$CG" ] && [ -f "$CG/memory.events" ]; then
      echo "cgroup peak: $(cat "$CG/memory.peak" 2>/dev/null) events: $(tr '\n' ' ' < "$CG/memory.events")"
      [ "$(sed -n 's/^oom_kill //p' "$CG/memory.events")" != "${OOM_BEFORE:-0}" ] && { msg "内存不足，游戏已退出（请把当前情况告诉开发者）"; sleep 4; }
    fi
    exit $BRC
  fi
  echo "β failed: $BWHY - marking the game and starting it on NW.js"
  bs_write false "$BWHY"
  if [ "$HAS_NW" != 1 ]; then
    pmz_play_finish
    msg "当前为 β 单核心版，游戏运行失败：$BWHY（如需 NW.js 兜底请在开源驱动系统安装双核心完整版）"
    sleep 5; exit 1
  fi
  if [ -n "$GPU_DRV" ] && [ "$GPU_DRV" != "panfrost" ]; then
    pmz_play_finish
    msg "β 运行时不兼容这个游戏，且 NW.js 需要 panfrost 驱动"
    sleep 5; exit 1
  fi
  PLAY_T1=""
  msg "β 运行时不兼容这个游戏，改用 NW.js 重新启动"
fi
# ---- NW.js path (α, unchanged) ----
if [ "$HAS_NW" != 1 ]; then
  msg "当前为 β 单核心版，未安装 NW.js 核心"
  sleep 5; exit 1
fi
if [ -n "$GPU_DRV" ] && [ "$GPU_DRV" != "panfrost" ]; then
  msg "NW.js 需要 GPU 驱动 panfrost（可在设置中切换 β 运行时，或 ES 切回 panfrost）"
  sleep 5; exit 1
fi
export POCKETMZ_RT_NOW=nw   # (only read by the in-game menu)
ensure_thin_copy

export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/var/run/0-runtime-dir}" WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-1}"
export SWAYSOCK="${SWAYSOCK:-$XDG_RUNTIME_DIR/sway-ipc.0.sock}"
APPID=$(sed -n 's/^ *"name" *: *"\([^"]*\)".*/\1/p' "$POCKETMZ_GAME/package.json" | head -1)
swaymsg "for_window [app_id=\"${APPID}\"] fullscreen enable" >/dev/null 2>&1
rm -f "$RZ/home/.config/${APPID}/Singleton"*

# -hotkey guide: with the default hotkey (Select) gptokeyb holds Select back and only taps Shift on
# release, so Select+R1 never reached the game. Hotkeys are "hold F2" now (pocketmz-hotkeys.py).
# Button mapping made in the in-game PocketMZ menu (Key mapping page): <thin copy>/pocketmz.gptk.
# It wins over the defaults; when the menu changes or removes it, gptokeyb is restarted with the
# new map (the game keeps running).
USER_GPTK="$POCKETMZ_GAME/pocketmz.gptk"
[ -z "$MENU" ] && [ -f "$USER_GPTK" ] && GPTK_MAP="$USER_GPTK" && echo "button map: $USER_GPTK"
DEFAULT_GPTK="$GPTK_MAP"; [ "$GPTK_MAP" = "$USER_GPTK" ] && DEFAULT_GPTK="$PMZ/pocketmz.gptk"
for g in pocketmz.gptk rpgmz.gptk; do [ -f "$RZ/games/$ID/$g" ] && { DEFAULT_GPTK="$RZ/games/$ID/$g"; break; }; done
[ -n "$GPTOKEYB" ] && $GPTOKEYB "nw" -c "$GPTK_MAP" -hotkey guide &
if [ -z "$MENU" ] && [ -n "$GPTOKEYB" ]; then
  (
    RUN=$$; stamp() { stat -c %Y "$USER_GPTK" 2>/dev/null || echo none; }
    last=$(stamp)
    while kill -0 $RUN 2>/dev/null; do
      sleep 1
      now=$(stamp); [ "$now" = "$last" ] && continue
      last=$now
      map="$DEFAULT_GPTK"; [ -f "$USER_GPTK" ] && map="$USER_GPTK"
      echo "button map changed: restarting gptokeyb with $map"
      $ESUDO kill -9 $(pidof gptokeyb) 2>/dev/null
      pidof nw >/dev/null || break
      $GPTOKEYB "nw" -c "$map" -hotkey guide &
    done
  ) &
fi
# give the window the focus once it exists (started from a script instead of ES, the focus
# would otherwise stay on ES and the game window would sit behind it)
# and make it fullscreen: the for_window rule above does not always catch it (seen with an MV game
# whose window was left tiled next to ES at half width)
( for i in $(seq 1 90); do sleep 1; swaymsg "[app_id=\"${APPID}\"] fullscreen enable, focus" >/dev/null 2>&1 && break; done ) &

pmz_cgroup   # defined above (also used by the β runtime branch)

# Memory watchdog. The cgroup alone does not stop the handheld from thrashing: when RAM + swap run
# out system-wide (ES, sway and the game together) everything stalls in swap long before the
# game reaches its own limit, and the handheld looks frozen. When the kernel reports processes
# stalled on memory ("full" pressure) most of the time for WD_SECS seconds, end the game.
# Runs outside the game's cgroup so it is not throttled with it.
WD_LIMIT="${POCKETMZ_WD_PRESSURE:-50}" WD_SECS="${POCKETMZ_WD_SECS:-15}"
# low-memory trigger: MemAvailable below WD_AVAIL MB and swap nearly used up (system SwapFree
# below WD_SWAPFREE MB, or the game's own swap above WD_GAMESWAP MB) for WD_LOWSECS seconds
WD_AVAIL="${POCKETMZ_WD_AVAIL:-150}" WD_SWAPFREE="${POCKETMZ_WD_SWAPFREE:-150}"
WD_GAMESWAP="${POCKETMZ_WD_GAMESWAP:-$(( SWAP_MAX - 40 ))}" WD_LOWSECS="${POCKETMZ_WD_LOWSECS:-6}"
if [ "$WD_LIMIT" != off ] && [ -r /proc/meminfo ]; then
  HAS_PSI=0; [ -r /proc/pressure/memory ] && HAS_PSI=1
  echo "watchdog started (psi=$HAS_PSI avail=${WD_AVAIL}M swap=${WD_SWAPFREE}M)"
  (
    # outside the game's cgroup, never picked by the OOM killer, scheduled first
    [ -w /sys/fs/cgroup/unified/cgroup.procs ] && echo $BASHPID > /sys/fs/cgroup/unified/cgroup.procs 2>/dev/null
    [ -w /sys/fs/cgroup/cgroup.procs ] && echo $BASHPID > /sys/fs/cgroup/cgroup.procs 2>/dev/null
    echo -1000 > /proc/$BASHPID/oom_score_adj 2>/dev/null
    renice -n -15 -p $BASHPID >/dev/null 2>&1
    n=0; nl=0; RUN=$$
    while kill -0 $RUN 2>/dev/null; do
      sleep 2
      p=0
      [ "$HAS_PSI" = 1 ] && p=$(awk '/^full/ { split($2, a, "="); printf "%d", a[2] }' /proc/pressure/memory 2>/dev/null)
      gs=0
      [ -n "$CG" ] && [ -r "$CG/memory.swap.current" ] && gs=$(( $(cat "$CG/memory.swap.current" 2>/dev/null || echo 0) >> 20 ))
      low=$(awk -v av="$WD_AVAIL" -v sf="$WD_SWAPFREE" -v gs="$gs" -v gmax="$WD_GAMESWAP" \
        '/^MemAvailable/ {a=$2} /^SwapFree/ {s=$2} END {print (a < av*1024 && (s < sf*1024 || gs > gmax)) ? 1 : 0}' /proc/meminfo)
      if [ "$HAS_PSI" = 1 ] && [ "${p:-0}" -ge "$WD_LIMIT" ]; then n=$((n + 2)); else n=0; fi
      if [ "$low" = 1 ]; then nl=$((nl + 2)); else nl=0; fi
      if { [ $n -ge "$WD_SECS" ] || [ $nl -ge "$WD_LOWSECS" ]; } && pidof nw >/dev/null; then
        echo "watchdog: low memory (full avg10=$p% for ${n}s, low for ${nl}s, game swap ${gs}MB) - ending the game"
        grep -E '^(MemAvailable|SwapFree)' /proc/meminfo | tr -s ' ' | tr '\n' ' '; echo
        touch "$RZ/games/.watchdog-$RUN"
        command -v mako-notify >/dev/null && mako-notify "内存快用完了，正在退出游戏（未存档的进度会丢失）" &
        # a normal close first (the browser saves its state), forced after 3 s
        kill -TERM $(pidof nw) 2>/dev/null
        for i in 1 2 3; do sleep 1; pidof nw >/dev/null || break; done
        kill -9 $(pidof nw) 2>/dev/null
        break
      fi
    done
  ) &
fi

# Browser language = the game's language (MZ data/System.json "locale", e.g. ja_JP; MV: ja).
# Affects CJK fallback glyph shapes and navigator.language; file names stay UTF-8 (C.UTF-8).
GAME_LOCALE=$(grep -o '"locale" *: *"[^"]*"' "$POCKETMZ_GAME/${WEB}data/System.json" 2>/dev/null | head -1 | sed 's/.*"\([^"]*\)"$/\1/' | tr -cd 'A-Za-z0-9_-')
TZ="${TZ:-$(get_setting system.timezone 2>/dev/null)}"; export TZ="${TZ:-UTC}"   # local time in the game (and backup names)
[ -n "$MENU" ] && GAME_LOCALE="$POCKETMZ_UI_LANG"            # the game menu page: UI language
# in-game PocketMZ menu settings that apply at start (pocketmz.json in the thin copy, unless forced by ES)
if [ -z "$MENU" ] && [ -z "$POCKETMZ_ES_RENDER_SCALE" ] && [ -f "$POCKETMZ_GAME/pocketmz.json" ]; then
  RS=$(grep -o '"renderScale": *"[a-z0-9.]*"' "$POCKETMZ_GAME/pocketmz.json" | head -1 | cut -d'"' -f4 | tr -d '\r')
  [ "$RS" = off ] && RS=native
  [ -n "$RS" ] && export POCKETMZ_RENDER_SCALE="$RS" && echo "render scale from menu settings: $RS"
fi
if [ -z "$MENU" ] && [ -z "$POCKETMZ_ES_DISPLAY_MODE" ] && [ -f "$POCKETMZ_GAME/pocketmz.json" ]; then
  DM=$(grep -o '"displayMode": *"[a-z]*"' "$POCKETMZ_GAME/pocketmz.json" | head -1 | cut -d'"' -f4)
  case "$DM" in fit|cover|integer) export POCKETMZ_DISPLAY_MODE="$DM" && echo "display mode from menu settings: $DM" ;; esac
fi
GAME_LOCALE="${GAME_LOCALE:-ja_JP}"
export POCKETMZ_LANG="${GAME_LOCALE%%_*}"
echo "game locale $GAME_LOCALE"

# Chromium trimmed for 1 GB RAM: GPU thread in the browser process, no zygote,
# one renderer, no crash reporter, no background services.
_nw_ozone=""
if [ -S "${XDG_RUNTIME_DIR:-/var/run/0-runtime-dir}/${WAYLAND_DISPLAY:-wayland-1}" ]; then
  _nw_ozone="--ozone-platform=wayland"
elif [ -n "${DISPLAY:-}" ]; then
  _nw_ozone="--ozone-platform=x11"
fi
NW_ARGS="--no-sandbox $_nw_ozone --ignore-gpu-blocklist --enable-gpu-rasterization
 --in-process-gpu --no-zygote --renderer-process-limit=1 --disable-breakpad --disable-accelerated-2d-canvas
 --disable-background-networking --disable-component-update --disable-sync --disable-default-apps
 --disable-features=Translate,OptimizationHints,MediaRouter,OnDeviceModelService,AutofillServerCommunication,SpareRendererForSitePerProcess,BackForwardCache,Vulkan,AudioServiceOutOfProcess
 --enable-features=NetworkServiceInProcess2 --disk-cache-size=1048576 --lang=$(echo "$GAME_LOCALE" | tr _ -) $POCKETMZ_EXTRA_ARGS"
# dev hook: extra Chromium args from a file (e.g. --remote-debugging-port=9223 for profiling)
[ -f "$RZ/extra-args" ] && NW_ARGS="$NW_ARGS $(cat "$RZ/extra-args")"
# dev hook: extra V8 flags (e.g. --no-wasm-lazy-compilation)
JS_EXTRA="$POCKETMZ_JS_FLAGS"; [ -f "$RZ/js-flags" ] && JS_EXTRA="$JS_EXTRA $(cat "$RZ/js-flags")"
echo "args: $(echo $NW_ARGS)"

# Pass-through controls for NW.js (α fallback): -hotkey guide avoids swallowing Select (Shift)
# so Select+X (menu) and Select+Start (quit) are handled directly by PocketMZ_Menu.js.
# When POCKETMZ_HANDHELD_HOTKEYS=1 (internal handheld mode), also start pocketmz-hotkeys.py for F2 combos.
hotkeys_start "-9 nw"
set_swappiness "${POCKETMZ_SWAPPINESS:-160}"
probe_start nw
pmz_play_start
ts "nw start"
PMZ_CG="$CG" sh -c '[ -n "$PMZ_CG" ] && echo $$ > "$PMZ_CG/cgroup.procs" 2>/dev/null || true; exec bash "$@"' _ "$PMZ/pocketmz-chroot.sh" run /opt/nwjs/nw $NW_ARGS "--js-flags=--max-old-space-size=256 --expose-gc $JS_EXTRA" /game
NW_RC=$?; PLAY_T1="$(pmz_mono_now)"
ts "nw exit $NW_RC"
pmz_play_finish
if [ -n "$HK_PID" ]; then
  hotkeys_stop
  $ESUDO kill -9 $(pidof gptokeyb) 2>/dev/null || true
  bash "$PMZ/pocketmz-chroot.sh" umount 2>/dev/null || true
fi
if [ "$NW_RC" -ne 0 ]; then
  msg "游戏运行异常退出 (rc=$NW_RC)"
  exit "$NW_RC"
fi
probe_stop
swap_tune_off

if [ -n "$CG" ] && [ -f "$CG/memory.events" ]; then
  OOM_AFTER=$(sed -n 's/^oom_kill //p' "$CG/memory.events")
  echo "cgroup peak: $(cat "$CG/memory.peak" 2>/dev/null) events: $(tr '\n' ' ' < "$CG/memory.events")"
  [ "${OOM_AFTER:-0}" != "${OOM_BEFORE:-0}" ] && { msg "内存不足，游戏已退出（请把当前情况告诉开发者）"; sleep 4; }
fi
if [ -f "$RZ/games/.watchdog-$$" ]; then
  rm -f "$RZ/games/.watchdog-$$"
  msg "内存耗尽，掌机快卡死，已结束游戏（未存档的进度会丢失）"; sleep 4
fi
