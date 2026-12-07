#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const portSh = fs.readFileSync(path.join(REPO, 'scripts', 'ports', 'PocketMZ.sh'), 'utf8');
const envSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-env.sh'), 'utf8');
const mountSh = fs.readFileSync(path.join(REPO, 'beta', 'beta-mount.sh'), 'utf8');

// 1. LF and structural invariants
for (const [rel, txt] of [
  ['scripts/ports/PocketMZ.sh', portSh],
  ['scripts/pocketmz-env.sh', envSh],
  ['beta/beta-mount.sh', mountSh],
]) {
  assert(!txt.includes('\r\n'), `${rel} must use LF`);
}
assert(envSh.includes('pmz_norm_path()'), 'pocketmz-env.sh must define pmz_norm_path');
assert(mountSh.includes('_pmz_norm()'), 'beta-mount.sh must define _pmz_norm');
assert(mountSh.includes('PMZ_MNT_TARGET="$_m" awk') || mountSh.includes('awk -v m="$_m"'), 'beta-mount.sh is_mounted must normalize and exact-match /proc/mounts');

// 2. POSIX sh runtime test (if /bin/sh exists, e.g. Linux / WSL / macOS)
if (fs.existsSync('/bin/sh')) {
  const script = `
set -e
${mountSh.match(/_pmz_norm\(\) \{[\s\S]*?\n\}/)[0]}
test "$(_pmz_norm '//.pocketmz')" = "/.pocketmz"
test "$(_pmz_norm '///storage//pocketmz/')" = "/storage/pocketmz"
test "$(_pmz_norm '/')" = "/"
${envSh.match(/pmz_norm_path\(\) \{[\s\S]*?\n\}/)[0]}
HOME=/
_h=$(pmz_norm_path "$HOME/.pocketmz")
test "$_h" = "/.pocketmz"
`;
  execFileSync('/bin/sh', ['-c', script], { stdio: 'inherit' });
}

console.log('test-path-norm ok');
