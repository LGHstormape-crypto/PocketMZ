// ---------- BananaOS dual-screen (1024x1536) viewport isolation, GT911 touch & 3-mode sub-panel ----------
const DUAL_ENABLED = proc.env.PMZ_DUAL_SCREEN === '1';
const DUAL_W = Math.max(1, parseInt(proc.env.PMZ_WIN_W || '', 10) || 1024);
const DUAL_TOTAL_H = Math.max(2, parseInt(proc.env.PMZ_WIN_H || '', 10) || 1536);
const DUAL_PANEL_H = Math.floor(DUAL_TOTAL_H / 2);
const DUAL_TOP_BL_PATH = proc.env.PMZ_TOP_BL_POWER || '';
const DUAL_BOT_BL_PATH = proc.env.PMZ_BOT_BL_POWER || proc.env.PMZ_BOT_BL_PATH || '';

const DUAL_TOP_REG = { x: 0, y: 0, width: DUAL_W, height: DUAL_PANEL_H, glY: DUAL_PANEL_H };
const DUAL_BOT_REG = { x: 0, y: DUAL_PANEL_H, width: DUAL_W, height: DUAL_PANEL_H, glY: 0 };

const DUAL_BAR_Y = DUAL_PANEL_H - 124; // y=644..756 on 1024x768 bottom panel
const DUAL_BAR_H = 112;
const DUAL_BTN_GAP = 16;
const DUAL_BTN_PAD = 16;
const DUAL_BTN_W = Math.floor((DUAL_W - DUAL_BTN_PAD * 2 - DUAL_BTN_GAP * 3) / 4); // 236px each

const DUAL_TP_SENS = 1.4;
const DUAL_TAP_MS = 220;
const DUAL_TAP_DIST = 12;
const DUAL_DBL_TAP_MS = 250;
const DUAL_SWITCH_DEBOUNCE_MS = 350;

const dualState = {
  active: DUAL_ENABLED,
  mode: 'A',          // 'A' (top game + bot touchpad/bar), 'B' (bot direct touch + top dim), 'C' (bot screen off)
  pendingMode: null,
  switchLockUntil: 0,
  speed: 1,           // 1 | 2 | 3
  dirty: true,
  forceFrames: 4,
  clearBothFrames: 0,
  btnHover: -1,
  swallowUntilUp: false,
  touchDown: false,
  touchBtn: -1,       // 0..3 for mode A bar, -2 for mode B corner button
  // Mode A relative touchpad state
  downAt: 0,
  startX: 0,
  startY: 0,
  lastX: 0,
  lastY: 0,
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
  glReady: false,
  glFailed: false,
  prog: 0,
  vbo: 0,
  vao: 0,
  tex: 0,
  uTex: -1,
  canvas: null,
  ctx: null,
  bCornerCanvas: null,
  bCornerTex: 0,
  speedHooked: false,
};

function dualPanelSize() {
  return dualState.active ? { w: DUAL_W, h: DUAL_PANEL_H } : null;
}

function dualGameRegion() {
  if (!dualState.active) return null;
  return dualState.mode === 'B' ? DUAL_BOT_REG : DUAL_TOP_REG;
}

function dualSubRegion() {
  if (!dualState.active) return null;
  return dualState.mode === 'B' ? DUAL_TOP_REG : DUAL_BOT_REG;
}

function dualSetBacklight(on) {
  const wantOff = !on;
  if (dualState.blOff === wantOff) return;
  dualState.blOff = wantOff;
  if (!DUAL_BOT_BL_PATH) return;
  try { fs.writeFileSync(DUAL_BOT_BL_PATH, on ? '0\n' : '4\n'); } catch (e) {}
}

function dualSetTopBacklight(on) {
  const wantOff = !on;
  if (dualState.topBlOff === wantOff) return;
  dualState.topBlOff = wantOff;
  if (!DUAL_TOP_BL_PATH) return;
  try { fs.writeFileSync(DUAL_TOP_BL_PATH, on ? '0\n' : '4\n'); } catch (e) {}
}

function dualHookSpeed() {
  if (!dualState.active || dualState.speedHooked) return;
  if (typeof SceneManager !== 'undefined' && typeof SceneManager.updateMain === 'function') {
    const orig = SceneManager.updateMain;
    if (!orig._pmzDualSpeed) {
      SceneManager.updateMain = function () {
        const res = orig.apply(this, arguments);
        if (dualState.speed > 1 && !isMenuOpen()) {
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

function dualSetMode(next) {
  if (!dualState.active) return;
  if (next !== 'A' && next !== 'B' && next !== 'C') next = 'A';
  const now = nowMs();
  if (now < dualState.switchLockUntil) return;
  if (dualState.mode === next && !dualState.pendingMode) return;
  dualState.switchLockUntil = now + DUAL_SWITCH_DEBOUNCE_MS;
  dualState.pendingMode = next;
}

function dualApplyPendingMode() {
  if (!dualState.active || !dualState.pendingMode) return;
  const next = dualState.pendingMode;
  dualState.pendingMode = null;
  if (dualState.mode === next) return;
  try {
    dualReleaseActiveMouse();
    const prevGame = dualState.mode === 'B' ? 'bot' : 'top';
    dualState.mode = next;
    dualSetTopBacklight(next !== 'B');
    dualSetBacklight(next !== 'C');
    const nextGame = next === 'B' ? 'bot' : 'top';
    if (prevGame !== nextGame && mainGL && typeof mainGL.setPanelRegion === 'function') {
      mainGL.setPanelRegion(dualGameRegion());
      if (typeof ensureMousePos === 'function') ensureMousePos();
    }
    dualState.clearBothFrames = 3;
    dualState.dirty = true;
    dualState.forceFrames = 4;
    log('DUAL mode -> ' + next);
  } catch (e) {
    log('DUAL mode switch error: ' + (e && e.stack ? e.stack : e));
  }
}

function dualHitButtonA(x, y) {
  if (y < DUAL_BAR_Y || y > DUAL_BAR_Y + DUAL_BAR_H) return -1;
  for (let i = 0; i < 4; i++) {
    const bx = DUAL_BTN_PAD + i * (DUAL_BTN_W + DUAL_BTN_GAP);
    if (x >= bx && x <= bx + DUAL_BTN_W) return i;
  }
  return -1;
}

function dualHitBackB(x, y) {
  return x >= DUAL_W - 148 && x <= DUAL_W - 12 && y >= 12 && y <= 64;
}

function dualTriggerButtonA(idx) {
  if (idx === 0) {
    const menuApi = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
    if (menuApi && typeof menuApi.command === 'function') {
      try { menuApi.command('menu'); } catch (e) {}
    }
  } else if (idx === 1) {
    dualSetMode('B');
  } else if (idx === 2) {
    dualHookSpeed();
    dualState.speed = dualState.speed === 1 ? 2 : (dualState.speed === 2 ? 3 : 1);
    dualState.dirty = true;
    dualState.forceFrames = 3;
  } else if (idx === 3) {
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
  if (dualState.pendingTapWhich) {
    const w = dualState.pendingTapWhich;
    dualState.pendingTapWhich = null;
    dualState.pendingTapReleaseAt = 0;
    mouseRelease('dualtouch:tap:' + w, w);
  }
  if (dualState.dragActive) {
    dualState.dragActive = false;
    mouseRelease('dualtouch:drag', 'left');
  }
  if (dualState.touchDown) {
    dualState.touchDown = false;
    mouseRelease('dualtouch:left', 'left');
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
    if (e.type === 'touchend') dualState.swallowUntilUp = false;
    return;
  }

  if (e.type === 'touchstart') {
    if (dualState.mode === 'A') {
      const btn = dualHitButtonA(tx, ty);
      if (btn >= 0) {
        dualState.touchBtn = btn;
        dualState.btnHover = btn;
        dualState.dirty = true;
        dualState.forceFrames = 2;
        return;
      }
      if (ty >= DUAL_BAR_Y) {
        dualState.swallowUntilUp = true;
        return;
      }

      dualState.downAt = now;
      dualState.startX = tx;
      dualState.startY = ty;
      dualState.lastX = tx;
      dualState.lastY = ty;
      dualState.totalDist = 0;
      dualState.twoFingerSeen = !!e.twoFinger;
      dualState.twoFingerDownAt = e.twoFinger ? now : 0;

      ensureMousePos();
      if (!e.twoFinger && dualState.lastTapAt > 0 && (now - dualState.lastTapAt) <= DUAL_DBL_TAP_MS) {
        dualState.dragActive = true;
        dualState.lastTapAt = 0;
        mousePress('dualtouch:drag', 'left');
      } else {
        dualState.dragActive = false;
      }
      dualSyncCursorIndicator();
      dualState.dirty = true;
      return;
    }

    // Mode B: bottom direct touch
    if (dualHitBackB(tx, ty)) {
      dualState.touchBtn = -2;
      return;
    }
    if (e.twoFinger) {
      dualReleaseActiveMouse();
      dualState.twoFingerSeen = true;
      dualState.twoFingerDownAt = now;
      return;
    }
    const pt = dualMapDirectToGame(tx, ty);
    moveMouseTo(pt.gx, pt.gy, now, true);
    dualState.touchDown = true;
    mousePress('dualtouch:left', 'left');
    return;
  }

  if (e.type === 'touchmove') {
    if (dualState.touchBtn >= 0 || dualState.touchBtn === -2) return;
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
      const dx = (tx - dualState.lastX) * DUAL_TP_SENS;
      const dy = (ty - dualState.lastY) * DUAL_TP_SENS;
      dualState.totalDist += Math.hypot(tx - dualState.lastX, ty - dualState.lastY);
      dualState.lastX = tx;
      dualState.lastY = ty;
      ensureMousePos();
      moveMouseTo(vmouse.x + dx, vmouse.y + dy, now, false);
      dualSyncCursorIndicator();
      dualState.dirty = true;
      return;
    }
    // Mode B
    if (dualState.twoFingerSeen || !dualState.touchDown) return;
    if (dualHitBackB(tx, ty)) return;
    const pt = dualMapDirectToGame(tx, ty);
    moveMouseTo(pt.gx, pt.gy, now, false);
    return;
  }

  if (e.type === 'touchend') {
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
      if (dualHitBackB(tx, ty)) dualSetMode('A');
      return;
    }

    if (dualState.twoFingerSeen) {
      const dt2 = now - dualState.twoFingerDownAt;
      dualState.twoFingerSeen = false;
      dualState.twoFingerDownAt = 0;
      if (dt2 <= 350) {
        ensureMousePos();
        if (dualState.pendingTapWhich) {
          mouseRelease('dualtouch:tap:' + dualState.pendingTapWhich, dualState.pendingTapWhich);
        }
        dualState.pendingTapWhich = 'right';
        dualState.pendingTapReleaseAt = now + 35;
        mousePress('dualtouch:tap:right', 'right');
      }
      return;
    }

    if (dualState.mode === 'A') {
      if (dualState.dragActive) {
        dualState.dragActive = false;
        mouseRelease('dualtouch:drag', 'left');
      } else if (dualState.downAt > 0 && (now - dualState.downAt) <= DUAL_TAP_MS && dualState.totalDist <= DUAL_TAP_DIST) {
        ensureMousePos();
        if (dualState.pendingTapWhich) {
          mouseRelease('dualtouch:tap:' + dualState.pendingTapWhich, dualState.pendingTapWhich);
        }
        dualState.pendingTapWhich = 'left';
        dualState.pendingTapReleaseAt = now + 35;
        dualState.lastTapAt = now;
        mousePress('dualtouch:tap:left', 'left');
      }
      dualState.downAt = 0;
      dualState.dirty = true;
      dualState.forceFrames = 2;
      return;
    }

    // Mode B
    if (dualState.touchDown) {
      dualState.touchDown = false;
      mouseRelease('dualtouch:left', 'left');
    }
  }
}

function dualNeedsDraw() {
  if (!dualState.active) return false;
  if (dualState.pendingMode) return true;
  if (dualState.mode === 'C') {
    if (isMenuOpen()) { dualSetMode('A'); return true; }
    return false;
  }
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

    const vsSrc = 'attribute vec2 a_pos; varying vec2 v_uv; void main(){ v_uv=vec2(a_pos.x*0.5+0.5, 0.5-a_pos.y*0.5); gl_Position=vec4(a_pos,0.0,1.0); }';
    const fsSrc = 'precision mediump float; uniform sampler2D u_tex; varying vec2 v_uv; void main(){ gl_FragColor=texture2D(u_tex, v_uv); }';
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

    const tex = pmz.createTexture();
    pmz.bindTexture(0x0DE1, tex);
    pmz.texParameteri(0x0DE1, 0x2801, 0x2601);
    pmz.texParameteri(0x0DE1, 0x2800, 0x2601);
    pmz.texParameteri(0x0DE1, 0x2802, 0x812F);
    pmz.texParameteri(0x0DE1, 0x2803, 0x812F);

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

function dualRedrawCanvas() {
  const ctx = dualState.ctx;
  if (!ctx) return;
  const W = DUAL_W, H = DUAL_PANEL_H;
  ctx.clearRect(0, 0, W, H);

  if (dualState.mode === 'B') {
    ctx.fillStyle = '#07090d';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#6f7c91';
    ctx.font = 'bold 26px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('下屏直触游玩中', W / 2, H / 2 - 14);
    ctx.fillStyle = '#4c566a';
    ctx.font = '18px sans-serif';
    ctx.fillText('点击下屏右上角 [切回上屏] 或按 Select+X 切回上屏显示', W / 2, H / 2 + 24);
    ctx.textAlign = 'left';
    return;
  }

  // Mode A: deep high-contrast touchpad + 4 big quick action buttons
  ctx.fillStyle = '#0d1118';
  ctx.fillRect(0, 0, W, H);

  const padX = 16, padY = 16, padW = W - 32, padH = DUAL_BAR_Y - 28;
  ctx.fillStyle = '#141a24';
  ctx.fillRect(padX, padY, padW, padH);
  ctx.strokeStyle = '#2b3547';
  ctx.lineWidth = 2;
  ctx.strokeRect(padX, padY, padW, padH);

  ctx.strokeStyle = 'rgba(255,255,255,0.04)';
  ctx.lineWidth = 1;
  for (let gx = padX + 128; gx < padX + padW; gx += 128) {
    ctx.beginPath(); ctx.moveTo(gx, padY); ctx.lineTo(gx, padY + padH); ctx.stroke();
  }
  for (let gy = padY + 128; gy < padY + padH; gy += 128) {
    ctx.beginPath(); ctx.moveTo(padX, gy); ctx.lineTo(padX + padW, gy); ctx.stroke();
  }

  ctx.fillStyle = '#5c6b82';
  ctx.font = '20px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('相对触控板：滑动仅移光标 | 轻点 = 左键 | 双击按住 = 拖拽 | 双指轻点 = 右键', W / 2, padY + padH / 2 + 6);
  ctx.textAlign = 'left';

  if (dualState.cursorNx >= 0 && dualState.cursorNy >= 0) {
    const cx = padX + dualState.cursorNx * padW;
    const cy = padY + dualState.cursorNy * padH;
    ctx.beginPath();
    ctx.arc(cx, cy, 22, 0, Math.PI * 2);
    ctx.fillStyle = dualState.dragActive ? 'rgba(255, 176, 64, 0.28)' : 'rgba(79, 140, 255, 0.22)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fillStyle = dualState.dragActive ? '#ffb040' : '#4f8cff';
    ctx.fill();
  }

  const labels = [
    '菜单 (Select+X)',
    '切换下屏游玩',
    '加速: ' + dualState.speed + 'x',
    '息屏省电',
  ];
  for (let i = 0; i < 4; i++) {
    const bx = DUAL_BTN_PAD + i * (DUAL_BTN_W + DUAL_BTN_GAP);
    const active = (dualState.btnHover === i) || (i === 2 && dualState.speed > 1);
    ctx.fillStyle = active ? '#284574' : '#1b2433';
    ctx.fillRect(bx, DUAL_BAR_Y, DUAL_BTN_W, DUAL_BAR_H);
    ctx.strokeStyle = active ? '#5c9eff' : '#334157';
    ctx.lineWidth = 2;
    ctx.strokeRect(bx, DUAL_BAR_Y, DUAL_BTN_W, DUAL_BAR_H);
    ctx.fillStyle = '#e8eef7';
    ctx.font = 'bold 22px sans-serif';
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
    prevScissor: pmz.isEnabled(0x0C11),
    prevBlend: pmz.isEnabled(0x0BE2),
    prevDepth: pmz.isEnabled(0x0B71),
    prevStencil: pmz.isEnabled(0x0B90),
    prevCull: pmz.isEnabled(0x0B44),
    prevBlendSrcRgb: pmz.getIntegerv(0x80C9, 1)[0],
    prevBlendDstRgb: pmz.getIntegerv(0x80C8, 1)[0],
    prevBlendSrcA: pmz.getIntegerv(0x80CB, 1)[0],
    prevBlendDstA: pmz.getIntegerv(0x80CA, 1)[0],
    prevColorMask: Array.isArray(gl._colorMask) ? gl._colorMask.slice(0, 4) : [true, true, true, true],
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

function dualDrawQuad(st, texId, x, y, w, h, blend) {
  pmz.bindFramebuffer(0x8D40, 0);
  pmz.enable(0x0C11);
  pmz.scissor(x | 0, y | 0, w | 0, h | 0);
  pmz.viewport(x | 0, y | 0, w | 0, h | 0);
  if (blend) { pmz.enable(0x0BE2); pmz.blendFunc(0x0302, 0x0303); }
  else pmz.disable(0x0BE2);
  pmz.disable(0x0B71);
  pmz.disable(0x0B90);
  pmz.disable(0x0B44);
  if (typeof pmz.colorMask === 'function') pmz.colorMask(true, true, true, true);

  pmz.useProgram(dualState.prog);
  pmz.bindTexture(0x0DE1, texId);
  if (dualState.uTex >= 0) pmz.uniform1i(dualState.uTex, 0);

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

function dualEnsureBCornerTex() {
  if (dualState.bCornerTex) return dualState.bCornerTex;
  const c = doc.createElement('canvas'); c.width = 136; c.height = 48;
  const x = c.getContext('2d');
  x.fillStyle = 'rgba(20, 26, 36, 0.80)'; x.fillRect(0, 0, 136, 48);
  x.strokeStyle = 'rgba(92, 158, 255, 0.85)'; x.lineWidth = 2; x.strokeRect(1, 1, 134, 46);
  x.fillStyle = '#e8eef7'; x.font = 'bold 20px sans-serif'; x.textAlign = 'center';
  x.fillText('切回上屏', 68, 31);
  dualState.bCornerCanvas = c;
  const t = pmz.createTexture();
  pmz.bindTexture(0x0DE1, t);
  pmz.texParameteri(0x0DE1, 0x2801, 0x2601);
  pmz.texParameteri(0x0DE1, 0x2800, 0x2601);
  pmz.texParameteri(0x0DE1, 0x2802, 0x812F);
  pmz.texParameteri(0x0DE1, 0x2803, 0x812F);
  pmz.texImage2D(0x0DE1, 0, 0x1908, 136, 48, 0, 0x1908, 0x1401, x.getImageData(0, 0, 136, 48).data);
  dualState.bCornerTex = t;
  return t;
}

function dualPresent() {
  if (!dualState.active || dualState.mode === 'C') return;
  const gl = mainGL;
  if (!gl) return;
  try {
    dualHookSpeed();
    if (!dualEnsureGL()) return;

    const st = dualSaveGLState(gl);
    if (dualState.clearBothFrames > 0) {
      if (dualState.mode === 'B') {
        // Clear upper panel to pure black once when entering mode B (top panel backlight is off)
        pmz.bindFramebuffer(0x8D40, 0);
        pmz.enable(0x0C11);
        pmz.scissor(DUAL_TOP_REG.x, DUAL_TOP_REG.glY, DUAL_TOP_REG.width, DUAL_TOP_REG.height);
        pmz.viewport(DUAL_TOP_REG.x, DUAL_TOP_REG.glY, DUAL_TOP_REG.width, DUAL_TOP_REG.height);
        const cc = pmz.getFloatv(0x0C22, 4);
        pmz.clearColor(0, 0, 0, 1);
        pmz.clear(0x4000);
        pmz.clearColor(cc[0], cc[1], cc[2], cc[3]);
      }
      dualState.clearBothFrames--;
    }

    if (dualState.mode !== 'B') {
      const reg = dualSubRegion();
      if (reg) {
        if (dualState.dirty) {
          dualRedrawCanvas();
          dualState.dirty = false;
          const bytes = dualState.ctx.getImageData(0, 0, DUAL_W, DUAL_PANEL_H).data;
          pmz.bindTexture(0x0DE1, dualState.tex);
          pmz.texImage2D(0x0DE1, 0, 0x1908, DUAL_W, DUAL_PANEL_H, 0, 0x1908, 0x1401, bytes);
        }
        dualDrawQuad(st, dualState.tex, reg.x, reg.glY, reg.width, reg.height, false);
      }
    }

    if (dualState.mode === 'B') {
      const bTex = dualEnsureBCornerTex();
      dualDrawQuad(st, bTex, DUAL_W - 148, DUAL_PANEL_H - 60, 136, 48, true);
    }

    dualRestoreGLState(gl, st);
    if (dualState.forceFrames > 0) dualState.forceFrames--;
  } catch (e) {
    log('DUAL present error: ' + (e && e.stack ? e.stack : e));
  }
}
