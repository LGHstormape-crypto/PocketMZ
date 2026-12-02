'use strict';

function parseMemInfo(text) {
  const mAvail = /MemAvailable:\s+(\d+)/.exec(text);
  const mSwap = /SwapFree:\s+(\d+)/.exec(text);
  return {
    memAvailableKB: mAvail ? Number(mAvail[1]) : null,
    swapFreeKB: mSwap ? Number(mSwap[1]) : null,
  };
}

function parseProcStatusSwapMB(text) {
  const m = /^VmSwap:\s+(\d+)/m.exec(String(text || ''));
  return m ? Number(m[1]) / 1024 : null;
}

function readProcessSwapMB(fsMod) {
  if (!fsMod || typeof fsMod.readFileSync !== 'function') return null;
  try {
    const cg = fsMod.readFileSync('/proc/self/cgroup', 'utf8');
    const m = /^0::(.+)$/m.exec(cg);
    if (m) {
      const rel = m[1].trim();
      if (rel && rel !== '/') {
        const bases = ['/sys/fs/cgroup/unified', '/sys/fs/cgroup'];
        for (let i = 0; i < bases.length; i++) {
          const p = bases[i] + rel + '/memory.swap.current';
          try {
            const raw = String(fsMod.readFileSync(p, 'utf8')).trim();
            if (/^\d+$/.test(raw)) return Number(raw) / 1048576;
          } catch (_) {}
        }
      }
    }
  } catch (_) {}
  try {
    return parseProcStatusSwapMB(fsMod.readFileSync('/proc/self/status', 'utf8'));
  } catch (_) {
    return null;
  }
}

function atomicWriteFileSync(fsMod, filePath, data, encoding) {
  const tmp = filePath + '.pmz.tmp';
  try {
    fsMod.writeFileSync(tmp, data, encoding);
    fsMod.renameSync(tmp, filePath);
  } catch (err) {
    try {
      if (fsMod.existsSync(tmp)) fsMod.unlinkSync(tmp);
    } catch (_) {}
    throw err;
  }
}

function createMemGuard(opts) {
  const softMB = opts.softMB !== undefined ? Number(opts.softMB) : 200;
  const hardMB = opts.hardMB !== undefined ? Number(opts.hardMB) : 120;
  const swapHardMB = opts.swapHardMB !== undefined ? Number(opts.swapHardMB) : 120;
  const critMB = opts.critMB !== undefined ? Number(opts.critMB) : 80;
  const hardStreak = opts.hardStreak !== undefined ? Math.max(1, Number(opts.hardStreak)) : 3;
  const shrinkCooldownMs = opts.shrinkCooldownMs !== undefined ? Number(opts.shrinkCooldownMs) : 25000;
  const saveGraceMs = opts.saveGraceMs !== undefined ? Number(opts.saveGraceMs) : 3000;
  const swapSoftInitMB = opts.swapSoftInitMB !== undefined ? Number(opts.swapSoftInitMB) : 150;
  const swapSoftStepMB = opts.swapSoftStepMB !== undefined ? Number(opts.swapSoftStepMB) : 48;
  const swapSoftResetMB = opts.swapSoftResetMB !== undefined ? Number(opts.swapSoftResetMB) : 120;
  const swapSoftAvailMB = opts.swapSoftAvailMB !== undefined ? Number(opts.swapSoftAvailMB) : 300;
  const now = opts.now || (() => Date.now());
  const readMemInfo = opts.readMemInfo;
  const readProcSwapMB = opts.readProcSwapMB;
  const onShrink = opts.onShrink || (() => {});
  const getPendingSaves = opts.getPendingSaves || (() => 0);
  const onTerminate = opts.onTerminate || (() => {});
  const log = opts.log || (() => {});

  let lastShrinkAt = -Infinity;
  let swapWatermarkMB = swapSoftInitMB;
  let streak = 0;
  let graceStartAt = null;
  let terminated = false;

  function tick() {
    if (terminated) return 'terminated';
    const info = readMemInfo();
    if (!info || info.memAvailableKB === null) return 'unknown';
    const availMB = info.memAvailableKB / 1024;
    const swapMB = info.swapFreeKB === null ? Infinity : info.swapFreeKB / 1024;
    const procSwapMB = typeof readProcSwapMB === 'function' ? readProcSwapMB() : null;
    const hasSwap = procSwapMB !== null && Number.isFinite(procSwapMB);
    if (hasSwap && procSwapMB < swapSoftResetMB) {
      swapWatermarkMB = swapSoftInitMB;
    }

    const t = now();
    const lowAvail = availMB < softMB;
    const highSwap = hasSwap && procSwapMB >= swapWatermarkMB && availMB < swapSoftAvailMB;
    const isSoft = lowAvail || highSwap;

    if (isSoft && (t - lastShrinkAt) >= shrinkCooldownMs) {
      lastShrinkAt = t;
      const prevWatermarkMB = swapWatermarkMB;
      if (highSwap) {
        swapWatermarkMB = procSwapMB + swapSoftStepMB;
      }
      const reason = (lowAvail && highSwap) ? 'avail+swap' : (highSwap ? 'swap' : 'avail');
      try {
        onShrink({ availMB, swapMB, procSwapMB: hasSwap ? procSwapMB : null, watermarkMB: prevWatermarkMB, nextWatermarkMB: swapWatermarkMB, reason, info });
      } catch (e) {
        log('MEMGUARD shrink error:', e && e.message);
      }
    }

    const isHard = availMB < critMB || (availMB < hardMB && swapMB < swapHardMB);
    if (!isHard) {
      streak = 0;
      graceStartAt = null;
      return isSoft ? 'soft' : 'ok';
    }

    streak += 1;
    if (streak < hardStreak) return 'warn';

    const pending = Number(getPendingSaves()) || 0;
    if (pending > 0) {
      if (graceStartAt === null) {
        graceStartAt = t;
        log('MEMGUARD: low memory with ' + pending + ' save(s) in flight, delaying exit');
      }
      if ((t - graceStartAt) < saveGraceMs) return 'grace';
    }

    terminated = true;
    onTerminate({ availMB, swapMB, streak, pending, info });
    return 'terminated';
  }

  return {
    tick,
    resetSwapWatermark(curSwapMB) {
      const sw = curSwapMB !== undefined ? curSwapMB : (typeof readProcSwapMB === 'function' ? readProcSwapMB() : null);
      if (sw === null || !Number.isFinite(sw) || sw < swapSoftResetMB) {
        swapWatermarkMB = swapSoftInitMB;
        return true;
      }
      return false;
    },
    getState() {
      return { streak, graceStartAt, terminated, lastShrinkAt, swapWatermarkMB };
    },
  };
}

module.exports = { parseMemInfo, parseProcStatusSwapMB, readProcessSwapMB, atomicWriteFileSync, createMemGuard };
