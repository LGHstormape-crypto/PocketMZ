#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');

function findBash() {
  const candidates = [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    '/bin/bash',
  ];
  for (const c of candidates) {
    try {
      execFileSync(c, ['--version'], { stdio: 'ignore' });
      return c;
    } catch (_) {}
  }
  return null;
}

function toPosix(p) {
  return p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase());
}

function main() {
  const pocketmzSh = fs.readFileSync(path.join(REPO, 'scripts', 'ports', 'PocketMZ.sh'), 'utf8');
  const runSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-run.sh'), 'utf8');
  const menuSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-menu.sh'), 'utf8');
  const runPmzSh = fs.readFileSync(path.join(REPO, 'beta', 'run-pmzrun.sh'), 'utf8');
  const quirksSh = fs.readFileSync(path.join(REPO, 'beta', 'pmz-quirks.sh'), 'utf8');
  const bundleSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-bundle.sh'), 'utf8');

  assert(pocketmzSh.includes('/storage/roms/ports/PortMaster'), 'PocketMZ.sh must probe ROCKNIX PortMaster path');
  assert(pocketmzSh.includes('/roms/ports/PortMaster'), 'PocketMZ.sh must probe /roms/ports/PortMaster');
  assert(pocketmzSh.includes('BASH_VERSION'), 'PocketMZ.sh must gate control.txt by BASH_VERSION');
  assert(pocketmzSh.includes('declare -F pm_finish'), 'PocketMZ.sh must check pm_finish before calling');
  assert(runSh.includes('SDL_GAMECONTROLLERCONFIG=') && runSh.includes('es_input.cfg'), 'pocketmz-run.sh must preserve external mapping when es_input.cfg is absent');
  assert(menuSh.includes('es_input.cfg'), 'pocketmz-menu.sh must respect es_input.cfg priority');
  assert(runPmzSh.includes('[ -n "$GCDB" ] && [ ! -f "$GCDB" ] && GCDB=""'), 'run-pmzrun.sh must clear nonexistent GCDB');
  assert(runPmzSh.includes('pmz-quirks.sh'), 'run-pmzrun.sh must source pmz-quirks.sh');
  assert(bundleSh.includes('beta/pmz-quirks.sh'), 'pocketmz-bundle.sh must include beta/pmz-quirks.sh');
  const audioQuirkSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-audio-quirk.sh'), 'utf8');
  assert(bundleSh.includes('pocketmz-audio-quirk.sh'), 'pocketmz-bundle.sh must include pocketmz-audio-quirk.sh');
  assert(pocketmzSh.includes('pocketmz-audio-quirk.sh') && pocketmzSh.includes('_pmz_audio_pid'), 'PocketMZ.sh must manage audio quirk daemon lifecycle');
  assert(!audioQuirkSh.includes('set-sink-volume'), 'pocketmz-audio-quirk.sh must not overwrite sink volumes handled by setPulseaudio.sh');
  assert(audioQuirkSh.includes('move-sink-input') && audioQuirkSh.includes('set-sink-mute'), 'pocketmz-audio-quirk.sh must migrate sink-inputs and unmute default sink');
  assert(!pocketmzSh.includes('"_pmz_used_control_txt" = 0 ] && [ -x /mnt/vendor/bin/portsCtrl.dge'), 'PocketMZ.sh must use runtime process probe instead of _pmz_used_control_txt=0');
  assert(pocketmzSh.includes('_pmz_portsctrl_alive'), 'PocketMZ.sh must check /proc/[0-9]*/comm via _pmz_portsctrl_alive');
  const idxSys = pocketmzSh.indexOf('/roms/ports/PortMaster');
  const idxSd = pocketmzSh.indexOf('/mnt/sdcard/Ports/PortMaster');
  const idxScript = pocketmzSh.indexOf('"$SCRIPT_DIR/PortMaster"');
  assert(idxSys > 0 && idxSd > idxSys && idxScript > idxSys, 'system PortMaster paths must precede removable SD / script-local paths');
  assert(quirksSh.includes('Rockchip RK3568 DEEP LP3 V10'), 'pmz-quirks.sh must gate by RG DS Plus device-tree');

  const bash = findBash();
  if (!bash) {
    console.log('test-portmaster-compat ok (static)');
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-pm-test-'));
  try {
    // 1. Test beta/pmz-quirks.sh gating (non-RGDS must NOT trigger; RGDS must trigger)
    const quirksPosix = toPosix(path.join(REPO, 'beta', 'pmz-quirks.sh'));

    const miscDir = path.join(tmp, 'anbernic_misc');
    fs.mkdirSync(miscDir, { recursive: true });
    fs.writeFileSync(path.join(miscDir, 'runapp'), '1\n');
    fs.writeFileSync(path.join(miscDir, 'nds_esckey'), '1\n');

    const dtModelOther = path.join(tmp, 'model_other');
    const dtCompatOther = path.join(tmp, 'compat_other');
    const inputDevs = path.join(tmp, 'input_devs');
    fs.writeFileSync(dtModelOther, 'Hardkernel ODROID-GO Super\0');
    fs.writeFileSync(dtCompatOther, 'hardkernel,odroid-go-super\0');
    fs.writeFileSync(inputDevs, 'N: Name="ANBERNIC-rk3568-keys"\n');

    const outOther = execFileSync(bash, [
      '-c',
      `. "${quirksPosix}"; printf 'CFG=%s\\n' "\${SDL_GAMECONTROLLERCONFIG:-}"`,
    ], {
      env: {
        ...process.env,
        PMZ_QUIRKS_ANBERNIC_MISC: toPosix(miscDir),
        PMZ_QUIRKS_DT_MODEL: toPosix(dtModelOther),
        PMZ_QUIRKS_DT_COMPAT: toPosix(dtCompatOther),
        PMZ_QUIRKS_INPUT_DEVICES: toPosix(inputDevs),
        PMZ_QUIRKS_JS_NAME: toPosix(path.join(tmp, 'no_js_name')),
        SDL_GAMECONTROLLERCONFIG: '',
      },
      encoding: 'utf8',
    });
    assert.strictEqual(outOther.trim(), 'CFG=', 'non-RGDS device tree must not trigger quirks');

    const dtModelRgds = path.join(tmp, 'model_rgds');
    const dtCompatRgds = path.join(tmp, 'compat_rgds');
    fs.writeFileSync(dtModelRgds, 'Rockchip RK3568 DEEP LP3 V10 Board\0');
    fs.writeFileSync(dtCompatRgds, 'rockchip,rk3568-deep-lp3-v10\0rockchip,rk3568\0');

    const outRgds = execFileSync(bash, [
      '-c',
      `. "${quirksPosix}"; printf 'CFG=%s\\n' "\${SDL_GAMECONTROLLERCONFIG:-}"`,
    ], {
      env: {
        ...process.env,
        PMZ_QUIRKS_ANBERNIC_MISC: toPosix(miscDir),
        PMZ_QUIRKS_DT_MODEL: toPosix(dtModelRgds),
        PMZ_QUIRKS_DT_COMPAT: toPosix(dtCompatRgds),
        PMZ_QUIRKS_INPUT_DEVICES: toPosix(inputDevs),
        PMZ_QUIRKS_JS_NAME: toPosix(path.join(tmp, 'no_js_name')),
        SDL_GAMECONTROLLERCONFIG: '',
      },
      encoding: 'utf8',
    });
    assert(outRgds.includes('back:b6,guide:b8,start:b7'), 'RGDS quirks must inject back:b6,guide:b8,start:b7');

    // 2. Test PocketMZ.sh control.txt isolation (HOME / LD_LIBRARY_PATH / fallback cleanup without pm_finish)
    const pmDir = path.join(tmp, 'PortMaster');
    fs.mkdirSync(pmDir, { recursive: true });
    fs.writeFileSync(path.join(pmDir, 'control.txt'), [
      'HOME=/',
      'export LD_LIBRARY_PATH="${LD_LIBRARY_PATH:-}:/usr/lib32"',
      'export SDL_GAMECONTROLLERCONFIG_FILE="/gamecontrollerdb.txt"',
      'get_controls() {',
      '  export LD_LIBRARY_PATH="/tmp/pm-libs:/usr/lib32"',
      '}',
    ].join('\n'));

    const pocketmzSh = fs.readFileSync(path.join(REPO, 'scripts', 'ports', 'PocketMZ.sh'), 'utf8');
    // Extract the control.txt sourcing block and _pmz_portmaster_finish block to test in isolation
    const startIdx = pocketmzSh.indexOf('# Source PortMaster control.txt');
    const endIdx = pocketmzSh.indexOf('# Re-exec as root');
    assert(startIdx >= 0 && endIdx > startIdx, 'control.txt block missing in PocketMZ.sh');
    const sourceBlock = pocketmzSh.slice(startIdx, endIdx);

    const trapStart = pocketmzSh.indexOf('_pmz_cleaned=0');
    const trapEnd = pocketmzSh.lastIndexOf('"$RZ/pocketmz-menu.sh"');
    assert(trapStart >= 0 && trapEnd > trapStart, 'trap block missing in PocketMZ.sh');
    const trapBlock = pocketmzSh.slice(trapStart, trapEnd);

    const fakeProcEmpty = path.join(tmp, 'proc_empty');
    fs.mkdirSync(fakeProcEmpty, { recursive: true });
    const fakePortsCtrl = path.join(tmp, 'fake_portsCtrl.sh');
    const pcLaunchLog = path.join(tmp, 'pc_launch.log');
    fs.writeFileSync(fakePortsCtrl, '#!/bin/sh\necho STARTED >> "' + toPosix(pcLaunchLog) + '"\nsleep 30\n');
    fs.chmodSync(fakePortsCtrl, 0o755);

    const testScript = [
      '#!/bin/bash',
      'SCRIPT_DIR="' + toPosix(tmp) + '"',
      'PORTS_PARENT="' + toPosix(tmp) + '"',
      'HOME="/storage/test-home"',
      'export LD_LIBRARY_PATH="/orig/lib"',
      'pidof() { return 1; }',
      sourceBlock,
      trapBlock,
      'printf "HOME=%s|LD=%s|USED=%s|GCDB=%s|PCPID=%s\\n" "$HOME" "$LD_LIBRARY_PATH" "$_pmz_used_control_txt" "${SDL_GAMECONTROLLERCONFIG_FILE:-}" "${_pmz_portsctrl_pid:+set}"',
      '_pmz_portmaster_finish',
      'printf "RUNAPP=%s|ESCKEY=%s\\n" "$(tr -d "\\n" < "' + toPosix(miscDir) + '/runapp")" "$(tr -d "\\n" < "' + toPosix(miscDir) + '/nds_esckey")"',
    ].join('\n');

    const outPm = execFileSync(bash, ['-c', testScript], {
      env: {
        ...process.env,
        PMZ_PORTMASTER_CONTROLFOLDER: toPosix(pmDir),
        PMZ_ANBERNIC_MISC: toPosix(miscDir),
        PMZ_PROC_ROOT: toPosix(fakeProcEmpty),
        PMZ_PORTSCTRL_BIN: toPosix(fakePortsCtrl),
      },
      encoding: 'utf8',
    });
    assert(outPm.includes('HOME=/storage/test-home|LD=/orig/lib|USED=1|GCDB=/gamecontrollerdb.txt|PCPID=set'), 'HOME/LD restored & portsCtrl started when not alive: ' + outPm);
    assert(outPm.includes('RUNAPP=0|ESCKEY=0'), 'fallback cleanup must reset runapp=0 and nds_esckey=0: ' + outPm);
    assert.strictEqual(fs.readFileSync(pcLaunchLog, 'utf8').trim(), 'STARTED', 'fake portsCtrl must be started once');

    // 2b. When portsCtrl.dge is already alive in /proc/<pid>/comm, must NOT start a duplicate
    const fakeProcAlive = path.join(tmp, 'proc_alive', '9999');
    fs.mkdirSync(fakeProcAlive, { recursive: true });
    fs.writeFileSync(path.join(fakeProcAlive, 'comm'), 'portsCtrl.dge\n');
    const outPmAlive = execFileSync(bash, ['-c', testScript], {
      env: {
        ...process.env,
        PMZ_PORTMASTER_CONTROLFOLDER: toPosix(pmDir),
        PMZ_ANBERNIC_MISC: toPosix(miscDir),
        PMZ_PROC_ROOT: toPosix(path.join(tmp, 'proc_alive')),
        PMZ_PORTSCTRL_BIN: toPosix(fakePortsCtrl),
      },
      encoding: 'utf8',
    });
    assert(outPmAlive.includes('PCPID='), 'must evaluate PCPID: ' + outPmAlive);
    assert(!outPmAlive.includes('PCPID=set'), 'must not start duplicate portsCtrl when already alive: ' + outPmAlive);
    assert.strictEqual(fs.readFileSync(pcLaunchLog, 'utf8').trim(), 'STARTED', 'fake portsCtrl must not be started a second time');

    // 3. Test non-bash / missing control.txt safe fallback
    const shOut = execFileSync(bash, [
      '--posix',
      '-c',
      [
        'unset BASH_VERSION',
        'SCRIPT_DIR="' + toPosix(tmp) + '"',
        'PORTS_PARENT="' + toPosix(tmp) + '"',
        'HOME="/storage/test-home"',
        sourceBlock,
        'printf "USED=%s|HOME=%s\\n" "$_pmz_used_control_txt" "$HOME"',
      ].join('\n'),
    ], {
      env: { ...process.env, PMZ_PORTMASTER_CONTROLFOLDER: toPosix(pmDir) },
      encoding: 'utf8',
    });
    assert(shOut.includes('USED=0|HOME=/storage/test-home'), 'must skip control.txt safely without BASH_VERSION: ' + shOut);

    // 4. Test pocketmz-audio-quirk.sh exits 0 immediately when anbernic_misc is absent
    const audioQuirkPosix = toPosix(path.join(REPO, 'scripts', 'pocketmz-audio-quirk.sh'));
    execFileSync(bash, ['-c', `"${audioQuirkPosix}"`], {
      env: { ...process.env, PMZ_ANBERNIC_MISC: toPosix(path.join(tmp, 'no_anbernic_misc')) },
      encoding: 'utf8',
    });

    console.log('test-portmaster-compat ok (bash)');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main();
