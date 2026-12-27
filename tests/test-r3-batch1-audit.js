#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');

function findBash() {
  const candidates = process.platform === 'win32'
    ? ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe']
    : ['/bin/bash', 'bash'];
  for (const b of candidates) {
    try {
      execFileSync(b, ['--version'], { stdio: 'ignore' });
      return b;
    } catch (_) {}
  }
  return null;
}

function findPython() {
  const candidates = [process.env.PYTHON, 'python3', 'python'].filter(Boolean);
  for (const cmd of candidates) {
    try {
      execFileSync(cmd, ['--version'], { stdio: 'ignore' });
      return cmd;
    } catch (_) {}
  }
  throw new Error('python3/python not found');
}

function toPosix(p) {
  if (process.platform !== 'win32') return p;
  return p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase());
}

const BASH = findBash();
const PYTHON = findPython();

// 1. LC-2: 00-header.js / PocketMZ_Menu.js inherits POCKETMZ_RENDER_SCALE (including off -> native)
function testMenuRenderScaleDefault() {
  const menuSrc = fs.readFileSync(path.join(REPO, 'patches', 'PocketMZ_Menu.js'), 'utf8');
  assert.ok(menuSrc.includes('envRenderScale'), 'PocketMZ_Menu.js must derive default renderScale from POCKETMZ_RENDER_SCALE');

  function runHeaderWithEnv(envVal, diskJson) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-rs-'));
    const cfgPath = path.join(tmp, 'pocketmz.json');
    if (diskJson !== null) fs.writeFileSync(cfgPath, JSON.stringify(diskJson), 'utf8');
    let applied = null;
    try {
      const hdr = fs.readFileSync(path.join(REPO, 'patches', 'src', 'menu', '00-header.js'), 'utf8');
      const m = hdr.match(/const RS_OPTS =[\s\S]*?if \(typeof window\.PMZ_applyRenderScaleHost === "function"\) window\.PMZ_applyRenderScaleHost\(set\.renderScale\);/);
      assert.ok(m, 'renderScale init block missing in 00-header.js');
      const sandbox = {
        penv: { POCKETMZ_RENDER_SCALE: envVal },
        diskSet: diskJson ? Object.assign({}, diskJson) : {},
        globalThis: {},
        window: { PMZ_applyRenderScaleHost: (v) => { applied = v; } },
        L: { dispFit: 'fit', dispCover: 'cover', dispInteger: 'integer', shaderOff: 'off' },
      };
      vm.runInNewContext(m[0] + '\n__out = set.renderScale;', sandbox);
      return { setVal: sandbox.__out, applied, globalMode: sandbox.globalThis.__pmzRenderScaleMode };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  const r1 = runHeaderWithEnv('native', null);
  assert.strictEqual(r1.setVal, 'native');
  assert.strictEqual(r1.applied, 'native');

  const r2 = runHeaderWithEnv('off', null);
  assert.strictEqual(r2.setVal, 'native', 'legacy off must normalize to native');
  assert.strictEqual(r2.applied, 'native');

  const r3 = runHeaderWithEnv('0.75', null);
  assert.strictEqual(r3.setVal, '0.75');
  assert.strictEqual(r3.applied, '0.75');

  const r4 = runHeaderWithEnv('native', { renderScale: '0.75' });
  assert.strictEqual(r4.setVal, '0.75', 'per-game override must beat global env default');
}

// 2. SH-1..SH-9 static & dynamic shell contracts
function testShellAuditFixes() {
  const runSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-run.sh'), 'utf8');
  const betaRunSh = fs.readFileSync(path.join(REPO, 'beta', 'run-pmzrun.sh'), 'utf8');
  const portSh = fs.readFileSync(path.join(REPO, 'scripts', 'ports', 'PocketMZ.sh'), 'utf8');
  const menuSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-menu.sh'), 'utf8');
  const chrootSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-chroot.sh'), 'utf8');
  const maintSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-maint.sh'), 'utf8');
  const installSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-install.sh'), 'utf8');
  const uninstallSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-uninstall.sh'), 'utf8');
  const mkgameSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-mkgame.sh'), 'utf8');
  const bundleSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-bundle.sh'), 'utf8');
  const bverSh = fs.readFileSync(path.join(REPO, 'beta', 'beta-version.sh'), 'utf8');
  const bmntSh = fs.readFileSync(path.join(REPO, 'beta', 'beta-mount.sh'), 'utf8');

  // SH-1: pmz_cgroup must NOT put parent $$ into cgroup.procs; must cache /tmp/pmz-orig-hw.env
  const cgBlock = runSh.match(/pmz_cgroup\(\) \{[\s\S]*?\n\}/);
  assert.ok(cgBlock, 'pmz_cgroup block missing');
  assert.ok(!cgBlock[0].includes('echo $$ > "$CG/cgroup.procs"'), 'SH-1: pmz_cgroup must not enroll parent $$');
  assert.ok(runSh.includes('PMZ_CG="$CG"') && runSh.includes('echo $$ > "$PMZ_CG/cgroup.procs"'), 'SH-1: child wrapper must enroll into cgroup');
  assert.ok(runSh.includes('/tmp/pmz-orig-hw.env'), 'SH-1: must persist initial hw defaults in /tmp/pmz-orig-hw.env');

  // SH-2: BananaOS dual-screen puts /usr/lib ahead of PortMaster libs
  assert.ok(menuSh.includes('if [ "${PMZ_DUAL_SCREEN:-0}" = 1 ] || [ -n "${SDL_BANANA_PANELS:-}" ]'), 'SH-2: pocketmz-menu.sh must prioritize host /usr/lib on BananaOS');

  // SH-3: sudo -n -E probe + explicit sh/bash + quotes + sys.argv[1]
  assert.ok(portSh.includes('sudo -n -E true') && portSh.includes('exec sudo -n /usr/bin/env'), 'SH-3: PocketMZ.sh must probe sudo -n -E before fallback');
  assert.ok(bverSh.includes('sh "$B/beta-mount.sh"'), 'SH-3: beta-version.sh must invoke beta-mount.sh via sh');
  assert.ok(!bverSh.includes('$(ls '), 'SH-3: beta-version.sh must avoid unquoted $(ls ...)');
  assert.ok(!bmntSh.includes('lowerdir=$B/rt-img:$LOW $R'), 'SH-3: beta-mount.sh must quote overlay paths');
  assert.ok(betaRunSh.includes('mkdir -p "$B/shots"'), 'SH-3: run-pmzrun.sh must quote $B/shots');
  assert.ok(mkgameSh.includes('sh "$PMZ/pocketmz-chroot.sh" mount') && mkgameSh.includes('sh "$PMZ/pocketmz-chroot.sh" run'), 'SH-3: pocketmz-mkgame.sh must call chroot via sh');
  assert.ok(uninstallSh.includes('sh "$RZ/pocketmz-chroot.sh" umount all'), 'SH-3: pocketmz-uninstall.sh must call chroot via sh');
  assert.ok(menuSh.includes('sys.path.insert(0, sys.argv[1])'), 'SH-3: pocketmz-menu.sh must pass vendor path via sys.argv[1]');

  // SH-4: unshare live probe + is_mounted guard + chroot do_umount opt/beta & bluealsa & dead tmp cleanup
  assert.ok(betaRunSh.includes("unshare -m sh -c 'mount --make-rprivate /'"), 'SH-4: run-pmzrun.sh must probe unshare usability');
  assert.ok(betaRunSh.includes('if ! is_mounted "$POCKETMZ_ROOT/opt/beta/shots"'), 'SH-4: run-pmzrun.sh must guard shots bind mount');
  assert.ok(chrootSh.includes('PMZ_BETA_TARGET="$r/opt/beta/"') && chrootSh.includes('tmp/pmz-bluealsa.conf'), 'SH-4: chroot do_umount must unmount opt/beta/* and pmz-bluealsa.conf');
  assert.ok(chrootSh.includes('/tmp/pmz-session-mounts-* /tmp/pmz-launch-*.sh'), 'SH-4: chroot do_umount must prune stale dead-PID temp files');

  // SH-5: no bare pidof node or pidof MainThread anywhere in scripts/ or beta/
  for (const [name, src] of [
    ['pocketmz-env.sh', fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-env.sh'), 'utf8')],
    ['PocketMZ.sh', portSh],
    ['pocketmz-install.sh', installSh],
    ['pocketmz-maint.sh', maintSh],
    ['pocketmz-uninstall.sh', uninstallSh],
  ]) {
    assert.ok(!src.includes('pidof node') && !src.includes('pidof MainThread'), `SH-5: ${name} must not use bare pidof node/MainThread`);
  }

  // SH-6: no basename -- / dirname -- in run/maint/uninstall; no cp -rn / cp -u in run
  assert.ok(!runSh.includes('basename --') && !runSh.includes('dirname --'), 'SH-6: pocketmz-run.sh must use POSIX param expansion');
  assert.ok(!maintSh.includes('basename --') && !maintSh.includes('dirname --'), 'SH-6: pocketmz-maint.sh must use POSIX param expansion');
  assert.ok(!uninstallSh.includes('basename --') && !uninstallSh.includes('dirname --'), 'SH-6: pocketmz-uninstall.sh must use POSIX param expansion');
  assert.ok(runSh.includes('timeout -k 1 1 true'), 'SH-6: pocketmz-run.sh must probe timeout -k');
  assert.ok(!runSh.includes('cp -u ') && !runSh.includes('cp -rn '), 'SH-6: pocketmz-run.sh must not rely on GNU-only cp -u / cp -rn');

  // SH-7: equals form for argparse flags, tr -d '\r' for gset/.rpgmz, quoted env line in run-pmzrun.sh
  assert.ok(runSh.includes('--meta="$meta_json" --id="$ID" --sec="$dt"'), 'SH-7: pocketmz_meta.py args must use = form');
  assert.ok(runSh.includes('--game="$ID" --title="$_probe_title"'), 'SH-7: pocketmz-probe.py args must use = form');
  assert.ok(runSh.includes("tr -cd 'A-Za-z0-9_-'") && betaRunSh.includes("tr -cd 'A-Za-z0-9_-'"), 'SH-7: GAME_LOCALE/GLOC must sanitize spaces/newlines');
  const envLine = betaRunSh.split('\n').find(l => l.includes('PMZ_CHROOT_MOUNTED='));
  assert.ok(envLine, 'exec env line missing in run-pmzrun.sh');
  const unquoted = envLine.match(/(?:^| )([A-Za-z_][A-Za-z0-9_]*=\$[A-Za-z_{])/g);
  assert.strictEqual(unquoted, null, 'SH-7: run-pmzrun.sh exec env line must quote all VAR=$VAR: ' + JSON.stringify(unquoted));

  // SH-8: _notify_pid cleanup, unset _PMZ_ENV_DONE, POCKETMZ_NEED_SYMLINKS=1
  assert.ok(portSh.includes('_notify_pid=$!') && portSh.includes('unset _PMZ_ENV_DONE'), 'SH-8: PocketMZ.sh must kill _notify_pid and unset _PMZ_ENV_DONE');
  assert.ok(installSh.includes('POCKETMZ_NEED_SYMLINKS=1') && installSh.includes('unset POCKETMZ_DATA'), 'SH-8: pocketmz-install.sh must detect rootfs.sqfs and require symlinks');

  // SH-9: bundle relative path, non-empty defaultFps, audio-quirk dedup, mkgame appname guard, quoted maint PKG_PLACES
  assert.ok(bundleSh.includes('PORTS="$(cd "$PORTS" && pwd)"'), 'SH-9: pocketmz-bundle.sh must absolutize PORTS');
  assert.ok(runSh.includes('[ -z "$POCKETMZ_DEFAULT_FPS" ] && [ -n "$_gfps" ] && export POCKETMZ_DEFAULT_FPS="$_gfps"'), 'SH-9: must not export empty POCKETMZ_DEFAULT_FPS');
  assert.ok(portSh.includes('/tmp/pmz-pulse-sub-*.fifo'), 'SH-9: PocketMZ.sh must clean stale audio-quirk FIFOs');
  assert.ok(mkgameSh.includes('""|.|..|*/*) ORIG=""'), 'SH-9: pocketmz-mkgame.sh must reject . / .. / slash in ORIG');
  assert.ok(!maintSh.includes('for p in $PKG_PLACES'), 'SH-9: pocketmz-maint.sh must not word-split PKG_PLACES');

  if (!BASH) return;

  // Dynamic bash tests: SH-6 POSIX game_id + SH-7 CRLF gset + LC-2 renderScale off->native + SH-7 leading-dash meta record
  const mSan = runSh.match(/sanitize_id\(\) \{[\s\S]*?\n\}/);
  const mGid = runSh.match(/game_id\(\) \{[\s\S]*?\n\}/);
  const mGset = runSh.match(/gset\(\) \{[^\n]+\}/);
  assert.ok(mSan && mGid && mGset, 'helper functions missing in pocketmz-run.sh');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-r3-sh-'));
  try {
    // Test CRLF settings.json with gset()
    const crlfSet = path.join(tmp, 'settings.json');
    fs.writeFileSync(crlfSet, '{\r\n  "defaultFps": 60,\r\n  "renderScale": "off"\r\n}\r\n', 'utf8');
    const pyPosix = toPosix(PYTHON);
    const out = execFileSync(BASH, ['-c', `
      python3() { command "${pyPosix}" "$@"; }
      ${mSan[0]}
      ${mGid[0]}
      GSET="${toPosix(crlfSet)}"
      ${mGset[0]}
      game_id "/mnt/mmc/Roms/rpgmaker/GameA/www"
      game_id "/mnt/mmc/Roms/rpgmaker/-Trial- Game/Game"
      rs=$(gset renderScale)
      printf '%s|%d\\n' "$rs" "\${#rs}"
      fps=$(gset defaultFps)
      printf '%s|%d\\n' "$fps" "\${#fps}"
    `], { encoding: 'utf8' }).trim().split(/\r?\n/);
    assert.strictEqual(out[0], 'GameA', 'SH-6: POSIX game_id must resolve parent of www/');
    assert.strictEqual(out[1], '-Trial- Game', 'SH-6: POSIX game_id must handle leading-dash dir name');
    assert.strictEqual(out[2], 'off|3', 'SH-7: gset must strip trailing CR from CRLF settings.json');
    assert.strictEqual(out[3], '60|2', 'SH-7: gset must strip trailing CR from numeric field');

    // Test SH-7: pocketmz_meta.py record with leading-dash ID via --id="$ID"
    const metaJson = path.join(tmp, 'library-meta.json');
    execFileSync(BASH, ['-c', `
      "${pyPosix}" "${toPosix(path.join(REPO, 'scripts', 'pocketmz_meta.py'))}" record --meta="${toPosix(metaJson)}" --id="-体験版- 魔法少女" --sec="42"
    `], { encoding: 'utf8' });
    const metaData = JSON.parse(fs.readFileSync(metaJson, 'utf8'));
    assert.strictEqual(metaData.games['-体験版- 魔法少女'].playSeconds, 42, 'SH-7: leading-dash ID must be recorded via --id=');

    // Test SH-9: pocketmz-bundle.sh relative path resolution
    const relOut = execFileSync(BASH, ['-c', `
      cd "${toPosix(tmp)}"
      PORTS="./rel-out"
      mkdir -p "$PORTS/PocketMZ"
      PORTS="$(cd "$PORTS" && pwd)"
      OUT="$PORTS/PocketMZ/pocketmz.tar"
      echo "$OUT"
    `], { encoding: 'utf8' }).trim();
    assert.ok(path.isAbsolute(relOut) || relOut.startsWith('/'), 'SH-9: relative PORTS must become absolute: ' + relOut);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

testMenuRenderScaleDefault();
testShellAuditFixes();
console.log('[test-r3-batch1-audit] ALL PASS');
