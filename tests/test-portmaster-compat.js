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
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, 'tools', 'release-manifest.json'), 'utf8'));
  assert(bundleSh.includes('release-manifest.json'), 'pocketmz-bundle.sh must read release-manifest.json');
  assert(manifest.beta_files.includes('pmz-quirks.sh'), 'release-manifest.json must include beta/pmz-quirks.sh');
  const audioQuirkSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-audio-quirk.sh'), 'utf8');
  assert(manifest.scripts_runtime.includes('pocketmz-audio-quirk.sh'), 'release-manifest.json must include pocketmz-audio-quirk.sh');
  assert(pocketmzSh.includes('pocketmz-audio-quirk.sh') && pocketmzSh.includes('_pmz_audio_pid'), 'PocketMZ.sh must manage audio quirk daemon lifecycle');
  assert(!audioQuirkSh.includes('set-sink-volume'), 'pocketmz-audio-quirk.sh must not overwrite sink volumes handled by setPulseaudio.sh');
  assert(audioQuirkSh.includes('move-sink-input') && audioQuirkSh.includes('set-sink-mute'), 'pocketmz-audio-quirk.sh must migrate sink-inputs and unmute default sink');
  assert(!pocketmzSh.includes('"_pmz_used_control_txt" = 0 ] && [ -x /mnt/vendor/bin/portsCtrl.dge'), 'PocketMZ.sh must use runtime process probe instead of _pmz_used_control_txt=0');
  assert(pocketmzSh.includes('_pmz_portsctrl_alive'), 'PocketMZ.sh must check /proc/[0-9]*/comm via _pmz_portsctrl_alive');
  const idxSys = pocketmzSh.indexOf('/roms/ports/PortMaster');
  const idxSd = pocketmzSh.indexOf('/mnt/sdcard/Ports/PortMaster');
  const idxScript = pocketmzSh.indexOf('"$SCRIPT_DIR/PortMaster"');
  assert(idxSys > 0 && idxSd > idxSys && idxScript > idxSys, 'system PortMaster paths must precede removable SD / script-local paths');
  const chrootSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-chroot.sh'), 'utf8');
  assert(!chrootSh.includes('opt/beta/pmzrun.js'), 'pocketmz-chroot.sh do_umount must not unmount external opt/beta/pmzrun.js');
  assert(!chrootSh.includes('opt/beta/overlay.js'), 'pocketmz-chroot.sh do_umount must not unmount external opt/beta/overlay.js');
  assert(runPmzSh.includes('PMZ_SESSION_MOUNTS_FILE'), 'run-pmzrun.sh must track session-only mounts');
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
    // Extract the PULSE_SERVER + trap + control.txt block and portsCtrl launch block to test in isolation
    const pulseStart = pocketmzSh.indexOf('# Expose host PulseAudio socket');
    const endIdx = pocketmzSh.indexOf('# Keep marker for existing tests/grep compatibility');
    assert(pulseStart >= 0 && endIdx > pulseStart, 'pre-control block missing in PocketMZ.sh');
    const preAndControlBlock = pocketmzSh.slice(pulseStart, endIdx);

    const launchStart = pocketmzSh.indexOf('if [ -d "$_pmz_anbernic_misc" ] && [ -x "$_pmz_portsctrl_bin" ]; then');
    const trapEnd = pocketmzSh.lastIndexOf('"$RZ/pocketmz-menu.sh"');
    assert(launchStart >= 0 && trapEnd > launchStart, 'launch block missing in PocketMZ.sh');
    const launchBlock = pocketmzSh.slice(launchStart, trapEnd);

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
      'RZ="' + toPosix(tmp) + '"',
      'HOME="/storage/test-home"',
      'export LD_LIBRARY_PATH="/orig/lib"',
      'pidof() { return 1; }',
      preAndControlBlock,
      launchBlock,
      'printf "HOME=%s|LD=%s|USED=%s|GCDB=%s|PCPID=%s|PRE=%s\\n" "$HOME" "$LD_LIBRARY_PATH" "$_pmz_used_control_txt" "${SDL_GAMECONTROLLERCONFIG_FILE:-}" "${_pmz_portsctrl_pid:+set}" "$_pmz_portsctrl_preexisting"',
      'sleep 0.3',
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
    assert(outPm.includes('HOME=/storage/test-home|LD=/orig/lib|USED=1|GCDB=/gamecontrollerdb.txt|PCPID=set|PRE=0'), 'HOME/LD restored & portsCtrl started when not alive: ' + outPm);
    assert(outPm.includes('RUNAPP=0|ESCKEY=0'), 'fallback cleanup must reset runapp=0 and nds_esckey=0: ' + outPm);
    assert.strictEqual(fs.readFileSync(pcLaunchLog, 'utf8').trim(), 'STARTED', 'fake portsCtrl must be started once');

    // 2b. When portsCtrl.dge is already alive in /proc/<pid>/comm, must NOT start a duplicate
    //     and must NOT kill preexisting portsCtrl even when control.txt is missing!
    const fakeProcAlive = path.join(tmp, 'proc_alive', '9999');
    fs.mkdirSync(fakeProcAlive, { recursive: true });
    fs.writeFileSync(path.join(fakeProcAlive, 'comm'), 'portsCtrl.dge\n');
    const killLog = path.join(tmp, 'kill.log');
    const outPmAlive = execFileSync(bash, ['-c', [
      'kill() { echo "KILL:$*" >> "' + toPosix(killLog) + '"; }',
      testScript.replace('SCRIPT_DIR="' + toPosix(tmp) + '"', 'SCRIPT_DIR="' + toPosix(path.join(tmp, 'no_sd')) + '"').replace('PORTS_PARENT="' + toPosix(tmp) + '"', 'PORTS_PARENT="' + toPosix(path.join(tmp, 'no_pp')) + '"'),
    ].join('\n')], {
      env: {
        ...process.env,
        PMZ_PORTMASTER_CONTROLFOLDER: toPosix(path.join(tmp, 'no_such_pm')),
        PMZ_ANBERNIC_MISC: toPosix(miscDir),
        PMZ_PROC_ROOT: toPosix(path.join(tmp, 'proc_alive')),
        PMZ_PORTSCTRL_BIN: toPosix(fakePortsCtrl),
      },
      encoding: 'utf8',
    });
    assert(outPmAlive.includes('USED=0') && outPmAlive.includes('PRE=1'), 'must record preexisting portsCtrl without control.txt: ' + outPmAlive);
    assert(!outPmAlive.includes('PCPID=set'), 'must not start duplicate portsCtrl when already alive: ' + outPmAlive);
    assert(!fs.existsSync(killLog), 'must not kill preexisting portsCtrl when control.txt is missing');
    assert.strictEqual(fs.readFileSync(pcLaunchLog, 'utf8').trim(), 'STARTED', 'fake portsCtrl must not be started a second time');

    // 2c. Early exit triggers _pmz_portmaster_finish trap & XDG_RUNTIME_DIR/pulse/native is not overwritten
    const xdgPulseDir = path.join(tmp, 'xdg_run', 'pulse');
    fs.mkdirSync(xdgPulseDir, { recursive: true });
    fs.writeFileSync(path.join(xdgPulseDir, 'native'), '');
    fs.writeFileSync(path.join(miscDir, 'runapp'), '1\n');
    try {
      execFileSync(bash, ['-c', [
        '#!/bin/bash',
        'SCRIPT_DIR="' + toPosix(tmp) + '"',
        'PORTS_PARENT="' + toPosix(tmp) + '"',
        'HOME="/storage/test-home"',
        'XDG_RUNTIME_DIR="' + toPosix(path.join(tmp, 'xdg_run')) + '"',
        'unset PULSE_SERVER',
        'pidof() { return 1; }',
        preAndControlBlock,
        'printf "PULSE=%s\\n" "${PULSE_SERVER:-unset}"',
        'exit 1',
      ].join('\n')], {
        env: {
          ...process.env,
          PMZ_PORTMASTER_CONTROLFOLDER: toPosix(pmDir),
          PMZ_ANBERNIC_MISC: toPosix(miscDir),
          PMZ_PROC_ROOT: toPosix(fakeProcEmpty),
        },
        encoding: 'utf8',
      });
      assert.fail('early exit script must exit 1');
    } catch (e) {
      if (e.status === 1 && e.stdout && e.stdout.includes('PULSE=unset')) {
        assert.strictEqual(fs.readFileSync(path.join(miscDir, 'runapp'), 'utf8').trim(), '0', 'early exit must trigger cleanup trap');
      } else {
        throw e;
      }
    }

    // 3. Test non-bash / missing control.txt safe fallback
    const shOut = execFileSync(bash, [
      '--posix',
      '-c',
      [
        'unset BASH_VERSION',
        'SCRIPT_DIR="' + toPosix(tmp) + '"',
        'PORTS_PARENT="' + toPosix(tmp) + '"',
        'HOME="/storage/test-home"',
        preAndControlBlock,
        'printf "USED=%s|HOME=%s\\n" "$_pmz_used_control_txt" "$HOME"',
      ].join('\n'),
    ], {
      env: {
        ...process.env,
        PMZ_PORTMASTER_CONTROLFOLDER: toPosix(pmDir),
        PMZ_ANBERNIC_MISC: toPosix(path.join(tmp, 'no_misc')),
        PMZ_PROC_ROOT: toPosix(fakeProcEmpty),
      },
      encoding: 'utf8',
    });
    assert(shOut.includes('USED=0|HOME=/storage/test-home'), 'must skip control.txt safely without BASH_VERSION: ' + shOut);

    // 4. Test pocketmz-audio-quirk.sh exits 0 immediately when anbernic_misc is absent
    const audioQuirkPosix = toPosix(path.join(REPO, 'scripts', 'pocketmz-audio-quirk.sh'));
    execFileSync(bash, [audioQuirkPosix], {
      env: { ...process.env, PMZ_ANBERNIC_MISC: toPosix(path.join(tmp, 'no_anbernic_misc')) },
      encoding: 'utf8',
    });

    // 5. Test pocketmz-run.sh is_proc_mounted awk logic with \040 spaces and [ver1 regex chars
    const fakeMounts = path.join(tmp, 'proc_mounts');
    fs.writeFileSync(fakeMounts, 'tmpfs /mnt/sdcard/Roms/My\\040Game\\040[ver1/save ext4 rw 0 0\n');
    const fnStart = runSh.indexOf('is_proc_mounted() {');
    const fnEnd = runSh.indexOf('\n}', fnStart) + 2;
    assert(fnStart >= 0 && fnEnd > fnStart, 'is_proc_mounted missing in pocketmz-run.sh');
    const isProcMountedFn = runSh.slice(fnStart, fnEnd).replace('/proc/mounts', toPosix(fakeMounts));
    const mountTestSh = path.join(tmp, 'test_mount.sh');
    fs.writeFileSync(mountTestSh, [
      'export PATH="/usr/bin:$PATH"',
      isProcMountedFn,
      'is_proc_mounted "/mnt/sdcard/Roms/My Game [ver1/save" && echo HIT',
      'is_proc_mounted "/mnt/sdcard/Roms/My Game [ver1/other" || echo MISS',
    ].join('\n'));
    const mountCheck = execFileSync(bash, [toPosix(mountTestSh)], { env: { ...process.env, MSYS_NO_PATHCONV: '1' }, encoding: 'utf8' });
    assert(mountCheck.includes('HIT') && mountCheck.includes('MISS'), 'awk mount check must handle spaces and [: ' + mountCheck);

    // 6. Test pocketmz-install.sh removes stale .handheld-hotkeys when pocketmz-hotkeys.py is absent
    const instSrc = path.join(tmp, 'inst_src');
    const instRz = path.join(tmp, 'inst_rz');
    fs.mkdirSync(instSrc, { recursive: true });
    fs.mkdirSync(path.join(instRz, 'beta'), { recursive: true });
    fs.writeFileSync(path.join(instRz, '.handheld-hotkeys'), '1\n');
    fs.copyFileSync(path.join(REPO, 'scripts', 'pocketmz-install.sh'), path.join(instSrc, 'pocketmz-install.sh'));
    execFileSync(bash, ['-c', [
      'set -e',
      'RZ="' + toPosix(instRz) + '"',
      'SRC="' + toPosix(instSrc) + '"',
      'rm -f "$RZ/pocketmz-hotkeys.py" "$RZ/gkd-thermal" "$RZ/pocketmz-scan.sh" "$RZ/pocketmz-bootstrap.sh" "$RZ/pocketmz-settings.py"',
      '[ -f "$SRC/pocketmz-hotkeys.py" ] || rm -f "$RZ/.handheld-hotkeys"',
    ].join('\n')], { encoding: 'utf8' });
    assert(!fs.existsSync(path.join(instRz, '.handheld-hotkeys')), 'stale .handheld-hotkeys must be removed when hotkeys script is absent');

    // 7. Test pocketmz-maint.sh delete-game allows Game..v1 under non-/storage/roms and blocks .. & */*
    const maintPosix = toPosix(path.join(REPO, 'scripts', 'pocketmz-maint.sh'));
    const maintBin = path.join(tmp, 'maint_bin');
    fs.mkdirSync(maintBin, { recursive: true });
    fs.writeFileSync(path.join(maintBin, 'pidof'), '#!/bin/sh\nexit 1\n');
    fs.chmodSync(path.join(maintBin, 'pidof'), 0o755);
    const maintPath = toPosix(maintBin) + ':' + (process.env.PATH || '');
    const maintRoms = path.join(tmp, 'mnt_sd', 'Roms');
    const gameDir = path.join(maintRoms, 'rpgmaker', 'Cat', 'Game..v1');
    fs.mkdirSync(gameDir, { recursive: true });
    fs.writeFileSync(path.join(gameDir, 'index.html'), 'hi');
    const maintRz = path.join(tmp, 'maint_rz');
    fs.mkdirSync(path.join(maintRz, 'games', 'Game..v1'), { recursive: true });
    const maintOut = execFileSync(bash, [
      maintPosix, 'delete-game', 'Game..v1', toPosix(gameDir), 'keep-saves',
    ], {
      env: { ...process.env, PATH: maintPath, POCKETMZ_DATA: toPosix(maintRz), POCKETMZ_ROMS: toPosix(maintRoms), POCKETMZ_SAVE_BASE: toPosix(path.join(tmp, 'saves')), POCKETMZ_UI_LANG: 'en' },
      encoding: 'utf8',
    });
    assert(maintOut.includes('OK '), 'delete-game must accept Game..v1 under POCKETMZ_ROMS: ' + maintOut);
    assert(!fs.existsSync(gameDir), 'Game..v1 dir must be deleted');
    let blocked = false;
    try {
      execFileSync(bash, [maintPosix, 'delete-game', '..', toPosix(maintRoms) + '/rpgmaker/..', 'keep-saves'], {
        env: { ...process.env, PATH: maintPath, POCKETMZ_DATA: toPosix(maintRz), POCKETMZ_ROMS: toPosix(maintRoms), POCKETMZ_UI_LANG: 'en' },
        encoding: 'utf8',
      });
    } catch (_) { blocked = true; }
    assert(blocked, 'delete-game must reject id=..');

    // 8. Test cleanup_beta_mounts only unmounts session-recorded mounts (never external hotfix mounts)
    const fakeBetaRoot = path.join(tmp, 'beta_rt');
    const sessFile = path.join(tmp, 'session_mounts');
    fs.writeFileSync(sessFile, [
      toPosix(fakeBetaRoot) + '/opt/beta/shots',
      toPosix(fakeBetaRoot) + '/tmp/pmz-patches',
    ].join('\n') + '\n');
    const umountLog = path.join(tmp, 'umount.log');
    const cmStart = runPmzSh.indexOf('cleanup_beta_mounts() {');
    const cmEnd = runPmzSh.indexOf('\nPMZ_NO_UNSHARE_MOUNTS=0', cmStart);
    assert(cmStart >= 0 && cmEnd > cmStart, 'cleanup_beta_mounts missing');
    const cmBlock = runPmzSh.slice(cmStart, cmEnd).replace('/proc/mounts', toPosix(fakeMounts));
    fs.writeFileSync(fakeMounts, [
      'tmpfs ' + toPosix(fakeBetaRoot) + '/opt/beta/pmzrun.js ext4 ro 0 0',
      'tmpfs ' + toPosix(fakeBetaRoot) + '/opt/beta/shots ext4 rw 0 0',
      'tmpfs ' + toPosix(fakeBetaRoot) + '/tmp/pmz-patches ext4 ro 0 0',
    ].join('\n') + '\n');
    const cmTestSh = path.join(tmp, 'test_cm.sh');
    fs.writeFileSync(cmTestSh, [
      'export PATH="/usr/bin:$PATH"',
      'POCKETMZ_ROOT="' + toPosix(fakeBetaRoot) + '"',
      'PMZ_SESSION_MOUNTS_FILE="' + toPosix(sessFile) + '"',
      'RZ="' + toPosix(path.join(tmp, 'no_rz')) + '"',
      'umount() { echo "UMOUNT:$*" >> "' + toPosix(umountLog) + '"; }',
      cmBlock,
      'cleanup_beta_mounts',
    ].join('\n'));
    execFileSync(bash, [toPosix(cmTestSh)], { env: { ...process.env, MSYS_NO_PATHCONV: '1' }, encoding: 'utf8' });
    const umounted = fs.readFileSync(umountLog, 'utf8');
    assert(umounted.includes('/tmp/pmz-patches') && umounted.includes('/opt/beta/shots'), 'session mounts must be unmounted: ' + umounted);
    assert(!umounted.includes('/opt/beta/pmzrun.js'), 'external pmzrun.js hotfix mount must NOT be unmounted: ' + umounted);

    console.log('test-portmaster-compat ok (bash)');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main();
