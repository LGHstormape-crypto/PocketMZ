#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-only
# PocketMZ maintenance commands (used by the settings screen, pocketmz-settings.py).
# Usage: pocketmz-maint.sh info                  version, games, sizes (key=value lines)
#        pocketmz-maint.sh export-saves [dir]    copy every game's saves to dir
#                                                (default /storage/roms/pocketmz-saves/<date-time>)
#        pocketmz-maint.sh clean-copies          remove the regenerable parts of the thin copies
#                                                (rebuilt at the next start; saves, backups, menu
#                                                settings and subset fonts stay)
#        pocketmz-maint.sh find-package          newest pocketmz.tar found: "path<TAB>version"
#        pocketmz-maint.sh update [package]      install that package (or the one found)
#        pocketmz-maint.sh delete-game <id> <dir> <keep-saves|delete-all>
#                                                remove original game, .rpgmz launcher, thin copy
#        pocketmz-maint.sh uninstall             pocketmz-uninstall.sh --yes
# Output: plain lines; the last line is "OK <message>" or "ERROR <message>".
PMZ="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
[ -f "$PMZ/pocketmz-env.sh" ] && . "$PMZ/pocketmz-env.sh"
RZ="${POCKETMZ_DATA:-/storage/pocketmz}"
SAVE_BASE="${POCKETMZ_SAVE_BASE:-/storage/roms/savestates/rpgmz}"
ok() { echo "OK $*"; exit 0; }
fail() { echo "ERROR $*"; exit 1; }
# messages in the system language (zh / ja / en)
[ -z "$POCKETMZ_UI_LANG" ] && . /etc/profile >/dev/null 2>&1   # get_setting
UL="${POCKETMZ_UI_LANG:-$(get_setting system.language 2>/dev/null)}"
T() { case "$UL" in zh*) echo "$1" ;; ja*) echo "$2" ;; *) echo "$3" ;; esac; }
running() {
  if command -v pmz_is_game_running >/dev/null 2>&1; then
    pmz_is_game_running
  else
    local _f
    for _f in /proc/[0-9]*/cmdline; do
      [ -r "$_f" ] || continue
      case "$(tr '\0' ' ' < "$_f" 2>/dev/null)" in
        *pmzrun.js*|*/opt/nwjs/nw*) return 0 ;;
      esac
    done
    if [ ! -d /proc/1 ]; then
      pidof nw >/dev/null 2>&1 && return 0
      command -v pgrep >/dev/null 2>&1 && pgrep -f '[p]mzrun\.js' >/dev/null 2>&1 && return 0
    fi
    return 1
  fi
}

ver_gt() {
  # Natural numeric segment compare (e.g. 2026.12.21.10 > 2026.12.21.9)
  local a b ah bh
  a="${1#v}"; b="${2#v}"
  while [ -n "$a" ] || [ -n "$b" ]; do
    ah="${a%%.*}"; [ "$a" = "$ah" ] && a="" || a="${a#*.}"
    bh="${b%%.*}"; [ "$b" = "$bh" ] && b="" || b="${b#*.}"
    ah=$(printf '%s' "$ah" | sed 's/[^0-9].*$//'); [ -n "$ah" ] || ah=0
    bh=$(printf '%s' "$bh" | sed 's/[^0-9].*$//'); [ -n "$bh" ] || bh=0
    # Strip leading zeros to avoid octal interpretation in POSIX arithmetic
    ah=$(printf '%s' "$ah" | sed 's/^0*\([0-9]\)/\1/')
    bh=$(printf '%s' "$bh" | sed 's/^0*\([0-9]\)/\1/')
    [ "$ah" -gt "$bh" ] 2>/dev/null && return 0
    [ "$ah" -lt "$bh" ] 2>/dev/null && return 1
  done
  return 1
}

pmz_list_roms_roots() {
  local _cand _norm _seen="|"
  for _cand in "${POCKETMZ_ROMS:-}" /run/sd2/roms /data/roms /storage/roms /userdata/roms /roms /roms2; do
    [ -n "$_cand" ] || continue
    _norm="${_cand%/}"
    [ -d "$_norm" ] || continue
    case "$_seen" in *"|$_norm|"*) continue ;; esac
    _seen="${_seen}${_norm}|"
    printf '%s\n' "$_norm"
  done
}

pmz_list_save_bases() {
  local _cand _norm _seen="|" _r
  if [ -n "${SAVE_BASE:-}" ]; then
    _norm="${SAVE_BASE%/}"
    if [ -d "$_norm" ]; then
      _seen="${_seen}${_norm}|"
      printf '%s\n' "$_norm"
    fi
  fi
  if command -v pmz_detect_storage_vols >/dev/null 2>&1; then
    local _prev_slots="${POCKETMZ_BACKUP_SLOTS:-}" _prev_binds="${POCKETMZ_BACKUP_BINDS:-}"
    pmz_detect_storage_vols "" "${SAVE_BASE:-/storage/roms/savestates/rpgmz}" >/dev/null 2>&1 || true
    local _vb="${POCKETMZ_BACKUP_BINDS:-}"
    export POCKETMZ_BACKUP_SLOTS="$_prev_slots" POCKETMZ_BACKUP_BINDS="$_prev_binds"
    if [ -n "$_vb" ]; then
      local _old_ifs="$IFS"; IFS='|'
      for _item in $_vb; do
        _cand="${_item#*=}"; _norm="${_cand%/}"
        [ -n "$_norm" ] && [ -d "$_norm" ] || continue
        case "$_seen" in *"|$_norm|"*) continue ;; esac
        _seen="${_seen}${_norm}|"
        printf '%s\n' "$_norm"
      done
      IFS="$_old_ifs"
    fi
  fi
  while IFS= read -r _r; do
    _norm="$_r/savestates/rpgmz"
    [ -d "$_norm" ] || continue
    case "$_seen" in *"|$_norm|"*) continue ;; esac
    _seen="${_seen}${_norm}|"
    printf '%s\n' "$_norm"
  done <<EOF_RR
$(pmz_list_roms_roots)
EOF_RR
}

canon_path() {
  if command -v readlink >/dev/null 2>&1; then
    readlink -f "$1" 2>/dev/null && return 0
  fi
  python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$1" 2>/dev/null
}

rm_covers_literal() {
  local lib_dir="$1" gid="$2"
  python3 - "$lib_dir" "$gid" <<'PY' 2>/dev/null || true
import os, sys
lib_dir, gid = sys.argv[1], sys.argv[2]
prefix = gid + "-"
for sub in ("covers", "thumbs"):
    d = os.path.join(lib_dir, sub)
    if not os.path.isdir(d):
        continue
    for fn in os.listdir(d):
        if fn.startswith(prefix) and fn.endswith(".png"):
            try:
                os.unlink(os.path.join(d, fn))
            except OSError:
                pass
PY
}

# where a downloaded / copied package may be
ROMS_BASE="${POCKETMZ_ROMS:-/storage/roms}"
pkg_version() { { tar -xOf "$1" VERSION 2>/dev/null || tar -xOf "$1" ./VERSION 2>/dev/null; } | head -1 | tr -d '\r'; }

safe_title() {
  python3 - "$1" <<'PY' 2>/dev/null || printf '%s\n' "game"
import re, sys
s = re.sub(r'[\\/:*?"<>|\x00-\x1f\x7f]', "_", sys.argv[1]).lstrip(" ").rstrip(" .")
out = []
for ch in s:
    if len(out) >= 40:
        break
    out.append(ch)
res = "".join(out).rstrip(" .")
print(res or "game")
PY
}

title_of() {   # title of a game id from the menu library, else the id
  python3 - "$RZ/launcher/library/library.json" "$1" 2>/dev/null <<'PY' || echo "$1"
import json, sys
try:
    for g in json.load(open(sys.argv[1], encoding="utf-8"))["games"]:
        if g["id"] == sys.argv[2]:
            print(g["title"]); break
    else:
        print(sys.argv[2])
except Exception:
    print(sys.argv[2])
PY
}

case "$1" in
  info)
    echo "version=$(cat "$PMZ/VERSION" 2>/dev/null || echo ?)"
    echo "games=$(ls -1d "$RZ"/games/*/game 2>/dev/null | wc -l)"
    n=$(
      {
        for s in "$SAVE_BASE"/*/save; do
          if [ -d "$s" ] && [ -n "$(ls -A "$s" 2>/dev/null)" ]; then
            _p="${s%/save}"
            printf '%s\n' "${_p##*/}"
          fi
        done
        for g in "$RZ"/games/*/game; do
          [ -d "$g" ] || continue
          _p="${g%/game}"
          id="${_p##*/}"
          for s in "$g/save" "$g/www/save"; do
            [ -d "$s" ] && [ -n "$(ls -A "$s" 2>/dev/null)" ] && printf '%s\n' "$id"
          done
        done
      } | sort -u | wc -l
    )
    echo "withSaves=$n"
    echo "dataSize=$(du -sh "$RZ/games" 2>/dev/null | cut -f1)"
    echo "free=$(df -h "$RZ" 2>/dev/null | awk 'NR==2{print $4}')"
    ok info ;;

  export-saves)
    DEST="${2:-$ROMS_BASE/pocketmz-saves/$(date +%Y%m%d-%H%M%S)}"
    n=0
    fail_cnt=0
    _pmz_vol_tag() {
      case "$1" in
        /run/sd2/*|/run/sd2) echo sd2 ;;
        /data/*|/data) echo data ;;
        /storage/*|/storage) echo storage ;;
        /userdata/*|/userdata) echo userdata ;;
        /roms/*|/roms) echo roms ;;
        /roms2/*|/roms2) echo roms2 ;;
        *)
          _p="${1%/}"
          _vt=$(printf '%s' "${_p##*/}" | tr -cd 'A-Za-z0-9_-')
          printf '%s\n' "${_vt:-vol}" ;;
      esac
    }
    while IFS= read -r sb; do
      [ -n "$sb" ] && [ -d "$sb" ] || continue
      vtag=$(_pmz_vol_tag "$sb")
      for s in "$sb"/*/save; do
        [ -d "$s" ] && [ -n "$(ls -A "$s" 2>/dev/null)" ] || continue
        _p="${s%/save}"
        id="${_p##*/}"
        t=$(safe_title "$(title_of "$id")")
        dst_s="$DEST/$id $t"
        [ -d "$dst_s" ] && dst_s="$DEST/$id $t [$vtag]"
        if [ ! -d "$dst_s" ]; then
          if mkdir -p "$dst_s" && cp -r "$s/." "$dst_s/"; then
            n=$((n + 1))
          else
            fail_cnt=$((fail_cnt + 1))
            rmdir "$dst_s" 2>/dev/null || true
          fi
        fi
        bk="$_p/save-backups"
        if [ -d "$bk" ] && [ -n "$(ls -A "$bk" 2>/dev/null)" ]; then
          dst_bk="$DEST/save-backups/$id $t"
          [ -d "$dst_bk" ] && dst_bk="$DEST/save-backups/$id $t [$vtag]"
          if [ ! -d "$dst_bk" ]; then
            if ! (mkdir -p "$dst_bk" && cp -r "$bk/." "$dst_bk/"); then
              fail_cnt=$((fail_cnt + 1))
              rmdir "$dst_bk" 2>/dev/null || true
            fi
          fi
        fi
      done
      # Also capture cross-card backup-only folders (no live save/ on that card)
      for bk in "$sb"/*/save-backups; do
        [ -d "$bk" ] && [ -n "$(ls -A "$bk" 2>/dev/null)" ] || continue
        _p="${bk%/save-backups}"
        _sib_s="$_p/save"
        [ -d "$_sib_s" ] && [ -n "$(ls -A "$_sib_s" 2>/dev/null)" ] && continue
        id="${_p##*/}"
        t=$(safe_title "$(title_of "$id")")
        dst_bk="$DEST/save-backups/$id $t"
        [ -d "$dst_bk" ] && dst_bk="$DEST/save-backups/$id $t [$vtag]"
        if [ ! -d "$dst_bk" ]; then
          if ! (mkdir -p "$dst_bk" && cp -r "$bk/." "$dst_bk/"); then
            fail_cnt=$((fail_cnt + 1))
            rmdir "$dst_bk" 2>/dev/null || true
          fi
        fi
      done
    done <<EOF_SB
$(pmz_list_save_bases)
EOF_SB
    for g in "$RZ"/games/*/game; do
      [ -d "$g" ] || continue
      _p="${g%/game}"
      id="${_p##*/}"
      for s in "$g/save" "$g/www/save"; do
        [ -d "$s" ] && [ -n "$(ls -A "$s" 2>/dev/null)" ] || continue
        t=$(safe_title "$(title_of "$id")")
        dst_s="$DEST/$id $t"
        [ -d "$dst_s" ] && dst_s="$DEST/$id $t [local]"
        if [ ! -d "$dst_s" ]; then
          if mkdir -p "$dst_s" && cp -r "$s/." "$dst_s/"; then
            n=$((n + 1))
          else
            fail_cnt=$((fail_cnt + 1))
            rmdir "$dst_s" 2>/dev/null || true
          fi
        fi
      done
    done
    if [ "$fail_cnt" -gt 0 ]; then
      fail "$(T "导出完成但有 $fail_cnt 项读取失败（可能存在坏簇，已导出 $n 个游戏到 $DEST）" "$DEST への書き出しで $fail_cnt 件の読み取り失敗（$n 本書き出し済み）" "exported $n games to $DEST with $fail_cnt I/O failures")"
    fi
    [ "$n" -gt 0 ] || ok "$(T "没有可导出的存档" "書き出すセーブがありません" "no saves to export")"
    ok "$(T "已导出 $n 个游戏的存档到 $DEST" "$n 本のセーブを $DEST に書き出しました" "$n games -> $DEST")" ;;

  clean-copies)
    running && fail "$(T "有游戏正在运行，请先退出" "ゲームが実行中です。先に終了してください" "a game is running")"
    n=0
    for g in "$RZ"/games/*/game; do
      [ -d "$g" ] || continue
      case "$g" in "$RZ"/games/*/game) ;; *) continue ;; esac
      for w in "" "www/"; do
        for x in index.html css js data; do
          [ -e "$g/$w$x" ] && rm -rf "${g:?}/$w$x"
        done
        # symlinks to the original game's asset folders
        find "$g/$w" -maxdepth 1 -type l -exec rm -f {} + 2>/dev/null
      done
      n=$((n + 1))
    done
    ok "$(T "已清理 $n 个游戏副本（下次启动时自动重建）" "$n 本のコピーを整理しました（次回起動時に再作成）" "$n copies cleaned (rebuilt at the next start)")" ;;

  find-package)
    best=""; bestv=""
    for p in \
      "$ROMS_BASE/ports/PocketMZ/pocketmz.tar" \
      "$RZ/pocketmz.tar" \
      "/storage/roms/ports/PocketMZ/pocketmz.tar" \
      "/storage/downloads/pocketmz.tar" \
      "/userdata/roms/ports/PocketMZ/pocketmz.tar" \
      "/roms/ports/PortMaster/PocketMZ/pocketmz.tar" \
      "/roms/ports/PocketMZ/pocketmz.tar" \
      "/roms2/ports/PocketMZ/pocketmz.tar" \
      "/mnt/mmc/MUOS/PortMaster/PocketMZ/pocketmz.tar" \
      "/mnt/sdcard/Ports/PocketMZ/pocketmz.tar"; do
      [ -f "$p" ] || continue
      v=$(pkg_version "$p"); [ -n "$v" ] || continue
      if [ -z "$best" ] || ver_gt "$v" "$bestv"; then best="$p"; bestv="$v"; fi
    done
    [ -n "$best" ] || fail "$(T "没有找到安装包：请把 pocketmz.tar 放到 roms/ports/PocketMZ/ 或 downloads/" "パッケージがありません：pocketmz.tar を roms/ports/PocketMZ/ か downloads/ に置いてください" "no package (put pocketmz.tar in roms/ports/PocketMZ/ or downloads/)")"
    printf '%s\t%s\n' "$best" "$bestv"
    ok "found" ;;

  update)
    running && fail "$(T "有游戏正在运行，请先退出" "ゲームが実行中です。先に終了してください" "a game is running")"
    PKG="$2"
    [ -n "$PKG" ] || PKG=$(bash "$0" find-package | head -1 | cut -f1)
    [ -f "$PKG" ] || fail "$(T "没有找到安装包" "パッケージがありません" "no package")"
    v=$(pkg_version "$PKG"); [ -n "$v" ] || fail "$(T "不是 PocketMZ 安装包：$PKG" "PocketMZ のパッケージではありません：$PKG" "not a PocketMZ package: $PKG")"
    NEW="${RZ}-new"
    INST_LOG="${RZ}-install.log"
    rm -rf "${NEW:?}"; mkdir -p "$NEW"
    tar -xf "$PKG" -C "$NEW" || { rm -rf "${NEW:?}"; fail "$(T "解压失败：$PKG" "展開に失敗しました：$PKG" "could not unpack $PKG")"; }
    if sh "$NEW/pocketmz-install.sh" --menu > "$INST_LOG" 2>&1; then
      rm -rf "${NEW:?}"; ok "$(T "已更新到 $v，下次启动生效" "$v に更新しました（次回起動から）" "updated to $v")"
    fi
    rm -rf "${NEW:?}"; fail "$(T "安装失败，详见 $INST_LOG" "インストールに失敗しました。$INST_LOG を参照" "install failed, see $INST_LOG")" ;;

  delete-game)
    running && fail "$(T "有游戏正在运行，请先退出" "ゲームが実行中です。先に終了してください" "a game is running")"
    ID="$2"; GDIR="${3%/}"; SMODE="${4:-keep-saves}"
    [ -n "$ID" ] || fail "$(T "缺少游戏 ID" "ゲーム ID がありません" "missing game id")"
    case "$ID" in ""|.|..|*/*) fail "invalid id: $ID" ;; esac
    case "$SMODE" in keep-saves|delete-all) ;; *) fail "invalid mode: $SMODE" ;; esac
    ROMS_ROOT="${POCKETMZ_ROMS:-/storage/roms}"
    ROMS_ROOT="${ROMS_ROOT%/}"
    if [ -n "$GDIR" ]; then
      case "$GDIR" in
        ..|../*|*/..|*/../*) fail "invalid dir: $GDIR" ;;
      esac
      CGDIR=$(canon_path "$GDIR")
      [ -n "$CGDIR" ] || CGDIR="$GDIR"
      _allowed=0
      while IFS= read -r _rr; do
        _crr=$(canon_path "$_rr")
        [ -n "$_crr" ] || _crr="$_rr"
        case "$CGDIR" in
          "$_crr"/rpgmaker/*|"$_crr"/easyrpg/*) _allowed=1; break ;;
        esac
      done <<EOF_AR
$(pmz_list_roms_roots)
EOF_AR
      if [ "$_allowed" != 1 ]; then
        fail "$(T "拒绝删除非游戏目录：$GDIR" "対象外のフォルダは削除できません：$GDIR" "refusing to delete outside rpgmaker/easyrpg: $GDIR")"
      fi
    fi
    if [ "$SMODE" = keep-saves ]; then
      for s in "$RZ/games/$ID/game/save" "$RZ/games/$ID/game/www/save"; do
        if [ -d "$s" ] && [ -n "$(ls -A "$s" 2>/dev/null)" ]; then
          mkdir -p "$SAVE_BASE/$ID/save"
          for sf in "$s"/* "$s"/.[!.]*; do [ -e "$sf" ] && [ ! -e "$SAVE_BASE/$ID/save/${sf##*/}" ] && cp -r "$sf" "$SAVE_BASE/$ID/save/"; done
        fi
      done
    else
      while IFS= read -r sb; do
        [ -n "$sb" ] && [ -d "$sb/${ID}" ] && rm -rf "${sb:?}/${ID:?}"
      done <<EOF_DSB
$(pmz_list_save_bases)
EOF_DSB
      rm -rf "${SAVE_BASE:?}/${ID:?}"
    fi
    if [ -n "$GDIR" ] && [ -d "$GDIR" ]; then
      rm -rf "$GDIR"
      parent="${GDIR%/*}"
      _cpar=$(canon_path "$parent")
      while IFS= read -r _rr; do
        _crr=$(canon_path "$_rr")
        [ -n "$_crr" ] || _crr="$_rr"
        case "$_cpar" in "$_crr"/rpgmaker/*) rmdir "$parent" 2>/dev/null || true; break ;; esac
      done <<EOF_PR
$(pmz_list_roms_roots)
EOF_PR
    fi
    rm -rf "${RZ:?}/games/${ID:?}"
    rm_covers_literal "$RZ/launcher/library" "$ID"
    if [ "$SMODE" = keep-saves ]; then
      ok "$(T "已删除游戏与副本；存档保留在 roms/savestates/rpgmz/$ID/" "ゲームとコピーを削除しました（セーブは roms/savestates/rpgmz/$ID/ に保持）" "deleted game; saves kept in roms/savestates/rpgmz/$ID/")"
    else
      ok "$(T "已彻底删除游戏、副本与全部存档" "ゲーム・コピー・セーブをすべて削除しました" "deleted game and saves")"
    fi ;;

  uninstall)
    running && fail "$(T "有游戏正在运行，请先退出" "ゲームが実行中です。先に終了してください" "a game is running")"
    UNINST_LOG="/tmp/pocketmz-uninstall.log"
    bash "$PMZ/pocketmz-uninstall.sh" --yes > "$UNINST_LOG" 2>&1 && ok "$(T "已卸载；存档保留在 $SAVE_BASE" "削除しました。セーブは $SAVE_BASE に残しています" "removed; saves kept in $SAVE_BASE")"
    fail "$(T "卸载失败，详见 $UNINST_LOG" "削除に失敗しました。$UNINST_LOG を参照" "see $UNINST_LOG")" ;;

  *) sed -n '3,12p' "$0"; exit 1 ;;
esac
