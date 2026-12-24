#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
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

function toPosix(p) {
  if (process.platform !== 'win32') return p;
  return p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase());
}

function testStaticContracts() {
  const envSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-env.sh'), 'utf8');
  assert.ok(envSh.includes('pmz_is_game_running()'), 'pocketmz-env.sh must define pmz_is_game_running');
  assert.ok(envSh.includes('MainThread'), 'pmz_is_game_running must detect Node 24 MainThread');

  for (const rel of [
    'scripts/pocketmz-maint.sh',
    'scripts/pocketmz-install.sh',
    'scripts/pocketmz-uninstall.sh',
    'scripts/ports/PocketMZ.sh',
  ]) {
    const src = fs.readFileSync(path.join(REPO, rel), 'utf8');
    assert.ok(src.includes('pmz_is_game_running'), `${rel} must use pmz_is_game_running`);
    assert.ok(src.includes('MainThread'), `${rel} fallback must include MainThread`);
  }

  const maintSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-maint.sh'), 'utf8');
  assert.ok(!maintSh.includes('"$v" \\> "$bestv"'), 'maint must not use ASCII lexicographical version compare');
  assert.ok(maintSh.includes('bash "$0" find-package'), 'maint update must invoke find-package via bash');
  assert.ok(maintSh.includes('bash "$PMZ/pocketmz-uninstall.sh" --yes'), 'maint uninstall must invoke via bash');
  assert.ok(maintSh.includes('rm_covers_literal'), 'maint delete-game must remove covers literally');

  const dsPy = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-launcher-ds.py'), 'utf8');
  assert.ok(!dsPy.includes('"trim-cache"'), 'pocketmz-launcher-ds.py must not invoke nonexistent trim-cache');
  assert.ok(dsPy.includes('"clean-copies"'), 'pocketmz-launcher-ds.py must invoke clean-copies');
  assert.ok(dsPy.includes('res.returncode == 0'), 'pocketmz-launcher-ds.py must check maint exit code');
}

function testBashBehavior() {
  const bash = findBash();
  if (!bash) {
    console.log('[test-maint-and-proc] bash unavailable, skipped dynamic shell checks');
    return;
  }

  // 1. pmz_is_game_running matches MainThread via mocked pidof
  const envPosix = toPosix(path.join(REPO, 'scripts', 'pocketmz-env.sh'));
  const runningOut = execFileSync(bash, ['-c', `
    pidof() { [ "$1" = "MainThread" ]; }
    pgrep() { return 1; }
    . "${envPosix}" >/dev/null 2>&1 || true
    pmz_is_game_running && echo YES || echo NO
  `], { encoding: 'utf8' }).trim();
  assert.strictEqual(runningOut, 'YES', 'pmz_is_game_running must return 0 when MainThread is running');

  const idleOut = execFileSync(bash, ['-c', `
    pidof() { return 1; }
    pgrep() { return 1; }
    . "${envPosix}" >/dev/null 2>&1 || true
    pmz_is_game_running && echo YES || echo NO
  `], { encoding: 'utf8' }).trim();
  assert.strictEqual(idleOut, 'NO', 'pmz_is_game_running must return 1 when no game is running');

  // 2. ver_gt natural numeric comparison
  const maintSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-maint.sh'), 'utf8');
  const mVer = maintSrc.match(/ver_gt\(\) \{[\s\S]*?\n\}/);
  assert.ok(mVer, 'ver_gt function missing in pocketmz-maint.sh');
  const verOut = execFileSync(bash, ['-c', `
    ${mVer[0]}
    ver_gt "2026.12.21.10" "2026.12.21.9" && echo GT1 || echo LE1
    ver_gt "2026.12.21.9" "2026.12.21.10" && echo GT2 || echo LE2
    ver_gt "v2.0" "1.9.9" && echo GT3 || echo LE3
    ver_gt "1.2.3" "1.2.3" && echo GT4 || echo LE4
  `], { encoding: 'utf8' }).trim().split(/\r?\n/);
  assert.deepStrictEqual(verOut, ['GT1', 'LE2', 'GT3', 'LE4']);

  // 3. rm_covers_literal treats [RJ123456] as literal prefix, not glob character class
  const mRm = maintSrc.match(/rm_covers_literal\(\) \{[\s\S]*?\n\}/);
  assert.ok(mRm, 'rm_covers_literal missing in pocketmz-maint.sh');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-maint-cov-'));
  try {
    const covDir = path.join(tmp, 'covers');
    fs.mkdirSync(covDir, { recursive: true });
    fs.writeFileSync(path.join(covDir, '[RJ123456]-1.png'), 'del1');
    fs.writeFileSync(path.join(covDir, '[RJ123456]-2.png'), 'del2');
    fs.writeFileSync(path.join(covDir, 'R-1.png'), 'keep1');
    fs.writeFileSync(path.join(covDir, '1-1.png'), 'keep2');
    const pyCmd = process.platform === 'win32' ? (process.env.PYTHON || 'python') : 'python3';
    const pyAlias = path.basename(pyCmd);
    execFileSync(bash, ['-c', `
      python3() { "${toPosix(pyCmd)}" "$@"; }
      ${mRm[0]}
      rm_covers_literal "${toPosix(tmp)}" "[RJ123456]"
    `], { encoding: 'utf8' });
    const left = fs.readdirSync(covDir).sort();
    assert.deepStrictEqual(left, ['1-1.png', 'R-1.png'], 'only literal [RJ123456]-*.png must be deleted');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

testStaticContracts();
testBashBehavior();
console.log('[test-maint-and-proc] all tests OK');
