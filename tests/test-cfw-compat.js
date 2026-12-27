'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');

function findBash() {
  const candidates = [
    process.env.BASH_BIN,
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'bash',
  ].filter(Boolean);
  for (const b of candidates) {
    try {
      execFileSync(b, ['-c', 'echo ok'], { stdio: 'ignore' });
      return b;
    } catch (_) {}
  }
  return null;
}

function findPython() {
  const candidates = [process.env.PYTHON, 'python3', 'python'].filter(Boolean);
  for (const p of candidates) {
    try {
      execFileSync(p, ['--version'], { stdio: 'ignore' });
      return p;
    } catch (_) {}
  }
  throw new Error('python not found');
}

const BASH = findBash();
const PYTHON = findPython();

// Convert Windows path to MSYS/POSIX path for Git Bash if needed
function toBashPath(p) {
  if (process.platform !== 'win32') return p;
  return p.replace(/\\/g, '/').replace(/^([A-Za-z]):\//, (_, d) => '/' + d.toLowerCase() + '/');
}

// a. CFW paths (KNULLI /userdata, muOS /mnt/union/ROMS, ArkOS /roms2) & POCKETMZ_DATA anti-tmpfs
{
  const envSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-env.sh'), 'utf8');
  assert.ok(envSh.includes('/userdata/roms'), 'pocketmz-env.sh should detect /userdata/roms');
  assert.ok(envSh.includes('/mnt/union/ROMS'), 'pocketmz-env.sh should detect /mnt/union/ROMS');
  assert.ok(envSh.includes('/roms2'), 'pocketmz-env.sh should detect /roms2');
  assert.ok(envSh.includes('/userdata/pocketmz'), 'pocketmz-env.sh should include /userdata/pocketmz');
  assert.ok(envSh.includes('pmz_can_write'), 'pocketmz-env.sh should verify actual write access');

  const pocketSh = fs.readFileSync(path.join(REPO, 'scripts', 'ports', 'PocketMZ.sh'), 'utf8');
  assert.ok(pocketSh.includes('${controlfolder:-}'), 'PocketMZ.sh should honor external $controlfolder');
  assert.ok(pocketSh.includes('/mnt/sdcard/MUOS/PortMaster'), 'PocketMZ.sh should include muOS SD2 PortMaster');
  assert.ok(pocketSh.includes('/mnt/union/ROMS/Ports/PortMaster'), 'PocketMZ.sh should include muOS union PortMaster');
  assert.ok(pocketSh.includes('/userdata/pocketmz'), 'PocketMZ.sh pre-install fallback should check /userdata/pocketmz');
  assert.ok(!pocketSh.includes('POCKETMZ_DATA:-/tmp/pocketmz'), 'PocketMZ.sh must not silently fall back to /tmp/pocketmz');
  assert.ok(pocketSh.includes('squashfs'), 'PocketMZ.sh should preflight check squashfs');

  const runSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-run.sh'), 'utf8');
  assert.ok(!runSh.includes('--no-sandbox --ozone-platform=wayland'), 'pocketmz-run.sh must not hardcode --ozone-platform=wayland');
  assert.ok(runSh.includes('NW_RC=$?'), 'pocketmz-run.sh must propagate NW.js exit code');

  if (BASH) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-cfw-'));
    try {
      const fakeRoms = path.join(tmp, 'ROMS');
      fs.mkdirSync(path.join(fakeRoms, 'rpgmaker', 'TestGame'), { recursive: true });
      const fakePkg = path.join(tmp, 'pkg');
      fs.mkdirSync(fakePkg, { recursive: true });
      const fakeBin = path.join(tmp, 'bin');
      fs.mkdirSync(fakeBin, { recursive: true });
      // Stub ln -s to fail so Linux CI runners also exercise the no-symlink beta-only fallback
      fs.writeFileSync(path.join(fakeBin, 'ln'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      const envBp = toBashPath(path.join(REPO, 'scripts', 'pocketmz-env.sh'));
      const r = spawnSync(BASH, ['-c', `
        export PATH="${toBashPath(fakeBin)}:$PATH" HOME="/nonexistent" POCKETMZ_ROMS="" PORTS_PARENT="${toBashPath(fakeRoms)}" POCKETMZ_PKG="${toBashPath(fakePkg)}" POCKETMZ_DATA="/tmp/pocketmz"
        . "${envBp}"
        printf 'ROMS=%s\nDATA=%s\nSAVE=%s\n' "$POCKETMZ_ROMS" "$POCKETMZ_DATA" "$POCKETMZ_SAVE_BASE"
      `], { encoding: 'utf8', timeout: 30000 });
      assert.strictEqual(r.status, 0, (r.error ? r.error.message : r.stderr));
      assert.ok(r.stdout.includes('ROMS=' + toBashPath(fakeRoms)), 'PORTS_PARENT ROMS should resolve: ' + r.stdout);
      assert.ok(r.stdout.includes('DATA=' + toBashPath(path.join(fakePkg, 'data'))), 'POCKETMZ_DATA=/tmp/pocketmz should upgrade to $POCKETMZ_PKG/data in beta-only mode: ' + r.stdout);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
}

// b. Pure ALSA: no fake PULSE_SERVER, no empty SDL_AUDIODRIVER=, audio-quirk whitelist
{
  const chrootSh = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-chroot.sh'), 'utf8');
  assert.ok(!chrootSh.includes('else _ps="unix:$_xrd/pulse/native"'), 'pocketmz-chroot.sh must NOT invent nonexistent PULSE_SERVER');
  assert.ok(chrootSh.includes('${_ps:+PULSE_SERVER="$_ps"}'), 'pocketmz-chroot.sh must conditionally pass PULSE_SERVER');
  assert.ok(chrootSh.includes('/etc/asound.conf') && chrootSh.includes('.asoundrc'), 'pocketmz-chroot.sh must pass through ALSA configs');

  const betaRunSh = fs.readFileSync(path.join(REPO, 'beta', 'run-pmzrun.sh'), 'utf8');
  assert.ok(!betaRunSh.includes(' SDL_AUDIODRIVER="$SDL_AUDIODRIVER" ') && !betaRunSh.includes(' SDL_AUDIODRIVER=$SDL_AUDIODRIVER '), 'beta/run-pmzrun.sh must not pass empty SDL_AUDIODRIVER=');
  assert.ok(betaRunSh.includes('${SDL_AUDIODRIVER:+SDL_AUDIODRIVER="$SDL_AUDIODRIVER"}'), 'beta/run-pmzrun.sh must conditionally pass SDL_AUDIODRIVER');
  assert.ok(betaRunSh.includes('/mnt/vendor/lib64/libEGL.so.1'), 'beta/run-pmzrun.sh must check /mnt/vendor/lib64/libEGL.so.1');

  if (BASH) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-aq-'));
    try {
      const misc = path.join(tmp, 'anbernic_misc');
      fs.mkdirSync(misc, { recursive: true });
      const dtModel = path.join(tmp, 'model');
      const dtCompat = path.join(tmp, 'compat');
      const binDir = path.join(tmp, 'bin');
      fs.mkdirSync(binDir, { recursive: true });
      const marker = path.join(tmp, 'pactl_called');
      fs.writeFileSync(path.join(binDir, 'pactl'), `#!/bin/sh\necho called > "${toBashPath(marker)}"\nexit 1\n`, { mode: 0o755 });

      // Non-RG DS Plus device must exit 0 BEFORE calling pactl
      fs.writeFileSync(dtModel, 'Anbernic RG35XXSP\0');
      fs.writeFileSync(dtCompat, 'allwinner,sun50i-h700\0');
      const aqBp = toBashPath(path.join(REPO, 'scripts', 'pocketmz-audio-quirk.sh'));
      const r1 = spawnSync(BASH, [aqBp], {
        env: Object.assign({}, process.env, {
          PATH: toBashPath(binDir) + ':' + process.env.PATH,
          PMZ_ANBERNIC_MISC: toBashPath(misc),
          PMZ_DT_MODEL: toBashPath(dtModel),
          PMZ_DT_COMPAT: toBashPath(dtCompat),
        }),
        encoding: 'utf8',
      });
      assert.strictEqual(r1.status, 0);
      assert.strictEqual(fs.existsSync(marker), false, 'audio-quirk must NOT call pactl on non-RG DS Plus model');

      // RG DS Plus device SHOULD proceed to pactl
      fs.writeFileSync(dtModel, 'Rockchip RK3568 DEEP LP3 V10\0');
      fs.writeFileSync(dtCompat, 'rockchip,rk3568-deep-lp3-v10\0');
      const r2 = spawnSync(BASH, [aqBp], {
        env: Object.assign({}, process.env, {
          PATH: toBashPath(binDir) + ':' + process.env.PATH,
          PMZ_ANBERNIC_MISC: toBashPath(misc),
          PMZ_DT_MODEL: toBashPath(dtModel),
          PMZ_DT_COMPAT: toBashPath(dtCompat),
        }),
        encoding: 'utf8',
      });
      assert.strictEqual(r2.status, 0);
      assert.strictEqual(fs.existsSync(marker), true, 'audio-quirk SHOULD call pactl on RG DS Plus model');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
}

// c. FAT32 / exFAT id_schema=2 save dir sanitization (library.py + pocketmz-run.sh + maint.sh)
{
  const longCjk = 'あ'.repeat(90); // 270 UTF-8 bytes (>255 NAME_MAX)
  const pyOut = execFileSync(PYTHON, ['-c', `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("lib", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
cases = [
    "/roms/rpgmaker/あまえんぼ冬(ver2.10)",
    "/roms/rpgmaker/援交少女の夏休み",
    "/roms/rpgmaker/My Game 1.0",
    "/roms/rpgmaker/Game .",
    "/roms/rpgmaker/Game. ",
    "/roms/rpgmaker/Bad:Name*?\\"<>|\\\\",
    "/roms/rpgmaker/Ctrl\\t\\nName",
    "/roms/rpgmaker/" + sys.argv[2],
    "/roms/rpgmaker/   ...  ",
]
print(json.dumps([mod.game_id(c) for c in cases], ensure_ascii=True))
`, path.join(REPO, 'scripts', 'pocketmz-library.py'), longCjk], { encoding: 'utf8' });

  const res = JSON.parse(pyOut);
  assert.strictEqual(res[0], 'あまえんぼ冬(ver2.10)', 'existing CJK short name must remain 100% identical');
  assert.strictEqual(res[1], '援交少女の夏休み', 'existing Japanese short name must remain 100% identical');
  assert.strictEqual(res[2], 'My Game 1.0', 'existing ASCII short name must remain 100% identical');
  assert.strictEqual(res[3], 'Game', '"Game ." must strip trailing space and dot');
  assert.strictEqual(res[4], 'Game', '"Game. " must strip trailing space and dot');
  assert.strictEqual(res[5], 'Bad_Name______', 'illegal FAT32 chars must be replaced with _');
  assert.strictEqual(res[6], 'Ctrl__Name', 'control chars must be replaced with _');
  assert.ok(Buffer.byteLength(res[7], 'utf8') <= 180, 'long CJK id must be <= 180 UTF-8 bytes');
  assert.ok(!res[7].includes('\ufffd'), 'truncated UTF-8 must not contain replacement char');
  assert.ok(/_[0-9a-f]{8}$/.test(res[7]), 'truncated id must include 8-char sha1 suffix');
  assert.strictEqual(res[8], 'game', 'all-dots/spaces should fall back to "game"');
}

// d. /proc/mounts parsing with spaces (\040), tabs (\011), backslashes (\134)
if (BASH) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-mnt-'));
  try {
    const fakeMounts = path.join(tmp, 'mounts');
    fs.writeFileSync(fakeMounts, [
      '/dev/loop0 /mnt/my\\040card/pocketmz/beta/rt squashfs ro 0 0',
      '/dev/loop1 /mnt/tab\\011dir/sub\\134name ext4 rw 0 0',
    ].join('\n') + '\n');

    const r = spawnSync(BASH, ['-c', String.raw`
      MSYS_NO_PATHCONV=1 MSYS2_ENV_CONV_EXCL=PMZ_MNT_TARGET PMZ_MNT_TARGET="/mnt/my card/pocketmz/beta/rt" awk '
        function u(s,r,i,c,b){b="\134";r="";for(i=1;i<=length(s);i++){c=substr(s,i,4);if(c==b"040"){r=r" ";i+=3}else if(c==b"011"){r=r"\t";i+=3}else if(c==b"012"){r=r"\n";i+=3}else if(c==b"134"){r=r b;i+=3}else r=r substr(s,i,1)}return r}
        u($2)==ENVIRON["PMZ_MNT_TARGET"]{f=1;exit} END{exit !f}
      ' "` + toBashPath(fakeMounts) + `"`], { encoding: 'utf8', timeout: 15000 });
    assert.strictEqual(r.status, 0, 'awk /proc/mounts parser must match \\040 space path: ' + r.stdout + ' | ' + (r.error ? r.error.message : r.stderr));

    const r2 = spawnSync(BASH, ['-c', String.raw`
      MSYS_NO_PATHCONV=1 MSYS2_ENV_CONV_EXCL=PMZ_MNT_TARGET PMZ_MNT_TARGET="/mnt/tab` + '\t' + String.raw`dir/sub\name" awk '
        function u(s,r,i,c,b){b="\134";r="";for(i=1;i<=length(s);i++){c=substr(s,i,4);if(c==b"040"){r=r" ";i+=3}else if(c==b"011"){r=r"\t";i+=3}else if(c==b"012"){r=r"\n";i+=3}else if(c==b"134"){r=r b;i+=3}else r=r substr(s,i,1)}return r}
        u($2)==ENVIRON["PMZ_MNT_TARGET"]{f=1;exit} END{exit !f}
      ' "` + toBashPath(fakeMounts) + `"`], { encoding: 'utf8', timeout: 15000 });
    assert.strictEqual(r2.status, 0, 'awk /proc/mounts parser must match \\011 tab and \\134 backslash path: ' + (r2.error ? r2.error.message : r2.stderr));

    const bmSh = fs.readFileSync(path.join(REPO, 'beta', 'beta-mount.sh'), 'utf8');
    assert.ok(!bmSh.includes('for m in $(awk'), 'beta-mount.sh rt_umount must not word-split on spaces');
    assert.ok(!bmSh.includes('grep -q " $R "'), 'beta-mount.sh must use is_mounted instead of grep " $R "');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log('[test-cfw-compat] ALL PASS');
