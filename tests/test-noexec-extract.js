'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const repo = path.resolve(__dirname, '..');
const files = [
  'scripts/ports/PocketMZ.sh',
  'scripts/pocketmz-menu.sh',
  'scripts/pocketmz-run.sh',
  'beta/run-pmzrun.sh',
  'scripts/pocketmz-install.sh',
];

// 1. Static check: PocketMZ.sh self-heals +x and none of the launch chain uses bare script exec or -x guards on packaged .sh
const entryText = fs.readFileSync(path.join(repo, 'scripts/ports/PocketMZ.sh'), 'utf8');
assert(entryText.includes('chmod +x "$0" "$PKG/data"/*.sh'), 'PocketMZ.sh must self-heal +x');

for (const rel of files) {
  const lines = fs.readFileSync(path.join(repo, rel), 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    // Reject [ -x ".../*.sh" ] or [ ! -x ".../*.sh" ] on packaged runtime scripts
    assert(!/\[\s*!?\s*-x\s+"[^"]*(?:pocketmz-|run-pmzrun|beta-mount|beta-version)[^"]*\.sh"/.test(line),
      `${rel}:${i + 1}: avoid -x check on packaged script: ${trimmed}`);
    // Reject bare direct execution of packaged .sh (must use bash/sh/source/.)
    const bare = /^\s*"\$(?:PMZ|RZ|B)\/[^"]*\.sh"/.test(line)
      || /\$\(\s*"\$(?:PMZ|RZ|B)\/[^"]*\.sh"/.test(line)
      || /&&\s*"\$(?:PMZ|RZ|B)\/[^"]*\.sh"/.test(line)
      || /exec\s+"\$RZ\/pocketmz-chroot\.sh"/.test(line);
    assert(!bare, `${rel}:${i + 1}: packaged .sh must be invoked via bash/sh: ${trimmed}`);
  });
}

// 2. Dynamic check: simulate Windows extract (0644 on all .sh) using Git Bash when available
let bashBin = 'bash';
if (process.platform === 'win32') {
  const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  bashBin = fs.existsSync(gitBash) ? gitBash : '';
}

if (bashBin) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-noexec-'));
  try {
    const dataDir = path.join(tmp, 'PocketMZ', 'data');
    fs.mkdirSync(path.join(dataDir, 'beta'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'ports'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'PocketMZ', 'logs'), { recursive: true });

    const dstEntry = path.join(tmp, 'PocketMZ.sh');
    fs.copyFileSync(path.join(repo, 'scripts/ports/PocketMZ.sh'), dstEntry);
    const marker = path.join(tmp, 'ran.ok').replace(/\\/g, '/');
    const dstEnv = path.join(dataDir, 'pocketmz-env.sh');
    const dstMenu = path.join(dataDir, 'pocketmz-menu.sh');
    const dstDummy = path.join(dataDir, 'beta', 'beta-version.sh');
    fs.writeFileSync(dstEnv, '#!/bin/sh\nexport POCKETMZ_DATA="${POCKETMZ_PKG}/data"\n');
    fs.writeFileSync(dstMenu, `#!/bin/bash\necho "MENU_OK" > "${marker}"\n`);
    fs.writeFileSync(dstDummy, '#!/bin/sh\necho 2026\n');

    for (const f of [dstEntry, dstEnv, dstMenu, dstDummy]) {
      fs.chmodSync(f, 0o644);
    }

    execFileSync(bashBin, [dstEntry.replace(/\\/g, '/')], {
      env: Object.assign({}, process.env, {
        PMZ_SKIP_PREFLIGHT: '1',
        PMZ_BANANA_DUAL: '0',
      }),
      stdio: 'pipe',
      timeout: 15000,
    });
    assert(fs.existsSync(marker), 'stub pocketmz-menu.sh did not run from 0644 extract');
    assert.strictEqual(fs.readFileSync(marker, 'utf8').trim(), 'MENU_OK');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log('test-noexec-extract: ok');
