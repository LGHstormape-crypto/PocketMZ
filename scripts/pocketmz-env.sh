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

pmz_is_game_running() {
  local _pr="${PMZ_PROC_ROOT:-/proc}" _f _cmd
  for _f in "$_pr"/[0-9]*/cmdline; do
    [ -r "$_f" ] || continue
    _cmd=$(tr '\0' ' ' < "$_f" 2>/dev/null)
    case "$_cmd" in
      *pmzrun.js*|*/opt/nwjs/nw*) return 0 ;;
    esac
  done
  if [ ! -d "$_pr/1" ]; then
    if command -v pgrep >/dev/null 2>&1 && pgrep -f '[p]mzrun\.js' >/dev/null 2>&1; then
      return 0
    fi
    if command -v pidof >/dev/null 2>&1 && pidof nw >/dev/null 2>&1; then
      return 0
    fi
  fi
  return 1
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

pmz_detect_storage_vols() {
  local game_id="${1:-}" save_dir="${2:-}"
  [ -n "$save_dir" ] || return 0
  export POCKETMZ_HOST_SAVE_DIR="$save_dir"
  unset POCKETMZ_BACKUP_SLOTS POCKETMZ_BACKUP_BINDS 2>/dev/null || true
  command -v python3 >/dev/null 2>&1 || return 0
  local _out
  _out=$(python3 - "$game_id" "$save_dir" <<'PY' 2>/dev/null || true
import json, os, posixpath, re, sys

game_id = sys.argv[1]
save_dir = posixpath.normpath(sys.argv[2].replace("\\", "/"))
mounts_file = os.environ.get("PMZ_TEST_MOUNTS_FILE", "/proc/mounts")
test_stats = None
if os.environ.get("PMZ_TEST_STAT_JSON"):
    try:
        test_stats = json.loads(os.environ["PMZ_TEST_STAT_JSON"])
    except Exception:
        test_stats = None

SKIP_FS = {"squashfs", "tmpfs", "devtmpfs", "proc", "sysfs", "overlay", "devpts", "cgroup", "cgroup2", "pstore", "debugfs", "tracefs", "securityfs", "fusectl", "autofs"}

def unesc(s):
    return re.sub(r'\\([0-7]{3})', lambda m: chr(int(m.group(1), 8)), s)

def parent_dev(src):
    if not src:
        return ""
    b = os.path.basename(src)
    m = re.match(r'^(mmcblk\d+|nvme\d+n\d+)p\d+$', b)
    if m:
        return m.group(1)
    m = re.match(r'^([a-zA-Z]+)\d+$', b)
    if m:
        return m.group(1)
    return b

mounts = []
try:
    with open(mounts_file, "r", encoding="utf-8") as f:
        for line in f:
            parts = line.strip().split()
            if len(parts) < 4:
                continue
            src, mnt, fstype, opts = parts[0], unesc(parts[1]), parts[2], parts[3].split(",")
            mounts.append((src, posixpath.normpath(mnt), fstype, opts))
except Exception:
    pass

def find_mount_for(path):
    p = posixpath.normpath(path.replace("\\", "/"))
    best = None
    for src, mnt, fstype, opts in mounts:
        if p == mnt or (mnt == "/" and p.startswith("/")) or p.startswith(mnt.rstrip("/") + "/"):
            if best is None or len(mnt) > len(best[1]):
                best = (src, mnt, fstype, opts)
    return best

def label_for(mnt):
    if mnt == "/run/sd2":
        return "TF2 (/run/sd2)"
    if mnt == "/data":
        return "TF1 (/data)"
    return mnt

def id_for(mnt, used):
    base_map = {
        "/run/sd2": "sd2",
        "/data": "data",
        "/storage": "storage",
        "/userdata": "userdata",
        "/roms": "roms",
        "/roms2": "roms2",
    }
    cand = base_map.get(mnt) or re.sub(r'[^a-zA-Z0-9_-]+', '_', mnt.strip("/")) or "vol"
    cand = cand[:24]
    if cand not in used:
        used.add(cand)
        return cand
    i = 2
    while f"{cand}_{i}" in used:
        i += 1
    used.add(f"{cand}_{i}")
    return f"{cand}_{i}"

def get_free_mb(path):
    if test_stats is not None:
        for k in sorted(test_stats.keys(), key=len, reverse=True):
            kn = posixpath.normpath(k)
            if path == kn or path.startswith(kn.rstrip("/") + "/"):
                return int(test_stats[k].get("freeMB", 0))
    try:
        st = os.statvfs(path)
        return int((st.f_bavail * st.f_frsize) // (1024 * 1024))
    except Exception:
        return 0

def is_writable(path):
    if test_stats is not None:
        for k in sorted(test_stats.keys(), key=len, reverse=True):
            kn = posixpath.normpath(k)
            if path == kn or path.startswith(kn.rstrip("/") + "/"):
                return bool(test_stats[k].get("writable", True))
    return os.path.isdir(path) and os.access(path, os.W_OK)

save_mnt = find_mount_for(save_dir)
save_parent = parent_dev(save_mnt[0]) if save_mnt else ""
save_label = label_for(save_mnt[1]) if save_mnt else "local"

candidates = ["/data", "/run/sd2", "/storage", "/userdata", "/roms", "/roms2", "/mnt/mmc", "/mnt/sdcard", "/mnt/usb"]
for src, mnt, fstype, opts in mounts:
    if any(mnt.startswith(pfx) for pfx in ("/mnt/", "/media/", "/run/media/")):
        if mnt not in candidates:
            candidates.append(mnt)

seen_sources = set()
used_ids = set()
vols = []

for c in candidates:
    if test_stats is None and not os.path.isdir(c):
        continue
    mi = find_mount_for(c)
    if not mi:
        continue
    src, mnt, fstype, opts = mi
    if mnt == "/boot" or mnt == "/" or fstype in SKIP_FS:
        continue
    if not src.startswith("/dev/"):
        continue
    if src in seen_sources:
        continue
    p_dev = parent_dev(src)
    same = bool(save_parent and p_dev == save_parent)
    free_mb = get_free_mb(mnt)
    read_only = ("ro" in opts) or (not is_writable(mnt)) or (free_mb < 50)
    if read_only and not same:
        continue
    seen_sources.add(src)
    vid = id_for(mnt, used_ids)
    if mnt.endswith("/roms") or mnt.endswith("/ROMS") or mnt.endswith("/Roms"):
        host_base = posixpath.join(mnt, "savestates", "rpgmz")
    elif os.path.isdir(os.path.join(mnt, "roms")) or mnt in ("/data", "/run/sd2", "/storage", "/userdata"):
        host_base = posixpath.join(mnt, "roms", "savestates", "rpgmz")
    else:
        host_base = posixpath.join(mnt, "roms", "savestates", "rpgmz")
    host_path = posixpath.join(host_base, game_id, "save-backups") if game_id else host_base
    vols.append({
        "id": vid,
        "label": label_for(mnt),
        "hostPath": host_path,
        "mountPath": f"/tmp/pmz-backup-vols/{vid}",
        "freeMB": free_mb,
        "isSameAsSave": same,
        "readOnly": read_only,
    })

print("SAVE_LABEL=" + save_label)
if any(not v.get("readOnly") for v in vols) and (len(vols) >= 2 or (len(vols) == 1 and not vols[0]["isSameAsSave"])):
    print("SLOTS=" + json.dumps(vols, ensure_ascii=False, separators=(",", ":")))
    binds = "|".join(f"{v['id']}={v['hostPath']}" for v in vols)
    print("BINDS=" + binds)
PY
)
  local _line
  while IFS= read -r _line; do
    case "$_line" in
      SAVE_LABEL=*) export POCKETMZ_SAVE_VOL_LABEL="${_line#SAVE_LABEL=}" ;;
      SLOTS=*) export POCKETMZ_BACKUP_SLOTS="${_line#SLOTS=}" ;;
      BINDS=*) export POCKETMZ_BACKUP_BINDS="${_line#BINDS=}" ;;
    esac
  done <<EOF_VOLS
$_out
EOF_VOLS
}
