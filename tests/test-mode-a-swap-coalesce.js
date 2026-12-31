#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO = path.resolve(__dirname, '..');

function extractFunc(src, declPrefix) {
  const start = src.indexOf(declPrefix);
  assert.ok(start >= 0, 'Missing declaration: ' + declPrefix);
  let depth = 0;
  let began = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') {
      depth++;
      began = true;
    } else if (ch === '}') {
      depth--;
      if (began && depth === 0) {
        return src.slice(start, i + 1);
      }
    }
  }
  throw new Error('Unbalanced braces in ' + declPrefix);
}

// 1. Source structure & RT-1 draw order preservation check
{
  const loopSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '10-window-loop-probe.js'), 'utf8');
  assert.ok(loopSrc.includes('deferModeADualSwap'), 'frameLoop must include deferModeADualSwap guard');
  assert.ok(loopSrc.includes('dualCanCoalesceModeA(wasDualMenuOpen)'), 'frameLoop must query dualCanCoalesceModeA');
  assert.ok(loopSrc.includes('repaintTopForDualIdle()'), 'frameLoop must repaint top panel on long render stall');
}

// 2. Behavioral swapchain test: 30 FPS game inside 60 Hz frameLoop + Mode A touch drag + exceptions + >120ms stall
{
  const loopSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '10-window-loop-probe.js'), 'utf8');
  const sgSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '30-scripts-globals.js'), 'utf8');
  const dsSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '45-dualscreen.js'), 'utf8');

  const dualNeedsDrawFn = extractFunc(dsSrc, 'function dualNeedsDraw()');
  const dualCanCoalesceFn = extractFunc(dsSrc, 'function dualCanCoalesceModeA(');
  const repaintTopFn = extractFunc(sgSrc, 'function repaintTopForDualIdle()');

  const frameStart = loopSrc.indexOf('const ovPostNeed =');
  const frameEnd = loopSrc.indexOf('if (PLAY && frames.length > 4000)');
  assert.ok(frameStart > 0 && frameEnd > frameStart, 'frameLoop swap block bounds must exist');
  const frameSwapSnippet = loopSrc.slice(frameStart, frameEnd) + '    }\n';

  // Double-buffered mock swapchain: front vs back, tracking topEpoch and botEpoch per buffer
  function createHarness() {
    let clock = 1000;
    let menuOpen = false;
    const buffers = [
      { topEpoch: 0, botEpoch: 0, ovEpoch: 0 },
      { topEpoch: 0, botEpoch: 0, ovEpoch: 0 },
    ];
    let backIdx = 0;
    let topWriteCounter = 0;
    let botWriteCounter = 0;
    let ovWriteCounter = 0;
    const presented = [];
    const events = [];

    const curScene = { name: 'Scene_Title' };
    const fakeRenderer = {
      _lastObjectRendered: curScene,
    };

    const sandbox = {
      MV: false,
      PLAY: true,
      PROBE_FILE: '',
      _spk: null,
      nowMs: () => clock,
      log: () => {},
      otherErrors: [],
      frames: [{ t: 984, dt: 16, js: 2, swap: 1 }],
      timings: {},
      proc: { env: {}, uptime: () => 1.0 },
      dualActive: true,
      drew: false,
      tStart: 1000,
      tEnd: 1000,
      lastGameDrewAt: 1000,
      lastFrameStart: 984,
      vsyncLocked: false,
      ovSwapped: false,
      ppActive: false,
      pp: null,
      hasFsVid: false,
      fsVid: null,
      shotPending: false,
      ov: { W: 640, H: 480 },
      ovWasVis: true,
      mainGL: { _defaultFboId: 0, _fb: null, _clearFrames: 0 },
      SceneManager: { _scene: curScene },
      Graphics: { app: { renderer: fakeRenderer } },
      PIXI: {
        Renderer: {
          prototype: {
            render: function(obj) {
              assert.strictEqual(obj, curScene);
              buffers[backIdx].topEpoch = ++topWriteCounter;
              events.push('protoRenderTop');
            },
          },
        },
      },
      isMenuOpen: () => menuOpen,
      dualParseMenuDom: () => ({ sig: 'm1', rows: [], selIdx: 0 }),
      dualGetMenuLayout: () => ({ maxVis: 6 }),
      dualSetMode: m => { sandbox.dualState.mode = m; },
      ovPostDrawCheck: () => false,
      overlayFrame: (gameDrew) => {
        events.push('overlayFrame:' + (gameDrew ? 1 : 0));
        return false;
      },
      ovComputeLayout: () => ({ reg: { x: 0, glY: 768, width: 1024, height: 768 }, dw: 1024, dh: 768, lx: 0, ly: 0, ws: 1.6 }),
      ovDrawDirect: () => {
        buffers[backIdx].ovEpoch = ++ovWriteCounter;
        events.push('ovDrawDirect');
      },
      drawFullscreenVideo: () => {
        buffers[backIdx].topEpoch = ++topWriteCounter;
        events.push('drawVideo');
      },
      takeShot: () => {
        events.push('takeShot');
      },
      dualPresent: (frameDrew) => {
        events.push('dualPresent:' + (frameDrew ? 1 : 0));
        if (sandbox.dualState.dirty) {
          sandbox.dualState.dirty = false;
        }
        if (sandbox.dualState.forceFrames > 0) {
          sandbox.dualState.forceFrames--;
        }
        if (sandbox.dualState.clearBothFrames > 0) {
          sandbox.dualState.clearBothFrames--;
        }
        buffers[backIdx].botEpoch = ++botWriteCounter;
      },
      pmz: {
        bindFramebuffer: () => {},
        swap: () => {
          events.push('swap');
          presented.push(Object.assign({ tickAt: clock, backIdx }, buffers[backIdx]));
          backIdx ^= 1;
        },
      },
      dualState: {
        active: true,
        mode: 'A',
        dirty: false,
        forceFrames: 0,
        clearBothFrames: 0,
        pendingMode: '',
        captureTopPending: false,
        captureBotPending: false,
        pendingMenuEnter: false,
        d1MaskBotUntilReady: false,
        d2MaskTopUntilReady: false,
        menuWasOpen: false,
        hasMenuGameFreeze: false,
        menuSig: '',
        menuRows: [],
        menuScroll: 0,
      },
    };
    sandbox.globalThis = sandbox;

    const code = [
      dualNeedsDrawFn,
      dualCanCoalesceFn,
      repaintTopFn,
      'function runTick() {',
      frameSwapSnippet,
      '}',
    ].join('\n');
    vm.runInNewContext(code, sandbox);

    return {
      sandbox,
      buffers,
      presented,
      events,
      setClock: t => { clock = t; sandbox.tStart = t; },
      setMenuOpen: v => { menuOpen = v; },
      simulateGameTopDraw: () => {
        buffers[backIdx].topEpoch = ++topWriteCounter;
        buffers[backIdx].ovEpoch = ++ovWriteCounter;
        sandbox.drew = true;
        sandbox.lastGameDrewAt = clock;
      },
    };
  }

  // Case A: 30 FPS game on 60 Hz loop with continuous Mode A touchmove + touchend
  {
    const h = createHarness();
    // Seed both backbuffers with initial rendered frames (frames 1 & 2)
    h.setClock(1000);
    h.simulateGameTopDraw();
    h.sandbox.dualState.dirty = true;
    h.sandbox.runTick();

    h.setClock(1033);
    h.simulateGameTopDraw();
    h.sandbox.dualState.dirty = true;
    h.sandbox.runTick();
    assert.strictEqual(h.presented.length, 2);

    let inputDispatched = 0;
    // Run 20 ticks at 16.67ms intervals: odd ticks are non-game-drawn touchmove ticks, even ticks draw game
    for (let step = 1; step <= 20; step++) {
      const now = 1033 + step * 17;
      h.setClock(now);
      h.events.length = 0;

      // Touchmove arrives on every 60 Hz tick: input coordinates update immediately and mark dirty
      inputDispatched++;
      h.sandbox.dualState.dirty = true;
      if (step === 19) {
        // touchend sets forceFrames = 2 on a non-game-drawn tick
        h.sandbox.dualState.forceFrames = 2;
      }

      if (step % 2 === 0) {
        h.simulateGameTopDraw();
      } else {
        h.sandbox.drew = false;
      }
      h.sandbox.ovSwapped = false;
      h.sandbox.runTick();

      if (step % 2 === 1) {
        // Non-game-drawn half-tick MUST coalesce: zero dualPresent, zero swap, dirty preserved!
        assert.ok(!h.events.includes('swap'), 'Half-tick #' + step + ' must not swap stale top backbuffer');
        assert.ok(!h.events.includes('dualPresent:0'), 'Half-tick #' + step + ' must not run dualPresent');
        assert.strictEqual(h.sandbox.dualState.dirty, true, 'Half-tick #' + step + ' must preserve dualState.dirty');
        if (step === 19) {
          assert.strictEqual(h.sandbox.dualState.forceFrames, 2, 'Half-tick touchend must preserve forceFrames=2');
        }
      } else {
        // Game-drawn tick flushes both top and bottom panels atomically
        assert.ok(h.events.includes('dualPresent:1'), 'Full tick #' + step + ' must run dualPresent(true)');
        assert.ok(h.events.includes('swap'), 'Full tick #' + step + ' must swap');
        assert.strictEqual(h.sandbox.dualState.dirty, false, 'Full tick #' + step + ' must consume dirty');
      }
    }

    assert.strictEqual(inputDispatched, 20, 'All 20 touch inputs processed without drop');
    assert.strictEqual(h.presented.length, 12, 'Only the 2 seed frames + 10 full game frames swapped (0 partial swaps)');
    for (let i = 1; i < h.presented.length; i++) {
      assert.ok(h.presented[i].topEpoch > h.presented[i - 1].topEpoch,
        'Presented topEpoch must strictly advance (never flip older top buffer)');
    }
    // Step 19 set forceFrames=2; Step 20 consumed 1 -> forceFrames=1 remains for the second backbuffer
    assert.strictEqual(h.sandbox.dualState.forceFrames, 1);
    // Next half-tick (step 21, drew=false) still defers forceFrames=1; step 22 (drew=true) flushes second buffer to 0
    h.setClock(1033 + 21 * 17);
    h.sandbox.drew = false;
    h.sandbox.runTick();
    assert.strictEqual(h.sandbox.dualState.forceFrames, 1);
    h.setClock(1033 + 22 * 17);
    h.simulateGameTopDraw();
    h.sandbox.runTick();
    assert.strictEqual(h.sandbox.dualState.forceFrames, 0);
  }

  // Case B: Long render stall (>120ms without game draw) repaints top panel first before swapping
  {
    const h = createHarness();
    h.setClock(2000);
    h.simulateGameTopDraw();
    h.sandbox.dualState.dirty = true;
    h.sandbox.runTick();
    const swapsBefore = h.presented.length;

    // 150ms later (>120ms), game hasn't drawn, user touches Mode A bottom bar
    h.setClock(2150);
    h.events.length = 0;
    h.sandbox.drew = false;
    h.sandbox.ovSwapped = false;
    h.sandbox.dualState.dirty = true;
    h.sandbox.runTick();

    assert.strictEqual(h.presented.length, swapsBefore + 1, 'Long stall >120ms must present bottom update');
    const idxTop = h.events.indexOf('protoRenderTop');
    const idxOv = h.events.indexOf('ovDrawDirect');
    const idxBot = h.events.indexOf('dualPresent:0');
    const idxSwap = h.events.indexOf('swap');
    assert.ok(idxTop >= 0 && idxOv > idxTop && idxBot > idxOv && idxSwap > idxBot,
      'Long stall fallback must repaint top scene + overlay BEFORE dualPresent and swap: ' + h.events.join(','));
  }

  // Case C: Exception paths (pause menu, mode switch, screenshot, video, postproc) never defer
  {
    // 1) Pause menu open
    const hMenu = createHarness();
    hMenu.setClock(3020);
    hMenu.sandbox.lastGameDrewAt = 3000;
    hMenu.sandbox.drew = false;
    hMenu.setMenuOpen(true);
    hMenu.sandbox.dualState.dirty = true;
    hMenu.events.length = 0;
    hMenu.sandbox.runTick();
    assert.ok(hMenu.events.includes('swap'), 'Pause menu must swap immediately even within 120ms');

    // 2) Pause menu closing transition tick (menuOpen became false, menuWasOpen was true before dualNeedsDraw)
    hMenu.setClock(3036);
    hMenu.setMenuOpen(false);
    hMenu.events.length = 0;
    hMenu.sandbox.runTick();
    assert.ok(hMenu.events.includes('swap'), 'Pause menu close transition tick must swap immediately');

    // 3) Mode switch pending / non-Mode-A
    const hMode = createHarness();
    hMode.setClock(4016);
    hMode.sandbox.lastGameDrewAt = 4000;
    hMode.sandbox.drew = false;
    hMode.sandbox.dualState.pendingMode = 'B';
    hMode.sandbox.dualState.dirty = true;
    hMode.events.length = 0;
    hMode.sandbox.runTick();
    assert.ok(hMode.events.includes('swap'), 'pendingMode switch must swap immediately');

    // 4) Screenshot pending
    const hShot = createHarness();
    hShot.setClock(5016);
    hShot.sandbox.lastGameDrewAt = 5000;
    hShot.sandbox.drew = false;
    hShot.sandbox.shotPending = true;
    hShot.sandbox.dualState.dirty = true;
    hShot.events.length = 0;
    hShot.sandbox.runTick();
    assert.ok(hShot.events.includes('takeShot') && hShot.events.includes('swap'), 'shotPending must swap immediately');

    // 5) Post-processing active (blits offscreen FBO + preserves visible overlay cursor)
    const hPp = createHarness();
    hPp.setClock(6016);
    hPp.sandbox.lastGameDrewAt = 6000;
    hPp.sandbox.drew = false;
    hPp.sandbox.ppActive = true;
    hPp.sandbox.pp = {
      active: true,
      mode: 'sharp',
      present: () => { hPp.events.push('pp.present'); },
    };
    hPp.sandbox.dualState.dirty = true;
    hPp.events.length = 0;
    hPp.sandbox.runTick();
    const iPp = hPp.events.indexOf('pp.present');
    const iOv = hPp.events.indexOf('ovDrawDirect');
    const iDp = hPp.events.indexOf('dualPresent:0');
    const iSw = hPp.events.indexOf('swap');
    assert.ok(iPp >= 0 && iOv > iPp && iDp > iOv && iSw > iDp,
      'ppActive path must blit pp.present + composite active overlay + dualPresent + swap: ' + hPp.events.join(','));
  }
}

console.log('test-mode-a-swap-coalesce: ALL PASSED');
