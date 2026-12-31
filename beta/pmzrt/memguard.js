'use strict';

function parseMemInfo(text) {
  const mAvail = /MemAvailable:\s+(\d+)/.exec(text);
  const mSwap = /SwapFree:\s+(\d+)/.exec(text);
  const mSwapTotal = /SwapTotal:\s+(\d+)/.exec(text);
  return {
    memAvailableKB: mAvail ? Number(mAvail[1]) : null,
    swapFreeKB: mSwap ? Number(mSwap[1]) : null,
    swapTotalKB: mSwapTotal ? Number(mSwapTotal[1]) : null,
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
  if (data === null || data === undefined || (typeof data === 'string' && data.length === 0) || (Buffer.isBuffer(data) && data.length === 0)) {
    let hasNonEmpty = false;
    try {
      if (fsMod.existsSync(filePath) && fsMod.statSync(filePath).size > 0) hasNonEmpty = true;
    } catch (_) {}
    if (hasNonEmpty) {
      throw new Error('atomicWriteFileSync: refused to overwrite non-empty file with empty data: ' + filePath);
    }
  }
  const tmp = filePath + '.pmz.tmp';
  let fd = null;
  try {
    if (typeof fsMod.openSync === 'function' && typeof fsMod.writeSync === 'function' && typeof fsMod.closeSync === 'function') {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), encoding || 'utf8');
      fd = fsMod.openSync(tmp, 'w');
      let off = 0;
      while (off < buf.length) {
        off += fsMod.writeSync(fd, buf, off, buf.length - off);
      }
      if (typeof fsMod.fsyncSync === 'function') fsMod.fsyncSync(fd);
      fsMod.closeSync(fd);
      fd = null;
    } else {
      fsMod.writeFileSync(tmp, data, encoding);
    }
    fsMod.renameSync(tmp, filePath);
    if (typeof fsMod.openSync === 'function' && typeof fsMod.fsyncSync === 'function' && typeof fsMod.closeSync === 'function') {
      let dfd = null;
      try {
        dfd = fsMod.openSync(require('path').dirname(filePath), 'r');
        fsMod.fsyncSync(dfd);
      } catch (_) {
      } finally {
        if (dfd !== null) { try { fsMod.closeSync(dfd); } catch (_) {} }
      }
    }
    const expectedNonEmpty = data !== null && data !== undefined &&
      ((typeof data === 'string' && data.length > 0) || (Buffer.isBuffer(data) && data.length > 0));
    if (expectedNonEmpty && typeof fsMod.statSync === 'function') {
      const st = fsMod.statSync(filePath);
      if (!st || st.size === 0) {
        throw new Error('atomicWriteFileSync: post-write verification failed (0-byte file): ' + filePath);
      }
    }
  } catch (err) {
    if (fd !== null) {
      try { fsMod.closeSync(fd); } catch (_) {}
    }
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
  // Keep explicit caller policies; defaults reserve extra non-CMA headroom
  // only when /proc confirms SwapTotal=0. Unknown swap retains legacy policy.
  const swaplessCritMB = Number(opts.swaplessCritMB ?? opts.critMB ?? 115);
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
  let prevAvailMB = null;
  let swapWatermarkMB = swapSoftInitMB;
  let streak = 0;
  let graceStartAt = null;
  let terminated = false;

  function evalInfo(rawInfo) {
    const availMB = rawInfo.memAvailableKB / 1024;
    const hasSwapFree = rawInfo.swapFreeKB !== null && rawInfo.swapFreeKB !== undefined;
    const swapMB = hasSwapFree ? rawInfo.swapFreeKB / 1024 : Infinity;
    const hasSwapTotal = rawInfo.swapTotalKB !== null && rawInfo.swapTotalKB !== undefined;
    const swapTotalMB = hasSwapTotal ? rawInfo.swapTotalKB / 1024 : null;
    // Only apply the (avail < hardMB && swap < swapHardMB) rule when the system actually has swap configured.
    // On swapless devices (SwapTotal: 0, e.g. BananaOS), SwapFree is always 0 and must not raise the kill line from critMB to hardMB.
    const hasConfiguredSwap = hasSwapTotal ? swapTotalMB > 0 : hasSwapFree;
    return { availMB, swapMB, swapTotalMB, hasConfiguredSwap };
  }

  function isHardState(ev) {
    return ev.availMB < (ev.swapTotalMB === 0 ? swaplessCritMB : critMB) || (ev.hasConfiguredSwap && ev.availMB < hardMB && ev.swapMB < swapHardMB);
  }

  function tick() {
    if (terminated) return 'terminated';
    let info = readMemInfo();
    if (!info || info.memAvailableKB === null || info.memAvailableKB === undefined) return 'unknown';
    let ev = evalInfo(info);
    const procSwapMB = typeof readProcSwapMB === 'function' ? readProcSwapMB() : null;
    const hasSwap = procSwapMB !== null && Number.isFinite(procSwapMB);
    if (hasSwap && procSwapMB < swapSoftResetMB) {
      swapWatermarkMB = swapSoftInitMB;
    }

    const t = now();
    const dropMB = prevAvailMB !== null ? (prevAvailMB - ev.availMB) : 0;
    const urgentMB = ev.swapTotalMB === 0 ? 130 : 105;
    const isUrgentSwapless = !ev.hasConfiguredSwap && (ev.availMB < urgentMB || (dropMB >= 35 && ev.availMB < 160));
    let lowAvail = ev.availMB < softMB;
    const highSwap = hasSwap && procSwapMB >= swapWatermarkMB && ev.availMB < swapSoftAvailMB;
    let isSoft = lowAvail || highSwap;
    const effectiveCooldownMs = isUrgentSwapless
      ? Math.min(shrinkCooldownMs, 3000)
      : ((!ev.hasConfiguredSwap && ev.availMB < hardMB) ? Math.min(shrinkCooldownMs, 10000) : shrinkCooldownMs);
    let shrunkThisTick = false;

    if ((isSoft || isUrgentSwapless) && (t - lastShrinkAt) >= effectiveCooldownMs) {
      lastShrinkAt = t;
      shrunkThisTick = true;
      const prevWatermarkMB = swapWatermarkMB;
      if (highSwap) {
        swapWatermarkMB = procSwapMB + swapSoftStepMB;
      }
      const reason = isUrgentSwapless
        ? (ev.availMB < urgentMB ? 'urgent-avail' : 'urgent-drop')
        : ((lowAvail && highSwap) ? 'avail+swap' : (highSwap ? 'swap' : 'avail'));
      try {
        onShrink({ availMB: ev.availMB, swapMB: ev.swapMB, swapTotalMB: ev.swapTotalMB, procSwapMB: hasSwap ? procSwapMB : null, watermarkMB: prevWatermarkMB, nextWatermarkMB: swapWatermarkMB, reason, urgent: isUrgentSwapless, info });
      } catch (e) {
        log('MEMGUARD shrink error:', e && e.message);
      }
      const reInfo = readMemInfo();
      if (reInfo && reInfo.memAvailableKB !== null && reInfo.memAvailableKB !== undefined) {
        info = reInfo;
        ev = evalInfo(info);
        lowAvail = ev.availMB < softMB;
        isSoft = lowAvail || highSwap;
      }
    }

    let isHard = isHardState(ev);
    if (!isHard) {
      streak = 0;
      graceStartAt = null;
      prevAvailMB = ev.availMB;
      return isSoft ? 'soft' : 'ok';
    }

    streak += 1;
    // Recheck after emergency eviction before exiting. Waiting three more
    // ticks on a swapless machine can exhaust the remaining non-CMA pages.
    const effectiveHardStreak = ev.swapTotalMB === 0 && opts.hardStreak === undefined
      ? 1 : (!ev.hasConfiguredSwap && ev.availMB < 50) ? 1 : hardStreak;
    if (streak < effectiveHardStreak) {
      prevAvailMB = ev.availMB;
      return 'warn';
    }

    if (!shrunkThisTick) {
      lastShrinkAt = t;
      shrunkThisTick = true;
      try {
        onShrink({ availMB: ev.availMB, swapMB: ev.swapMB, swapTotalMB: ev.swapTotalMB, procSwapMB: hasSwap ? procSwapMB : null, watermarkMB: swapWatermarkMB, nextWatermarkMB: swapWatermarkMB, reason: 'emergency', urgent: true, info });
      } catch (e) {
        log('MEMGUARD shrink error:', e && e.message);
      }
      const reInfo = readMemInfo();
      if (reInfo && reInfo.memAvailableKB !== null && reInfo.memAvailableKB !== undefined) {
        info = reInfo;
        ev = evalInfo(info);
        if (!isHardState(ev)) {
          streak = 0;
          graceStartAt = null;
          prevAvailMB = ev.availMB;
          return ev.availMB < softMB ? 'soft' : 'ok';
        }
      }
    }

    const pending = Number(getPendingSaves()) || 0;
    if (pending > 0) {
      if (graceStartAt === null) {
        graceStartAt = t;
        log('MEMGUARD: low memory with ' + pending + ' save(s) in flight, delaying exit');
      }
      if ((t - graceStartAt) < saveGraceMs) {
        prevAvailMB = ev.availMB;
        return 'grace';
      }
    }

    terminated = true;
    prevAvailMB = ev.availMB;
    onTerminate({ availMB: ev.availMB, swapMB: ev.swapMB, swapTotalMB: ev.swapTotalMB, streak, pending, info });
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
