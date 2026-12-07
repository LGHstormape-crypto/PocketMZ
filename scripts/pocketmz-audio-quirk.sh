#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# Runtime PulseAudio stream-follow helper for Anbernic dual-card devices.
# Note: /mnt/vendor/ctrl/setPulseaudio.sh already sets spk/hp sink volumes independently,
# but comments out `pactl move-sink-input`; this helper only migrates active sink-inputs
# to the current Default Sink and unmutes it without touching sink volumes.

[ -d "${PMZ_ANBERNIC_MISC:-/sys/class/anbernic_misc}" ] || exit 0
# Strict RG DS Plus / RK3568 DEEP LP3 V10 whitelist so other Anbernic Stock devices are not affected
_pmz_dt_model="${PMZ_DT_MODEL:-/proc/device-tree/model}"
_pmz_dt_compat="${PMZ_DT_COMPAT:-/proc/device-tree/compatible}"
_pmz_model=""
_pmz_compat=""
[ -r "$_pmz_dt_model" ] && _pmz_model=$(tr '\0' ' ' < "$_pmz_dt_model" 2>/dev/null || true)
[ -r "$_pmz_dt_compat" ] && _pmz_compat=$(tr '\0' ' ' < "$_pmz_dt_compat" 2>/dev/null || true)
if [ "${PMZ_AUDIO_QUIRK_FORCE:-0}" != 1 ]; then
  case "$_pmz_model|$_pmz_compat" in
    *"Rockchip RK3568 DEEP LP3"*|*"rockchip,rk3568-deep-lp3"*|*"RG DS"*) ;;
    *) exit 0 ;;
  esac
fi
command -v pactl >/dev/null 2>&1 || exit 0
if [ -z "${PULSE_SERVER:-}" ] && [ -S /tmp/pulse-socket ]; then
  export PULSE_SERVER="unix:/tmp/pulse-socket"
fi
pactl info >/dev/null 2>&1 || exit 0

get_default_sink() {
  pactl info 2>/dev/null | sed -n 's/^Default Sink: *//p' | head -n 1 | tr -d '\r'
}

move_streams_to_default() {
  _def=$(get_default_sink)
  [ -n "$_def" ] || return 0
  _def_idx=$(pactl list short sinks 2>/dev/null | awk -v name="$_def" '$2==name {print $1; exit}')
  pactl set-sink-mute "$_def" 0 2>/dev/null || true
  for _id in $(pactl list short sink-inputs 2>/dev/null | awk '{print $1}'); do
    _cur_sink=$(pactl list short sink-inputs 2>/dev/null | awk -v id="$_id" '$1==id {print $2}')
    if [ -z "$_def_idx" ] || [ "$_cur_sink" != "$_def_idx" ]; then
      pactl move-sink-input "$_id" "$_def" 2>/dev/null || true
    fi
  done
}

# Initial sync on startup
move_streams_to_default

FIFO="/tmp/pmz-pulse-sub-$$.fifo"
rm -f "$FIFO" 2>/dev/null || true
mkfifo "$FIFO" || exit 1
pactl subscribe > "$FIFO" 2>/dev/null &
SUB_PID=$!

cleanup() {
  kill "$SUB_PID" 2>/dev/null || true
  wait "$SUB_PID" 2>/dev/null || true
  rm -f "$FIFO" 2>/dev/null || true
  exit 0
}
trap cleanup EXIT INT TERM

while IFS= read -r _ev; do
  case "$_ev" in
    *"on server"*|*"on sink-input"*)
      move_streams_to_default
      ;;
  esac
done < "$FIFO"

cleanup
