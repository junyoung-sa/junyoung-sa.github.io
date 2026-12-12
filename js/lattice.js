/*
 * Page background: a toy model of lattice vibrations in bilayer graphene.
 *
 * The canvas is fixed to the viewport and sits behind all content, so the
 * pointer can start a wave anywhere on the page, at any scroll position.
 *
 * Two honeycomb layers, the lower one twisted by a few degrees (a faint
 * moire). The upper one is a mass-spring network: each atom is coupled to its
 * three neighbours, with damping and weak random kicks standing in for a heat
 * bath. Bonds brighten with the local displacement, so a wavefront is visible
 * as it spreads and decays.
 *
 * The model is linear, so the displacement of the upper layer is kept as
 * three fields that add up:
 *   heat     thermal shimmer, always on, drawn in the base accent;
 *   ambient  while nobody touches the page, a pulse every two or three
 *            seconds at a random point, like a click at about 70% strength
 *            (fewer on small screens), drawn in bright cyan;
 *   pointer  waves the visitor starts by moving the pointer, clicking or
 *            scrolling, drawn in laser red. Where fields overlap, red wins.
 * Ambient and pointer fields are only stepped while one of their waves is
 * alive. Bright waves are drawn additively with a faint halo, like light.
 *
 * Interlayer coupling: every atom of the lower layer follows the nearest atom
 * of the upper layer through a first-order lag (COUPLE of its displacement,
 * time constant of a few steps), so a wave lights both layers, the lower one
 * a little later and at about 80% of the brightness, so the moire stays
 * visible inside the wave.
 * The resting lower layer is a cached image; only its excited bonds are drawn
 * each frame.
 */
(function () {
  'use strict';

  var canvas = document.getElementById('lattice');
  if (!canvas || !canvas.getContext) return;
  var ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return;

  var BG = '#0b0c0d';
  var RGB = '143, 211, 216';
  var TWIST = (3.4 * Math.PI) / 180; // lower layer rotation
  var SIM_HZ = 60;     // simulation steps per second
  var K = 0.3;         // spring coupling, per step squared
  var DAMP = 0.025;    // velocity damping per step
  var PIN = 0.008;     // weak on-site restoring force
  var NOISE = 0.07;    // thermal kicks, px per step
  var T0 = 0.8;        // displacement (px) below which a bond keeps base brightness
  var GAIN = 1.0;      // brightness levels per px above T0
  var UMAX = 9;        // drawn displacement is clamped to this (px)
  var MOVE_GAIN = 0.04;
  // Scrolling moves the page under a resting pointer, so it is drawn as a
  // virtual pointer sweeping with the content: each frame with any scroll it
  // travels SCROLL_STEP px (at least a visible stroke, however small the
  // delta: trackpads and momentum send many 1-10 px events), up to SWEEP
  // bonds away, then starts again at the real pointer.
  var SCROLL_STEP = [12, 40];
  var SCROLL_GAIN = 0.08;  // kick per px of virtual travel (a pointer move is MOVE_GAIN)
  var SWEEP = 5;
  var CLICK_AMP = 5.5;
  var IDLE_AFTER = 3000;      // ms without input before dropping the frame rate
  var IDLE_FRAME = 1000 / 24;
  var DEEP_IDLE_AFTER = 10000; // after this the waves have died out: only the thermal shimmer is left
  var DEEP_IDLE_FRAME = 1000 / 12;
  var MAX_ATOMS = 4500;       // the bond length grows on very large viewports to stay under this

  // Ambient pulses: each one looks like a click at about 70% strength (same
  // springs and damping as the pointer field, a single sharp kick that flashes
  // at the centre and rings outward). Their rate is set per screen area, so a
  // phone sees about as many per square centimetre as a desktop.
  var AMBIENT_FIRST = [700, 900];    // ms after start: [min, spread]
  var AMBIENT_EVERY = [1800, 1200];  // ms between pulses on a 1440x900 viewport: [min, spread]
  var AMBIENT_REF_AREA = 1440 * 900; // smaller viewports wait longer, up to AMBIENT_SLOWEST times
  var AMBIENT_SLOWEST = 1.9;
  var AMBIENT_GAP = 1200;            // never two pulse starts closer than this
  var AMBIENT_EXTRA = [0.15, 0.15];    // wide screens only: chance of a 2nd pulse elsewhere, then of a 3rd
  var AMBIENT_EXTRA_MIN_W = 1100;
  var AMBIENT_SPACING = 0.4;         // min distance between live pulses, fraction of the shorter side
  var AMBIENT_PAUSE = 4000;          // ms after pointer input before pulses resume
  var AMBIENT_AMP = 3.6;             // a click is 5.5; measured ~70% of its lit area, hot area and duration
  var AMBIENT_SIGMA = 2.2;           // pulse width, in bond lengths, as a click
  var AMBIENT_SIGMA_MAX = 0.085;     // ... but at most this fraction of the shorter viewport side
  var AMBIENT_K = K;
  var AMBIENT_DAMP = DAMP;
  var AMBIENT_LIVE = 900;            // ms a pulse is visible
  var AMBIENT_FRAME = 0;             // frame interval while a pulse is visible (0: every refresh, like a click)

  var COUPLE = 0.8;    // lower layer amplitude relative to the upper layer
  var LAG = 0.3;       // lower layer follows with this fraction per step (~3 steps, 50 ms)
  var DEAD = 0.02;     // below this everywhere, a wave field has died out
  var LIT_MIN = 0.6;   // px of ambient or pointer displacement for an atom to take that colour

  // Base lattice and thermal shimmer, index = brightness level.
  var ALPHA = [0.13, 0.2, 0.3, 0.44, 0.6];
  var STROKE = ALPHA.map(function (a) { return 'rgba(' + RGB + ', ' + a + ')'; });
  var FILL = ALPHA.map(function (a) { return 'rgba(' + RGB + ', ' + Math.min(1, a + 0.22) + ')'; });
  // Lit waves, drawn additively: [ambient cyan, pointer red], one
  // [r, g, b, alpha] per brightness level (level 0 is never lit). The lower
  // layer uses the same steps at LOW_GLOW of the alpha.
  var LIT_STROKE = [
    [null, [57, 213, 255, 0.34], [57, 213, 255, 0.48], [64, 222, 255, 0.64], [120, 236, 255, 0.8]],
    [null, [255, 42, 42, 0.3], [255, 48, 40, 0.44], [255, 64, 48, 0.6], [255, 120, 96, 0.78]]
  ];
  var LIT_FILL = [
    [null, null, [79, 227, 255, 0.6], [130, 238, 255, 0.8], [214, 248, 255, 0.92]],
    [null, null, [255, 70, 56, 0.6], [255, 130, 110, 0.8], [255, 214, 204, 0.92]]
  ];
  var LIT_HALO = [
    [null, null, null, [57, 213, 255, 0.09], [79, 227, 255, 0.14]],
    [null, null, null, [255, 36, 36, 0.09], [255, 50, 40, 0.14]]
  ];
  var LOW_GLOW = 0.88;
  var LOW_LEVEL = 1 / 0.7; // the lower layer's displacement is COUPLE times, and lags: read its level as if it did not
  function palette(rows, scale) {
    return rows.map(function (row) {
      return row.map(function (c) {
        return c ? 'rgba(' + c[0] + ', ' + c[1] + ', ' + c[2] + ', ' + (c[3] * scale).toFixed(3) + ')' : null;
      });
    });
  }
  var GLOW = [
    { stroke: palette(LIT_STROKE, 1), fill: palette(LIT_FILL, 1), halo: palette(LIT_HALO, 1) },
    { stroke: palette(LIT_STROKE, LOW_GLOW), fill: palette(LIT_FILL, LOW_GLOW), halo: palette(LIT_HALO, LOW_GLOW) }
  ];

  var reduceMQ = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  function reduced() { return !!(reduceMQ && reduceMQ.matches); }

  var W = 0, H = 0, dpr = 1, bond = 19;
  var n = 0, nBonds = 0, nb = 0, nbBonds = 0;
  var X, Y, AX, AY, PX, PY, E, CLS, NB, BA, BB;        // upper layer
  var LX, LY, LBA, LBB, LN, LAX, LAY, LRX, LRY, LPX, LPY, LE, LCLS; // lower layer
  var heat, amb, red;
  var cache = document.createElement('canvas');

  var running = false, raf = 0, timer = 0, last = 0, lastDraw = 0, acc = 0, lastKick = -1e9;
  var ptr = { x: 0, y: 0, lx: 0, ly: 0, known: false, inside: false, moved: false, pulse: null, scroll: 0, dir: 1, sweep: 0, lastScroll: -1e9 };
  var ambientAt = 0, ambientQueue = [], ambientStarts = [], lastAmbient = -1e9, lastInput = -1e9;

  function field(k, damp, noise) {
    return {
      ux: new Float32Array(n), uy: new Float32Array(n),
      vx: new Float32Array(n), vy: new Float32Array(n),
      k: k, damp: damp, noise: noise, alive: !!noise
    };
  }

  function clear(f) {
    f.ux.fill(0); f.uy.fill(0); f.vx.fill(0); f.vy.fill(0);
    f.alive = !!f.noise;
  }

  // Honeycomb lattice with bond length b, rotated by theta about the centre,
  // covering the w x h box plus a margin. Returns positions and A-B bonds.
  function honeycomb(w, h, b, theta) {
    var c = Math.cos(theta), s = Math.sin(theta), r3 = Math.sqrt(3);
    var a1x = r3 * b * c, a1y = r3 * b * s;
    var a2x = 0.5 * r3 * b * c - 1.5 * b * s, a2y = 0.5 * r3 * b * s + 1.5 * b * c;
    var dx = -b * s, dy = b * c; // A to B within a cell
    var cx = w / 2, cy = h / 2, m = 2 * b;
    var det = a1x * a2y - a2x * a1y;
    var corners = [-m, -m, w + m, -m, -m, h + m, w + m, h + m];
    var i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity;
    for (var k = 0; k < 8; k += 2) {
      var qx = corners[k] - cx, qy = corners[k + 1] - cy;
      var fi = (qx * a2y - qy * a2x) / det, fj = (a1x * qy - a1y * qx) / det;
      i0 = Math.min(i0, fi); i1 = Math.max(i1, fi);
      j0 = Math.min(j0, fj); j1 = Math.max(j1, fj);
    }
    i0 = Math.floor(i0) - 1; i1 = Math.ceil(i1) + 1;
    j0 = Math.floor(j0) - 1; j1 = Math.ceil(j1) + 1;
    var ni = i1 - i0 + 1, nj = j1 - j0 + 1;
    var index = new Int32Array(ni * nj * 2).fill(-1);
    var xs = [], ys = [];
    var i, j, t;
    for (j = j0; j <= j1; j++) {
      for (i = i0; i <= i1; i++) {
        for (t = 0; t < 2; t++) {
          var x = cx + i * a1x + j * a2x + t * dx;
          var y = cy + i * a1y + j * a2y + t * dy;
          if (x < -m || x > w + m || y < -m || y > h + m) continue;
          index[((j - j0) * ni + (i - i0)) * 2 + t] = xs.length;
          xs.push(x); ys.push(y);
        }
      }
    }
    function at(ii, jj, tt) {
      if (ii < i0 || ii > i1 || jj < j0 || jj > j1) return -1;
      return index[((jj - j0) * ni + (ii - i0)) * 2 + tt];
    }
    var ba = [], bb = [];
    for (j = j0; j <= j1; j++) {
      for (i = i0; i <= i1; i++) {
        var p = at(i, j, 0);
        if (p < 0) continue;
        var nbrs = [at(i, j, 1), at(i + 1, j - 1, 1), at(i, j - 1, 1)];
        for (k = 0; k < 3; k++) {
          if (nbrs[k] >= 0) { ba.push(p); bb.push(nbrs[k]); }
        }
      }
    }
    return {
      xs: Float32Array.from(xs), ys: Float32Array.from(ys),
      ba: Int32Array.from(ba), bb: Int32Array.from(bb)
    };
  }

  // Bond length for a w x h viewport: the v1 sizes, made longer when needed so
  // that the atom count (one atom per 3*sqrt(3)/4 b^2, plus the margin) stays
  // under MAX_ATOMS.
  function bondFor(w, h) {
    var b = w < 640 ? 15 : w < 1100 ? 17 : 19;
    var perAtom = (3 * Math.sqrt(3)) / 4;
    while ((w + 4 * b) * (h + 4 * b) / (perAtom * b * b) > MAX_ATOMS) b += 1;
    return b;
  }

  function build() {
    var r = canvas.getBoundingClientRect();
    W = Math.max(1, Math.round(r.width));
    H = Math.max(1, Math.round(r.height));
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    bond = bondFor(W, H);

    var top = honeycomb(W, H, bond, 0);
    X = top.xs; Y = top.ys; BA = top.ba; BB = top.bb;
    n = X.length; nBonds = BA.length;
    AX = new Float32Array(n); AY = new Float32Array(n);
    PX = new Float32Array(n); PY = new Float32Array(n);
    E = new Float32Array(n); CLS = new Uint8Array(n);
    NB = new Int32Array(n * 3).fill(-1);
    var cnt = new Uint8Array(n), k;
    for (k = 0; k < nBonds; k++) {
      var p = BA[k], q = BB[k];
      NB[p * 3 + cnt[p]++] = q;
      NB[q * 3 + cnt[q]++] = p;
    }
    heat = field(K, DAMP, NOISE);
    amb = field(AMBIENT_K, AMBIENT_DAMP, 0);
    red = field(K, DAMP, 0);

    // Lower layer, and for each of its atoms the nearest upper-layer atom
    // (found through a grid of bond-sized cells).
    var low = honeycomb(W, H, bond, TWIST);
    LX = low.xs; LY = low.ys; LBA = low.ba; LBB = low.bb;
    nb = LX.length; nbBonds = LBA.length;
    LN = new Int32Array(nb);
    LAX = new Float32Array(nb); LAY = new Float32Array(nb);
    LRX = new Float32Array(nb); LRY = new Float32Array(nb);
    LPX = new Float32Array(nb); LPY = new Float32Array(nb);
    LE = new Float32Array(nb); LCLS = new Uint8Array(nb);
    var m = 2 * bond, gw = Math.ceil((W + 2 * m) / bond) + 1, gh = Math.ceil((H + 2 * m) / bond) + 1;
    var cells = new Array(gw * gh);
    var i, gx, gy;
    for (i = 0; i < n; i++) {
      gx = Math.floor((X[i] + m) / bond); gy = Math.floor((Y[i] + m) / bond);
      gx = gx < 0 ? 0 : gx >= gw ? gw - 1 : gx; gy = gy < 0 ? 0 : gy >= gh ? gh - 1 : gy;
      (cells[gy * gw + gx] || (cells[gy * gw + gx] = [])).push(i);
    }
    for (var j = 0; j < nb; j++) {
      var cx = Math.floor((LX[j] + m) / bond), cy = Math.floor((LY[j] + m) / bond), best = -1, bd = Infinity;
      for (gy = cy - 1; gy <= cy + 1; gy++) {
        for (gx = cx - 1; gx <= cx + 1; gx++) {
          var c = gx >= 0 && gx < gw && gy >= 0 && gy < gh ? cells[gy * gw + gx] : null;
          if (!c) continue;
          for (k = 0; k < c.length; k++) {
            var dx = X[c[k]] - LX[j], dy = Y[c[k]] - LY[j], d = dx * dx + dy * dy;
            if (d < bd) { bd = d; best = c[k]; }
          }
        }
      }
      LN[j] = best < 0 ? 0 : best;
    }

    // Background and the resting lower layer, drawn once.
    cache.width = canvas.width;
    cache.height = canvas.height;
    var g = cache.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = BG;
    g.fillRect(0, 0, cache.width, cache.height);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.beginPath();
    for (k = 0; k < nbBonds; k++) {
      g.moveTo(LX[LBA[k]], LY[LBA[k]]);
      g.lineTo(LX[LBB[k]], LY[LBB[k]]);
    }
    g.strokeStyle = 'rgba(' + RGB + ', 0.065)';
    g.lineWidth = 0.75;
    g.stroke();

    // Let the heat bath reach a steady state before the first frame.
    if (!reduced()) for (k = 0; k < 60; k++) advance(heat);
  }

  function step() {
    advance(heat);
    var a = amb.alive, r = red.alive;
    if (a && advance(amb) < DEAD) { clear(amb); LAX.fill(0); LAY.fill(0); }
    if (r && advance(red) < DEAD) { clear(red); LRX.fill(0); LRY.fill(0); }
    // Interlayer coupling: the lower layer relaxes toward COUPLE times the
    // displacement of the upper atom above it.
    var j, i;
    if (amb.alive) {
      for (j = 0; j < nb; j++) {
        i = LN[j];
        LAX[j] += LAG * (COUPLE * amb.ux[i] - LAX[j]);
        LAY[j] += LAG * (COUPLE * amb.uy[i] - LAY[j]);
      }
    }
    if (red.alive) {
      for (j = 0; j < nb; j++) {
        i = LN[j];
        LRX[j] += LAG * (COUPLE * red.ux[i] - LRX[j]);
        LRY[j] += LAG * (COUPLE * red.uy[i] - LRY[j]);
      }
    }
  }

  // One step of the mass-spring network for one field. Returns the largest
  // displacement or velocity component of a noiseless field, which tells when
  // its waves have died out.
  function advance(f) {
    var ux0 = f.ux, uy0 = f.uy, vx0 = f.vx, vy0 = f.vy, kk = f.k, damp = f.damp, noise = f.noise;
    var i, k, o, j, ux, uy, lx, ly, big = 0;
    for (i = 0; i < n; i++) {
      o = i * 3; ux = ux0[i]; uy = uy0[i]; lx = 0; ly = 0;
      for (k = 0; k < 3; k++) {
        j = NB[o + k];
        if (j < 0) break;
        lx += ux0[j] - ux;
        ly += uy0[j] - uy;
      }
      AX[i] = kk * lx - PIN * ux;
      AY[i] = kk * ly - PIN * uy;
    }
    for (i = 0; i < n; i++) {
      if (noise) {
        vx0[i] += AX[i] - damp * vx0[i] + noise * (Math.random() - 0.5);
        vy0[i] += AY[i] - damp * vy0[i] + noise * (Math.random() - 0.5);
        ux0[i] += vx0[i];
        uy0[i] += vy0[i];
      } else {
        vx0[i] += AX[i] - damp * vx0[i];
        vy0[i] += AY[i] - damp * vy0[i];
        ux0[i] += vx0[i];
        uy0[i] += vy0[i];
        ux = Math.abs(ux0[i]) + Math.abs(vx0[i]) + Math.abs(uy0[i]) + Math.abs(vy0[i]);
        if (ux > big) big = ux;
      }
    }
    return big;
  }

  // Radial push on field f around (x, y): zero at the centre, largest at sigma.
  function kick(f, x, y, amp, sigma) {
    var r = 3 * sigma, r2 = r * r, inv = 1 / (2 * sigma * sigma), vx = f.vx, vy = f.vy;
    f.alive = true;
    for (var i = 0; i < n; i++) {
      var dx = X[i] - x, dy = Y[i] - y;
      if (dx > r || dx < -r || dy > r || dy < -r) continue;
      var d2 = dx * dx + dy * dy;
      if (d2 > r2 || d2 < 1e-6) continue;
      var w = (amp / sigma) * Math.exp(-d2 * inv);
      vx[i] += w * dx;
      vy[i] += w * dy;
    }
  }

  function draw() {
    var i, j, k, p, q, m2, ux, uy, ax, ay, rx, ry, f, L, c, e;
    var lit = LIT_MIN * LIT_MIN, ua = amb.alive, ur = red.alive;
    var lowLit = lit * 0.25; // 0.3 px: the lower layer moves less (COUPLE, lagged), so its lit threshold is lower
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(cache, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Upper layer: total displacement, and which wave colours each atom.
    for (i = 0; i < n; i++) {
      ux = heat.ux[i]; uy = heat.uy[i]; c = 0;
      if (ua) {
        ax = amb.ux[i]; ay = amb.uy[i]; ux += ax; uy += ay;
        if (ax * ax + ay * ay > lit) c = 1;
      }
      if (ur) {
        rx = red.ux[i]; ry = red.uy[i]; ux += rx; uy += ry;
        if (rx * rx + ry * ry > lit) c = 2;
      }
      m2 = ux * ux + uy * uy;
      E[i] = m2; CLS[i] = c;
      if (m2 > UMAX * UMAX) { f = UMAX / Math.sqrt(m2); ux *= f; uy *= f; }
      PX[i] = X[i] + ux;
      PY[i] = Y[i] + uy;
    }

    // paths[c][L]: c = 0 base, 1 ambient, 2 pointer; low*: lower layer.
    var lines = [[], [], []], dots = [[], [], []], lowLines = [null, [], []], lowDots = [null, [], []];
    for (c = 0; c < 3; c++) {
      for (L = 0; L < 5; L++) {
        lines[c].push(new Path2D()); dots[c].push(new Path2D());
        if (c) { lowLines[c].push(new Path2D()); lowDots[c].push(new Path2D()); }
      }
    }
    var used = [false, false, false];
    for (k = 0; k < nBonds; k++) {
      p = BA[k]; q = BB[k];
      L = level(Math.sqrt(E[p] > E[q] ? E[p] : E[q]));
      c = L ? (CLS[p] > CLS[q] ? CLS[p] : CLS[q]) : 0;
      used[c] = true;
      lines[c][L].moveTo(PX[p], PY[p]);
      lines[c][L].lineTo(PX[q], PY[q]);
    }
    for (i = 0; i < n; i++) {
      L = level(Math.sqrt(E[i]));
      if (L >= 2) dots[CLS[i]][L].rect(PX[i] - 0.9, PY[i] - 0.9, 1.8, 1.8);
    }

    // Lower layer: only bonds lit by an ambient or pointer wave are redrawn.
    if (ua || ur) {
      for (j = 0; j < nb; j++) {
        ux = 0; uy = 0; c = 0;
        if (ua) { ax = LAX[j]; ay = LAY[j]; ux += ax; uy += ay; if (ax * ax + ay * ay > lowLit) c = 1; }
        if (ur) { rx = LRX[j]; ry = LRY[j]; ux += rx; uy += ry; if (rx * rx + ry * ry > lowLit) c = 2; }
        m2 = ux * ux + uy * uy;
        LE[j] = m2; LCLS[j] = c;
        if (m2 > UMAX * UMAX) { f = UMAX / Math.sqrt(m2); ux *= f; uy *= f; }
        LPX[j] = LX[j] + ux;
        LPY[j] = LY[j] + uy;
      }
      for (k = 0; k < nbBonds; k++) {
        p = LBA[k]; q = LBB[k];
        c = LCLS[p] > LCLS[q] ? LCLS[p] : LCLS[q];
        if (!c) continue;
        // Level as if undamped by the coupling; overall it comes out at ~80% of the upper layer.
        L = level(Math.sqrt(LE[p] > LE[q] ? LE[p] : LE[q]) * LOW_LEVEL);
        if (!L) continue;
        used[c] = true;
        lowLines[c][L].moveTo(LPX[p], LPY[p]);
        lowLines[c][L].lineTo(LPX[q], LPY[q]);
      }
      for (j = 0; j < nb; j++) {
        if (!LCLS[j]) continue;
        L = level(Math.sqrt(LE[j]) * LOW_LEVEL);
        if (L >= 2) lowDots[LCLS[j]][L].rect(LPX[j] - 0.8, LPY[j] - 0.8, 1.6, 1.6);
      }
    }

    for (L = 0; L < 5; L++) {
      ctx.lineWidth = L < 2 ? 0.75 : 1;
      ctx.strokeStyle = STROKE[L];
      ctx.stroke(lines[0][L]);
    }
    for (L = 2; L < 5; L++) {
      ctx.fillStyle = FILL[L];
      ctx.fill(dots[0][L]);
    }
    // Lit waves add light to the page: a wide faint halo, then the core.
    for (c = 1; c < 3; c++) {
      if (!used[c]) continue;
      e = c - 1;
      ctx.globalCompositeOperation = 'lighter';
      for (var layer = 0; layer < 2; layer++) {
        var g = GLOW[layer], ls = layer ? lowLines[c] : lines[c], ds = layer ? lowDots[c] : dots[c];
        ctx.lineWidth = 3.5;
        for (L = 3; L < 5; L++) { ctx.strokeStyle = g.halo[e][L]; ctx.stroke(ls[L]); }
        ctx.lineWidth = 1;
        for (L = 1; L < 5; L++) { ctx.strokeStyle = g.stroke[e][L]; ctx.stroke(ls[L]); }
        for (L = 2; L < 5; L++) { ctx.fillStyle = g.fill[e][L]; ctx.fill(ds[L]); }
      }
      ctx.globalCompositeOperation = 'source-over';
    }
  }

  function rand(a) { return a[0] + a[1] * Math.random(); }

  // A random point away from the edges and at least AMBIENT_SPACING of the
  // shorter side from every pulse that is still visible or queued; null if
  // none is found in a few tries.
  function spot(now) {
    var min = AMBIENT_SPACING * Math.min(W, H), min2 = min * min, i, k;
    for (k = 0; k < 12; k++) {
      var x = W * (0.08 + 0.84 * Math.random()), y = H * (0.08 + 0.84 * Math.random()), ok = true;
      for (i = 0; i < ambientStarts.length && ok; i++) {
        var a = ambientStarts[i];
        if (a[2] > now - AMBIENT_LIVE && (a[0] - x) * (a[0] - x) + (a[1] - y) * (a[1] - y) < min2) ok = false;
      }
      if (ok) return [x, y];
    }
    return null;
  }

  // Interval to the next pulse: longer on smaller viewports, so the number of
  // pulses per screen area stays about the same.
  function interval() {
    var f = Math.sqrt(AMBIENT_REF_AREA / (W * H));
    f = f < 1 ? 1 : f > AMBIENT_SLOWEST ? AMBIENT_SLOWEST : f;
    return f * AMBIENT_EVERY[0] + AMBIENT_EVERY[1] * Math.random();
  }

  // Start the ambient pulses that are due, unless the pointer was used in the
  // last AMBIENT_PAUSE ms. On wide screens one or two more may follow
  // elsewhere, never sooner than AMBIENT_GAP after the previous one.
  function ambient(now) {
    if (now >= ambientAt) {
      var s0 = now - lastInput < AMBIENT_PAUSE ? null : spot(now);
      if (now - lastInput < AMBIENT_PAUSE) {
        ambientAt = lastInput + AMBIENT_PAUSE + 800 * Math.random();
      } else if (!s0) {
        ambientAt = now + 300;
      } else {
        var t = now;
        pulse(s0[0], s0[1], t, 0.9 + 0.2 * Math.random());
        for (var e = 0; W >= AMBIENT_EXTRA_MIN_W && e < 2 && Math.random() < AMBIENT_EXTRA[e]; e++) {
          var s1 = spot(now);
          if (!s1) break;
          t += AMBIENT_GAP + 400 * Math.random();
          pulse(s1[0], s1[1], t, 0.8 + 0.2 * Math.random());
        }
        ambientQueue.sort(function (a, b) { return a[2] - b[2]; });
        ambientAt = Math.max(now + interval(), t + AMBIENT_GAP);
      }
    }
    var sigma = Math.min(AMBIENT_SIGMA * bond, AMBIENT_SIGMA_MAX * Math.min(W, H));
    while (ambientQueue.length && ambientQueue[0][2] <= now) {
      var a = ambientQueue.shift();
      kick(amb, a[0], a[1], AMBIENT_AMP * a[3], sigma);
      lastAmbient = now;
    }
  }

  // One ambient pulse: a single kick at (x, y) at time t.
  function pulse(x, y, t, scale) {
    ambientStarts.push([x, y, t]);
    if (ambientStarts.length > 8) ambientStarts.shift();
    ambientQueue.push([x, y, t, scale]);
  }

  // Minimum time between frames: every refresh for 3 s after pointer input
  // and while an ambient pulse is visible, then 24 fps, and 12 fps once the
  // pointer has been idle for 10 s and no pulse is visible.
  function pace(now) {
    var quiet = now - lastKick;
    if (quiet <= IDLE_AFTER) return 0;
    if (now - lastAmbient < AMBIENT_LIVE) return AMBIENT_FRAME;
    return quiet > DEEP_IDLE_AFTER ? DEEP_IDLE_FRAME : IDLE_FRAME;
  }

  function level(m) {
    if (m < T0) return 0;
    var L = 1 + ((m - T0) * GAIN) | 0;
    return L > 4 ? 4 : L;
  }

  // While there is input or a wave is still moving, frames come from rAF
  // every refresh. When idle, the next frame is requested from a timer, so the
  // browser is not woken 60 times a second only to skip the frame. Pointer
  // input cancels the timer (see wake).
  function schedule(delay) {
    if (delay > 12) {
      timer = setTimeout(function () { timer = 0; raf = requestAnimationFrame(frame); }, delay - 8);
    } else {
      raf = requestAnimationFrame(frame);
    }
  }

  function wake() {
    if (!running || !timer) return;
    clearTimeout(timer);
    timer = 0;
    raf = requestAnimationFrame(frame);
  }

  function frame(now) {
    raf = 0;
    var minFrame = pace(now);
    var input = ptr.moved || ptr.pulse || ptr.scroll;
    if (!input && now - lastDraw < minFrame) {
      schedule(minFrame - (now - lastDraw));
      return;
    }

    ambient(now);

    if (ptr.pulse) {
      kick(red, ptr.pulse[0], ptr.pulse[1], CLICK_AMP, 2.2 * bond);
      ptr.pulse = null;
      lastKick = now;
    }
    if (ptr.moved) {
      var d = Math.hypot(ptr.x - ptr.lx, ptr.y - ptr.ly);
      if (d > 0.5) {
        kick(red, ptr.x, ptr.y, Math.min(d, 50) * MOVE_GAIN, 1.5 * bond);
        lastKick = now;
      }
      ptr.lx = ptr.x; ptr.ly = ptr.y; ptr.moved = false;
    }
    // Scrolling: the virtual pointer sweeps with the content from the last
    // known pointer (or touch) position, one kick per frame (see SCROLL_STEP).
    if (ptr.scroll) {
      var travel = ptr.scroll < SCROLL_STEP[0] ? SCROLL_STEP[0] : ptr.scroll > SCROLL_STEP[1] ? SCROLL_STEP[1] : ptr.scroll;
      // Sparse events (a wheel notch, a slow drag) count for the frames
      // since the previous one, up to 4, so the wave is as bright as for a
      // steady stream of small deltas.
      var gap = now - ptr.lastScroll, frames = gap > 200 ? 1 : Math.min(4, Math.max(1, Math.round(gap / 16.7)));
      if (gap > 200) ptr.sweep = 0;
      ptr.sweep -= ptr.dir * travel; // content moves up when the page scrolls down
      if (Math.abs(ptr.sweep) > SWEEP * bond) ptr.sweep = 0;
      var x = ptr.known ? ptr.x : W / 2, y = (ptr.known ? ptr.y : H / 2) + ptr.sweep;
      kick(red, x, y, Math.max(travel, frames * SCROLL_STEP[0]) * SCROLL_GAIN, 1.5 * bond);
      ptr.scroll = 0;
      ptr.lastScroll = now;
      lastKick = now;
    }

    acc += (Math.min(now - last, 100) * SIM_HZ) / 1000;
    last = now;
    var steps = Math.floor(acc);
    if (steps > 6) { steps = 6; acc = 0; } else { acc -= steps; }
    for (var s = 0; s < steps; s++) step();

    draw();
    lastDraw = now;
    schedule(pace(now)); // a kick in this frame restarts the full frame rate
  }

  function update() {
    var go = !reduced() && !document.hidden;
    if (go && !running) {
      running = true;
      last = performance.now();
      acc = 0;
      // Also after the tab comes back: the first pulse follows shortly, never at once.
      ambientAt = last + rand(AMBIENT_FIRST);
      ambientQueue = [];
      ambientStarts = [];
      raf = requestAnimationFrame(frame);
    } else if (!go && running) {
      running = false;
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      raf = 0;
      timer = 0;
    }
  }

  // Real pointer activity takes precedence over the ambient pulses.
  function input() {
    lastInput = performance.now();
    ambientQueue = [];
  }

  function local(e) {
    var r = canvas.getBoundingClientRect();
    var x = e.clientX - r.left, y = e.clientY - r.top;
    return x >= 0 && y >= 0 && x <= r.width && y <= r.height ? [x, y] : null;
  }

  // The canvas is fixed at the top left of the viewport, so client
  // coordinates are canvas coordinates. Listening on window means the pointer
  // works over text, images and links as well.
  window.addEventListener('pointermove', function (e) {
    if (!running) return;
    input();
    var p = local(e);
    if (!p) { ptr.inside = false; return; }
    if (!ptr.inside) { ptr.lx = p[0]; ptr.ly = p[1]; ptr.inside = true; }
    ptr.x = p[0]; ptr.y = p[1]; ptr.known = true; ptr.moved = true;
    wake();
  }, { passive: true });

  window.addEventListener('pointerdown', function (e) {
    if (!running) return;
    input();
    var p = local(e);
    if (p) { ptr.x = ptr.lx = p[0]; ptr.y = ptr.ly = p[1]; ptr.known = true; ptr.pulse = p; wake(); }
  }, { passive: true });

  // A touch scroll cancels its pointer events, so the touch point is followed
  // separately: scrolling then sends waves from under the finger.
  function touch(e) {
    var t = e.touches && e.touches[0];
    if (!t) return;
    var p = local(t);
    if (p) { ptr.x = ptr.lx = p[0]; ptr.y = ptr.ly = p[1]; ptr.known = true; }
  }
  window.addEventListener('touchstart', touch, { passive: true });
  window.addEventListener('touchmove', touch, { passive: true });

  var scrollY0 = window.scrollY || window.pageYOffset || 0;
  window.addEventListener('scroll', function () {
    var y = window.scrollY || window.pageYOffset || 0, dy = y - scrollY0;
    scrollY0 = y;
    if (!running || (dy < 0.5 && dy > -0.5)) return;
    input();
    ptr.scroll += dy < 0 ? -dy : dy;
    ptr.dir = dy < 0 ? -1 : 1;
    wake();
  }, { passive: true });

  // Pointer left the window: the next entry should not count as a long jump.
  document.addEventListener('pointerout', function (e) {
    if (!e.relatedTarget) ptr.inside = false;
  }, { passive: true });

  function rebuild() {
    var r = canvas.getBoundingClientRect();
    if (Math.round(r.width) === W && Math.round(r.height) === H &&
        Math.min(window.devicePixelRatio || 1, 2) === dpr) return;
    build();
    draw();
  }

  build();
  draw();

  if ('ResizeObserver' in window) {
    var pending = 0;
    new ResizeObserver(function () {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(rebuild);
    }).observe(canvas);
  } else {
    window.addEventListener('resize', rebuild);
  }

  document.addEventListener('visibilitychange', update);

  if (reduceMQ) {
    var onReduce = function () {
      if (reduced()) {
        clear(heat); clear(amb); clear(red);
        heat.alive = true;
        LAX.fill(0); LAY.fill(0); LRX.fill(0); LRY.fill(0);
        update();
        draw();
      } else {
        update();
      }
    };
    if (reduceMQ.addEventListener) reduceMQ.addEventListener('change', onReduce);
    else if (reduceMQ.addListener) reduceMQ.addListener(onReduce);
  }

  update();
})();
