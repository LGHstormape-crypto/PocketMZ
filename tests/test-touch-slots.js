#!/usr/bin/env node
'use strict';

// Regression test for C3-5 EVIOCGMTSLOTS phantom-slot bug in beta/pmzrt/pmzrt.c.
// Goodix GT911 on RG DS Plus exposes 5 MT slots (ABS_MT_SLOT max=4) while PMZ_TS_SLOTS=8.
// Zero-filling EVIOCGMTSLOTS(ABS_MT_TRACKING_ID) leaves slots 5..7 at 0 (>= 0), permanently
// marking 3 phantom fingers active and wedging touchstart/touchend forever.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const srcPath = path.resolve(__dirname, '..', 'beta', 'pmzrt', 'pmzrt.c');
const src = fs.readFileSync(srcPath, 'utf8');

function extractFunc(name) {
  const re = new RegExp(`static\\s+\\w+\\s+${name}\\s*\\([^)]*\\)\\s*\\{`);
  const m = re.exec(src);
  assert.ok(m, `function ${name} not found in pmzrt.c`);
  let i = m.index + m[0].length - 1;
  let depth = 0;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(m.index, i + 1);
    }
  }
  throw new Error(`unterminated function ${name}`);
}

// 1. Hardware slot count state exists and is derived from EVIOCGABS(ABS_MT_SLOT).maximum
assert.match(src, /static\s+int\s+[^;]*\bg_ts_num_slots\s*=\s*PMZ_TS_SLOTS\b/,
  'g_ts_num_slots must be declared and initialized to PMZ_TS_SLOTS');

const capsFn = extractFunc('pmz_touch_query_slot_caps');
assert.match(capsFn, /EVIOCGABS\s*\(\s*ABS_MT_SLOT\s*\)/,
  'pmz_touch_query_slot_caps must query EVIOCGABS(ABS_MT_SLOT)');
assert.match(capsFn, /slot_info\.maximum/,
  'pmz_touch_query_slot_caps must compute slot count from slot_info.maximum');
assert.match(capsFn, /g_ts_num_slots\s*=\s*nslots/,
  'pmz_touch_query_slot_caps must store clamped nslots into g_ts_num_slots');
assert.match(capsFn, /sv\s*>=\s*0\s*&&\s*sv\s*<\s*g_ts_num_slots/,
  'g_ts_cur_slot must be clamped to [0, g_ts_num_slots - 1]');

// 2. pmz_touch_sync_slots must pre-fill req.values to -1 (NEVER memset 0) for ABS_MT_TRACKING_ID
//    and clear slots >= nslots to inactive
const syncFn = extractFunc('pmz_touch_sync_slots');
assert.match(syncFn, /pmz_touch_query_slot_caps\s*\(\s*\)/,
  'pmz_touch_sync_slots must refresh hardware slot caps');
const tidBlockIdx = syncFn.indexOf('ABS_MT_TRACKING_ID');
assert.ok(tidBlockIdx > 0, 'ABS_MT_TRACKING_ID not found in pmz_touch_sync_slots');
const beforeTid = syncFn.slice(0, tidBlockIdx);
const afterTidBeforeX = syncFn.slice(tidBlockIdx, syncFn.indexOf('ABS_MT_POSITION_X'));
assert.ok(!/memset\s*\(\s*&req\s*,\s*0\b/.test(beforeTid),
  'must NOT memset(&req, 0, ...) before ABS_MT_TRACKING_ID ioctl');
assert.match(afterTidBeforeX, /req\.values\[[^\]]+\]\s*=\s*-1\b/,
  'must explicitly pre-fill req.values[...] = -1 before EVIOCGMTSLOTS(ABS_MT_TRACKING_ID)');
assert.match(syncFn, /for\s*\(\s*int\s+s\s*=\s*0\s*;\s*s\s*<\s*nslots\s*;\s*s\+\+\s*\)/,
  'slot sync loop must iterate only s < nslots');
assert.match(syncFn, /for\s*\(\s*int\s+s\s*=\s*nslots\s*;\s*s\s*<\s*PMZ_TS_SLOTS\s*;\s*s\+\+\s*\)/,
  'slots >= nslots must be explicitly forced inactive');

// 3. pmz_touch_open queries slot caps and bounds its loop by g_ts_num_slots
const openFn = extractFunc('pmz_touch_open');
assert.match(openFn, /pmz_touch_query_slot_caps\s*\(\s*\)/,
  'pmz_touch_open must query hardware slot caps before sync');
assert.match(openFn, /for\s*\(\s*int\s+s\s*=\s*0\s*;\s*s\s*<\s*g_ts_num_slots\s*;\s*s\+\+\s*\)/,
  'pmz_touch_open active count loop must be bounded by g_ts_num_slots');

// 4. pmz_touch_poll sets out-of-range ABS_MT_SLOT to -1 and guards all ABS_MT_* writes
const pollFn = extractFunc('pmz_touch_poll');
assert.match(pollFn, /g_ts_cur_slot\s*=\s*\(\s*ev->value\s*>=\s*0\s*&&\s*ev->value\s*<\s*g_ts_num_slots\s*\)\s*\?\s*ev->value\s*:\s*-1\s*;/,
  'out-of-range ABS_MT_SLOT must set g_ts_cur_slot = -1');
assert.match(pollFn, /else\s+if\s*\(\s*g_ts_cur_slot\s*>=\s*0\s*&&\s*g_ts_cur_slot\s*<\s*g_ts_num_slots\s*\)/,
  'ABS_MT_* slot writes must guard g_ts_cur_slot in [0, g_ts_num_slots)');
assert.ok(!/for\s*\(\s*int\s+s\s*=\s*0\s*;\s*s\s*<\s*PMZ_TS_SLOTS\b/.test(pollFn),
  'pmz_touch_poll must not iterate past g_ts_num_slots');

console.log('[test-touch-slots] ALL PASS');
