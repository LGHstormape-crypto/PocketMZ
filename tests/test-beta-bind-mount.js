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
  const m = src.match(/  if \[ -n "\$PMZ_PMZRUN" \] && \[ "\$PMZ_PMZRUN" != builtin \] && \[ -f "\$PMZ_PMZRUN" \]; then[\s\S]*?\n  fi/);
  assert(m, 'Could not extract bind-mount block from beta/run-pmzrun.sh');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-bind-test-'));
  try {
    const rz = path.join(tmp, 'rz');
    const root = path.join(tmp, 'root');
    fs.mkdirSync(path.join(rz, 'beta', 'pmzrt'), { recursive: true });
    fs.mkdirSync(path.join(root, 'opt', 'beta', 'pmzrt'), { recursive: true });
    fs.writeFileSync(path.join(rz, 'pocketmz-chroot.sh'), '#!/bin/sh\nexit 0\n');
    fs.writeFileSync(path.join(rz, 'beta', 'pmzrun.js'), '// host pmzrun\n');
    fs.writeFileSync(path.join(rz, 'beta', 'overlay.js'), '// host overlay\n');
    fs.writeFileSync(path.join(root, 'opt', 'beta', 'pmzrun.js'), '// sqfs pmzrun\n');
    fs.writeFileSync(path.join(root, 'opt', 'beta', 'overlay.js'), '// sqfs overlay\n');
    for (const mod of pmzrtModules) {
      fs.writeFileSync(path.join(rz, 'beta', 'pmzrt', mod), `// host ${mod}\n`);
      fs.writeFileSync(path.join(root, 'opt', 'beta', 'pmzrt', mod), `// sqfs ${mod}\n`);
    }

    const toPosix = p => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
    const logFile = path.join(tmp, 'mounts.log');
    const script = [
      '#!/bin/sh',
      'set -e',
      `RZ="${toPosix(rz)}"`,
      `POCKETMZ_ROOT="${toPosix(root)}"`,
      `PMZ_PMZRUN="${toPosix(path.join(rz, 'beta', 'pmzrun.js'))}"`,
      `LOG="${toPosix(logFile)}"`,
      'mount() {',
      '  if [ "$1" = "--bind" ]; then',
      '    printf "BIND:%s->%s\\n" "$2" "$3" >> "$LOG"',
      '  elif [ "$1" = "-o" ]; then',
      '    printf "REMOUNT_RO:%s\\n" "$3" >> "$LOG"',
      '  fi',
      '}',
      'record_mount() { printf "RECORD:%s\\n" "$1" >> "$LOG"; }',
      m[0].replace('"$RZ/pocketmz-chroot.sh" mount || exit 1', ':'),
    ].join('\n');
    const scriptPath = path.join(tmp, 'test.sh');
    fs.writeFileSync(scriptPath, script, 'utf8');
    execFileSync(sh, [toPosix(scriptPath)], { stdio: 'pipe' });

    const lines = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/);
    const recorded = lines.filter(l => l.startsWith('RECORD:')).map(l => l.slice(7));
    const remounted = lines.filter(l => l.startsWith('REMOUNT_RO:')).map(l => l.slice(11));
    assert(recorded.some(p => p.endsWith('/opt/beta/pmzrun.js')), 'pmzrun.js must be bind-mounted');
    assert(recorded.some(p => p.endsWith('/opt/beta/overlay.js')), 'overlay.js must be bind-mounted');
    for (const mod of pmzrtModules) {
      const targetSuffix = `/opt/beta/pmzrt/${mod}`;
      assert(recorded.some(p => p.endsWith(targetSuffix)), `${targetSuffix} must be bind-mounted & recorded`);
      assert(remounted.some(p => p.endsWith(targetSuffix)), `${targetSuffix} must be remounted ro`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log('test-beta-bind-mount: ok (' + pmzrtModules.length + ' pmzrt modules covered)');
