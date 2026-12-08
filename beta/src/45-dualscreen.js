// ---------- BananaOS dual-screen (1024x1536) viewport isolation, GT911 touch & 3-mode sub-panel ----------
const DUAL_ENABLED = proc.env.PMZ_DUAL_SCREEN === '1';
const DUAL_W = Math.max(1, parseInt(proc.env.PMZ_WIN_W || '', 10) || 1024);
const DUAL_TOTAL_H = Math.max(2, parseInt(proc.env.PMZ_WIN_H || '', 10) || 1536);
const DUAL_PANEL_H = Math.floor(DUAL_TOTAL_H / 2);
const DUAL_BOT_BL_PATH = proc.env.PMZ_BOT_BL_PATH || '';

const DUAL_TOP_REG = { x: 0, y: 0, width: DUAL_W, height: DUAL_PANEL_H, glY: DUAL_PANEL_H };
const DUAL_BOT_REG = { x: 0, y: DUAL_PANEL_H, width: DUAL_W, height: DUAL_PANEL_H, glY: 0 };

const dualState = {
  active: DUAL_ENABLED,
  mode: 'A',          // 'A' (top game + bot touchpad/bar), 'B' (bot direct touch + top dim), 'C' (bot screen off)
  speed: 1,           // 1 | 2 | 3
  dirty: true,        // need redraw + texture upload
  forceFrames: 4,     // ensure all backbuffers get updated after mode change
  btnHover: -1,
  swallowUntilUp: false,
  touchDown: false,
  touchBtn: -1,       // button index pressed on mode A bar, or -2 for mode B corner button
  twoFingerDown: false,
  cursorNx: -1,       // normalized touchpad cursor [0..1] for feedback dot
  cursorNy: -1,
  blOff: false,
  glReady: false,
  glFailed: false,
  prog: 0,
  vbo: 0,
  tex: 0,
  uTex: -1,
  canvas: null,
  ctx: null,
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
  if (dualState.mode === next) return;
  const prevGame = dualState.mode === 'B' ? 'bot' : 'top';
  dualState.mode = next;
  dualSetBacklight(next !== 'C');
  const nextGame = next === 'B' ? 'bot' : 'top';
  if (prevGame !== nextGame && mainGL && typeof mainGL.setPanelRegion === 'function') {
    mainGL.setPanelRegion(dualGameRegion());
    if (typeof ensureMousePos === 'function') ensureMousePos();
  }
  dualState.dirty = true;
  dualState.forceFrames = 4;
  log('DUAL mode -> ' + next);
}

const DUAL_BAR_Y = DUAL_PANEL_H - 124; // y=644..756 on 1024x768 bottom panel
const DUAL_BAR_H = 112;
const DUAL_BTN_GAP = 16;
const DUAL_BTN_PAD = 16;
const DUAL_BTN_W = Math.floor((DUAL_W - DUAL_BTN_PAD * 2 - DUAL_BTN_GAP * 3) / 4); // 236px each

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

function dualMapTouchpadToGame(tx, ty) {
  const b = mouseBounds();
  const padH = Math.max(1, DUAL_BAR_Y - 16);
  const nx = Math.max(0, Math.min(1, tx / DUAL_W));
  const ny = Math.max(0, Math.min(1, ty / padH));
  dualState.cursorNx = nx;
  dualState.cursorNy = ny;
  return {
    gx: b.left + nx * Math.max(1, b.width - 1),
    gy: b.top + ny * Math.max(1, b.height - 1),
  };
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
  if (dualState.twoFingerDown) {
    dualState.twoFingerDown = false;
    mouseRelease('dualtouch:right', 'right');
  }
  if (dualState.touchDown) {
    dualState.touchDown = false;
    mouseRelease('dualtouch:left', 'left');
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
    } else if (dualState.mode === 'B' && dualHitBackB(tx, ty)) {
      dualState.touchBtn = -2;
      return;
    }

    if (e.twoFinger) {
      dualReleaseActiveMouse();
      dualState.twoFingerDown = true;
      mousePress('dualtouch:right', 'right');
      return;
    }

    const pt = dualState.mode === 'B' ? dualMapDirectToGame(tx, ty) : dualMapTouchpadToGame(tx, ty);
    moveMouseTo(pt.gx, pt.gy, now, true);
    dualState.touchDown = true;
    mousePress('dualtouch:left', 'left');
    if (dualState.mode === 'A') { dualState.dirty = true; }
  } else if (e.type === 'touchmove') {
    if (dualState.touchBtn >= 0 || dualState.touchBtn === -2) return;
    if (e.twoFinger && !dualState.twoFingerDown) {
      dualReleaseActiveMouse();
      dualState.twoFingerDown = true;
      mousePress('dualtouch:right', 'right');
      return;
    }
    if (dualState.twoFingerDown) return;
    if (dualState.mode === 'A' && ty >= DUAL_BAR_Y) return;
    const pt = dualState.mode === 'B' ? dualMapDirectToGame(tx, ty) : dualMapTouchpadToGame(tx, ty);
    moveMouseTo(pt.gx, pt.gy, now, false);
    if (dualState.mode === 'A') { dualState.dirty = true; }
  } else if (e.type === 'touchend') {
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
    dualReleaseActiveMouse();
    if (dualState.mode === 'A') {
      dualState.cursorNx = -1; dualState.cursorNy = -1;
      dualState.dirty = true;
      dualState.forceFrames = 2;
    }
  }
}

function dualNeedsDraw() {
  if (!dualState.active || dualState.mode === 'C') return false;
  if (dualState.blOff && !isMenuOpen()) return false;
  if (isMenuOpen() && dualState.mode === 'C') dualSetMode('A');
  return dualState.dirty || dualState.forceFrames > 0;
}

function dualEnsureGL() {
  if (dualState.glReady) return true;
  if (dualState.glFailed) return false;
  try {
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
      pmz.deleteProgram(prog); dualState.glFailed = true; return false;
    }
    const vbo = pmz.createBuffer();
    pmz.bindBuffer(0x8892, vbo);
    pmz.bufferData(0x8892, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), 0x88E4);
    const tex = pmz.createTexture();
    pmz.bindTexture(0x0DE1, tex);
    pmz.texParameteri(0x0DE1, 0x2801, 0x2601);
    pmz.texParameteri(0x0DE1, 0x2800, 0x2601);
    pmz.texParameteri(0x0DE1, 0x2802, 0x812F);
    pmz.texParameteri(0x0DE1, 0x2803, 0x812F);

    const canvas = doc.createElement('canvas');
    canvas.width = DUAL_W;
    canvas.height = DUAL_PANEL_H;
    const ctx = canvas.getContext('2d');

    dualState.prog = prog;
    dualState.vbo = vbo;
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
    ctx.fillText('点击下屏右上角 [上屏] 或按 Select+X 切回上屏显示', W / 2, H / 2 + 24);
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
  ctx.fillText('触控板区域：单指点击/拖拽 = 左键   |   双指轻点 = 右键 (菜单/取消)', W / 2, padY + padH / 2 + 6);
  ctx.textAlign = 'left';

  if (dualState.cursorNx >= 0 && dualState.cursorNy >= 0) {
    const cx = padX + dualState.cursorNx * padW;
    const cy = padY + dualState.cursorNy * padH;
    ctx.beginPath();
    ctx.arc(cx, cy, 24, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(79, 140, 255, 0.25)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, 9, 0, Math.PI * 2);
    ctx.fillStyle = '#4f8cff';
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

function dualBlitCanvasToRegion(reg) {
  if (!dualEnsureGL()) return;
  const gl = mainGL;
  if (!gl) return;
  if (dualState.dirty) {
    dualRedrawCanvas();
    dualState.dirty = false;
    const bytes = dualState.ctx.getImageData(0, 0, DUAL_W, DUAL_PANEL_H).data;
    pmz.bindTexture(0x0DE1, dualState.tex);
    pmz.texImage2D(0x0DE1, 0, 0x1908, DUAL_W, DUAL_PANEL_H, 0, 0x1908, 0x1401, bytes);
  }

  const prevFb = gl._fb ? gl._fb._id : (gl._defaultFboId || 0);
  const prevProg = gl._bound && gl._bound.prog ? gl._bound.prog._id : 0;
  const prevAb = gl._bound && gl._bound.ab ? gl._bound.ab._id : 0;
  const canBindVao = typeof pmz.bindVertexArray === 'function';
  const useVao = !!(gl._hasVao && canBindVao);
  const prevVaoId = (useVao && gl._bound && gl._bound.vao) ? (gl._bound.vao._id || 0) : 0;
  const prevActUnit = gl._activeUnit || 0;
  pmz.activeTexture(0x84C0);
  const prevTex0 = gl._bound && gl._bound.tex2d && gl._bound.tex2d[0] ? gl._bound.tex2d[0]._id : 0;
  const prevScissor = pmz.isEnabled(0x0C11);
  const prevBlend = pmz.isEnabled(0x0BE2);
  const prevDepth = pmz.isEnabled(0x0B71);
  const prevStencil = pmz.isEnabled(0x0B90);
  const prevCull = pmz.isEnabled(0x0B44);

  pmz.bindFramebuffer(0x8D40, 0);
  pmz.enable(0x0C11);
  pmz.scissor(reg.x | 0, reg.glY | 0, reg.width | 0, reg.height | 0);
  pmz.viewport(reg.x | 0, reg.glY | 0, reg.width | 0, reg.height | 0);
  if (prevBlend) pmz.disable(0x0BE2);
  if (prevDepth) pmz.disable(0x0B71);
  if (prevStencil) pmz.disable(0x0B90);
  if (prevCull) pmz.disable(0x0B44);
  if (typeof pmz.colorMask === 'function') pmz.colorMask(true, true, true, true);

  if (useVao) pmz.bindVertexArray(0);
  pmz.useProgram(dualState.prog);
  pmz.bindTexture(0x0DE1, dualState.tex);
  if (dualState.uTex >= 0) pmz.uniform1i(dualState.uTex, 0);
  pmz.bindBuffer(0x8892, dualState.vbo);
  pmz.enableVertexAttribArray(0);
  pmz.vertexAttribPointer(0, 2, 0x1406, false, 8, 0);
  pmz.drawArrays(0x0005, 0, 4);

  // Restore GL state
  if (useVao && prevVaoId) pmz.bindVertexArray(prevVaoId);
  pmz.bindBuffer(0x8892, prevAb);
  pmz.useProgram(prevProg);
  pmz.bindTexture(0x0DE1, prevTex0);
  pmz.activeTexture(0x84C0 + prevActUnit);
  if (prevBlend) pmz.enable(0x0BE2);
  if (prevDepth) pmz.enable(0x0B71);
  if (prevStencil) pmz.enable(0x0B90);
  if (prevCull) pmz.enable(0x0B44);
  if (prevScissor) pmz.enable(0x0C11); else pmz.disable(0x0C11);
  pmz.bindFramebuffer(0x8D40, prevFb);
  if (typeof gl._applyViewport === 'function') gl._applyViewport();
  if (typeof gl._applyScissor === 'function') gl._applyScissor();
}

function dualPresent() {
  if (!dualState.active || dualState.mode === 'C') return;
  if (!mainGL) return;
  dualHookSpeed();
  const reg = dualSubRegion();
  if (reg) dualBlitCanvasToRegion(reg);
  if (dualState.mode === 'B') {
    // Draw small top-right [上屏] capsule directly on bottom game panel
    const gl = mainGL;
    if (!gl) return;
    if (!dualState.bCornerCanvas) {
      const c = doc.createElement('canvas'); c.width = 136; c.height = 48;
      const x = c.getContext('2d');
      x.fillStyle = 'rgba(20, 26, 36, 0.78)'; x.fillRect(0, 0, 136, 48);
      x.strokeStyle = 'rgba(92, 158, 255, 0.85)'; x.lineWidth = 2; x.strokeRect(1, 1, 134, 46);
      x.fillStyle = '#e8eef7'; x.font = 'bold 20px sans-serif'; x.textAlign = 'center';
      x.fillText('切回上屏', 68, 31);
      dualState.bCornerCanvas = c;
      dualState.bCornerTex = pmz.createTexture();
      pmz.bindTexture(0x0DE1, dualState.bCornerTex);
      pmz.texParameteri(0x0DE1, 0x2801, 0x2601);
      pmz.texParameteri(0x0DE1, 0x2800, 0x2601);
      pmz.texParameteri(0x0DE1, 0x2802, 0x812F);
      pmz.texParameteri(0x0DE1, 0x2803, 0x812F);
      pmz.texImage2D(0x0DE1, 0, 0x1908, 136, 48, 0, 0x1908, 0x1401, x.getImageData(0, 0, 136, 48).data);
    }
    const prevFb = gl._fb ? gl._fb._id : (gl._defaultFboId || 0);
    const prevProg = gl._bound && gl._bound.prog ? gl._bound.prog._id : 0;
    const prevAb = gl._bound && gl._bound.ab ? gl._bound.ab._id : 0;
    const prevSc = pmz.isEnabled(0x0C11);
    const prevBlend = pmz.isEnabled(0x0BE2);
    pmz.bindFramebuffer(0x8D40, 0);
    pmz.enable(0x0C11);
    pmz.scissor(DUAL_W - 148, DUAL_PANEL_H - 60, 136, 48);
    pmz.viewport(DUAL_W - 148, DUAL_PANEL_H - 60, 136, 48);
    pmz.enable(0x0BE2);
    pmz.blendFunc(0x0302, 0x0303);
    pmz.useProgram(dualState.prog);
    pmz.bindTexture(0x0DE1, dualState.bCornerTex);
    pmz.bindBuffer(0x8892, dualState.vbo);
    pmz.enableVertexAttribArray(0);
    pmz.vertexAttribPointer(0, 2, 0x1406, false, 8, 0);
    pmz.drawArrays(0x0005, 0, 4);
    if (!prevBlend) pmz.disable(0x0BE2);
    if (prevSc) pmz.enable(0x0C11); else pmz.disable(0x0C11);
    pmz.bindBuffer(0x8892, prevAb);
    pmz.useProgram(prevProg);
    pmz.bindFramebuffer(0x8D40, prevFb);
    if (typeof gl._applyViewport === 'function') gl._applyViewport();
    if (typeof gl._applyScissor === 'function') gl._applyScissor();
  }
  if (dualState.forceFrames > 0) dualState.forceFrames--;
}
