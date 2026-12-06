#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# Hardware-specific controller quirks (strictly gated by device-tree + firmware markers).

pmz_apply_quirks() {
  local _misc="${PMZ_QUIRKS_ANBERNIC_MISC:-/sys/class/anbernic_misc}"
  local _dt_model="${PMZ_QUIRKS_DT_MODEL:-/proc/device-tree/model}"
  local _dt_compat="${PMZ_QUIRKS_DT_COMPAT:-/proc/device-tree/compatible}"
  local _js_name="${PMZ_QUIRKS_JS_NAME:-/sys/class/input/js0/device/name}"
  local _input_devs="${PMZ_QUIRKS_INPUT_DEVICES:-/proc/bus/input/devices}"

  [ -d "$_misc" ] || return 0
  [ -z "${SDL_GAMECONTROLLERCONFIG:-}" ] || return 0

  local _model="" _compat=""
  [ -r "$_dt_model" ] && _model=$(tr '\0' ' ' < "$_dt_model" 2>/dev/null || true)
  [ -r "$_dt_compat" ] && _compat=$(tr '\0' ' ' < "$_dt_compat" 2>/dev/null || true)

  case "$_model|$_compat" in
    *"Rockchip RK3568 DEEP LP3 V10"*|*"rockchip,rk3568-deep-lp3-v10"*)
      if grep -qs "ANBERNIC-rk3568-keys" "$_js_name" 2>/dev/null || grep -qs "ANBERNIC-rk3568-keys" "$_input_devs" 2>/dev/null; then
        # Fix Anbernic Stock OS gamecontrollerdb.txt swapping back(310/b6) and guide(312/b8)
        export SDL_GAMECONTROLLERCONFIG="1900b655010000000100000000010000,ANBERNIC-rk3568-keys,a:b0,b:b1,x:b3,y:b2,back:b6,guide:b8,start:b7,leftstick:b9,rightstick:b12,leftshoulder:b4,rightshoulder:b5,lefttrigger:b10,righttrigger:b11,dpup:h0.1,dpleft:h0.8,dpdown:h0.4,dpright:h0.2,leftx:a0,lefty:a1,rightx:a2,righty:a3,platform:Linux,"
      fi
      ;;
  esac
}

pmz_apply_quirks
