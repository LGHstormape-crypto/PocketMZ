#!/bin/sh
# Device side: make sure a β root is mounted, print its path.
# beta-mount.sh rt      -> /storage/pocketmz/beta/rt      RELEASE root: beta-runtime.sqfs (loop, ro, on beta/rt-img) over the α image (root-sqfs), a read-only overlay
#                          (no upper dir: β writes only to the bind mounts pocketmz-chroot.sh / run-pmzrun.sh add: /tmp, /root, /dev/shm, the shots dir and the game folders)
# beta-mount.sh auto    -> rt when beta-runtime.sqfs is installed, else root24 when the dev overlay exists (the launcher uses this), else exit 1
# beta-mount.sh umount  -> unmount rt (and everything bound below it) and its image; used by pocketmz-install.sh before the image is replaced
# beta-mount.sh root    -> /storage/pocketmz/beta/root    DEV (Debian trixie rootfs dir + β upper: Node 20, gcc, SDL, cairo ...)
# beta-mount.sh root24  -> /storage/pocketmz/beta/root24  DEV (the above + upper24: Node 24 from Debian forky)
_pmz_norm() {
  _p="$1"
  while [ "${_p#*//}" != "$_p" ]; do _p="${_p%%//*}/${_p#*//}"; done
  [ "$_p" != "/" ] && _p="${_p%/}"
  printf '%s\n' "$_p"
}
RZ=$(_pmz_norm "${POCKETMZ_DATA:-/storage/pocketmz}"); B="$RZ/beta"; N=${1:-root}
IMG="$RZ/beta-runtime.sqfs"
case "$N" in
  auto) if [ -f "$IMG" ]; then N=rt; elif [ -d "$B/upper24" ]; then N=root24; else echo "no β runtime installed" >&2; exit 1; fi ;;
esac
R="$B/$N"
is_mounted() {
  _m=$(_pmz_norm "$1")
  PMZ_MNT_TARGET="$_m" awk '
    function unesc(s,r,i,c,b) { b="\134"; r=""; for(i=1;i<=length(s);i++){c=substr(s,i,4); if(c==b"040"){r=r" ";i+=3} else if(c==b"011"){r=r"\t";i+=3} else if(c==b"012"){r=r"\n";i+=3} else if(c==b"134"){r=r b;i+=3} else r=r substr(s,i,1)} return r }
    BEGIN { t = ENVIRON["PMZ_MNT_TARGET"] }
    unesc($2) == t { f=1; exit }
    END { exit !f }
  ' /proc/mounts
}
rt_umount() {   # everything mounted at or below $B/rt, deepest first, then the image
  _old_ifs="$IFS"
  IFS='
'
  for m in $(PMZ_MNT_TARGET="$B/rt" awk '
    function unesc(s,r,i,c,b) { b="\134"; r=""; for(i=1;i<=length(s);i++){c=substr(s,i,4); if(c==b"040"){r=r" ";i+=3} else if(c==b"011"){r=r"\t";i+=3} else if(c==b"012"){r=r"\n";i+=3} else if(c==b"134"){r=r b;i+=3} else r=r substr(s,i,1)} return r }
    BEGIN { p = ENVIRON["PMZ_MNT_TARGET"] }
    { u = unesc($2); if (u == p || index(u, p "/") == 1) print u }
  ' /proc/mounts | sort -r); do
    umount -l "$m" 2>/dev/null
  done
  IFS="$_old_ifs"
  is_mounted "$B/rt-img" && umount -l "$B/rt-img"
  return 0
}
case "$N" in
  umount) rt_umount; exit 0 ;;
  rt)
    [ -f "$IMG" ] || { echo "no $IMG" >&2; exit 1; }
    # standalone β-only mode when neither rootfs.sqfs nor a populated rootfs/ exists (or kernel lacks overlayfs): mount beta-runtime.sqfs directly on $R
    if [ ! -f "$RZ/rootfs.sqfs" ] && { [ ! -e "$RZ/rootfs/bin/sh" ] || ! grep -qw overlay /proc/filesystems 2>/dev/null; }; then
      if is_mounted "$R"; then
        LD=$(PMZ_MNT_TARGET="$R" awk 'function u(s,r,i,c,b){b="\134";r="";for(i=1;i<=length(s);i++){c=substr(s,i,4);if(c==b"040"){r=r" ";i+=3}else if(c==b"011"){r=r"\t";i+=3}else if(c==b"012"){r=r"\n";i+=3}else if(c==b"134"){r=r b;i+=3}else r=r substr(s,i,1)}return r} u($2)==ENVIRON["PMZ_MNT_TARGET"]{print $1; exit}' /proc/mounts); LD=${LD##*/}
        BF=$(cat /sys/block/$LD/loop/backing_file 2>/dev/null)
        [ "$BF" = "$(readlink -f "$IMG")" ] || rt_umount
      fi
      mkdir -p "$R"
      if ! is_mounted "$R"; then
        mount -t squashfs -o loop,ro "$IMG" "$R" || { echo "beta-mount: squashfs mount failed for $IMG (kernel $(uname -r))" >&2; exit 1; }
      fi
      echo "$R"; exit 0
    fi
    # α image: the same mount pocketmz-chroot.sh uses (root-sqfs); without rootfs.sqfs fall back to the maintenance dir
    LOW="$RZ/rootfs"
    if [ -f "$RZ/rootfs.sqfs" ]; then
      LOW="$RZ/root-sqfs"; mkdir -p "$LOW"
      is_mounted "$LOW" || mount -t squashfs -o loop,ro "$RZ/rootfs.sqfs" "$LOW" || exit 1
    fi
    # a replaced image (install / rebuild): the loop device still holds the old file -> remount
    if is_mounted "$B/rt-img"; then
      LD=$(PMZ_MNT_TARGET="$B/rt-img" awk 'function u(s,r,i,c,b){b="\134";r="";for(i=1;i<=length(s);i++){c=substr(s,i,4);if(c==b"040"){r=r" ";i+=3}else if(c==b"011"){r=r"\t";i+=3}else if(c==b"012"){r=r"\n";i+=3}else if(c==b"134"){r=r b;i+=3}else r=r substr(s,i,1)}return r} u($2)==ENVIRON["PMZ_MNT_TARGET"]{print $1; exit}' /proc/mounts); LD=${LD##*/}
      BF=$(cat "/sys/block/$LD/loop/backing_file" 2>/dev/null)
      [ "$BF" = "$(readlink -f "$IMG")" ] || rt_umount
    fi
    mkdir -p "$B/rt-img" "$R"
    if ! is_mounted "$B/rt-img"; then
      mount -t squashfs -o loop,ro "$IMG" "$B/rt-img" || { echo "beta-mount: squashfs mount failed for $IMG (kernel $(uname -r))" >&2; exit 1; }
    fi
    is_mounted "$R" || mount -t overlay overlay -o "lowerdir=$B/rt-img:$LOW" "$R" || exit 1
    echo "$R"; exit 0 ;;
  root)   O="lowerdir=$RZ/rootfs,upperdir=$B/upper,workdir=$B/work" ;;
  root24) O="lowerdir=$B/upper:$RZ/rootfs,upperdir=$B/upper24,workdir=$B/work24" ;;
  *) echo "unknown root $N" >&2; exit 1 ;;
esac
is_mounted "$R" || mount -t overlay overlay -o "$O" "$R" || exit 1
is_mounted "$R" || exit 1
echo "$R"
