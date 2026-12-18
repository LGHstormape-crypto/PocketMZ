'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const REPO = path.resolve(__dirname, '..');
const FIX_SRC = fs.readFileSync(path.join(REPO, 'patches', 'PocketMZ_PluginFixes.js'), 'utf8');

function runFixesInVm({ engine = 'MZ', plugins = [], pocketmzJson = null, env = {}, injectExtra = null } = {}) {
  const logs = [];
  const errs = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-fix-reg-'));
  try {
    if (pocketmzJson) {
      fs.writeFileSync(path.join(tmpDir, 'pocketmz.json'), JSON.stringify(pocketmzJson), 'utf8');
    }
    const sandbox = {
      console: {
        log: (...a) => logs.push(a.join(' ')),
        warn: (...a) => logs.push(a.join(' ')),
        error: (...a) => errs.push(a.join(' ')),
      },
      $plugins: plugins,
      Utils: { RPGMAKER_NAME: engine },
      nw: { __dirname: tmpDir },
      require: (m) => (m === 'fs' ? fs : m === 'path' ? path : require(m)),
      process: { env: Object.assign({}, env), mainModule: { filename: path.join(tmpDir, 'index.html') } },
      document: { createElement: () => ({}) },
      PluginManager: { _commands: {}, _parameters: {}, registerCommand: () => {} },
      setTimeout, clearTimeout,
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    let code = FIX_SRC;
    if (injectExtra) {
      const marker = 'const __pmzCfg = __pmzReadPluginFixesCfg();';
      assert.ok(code.includes(marker), 'registry footer marker missing');
      code = code.replace(marker, injectExtra + '\n' + marker);
    }
    vm.runInNewContext(code, sandbox, { filename: 'PocketMZ_PluginFixes.js' });
    return { report: sandbox.__pmzFixReport, logs, errs };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// 1. All registered fix IDs must be unique and kebab-case
{
  const seen = [];
  const { report, logs } = runFixesInVm({
    engine: 'MZ',
    plugins: [],
    injectExtra: `__pmzFixes.forEach(s => console.log('ID:' + s.id));`,
  });
  const ids = logs.filter(l => l.startsWith('ID:')).map(l => l.slice(3));
  assert.strictEqual(ids.length, 26, `Expected 26 registered fix modules, got ${ids.length}`);
  const uniq = new Set(ids);
  assert.strictEqual(uniq.size, ids.length, 'Duplicate fix IDs detected');
  for (const id of ids) {
    assert.match(id, /^[a-z0-9][a-z0-9-]*$/, `Fix ID not kebab-case: ${id}`);
  }
  const summary = logs.find(l => l.startsWith('[PMZ-FIXES] '));
  assert.ok(summary, 'Summary line [PMZ-FIXES] must be logged');
  assert.ok(summary.includes('engine=mz'), summary);
  assert.strictEqual(report.failed.length, 0, 'Zero failures expected on clean load');
}

// 2. Disable via pocketmz.json & env override + error isolation
{
  const ran = [];
  const { report, errs } = runFixesInVm({
    engine: 'MZ',
    pocketmzJson: { pluginFixes: { disable: ['probe-disabled'] } },
    env: { POCKETMZ_FIXES_DISABLE: 'probe-env-disabled', POCKETMZ_FIXES_ENABLE: 'probe-forced-on' },
    injectExtra: `
      registerFix({ id: 'probe-disabled', engines: ['mz'], defaultEnabled: true, detect: () => true, apply: () => { throw new Error('should not run'); } });
      registerFix({ id: 'probe-env-disabled', engines: ['mz'], defaultEnabled: true, detect: () => true, apply: () => { throw new Error('should not run'); } });
      registerFix({ id: 'probe-forced-on', engines: ['mz'], defaultEnabled: false, detect: () => true, apply: () => { window.__ranForced = true; } });
      registerFix({ id: 'probe-throws', engines: ['mz'], defaultEnabled: true, detect: () => true, apply: () => { throw new Error('boom'); } });
      registerFix({ id: 'probe-after-throw', engines: ['mz'], defaultEnabled: true, detect: () => true, apply: () => { window.__ranAfter = true; } });
    `,
  });
  assert.ok(report.disabled.includes('probe-disabled'), 'pocketmz.json disable must skip fix');
  assert.ok(report.disabled.includes('probe-env-disabled'), 'env disable must skip fix');
  assert.ok(report.applied.includes('probe-forced-on'), 'env enable must force-enable defaultEnabled:false fix');
  assert.ok(report.failed.some(f => f.id === 'probe-throws' && f.error.includes('boom')), 'throwing fix must be isolated in failed[]');
  assert.ok(report.applied.includes('probe-after-throw'), 'subsequent fix must still run after earlier failure');
  assert.ok(errs.some(e => e.includes('probe-throws')), 'error must be logged');
}

console.log('[test-plugin-fixes-registry] ALL PASS');
