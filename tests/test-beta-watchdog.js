#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const runPmzrun = fs.readFileSync(path.join(REPO, 'beta', 'run-pmzrun.sh'), 'utf8');
const pocketmzRun = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-run.sh'), 'utf8');

// 1. Structural invariants for Beta watchdog & NW.js fallback guard
assert(!runPmzrun.includes('\r\n'), 'beta/run-pmzrun.sh must be LF');
assert(!pocketmzRun.includes('\r\n'), 'scripts/pocketmz-run.sh must be LF');
assert(runPmzrun.includes('POCKETMZ_BETA_WATCHDOG:-1'), 'must allow disabling via POCKETMZ_BETA_WATCHDOG=0');
assert(runPmzrun.includes('start_beta_watchdog "$BETA_PID"'), 'must launch watchdog for BETA_PID');
assert(runPmzrun.includes('set_kill set "-9 MainThread node"'), 'must register MainThread + node in set_kill');

// cleanup_beta must kill WD_PID and must NOT delete BETA_WD_MARKER before pocketmz-run.sh checks it
const cleanupMatch = runPmzrun.match(/cleanup_beta\(\) \{([\s\S]*?)\n\}/);
assert(cleanupMatch, 'cleanup_beta() missing');
const cleanupBody = cleanupMatch[1];
assert(cleanupBody.includes('kill "$WD_PID"'), 'cleanup_beta must kill WD_PID');
assert(!cleanupBody.includes('BETA_WD_MARKER') && !cleanupBody.includes('pmz-beta-oom-killed'),
  'cleanup_beta must not delete BETA_WD_MARKER before pocketmz-run.sh reads it');

assert(pocketmzRun.includes('PMZ_BETA_OOM_FILE="$BETA_WD_MARKER"'), 'pocketmz-run.sh must pass PMZ_BETA_OOM_FILE');
const idxMarker = pocketmzRun.indexOf('if [ -f "$BETA_WD_MARKER" ]; then');
const idxFallback = pocketmzRun.indexOf('bs_write false "$BWHY"');
assert(idxMarker > 0 && idxFallback > idxMarker, 'watchdog marker check must precede bs_write/NW.js fallback');

// 2. Threshold parity check matching the awk decision logic in beta/run-pmzrun.sh
function evalWatchdogTick(meminfoText, statusText, opts = {}) {
  const av = opts.av ?? 150;
  const sf = opts.sf ?? 180;
  const pr = opts.pr ?? 460;
  const ps = opts.ps ?? 140;
  const cr = opts.cr ?? 90;
  const mAvail = /MemAvailable:\s+(\d+)/.exec(meminfoText);
  const mStotal = /SwapTotal:\s+(\d+)/.exec(meminfoText);
  const mSfree = /SwapFree:\s+(\d+)/.exec(meminfoText);
  const mRss = /VmRSS:\s+(\d+)/.exec(statusText);
  const mSwap = /VmSwap:\s+(\d+)/.exec(statusText);
  if (!mAvail) return 'skip';
  const avail = Math.floor(Number(mAvail[1]) / 1024);
  const stotal = mStotal ? Math.floor(Number(mStotal[1]) / 1024) : 400;
  const sfree = mSfree ? Math.floor(Number(mSfree[1]) / 1024) : 999999;
  const rss = mRss ? Math.floor(Number(mRss[1]) / 1024) : 0;
  const pswap = mSwap ? Math.floor(Number(mSwap[1]) / 1024) : 0;
  if (avail < cr) return 'crit-avail';
  if (avail < av && ((stotal > 0 && sfree < sf) || pswap >= ps || rss >= pr)) return 'low-avail+pressure';
  return 'ok';
}

// Normal 1GB device
assert.strictEqual(
  evalWatchdogTick('MemAvailable: 320000 kB\nSwapFree: 400000 kB\n', 'VmRSS: 220000 kB\nVmSwap: 20000 kB\n'),
  'ok'
);
// 2GB+ device with high RSS but plenty of free RAM -> must NOT trigger
assert.strictEqual(
  evalWatchdogTick('MemAvailable: 950000 kB\nSwapFree: 400000 kB\n', 'VmRSS: 550000 kB\nVmSwap: 0 kB\n'),
  'ok'
);
// migakamikagami_1.03 20s danger snapshot (avail=65MB, rss=568MB, swap=164MB) -> triggers crit-avail
assert.strictEqual(
  evalWatchdogTick('MemAvailable: 66867 kB\nSwapFree: 140000 kB\n', 'VmRSS: 582553 kB\nVmSwap: 168345 kB\n'),
  'crit-avail'
);
// Low avail + swap/RSS pressure (avail=135MB, rss=470MB) -> triggers low-avail+pressure
assert.strictEqual(
  evalWatchdogTick('MemAvailable: 138240 kB\nSwapFree: 200000 kB\n', 'VmRSS: 481280 kB\nVmSwap: 100000 kB\n'),
  'low-avail+pressure'
);
// No-swap device (SwapTotal=0, SwapFree=0) with avail=135MB and normal RSS -> must NOT trigger
assert.strictEqual(
  evalWatchdogTick('MemAvailable: 138240 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n', 'VmRSS: 220000 kB\nVmSwap: 0 kB\n'),
  'ok'
);

console.log('test-beta-watchdog ok');
