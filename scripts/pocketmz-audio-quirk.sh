#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# Runtime PulseAudio stream-follow & dual-card volume sync for Anbernic dual-card devices.
# Zero-polling: driven by `pactl subscribe`, cleanly exits on SIGTERM/SIGINT.

[ -d "${PMZ_ANBERNIC_MISC:-/sys/class/anbernic_misc}" ] || exit 0
command -v pactl >/dev/null 2>&1 || exit 0
if [ -z "${PULSE_SERVER:-}" ] && [ -S /tmp/pulse-socket ]; then
  export PULSE_SERVER="unix:/tmp/pulse-socket"
fi
pactl info >/dev/null 2>&1 || exit 0

SPK_SINK="${PMZ_SPK_SINK:-alsa_output.1.stereo-fallback}"
HP_SINK="${PMZ_HP_SINK:-alsa_output.0.HiFi__Speaker__sink}"

get_default_sink() {
  pactl info 2>/dev/null | sed -n 's/^Default Sink: *//p' | head -n 1 | tr -d '\r.'
}

get_sink_vol() {
  pactl get-sink-volume "$1" 2>/dev/null | sed -n 's/.* \([0-9][0-9]*\)%.*/\1/p' | head -n 1
}

move_streams_to_default() {
  _def=$(get_default_sink)
  [ -n "$_def" ] || return 0
  pactl set-sink-mute "$_def" 0 2>/dev/null || true
  for _id in $(pactl list short sink-inputs 2>/dev/null | awk '{print $1}'); do
    _cur_sink=$(pactl list short sink-inputs 2>/dev/null | awk -v id="$_id" '$1==id {print $2}')
    [ "$_cur_sink" != "$_def" ] && pactl move-sink-input "$_id" "$_def" 2>/dev/null || true
  done
}

LAST_SPK_VOL=$(get_sink_vol "$SPK_SINK")
LAST_HP_VOL=$(get_sink_vol "$HP_SINK")
LAST_DEF=$(get_default_sink)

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
      _new_def=$(get_default_sink)
      if [ -n "$_new_def" ] && [ "$_new_def" != "$LAST_DEF" ]; then
        LAST_DEF="$_new_def"
      fi
      move_streams_to_default
      ;;
    *"on sink "*)
      _def=$(get_default_sink)
      _spk_v=$(get_sink_vol "$SPK_SINK")
      _hp_v=$(get_sink_vol "$HP_SINK")
      if [ -n "$_spk_v" ] && [ -n "$_hp_v" ]; then
        if [ "$_def" = "$HP_SINK" ] && [ "$_spk_v" != "$LAST_SPK_VOL" ]; then
          LAST_SPK_VOL="$_spk_v"
          if [ "$_hp_v" != "$_spk_v" ]; then
            LAST_HP_VOL="$_spk_v"
            pactl set-sink-volume "$HP_SINK" "${_spk_v}%" 2>/dev/null || true
          fi
        elif [ "$_def" = "$SPK_SINK" ] && [ "$_hp_v" != "$LAST_HP_VOL" ]; then
          LAST_HP_VOL="$_hp_v"
          if [ "$_spk_v" != "$_hp_v" ]; then
            LAST_SPK_VOL="$_hp_v"
            pactl set-sink-volume "$SPK_SINK" "${_hp_v}%" 2>/dev/null || true
          fi
        else
          LAST_SPK_VOL="$_spk_v"
          LAST_HP_VOL="$_hp_v"
        fi
      fi
      ;;
  esac
done < "$FIFO"

cleanup
