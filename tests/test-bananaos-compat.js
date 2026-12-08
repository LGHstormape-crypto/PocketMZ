#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');

function findPython() {
  for (const p of [process.env.PYTHON, 'python3', 'python'].filter(Boolean)) {
    try {
      execFileSync(p, ['--version'], { stdio: 'ignore' });
      return p;
    } catch (_) {}
  }
  throw new Error('python not found');
}

// 1. Launcher font candidates include beta/rt NotoSansCJK & BananaOS zh_hans font
const launcherSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-launcher.py'), 'utf8');
assert(launcherSrc.includes('beta/rt/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'));
assert(launcherSrc.includes('/usr/share/banana/rnds/fonts/fusion-pixel-12px-proportional-zh_hans.ttf'));

// 2. pocketmz-env.sh includes /run/sd2 and read-only $HOME cache redirection
const envSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-env.sh'), 'utf8');
assert(envSrc.includes('/run/sd2 /run/sd2/roms'), 'pocketmz-env.sh must probe /run/sd2');
assert(envSrc.includes('MESA_SHADER_CACHE_DIR'), 'pocketmz-env.sh must redirect MESA_SHADER_CACHE_DIR on RO HOME');

// 3. pocketmz-pad.py parses mod_BananaOS.txt single-stick mapping (no rightx/righty)
const py = findPython();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-banana-test-'));
try {
  const modPath = path.join(tmp, 'mod_BananaOS.txt');
  const outDb = path.join(tmp, 'gcdb.txt');
  fs.writeFileSync(modPath, [
    'BANANA_PAD_GUID="190000004b4800000111000000010000"',
    'BANANA_PAD_MAPPING="${BANANA_PAD_GUID},retrogame_joypad,a:b1,b:b0,leftx:a0,lefty:a1,platform:Linux,"',
  ].join('\n'));
  const padPy = path.join(REPO, 'scripts', 'pocketmz-pad.py');
  const r = spawnSync(py, [
    '-c',
    `import importlib.util; s=importlib.util.spec_from_file_location('p', r'${padPy}'); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); m.ES_INPUT_CANDIDATES=(); m.SYS_GCDB_CANDIDATES=(); print(m.ensure_db(r'${outDb}'))`,
  ], {
    env: Object.assign({}, process.env, { PMZ_MOD_BANANA_OS: modPath, SDL_GAMECONTROLLERCONFIG: '', controlfolder: '' }),
    encoding: 'utf8',
  });
  assert.strictEqual(r.status, 0, r.stderr);
  const dbTxt = fs.readFileSync(outDb, 'utf8');
  assert(dbTxt.includes('190000004b4800000111000000010000,retrogame_joypad,'), dbTxt);
  assert(!dbTxt.includes('rightx:') && !dbTxt.includes('righty:'), 'BananaOS single-stick pad must not map rightx/righty');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

// 4. pocketmz-chroot.sh handles missing host ALSA plugin libs & headphone jack routing
const chrootSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-chroot.sh'), 'utf8');
assert(chrootSrc.includes('_pmz_missing_alsa_lib'), 'pocketmz-chroot.sh must guard missing ALSA plugin libs');
assert(chrootSrc.includes('/tmp/pmz-asound-hw.conf'), 'pocketmz-chroot.sh must synthesize fallback hw asound.conf');
assert(chrootSrc.includes('defaults.pcm.card'), 'pocketmz-chroot.sh must set defaults.pcm.card in ALSA_CONFIG_PATH fallback');
assert(chrootSrc.includes('playback\\.pcm') || chrootSrc.includes('playback.pcm'), 'pocketmz-chroot.sh must prefer playback.pcm card');
assert(chrootSrc.includes('Headphones Jack'), 'pocketmz-chroot.sh must detect Headphones Jack state');

// 5. beta/run-pmzrun.sh binds host SDL2 & forwards SDL_KMSDRM_FIRST/REQUIRE_DRM_MASTER + ALSA_CONFIG_PATH
const betaRunSrc = fs.readFileSync(path.join(REPO, 'beta', 'run-pmzrun.sh'), 'utf8');
assert(betaRunSrc.includes('PMZ_HOST_SDL=1'), 'beta/run-pmzrun.sh must auto-enable PMZ_HOST_SDL for SDL_KMSDRM_FIRST');
assert(betaRunSrc.includes('[ "$HOST_GL" = 1 ] || [ "${PMZ_HOST_SDL:-0}" = 1 ]'), 'PMZ_HOST_SDL must work independently of HOST_GL');
assert(betaRunSrc.includes('SDL_KMSDRM_FIRST=$SDL_KMSDRM_FIRST'), 'beta/run-pmzrun.sh must forward SDL_KMSDRM_FIRST');
assert(betaRunSrc.includes('SDL_KMSDRM_REQUIRE_DRM_MASTER=$SDL_KMSDRM_REQUIRE_DRM_MASTER'), 'beta/run-pmzrun.sh must forward SDL_KMSDRM_REQUIRE_DRM_MASTER');
assert(betaRunSrc.includes('ALSA_CONFIG_PATH=$ALSA_CONFIG_PATH'), 'beta/run-pmzrun.sh must forward ALSA_CONFIG_PATH');
assert(betaRunSrc.includes('PMZ_ALSA_HOTPLUG=1'), 'beta/run-pmzrun.sh must auto-enable PMZ_ALSA_HOTPLUG on BananaOS');
assert(betaRunSrc.includes('pmzrt/pmzrt.node'), 'beta/run-pmzrun.sh must bind-mount host beta/pmzrt/pmzrt.node when present');

const audioCSrc = fs.readFileSync(path.join(REPO, 'beta', 'pmzrt', 'pmzrt_audio.c'), 'utf8');
assert(audioCSrc.includes('au_hotplug_worker'), 'pmzrt_audio.c must implement au_hotplug_worker');
assert(audioCSrc.includes('PMZ_ALSA_HOTPLUG'), 'pmzrt_audio.c must gate hotplug by PMZ_ALSA_HOTPLUG');

console.log('test-bananaos-compat: ok');
