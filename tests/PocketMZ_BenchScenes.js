// SPDX-License-Identifier: GPL-3.0-only
// PocketMZ_BenchScenes.js - Drop-in RPG Maker MV/MZ synthetic stress-stage plugin.
// Inert unless PMZ_BENCH_STAGE is set (lighting | text | apng | mode7 | all).
/*:
 * @plugindesc PocketMZ Synthetic Benchmark Stress Stages (MV & MZ)
 * @author PocketMZ
 * @help Set PMZ_BENCH_STAGE=lighting|text|apng|mode7|all to enable live Scene_Map stress stages.
 */
(function () {
  'use strict';
  var stage = '';
  if (typeof process !== 'undefined' && process && process.env && process.env.PMZ_BENCH_STAGE) {
    stage = String(process.env.PMZ_BENCH_STAGE).trim().toLowerCase();
  } else if (typeof window !== 'undefined' && window.PMZ_BENCH_STAGE) {
    stage = String(window.PMZ_BENCH_STAGE).trim().toLowerCase();
  }
  if (!stage) return;

  var wantLight = stage === 'all' || stage.indexOf('lighting') >= 0;
  var wantText = stage === 'all' || stage.indexOf('text') >= 0;
  var wantApng = stage === 'all' || stage.indexOf('apng') >= 0;
  var wantMode7 = stage === 'all' || stage.indexOf('mode7') >= 0;

  var _createDisplayObjects = Scene_Map.prototype.createDisplayObjects;
  Scene_Map.prototype.createDisplayObjects = function () {
    _createDisplayObjects.call(this);
    var gw = Graphics.width || 816;
    var gh = Graphics.height || 624;
    this._pmzBenchState = { tick: 0, samples: [], lastLog: Date.now() };

    if (wantMode7 && typeof PIXI !== 'undefined') {
      var m7Tex = PIXI.Texture.from(new Bitmap(512, 512).canvas);
      var m7Mesh = new PIXI.Sprite(m7Tex);
      m7Mesh.width = gw; m7Mesh.height = gh; m7Mesh.alpha = 0.25;
      var frag = '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\nvarying vec2 vTextureCoord; uniform float uPhase; void main(){ vec2 p = vTextureCoord; if(p.y<0.35){gl_FragColor=vec4(0.0,0.0,0.0,0.0);return;} float z=max(0.05,p.y-0.3); float u=(p.x-0.5)/z+uPhase; float v=0.25/z+uPhase*2.0; float c=mod(floor(u*4.0)+floor(v*4.0),2.0); gl_FragColor=vec4(c*0.4,0.2,0.5,0.22); }';
      try {
        var f = new PIXI.Filter(undefined, frag, { uPhase: 0.0 });
        m7Mesh.filters = [f];
        this._pmzMode7Filter = f;
      } catch (_) {}
      this.addChild(m7Mesh);
      this._pmzMode7Sprite = m7Mesh;
    }

    if (wantLight) {
      var lb = new Bitmap(gw, gh);
      var ls = new Sprite(lb);
      ls.blendMode = PIXI.BLEND_MODES.SCREEN;
      this.addChild(ls);
      this._pmzLightBmp = lb;
    }

    if (wantApng) {
      var ab = new Bitmap(512, 512);
      var as = new Sprite(ab);
      as.x = Math.max(0, (gw - 512) >> 1);
      as.y = Math.max(0, (gh - 512) >> 1);
      as.alpha = 0.35;
      this.addChild(as);
      this._pmzApngBmp = ab;
    }

    if (wantText) {
      var tb = new Bitmap(Math.min(480, gw), 240);
      var ts = new Sprite(tb);
      ts.x = 12; ts.y = 12;
      this.addChild(ts);
      this._pmzTextBmp = tb;
    }
  };

  var _update = Scene_Map.prototype.update;
  Scene_Map.prototype.update = function () {
    _update.call(this);
    var st = this._pmzBenchState;
    if (!st) return;
    var t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    var tick = ++st.tick;

    if (this._pmzMode7Filter && this._pmzMode7Filter.uniforms) {
      this._pmzMode7Filter.uniforms.uPhase = tick * 0.02;
    }

    if (this._pmzLightBmp) {
      var lb = this._pmzLightBmp;
      var ctx = lb.context;
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = 'rgba(12,16,28,0.65)';
      ctx.fillRect(0, 0, lb.width, lb.height);
      ctx.globalCompositeOperation = 'lighter';
      for (var k = 0; k < 4; k++) {
        var lx = 100 + ((k * 137 + tick * 4) % Math.max(120, lb.width - 200));
        var ly = 100 + ((k * 89 + tick * 3) % Math.max(120, lb.height - 200));
        var g = ctx.createRadialGradient(lx, ly, 6, lx, ly, 120);
        g.addColorStop(0, 'rgba(255,210,140,0.75)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(lx - 120, ly - 120, 240, 240);
      }
      ctx.globalCompositeOperation = 'source-over';
      if (lb._setDirty) lb._setDirty();
      else if (lb.baseTexture && lb.baseTexture.update) lb.baseTexture.update();
    }

    if (this._pmzApngBmp) {
      var ab = this._pmzApngBmp;
      ab.fillRect(0, 0, 512, 512, tick & 1 ? 'rgba(60,180,220,0.4)' : 'rgba(220,120,60,0.4)');
    }

    if (this._pmzTextBmp) {
      var tb = this._pmzTextBmp;
      tb.clear();
      tb.fontSize = 18;
      for (var l = 0; l < 8; l++) {
        tb.drawText('Bench line ' + l + ' frame #' + tick, 8, l * 26, tb.width - 16, 26);
      }
    }

    var dt = ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0;
    st.samples.push(dt);
    var now = Date.now();
    if (now - st.lastLog >= 2000) {
      var sorted = st.samples.slice().sort(function (a, b) { return a - b; });
      var p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0;
      var avg = sorted.reduce(function (s, v) { return s + v; }, 0) / Math.max(1, sorted.length);
      var rss = (typeof process !== 'undefined' && process && process.memoryUsage)
        ? +(process.memoryUsage().rss / 1048576).toFixed(1) : null;
      console.log('[PMZ_BENCH_STAGE]', JSON.stringify({ stage: stage, frames: sorted.length, avgMs: +avg.toFixed(2), p95Ms: +p95.toFixed(2), rssMB: rss }));
      st.samples = [];
      st.lastLog = now;
    }
  };
})();
