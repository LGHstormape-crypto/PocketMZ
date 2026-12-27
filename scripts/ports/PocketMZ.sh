#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-only
# PocketMZ - RPG Maker MV/MZ runner for PortMaster / ROCKNIX / Anbernic Stock OS (β runtime default).
# In-game menu: Select + X   |   Quit game: Select + Start
# Install: place PocketMZ.sh and the PocketMZ folder (pocketmz.tar, VERSION) into roms/ports/.
# Games: place RPG Maker MV/MZ game folders into roms/rpgmaker/ (subfolders = categories).
. /etc/profile >/dev/null 2>&1 || true

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PKG="$SCRIPT_DIR/PocketMZ"
PORTS_PARENT="$(cd "$SCRIPT_DIR/.." 2>/dev/null && pwd)"
export POCKETMZ_PKG="$PKG" PORTS_PARENT
# Self-heal +x permissions when extracted on Windows / filesystems that drop Unix mode bits
chmod +x "$0" "$PKG/data"/*.sh "$PKG/data/beta"/*.sh "$PKG/data/ports"/*.sh 2>/dev/null || true

# Always save a copy of logs onto the SD card (PocketMZ/logs/) so users without SSH can report issues.
LOGDIR="$PKG/logs"
mkdir -p "$LOGDIR" 2>/dev/null || true
LOG="$PKG/pocketmz-last.log"
[ -f "$LOG" ] && mv -f "$LOG" "$PKG/pocketmz-prev.log" 2>/dev/null || true
export POCKETMZ_LOGDIR="$LOGDIR"
exec > "$LOG" 2>&1

echo "=== PocketMZ start $(date) ==="
echo "script=$0 pkg=$PKG ports_parent=$PORTS_PARENT uid=$(id -u) user=$(id -un 2>/dev/null)"
echo "uname=$(uname -a)"
echo "env DISPLAY=$DISPLAY WAYLAND_DISPLAY=$WAYLAND_DISPLAY XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR SDL_VIDEODRIVER=$SDL_VIDEODRIVER"
df -h / /storage "$SCRIPT_DIR" 2>/dev/null || df -h 2>/dev/null || true
ls -la /dev/fb* /dev/dri /dev/mali* /dev/input/event* 2>/dev/null || true
ls -ld /storage /storage/roms /roms "$PORTS_PARENT"/* 2>/dev/null || true
ls -la /roms/ports/PortMaster/libs* /usr/lib/aarch64-linux-gnu/libSDL2* 2>/dev/null | head -n 40 || true
ls -la /mnt/vendor/lib /usr/lib/libSDL2* /usr/lib/libEGL* /usr/lib/libMali* /usr/lib/libmali* 2>/dev/null | head -n 40 || true
echo "filesystems: $(awk '{print $NF}' /proc/filesystems 2>/dev/null | tr '\n' ' ')"

# Preserve non-root user audio/runtime dirs across sudo -n elevation
[ -n "${HOME:-}" ] && [ -z "${PMZ_ORIG_USER_HOME:-}" ] && export PMZ_ORIG_USER_HOME="$HOME"
[ -n "${XDG_RUNTIME_DIR:-}" ] && [ -z "${PMZ_ORIG_XDG_RUNTIME_DIR:-}" ] && export PMZ_ORIG_XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR"
if [ -z "${PULSE_SERVER:-}" ] && [ -n "${XDG_RUNTIME_DIR:-}" ] && [ -S "$XDG_RUNTIME_DIR/pulse/native" ]; then
  export PULSE_SERVER="unix:$XDG_RUNTIME_DIR/pulse/native"
fi

# Re-exec as root if needed and sudo -n is available (must precede control.txt / portsCtrl.dge probes)
if [ "$(id -u)" != 0 ] && [ -z "$PMZ_ELEVATED" ]; then
  if command -v sudo >/dev/null 2>&1; then
    if sudo -n -E true >/dev/null 2>&1; then
      echo "elevating via sudo -n -E"
      export PMZ_ELEVATED=1
      exec sudo -n -E bash "$0" "$@"
    elif sudo -n true >/dev/null 2>&1; then
      echo "elevating via sudo -n env"
      exec sudo -n /usr/bin/env \
        PMZ_ELEVATED=1 \
        HOME="${HOME:-}" \
        DISPLAY="${DISPLAY:-}" \
        WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-}" \
        XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-}" \
        PULSE_SERVER="${PULSE_SERVER:-}" \
        PMZ_ORIG_USER_HOME="${PMZ_ORIG_USER_HOME:-}" \
        PMZ_ORIG_XDG_RUNTIME_DIR="${PMZ_ORIG_XDG_RUNTIME_DIR:-}" \
        SDL_VIDEODRIVER="${SDL_VIDEODRIVER:-}" \
        controlfolder="${controlfolder:-}" \
        bash "$0" "$@"
    fi
  fi
fi

# Expose host PulseAudio socket before control.txt / portsCtrl.dge only if standard XDG socket is absent
if [ -z "${PULSE_SERVER:-}" ] && [ ! -S "${XDG_RUNTIME_DIR:-}/pulse/native" ]; then
  for _ps_cand in /run/user/*/pulse/native /run/pulse/native /tmp/pulse-socket; do
    if [ -S "$_ps_cand" ]; then
      export PULSE_SERVER="unix:$_ps_cand"
      break
    fi
  done
fi

# Register PortMaster/portsCtrl lifecycle trap before control.txt and any early exits
_pmz_used_control_txt=0
_pmz_portsctrl_preexisting=0
_pmz_portsctrl_pid=""
_pmz_audio_pid=""
_pmz_cleaned=0
_pmz_anbernic_misc="${PMZ_ANBERNIC_MISC:-/sys/class/anbernic_misc}"
_pmz_portsctrl_bin="${PMZ_PORTSCTRL_BIN:-/mnt/vendor/bin/portsCtrl.dge}"
_pmz_portsctrl_alive() {
  for _pc in "${PMZ_PROC_ROOT:-/proc}"/[0-9]*/comm; do
    [ -r "$_pc" ] || continue
    read -r _pc_name < "$_pc" 2>/dev/null || continue
    [ "$_pc_name" = "portsCtrl.dge" ] && return 0
  done
  command -v pidof >/dev/null 2>&1 && pidof portsCtrl.dge >/dev/null 2>&1 && return 0
  return 1
}
_pmz_had_panel_off=0
_pmz_bot_bl=""
_pmz_top_bl=""
_pmz_find_bl() {
  _dt="/proc/device-tree/dsi@$1/panel@0/backlight"
  [ -r "$_dt" ] || return 1
  _ph=$(od -An -tx1 "$_dt" 2>/dev/null | tr -d ' \n')
  for _b in /proc/device-tree/backlight*; do
    [ -n "$_ph" ] && [ "$(od -An -tx1 "$_b/phandle" 2>/dev/null | tr -d ' \n')" = "$_ph" ] && { printf '%s\n' "/sys/class/backlight/${_b##*/}"; return 0; }
  done
  return 1
}
_pmz_portmaster_finish() {
  [ "$_pmz_cleaned" = 0 ] || return 0
  _pmz_cleaned=1
  if [ "$_pmz_had_panel_off" = 1 ] && [ -n "$_pmz_bot_bl" ] && [ -w "$_pmz_bot_bl/bl_power" ]; then
    echo 4 > "$_pmz_bot_bl/bl_power" 2>/dev/null || true
    printf '%s\n' "$_pmz_bot_bl" > /run/banana/panel-off 2>/dev/null || true
  fi
  if [ -n "$_pmz_audio_pid" ]; then
    pkill -TERM -P "$_pmz_audio_pid" 2>/dev/null || true
    kill "$_pmz_audio_pid" 2>/dev/null || true
    wait "$_pmz_audio_pid" 2>/dev/null || true
    _pmz_audio_pid=""
  fi
  [ -n "${RZ:-}" ] && [ -f "$RZ/beta/beta-mount.sh" ] && sh "$RZ/beta/beta-mount.sh" umount >/dev/null 2>&1 || true
  if [ "$_pmz_used_control_txt" = 1 ] && [ -n "${BASH_VERSION:-}" ] && declare -F pm_finish >/dev/null 2>&1; then
    pm_finish >/dev/null 2>&1 || true
  fi
  if [ -d "$_pmz_anbernic_misc" ]; then
    if [ -n "$_pmz_portsctrl_pid" ]; then
      kill "$_pmz_portsctrl_pid" 2>/dev/null || true
      wait "$_pmz_portsctrl_pid" 2>/dev/null || true
      _pmz_portsctrl_pid=""
    elif [ "$_pmz_portsctrl_preexisting" = 0 ]; then
      for _pc in "${PMZ_PROC_ROOT:-/proc}"/[0-9]*/comm; do
        [ -r "$_pc" ] || continue
        read -r _pc_name < "$_pc" 2>/dev/null || continue
        if [ "$_pc_name" = "portsCtrl.dge" ]; then
          _pc_pid="${_pc%/comm}"; _pc_pid="${_pc_pid##*/}"
          kill "$_pc_pid" 2>/dev/null || true
        fi
      done
    fi
    [ -w "$_pmz_anbernic_misc/runapp" ] && echo 0 > "$_pmz_anbernic_misc/runapp" 2>/dev/null || true
    [ -w "$_pmz_anbernic_misc/nds_esckey" ] && echo 0 > "$_pmz_anbernic_misc/nds_esckey" 2>/dev/null || true
  fi
}
trap _pmz_portmaster_finish EXIT INT TERM

# Record preexisting portsCtrl.dge regardless of whether control.txt is found
_pmz_portsctrl_alive && _pmz_portsctrl_preexisting=1

# Source PortMaster control.txt if available (requires bash syntax; preserves host HOME & LD_LIBRARY_PATH)
if [ -n "${BASH_VERSION:-}" ]; then
  _pmz_cf=""
  for _cf in \
    "${controlfolder:-}" \
    "${PMZ_PORTMASTER_CONTROLFOLDER:-}" \
    /storage/roms/ports/PortMaster \
    /roms/ports/PortMaster \
    /roms2/ports/PortMaster \
    /mnt/ports/PortMaster \
    /userdata/roms/ports/PortMaster \
    /opt/system/Tools/PortMaster \
    /mnt/mmc/Roms/PORTS/PortMaster \
    /mnt/mmc/Ports/PortMaster \
    /mnt/mmc/MUOS/PortMaster \
    /mnt/sdcard/MUOS/PortMaster \
    /mnt/sdcard/ports/PortMaster \
    /mnt/sdcard/Ports/PortMaster \
    /mnt/union/ROMS/Ports/PortMaster \
    /mnt/union/Roms/PORTS/PortMaster \
    "$SCRIPT_DIR/PortMaster" \
    "$PORTS_PARENT/ports/PortMaster"; do
    if [ -n "$_cf" ] && [ -f "$_cf/control.txt" ]; then
      _pmz_cf="$_cf"
      break
    fi
  done
  if [ -n "$_pmz_cf" ]; then
    echo "control.txt: $_pmz_cf/control.txt"
    _pmz_orig_home="${HOME:-}"
    _pmz_had_ld=0; _pmz_orig_ld=""
    if [ "${LD_LIBRARY_PATH+set}" = set ]; then _pmz_had_ld=1; _pmz_orig_ld="$LD_LIBRARY_PATH"; fi
    export controlfolder="$_pmz_cf"
    . "$controlfolder/control.txt" >/dev/null 2>&1 || true
    if declare -F get_controls >/dev/null 2>&1; then
      get_controls >/dev/null 2>&1 || true
    fi
    [ -n "$_pmz_orig_home" ] && export HOME="$_pmz_orig_home"
    if [ "$_pmz_had_ld" = 1 ]; then export LD_LIBRARY_PATH="$_pmz_orig_ld"; else unset LD_LIBRARY_PATH; fi
    _pmz_used_control_txt=1
  fi
fi

# Keep marker for existing tests/grep compatibility: Re-exec as root handled above

notify() {
  echo "NOTIFY: $1" >&2
  if [ -x /usr/bin/sdl2notify ]; then
    /usr/bin/sdl2notify --center "$1" 255 255 255 "${2:-2}" >/dev/null 2>&1 || true
  elif command -v mako-notify >/dev/null 2>&1; then
    mako-notify "$1" >/dev/null 2>&1 || true
  fi
}

# Detect POCKETMZ_DATA, POCKETMZ_ROMS, POCKETMZ_SAVE_BASE
if [ -f "$PKG/pocketmz-env.sh" ]; then
  . "$PKG/pocketmz-env.sh"
elif [ ! -f "$PKG/pocketmz.tar" ] && [ -f "$PKG/data/pocketmz-env.sh" ] && [ -f "$PKG/data/pocketmz-menu.sh" ]; then
  # Pre-extracted loose portable layout (e.g. BananaOS zero-SSH release in ports/PocketMZ/data/)
  export POCKETMZ_DATA="${POCKETMZ_DATA:-$PKG/data}"
  . "$PKG/data/pocketmz-env.sh"
elif [ -z "${POCKETMZ_DATA:-}" ]; then
  # Fallback before first install if pocketmz-env.sh is only inside pocketmz.tar
  _pmz_home="${HOME:-}"
  [ "$_pmz_home" = "/" ] && _pmz_home=""
  _pmz_write_ok() {
    mkdir -p "$1" 2>/dev/null || return 1
    _w="$1/.pmz_w_$$"
    (: > "$_w") 2>/dev/null && { rm -f "$_w" 2>/dev/null; return 0; }
    rm -f "$_w" 2>/dev/null || true
    return 1
  }
  if [ -d /storage ] && [ -w /storage ] && [ "$(df -Pm /storage 2>/dev/null | awk 'NR==2 {print $4}')" -ge 180 ] 2>/dev/null; then
    export POCKETMZ_DATA="/storage/pocketmz"
  elif [ -d /userdata ] && [ -w /userdata ] && [ "$(df -Pm /userdata 2>/dev/null | awk 'NR==2 {print $4}')" -ge 180 ] 2>/dev/null; then
    export POCKETMZ_DATA="/userdata/pocketmz"
  elif [ ! -f "$PKG/rootfs.sqfs" ] && [ -d "$PKG" ] && [ "$(df -Pm "$PKG" 2>/dev/null | awk 'NR==2 {print $4}')" -ge 180 ] 2>/dev/null && _pmz_write_ok "$PKG/data"; then
    export POCKETMZ_DATA="$PKG/data"
  elif [ -n "$_pmz_home" ] && [ -d "$_pmz_home" ] && [ -w "$_pmz_home" ] && [ "$(df -Pm "$_pmz_home" 2>/dev/null | awk 'NR==2 {print $4}')" -ge 180 ] 2>/dev/null; then
    export POCKETMZ_DATA="$_pmz_home/.pocketmz"
  else
    notify "PocketMZ: 未找到 >=180MB 可写持久化存储空间，无法安装\nNo >=180MB writable storage found" 5
    exit 1
  fi
fi
while [ "${POCKETMZ_DATA#*//}" != "$POCKETMZ_DATA" ]; do POCKETMZ_DATA="${POCKETMZ_DATA%%//*}/${POCKETMZ_DATA#*//}"; done
[ "$POCKETMZ_DATA" != "/" ] && POCKETMZ_DATA="${POCKETMZ_DATA%/}"
export POCKETMZ_DATA
RZ="$POCKETMZ_DATA"
echo "resolved POCKETMZ_DATA=$RZ POCKETMZ_ROMS=$POCKETMZ_ROMS POCKETMZ_SAVE_BASE=$POCKETMZ_SAVE_BASE"

if [ -f "$PKG/pocketmz.tar" ] && { [ ! -f "$RZ/pocketmz-menu.sh" ] || ! cmp -s "$PKG/VERSION" "$RZ/VERSION" 2>/dev/null; }; then
  if command -v pmz_is_game_running >/dev/null 2>&1; then
    _pmz_busy=0; pmz_is_game_running && _pmz_busy=1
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
  fi
  if [ "$_pmz_busy" = 1 ]; then
    notify "PocketMZ: quit the running game first" 3
    exit 1
  fi
  notify "PocketMZ\nInstalling $(cat "$PKG/VERSION" 2>/dev/null)...\nPlease wait" 5 &
  _notify_pid=$!
  NEW="${RZ}-new"
  rm -rf "$NEW" 2>/dev/null || true
  if ! mkdir -p "$NEW"; then
    kill "$_notify_pid" 2>/dev/null || true; wait "$_notify_pid" 2>/dev/null || true
    echo "ERROR: cannot create $NEW"; exit 1
  fi
  if tar -xf "$PKG/pocketmz.tar" -C "$NEW" && sh "$NEW/pocketmz-install.sh" --menu > "$LOGDIR/install.log" 2>&1; then
    kill "$_notify_pid" 2>/dev/null || true; wait "$_notify_pid" 2>/dev/null || true
    rm -rf "$NEW"
    cat "$LOGDIR/install.log"
    # Re-resolve env now that pocketmz-env.sh is installed
    unset _PMZ_ENV_DONE
    [ -f "$RZ/pocketmz-env.sh" ] && . "$RZ/pocketmz-env.sh"
  else
    kill "$_notify_pid" 2>/dev/null || true; wait "$_notify_pid" 2>/dev/null || true
    echo "ERROR: install failed, see $LOGDIR/install.log"
    cat "$LOGDIR/install.log" 2>/dev/null || true
    notify "PocketMZ: install failed\nSee PocketMZ/logs/install.log" 5
    exit 1
  fi
fi

[ -f "$RZ/pocketmz-menu.sh" ] || { notify "PocketMZ is not installed\n(missing PocketMZ/pocketmz.tar)" 5; exit 1; }
if [ "${PMZ_SKIP_PREFLIGHT:-0}" != 1 ]; then
  if [ -f "$RZ/rootfs.sqfs" ] || [ -f "$RZ/beta-runtime.sqfs" ]; then
    if [ "$(id -u)" != 0 ] && ! { command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; }; then
      notify "需要 root 权限或免密 sudo -n 才能挂载运行环境\nRoot or passwordless sudo required" 5
      exit 1
    fi
    if [ -r /proc/filesystems ] && ! grep -qw squashfs /proc/filesystems 2>/dev/null; then
      notify "内核缺少 squashfs 支持，无法挂载运行环境\nKernel lacks squashfs support" 5
      exit 1
    fi
  fi
  _pmz_xrd="${XDG_RUNTIME_DIR:-/var/run/0-runtime-dir}"
  if [ -z "${DISPLAY:-}" ] && [ ! -S "$_pmz_xrd/${WAYLAND_DISPLAY:-wayland-1}" ] && [ ! -e /dev/dri/card0 ] && [ ! -e /dev/fb0 ]; then
    notify "未检测到可用显示设备 (Wayland/X11/DRM)\nNo display backend found" 5
    exit 1
  fi
fi
if [ -d "$_pmz_anbernic_misc" ] && [ -x "$_pmz_portsctrl_bin" ]; then
  if ! _pmz_portsctrl_alive; then
    [ -w "$_pmz_anbernic_misc/nds_esckey" ] && echo 1 > "$_pmz_anbernic_misc/nds_esckey" 2>/dev/null || true
    [ -w "$_pmz_anbernic_misc/runapp" ] && echo 1 > "$_pmz_anbernic_misc/runapp" 2>/dev/null || true
    "$_pmz_portsctrl_bin" >/dev/null 2>&1 &
    _pmz_portsctrl_pid=$!
  fi
fi
if [ -f "$RZ/pocketmz-audio-quirk.sh" ] && [ -d "$_pmz_anbernic_misc" ] && command -v pactl >/dev/null 2>&1; then
  for _aq_p in /proc/[0-9]*/cmdline; do
    [ -r "$_aq_p" ] || continue
    case "$(tr '\0' ' ' < "$_aq_p" 2>/dev/null)" in
      *pocketmz-audio-quirk.sh*)
        _aq_pid="${_aq_p#/proc/}"; _aq_pid="${_aq_pid%/cmdline}"
        pkill -TERM -P "$_aq_pid" 2>/dev/null || true
        kill "$_aq_pid" 2>/dev/null || true ;;
    esac
  done
  rm -f /tmp/pmz-pulse-sub-*.fifo 2>/dev/null || true
  bash "$RZ/pocketmz-audio-quirk.sh" >/dev/null 2>&1 &
  _pmz_audio_pid=$!
fi
if [ "${PMZ_BANANA_DUAL:-1}" != 0 ] && [ -d /sys/class/drm/card0-DSI-1 ] && [ -d /sys/class/drm/card0-DSI-2 ] && { [ -f /etc/banana/board ] || [ -d /run/banana ]; }; then
  if [ -f /run/banana/panel-off ]; then
    read -r _pmz_bot_bl < /run/banana/panel-off 2>/dev/null || true
    [ -n "$_pmz_bot_bl" ] && _pmz_had_panel_off=1
  fi
  [ -z "$_pmz_bot_bl" ] && _pmz_bot_bl=$(_pmz_find_bl fe060000 2>/dev/null || true)
  _pmz_top_bl=$(_pmz_find_bl fe070000 2>/dev/null || true)
  rm -f /run/banana/panel-off 2>/dev/null || true
  [ -n "$_pmz_bot_bl" ] && [ -w "$_pmz_bot_bl/bl_power" ] && echo 0 > "$_pmz_bot_bl/bl_power" 2>/dev/null || true
  [ -n "$_pmz_top_bl" ] && [ -w "$_pmz_top_bl/bl_power" ] && echo 0 > "$_pmz_top_bl/bl_power" 2>/dev/null || true
  export PMZ_DUAL_SCREEN=1 SDL_VIDEODRIVER=offscreen SDL_BANANA_PANELS=stack SDL_BANANA_TOP="${BANANA_TOP:-DSI-2}" SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS=1 SDL_TOUCH_MOUSE_EVENTS=0 SDL_MOUSE_TOUCH_EVENTS=0
fi
bash "$RZ/pocketmz-menu.sh"
RC=$?
_pmz_portmaster_finish
echo "pocketmz-menu.sh exited rc=$RC"
[ -f "$RZ/games/_menu.log" ] && cp -f "$RZ/games/_menu.log" "$LOGDIR/menu.log" 2>/dev/null || true
exit $RC
