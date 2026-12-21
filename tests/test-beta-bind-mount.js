#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const RUN_PMZRUN = path.join(REPO, 'beta', 'run-pmzrun.sh');

function findSh() {
  const candidates = [
    process.env.SH,
    'sh',
    'C:\\Program Files\\Git\\bin\\sh.exe',
  ].filter(Boolean);
  for (const cmd of candidates) {
    try {
      execFileSync(cmd, ['-c', 'true'], { stdio: 'ignore' });
      return cmd;
    } catch (_) {}
  }
  return null;
}

// 1. Verify run-pmzrun.sh dynamically iterates $RZ/beta/pmzrt/*.js and does not hardcode only memguard.js
const src = fs.readFileSync(RUN_PMZRUN, 'utf8');
assert(!src.includes('\r\n'), 'beta/run-pmzrun.sh must use LF line endings');
assert(src.includes('"$RZ/beta/pmzrt"/*.js'), 'beta/run-pmzrun.sh must iterate "$RZ/beta/pmzrt"/*.js');
assert(src.includes('overlay.js'), 'beta/run-pmzrun.sh must bind-mount overlay.js');
assert(!/for _ov in overlay\.js pmzrt\/memguard\.js/.test(src), 'legacy hardcoded pmzrt/memguard.js list must be removed');

// 2. Verify all actual beta/pmzrt/*.js modules (including webgl.js, postproc.js, memguard.js) exist in repo
const pmzrtDir = path.join(REPO, 'beta', 'pmzrt');
const pmzrtModules = fs.readdirSync(pmzrtDir).filter(f => f.endsWith('.js')).sort();
for (const req of ['webgl.js', 'postproc.js', 'memguard.js', 'canvas2d.js', 'vfs.js', 'webaudio.js', 'webcompat.js']) {
  assert(pmzrtModules.includes(req), `Missing beta/pmzrt/${req}`);
}

// 3. Execute the extracted bind-mount snippet under POSIX sh with mocked mount/record_mount
const sh = findSh();
if (sh) {
  const m = src.match(/  _pmz_bind_ro\(\) \{[\s\S]*?_pmz_bind_ro "\$RZ\/beta\/pmzrt\/pmzrt\.node" "\$POCKETMZ_ROOT\/opt\/beta\/pmzrt\/pmzrt\.node"/);
  assert(m, 'Could not extract bind-mount block from beta/run-pmzrun.sh');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-bind-test-'));
  try {
    const toPosix = p => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
    const runBindCase = (rz, root, pmzrunEnv) => {
      const logFile = path.join(tmp, 'mounts.log');
      if (fs.existsSync(logFile)) fs.unlinkSync(logFile);
      const script = [
        '#!/bin/sh',
        'set -e',
        `RZ="${toPosix(rz)}"`,
        `POCKETMZ_ROOT="${toPosix(root)}"`,
        `PMZ_PMZRUN="${pmzrunEnv}"`,
        `LOG="${toPosix(logFile)}"`,
        'mount() {',
        '  if [ "$1" = "--bind" ]; then',
        '    printf "BIND:%s->%s\\n" "$2" "$3" >> "$LOG"',
        '  elif [ "$1" = "-o" ]; then',
        '    printf "REMOUNT_RO:%s\\n" "$3" >> "$LOG"',
        '  fi',
        '}',
        'record_mount() { printf "RECORD:%s\\n" "$1" >> "$LOG"; }',
        '_pmz_ensure_chroot_mount() { :; }',
        m[0].replace('bash "$RZ/pocketmz-chroot.sh" mount || exit 1', ':'),
      ].join('\n');
      const scriptPath = path.join(tmp, 'test.sh');
      fs.writeFileSync(scriptPath, script, 'utf8');
      execFileSync(sh, [toPosix(scriptPath)], { stdio: 'pipe' });
      return fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/).filter(Boolean) : [];
    };

    const root = path.join(tmp, 'root');
    fs.mkdirSync(path.join(root, 'opt', 'beta', 'pmzrt'), { recursive: true });
    fs.writeFileSync(path.join(root, 'opt', 'beta', 'pmzrun.js'), '// sqfs pmzrun\n');
    fs.writeFileSync(path.join(root, 'opt', 'beta', 'overlay.js'), '// sqfs overlay\n');
    fs.writeFileSync(path.join(root, 'opt', 'beta', 'pmzrt', 'pmzrt.node'), 'ELF\n');
    for (const mod of pmzrtModules) {
      fs.writeFileSync(path.join(root, 'opt', 'beta', 'pmzrt', mod), `// sqfs ${mod}\n`);
    }

    // Case A: full external overrides (pmzrun.js + overlay.js + pmzrt/*.js + pmzrt.node)
    const rzA = path.join(tmp, 'rzA');
    fs.mkdirSync(path.join(rzA, 'beta', 'pmzrt'), { recursive: true });
    fs.writeFileSync(path.join(rzA, 'beta', 'pmzrun.js'), '// host pmzrun\n');
    fs.writeFileSync(path.join(rzA, 'beta', 'overlay.js'), '// host overlay\n');
    fs.writeFileSync(path.join(rzA, 'beta', 'pmzrt', 'pmzrt.node'), 'ELF-new\n');
    for (const mod of pmzrtModules) {
      fs.writeFileSync(path.join(rzA, 'beta', 'pmzrt', mod), `// host ${mod}\n`);
    }
    const linesA = runBindCase(rzA, root, toPosix(path.join(rzA, 'beta', 'pmzrun.js')));
    const recordedA = linesA.filter(l => l.startsWith('RECORD:')).map(l => l.slice(7));
    const remountedA = linesA.filter(l => l.startsWith('REMOUNT_RO:')).map(l => l.slice(11));
    assert(recordedA.some(p => p.endsWith('/opt/beta/pmzrun.js')), 'pmzrun.js must be bind-mounted');
    assert(recordedA.some(p => p.endsWith('/opt/beta/overlay.js')), 'overlay.js must be bind-mounted');
    assert(recordedA.some(p => p.endsWith('/opt/beta/pmzrt/pmzrt.node')), 'pmzrt.node must be bind-mounted');
    for (const mod of pmzrtModules) {
      const targetSuffix = `/opt/beta/pmzrt/${mod}`;
      assert(recordedA.some(p => p.endsWith(targetSuffix)), `${targetSuffix} must be bind-mounted & recorded`);
      assert(remountedA.some(p => p.endsWith(targetSuffix)), `${targetSuffix} must be remounted ro`);
    }

    // Case B: decoupled single-file hotfix (only pmzrt/webgl.js present, no pmzrun.js)
    const rzB = path.join(tmp, 'rzB');
    fs.mkdirSync(path.join(rzB, 'beta', 'pmzrt'), { recursive: true });
    fs.writeFileSync(path.join(rzB, 'beta', 'pmzrt', 'webgl.js'), '// hotfix webgl\n');
    const linesB = runBindCase(rzB, root, '');
    const recordedB = linesB.filter(l => l.startsWith('RECORD:')).map(l => l.slice(7));
    assert.strictEqual(recordedB.length, 1, 'only webgl.js should be bind-mounted in decoupled hotfix mode');
    assert(recordedB[0].endsWith('/opt/beta/pmzrt/webgl.js'), 'decoupled webgl.js override must succeed without pmzrun.js');

    // Case C: clean baked-in sqfs release (no external files under $RZ/beta/) -> 0 bind-mounts
    const rzC = path.join(tmp, 'rzC');
    fs.mkdirSync(path.join(rzC, 'beta'), { recursive: true });
    const linesC = runBindCase(rzC, root, '');
    assert.strictEqual(linesC.length, 0, 'baked-in sqfs mode with no external files must perform 0 bind-mounts');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log('test-beta-bind-mount: ok (' + pmzrtModules.length + ' pmzrt modules covered)');
