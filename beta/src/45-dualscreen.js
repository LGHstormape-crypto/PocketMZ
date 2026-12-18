// ---------- BananaOS dual-screen (1024x1536) viewport isolation, GT911 touch & Mode A/B/C/D (D1+D2) ----------
const DUAL_ENABLED = proc.env.PMZ_DUAL_SCREEN === '1';
const DUAL_W = Math.max(1, parseInt(proc.env.PMZ_WIN_W || '', 10) || 1024);
const DUAL_TOTAL_H = Math.max(2, parseInt(proc.env.PMZ_WIN_H || '', 10) || 1536);
const DUAL_PANEL_H = Math.floor(DUAL_TOTAL_H / 2);
const DUAL_TOP_BL_PATH = proc.env.PMZ_TOP_BL_POWER || '';
const DUAL_BOT_BL_PATH = proc.env.PMZ_BOT_BL_POWER || proc.env.PMZ_BOT_BL_PATH || '';

const DUAL_TOP_REG = { x: 0, y: 0, width: DUAL_W, height: DUAL_PANEL_H, glY: DUAL_PANEL_H };
const DUAL_BOT_REG = { x: 0, y: DUAL_PANEL_H, width: DUAL_W, height: DUAL_PANEL_H, glY: 0 };

const DUAL_BAR_Y = DUAL_PANEL_H - 124; // y=644..756 on 1024x768 bottom panel
const DUAL_QUICK_Y = DUAL_BAR_Y - 78;
const DUAL_QUICK_H = 64;
const DUAL_BAR_H = 112;
const DUAL_BTN_GAP = 14;
const DUAL_BTN_PAD = 16;
const DUAL_BTN_COUNT = 5;
const DUAL_BTN_W = Math.floor((DUAL_W - DUAL_BTN_PAD * 2 - DUAL_BTN_GAP * (DUAL_BTN_COUNT - 1)) / DUAL_BTN_COUNT); // 187px each

const DUAL_TP_SENS = 1.4;
const DUAL_TAP_MS = 220;
const DUAL_TAP_DIST = 12;
const DUAL_TOUCH_DEADZONE_PX = 8;
const DUAL_DBL_TAP_MS = 250;
const DUAL_SWITCH_DEBOUNCE_MS = 350;

const dualState = {
  active: DUAL_ENABLED,
  mode: 'A',          // 'A' (top game + 5-btn touchpad), 'B' (bot direct touch + top off), 'C' (bot off), 'D1' (bot game menu + top freeze), 'D2' (top game + bot static menu freeze)
  pendingMode: null,
  switchLockUntil: 0,
  speed: 1,           // 1 | 2 | 3
  touchSensitivity: 1.0,
  dirty: true,
  forceFrames: 4,
  clearBothFrames: 0,
  btnHover: -1,
  swallowUntilUp: false,
  touchDown: false,
  touchBtn: -1,       // 0..4 for mode A bar, -2 for corner capsule
  downAt: 0,
  startX: 0,
  startY: 0,
  lastX: 0,
  lastY: 0,
  anchorX: 0,
  anchorY: 0,
  deadzoneBroken: false,
  moved: false,
  totalDist: 0,
  lastTapAt: 0,
  dragActive: false,
  twoFingerSeen: false,
  twoFingerDownAt: 0,
  pendingTapReleaseAt: 0,
  pendingTapWhich: null,
  cursorNx: -1,
  cursorNy: -1,
  topBlOff: false,
  blOff: false,
  uUvRect: -1,
  modeAEmpty: false,
  modeAContentRect: null,
  menuWasOpen: false,
  menuSig: '',
  menuScroll: 0,
  menuRows: [],
  menuDragActive: false,
  menuDragMoved: 0,
  menuDragLastY: 0,
  menuAnchorY: 0,
  menuDeadzoneBroken: false,
  menuDownAt: 0,
  glReady: false,
  glFailed: false,
  prog: 0,
  vbo: 0,
  vao: 0,
  tex: 0,
  uTex: -1,
  uFlipY: -1,
  uAlpha: -1,
  pillActiveSince: 0,
  canvas: null,
  ctx: null,
  bCornerCanvas: null,
  bCornerTex: 0,
  d1CornerCanvas: null,
  d1CornerTex: 0,
  d2CornerCanvas: null,
  d2CornerTex: 0,
  d2NoticeCanvas: null,
  d2NoticeTex: 0,
  d2NoticeUntil: 0,
  // Mode D freeze textures & state snapshot
  topFreezeTex: 0,
  topFreezeFromGL: true,
  botFreezeTex: 0,
  botFreezeFromGL: true,
  menuGameFreezeTex: 0,
  menuGameFreezeFromGL: true,
  hasMenuGameFreeze: false,
  hasBotFreeze: false,
  savedMenuState: null,
  pendingRestoreMenu: false,
  pendingMenuEnter: false,
  pendingMenuDeadline: 0,
  pendingMenuPrevMode: 'A',
  enteredMenuScene: false,
  captureTopPending: false,
  captureBotPending: false,
  afterCaptureAction: null,
  d1MaskBotUntilReady: false,
  d1MenuReadyForPresent: false,
  d2MaskTopUntilReady: false,
  d2TopReadyForPresent: false,
  lastSceneName: '',
  speedHooked: false,
  sysKeyDown: { back: false, menu: false },
};

function dualCornerPillAlpha(now) {
  const t = (now === undefined) ? nowMs() : now;
  const elapsed = Math.max(0, t - (dualState.pillActiveSince || 0));
  if (elapsed <= 2500) return 0.85;
  if (elapsed >= 3100) return 0.15;
  return 0.85 - ((elapsed - 2500) / 600) * 0.70;
}

function dualTouchCornerPill(now) {
  dualState.pillActiveSince = (now === undefined) ? nowMs() : now;
}

function isGameOnBottom() {
  return !!(dualState.active && (dualState.mode === 'B' || dualState.mode === 'D1'));
}

function isDualStickMouseDisabled() {
  return !!(dualState.active && proc.env.PMZ_DUAL_STICK_MOUSE !== '1');
}

function isDualDirectTouchActive() {
  return !!(dualState.active && (dualState.mode === 'B' || dualState.mode === 'D1') && !(typeof isMenuOpen === 'function' && isMenuOpen()));
}

function isMenuScene(sc) {
  if (!sc) return false;
  try {
    const smb = typeof Scene_MenuBase !== 'undefined' ? Scene_MenuBase : (globalThis.Scene_MenuBase || (globalThis.window && globalThis.window.Scene_MenuBase));
    if (typeof smb === 'function' && (sc instanceof smb)) return true;
  } catch (e) {}
  const nm = (sc.constructor && sc.constructor.name) ? String(sc.constructor.name) : '';
  if (!nm || nm === 'Scene_Map' || nm === 'Scene_Title' || nm === 'Scene_Boot' || nm === 'Scene_Battle') return false;
  return /(Menu|Item|Skill|Equip|Status|Options|Save|Load|Shop|Name)/i.test(nm);
}

function dualPanelSize() {
  return dualState.active ? { w: DUAL_W, h: DUAL_PANEL_H } : null;
}

function dualGameRegion() {
  if (!dualState.active) return null;
  return isGameOnBottom() ? DUAL_BOT_REG : DUAL_TOP_REG;
}

function dualSubRegion() {
  if (!dualState.active) return null;
  return isGameOnBottom() ? DUAL_TOP_REG : DUAL_BOT_REG;
}

function dualSetBacklight(on) {
  const wantOff = !on;
  if (dualState.blOff === wantOff) return;
  dualState.blOff = wantOff;
  if (!DUAL_BOT_BL_PATH) return;
  try { fs.writeFileSync(DUAL_BOT_BL_PATH, on ? '0\n' : '4\n'); } catch (e) {}
}

function dualSetTopBacklight(on, force) {
  const wantOff = !on;
  if (!force && dualState.topBlOff === wantOff) return;
  dualState.topBlOff = wantOff;
  if (!DUAL_TOP_BL_PATH) return;
  try { fs.writeFileSync(DUAL_TOP_BL_PATH, on ? '0\n' : '4\n'); } catch (e) {}
}
if (DUAL_ENABLED) {
  dualSetTopBacklight(true, true);
}

function dualHookSpeed() {
  if (!dualState.active || dualState.speedHooked) return;
  if (typeof SceneManager !== 'undefined' && typeof SceneManager.updateMain === 'function') {
    const orig = SceneManager.updateMain;
    if (!orig._pmzDualSpeed) {
      SceneManager.updateMain = function () {
        const res = orig.apply(this, arguments);
        if (dualState.speed > 1 && !isMenuOpen() && dualState.mode !== 'D1') {
          for (let i = 1; i < dualState.speed; i++) {
            try { orig.apply(this, arguments); } catch (e) { break; }
          }
        }
        return res;
      };
      SceneManager.updateMain._pmzDualSpeed = true;
    }
    dualState.speedHooked = true;
  }
}

function dualCanOpenGameMenu() {
  try {
    if (typeof SceneManager === 'undefined' || !SceneManager._scene) return false;
    if (typeof Scene_Map === 'undefined' || !(SceneManager._scene instanceof Scene_Map)) return false;
    if (typeof $gameParty === 'undefined' || !$gameParty) return false;
    if (typeof $gameParty.exists === 'function' && !$gameParty.exists()) return false;
    if (Array.isArray($gameParty._actors) && $gameParty._actors.length === 0) return false;
    if (typeof $gameMap !== 'undefined' && $gameMap && typeof $gameMap.isEventRunning === 'function' && $gameMap.isEventRunning()) return false;
    if (typeof $gameSystem !== 'undefined' && $gameSystem && typeof $gameSystem.isMenuEnabled === 'function' && !$gameSystem.isMenuEnabled()) return false;
    return true;
  } catch (e) {
    return false;
  }
}

function dualSnapshotMenuState() {
  try {
    if (typeof SceneManager === 'undefined' || !SceneManager._scene) return null;
    const sc = SceneManager._scene;
    const ctorName = (sc.constructor && sc.constructor.name) ? sc.constructor.name : 'Scene_Menu';
    let actorId = 0;
    try {
      if (typeof $gameParty !== 'undefined' && $gameParty && typeof $gameParty.menuActor === 'function') {
        const act = $gameParty.menuActor();
        if (act && typeof act.actorId === 'function') actorId = act.actorId();
      }
    } catch (e) {}
    const readIdx = (win) => (win && typeof win.index === 'function') ? (win.index() | 0) : -1;
    return {
      ctorName,
      actorId,
      indices: {
        cmd: readIdx(sc._commandWindow),
        cat: readIdx(sc._categoryWindow),
        item: readIdx(sc._itemWindow),
        skillType: readIdx(sc._skillTypeWindow),
        skill: readIdx(sc._skillWindow),
        slot: readIdx(sc._slotWindow),
        equipItem: readIdx(sc._equipItemWindow),
      },
    };
  } catch (e) {
    return null;
  }
}

function dualRestoreSavedMenuScene(snap) {
  try {
    if (typeof SceneManager === 'undefined' || typeof Scene_Menu === 'undefined') return false;
    let targetCtor = Scene_Menu;
    if (snap && snap.ctorName && snap.ctorName !== 'Scene_Menu') {
      const cand = globalThis[snap.ctorName];
      if (typeof cand === 'function' && typeof Scene_MenuBase !== 'undefined' && (cand.prototype instanceof Scene_MenuBase || cand === Scene_MenuBase)) {
        targetCtor = cand;
      }
    }
    if (snap && snap.actorId > 0 && typeof $gameParty !== 'undefined' && $gameParty && typeof $gameActors !== 'undefined' && $gameActors) {
      try {
        const act = $gameActors.actor(snap.actorId);
        if (act && typeof $gameParty.setMenuActor === 'function') $gameParty.setMenuActor(act);
      } catch (e) {}
    }
    // Build clean parent stack so pressing B returns cleanly to Scene_Menu -> Scene_Map
    if (Array.isArray(SceneManager._stack)) {
      while (SceneManager._stack.length > 0 && SceneManager._stack[SceneManager._stack.length - 1] !== Scene_Map) {
        SceneManager._stack.pop();
      }
      if (SceneManager._stack.length === 0 && typeof Scene_Map !== 'undefined') {
        SceneManager._stack.push(Scene_Map);
      }
      if (targetCtor !== Scene_Menu) {
        SceneManager._stack.push(Scene_Menu);
      }
    }
    SceneManager.goto(targetCtor);
    dualState.pendingRestoreMenu = !!snap;
    return true;
  } catch (e) {
    log('DUAL restore menu scene failed, fallback to Scene_Menu: ' + (e && e.stack ? e.stack : e));
    try {
      if (typeof SceneManager !== 'undefined' && typeof Scene_Menu !== 'undefined') {
        SceneManager.push(Scene_Menu);
        dualState.pendingRestoreMenu = false;
        return true;
      }
    } catch (e2) {}
    return false;
  }
}

function dualSuppressFade(sc) {
  if (!sc) return;
  try {
    if (typeof sc._fadeDuration === 'number' && sc._fadeDuration > 0) sc._fadeDuration = 0;
    if (typeof sc._fadeOpacity === 'number' && sc._fadeOpacity > 0) sc._fadeOpacity = 0;
    if (typeof sc.updateFade === 'function' && sc._fadeSprite && typeof sc._fadeSprite.opacity === 'number') {
      sc._fadeSprite.opacity = 0;
    }
  } catch (e) {}
}

function dualApplySavedWindowIndices() {
  if (!dualState.pendingRestoreMenu || !dualState.savedMenuState) return;
  try {
    if (typeof SceneManager === 'undefined' || !SceneManager._scene) return;
    const sc = SceneManager._scene;
    if (typeof sc.isStarted === 'function' && !sc.isStarted()) return;
    dualState.pendingRestoreMenu = false;
    dualSuppressFade(sc);
    const idx = dualState.savedMenuState.indices || {};
    const setIdx = (win, v) => {
      if (win && v >= 0 && typeof win.select === 'function') {
        try {
          win.select(v);
          if (typeof win.refresh === 'function') win.refresh();
          if (typeof win.updateCursor === 'function') win.updateCursor();
        } catch (e) {}
      }
    };
    setIdx(sc._commandWindow, idx.cmd);
    setIdx(sc._categoryWindow, idx.cat);
    setIdx(sc._itemWindow, idx.item);
    setIdx(sc._skillTypeWindow, idx.skillType);
    setIdx(sc._skillWindow, idx.skill);
    setIdx(sc._slotWindow, idx.slot);
    setIdx(sc._equipItemWindow, idx.equipItem);
  } catch (e) {
    dualState.pendingRestoreMenu = false;
  }
}

function dualReturnToMapFromMenu() {
  try {
    if (typeof SceneManager === 'undefined' || typeof Scene_Map === 'undefined') return;
    if (Array.isArray(SceneManager._stack)) {
      SceneManager._stack.length = 0;
    }
    SceneManager.goto(Scene_Map);
  } catch (e) {
    log('DUAL return to map error: ' + (e && e.stack ? e.stack : e));
  }
}

function dualClearModeDCache() {
  dualState.hasBotFreeze = false;
  dualState.savedMenuState = null;
  dualState.pendingRestoreMenu = false;
}

function dualSetMode(next) {
  if (!dualState.active) return;
  if (next !== 'A' && next !== 'B' && next !== 'C' && next !== 'D1' && next !== 'D2') next = 'A';
  const now = nowMs();
  if (now < dualState.switchLockUntil) return;
  if (dualState.mode === next && !dualState.pendingMode) return;
  dualState.switchLockUntil = now + DUAL_SWITCH_DEBOUNCE_MS;
  dualState.pendingMode = next;
}

function dualEnterModeDFromA() {
  if (!dualState.active) return;
  const now = nowMs();
  if (now < dualState.switchLockUntil) return;
  if (typeof SceneManager !== 'undefined' && isMenuScene(SceneManager._scene)) {
    dualState.enteredMenuScene = true;
    dualState.pendingMenuEnter = false;
    dualSetMode('D1');
    return;
  }
  if (dualState.hasBotFreeze) {
    dualSetMode('D2');
    return;
  }
  if (!dualCanOpenGameMenu()) {
    dualState.d2NoticeUntil = now + 2000;
    dualTouchCornerPill(now);
    dualState.dirty = true;
    dualState.forceFrames = 2;
    return;
  }
  dualState.switchLockUntil = now + DUAL_SWITCH_DEBOUNCE_MS;
  dualState.pendingMenuEnter = true;
  dualState.pendingMenuDeadline = now + 2000;
  dualState.pendingMenuPrevMode = dualState.mode;
  dualState.enteredMenuScene = false;
  dualState.captureTopPending = true;
  dualState.afterCaptureAction = () => {
    try {
      const sm = typeof SceneManager !== 'undefined' ? SceneManager : globalThis.SceneManager;
      const scMenu = typeof Scene_Menu !== 'undefined' ? Scene_Menu : globalThis.Scene_Menu;
      if (sm && scMenu) sm.push(scMenu);
    } catch (e) {}
    log('[DS] state A->D1 (pending)');
    dualState.pendingMode = 'D1';
  };
  dualState.forceFrames = 4;
}

function dualLockMenuToD2() {
  if (!dualState.active || dualState.mode !== 'D1') return;
  const now = nowMs();
  if (now < dualState.switchLockUntil) return;
  dualState.switchLockUntil = now + DUAL_SWITCH_DEBOUNCE_MS;
  dualState.pendingMenuEnter = false;
  dualState.enteredMenuScene = false;
  dualState.savedMenuState = dualSnapshotMenuState();
  dualState.captureBotPending = true;
  dualState.afterCaptureAction = () => {
    dualState.hasBotFreeze = true;
    dualReturnToMapFromMenu();
    dualState.d2MaskTopUntilReady = !!dualState.topFreezeTex;
    dualState.d2TopReadyForPresent = false;
    dualState.pendingMode = 'D2';
  };
  dualState.forceFrames = 4;
}

function dualUnlockD2ToD1() {
  if (!dualState.active || dualState.mode !== 'D2') return;
  const now = nowMs();
  if (now < dualState.switchLockUntil) return;
  if (!dualCanOpenGameMenu()) {
    dualState.d2NoticeUntil = now + 2000;
    dualTouchCornerPill(now);
    dualState.dirty = true;
    dualState.forceFrames = 2;
    return;
  }
  dualState.switchLockUntil = now + DUAL_SWITCH_DEBOUNCE_MS;
  dualState.pendingMenuEnter = true;
  dualState.pendingMenuDeadline = now + 2000;
  dualState.pendingMenuPrevMode = 'D2';
  dualState.enteredMenuScene = false;
  dualState.captureTopPending = true;
  dualState.afterCaptureAction = () => {
    if (dualRestoreSavedMenuScene(dualState.savedMenuState)) {
      log('[DS] state D2->D1 (pending)');
      dualState.d1MaskBotUntilReady = !!(dualState.hasBotFreeze && dualState.botFreezeTex);
      dualState.d1MenuReadyForPresent = false;
      dualState.pendingMode = 'D1';
    } else {
      dualState.pendingMenuEnter = false;
    }
  };
  dualState.forceFrames = 4;
}

function dualApplyPendingMode() {
  if (!dualState.active) return;

  // Auto-clean saved menu cache when returning to Scene_Title
  try {
    if (typeof SceneManager !== 'undefined' && SceneManager._scene) {
      const sname = SceneManager._scene.constructor ? SceneManager._scene.constructor.name : '';
      if (sname && sname !== dualState.lastSceneName) {
        dualState.lastSceneName = sname;
        if (sname === 'Scene_Title' || sname === 'Scene_Load') {
          dualClearModeDCache();
          dualState.pendingMenuEnter = false;
          dualState.enteredMenuScene = false;
          if (dualState.mode === 'D1' || dualState.mode === 'D2') dualState.pendingMode = 'A';
        }
      }
    }
  } catch (e) {}

  // In D2, fallback capture if a plugin skipped _nextScene and jumped directly to a menu scene
  if (dualState.mode === 'D2' && !dualState.pendingMode) {
    try {
      const sm = typeof SceneManager !== 'undefined' ? SceneManager : globalThis.SceneManager;
      if (sm && isMenuScene(sm._scene)) {
        log('[DS] D2 fallback captured _scene -> D1');
        dualState.enteredMenuScene = true;
        dualState.pendingMenuEnter = false;
        if (!dualState.topFreezeTex && sm._backgroundBitmap && sm._backgroundBitmap._canvas) {
          try {
            const bgC = sm._backgroundBitmap._canvas;
            const bgCtx = bgC.getContext && bgC.getContext('2d');
            if (bgCtx && dualEnsureGL()) {
              if (!dualState.topFreezeTex) dualState.topFreezeTex = pmz.createTexture();
              pmz.bindTexture(0x0DE1, dualState.topFreezeTex);
              pmz.texParameteri(0x0DE1, 0x2801, 0x2601);
              pmz.texParameteri(0x0DE1, 0x2800, 0x2601);
              pmz.texParameteri(0x0DE1, 0x2802, 0x812F);
              pmz.texParameteri(0x0DE1, 0x2803, 0x812F);
              pmz.texImage2D(0x0DE1, 0, 0x1908, bgC.width, bgC.height, 0, 0x1908, 0x1401, bgCtx.getImageData(0, 0, bgC.width, bgC.height).data);
              dualState.topFreezeFromGL = false;
            }
          } catch (e2) {}
        }
        dualState.pendingMode = 'D1';
      }
    } catch (e) {}
  }

  // In D1, manage transition lock -> enteredMenuScene -> return to D2 only after real menu exit
  if (dualState.mode === 'D1' && !dualState.pendingMode && !dualState.captureBotPending) {
    dualApplySavedWindowIndices();
    try {
      const curSc = (typeof SceneManager !== 'undefined') ? SceneManager._scene : null;
      if (isMenuScene(curSc)) {
        const started = (typeof curSc.isStarted !== 'function' || curSc.isStarted());
        if (started && !dualState.pendingRestoreMenu) {
          dualSuppressFade(curSc);
          if (dualState.d1MaskBotUntilReady) dualState.d1MenuReadyForPresent = true;
        }
        if (!dualState.enteredMenuScene) {
          dualState.enteredMenuScene = true;
          dualState.pendingMenuEnter = false;
          const sn = (curSc && curSc.constructor && curSc.constructor.name) ? curSc.constructor.name : 'Menu';
          log('[DS] state D1 (' + sn + ') gameOnBottom=' + isGameOnBottom());
        }
      } else if (dualState.pendingMenuEnter) {
        if (nowMs() >= dualState.pendingMenuDeadline) {
          dualState.pendingMenuEnter = false;
          dualState.d1MaskBotUntilReady = false;
          dualState.d1MenuReadyForPresent = false;
          const fb = dualState.pendingMenuPrevMode || 'A';
          log('[DS] timeout waiting menu -> fallback ' + fb);
          dualState.pendingMode = fb;
        }
      } else if (dualState.enteredMenuScene) {
        dualState.enteredMenuScene = false;
        dualState.d2MaskTopUntilReady = !!dualState.topFreezeTex;
        dualState.d2TopReadyForPresent = false;
        dualState.pendingMode = 'D2';
      }
    } catch (e) {}
  }

  // In D2, unmask top screen only once Scene_Map is ready
  if (dualState.mode === 'D2' && !dualState.pendingMode && dualState.d2MaskTopUntilReady) {
    try {
      const curSc = (typeof SceneManager !== 'undefined') ? SceneManager._scene : null;
      const scMap = typeof Scene_Map !== 'undefined' ? Scene_Map : globalThis.Scene_Map;
      if (curSc && scMap && (curSc instanceof scMap) && (typeof curSc.isStarted !== 'function' || curSc.isStarted())) {
        dualSuppressFade(curSc);
        dualState.d2TopReadyForPresent = true;
      }
    } catch (e) {}
  }

  if (!dualState.pendingMode) return;
  const next = dualState.pendingMode;
  dualState.pendingMode = null;
  if (dualState.mode === next) return;
  try {
    dualReleaseActiveMouse();
    const prevBottom = isGameOnBottom();
    dualState.mode = next;
    if (next !== 'D1') {
      dualState.pendingMenuEnter = false;
      dualState.enteredMenuScene = false;
      dualState.d1MaskBotUntilReady = false;
      dualState.d1MenuReadyForPresent = false;
    } else {
      try {
        dualApplySavedWindowIndices();
        const curSc = (typeof SceneManager !== 'undefined') ? SceneManager._scene : null;
        if (isMenuScene(curSc) && (typeof curSc.isStarted !== 'function' || curSc.isStarted()) && !dualState.pendingRestoreMenu) {
          dualSuppressFade(curSc);
          if (dualState.d1MaskBotUntilReady) dualState.d1MenuReadyForPresent = true;
        }
      } catch (e) {}
    }
    if (next !== 'D2') {
      dualState.d2MaskTopUntilReady = false;
      dualState.d2TopReadyForPresent = false;
    } else if (dualState.d2MaskTopUntilReady) {
      try {
        const curSc = (typeof SceneManager !== 'undefined') ? SceneManager._scene : null;
        const scMap = typeof Scene_Map !== 'undefined' ? Scene_Map : globalThis.Scene_Map;
        if (curSc && scMap && (curSc instanceof scMap) && (typeof curSc.isStarted !== 'function' || curSc.isStarted())) {
          dualSuppressFade(curSc);
          dualState.d2TopReadyForPresent = true;
        }
      } catch (e) {}
    }
    dualSetTopBacklight(next !== 'B');
    dualSetBacklight(next !== 'C');
    if ((next === 'B' || next === 'D1') && typeof vmouse !== 'undefined' && vmouse) {
      vmouse.visibleUntil = 0;
    }
    if (next === 'D2') {
      if (typeof setVirtualMouseMode === 'function' && typeof vmouseMode !== 'undefined' && vmouseMode) {
        setVirtualMouseMode(false, true);
      }
      if (typeof resetVirtualMouseMotion === 'function') {
        resetVirtualMouseMotion();
      } else if (typeof vmouse !== 'undefined' && vmouse) {
        vmouse.visibleUntil = 0; vmouse.lx = 0; vmouse.ly = 0; vmouse.rx = 0; vmouse.ry = 0;
      }
    }
    if (next === 'B' || next === 'D1' || next === 'D2') {
      dualTouchCornerPill();
    }
    const nextBottom = isGameOnBottom();
    if (prevBottom !== nextBottom && mainGL && typeof mainGL.setPanelRegion === 'function') {
      mainGL.setPanelRegion(dualGameRegion());
      if (typeof ensureMousePos === 'function') ensureMousePos();
    }
    dualState.clearBothFrames = 4;
    dualState.dirty = true;
    dualState.forceFrames = 4;
    log('[DS] mode -> ' + next + ' gameOnBottom=' + nextBottom);
  } catch (e) {
    log('DUAL mode switch error: ' + (e && e.stack ? e.stack : e));
  }
}

function dualTriggerExclusiveHotkey() {
  if (!dualState.active) return;
  if (dualState.mode === 'D1') dualLockMenuToD2();
  else if (dualState.mode === 'D2') dualSetMode('A');
  else if (dualState.mode === 'A') dualEnterModeDFromA();
}

function dualCheckCombo(btn, down, btnDown) {
  if (!dualState.active || !down) return false;
  if (btn === 'y' && btnDown.has('leftshoulder') && btnDown.has('rightshoulder')) {
    dualTriggerExclusiveHotkey();
    return true;
  }
  return false;
}

function isDualLiveSplitActive() {
  const ls = globalThis.__pmzLiveSplit;
  return !!(ls && ls.active);
}

function isDualQuickBarEnabled() {
  const ls = globalThis.__pmzLiveSplit;
  if (ls) return !!(ls.showCheats && ls.dsQuickBar);
  const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
  return !!(m && m.settings && m.settings.showCheats && m.settings.dsQuickBar);
}

function dualHandleSysKey(e, btnDown) {
  if (!dualState.active) return false;
  const down = !!e.down;
  if (e.key === 'back' || e.key === 'menu') {
    const wasDown = !!dualState.sysKeyDown[e.key];
    dualState.sysKeyDown[e.key] = down;
    if (!down || wasDown) return e.key === 'back';
    if (btnDown && btnDown.has('rightshoulder')) {
      dualTriggerExclusiveHotkey();
      return true;
    }
    if (e.key === 'back') {
      if (typeof isMenuOpen === 'function' && isMenuOpen()) {
        if (isDualLiveSplitActive()) {
          const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
          if (m && typeof m.toggleLiveSplitFocus === 'function') m.toggleLiveSplitFocus();
        } else {
          dualMenuTapKey(27);
        }
        dualState.dirty = true;
        dualState.forceFrames = 3;
        return true;
      }
      if (dualState.mode === 'D1') {
        dualLockMenuToD2();
        return true;
      }
      if (dualState.mode === 'D2' || dualState.mode === 'B') {
        dualSetMode('A');
        return true;
      }
      return false;
    }
  }
  return false;
}

function dualHitButtonA(x, y) {
  if (y < DUAL_BAR_Y || y > DUAL_BAR_Y + DUAL_BAR_H) return -1;
  for (let i = 0; i < DUAL_BTN_COUNT; i++) {
    const bx = DUAL_BTN_PAD + i * (DUAL_BTN_W + DUAL_BTN_GAP);
    if (x >= bx && x <= bx + DUAL_BTN_W) return i;
  }
  return -1;
}

function dualHitQuickA(x, y) {
  if (!isDualQuickBarEnabled()) return -1;
  if (y < DUAL_QUICK_Y || y > DUAL_QUICK_Y + DUAL_QUICK_H) return -1;
  for (let i = 0; i < DUAL_BTN_COUNT; i++) {
    const bx = DUAL_BTN_PAD + i * (DUAL_BTN_W + DUAL_BTN_GAP);
    if (x >= bx && x <= bx + DUAL_BTN_W) return i;
  }
  return -1;
}

function dualTriggerQuickA(idx) {
  const cheatsApi = globalThis.PMZ_CHEATS || (globalThis.window && globalThis.window.PMZ_CHEATS);
  if (!cheatsApi) return;
  if (idx === 0) {
    const cur = typeof cheatsApi.getSpeed === 'function' ? cheatsApi.getSpeed() : 1;
    const next = cur >= 4 ? 1 : cur + 1;
    if (typeof cheatsApi.setSpeed === 'function') cheatsApi.setSpeed(next);
    dualState.speed = next;
  } else if (idx === 1) {
    const msgApi = globalThis.PMZ_MSG_ASSIST || (globalThis.window && globalThis.window.PMZ_MSG_ASSIST);
    if (msgApi && typeof msgApi.cycleMode === 'function') {
      msgApi.cycleMode();
    } else if (cheatsApi.state) {
      cheatsApi.state.fastForward = !cheatsApi.state.fastForward;
    }
  } else if (idx === 2 && cheatsApi.state) {
    cheatsApi.state.godMode = !cheatsApi.state.godMode;
  } else if (idx === 3 && cheatsApi.state) {
    cheatsApi.state.noclip = !cheatsApi.state.noclip;
  } else if (idx === 4 && cheatsApi.actions && typeof cheatsApi.actions.fullHeal === 'function') {
    cheatsApi.actions.fullHeal();
  }
  dualState.dirty = true;
  dualState.forceFrames = 2;
}

function dualHitCornerCapsule(x, y) {
  return x >= DUAL_W - 156 && x <= DUAL_W && y >= 0 && y <= 64;
}

function dualTriggerButtonA(idx) {
  if (idx === 0) {
    const menuApi = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
    if (menuApi && typeof menuApi.command === 'function') {
      try { menuApi.command('menu'); } catch (e) {}
    }
  } else if (idx === 1) {
    dualEnterModeDFromA();
  } else if (idx === 2) {
    dualSetMode('B');
  } else if (idx === 3) {
    dualHookSpeed();
    dualState.speed = dualState.speed === 1 ? 2 : (dualState.speed === 2 ? 3 : 1);
    dualState.dirty = true;
    dualState.forceFrames = 3;
  } else if (idx === 4) {
    dualSetMode('C');
  }
}

function dualSyncCursorIndicator() {
  const b = mouseBounds();
  dualState.cursorNx = Math.max(0, Math.min(1, (vmouse.x - b.left) / Math.max(1, b.width - 1)));
  dualState.cursorNy = Math.max(0, Math.min(1, (vmouse.y - b.top) / Math.max(1, b.height - 1)));
}

function dualMapDirectToGame(tx, ty) {
  const b = mouseBounds();
  const gx = DUAL_BOT_REG.x + tx;
  const gy = DUAL_BOT_REG.y + ty;
  return {
    gx: Math.max(b.left, Math.min(b.right - 1, gx)),
    gy: Math.max(b.top, Math.min(b.bottom - 1, gy)),
  };
}

function dualReleaseActiveMouse() {
  const silent = isDualDirectTouchActive();
  if (dualState.pendingTapWhich) {
    const w = dualState.pendingTapWhich;
    dualState.pendingTapWhich = null;
    dualState.pendingTapReleaseAt = 0;
    mouseRelease('dualtouch:tap:' + w, w, silent);
  }
  if (dualState.dragActive) {
    dualState.dragActive = false;
    mouseRelease('dualtouch:drag', 'left', silent);
  }
  if (dualState.touchDown) {
    dualState.touchDown = false;
    mouseRelease('dualtouch:left', 'left', true);
  }
}

function dualStepTimers(now) {
  if (!dualState.active) return;
  if (dualState.pendingTapWhich && now >= dualState.pendingTapReleaseAt) {
    const w = dualState.pendingTapWhich;
    dualState.pendingTapWhich = null;
    dualState.pendingTapReleaseAt = 0;
    mouseRelease('dualtouch:tap:' + w, w);
  }
  if (dualState.d2NoticeUntil > 0 && now >= dualState.d2NoticeUntil) {
    dualState.d2NoticeUntil = 0;
    dualState.dirty = true;
    dualState.forceFrames = 2;
  }
}

function dualMenuSuppressOverlay() {
  return !!(dualState.active && typeof isMenuOpen === 'function' && isMenuOpen());
}

function dualReadDomText(el) {
  if (!el) return '';
  if (el._text !== undefined && el._text !== '') return String(el._text);
  if (el.textContent !== undefined && el.textContent !== '') return String(el.textContent);
  let out = '';
  if (Array.isArray(el.children)) {
    for (const c of el.children) out += dualReadDomText(c);
  }
  return out;
}

function dualParseMenuDom() {
  const res = { title: 'PocketMZ', notes: [], rows: [], selIdx: -1, numcur: '', numdisp: '', numbtns: [], pager: null, sig: '' };
  if (typeof doc === 'undefined' || !doc || typeof doc.getElementById !== 'function') return res;
  const layer = doc.getElementById('pmzMenu');
  if (!layer || !layer.children || !layer.children[0]) return res;
  const box = layer.children[0];
  const walk = (list) => {
    for (const el of (list || [])) {
      const cls = String((el.className != null ? el.className : (el._attrs && el._attrs.class)) || '');
      const tag = String(el.tagName || '').toUpperCase();
      if (tag === 'H1') {
        res.title = dualReadDomText(el).trim() || 'PocketMZ';
      } else if (cls.includes('numcur')) {
        res.numcur = dualReadDomText(el).trim();
      } else if (cls.includes('numdisp')) {
        res.numdisp = dualReadDomText(el).trim();
      } else if (cls.includes('numgrid')) {
        for (const b of (el.children || [])) {
          const bc = String((b.className != null ? b.className : (b._attrs && b._attrs.class)) || '');
          if (bc.includes('numbtn')) {
            res.numbtns.push({ text: dualReadDomText(b).trim(), sel: bc.includes('sel'), act: bc.includes('act') });
          }
        }
      } else if (cls.includes('row')) {
        const ch = el.children || [];
        const lab = (ch[0] ? dualReadDomText(ch[0]) : dualReadDomText(el)).trim();
        let val = '';
        if (ch[1]) {
          const c1Cls = String((ch[1].className != null ? ch[1].className : (ch[1]._attrs && ch[1]._attrs.class)) || '');
          if (!c1Cls.includes('fav-btn')) val = dualReadDomText(ch[1]).trim();
        }
        const sel = cls.includes('sel');
        const dim = cls.includes('dim');
        const ds = el.dataset || {};
        const isPageRow = ds.pageRow === '1';
        const fav = ds.fav === '1' ? true : (ds.fav === '0' ? false : null);
        if (sel) res.selIdx = res.rows.length;
        res.rows.push({ lab, val, sel, dim, isPageRow, fav });
      } else if (cls.includes('pmz-pager')) {
        const ds = el.dataset || {};
        const ch = el.children || [];
        const pCls = String((ch[0] && (ch[0].className != null ? ch[0].className : (ch[0]._attrs && ch[0]._attrs.class))) || '');
        const nCls = String((ch[2] && (ch[2].className != null ? ch[2].className : (ch[2]._attrs && ch[2]._attrs.class))) || '');
        res.pager = {
          cur: parseInt(ds.curPage, 10) || 0,
          total: parseInt(ds.totalPages, 10) || 1,
          prevText: ch[0] ? dualReadDomText(ch[0]).trim() : '[L1 上一页]',
          midText: ch[1] ? dualReadDomText(ch[1]).trim() : '',
          nextText: ch[2] ? dualReadDomText(ch[2]).trim() : '[下一页 R1]',
          hasPrev: !pCls.includes('dim'),
          hasNext: !nCls.includes('dim'),
        };
      } else if (cls.includes('ask') || cls.includes('note')) {
        const t = dualReadDomText(el).trim();
        if (t) res.notes.push(t);
      } else if (cls.includes('list')) {
        walk(el.children);
      }
    }
  };
  walk(box.children);
  res.liveSplit = isDualLiveSplitActive();
  const ls = globalThis.__pmzLiveSplit;
  res.liveFocus = (ls && ls.focus) || 'cheat';
  res.focusBanner = (ls && ls.focusBanner) || '';
  res.closeLabel = (ls && ls.closeLabel) || '关闭同显';
  res.sig = (res.liveSplit ? 'LS:' + res.liveFocus + '|' : '') + res.title + '|' + (res.pager ? (res.pager.cur + '/' + res.pager.total + '|') : '') + res.numcur + '|' + res.numdisp + '|' + res.numbtns.map(b => (b.sel ? '*' : '') + b.text).join(',') + '|' + res.notes.join(';') + '|' + res.rows.map(r => (r.sel ? '*' : '') + (r.dim ? '~' : '') + (r.fav === true ? '★' : r.fav === false ? '☆' : '') + r.lab + '=' + r.val).join('|');
  return res;
}

function dualMenuTapKey(code) {
  if (typeof fireKey !== 'function') return;
  fireKey('keydown', code);
  fireKey('keyup', code);
}

function dualGetMenuLayout(parsed) {
  const listY0 = 68;
  const barY = DUAL_PANEL_H - 76;
  const hasNotes = !!(parsed && parsed.notes && parsed.notes.length > 0);
  const hasPager = !!(parsed && parsed.pager && parsed.pager.total > 1);
  const pagerH = hasPager ? 44 : 0;
  const pagerY = barY - pagerH - 6;
  const availBottom = hasPager ? pagerY : barY;
  const listBottom = hasNotes ? (availBottom - 26) : (availBottom - 6);
  const rowH = hasPager ? (hasNotes ? 60 : 56) : 60;
  const maxVis = Math.max(1, Math.floor((listBottom - listY0) / rowH));
  return { listY0, barY, pagerY, pagerH, hasPager, listBottom, rowH, maxVis };
}

function dualHandleMenuTouch(e) {
  const tx = Number(e.x) || 0, ty = Number(e.y) || 0;
  const now = nowMs();
  if (e.type === 'touchstart') {
    dualState.menuDragActive = true;
    dualState.menuDragMoved = 0;
    dualState.menuDragLastY = ty;
    dualState.menuAnchorY = ty;
    dualState.menuDeadzoneBroken = false;
    dualState.menuDownAt = now;
    dualState.menuPageHolding = false;
    const parsed = dualParseMenuDom();
    const layCheck = dualGetMenuLayout(parsed);
    if (layCheck.hasPager && hitY >= layCheck.pagerY && hitY < layCheck.pagerY + layCheck.pagerH) {
      if (tx < DUAL_W * 0.36 && parsed.pager.hasPrev) {
        dualMenuTapKey(33); // PageUp / L1
      } else if (tx > DUAL_W * 0.64 && parsed.pager.hasNext) {
        dualMenuTapKey(34); // PageDown / R1
      }
      dualState.dirty = true;
      dualState.forceFrames = 3;
      return;
    }
    if (parsed.numbtns.length === 0) {
      const lay = dualGetMenuLayout(parsed);
      if (ty >= lay.listY0 && ty < lay.listBottom) {
        const first = Math.floor(dualState.menuScroll);
        const hitIdx = first + Math.floor((ty - lay.listY0) / lay.rowH);
        const row = parsed.rows[hitIdx];
        if (row && row.isPageRow && (hitIdx - first) < lay.maxVis) {
          const valRight = (row.fav !== null) ? (DUAL_W - 104) : (DUAL_W - 44);
          const valLeft = valRight - 260;
          if (tx >= valLeft && tx < valLeft + 68) {
            const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
            if (m && typeof m.startPageRepeat === 'function') { m.startPageRepeat(-1, 'touch:page'); dualState.menuPageHolding = true; dualState.dirty = true; dualState.forceFrames = 3; }
          } else if (tx > valRight - 68 && tx <= valRight) {
            const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
            if (m && typeof m.startPageRepeat === 'function') { m.startPageRepeat(1, 'touch:page'); dualState.menuPageHolding = true; dualState.dirty = true; dualState.forceFrames = 3; }
          }
        }
      }
    }
    return;
  }
  if (e.type === 'touchmove' && dualState.menuDragActive) {
    if (!dualState.menuDeadzoneBroken) {
      if (Math.abs(ty - dualState.menuAnchorY) <= DUAL_TOUCH_DEADZONE_PX) return;
      dualState.menuDeadzoneBroken = true;
      dualState.menuDragLastY = dualState.menuAnchorY;
      if (dualState.menuPageHolding) {
        dualState.menuPageHolding = false;
        const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
        if (m && typeof m.stopPageRepeat === 'function') m.stopPageRepeat();
      }
    }
    const dy = ty - dualState.menuDragLastY;
    dualState.menuDragMoved += Math.abs(dy);
    dualState.menuDragLastY = ty;
    const parsed = dualParseMenuDom();
    const layCheck = dualGetMenuLayout(parsed);
    if (layCheck.hasPager && hitY >= layCheck.pagerY && hitY < layCheck.pagerY + layCheck.pagerH) {
      if (tx < DUAL_W * 0.36 && parsed.pager.hasPrev) {
        dualMenuTapKey(33); // PageUp / L1
      } else if (tx > DUAL_W * 0.64 && parsed.pager.hasNext) {
        dualMenuTapKey(34); // PageDown / R1
      }
      dualState.dirty = true;
      dualState.forceFrames = 3;
      return;
    }
    const lay = dualGetMenuLayout(parsed);
    const maxScr = Math.max(0, dualState.menuRows.length - lay.maxVis);
    if (ty >= lay.listY0 && ty < lay.barY && maxScr > 0) {
      dualState.menuScroll = Math.max(0, Math.min(maxScr, dualState.menuScroll - dy / lay.rowH));
      dualState.dirty = true;
    }
    return;
  }
  if ((e.type === 'touchend' || e.type === 'touchcancel') && dualState.menuDragActive) {
    dualState.menuDragActive = false;
    if (dualState.menuPageHolding) {
      dualState.menuPageHolding = false;
      const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
      if (m && typeof m.stopPageRepeat === 'function') m.stopPageRepeat();
      dualState.dirty = true;
      dualState.forceFrames = 3;
      return;
    }
    if (e.type === 'touchcancel' || dualState.menuDragMoved > 18 || (now - dualState.menuDownAt) > 450) return;
    const hitY = dualState.menuDeadzoneBroken ? ty : dualState.menuAnchorY;
    if (isDualLiveSplitActive() && hitY < 64) {
      const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
      if (tx >= DUAL_W - 158) {
        if (m && typeof m.exitLiveSplit === 'function') m.exitLiveSplit();
      } else {
        if (m && typeof m.toggleLiveSplitFocus === 'function') m.toggleLiveSplitFocus();
      }
      dualState.dirty = true;
      dualState.forceFrames = 3;
      return;
    }

    const barY = DUAL_PANEL_H - 76;
    if (hitY >= barY) {
      if (tx < DUAL_W / 2) dualMenuTapKey(13);
      else dualMenuTapKey(27);
      dualState.dirty = true;
      dualState.forceFrames = 3;
      return;
    }
    const parsed = dualParseMenuDom();
    const layCheck = dualGetMenuLayout(parsed);
    if (layCheck.hasPager && hitY >= layCheck.pagerY && hitY < layCheck.pagerY + layCheck.pagerH) {
      if (tx < DUAL_W * 0.36 && parsed.pager.hasPrev) {
        dualMenuTapKey(33); // PageUp / L1
      } else if (tx > DUAL_W * 0.64 && parsed.pager.hasNext) {
        dualMenuTapKey(34); // PageDown / R1
      }
      dualState.dirty = true;
      dualState.forceFrames = 3;
      return;
    }
    if (parsed.numbtns.length > 0) {
      const cols = 6, gap = 10, x0 = 20, y0 = 194, cellW = Math.floor((DUAL_W - 40 - gap * (cols - 1)) / cols), cellH = 112;
      if (tx >= x0 && hitY >= y0 && hitY < barY) {
        const col = Math.floor((tx - x0) / (cellW + gap));
        const row = Math.floor((hitY - y0) / (cellH + gap));
        const inCellX = (tx - x0) - col * (cellW + gap);
        const inCellY = (hitY - y0) - row * (cellH + gap);
        const nidx = row * cols + col;
        if (col >= 0 && col < cols && row >= 0 && inCellX <= cellW && inCellY <= cellH && nidx >= 0 && nidx < parsed.numbtns.length) {
          if (typeof window !== 'undefined' && window.PMZ_MENU && window.PMZ_MENU.numpad && typeof window.PMZ_MENU.numpad.tapIndex === 'function') {
            window.PMZ_MENU.numpad.tapIndex(nidx);
          } else {
            const curSel = Math.max(0, parsed.numbtns.findIndex(b => b.sel));
            const dr = Math.floor(nidx / cols) - Math.floor(curSel / cols);
            const dc = (nidx % cols) - (curSel % cols);
            if (dr > 0) for (let i = 0; i < dr; i++) dualMenuTapKey(40);
            else if (dr < 0) for (let i = 0; i < -dr; i++) dualMenuTapKey(38);
            if (dc > 0) for (let i = 0; i < dc; i++) dualMenuTapKey(39);
            else if (dc < 0) for (let i = 0; i < -dc; i++) dualMenuTapKey(37);
            dualMenuTapKey(13);
          }
          dualState.dirty = true;
          dualState.forceFrames = 3;
        }
      }
      return;
    }
    const lay = dualGetMenuLayout(parsed);
    const listY0 = lay.listY0;
    const rowH = lay.rowH;
    if (hitY >= listY0 && hitY < lay.listBottom) {
      const first = Math.floor(dualState.menuScroll);
      const hitIdx = first + Math.floor((hitY - listY0) / rowH);
      if (hitIdx >= 0 && hitIdx < parsed.rows.length && (hitIdx - first) < lay.maxVis) {
        const row = parsed.rows[hitIdx];
        const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
        if (row && row.fav !== null && tx >= DUAL_W - 96) {
          if (m && typeof m.toggleRowFav === 'function') {
            m.toggleRowFav(hitIdx);
            dualState.dirty = true;
            dualState.forceFrames = 3;
            return;
          }
        }
        if (row && row.isPageRow) {
          if (m && typeof m.openJumpPage === 'function') {
            m.openJumpPage();
            dualState.dirty = true;
            dualState.forceFrames = 3;
            return;
          }
        }
        if (parsed.liveSplit && parsed.liveFocus === 'game') {
          if (m && typeof m.touchRowInGameFocus === 'function') {
            m.touchRowInGameFocus(hitIdx);
            dualState.dirty = true;
            dualState.forceFrames = 3;
            return;
          }
        }
        const curIdx = parsed.selIdx >= 0 ? parsed.selIdx : 0;
        const diff = hitIdx - curIdx;
        if (diff > 0) for (let i = 0; i < diff; i++) dualMenuTapKey(40);
        else if (diff < 0) for (let i = 0; i < -diff; i++) dualMenuTapKey(38);

        const valRight = (row && row.fav !== null) ? (DUAL_W - 104) : (DUAL_W - 44);
        const valLeft = valRight - 260;
        if (row && row.val && tx >= valLeft && tx <= valRight) {
          dualMenuTapKey(tx < (valLeft + valRight) / 2 ? 37 : 39);
        } else if (hitIdx === curIdx || !row.val) {
          dualMenuTapKey(13);
        }
        dualState.dirty = true;
        dualState.forceFrames = 3;
      }
    }
  }
}

function dualHandleTouch(e) {
  if (!dualState.active) return;
  const tx = Number(e.x) || 0, ty = Number(e.y) || 0;
  const now = nowMs();

  if (dualState.mode === 'C') {
    if (e.type === 'touchstart') {
      dualSetMode('A');
      dualState.swallowUntilUp = true;
    } else if (e.type === 'touchend') {
      dualState.swallowUntilUp = false;
    }
    return;
  }

  if (dualState.swallowUntilUp) {
    if (e.type === 'touchend') {
      dualState.swallowUntilUp = false;
      dualState.downAt = 0;
      dualState.moved = false;
      dualState.deadzoneBroken = false;
      dualState.totalDist = 0;
      dualState.lastTapAt = 0;
    }
    return;
  }

  if (typeof isMenuOpen === 'function' && isMenuOpen()) {
    dualHandleMenuTouch(e);
    return;
  }

  if (e.type === 'touchstart') {
    if (dualState.mode === 'D2') {
      if (dualHitCornerCapsule(tx, ty)) {
        dualState.touchBtn = -2;
        dualTouchCornerPill(now);
      } else {
        dualState.touchBtn = -3;
      }
      return;
    }

    if (dualState.mode === 'A') {
      const qbtn = dualHitQuickA(tx, ty);
      if (qbtn >= 0) {
        dualState.quickTouchBtn = qbtn;
        dualState.dirty = true;
        dualState.forceFrames = 2;
        return;
      }
      const btn = dualHitButtonA(tx, ty);
      if (btn >= 0) {
        dualState.touchBtn = btn;
        dualState.btnHover = btn;
        dualState.dirty = true;
        dualState.forceFrames = 2;
        return;
      }
      if (ty >= (isDualQuickBarEnabled() ? DUAL_QUICK_Y : DUAL_BAR_Y)) {
        dualState.swallowUntilUp = true;
        return;
      }

      dualState.downAt = now;
      dualState.startX = tx;
      dualState.startY = ty;
      dualState.lastX = tx;
      dualState.lastY = ty;
      dualState.anchorX = tx;
      dualState.anchorY = ty;
      dualState.deadzoneBroken = false;
      dualState.moved = false;
      dualState.totalDist = 0;
      dualState.twoFingerSeen = !!e.twoFinger;
      dualState.twoFingerDownAt = e.twoFinger ? now : 0;

      ensureMousePos();
      if (!e.twoFinger && dualState.lastTapAt > 0 && (now - dualState.lastTapAt) <= DUAL_DBL_TAP_MS) {
        dualState.dragActive = true;
        dualState.lastTapAt = 0;
        try { mousePress('dualtouch:drag', 'left'); } catch (err) {}
      } else {
        dualState.dragActive = false;
        dualState.lastTapAt = 0;
      }
      dualSyncCursorIndicator();
      dualState.dirty = true;
      return;
    }

    // Mode B or Mode D1: bottom direct touch
    if (dualHitCornerCapsule(tx, ty)) {
      dualState.touchBtn = -2;
      dualTouchCornerPill(now);
      return;
    }
    if (e.twoFinger) {
      dualReleaseActiveMouse();
      dualState.twoFingerSeen = true;
      dualState.twoFingerDownAt = now;
      return;
    }
    dualState.anchorX = tx;
    dualState.anchorY = ty;
    dualState.deadzoneBroken = false;
    const pt = dualMapDirectToGame(tx, ty);
    try { moveMouseTo(pt.gx, pt.gy, now, false, true, true); } catch (err) {}
    dualState.touchDown = true;
    try { mousePress('dualtouch:left', 'left', true); } catch (err) {}
    return;
  }

  if (e.type === 'touchmove') {
    if (dualState.touchBtn >= 0 || dualState.touchBtn === -2 || dualState.touchBtn === -3) return;
    if (e.twoFinger) {
      if (!dualState.twoFingerSeen) {
        dualState.twoFingerSeen = true;
        dualState.twoFingerDownAt = now;
      }
      if (dualState.dragActive) {
        dualState.dragActive = false;
        mouseRelease('dualtouch:drag', 'left');
      }
      return;
    }
    if (dualState.mode === 'A') {
      if (dualState.twoFingerSeen) return;
      if (!dualState.deadzoneBroken) {
        const anchorDist = Math.hypot(tx - dualState.anchorX, ty - dualState.anchorY);
        if (anchorDist <= DUAL_TOUCH_DEADZONE_PX) return;
        dualState.deadzoneBroken = true;
        dualState.moved = true;
        dualState.lastX = dualState.anchorX;
        dualState.lastY = dualState.anchorY;
      }
      const tpSens = DUAL_TP_SENS * (Number(dualState.touchSensitivity) || 1.0);
      const dx = (tx - dualState.lastX) * tpSens;
      const dy = (ty - dualState.lastY) * tpSens;
      dualState.totalDist += Math.hypot(tx - dualState.lastX, ty - dualState.lastY);
      dualState.lastX = tx;
      dualState.lastY = ty;
      ensureMousePos();
      try { moveMouseTo(vmouse.x + dx, vmouse.y + dy, now, false); } catch (err) {}
      dualSyncCursorIndicator();
      dualState.dirty = true;
      return;
    }
    // Mode B / D1
    if (dualState.twoFingerSeen || !dualState.touchDown) return;
    if (dualHitCornerCapsule(tx, ty)) return;
    if (!dualState.deadzoneBroken) {
      if (Math.hypot(tx - dualState.anchorX, ty - dualState.anchorY) <= DUAL_TOUCH_DEADZONE_PX) return;
      dualState.deadzoneBroken = true;
    }
    const pt = dualMapDirectToGame(tx, ty);
    try { moveMouseTo(pt.gx, pt.gy, now, false, true); } catch (err) {}
    return;
  }

  if (e.type === 'touchend') {
    if (dualState.quickTouchBtn >= 0) {
      const qbtn = dualState.quickTouchBtn;
      dualState.quickTouchBtn = -1;
      dualState.dirty = true;
      dualState.forceFrames = 2;
      if (dualHitQuickA(tx, ty) === qbtn) dualTriggerQuickA(qbtn);
      return;
    }
    if (dualState.touchBtn >= 0) {
      const btn = dualState.touchBtn;
      dualState.touchBtn = -1;
      dualState.btnHover = -1;
      dualState.dirty = true;
      dualState.forceFrames = 2;
      if (dualHitButtonA(tx, ty) === btn) dualTriggerButtonA(btn);
      return;
    }
    if (dualState.touchBtn === -2) {
      dualState.touchBtn = -1;
      if (dualHitCornerCapsule(tx, ty)) {
        if (dualState.mode === 'B' || dualState.mode === 'D2') dualSetMode('A');
        else if (dualState.mode === 'D1') dualLockMenuToD2();
      }
      return;
    }
    if (dualState.touchBtn === -3) {
      dualState.touchBtn = -1;
      if (dualState.mode === 'D2' && !dualHitCornerCapsule(tx, ty)) {
        dualUnlockD2ToD1();
      }
      return;
    }

    if (dualState.twoFingerSeen) {
      const dt2 = now - dualState.twoFingerDownAt;
      dualState.twoFingerSeen = false;
      dualState.twoFingerDownAt = 0;
      if (dt2 <= 350) {
        const silent = isDualDirectTouchActive();
        ensureMousePos();
        if (dualState.pendingTapWhich) {
          mouseRelease('dualtouch:tap:' + dualState.pendingTapWhich, dualState.pendingTapWhich, silent);
        }
        dualState.pendingTapWhich = 'right';
        dualState.pendingTapReleaseAt = now + 35;
        mousePress('dualtouch:tap:right', 'right', silent);
      }
      return;
    }

    if (dualState.mode === 'A') {
      if (dualState.dragActive) {
        dualState.dragActive = false;
        dualState.lastTapAt = 0;
        try { mouseRelease('dualtouch:drag', 'left'); } catch (err) {}
      } else if (!dualState.moved && dualState.downAt > 0 && (now - dualState.downAt) <= DUAL_TAP_MS && dualState.totalDist <= DUAL_TAP_DIST) {
        ensureMousePos();
        if (dualState.pendingTapWhich) {
          mouseRelease('dualtouch:tap:' + dualState.pendingTapWhich, dualState.pendingTapWhich);
        }
        dualState.pendingTapWhich = 'left';
        dualState.pendingTapReleaseAt = now + 35;
        dualState.lastTapAt = now;
        mousePress('dualtouch:tap:left', 'left');
      } else {
        dualState.lastTapAt = 0;
      }
      dualState.downAt = 0;
      dualState.moved = false;
      dualState.deadzoneBroken = false;
      dualState.totalDist = 0;
      dualState.dirty = true;
      dualState.forceFrames = 2;
      return;
    }

    // Mode B / D1
    if (dualState.touchDown) {
      dualState.touchDown = false;
      if (!dualState.deadzoneBroken) {
        const pt = dualMapDirectToGame(dualState.anchorX, dualState.anchorY);
        moveMouseTo(pt.gx, pt.gy, now, false, true);
      }
      mouseRelease('dualtouch:left', 'left', true);
    }
  }
}

function dualNeedsDraw() {
  if (!dualState.active) return false;
  if (dualState.pendingMode || dualState.captureTopPending || dualState.captureBotPending) return true;
  const menuNow = (typeof isMenuOpen === 'function') && isMenuOpen();
    if (menuNow) {
    if (dualState.mode === 'C') { dualSetMode('A'); return true; }
    const parsed = dualParseMenuDom();
    const layCheck = dualGetMenuLayout(parsed);
    if (layCheck.hasPager && hitY >= layCheck.pagerY && hitY < layCheck.pagerY + layCheck.pagerH) {
      if (tx < DUAL_W * 0.36 && parsed.pager.hasPrev) {
        dualMenuTapKey(33); // PageUp / L1
      } else if (tx > DUAL_W * 0.64 && parsed.pager.hasNext) {
        dualMenuTapKey(34); // PageDown / R1
      }
      dualState.dirty = true;
      dualState.forceFrames = 3;
      return;
    }
    const lay = dualGetMenuLayout(parsed);
    if (!dualState.menuWasOpen || parsed.sig !== dualState.menuSig) {
      dualState.menuWasOpen = true;
      dualState.menuSig = parsed.sig;
      dualState.menuRows = parsed.rows;
      if (parsed.selIdx >= 0) {
        if (parsed.selIdx < Math.floor(dualState.menuScroll)) dualState.menuScroll = parsed.selIdx;
        else if (parsed.selIdx >= Math.floor(dualState.menuScroll) + lay.maxVis) dualState.menuScroll = parsed.selIdx - (lay.maxVis - 1);
      }
      dualState.dirty = true;
      dualState.forceFrames = 3;
    }
    return dualState.dirty || dualState.forceFrames > 0;
  } else if (dualState.menuWasOpen) {
    dualState.menuWasOpen = false;
    dualState.hasMenuGameFreeze = false;
    dualState.menuSig = '';
    dualState.menuScroll = 0;
    dualState.dirty = true;
    dualState.forceFrames = 4;
    if (mainGL) mainGL._clearFrames = Math.max(mainGL._clearFrames || 0, 3);
    return true;
  }
  if (dualState.mode === 'C') return false;
  if (dualState.pendingMenuEnter || dualState.d1MaskBotUntilReady || dualState.d2MaskTopUntilReady) return true;
  return dualState.dirty || dualState.forceFrames > 0 || dualState.clearBothFrames > 0;
}

function dualEnsureGL() {
  if (dualState.glReady) return true;
  if (dualState.glFailed) return false;
  const gl = mainGL;
  if (!gl) return false;
  try {
    const prevFb = gl._fb ? gl._fb._id : (gl._defaultFboId || 0);
    const prevProg = gl._bound && gl._bound.prog ? gl._bound.prog._id : 0;
    const prevAb = gl._bound && gl._bound.ab ? gl._bound.ab._id : 0;
    const canVao = typeof pmz.createVertexArray === 'function' && typeof pmz.bindVertexArray === 'function';
    const useVao = !!(gl._hasVao && canVao);
    const prevVaoId = (useVao && gl._bound && gl._bound.vao) ? (gl._bound.vao._id || 0) : 0;
    const prevActUnit = gl._activeUnit || 0;
    pmz.activeTexture(0x84C0);
    const prevTex0 = gl._bound && gl._bound.tex2d && gl._bound.tex2d[0] ? gl._bound.tex2d[0]._id : 0;

    const vsSrc = 'attribute vec2 a_pos; uniform float u_flipY; uniform vec4 u_uvRect; varying vec2 v_uv; void main(){ vec2 b=vec2(a_pos.x*0.5+0.5, u_flipY > 0.5 ? (a_pos.y*0.5+0.5) : (0.5-a_pos.y*0.5)); v_uv=u_uvRect.xy + b * u_uvRect.zw; gl_Position=vec4(a_pos,0.0,1.0); }';
    const fsSrc = 'precision mediump float; uniform sampler2D u_tex; uniform float u_alpha; varying vec2 v_uv; void main(){ gl_FragColor=texture2D(u_tex, v_uv) * vec4(1.0, 1.0, 1.0, u_alpha); }';
    const vs = pmz.createShader(0x8B31), fs = pmz.createShader(0x8B30);
    pmz.shaderSource(vs, vsSrc); pmz.compileShader(vs);
    pmz.shaderSource(fs, fsSrc); pmz.compileShader(fs);
    const prog = pmz.createProgram();
    pmz.attachShader(prog, vs); pmz.attachShader(prog, fs);
    pmz.bindAttribLocation(prog, 0, 'a_pos');
    pmz.linkProgram(prog);
    pmz.deleteShader(vs); pmz.deleteShader(fs);
    if (!pmz.getProgramParameter(prog, 0x8B82)) {
      pmz.deleteProgram(prog);
      pmz.useProgram(prevProg);
      pmz.activeTexture(0x84C0 + prevActUnit);
      dualState.glFailed = true;
      return false;
    }

    const vbo = pmz.createBuffer();
    let vao = 0;
    if (useVao) {
      vao = pmz.createVertexArray();
      pmz.bindVertexArray(vao);
      pmz.bindBuffer(0x8892, vbo);
      pmz.bufferData(0x8892, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), 0x88E4);
      pmz.enableVertexAttribArray(0);
      pmz.vertexAttribPointer(0, 2, 0x1406, false, 8, 0);
      pmz.bindVertexArray(prevVaoId);
    } else {
      pmz.bindBuffer(0x8892, vbo);
      pmz.bufferData(0x8892, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), 0x88E4);
    }

    const mkTex = () => {
      const t = pmz.createTexture();
      pmz.bindTexture(0x0DE1, t);
      pmz.texParameteri(0x0DE1, 0x2801, 0x2601);
      pmz.texParameteri(0x0DE1, 0x2800, 0x2601);
      pmz.texParameteri(0x0DE1, 0x2802, 0x812F);
      pmz.texParameteri(0x0DE1, 0x2803, 0x812F);
      return t;
    };

    const tex = mkTex();

    pmz.bindBuffer(0x8892, prevAb);
    pmz.bindTexture(0x0DE1, prevTex0);
    pmz.activeTexture(0x84C0 + prevActUnit);
    pmz.useProgram(prevProg);
    pmz.bindFramebuffer(0x8D40, prevFb);

    const canvas = doc.createElement('canvas');
    canvas.width = DUAL_W;
    canvas.height = DUAL_PANEL_H;
    const ctx = canvas.getContext('2d');

    dualState.prog = prog;
    dualState.vbo = vbo;
    dualState.vao = vao;
    dualState.tex = tex;
    dualState.uTex = pmz.getUniformLocation(prog, 'u_tex');
    dualState.uFlipY = pmz.getUniformLocation(prog, 'u_flipY');
    dualState.uAlpha = pmz.getUniformLocation(prog, 'u_alpha');
    dualState.uUvRect = pmz.getUniformLocation(prog, 'u_uvRect');
    dualState.canvas = canvas;
    dualState.ctx = ctx;
    dualState.glReady = true;
    return true;
  } catch (e) {
    dualState.glFailed = true;
    log('DUAL GL init failed: ' + e);
    return false;
  }
}

function dualCaptureRegionToTex(texProp, reg) {
  let tex = dualState[texProp];
  if (!tex) {
    tex = pmz.createTexture();
    pmz.bindTexture(0x0DE1, tex);
    pmz.texParameteri(0x0DE1, 0x2801, 0x2601);
    pmz.texParameteri(0x0DE1, 0x2800, 0x2601);
    pmz.texParameteri(0x0DE1, 0x2802, 0x812F);
    pmz.texParameteri(0x0DE1, 0x2803, 0x812F);
    pmz.texImage2D(0x0DE1, 0, 0x1908, reg.width, reg.height, 0, 0x1908, 0x1401, null);
    dualState[texProp] = tex;
  } else {
    pmz.bindTexture(0x0DE1, tex);
  }
  pmz.bindFramebuffer(0x8D40, 0);
  pmz.copyTexSubImage2D(0x0DE1, 0, 0, 0, reg.x | 0, reg.glY | 0, reg.width | 0, reg.height | 0);
  if (texProp === 'topFreezeTex') dualState.topFreezeFromGL = true;
  else if (texProp === 'botFreezeTex') dualState.botFreezeFromGL = true;
}

function dualRedrawCanvas() {
  const ctx = dualState.ctx;
  if (!ctx) return;
  const W = DUAL_W, H = DUAL_PANEL_H;
  ctx.clearRect(0, 0, W, H);

  if (dualState.menuWasOpen || (typeof isMenuOpen === 'function' && isMenuOpen())) {
    const parsed = dualParseMenuDom();
    const layCheck = dualGetMenuLayout(parsed);
    if (layCheck.hasPager && hitY >= layCheck.pagerY && hitY < layCheck.pagerY + layCheck.pagerH) {
      if (tx < DUAL_W * 0.36 && parsed.pager.hasPrev) {
        dualMenuTapKey(33); // PageUp / L1
      } else if (tx > DUAL_W * 0.64 && parsed.pager.hasNext) {
        dualMenuTapKey(34); // PageDown / R1
      }
      dualState.dirty = true;
      dualState.forceFrames = 3;
      return;
    }
    dualState.menuRows = parsed.rows;
    ctx.fillStyle = '#181a20';
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = parsed.liveSplit ? (parsed.liveFocus === 'game' ? '#1a202c' : '#284574') : '#1f2531';
    ctx.fillRect(0, 0, W, 62);
    ctx.fillStyle = parsed.liveSplit && parsed.liveFocus === 'cheat' ? '#5c9eff' : '#343e50';
    ctx.fillRect(0, 61, W, 1);
    if (parsed.liveSplit) {
      ctx.fillStyle = parsed.liveFocus === 'game' ? '#cbd5e1' : '#ffffff';
      ctx.font = 'bold 21px sans-serif';
      ctx.fillText(parsed.focusBanner, 24, 39);
      ctx.fillStyle = '#3b242c';
      ctx.fillRect(W - 156, 10, 140, 42);
      ctx.strokeStyle = '#7b3e4e';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(W - 156, 10, 140, 42);
      ctx.fillStyle = '#ffd0db';
      ctx.font = 'bold 18px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(parsed.closeLabel, W - 86, 37);
      ctx.textAlign = 'left';
    } else {
      ctx.fillStyle = '#f2bd38';
      ctx.font = 'bold 24px sans-serif';
      ctx.fillText('PocketMZ 菜单  >  ' + parsed.title + '   [模式: ' + dualState.mode + ']', 28, 39);
      ctx.fillStyle = '#9aa8bf';
      ctx.font = '16px sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText('物理[返回]: 锁页/回上屏  |  R1+返回: 切模式', W - 24, 38);
      ctx.textAlign = 'left';
    }

    if (parsed.notes.length > 0) {
      const layN = dualGetMenuLayout(parsed);
      const noteY = layN.hasPager ? (layN.pagerY - 8) : (H - 92);
      ctx.fillStyle = '#9aa8bf';
      ctx.font = '18px sans-serif';
      ctx.fillText(parsed.notes[0], 28, noteY);
    }

    if (parsed.numbtns.length > 0) {
      ctx.fillStyle = '#9aa8bf';
      ctx.font = '20px sans-serif';
      ctx.fillText(parsed.numcur, 28, 94);
      ctx.fillStyle = '#11141c';
      ctx.fillRect(20, 108, W - 40, 66);
      ctx.strokeStyle = '#343e50';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(20, 108, W - 40, 66);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 34px sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(parsed.numdisp || '0', W - 36, 152);
      ctx.textAlign = 'left';

      const cols = 6, gap = 10, x0 = 20, y0 = 194, cellW = Math.floor((W - 40 - gap * (cols - 1)) / cols), cellH = 112;
      for (let i = 0; i < parsed.numbtns.length; i++) {
        const b = parsed.numbtns[i];
        const col = i % cols, row = Math.floor(i / cols);
        const bx = x0 + col * (cellW + gap), by = y0 + row * (cellH + gap);
        ctx.fillStyle = b.sel ? '#f2bd38' : (b.act ? '#2d3b54' : '#1f2531');
        ctx.fillRect(bx, by, cellW, cellH);
        if (!b.sel) {
          ctx.strokeStyle = '#343e50';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(bx, by, cellW, cellH);
        }
        ctx.fillStyle = b.sel ? '#121418' : '#e8eef7';
        ctx.font = 'bold 24px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(b.text, bx + cellW / 2, by + cellH / 2 + 8);
      }
      ctx.textAlign = 'left';
    } else {
      const lay = dualGetMenuLayout(parsed);
      const listY0 = lay.listY0, rowH = lay.rowH, maxVis = lay.maxVis;
      const maxScr = Math.max(0, parsed.rows.length - maxVis);
      dualState.menuScroll = Math.max(0, Math.min(maxScr, dualState.menuScroll));
      const first = Math.floor(dualState.menuScroll);
      for (let vi = 0; vi < Math.min(maxVis, parsed.rows.length - first); vi++) {
        const idx = first + vi;
        const r = parsed.rows[idx];
        const ry = listY0 + vi * rowH;
        ctx.fillStyle = r.sel ? '#f2bd38' : '#1f2531';
        ctx.fillRect(20, ry + 4, W - 44, rowH - 8);
        if (!r.sel) {
          ctx.strokeStyle = '#343e50';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(20, ry + 4, W - 44, rowH - 8);
        }
        ctx.fillStyle = r.sel ? '#121418' : (r.dim ? '#6c778b' : '#e8eef7');
        ctx.font = 'bold 21px sans-serif';
        ctx.fillText(r.lab, 42, ry + Math.round(rowH * 0.62));
        if (r.val) {
          const valW = 260;
          const valX = (r.fav !== null && r.fav !== undefined) ? (W - 104 - valW) : (W - 44 - valW);
          ctx.fillStyle = r.sel ? '#1e2430' : '#283142';
          ctx.fillRect(valX, ry + 8, valW, rowH - 16);
          ctx.fillStyle = r.sel ? '#f2bd38' : '#e8eef7';
          ctx.font = 'bold 19px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(r.isPageRow ? ('‹  ' + r.val + '  ›') : ('<  ' + r.val + '  >'), valX + valW / 2, ry + Math.round(rowH * 0.62));
          ctx.textAlign = 'left';
        }
        if (r.fav !== null && r.fav !== undefined) {
          ctx.fillStyle = r.fav ? '#3e3315' : '#283142';
          ctx.fillRect(W - 96, ry + 8, 58, rowH - 16);
          ctx.fillStyle = r.fav ? '#ffd24d' : '#8b99b0';
          ctx.font = 'bold 24px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(r.fav ? '★' : '☆', W - 67, ry + Math.round(rowH * 0.66));
          ctx.textAlign = 'left';
        }
      }
      if (parsed.rows.length > maxVis) {
        const trackX = W - 14, trackY = listY0 + 4, trackH = maxVis * rowH - 8;
        ctx.fillStyle = '#252b38';
        ctx.fillRect(trackX, trackY, 6, trackH);
        const thumbH = Math.max(24, Math.round(trackH * maxVis / parsed.rows.length));
        const thumbY = trackY + Math.round((trackH - thumbH) * (maxScr > 0 ? first / maxScr : 0));
        ctx.fillStyle = '#5c9eff';
        ctx.fillRect(trackX, thumbY, 6, thumbH);
        ctx.fillStyle = '#9aa8bf';
        ctx.font = 'bold 14px sans-serif';
        ctx.textAlign = 'right';
        if (first > 0) ctx.fillText('▲', W - 20, listY0 + 14);
        if (first + maxVis < parsed.rows.length) ctx.fillText('▼', W - 20, listY0 + maxVis * rowH - 4);
        ctx.textAlign = 'left';
      }
    }

    const layP = dualGetMenuLayout(parsed);
    if (layP.hasPager && parsed.pager) {
      const pg = parsed.pager;
      const py = layP.pagerY, ph = layP.pagerH;
      const bw = Math.floor((W - 200) / 2);
      // Prev button
      ctx.fillStyle = pg.hasPrev ? '#263248' : '#181c24';
      ctx.fillRect(20, py, bw, ph);
      ctx.strokeStyle = pg.hasPrev ? '#4f8cff' : '#2a303f';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(20, py, bw, ph);
      ctx.fillStyle = pg.hasPrev ? '#ffffff' : '#5c667a';
      ctx.font = 'bold 19px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(pg.prevText, 20 + bw / 2, py + ph / 2 + 7);
      // Center indicator
      ctx.fillStyle = '#f2bd38';
      ctx.font = 'bold 19px sans-serif';
      ctx.fillText(pg.midText, W / 2, py + ph / 2 + 7);
      // Next button
      const nx = W - 20 - bw;
      ctx.fillStyle = pg.hasNext ? '#263248' : '#181c24';
      ctx.fillRect(nx, py, bw, ph);
      ctx.strokeStyle = pg.hasNext ? '#4f8cff' : '#2a303f';
      ctx.strokeRect(nx, py, bw, ph);
      ctx.fillStyle = pg.hasNext ? '#ffffff' : '#5c667a';
      ctx.fillText(pg.nextText, nx + bw / 2, py + ph / 2 + 7);
      ctx.textAlign = 'left';
    }

    const barY = H - 76;
    ctx.fillStyle = '#1f2531';
    ctx.fillRect(0, barY, W, 76);
    ctx.fillStyle = '#343e50';
    ctx.fillRect(0, barY, W, 1);
    const mBtns = ['[A / 轻点] 确认', '[B / 轻点] 返回'];
    const mbw = Math.floor((W - 48) / 2);
    for (let i = 0; i < 2; i++) {
      const bx = 16 + i * (mbw + 16);
      ctx.fillStyle = '#283142';
      ctx.fillRect(bx, barY + 12, mbw, 52);
      ctx.strokeStyle = '#3d495e';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(bx, barY + 12, mbw, 52);
      ctx.fillStyle = '#e8eef7';
      ctx.font = 'bold 20px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(mBtns[i], bx + mbw / 2, barY + 45);
    }
    ctx.textAlign = 'left';
    return;
  }

  // Mode A: pure dark base + compact bottom bar (zero full-screen texture fill when idle)
  ctx.fillStyle = '#0d1118';
  ctx.fillRect(0, 0, W, H);

  if (dualState.blOff || dualState.botOff) {
    dualState.modeAEmpty = true;
    dualState.modeAContentRect = null;
    return;
  }

  const quickOn = isDualQuickBarEnabled();
  const hasTouchFeedback = (dualState.cursorNx >= 0 && dualState.cursorNy >= 0) || !!dualState.dragActive;
  const padX = 16, padY = 16, padW = W - 32, padH = (quickOn ? DUAL_QUICK_Y : DUAL_BAR_Y) - 28;
  if (hasTouchFeedback) {
    ctx.fillStyle = '#141a24';
    ctx.fillRect(padX, padY, padW, padH);
    ctx.strokeStyle = '#2b3547';
    ctx.lineWidth = 2;
    ctx.strokeRect(padX, padY, padW, padH);

    ctx.fillStyle = '#5c6b82';
    ctx.font = '20px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('相对触控板：滑动仅移光标 | 轻点 = 左键 | 双击按住 = 拖拽 | 双指轻点 = 右键', W / 2, padY + padH / 2 + 6);
    ctx.textAlign = 'left';

    const cx = padX + Math.max(0, dualState.cursorNx) * padW;
    const cy = padY + Math.max(0, dualState.cursorNy) * padH;
    ctx.beginPath();
    ctx.arc(cx, cy, 22, 0, Math.PI * 2);
    ctx.fillStyle = dualState.dragActive ? 'rgba(255, 176, 64, 0.28)' : 'rgba(79, 140, 255, 0.22)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fillStyle = dualState.dragActive ? '#ffb040' : '#4f8cff';
    ctx.fill();
    dualState.modeAEmpty = false;
    dualState.modeAContentRect = null;
  } else {
    const contentTop = quickOn ? (DUAL_QUICK_Y - 8) : (DUAL_BAR_Y - 10);
    dualState.modeAEmpty = false;
    dualState.modeAContentRect = { x: 0, y: contentTop, w: W, h: H - contentTop };
  }

  if (quickOn) {
    const cheatsApi = globalThis.PMZ_CHEATS || (globalThis.window && globalThis.window.PMZ_CHEATS);
    const cState = cheatsApi && cheatsApi.state;
    const cSpd = cheatsApi && typeof cheatsApi.getSpeed === 'function' ? cheatsApi.getSpeed() : dualState.speed;
    const msgApi = globalThis.PMZ_MSG_ASSIST || (globalThis.window && globalThis.window.PMZ_MSG_ASSIST);
    const mMode = msgApi && typeof msgApi.getMode === 'function' ? msgApi.getMode() : ((cState && cState.fastForward) ? 'skip' : 'off');
    const qLabels = [
      '倍速: ' + cSpd + 'x',
      mMode === 'auto' ? '对话: AUTO' : mMode === 'skip' ? '对话: SKIP' : '对话: 关',
      '无敌: ' + (cState && cState.godMode ? '开' : '关'),
      '穿墙: ' + (cState && cState.noclip ? '开' : '关'),
      '满状态',
    ];
    const qActive = [cSpd > 1, mMode !== 'off', !!(cState && cState.godMode), !!(cState && cState.noclip), false];
    for (let i = 0; i < DUAL_BTN_COUNT; i++) {
      const bx = DUAL_BTN_PAD + i * (DUAL_BTN_W + DUAL_BTN_GAP);
      const on = qActive[i] || dualState.quickTouchBtn === i;
      ctx.fillStyle = on ? '#284574' : '#18202c';
      ctx.fillRect(bx, DUAL_QUICK_Y, DUAL_BTN_W, DUAL_QUICK_H);
      ctx.strokeStyle = on ? '#5c9eff' : '#2b3547';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(bx, DUAL_QUICK_Y, DUAL_BTN_W, DUAL_QUICK_H);
      ctx.fillStyle = on ? '#ffffff' : '#cbd5e1';
      ctx.font = 'bold 18px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(qLabels[i], bx + DUAL_BTN_W / 2, DUAL_QUICK_Y + DUAL_QUICK_H / 2 + 6);
    }
    ctx.textAlign = 'left';
  }

  const labels = [
    '菜单',
    '游戏菜单',
    '切下屏',
    '加速: ' + dualState.speed + 'x',
    '息屏',
  ];
  for (let i = 0; i < DUAL_BTN_COUNT; i++) {
    const bx = DUAL_BTN_PAD + i * (DUAL_BTN_W + DUAL_BTN_GAP);
    const active = (dualState.btnHover === i) || (i === 3 && dualState.speed > 1) || (i === 1 && dualState.hasBotFreeze);
    ctx.fillStyle = active ? '#284574' : '#1b2433';
    ctx.fillRect(bx, DUAL_BAR_Y, DUAL_BTN_W, DUAL_BAR_H);
    ctx.strokeStyle = active ? '#5c9eff' : '#334157';
    ctx.lineWidth = 2;
    ctx.strokeRect(bx, DUAL_BAR_Y, DUAL_BTN_W, DUAL_BAR_H);
    ctx.fillStyle = '#e8eef7';
    ctx.font = 'bold 21px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(labels[i], bx + DUAL_BTN_W / 2, DUAL_BAR_Y + DUAL_BAR_H / 2 + 8);
  }
  ctx.textAlign = 'left';
}

function dualSaveGLState(gl) {
  const canBindVao = typeof pmz.bindVertexArray === 'function';
  const useVao = !!(gl._hasVao && canBindVao);
  const curVaoObj = (gl._bound && gl._bound.vao) ? gl._bound.vao : gl._defVao;
  const prevActUnit = gl._activeUnit || 0;
  pmz.activeTexture(0x84C0);
  const prevTex0 = gl._bound && gl._bound.tex2d && gl._bound.tex2d[0] ? gl._bound.tex2d[0]._id : 0;
  const bl = Array.isArray(gl._blend) ? gl._blend : [1, 0, 1, 0];
  return {
    prevFb: gl._fb ? gl._fb._id : (gl._defaultFboId || 0),
    prevProg: gl._bound && gl._bound.prog ? gl._bound.prog._id : 0,
    prevAb: gl._bound && gl._bound.ab ? gl._bound.ab._id : 0,
    canBindVao,
    useVao,
    prevVaoId: (useVao && gl._bound && gl._bound.vao) ? (gl._bound.vao._id || 0) : 0,
    prevAttr0En: !!(curVaoObj && curVaoObj._attribEnabled && curVaoObj._attribEnabled[0]),
    prevAttr0: (curVaoObj && curVaoObj._attribState) ? curVaoObj._attribState[0] : null,
    prevActUnit,
    prevTex0,
    prevScissor: typeof gl.isEnabled === 'function' ? gl.isEnabled(0x0C11) : pmz.isEnabled(0x0C11),
    prevBlend: typeof gl.isEnabled === 'function' ? gl.isEnabled(0x0BE2) : pmz.isEnabled(0x0BE2),
    prevDepth: typeof gl.isEnabled === 'function' ? gl.isEnabled(0x0B71) : pmz.isEnabled(0x0B71),
    prevStencil: typeof gl.isEnabled === 'function' ? gl.isEnabled(0x0B90) : pmz.isEnabled(0x0B90),
    prevCull: typeof gl.isEnabled === 'function' ? gl.isEnabled(0x0B44) : pmz.isEnabled(0x0B44),
    prevBlendSrcRgb: bl[0],
    prevBlendDstRgb: bl[1],
    prevBlendSrcA: bl[2],
    prevBlendDstA: bl[3],
    prevColorMask: Array.isArray(gl._colorMask) ? gl._colorMask.slice(0, 4) : [true, true, true, true],
    prevClearColor: Array.isArray(gl._clearColor) ? gl._clearColor.slice(0, 4) : [0, 0, 0, 1],
  };
}

function dualRestoreGLState(gl, st) {
  if (st.useVao && dualState.vao) {
    pmz.bindVertexArray(st.prevVaoId);
  } else {
    if (st.prevAttr0 && st.prevAttr0.buf && !st.prevAttr0.buf._deleted && st.prevAttr0.buf._id) {
      pmz.bindBuffer(0x8892, st.prevAttr0.buf._id);
      pmz.vertexAttribPointer(0, st.prevAttr0.size, st.prevAttr0.type, st.prevAttr0.normalized, st.prevAttr0.stride, st.prevAttr0.offset);
    }
    if (!st.prevAttr0En && typeof pmz.disableVertexAttribArray === 'function') {
      pmz.disableVertexAttribArray(0);
    }
  }
  pmz.bindBuffer(0x8892, st.prevAb);
  pmz.useProgram(st.prevProg);
  pmz.bindTexture(0x0DE1, st.prevTex0);
  pmz.activeTexture(0x84C0 + st.prevActUnit);
  if (typeof pmz.blendFuncSeparate === 'function') {
    pmz.blendFuncSeparate(st.prevBlendSrcRgb, st.prevBlendDstRgb, st.prevBlendSrcA, st.prevBlendDstA);
  }
  if (st.prevColorMask && typeof pmz.colorMask === 'function') {
    pmz.colorMask(!!st.prevColorMask[0], !!st.prevColorMask[1], !!st.prevColorMask[2], !!st.prevColorMask[3]);
  }
  if (st.prevBlend) pmz.enable(0x0BE2); else pmz.disable(0x0BE2);
  if (st.prevDepth) pmz.enable(0x0B71); else pmz.disable(0x0B71);
  if (st.prevStencil) pmz.enable(0x0B90); else pmz.disable(0x0B90);
  if (st.prevCull) pmz.enable(0x0B44); else pmz.disable(0x0B44);
  if (st.prevScissor) pmz.enable(0x0C11); else pmz.disable(0x0C11);
  pmz.bindFramebuffer(0x8D40, st.prevFb);
  if (typeof gl._applyViewport === 'function') gl._applyViewport();
  if (typeof gl._applyScissor === 'function') gl._applyScissor();
}

function dualDrawQuad(st, texId, x, y, w, h, blend, flipY, alpha, uvRect) {
  const rx = Math.round(x), ry = Math.round(y), rw = Math.round(w), rh = Math.round(h);
  pmz.bindFramebuffer(0x8D40, 0);
  pmz.enable(0x0C11);
  pmz.scissor(rx, ry, rw, rh);
  pmz.viewport(rx, ry, rw, rh);
  if (blend) { pmz.enable(0x0BE2); pmz.blendFunc(0x0302, 0x0303); }
  else pmz.disable(0x0BE2);
  pmz.disable(0x0B71);
  pmz.disable(0x0B90);
  pmz.disable(0x0B44);
  if (typeof pmz.colorMask === 'function') pmz.colorMask(true, true, true, true);

  pmz.useProgram(dualState.prog);
  pmz.bindTexture(0x0DE1, texId);
  if (dualState.uTex >= 0) pmz.uniform1i(dualState.uTex, 0);
  if (dualState.uFlipY >= 0 && typeof pmz.uniform1f === 'function') pmz.uniform1f(dualState.uFlipY, flipY ? 1.0 : 0.0);
  if (dualState.uAlpha >= 0 && typeof pmz.uniform1f === 'function') pmz.uniform1f(dualState.uAlpha, alpha === undefined ? 1.0 : alpha);
  if (dualState.uUvRect >= 0 && typeof pmz.uniform4f === 'function') {
    const ur = uvRect || [0, 0, 1, 1];
    pmz.uniform4f(dualState.uUvRect, ur[0], ur[1], ur[2], ur[3]);
  }

  if (st.useVao && dualState.vao) {
    pmz.bindVertexArray(dualState.vao);
  } else {
    if (st.canBindVao && st.prevVaoId) pmz.bindVertexArray(0);
    pmz.bindBuffer(0x8892, dualState.vbo);
    pmz.enableVertexAttribArray(0);
    pmz.vertexAttribPointer(0, 2, 0x1406, false, 8, 0);
  }
  pmz.drawArrays(0x0005, 0, 4);
}

function dualMakeCapsuleTex(propCanvas, propTex, label, bg, stroke, width, height) {
  if (dualState[propTex]) return dualState[propTex];
  const ch = height || 36;
  const c = doc.createElement('canvas'); c.width = width || 120; c.height = ch;
  const x = c.getContext('2d');
  x.fillStyle = bg || 'rgba(20, 26, 36, 0.90)'; x.fillRect(0, 0, c.width, ch);
  x.strokeStyle = stroke || 'rgba(92, 158, 255, 0.90)'; x.lineWidth = 2; x.strokeRect(1, 1, c.width - 2, ch - 2);
  x.fillStyle = '#e8eef7'; x.font = 'bold 17px sans-serif'; x.textAlign = 'center';
  x.fillText(label, c.width / 2, Math.round(ch / 2) + 6);
  dualState[propCanvas] = c;
  const t = pmz.createTexture();
  pmz.bindTexture(0x0DE1, t);
  pmz.texParameteri(0x0DE1, 0x2801, 0x2601);
  pmz.texParameteri(0x0DE1, 0x2800, 0x2601);
  pmz.texParameteri(0x0DE1, 0x2802, 0x812F);
  pmz.texParameteri(0x0DE1, 0x2803, 0x812F);
  pmz.texImage2D(0x0DE1, 0, 0x1908, c.width, ch, 0, 0x1908, 0x1401, x.getImageData(0, 0, c.width, ch).data);
  dualState[propTex] = t;
  return t;
}

function dualPresent(frameDrew) {
  if (!dualState.active || dualState.mode === 'C') return;
  const gl = mainGL;
  if (!gl) return;
  const canCapture = (frameDrew === undefined) ? true : !!frameDrew;
  try {
    dualHookSpeed();
    if (!dualEnsureGL()) return;

    const st = dualSaveGLState(gl);

    // 1. Frame-boundary VRAM captures before swapWindow (only on valid rendered frames)
    if (canCapture && dualState.captureTopPending) {
      dualState.captureTopPending = false;
      dualCaptureRegionToTex('topFreezeTex', DUAL_TOP_REG);
    }
    if (canCapture && dualState.captureBotPending) {
      dualState.captureBotPending = false;
      dualCaptureRegionToTex('botFreezeTex', DUAL_BOT_REG);
    }

    // In D2, detect _nextScene -> menu (e.g. player pressed B button on map) BEFORE swapWindow
    if (canCapture && dualState.mode === 'D2' && !dualState.pendingMode && !dualState.afterCaptureAction) {
      try {
        const sm = typeof SceneManager !== 'undefined' ? SceneManager : globalThis.SceneManager;
        if (sm && sm._nextScene && isMenuScene(sm._nextScene)) {
          log('[DS] D2 detected _nextScene menu -> capture top & switch D1');
          dualCaptureRegionToTex('topFreezeTex', DUAL_TOP_REG);
          dualState.pendingMenuEnter = true;
          dualState.pendingMenuDeadline = nowMs() + 2000;
          dualState.pendingMenuPrevMode = 'D2';
          dualState.enteredMenuScene = false;
          dualState.d1MaskBotUntilReady = !!(dualState.hasBotFreeze && dualState.botFreezeTex);
          dualState.d1MenuReadyForPresent = false;
          dualState.pendingMode = 'D1';
        }
      } catch (e) {}
    }

    // In D1, if player backed out via B button (_nextScene -> Scene_Map) and no botFreeze yet, capture last menu frame
    if (canCapture && dualState.mode === 'D1' && !dualState.hasBotFreeze && !dualState.afterCaptureAction) {
      try {
        const sm = typeof SceneManager !== 'undefined' ? SceneManager : globalThis.SceneManager;
        const scMap = typeof Scene_Map !== 'undefined' ? Scene_Map : globalThis.Scene_Map;
        if (sm && sm._nextScene && scMap && (sm._nextScene instanceof scMap)) {
          dualCaptureRegionToTex('botFreezeTex', DUAL_BOT_REG);
          dualState.hasBotFreeze = true;
        }
      } catch (e) {}
    }

    if (dualState.clearBothFrames > 0) {
      if (dualState.mode === 'B') {
        pmz.bindFramebuffer(0x8D40, 0);
        pmz.enable(0x0C11);
        pmz.scissor(Math.round(DUAL_TOP_REG.x), Math.round(DUAL_TOP_REG.glY), Math.round(DUAL_TOP_REG.width), Math.round(DUAL_TOP_REG.height));
        pmz.viewport(Math.round(DUAL_TOP_REG.x), Math.round(DUAL_TOP_REG.glY), Math.round(DUAL_TOP_REG.width), Math.round(DUAL_TOP_REG.height));
        const cc = pmz.getFloatv(0x0C22, 4);
        pmz.clearColor(0, 0, 0, 1);
        pmz.clear(0x4000);
        pmz.clearColor(cc[0], cc[1], cc[2], cc[3]);
      }
      dualState.clearBothFrames--;
    }

    const menuOpenNow = dualState.menuWasOpen || (typeof isMenuOpen === 'function' && isMenuOpen());
    if (menuOpenNow) {
      if (isDualLiveSplitActive()) {
        dualState.hasMenuGameFreeze = false;
      } else if (!dualState.hasMenuGameFreeze && !isGameOnBottom() && canCapture) {
        dualCaptureRegionToTex('menuGameFreezeTex', DUAL_TOP_REG);
        dualState.menuGameFreezeFromGL = true;
        dualState.hasMenuGameFreeze = true;
      } else if (dualState.hasMenuGameFreeze && dualState.menuGameFreezeTex && !isGameOnBottom()) {
        dualDrawQuad(st, dualState.menuGameFreezeTex, DUAL_TOP_REG.x, DUAL_TOP_REG.glY, DUAL_TOP_REG.width, DUAL_TOP_REG.height, false, !!dualState.menuGameFreezeFromGL);
      }
      if (dualState.dirty) {
        dualRedrawCanvas();
        dualState.dirty = false;
        const bytes = dualState.ctx.getImageData(0, 0, DUAL_W, DUAL_PANEL_H).data;
        pmz.bindTexture(0x0DE1, dualState.tex);
        pmz.texImage2D(0x0DE1, 0, 0x1908, DUAL_W, DUAL_PANEL_H, 0, 0x1908, 0x1401, bytes);
      }
      dualDrawQuad(st, dualState.tex, DUAL_BOT_REG.x, DUAL_BOT_REG.glY, DUAL_BOT_REG.width, DUAL_BOT_REG.height, false, false);
    } else if (dualState.mode === 'A') {
      if (dualState.dirty) {
        dualRedrawCanvas();
        dualState.dirty = false;
        if (!dualState.modeAEmpty) {
          const bytes = dualState.ctx.getImageData(0, 0, DUAL_W, DUAL_PANEL_H).data;
          pmz.bindTexture(0x0DE1, dualState.tex);
          pmz.texImage2D(0x0DE1, 0, 0x1908, DUAL_W, DUAL_PANEL_H, 0, 0x1908, 0x1401, bytes);
        }
      }
      if (dualState.modeAEmpty) {
        pmz.bindFramebuffer(0x8D40, 0);
        pmz.enable(0x0C11);
        pmz.scissor(Math.round(DUAL_BOT_REG.x), Math.round(DUAL_BOT_REG.glY), Math.round(DUAL_BOT_REG.width), Math.round(DUAL_BOT_REG.height));
        pmz.viewport(Math.round(DUAL_BOT_REG.x), Math.round(DUAL_BOT_REG.glY), Math.round(DUAL_BOT_REG.width), Math.round(DUAL_BOT_REG.height));
        pmz.disable(0x0BE2);
        if (typeof pmz.clearColor === 'function') pmz.clearColor(13 / 255, 17 / 255, 24 / 255, 1);
        if (typeof pmz.clear === 'function') pmz.clear(0x4000);
        if (typeof pmz.clearColor === 'function') pmz.clearColor(st.prevClearColor[0], st.prevClearColor[1], st.prevClearColor[2], st.prevClearColor[3]);
      } else if (dualState.modeAContentRect && (dualState.modeAContentRect.w * dualState.modeAContentRect.h) < (DUAL_W * DUAL_PANEL_H * 0.65)) {
        const cr = dualState.modeAContentRect;
        pmz.bindFramebuffer(0x8D40, 0);
        pmz.enable(0x0C11);
        pmz.scissor(Math.round(DUAL_BOT_REG.x), Math.round(DUAL_BOT_REG.glY), Math.round(DUAL_BOT_REG.width), Math.round(DUAL_BOT_REG.height));
        pmz.viewport(Math.round(DUAL_BOT_REG.x), Math.round(DUAL_BOT_REG.glY), Math.round(DUAL_BOT_REG.width), Math.round(DUAL_BOT_REG.height));
        pmz.disable(0x0BE2);
        if (typeof pmz.clearColor === 'function') pmz.clearColor(13 / 255, 17 / 255, 24 / 255, 1);
        if (typeof pmz.clear === 'function') pmz.clear(0x4000);
        if (typeof pmz.clearColor === 'function') pmz.clearColor(st.prevClearColor[0], st.prevClearColor[1], st.prevClearColor[2], st.prevClearColor[3]);
        const sx = DUAL_BOT_REG.width / DUAL_W;
        const sy = DUAL_BOT_REG.height / DUAL_PANEL_H;
        const qx = DUAL_BOT_REG.x + cr.x * sx;
        const qh = cr.h * sy;
        const qy = DUAL_BOT_REG.glY + (DUAL_PANEL_H - cr.y - cr.h) * sy;
        const uvRect = [cr.x / DUAL_W, cr.y / DUAL_PANEL_H, cr.w / DUAL_W, cr.h / DUAL_PANEL_H];
        dualDrawQuad(st, dualState.tex, qx, qy, cr.w * sx, qh, false, false, 1.0, uvRect);
      } else {
        dualDrawQuad(st, dualState.tex, DUAL_BOT_REG.x, DUAL_BOT_REG.glY, DUAL_BOT_REG.width, DUAL_BOT_REG.height, false, false);
      }
    } else if (dualState.mode === 'B') {
      dualState.dirty = false;
      const bTex = dualMakeCapsuleTex('bCornerCanvas', 'bCornerTex', '切回上屏', 'rgba(20,26,36,0.92)', 'rgba(92,158,255,0.95)', 116, 36);
      dualDrawQuad(st, bTex, DUAL_W - 124, DUAL_PANEL_H - 44, 116, 36, true, false, dualCornerPillAlpha());
    } else if (dualState.mode === 'D1') {
      dualState.dirty = false;
      if (dualState.topFreezeTex) {
        dualDrawQuad(st, dualState.topFreezeTex, DUAL_TOP_REG.x, DUAL_TOP_REG.glY, DUAL_TOP_REG.width, DUAL_TOP_REG.height, false, !!dualState.topFreezeFromGL, 1.0);
      }
      if (dualState.d1MaskBotUntilReady) {
        if (dualState.d1MenuReadyForPresent) {
          dualState.d1MaskBotUntilReady = false;
          dualState.d1MenuReadyForPresent = false;
        } else if (dualState.hasBotFreeze && dualState.botFreezeTex) {
          dualDrawQuad(st, dualState.botFreezeTex, DUAL_BOT_REG.x, DUAL_BOT_REG.glY, DUAL_BOT_REG.width, DUAL_BOT_REG.height, false, !!dualState.botFreezeFromGL, 1.0);
        }
      }
      const d1Tex = dualMakeCapsuleTex('d1CornerCanvas', 'd1CornerTex', '锁页回上', 'rgba(20,26,36,0.92)', 'rgba(242,189,56,0.95)', 116, 36);
      dualDrawQuad(st, d1Tex, DUAL_W - 124, DUAL_PANEL_H - 44, 116, 36, true, false, dualCornerPillAlpha());
    } else if (dualState.mode === 'D2') {
      dualState.dirty = false;
      if (dualState.d2MaskTopUntilReady) {
        if (dualState.d2TopReadyForPresent) {
          dualState.d2MaskTopUntilReady = false;
          dualState.d2TopReadyForPresent = false;
        } else if (dualState.topFreezeTex) {
          dualDrawQuad(st, dualState.topFreezeTex, DUAL_TOP_REG.x, DUAL_TOP_REG.glY, DUAL_TOP_REG.width, DUAL_TOP_REG.height, false, !!dualState.topFreezeFromGL, 1.0);
        }
      }
      if (dualState.hasBotFreeze && dualState.botFreezeTex) {
        dualDrawQuad(st, dualState.botFreezeTex, DUAL_BOT_REG.x, DUAL_BOT_REG.glY, DUAL_BOT_REG.width, DUAL_BOT_REG.height, false, !!dualState.botFreezeFromGL, 1.0);
      } else {
        pmz.bindFramebuffer(0x8D40, 0);
        pmz.enable(0x0C11);
        pmz.scissor(Math.round(DUAL_BOT_REG.x), Math.round(DUAL_BOT_REG.glY), Math.round(DUAL_BOT_REG.width), Math.round(DUAL_BOT_REG.height));
        pmz.viewport(Math.round(DUAL_BOT_REG.x), Math.round(DUAL_BOT_REG.glY), Math.round(DUAL_BOT_REG.width), Math.round(DUAL_BOT_REG.height));
        const cc2 = pmz.getFloatv(0x0C22, 4);
        pmz.clearColor(0, 0, 0, 1);
        pmz.clear(0x4000);
        pmz.clearColor(cc2[0], cc2[1], cc2[2], cc2[3]);
      }
      const d2Tex = dualMakeCapsuleTex('d2CornerCanvas', 'd2CornerTex', '返回', 'rgba(20,26,36,0.92)', 'rgba(92,158,255,0.95)', 88, 36);
      dualDrawQuad(st, d2Tex, DUAL_W - 96, DUAL_PANEL_H - 44, 88, 36, true, false, dualCornerPillAlpha());
      if (dualState.d2NoticeUntil > 0 && nowMs() < dualState.d2NoticeUntil) {
        const nTex = dualMakeCapsuleTex('d2NoticeCanvas', 'd2NoticeTex', '当前不可打开菜单', 'rgba(40,22,22,0.92)', 'rgba(242,100,100,0.95)', 200, 36);
        dualDrawQuad(st, nTex, DUAL_W - 308, DUAL_PANEL_H - 44, 200, 36, true, false, 1.0);
      }
    }

    dualRestoreGLState(gl, st);
    if (dualState.forceFrames > 0) dualState.forceFrames--;

    if (canCapture && dualState.afterCaptureAction) {
      const fn = dualState.afterCaptureAction;
      dualState.afterCaptureAction = null;
      fn();
    }
  } catch (e) {
    log('DUAL present error: ' + (e && e.stack ? e.stack : e));
  }
}
