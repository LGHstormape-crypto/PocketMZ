'use strict';
// overlay.js - draws minimal HTML layers on top of the game onto a 640x480 2D canvas
// (#pmzMenu panel plus positioned DIV/SPAN/IMG/BUTTON elements). Not a full CSS engine.
const FONT = '"Noto Sans CJK JP","Noto Sans CJK SC",sans-serif';

function parseCss(s) {
  const o = {};
  for (const d of String(s || '').split(';')) {
    const i = d.indexOf(':');
    if (i > 0) o[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim();
  }
  return o;
}

const STYLE_KEYS = [
  ['position', 'position'], ['left', 'left'], ['right', 'right'], ['top', 'top'], ['bottom', 'bottom'],
  ['width', 'width'], ['height', 'height'], ['background', 'background'], ['backgroundColor', 'background-color'],
  ['color', 'color'], ['border', 'border'], ['borderRadius', 'border-radius'], ['font', 'font'],
  ['fontSize', 'font-size'], ['opacity', 'opacity'], ['display', 'display'], ['visibility', 'visibility'],
  ['transform', 'transform'], ['padding', 'padding'], ['textAlign', 'text-align'], ['zIndex', 'z-index'],
];

function readStyleCached(el) {
  const st = el && el.style;
  if (!st) return { o: {}, sig: '' };
  const cssText = st.cssText || '';
  let inlineSig = '';
  for (let i = 0; i < STYLE_KEYS.length; i++) {
    const [camel, kebab] = STYLE_KEYS[i];
    const v = (st[camel] !== undefined && st[camel] !== '') ? st[camel]
      : (kebab !== camel && st[kebab] !== undefined && st[kebab] !== '') ? st[kebab] : undefined;
    if (v !== undefined) inlineSig += kebab + ':' + v + ';';
  }
  const c = el._pmzStyleCache;
  if (c && c.cssText === cssText && c.inlineSig === inlineSig) return c;
  const o = parseCss(cssText);
  if (inlineSig) {
    for (let i = 0; i < STYLE_KEYS.length; i++) {
      const [camel, kebab] = STYLE_KEYS[i];
      if (st[camel] !== undefined && st[camel] !== '') o[kebab] = String(st[camel]);
      else if (kebab !== camel && st[kebab] !== undefined && st[kebab] !== '') o[kebab] = String(st[kebab]);
    }
  }
  const next = { cssText, inlineSig, o, sig: cssText + '|' + inlineSig };
  el._pmzStyleCache = next;
  return next;
}

function readStyle(el) {
  return readStyleCached(el).o;
}

const px = v => { const m = /^(-?[\d.]+)px/.exec(String(v || '')); return m ? parseFloat(m[1]) : null; };
function color(c, alpha) {
  c = String(c || '').trim();
  let m = /^#([0-9a-f]{3})$/i.exec(c); if (m) c = '#' + m[1].split('').map(x => x + x).join('');
  m = /^#([0-9a-f]{6})$/i.exec(c);
  if (m) return 'rgba(' + parseInt(m[1].slice(0, 2), 16) + ',' + parseInt(m[1].slice(2, 4), 16) + ',' + parseInt(m[1].slice(4, 6), 16) + ',' + (alpha === undefined ? 1 : alpha) + ')';
  m = /^rgba?\(([^)]*)\)/i.exec(c);
  if (m) { const p = m[1].split(',').map(x => parseFloat(x)); return 'rgba(' + p[0] + ',' + p[1] + ',' + p[2] + ',' + ((p.length > 3 ? p[3] : 1) * (alpha === undefined ? 1 : alpha)) + ')'; }
  const named = { white: '#ffffff', black: '#000000', transparent: 'rgba(0,0,0,0)' };
  if (named[c]) return color(named[c], alpha);
  return 'rgba(255,255,255,' + (alpha === undefined ? 1 : alpha) + ')';
}
const text = el => { let t = el.textContent || ''; if (!t && el.children) t = el.children.map(text).join(''); return String(t); };
const cls = el => String(el.className || '').split(/\s+/);
const isClickable = el => !!(el && (el.tagName === 'BUTTON' || typeof el.onclick === 'function' || (el._ls && el._ls.click && el._ls.click.length)));
const SUPPORTED_TAGS = new Set(['DIV', 'SPAN', 'IMG', 'BUTTON']);

function create(opts) {
  const { doc, W = 640, H = 480, getCursor = null, getViewport = null } = opts;
  const canvas = doc.createElement('canvas'); canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const fpsCanvas = doc.createElement('canvas'); fpsCanvas.width = 160; fpsCanvas.height = 32;
  const fpsCtx = fpsCanvas.getContext('2d');
  if (fpsCtx) fpsCtx.textBaseline = 'middle';
  let lastSig = null, lastDomSig = '', visible = false, lastFpsSig = '';
  ctx.font = '15px ' + FONT; ctx.fillStyle = 'rgba(0,0,0,0.01)'; ctx.textBaseline = 'middle';
  for (const t of ['PocketMZ 菜单 メニュー 日本語 ←→↑↓ ‹ › ×1 fps', 'bold']) {
    ctx.font = (t === 'bold' ? 'bold 17px ' : '15px ') + FONT;
    ctx.fillText('PocketMZ 菜单 メニュー 日本語 ←→↑↓ ‹ › ×1 fps', 0, 20);
  }
  ctx.clearRect(0, 0, W, H);

  function wrap(ctx2, t, maxW) {
    const lines = []; let cur = '';
    for (const ch of String(t)) {
      if (ctx2.measureText(cur + ch).width > maxW && cur) { lines.push(cur); cur = ch === ' ' ? '' : ch; } else cur += ch;
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [''];
  }
  function rrect(x, y, w, h, r, fill, stroke) {
    ctx.beginPath(); ctx.roundRect(x, y, w, h, r);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); }
  }
  function str(t, x, y, size, col, align, bold) {
    ctx.font = (bold ? 'bold ' : '') + size + 'px ' + FONT; ctx.fillStyle = col; ctx.textAlign = align || 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(t, x, y);
  }

  function resolveDim(val, base) {
    if (val === undefined) return null;
    const s = String(val).trim();
    if (/%$/.test(s)) return base * parseFloat(s) / 100;
    return px(s);
  }

  function drawElem(el, css, vp, hits) {
    const tag = el.tagName;
    const op = css.opacity !== undefined ? Math.max(0, Math.min(1, parseFloat(css.opacity))) : 1;
    if (op <= 0) return;

    const fm = /([\d.]+)px/.exec(css.font || '') || /([\d.]+)px/.exec(css['font-size'] || '');
    const size = fm ? parseFloat(fm[1]) : 14;
    ctx.font = size + 'px ' + FONT;
    const pad = String(css.padding || (tag === 'BUTTON' ? '4px 10px' : '2px 6px')).split(/\s+/).map(px);
    const pv = pad[0] || 2, ph = pad.length > 1 ? pad[1] : pv;
    const t = tag === 'IMG' ? '' : text(el);
    const hasImg = tag === 'IMG' && ((el._pix && el._pix.width > 0) || (el.complete && el.naturalWidth > 0));
    if (!hasImg && !t && !(el.children && el.children.length) && !css.background && !css['background-color'] && tag !== 'BUTTON') return;

    let w = resolveDim(css.width, vp.w);
    let h = resolveDim(css.height, vp.h);
    if (w === null) {
      w = hasImg ? (el.width || el.naturalWidth || (el._pix && el._pix.width) || 32)
        : (Math.ceil(ctx.measureText(t).width) + ph * 2);
    }
    if (h === null) {
      h = hasImg ? (el.height || el.naturalHeight || (el._pix && el._pix.height) || 32)
        : (Math.ceil(size * 1.4) + pv * 2);
    }
    w = Math.max(1, w); h = Math.max(1, h);

    const tr = String(css.transform || '');
    const txHalf = /translatex\(-50%\)|translate\(\s*-50%/i.test(tr);
    const tyHalf = /translatey\(-50%\)|translate\([^,]+,\s*-50%/i.test(tr);

    let x, y;
    const lv = resolveDim(css.left, vp.w);
    const rv = resolveDim(css.right, vp.w);
    if (lv !== null) x = vp.x0 + lv - (txHalf ? w / 2 : 0);
    else if (rv !== null) x = vp.x0 + vp.w - rv - w;
    else x = vp.x0;

    const tv = resolveDim(css.top, vp.h);
    const bv = resolveDim(css.bottom, vp.h);
    if (tv !== null) y = vp.y0 + tv - (tyHalf ? h / 2 : 0);
    else if (bv !== null) y = vp.y0 + vp.h - bv - h;
    else y = vp.y0;

    x = Math.max(vp.x0, Math.min(x, Math.max(vp.x0, vp.x0 + vp.w - w)));
    y = Math.max(vp.y0, Math.min(y, Math.max(vp.y0, vp.y0 + vp.h - h)));

    ctx.save();
    if (op < 1) ctx.globalAlpha = op;
    const bg = css.background || css['background-color'] || (tag === 'BUTTON' ? '#2a3142' : hasImg ? '' : 'rgba(0,0,0,.6)');
    const strokeCol = tag === 'BUTTON' ? '#4f8cff' : (css.border ? color(css.border.split(/\s+/).pop()) : null);
    const rad = px(css['border-radius']) || (tag === 'BUTTON' ? 4 : 0);
    if (bg || strokeCol) rrect(x, y, w, h, rad, bg ? color(bg) : null, strokeCol);
    if (hasImg) {
      try { ctx.drawImage(el, x, y, w, h); } catch (_) {}
    } else if (t) {
      const align = css['text-align'] || (tag === 'BUTTON' ? 'center' : 'left');
      const tx = align === 'center' ? x + w / 2 : align === 'right' ? x + w - ph : x + ph;
      str(t, tx, y + h / 2, size, color(css.color || '#fff'), align);
    } else if (el.children && el.children.length) {
      let cx = x + ph;
      for (const ch of el.children) {
        const cSt = readStyle(ch);
        if (cSt.display === 'none' || cSt.visibility === 'hidden') continue;
        if (ch.tagName === 'IMG' && ((ch._pix && ch._pix.width > 0) || (ch.complete && ch.naturalWidth > 0))) {
          const cw = resolveDim(cSt.width, w) || ch.width || ch.naturalWidth || 24;
          const chh = resolveDim(cSt.height, h) || ch.height || ch.naturalHeight || 24;
          try { ctx.drawImage(ch, cx, y + (h - chh) / 2, cw, chh); } catch (_) {}
          cx += cw + 4;
        } else {
          const ct = text(ch);
          if (ct) {
            str(ct, cx, y + h / 2, size, color(cSt.color || css.color || '#fff'), 'left');
            cx += Math.ceil(ctx.measureText(ct).width) + 6;
          }
        }
      }
    }
    ctx.restore();

    if (isClickable(el)) hits.push({ el, x, y, w, h });
  }

  function menu(layer, vp, hits) {
    ctx.fillStyle = 'rgba(10,12,16,0.72)'; ctx.fillRect(0, 0, W, H);
    const box = layer.children[0]; if (!box) return;
    const bw = Math.min(560, vp.w * 0.92), maxH = vp.h * 0.96, padX = 14, padY = 12, inner = bw - padX * 2 - 2;
    const m = [];
    const measure = (list, out) => {
      for (const el of list) {
        const c = cls(el), tag = el.tagName;
        if (tag === 'H1') { ctx.font = 'bold 17px ' + FONT; out.push({ k: 'h1', el, h: 23 + 8 }); }
        else if (c.includes('numcur')) { out.push({ k: 'numcur', el, h: 20 }); }
        else if (c.includes('numdisp')) { out.push({ k: 'numdisp', el, h: 40 }); }
        else if (c.includes('numgrid')) {
          const btns = (el.children || []).filter(ch => cls(ch).includes('numbtn'));
          const rows = Math.max(1, Math.ceil(btns.length / 6));
          out.push({ k: 'numgrid', el, btns, rows, h: rows * 34 + Math.max(0, rows - 1) * 5 + 6 });
        }
        else if (c.includes('row')) {
          const small = el._inList; const fs = small ? 14 : 15, pv = small ? 3 : 6;
          out.push({ k: 'row', el, h: Math.round(fs * 1.45) + pv * 2, fs, pv, sel: c.includes('sel'), dim: c.includes('dim') });
        } else if (c.includes('ask') || c.includes('note')) {
          const fs = c.includes('note') ? 12 : 15; ctx.font = fs + 'px ' + FONT;
          const lines = wrap(ctx, text(el), inner - 20), lh = Math.round(fs * 1.45);
          out.push({ k: 'text', el, fs, lines, lh, note: c.includes('note'), h: lines.length * lh + (c.includes('note') ? 6 : 12) });
        } else if (c.includes('keys')) {
          ctx.font = '12px ' + FONT; const lines = wrap(ctx, text(el), inner);
          out.push({ k: 'keys', el, lines, h: lines.length * 17 + 8 });
        } else if (c.includes('list')) {
          for (const r of el.children) r._inList = true;
          const sub = []; measure(el.children, sub);
          out.push({ k: 'list', el, sub, h: sub.reduce((a, b) => a + b.h, 0) });
        }
      }
    };
    measure(box.children, m);
    const total = m.reduce((a, b) => a + b.h, 0) + padY * 2 + 2;
    const boxH = Math.min(total, maxH);
    const bx = Math.round(vp.x0 + (vp.w - bw) / 2), by = Math.round(vp.y0 + (vp.h - boxH) / 2);
    rrect(bx + 0.5, by + 0.5, bw - 1, boxH - 1, 8, color('#1b1f29'), color('#2e3446'));
    ctx.save(); ctx.beginPath(); ctx.rect(bx, by, bw, boxH); ctx.clip();
    const x0 = bx + 1 + padX, w0 = inner;
    let y = by + 1 + padY;
    const drawItem = (it, yy) => {
      if (it.k === 'h1') str(text(it.el), x0, yy + 12, 17, color('#4f8cff'), 'left', true);
      else if (it.k === 'numcur') str(text(it.el), x0, yy + 10, 13, color('#9aa3b5'));
      else if (it.k === 'numdisp') {
        rrect(x0 + 0.5, yy + 0.5, w0 - 1, 32, 5, color('#11141c'), color('#2e3446'));
        str(text(it.el), x0 + w0 - 10, yy + 16, 18, color('#ffffff'), 'right', true);
      } else if (it.k === 'numgrid') {
        const cols = 6, gap = 5, cw = (w0 - gap * (cols - 1)) / cols, ch = 34;
        it.btns.forEach((b, idx) => {
          const bc = cls(b), r = Math.floor(idx / cols), col = idx % cols;
          const bx1 = x0 + col * (cw + gap), by1 = yy + r * (ch + gap);
          const bSel = bc.includes('sel'), bAct = bc.includes('act');
          const bg = bSel ? '#4f8cff' : (bAct ? '#2d3b54' : '#262b38');
          const bd = bSel ? '#4f8cff' : '#353c4f';
          rrect(bx1 + 0.5, by1 + 0.5, cw - 1, ch - 1, 5, color(bg), color(bd));
          str(text(b), bx1 + cw / 2, by1 + ch / 2, 13, color(bSel ? '#ffffff' : '#e8eaf0'), 'center', bSel);
          if (hits && isClickable(b)) hits.push({ el: b, x: bx1, y: by1, w: cw, h: ch });
        });
      } else if (it.k === 'row') {
        const a = it.dim ? 0.45 : 1;
        if (it.sel) rrect(x0, yy, w0, it.h, 5, color('#4f8cff', a));
        const ch = it.el.children || [];
        const lab = ch[0] ? text(ch[0]) : text(it.el);
        const favBtn = ch.find(c => cls(c).includes('fav-btn')) || null;
        const valEl = (ch[1] && ch[1] !== favBtn) ? ch[1] : null;
        const val = valEl ? text(valEl) : '';
        const isPageRow = !!(it.el.dataset && it.el.dataset.pageRow === '1');
        const cy = yy + it.h / 2;
        str(lab, x0 + 10, cy, it.fs, color(it.sel ? '#ffffff' : '#e8eaf0', a));
        const valRight = favBtn ? (x0 + w0 - 34) : (x0 + w0 - 10);
        if (val) str(val, valRight, cy, it.fs, color(it.sel ? '#ffffff' : '#9aa3b5', a), 'right');
        if (favBtn) {
          const isOn = cls(favBtn).includes('on') || text(favBtn) === '★';
          str(isOn ? '★' : '☆', x0 + w0 - 16, cy, it.fs + 1, color(isOn ? '#ffd24d' : '#9aa3b5', a), 'center');
        }
        if (hits && isClickable(it.el)) {
          hits.push({ el: it.el, x: x0, y: yy, w: w0, h: it.h });
          if (isPageRow) {
            const m = globalThis.PMZ_MENU || (globalThis.window && globalThis.window.PMZ_MENU);
            if (m && typeof m.stepPage === 'function') {
              const pgW = Math.min(180, w0 * 0.45);
              hits.push({ el: { className: 'pg-btn', onclick: () => m.stepPage(-1) }, x: valRight - pgW, y: yy, w: 36, h: it.h });
              hits.push({ el: { className: 'pg-btn', onclick: () => m.stepPage(1) }, x: valRight - 36, y: yy, w: 36, h: it.h });
            }
          }
          if (favBtn && isClickable(favBtn)) hits.push({ el: favBtn, x: x0 + w0 - 28, y: yy, w: 28, h: it.h });
        }
      } else if (it.k === 'text') it.lines.forEach((l, i) => str(l, x0 + (it.note ? 0 : 10), yy + 6 + i * it.lh + it.lh / 2, it.fs, color(it.note ? '#9aa3b5' : '#e8eaf0')));
      else if (it.k === 'keys') it.lines.forEach((l, i) => str(l, x0, yy + 8 + i * 17 + 8, 12, color('#9aa3b5')));
    };
    const fixedH = m.filter(i => i.k !== 'list').reduce((a, b) => a + b.h, 0);
    for (const it of m) {
      if (it.k !== 'list') { drawItem(it, y); y += it.h; continue; }
      const avail = Math.max(40, boxH - padY * 2 - 2 - fixedH), viewH = Math.min(it.h, avail);
      let selY = 0, acc = 0; for (const s of it.sub) { if (s.sel) selY = acc; acc += s.h; }
      let scroll = 0; if (it.h > viewH) { const rowH = (it.sub[0] && it.sub[0].h) || 20; scroll = Math.max(0, Math.min(it.h - viewH, selY + rowH - viewH)); }
      ctx.save(); ctx.beginPath(); ctx.rect(x0, y, w0, viewH); ctx.clip();
      let yy = y - scroll;
      for (const s of it.sub) {
        if (yy + s.h > y && yy < y + viewH) {
          const origHitsLen = hits ? hits.length : 0;
          drawItem(s, yy);
          if (hits && hits.length > origHitsLen && (yy < y || yy + s.h > y + viewH)) hits.length = origHitsLen;
        }
        yy += s.h;
      }
      ctx.restore();
      if (it.h > viewH) {
        const sbX = x0 + w0 - 4, thumbH = Math.max(16, Math.round(viewH * viewH / it.h));
        const thumbY = y + Math.round((viewH - thumbH) * (scroll / Math.max(1, it.h - viewH)));
        ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fillRect(sbX, y, 3, viewH);
        ctx.fillStyle = '#4f8cff'; ctx.fillRect(sbX, thumbY, 3, thumbH);
        if (scroll > 0) str('▲', sbX - 4, y + 8, 10, '#9aa3b5', 'right');
        if (scroll + viewH < it.h) str('▼', sbX - 4, y + viewH - 8, 10, '#9aa3b5', 'right');
      }
      y += viewH;
    }
    ctx.restore();
  }

  let tfWx = 0, tfWy = 0, tfWs = 1;
  function setTransform(wx, wy, ws) {
    tfWx = Number.isFinite(wx) ? wx : 0;
    tfWy = Number.isFinite(wy) ? wy : 0;
    tfWs = (Number.isFinite(ws) && ws > 0) ? ws : 1;
  }

  function drawCursor(cur) {
    const ws = tfWs > 0 ? tfWs : 1;
    const ox = (cur.x - tfWx) / ws;
    const oy = (cur.y - tfWy) / ws;
    ctx.save();
    ctx.translate(ox + 0.5, oy + 0.5);
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(0, 17); ctx.lineTo(4.5, 13); ctx.lineTo(7.5, 19);
    ctx.lineTo(10, 17.8); ctx.lineTo(7, 11.8); ctx.lineTo(12.5, 11.8);
    ctx.closePath();
    ctx.fillStyle = cur.down ? '#4f8cff' : '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#000000'; ctx.lineWidth = 1.5; ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  const api = { canvas, fpsCanvas, fpsVisible: false, hasMainContent: false, fpsRect: { x: 4, y: 4, w: 160, h: 32 }, mainCanvasDirty: false, update, setTransform, W, H, domChanged: false, fpsOnlyChange: false, hitTargets: [] };
  let lastInterDomSig = '', lastCurSig = '';
  const isFpsElem = (el, css, txt) => !!(el && el.tagName === 'DIV' &&
    (el.id === 'pmzFps' || (css.left === '4px' && css.top === '4px')) &&
    /^\d+\s+fps(?:\s+[×x][\d.]+)?$/i.test(txt.trim()));
  function drawFpsBadge(txt) {
    if (!fpsCtx) return;
    fpsCtx.clearRect(0, 0, fpsCanvas.width, fpsCanvas.height);
    fpsCtx.font = '12px ' + FONT;
    const tw = Math.ceil((fpsCtx.measureText ? fpsCtx.measureText(txt).width : txt.length * 7) || 40);
    const bw = Math.min(fpsCanvas.width - 2, Math.max(48, tw + 14));
    const bh = 22;
    fpsCtx.fillStyle = 'rgba(0,0,0,0.6)';
    if (typeof fpsCtx.roundRect === 'function') {
      fpsCtx.beginPath(); fpsCtx.roundRect(0, 0, bw, bh, 3); fpsCtx.fill();
    } else {
      fpsCtx.fillRect(0, 0, bw, bh);
    }
    fpsCtx.fillStyle = '#ffffff';
    fpsCtx.textAlign = 'left';
    fpsCtx.textBaseline = 'middle';
    fpsCtx.fillText(txt, 6, bh / 2);
    api.fpsRect = { x: 4, y: 4, w: fpsCanvas.width, h: fpsCanvas.height };
  }
  function update(opts) {
    const nonMenu = [];
    let menuEl = null;
    let ord = 0;
    for (const el of doc.body.children) {
      if (el.hidden) continue;
      if (el.id === 'pmzMenu') { menuEl = el; continue; }
      if (!SUPPORTED_TAGS.has(el.tagName)) continue;
      const sc = readStyleCached(el);
      const css = sc.o;
      const disp = String(css.display == null ? '' : css.display).trim();
      const vis = String(css.visibility == null ? '' : css.visibility).trim();
      const op = String(css.opacity == null ? '' : css.opacity).trim();
      const pos = String(css.position == null ? '' : css.position).trim();
      if (disp === 'none' || vis === 'hidden' || op === '0') continue;
      if (/^(fixed|absolute)$/i.test(pos)) {
        nonMenu.push({ el, css, cssSig: sc.sig, z: parseInt(css['z-index'], 10) || 0, ord: ord++ });
      }
    }
    const cur = getCursor ? getCursor() : null;
    if (!nonMenu.length && !menuEl && !cur) {
      const was = visible;
      api.domChanged = !!lastDomSig;
      api.fpsOnlyChange = false;
      api.fpsVisible = false;
      api.hasMainContent = false;
      api.mainCanvasDirty = was;
      api.hitTargets = [];
      visible = false; lastSig = null; lastDomSig = ''; lastInterDomSig = ''; lastCurSig = ''; lastFpsSig = '';
      if (was) ctx.clearRect(0, 0, W, H);
      return was ? 'hide' : null;
    }
    if (nonMenu.length > 1) nonMenu.sort((a, b) => (a.z - b.z) || (a.ord - b.ord));
    const live = nonMenu.map(n => ({ el: n.el, css: n.css, cssSig: n.cssSig }));
    if (menuEl) live.push({ el: menuEl, menu: true });

    const vp = getViewport ? getViewport() : { x0: 0, y0: 0, w: W, h: H };
    let domSig = vp.x0 + ',' + vp.y0 + ',' + vp.w + ',' + vp.h + '|';
    let interDomSig = domSig;
    for (let i = 0; i < live.length; i++) {
      const l = live[i];
      if (i > 0) { domSig += '#'; interDomSig += '#'; }
      if (l.menu) {
        const s = 'M' + JSON.stringify((function dump(e) { return [e.className, text(e), (e.children || []).map(dump)]; })(l.el));
        domSig += s;
        interDomSig += s;
      } else {
        const txt = text(l.el);
        domSig += 'F' + l.el.tagName + '|' + txt + '|' + l.cssSig + '|' + (l.el.src || '') + '|' + (l.el.complete ? 1 : 0);
        if (isFpsElem(l.el, l.css, txt)) {
          interDomSig += 'FPS|' + l.cssSig;
        } else {
          interDomSig += 'F' + l.el.tagName + '|' + txt + '|' + l.cssSig + '|' + (l.el.src || '') + '|' + (l.el.complete ? 1 : 0);
        }
      }
    }
    const curSig = cur ? (cur.x + ',' + cur.y + ',' + (cur.down ? 1 : 0)) : '';
    const sig = domSig + '@@' + curSig;
    api.domChanged = domSig !== lastDomSig;
    api.fpsOnlyChange = visible && api.domChanged && interDomSig === lastInterDomSig && curSig === lastCurSig;
    visible = true;
    const fpsOnly = api.fpsOnlyChange;
    if (sig === lastSig) { api.mainCanvasDirty = false; return 'same'; }
    if (opts && opts.deferFps && fpsOnly) return 'defer';
    lastSig = sig;
    lastDomSig = domSig;
    lastInterDomSig = interDomSig;
    lastCurSig = curSig;
    let fpsItem = null;
    const mainLive = [];
    for (const l of live) {
      if (!l.menu && isFpsElem(l.el, l.css, text(l.el))) fpsItem = l;
      else mainLive.push(l);
    }
    if (fpsItem) {
      const ftxt = text(fpsItem.el).trim();
      api.fpsVisible = true;
      if (ftxt !== lastFpsSig) {
        lastFpsSig = ftxt;
        drawFpsBadge(ftxt);
      }
    } else {
      api.fpsVisible = false;
      lastFpsSig = '';
    }
    if (fpsOnly && fpsItem) {
      api.hasMainContent = mainLive.length > 0 || !!cur;
      api.mainCanvasDirty = false;
      return 'draw';
    }
    api.hasMainContent = mainLive.length > 0 || !!cur;
    api.mainCanvasDirty = true;
    ctx.clearRect(0, 0, W, H);
    const hits = [];
    for (const l of mainLive) {
      try { if (l.menu) menu(l.el, vp, hits); else drawElem(l.el, l.css, vp, hits); }
      catch (e) { console.log('overlay draw error', e && e.stack); }
    }
    api.hitTargets = hits;
    if (cur) { try { drawCursor(cur); } catch (e) { console.log('overlay cursor error', e && e.stack); } }
    return 'draw';
  }
  return api;
}
module.exports = { create, readStyle };
