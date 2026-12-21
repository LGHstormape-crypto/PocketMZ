'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const repo = path.resolve(__dirname, '..');
const runPmz = fs.readFileSync(path.join(repo, 'beta/run-pmzrun.sh'), 'utf8');
const chrootSh = fs.readFileSync(path.join(repo, 'scripts/pocketmz-chroot.sh'), 'utf8');

// 1. Static assertions: single mount call, PMZ_CHROOT_MOUNTED handoff, cmp -s skip, pad cache
const mountCalls = runPmz.match(/pocketmz-chroot\.sh"\s+mount\b/g) || [];
assert.strictEqual(mountCalls.length, 1, `Expected exactly 1 pocketmz-chroot.sh mount call site, got ${mountCalls.length}`);
assert(runPmz.includes('_pmz_ensure_chroot_mount()'), 'Missing _pmz_ensure_chroot_mount helper');
assert(runPmz.includes('PMZ_CHROOT_MOUNTED="$_PMZ_CHROOT_DID_MOUNT" exec bash "$RZ/pocketmz-chroot.sh" run'), 'Must pass PMZ_CHROOT_MOUNTED to chroot run');
assert(runPmz.includes('if cmp -s "$1" "$2" 2>/dev/null; then return 0; fi'), '_pmz_bind_ro must skip identical files via cmp -s');
assert(runPmz.includes('_pmz_pad_fp="/tmp/pmz-gamecontrollerdb.fp"'), 'Missing pocketmz-pad.py fingerprint cache');

// 2. Static assertion: pocketmz-chroot.sh run checks PMZ_CHROOT_MOUNTED and key mounts
assert(chrootSh.includes('if [ "${PMZ_CHROOT_MOUNTED:-0}" != 1 ] || ! is_mounted "$ROOT/proc"'), 'chroot run must verify PMZ_CHROOT_MOUNTED and key mounts');
assert(chrootSh.includes('! is_mounted "$ROOT/game"'), 'chroot run must verify $ROOT/game when POCKETMZ_GAME is set');

// 3. Dynamic bash tests (when Git Bash / POSIX sh is available)
let bashBin = 'bash';
if (process.platform === 'win32') {
  const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  bashBin = fs.existsSync(gitBash) ? gitBash : '';
}

if (bashBin) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-startup-opt-'));
  const toPosix = p => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
  try {
    // 3a. Verify _pmz_run_pad_py caches and invalidates on change
    const fakeRz = path.join(tmp, 'rz');
    fs.mkdirSync(fakeRz, { recursive: true });
    const fakePadPy = path.join(fakeRz, 'pocketmz-pad.py');
    fs.writeFileSync(fakePadPy, '# v1\n');
    const padCache = path.join(tmp, 'pad.txt');
    const padFp = path.join(tmp, 'pad.fp');
    const runCount = path.join(tmp, 'pad.count');
    const fnMatch = runPmz.match(/_pmz_pad_sig\(\) \{[\s\S]*?\n\}/);
    assert(fnMatch, 'Could not extract _pmz_pad_sig');
    const testSh = path.join(tmp, 'test-pad.sh');
    fs.writeFileSync(testSh, [
      '#!/bin/sh',
      'set -e',
      `RZ="${toPosix(fakeRz)}"`,
      `PAD_CACHE="${toPosix(padCache)}"`,
      `PAD_FP="${toPosix(padFp)}"`,
      `CNT="${toPosix(runCount)}"`,
      '_pmz_pad_cache="$PAD_CACHE"',
      '_pmz_pad_fp="$PAD_FP"',
      'python3() { echo x >> "$CNT"; echo "cached-map" > "$PAD_CACHE"; printf "%s\\n" "$PAD_CACHE"; }',
      fnMatch[0],
      runPmz.match(/_pmz_run_pad_py\(\) \{[\s\S]*?\n\}/)[0],
      'echo "R1=$(_pmz_run_pad_py)"',
      'echo "R2=$(_pmz_run_pad_py)"',
      'echo "# v2 longer" > "$RZ/pocketmz-pad.py"',
      'echo "R3=$(_pmz_run_pad_py)"',
      'echo "CALLS=$(wc -l < "$CNT" | tr -d " ")"',
    ].join('\n'));
    const out = execFileSync(bashBin, [toPosix(testSh)], { encoding: 'utf8' });
    assert(out.includes('CALLS=2'), `Expected exactly 2 python3 invocations (miss + invalidate), got:\n${out}`);

    // 3b. Verify chroot run skips do_mount when mounted & falls back when missing
    const chrootCase = path.join(tmp, 'test-chroot.sh');
    fs.writeFileSync(chrootCase, [
      '#!/bin/sh',
      'set -e',
      'ROOT=/fake',
      'POCKETMZ_GAME=/fakegame',
      'do_mount() { echo "DID_MOUNT"; }',
      'is_mounted() { [ "$FAKE_MNT" = 1 ]; }',
      'check_run() {',
      '  if [ "${PMZ_CHROOT_MOUNTED:-0}" != 1 ] || ! is_mounted "$ROOT/proc" || { [ -n "$POCKETMZ_GAME" ] && ! is_mounted "$ROOT/game"; }; then',
      '    do_mount',
      '  else',
      '    echo "SKIPPED_MOUNT"',
      '  fi',
      '}',
      'PMZ_CHROOT_MOUNTED=1 FAKE_MNT=1 check_run',
      'PMZ_CHROOT_MOUNTED=1 FAKE_MNT=0 check_run',
      'PMZ_CHROOT_MOUNTED=0 FAKE_MNT=1 check_run',
    ].join('\n'));
    const chOut = execFileSync(bashBin, [toPosix(chrootCase)], { encoding: 'utf8' }).trim().split(/\r?\n/);
    assert.deepStrictEqual(chOut, ['SKIPPED_MOUNT', 'DID_MOUNT', 'DID_MOUNT']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log('test-startup-mount-once: ok');
