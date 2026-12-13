#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# Shared environment detection for ROCKNIX & PortMaster / Anbernic Stock OS.
# Exports: POCKETMZ_DATA, POCKETMZ_ROMS, POCKETMZ_SAVE_BASE, POCKETMZ_PKG, POCKETMZ_LOGDIR, ESUDO

[ -n "$_PMZ_ENV_DONE" ] && return 0 2>/dev/null || true
_PMZ_ENV_DONE=1

pmz_detect_esudo() {
  if [ "$(id -u 2>/dev/null)" = 0 ]; then
    ESUDO=""
  elif [ -n "$ESUDO" ]; then
    :
  elif command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
    ESUDO="sudo -n"
  else
    ESUDO=""
  fi
  export ESUDO
}

pmz_can_write() {
  local d="$1" w
  mkdir -p "$d" 2>/dev/null || return 1
  w="$d/.pmz_w_$$"
  if (: > "$w") 2>/dev/null; then
    rm -f "$w" 2>/dev/null
    return 0
  fi
  rm -f "$w" 2>/dev/null
  return 1
}

pmz_can_symlink() {
  local d="$1" t
  mkdir -p "$d" 2>/dev/null || return 1
  t="$d/.pmz_ln_$$"
  if ln -s . "$t" 2>/dev/null; then
    rm -f "$t"
    return 0
  fi
  rm -f "$t" 2>/dev/null
  return 1
}

pmz_free_mb() {
  df -Pm "$1" 2>/dev/null | awk 'NR==2 {print $4}'
}

pmz_detect_roms() {
  if [ -n "$POCKETMZ_ROMS" ] && [ -d "$POCKETMZ_ROMS" ]; then
    POCKETMZ_ROMS=$(pmz_norm_path "$POCKETMZ_ROMS")
    export POCKETMZ_ROMS
    return 0
  fi
  local c sub
  # Prefer any candidate that already contains rpgmaker games
  for c in "${PORTS_PARENT:-}" /mnt/union/ROMS /mnt/sdcard/ROMS /mnt/sdcard/Roms /mnt/sdcard/roms /mnt/mmc/ROMS /mnt/mmc/Roms /mnt/mmc/roms /run/sd2/roms /data/roms /run/sd2 /data /userdata/roms /roms /roms2 /storage/roms; do
    [ -n "$c" ] && [ -d "$c" ] || continue
    for sub in rpgmaker RPGMAKER RpgMaker; do
      if [ -d "$c/$sub" ] && [ -n "$(ls -A "$c/$sub" 2>/dev/null)" ]; then
        POCKETMZ_ROMS=$(pmz_norm_path "$c")
        export POCKETMZ_ROMS
        return 0
      fi
    done
  done
  # Next, prefer PORTS_PARENT (on ROCKNIX it is already /storage/roms; on Stock OS it is /mnt/mmc/Roms)
  for c in "${PORTS_PARENT:-}" /mnt/union/ROMS /mnt/sdcard/ROMS /mnt/sdcard/Roms /mnt/sdcard/roms /mnt/mmc/ROMS /mnt/mmc/Roms /mnt/mmc/roms /run/sd2/roms /data/roms /run/sd2 /data /userdata/roms /roms /roms2 /storage/roms; do
    [ -n "$c" ] && [ -d "$c" ] || continue
    if [ -d "$c/rpgmaker" ] || [ -d "$c/RPGMAKER" ] || [ -d "$c/ports" ] || [ -d "$c/PORTS" ] || [ -d "$c/Ports" ]; then
      POCKETMZ_ROMS=$(pmz_norm_path "$c")
      export POCKETMZ_ROMS
      return 0
    fi
  done
  POCKETMZ_ROMS=$(pmz_norm_path "${PORTS_PARENT:-/storage/roms}")
  export POCKETMZ_ROMS
}

pmz_norm_path() {
  local p="$1"
  while [ "${p#*//}" != "$p" ]; do p="${p%%//*}/${p#*//}"; done
  [ "$p" != "/" ] && p="${p%/}"
  printf '%s\n' "$p"
}

pmz_detect_data() {
  local need_symlinks="${POCKETMZ_NEED_SYMLINKS:-0}"
  if [ "$need_symlinks" != 1 ] && [ -n "$POCKETMZ_PKG" ]; then
    [ -f "$POCKETMZ_PKG/rootfs.sqfs" ] && need_symlinks=1
  fi
  if [ -n "$POCKETMZ_DATA" ] && [ "$POCKETMZ_DATA" != "/tmp/pocketmz" ]; then
    if pmz_can_write "$POCKETMZ_DATA" && { [ "$need_symlinks" != 1 ] || pmz_can_symlink "$POCKETMZ_DATA"; }; then
      local cur_free
      cur_free=$(pmz_free_mb "$POCKETMZ_DATA")
      if [ -d "$POCKETMZ_DATA/games" ] || [ -f "$POCKETMZ_DATA/beta-runtime.sqfs" ] || [ "${cur_free:-0}" -ge 180 ] 2>/dev/null; then
        POCKETMZ_DATA=$(pmz_norm_path "$POCKETMZ_DATA")
        export POCKETMZ_DATA
        return 0
      fi
    fi
  fi
  # Pre-extracted loose portable beta-only layout under $POCKETMZ_PKG/data (no pocketmz.tar / no rootfs.sqfs)
  if [ "$need_symlinks" != 1 ] && [ -n "$POCKETMZ_PKG" ] && [ ! -f "$POCKETMZ_PKG/pocketmz.tar" ] \
     && [ -f "$POCKETMZ_PKG/data/pocketmz-menu.sh" ] && [ -f "$POCKETMZ_PKG/data/beta-runtime.sqfs" ] \
     && pmz_can_write "$POCKETMZ_PKG/data"; then
    POCKETMZ_DATA=$(pmz_norm_path "$POCKETMZ_PKG/data")
    export POCKETMZ_DATA
    return 0
  fi
  local c free home_data
  home_data=""
  if [ -n "${HOME:-}" ] && [ "${HOME:-}" != "/" ]; then
    home_data=$(pmz_norm_path "$HOME/.pocketmz")
  fi
  for c in /storage/pocketmz /userdata/pocketmz "$home_data" /opt/pocketmz /var/lib/pocketmz; do
    [ -n "$c" ] || continue
    if [ -d "$c/games" ] && pmz_can_write "$c" && pmz_can_symlink "$c"; then
      free=$(pmz_free_mb "$c")
      if [ "${free:-0}" -ge 120 ] 2>/dev/null || [ -f "$c/beta-runtime.sqfs" ]; then
        POCKETMZ_DATA="$c"
        export POCKETMZ_DATA
        return 0
      fi
    fi
  done
  for c in /storage/pocketmz /userdata/pocketmz "$home_data" /opt/pocketmz /var/lib/pocketmz; do
    [ -n "$c" ] || continue
    local parent
    parent=$(dirname "$c")
    [ -d "$parent" ] || [ "$parent" = "/storage" ] || continue
    if pmz_can_write "$c" && pmz_can_symlink "$c"; then
      free=$(pmz_free_mb "$c")
      if [ "${free:-0}" -ge 180 ] 2>/dev/null; then
        POCKETMZ_DATA="$c"
        export POCKETMZ_DATA
        return 0
      fi
    fi
  done
  # If no POSIX-symlink filesystem is available:
  # - β runtime uses VFS and needs NO symlinks or 512 MB ext4 loop image, so a plain SD-card dir works.
  # - Only create/mount the 512 MB ext4 loop image when NW.js (rootfs.sqfs) or POCKETMZ_NEED_SYMLINKS=1 is present.
  if [ "$need_symlinks" != 1 ] && [ -n "$POCKETMZ_PKG" ] && [ -d "$POCKETMZ_PKG" ]; then
    free=$(pmz_free_mb "$POCKETMZ_PKG")
    if [ "${free:-0}" -ge 180 ] 2>/dev/null && pmz_can_write "$POCKETMZ_PKG/data"; then
      POCKETMZ_DATA="$POCKETMZ_PKG/data"
      export POCKETMZ_DATA
      return 0
    fi
  fi
  # Fallback for NW.js on Stock OS with tiny rootfs and exFAT SD card: loop-mounted ext4 image on SD card
  if [ -n "$POCKETMZ_PKG" ] && [ -d "$POCKETMZ_PKG" ]; then
    local img="$POCKETMZ_PKG/pocketmz-data.img" mnt="/tmp/pmz-data"
    if awk -v m="$mnt" '{ f=$2; gsub(/\\040/, " ", f) } f == m { found=1; exit } END { exit !found }' /proc/mounts 2>/dev/null; then
      POCKETMZ_DATA="$mnt"
      export POCKETMZ_DATA
      return 0
    fi
    if [ ! -f "$img" ] && command -v mkfs.ext4 >/dev/null 2>&1; then
      free=$(pmz_free_mb "$POCKETMZ_PKG")
      if [ "${free:-0}" -ge 600 ] 2>/dev/null; then
        if command -v truncate >/dev/null 2>&1; then
          truncate -s 512M "$img" && mkfs.ext4 -F -q "$img"
        else
          dd if=/dev/zero of="$img" bs=1M count=1 seek=511 2>/dev/null && mkfs.ext4 -F -q "$img"
        fi
      fi
    fi
    if [ -f "$img" ]; then
      $ESUDO mkdir -p "$mnt" 2>/dev/null || mkdir -p "$mnt" 2>/dev/null
      if $ESUDO mount -o loop "$img" "$mnt" 2>/dev/null || mount -o loop "$img" "$mnt" 2>/dev/null; then
        $ESUDO chmod 777 "$mnt" 2>/dev/null || true
        POCKETMZ_DATA="$mnt"
        export POCKETMZ_DATA
        return 0
      fi
    fi
  fi
  # Last resort: tmpfs /tmp/pocketmz (POSIX symlinks work, though not persistent across reboot)
  POCKETMZ_DATA="/tmp/pocketmz"
  mkdir -p "$POCKETMZ_DATA" 2>/dev/null || true
  export POCKETMZ_DATA
}

pmz_detect_esudo
pmz_detect_roms
pmz_detect_data
POCKETMZ_DATA=$(pmz_norm_path "$POCKETMZ_DATA")
export POCKETMZ_DATA
if [ -z "$POCKETMZ_SAVE_BASE" ]; then
  if [ -d "$POCKETMZ_ROMS" ]; then
    POCKETMZ_SAVE_BASE=$(pmz_norm_path "$POCKETMZ_ROMS/savestates/rpgmz")
  else
    POCKETMZ_SAVE_BASE="/storage/roms/savestates/rpgmz"
  fi
  export POCKETMZ_SAVE_BASE
fi
# Redirect Mesa / XDG shader cache to writable POCKETMZ_DATA when $HOME is on a read-only rootfs (e.g. BananaOS /root)
if ! pmz_can_write "${HOME:-/root}/.cache"; then
  XDG_CACHE_HOME="${XDG_CACHE_HOME:-$POCKETMZ_DATA/cache}"
  MESA_SHADER_CACHE_DIR="${MESA_SHADER_CACHE_DIR:-$XDG_CACHE_HOME/mesa}"
  mkdir -p "$XDG_CACHE_HOME" "$MESA_SHADER_CACHE_DIR" 2>/dev/null || true
  export XDG_CACHE_HOME MESA_SHADER_CACHE_DIR
fi
