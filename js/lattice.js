/*
 * Page background: a toy model of lattice vibrations in graphene.
 *
 * The canvas is fixed to the viewport and sits behind all content, so the
 * pointer can start a wave anywhere on the page, at any scroll position.
 *
 * Two honeycomb layers. The lower one is twisted by a few degrees and drawn
 * once (it only shows a faint moire). The upper one is a mass-spring network:
 * each atom is coupled to its three neighbours, with damping and weak random
 * kicks standing in for a heat bath. The pointer pushes atoms away from it,
 * which launches a wave packet through the bonds. Bonds brighten with the
 * local displacement, so the wavefront is visible as it spreads and decays.
 *
 * When nobody touches the page, a gentle pulse starts at a random point every
 * few seconds (sometimes two in quick succession), so the lattice still shows
 * what it does. Pointer input pauses these pulses for a few seconds.
 *
 * The model is linear, so the displacement is kept as two fields that add up:
 * the heat bath and ambient pulses (drawn in the cool accent) and the waves
 * the visitor starts with the pointer (drawn in laser red, added on top of
 * the page with a faint halo). Where both are present, red wins. The pointer
 * field is only stepped while one of its waves is still alive.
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
  var CLICK_AMP = 5.5;
  var IDLE_AFTER = 3000;      // ms without input before dropping the frame rate
  var IDLE_FRAME = 1000 / 24;
  var DEEP_IDLE_AFTER = 10000; // after this the waves have died out: only the thermal shimmer is left
  var DEEP_IDLE_FRAME = 1000 / 12;
  var MAX_ATOMS = 4500;       // the bond length grows on very large viewports to stay under this

  // Ambient pulses: gentler than a click, about as strong as a pointer stroke.
  var AMBIENT_FIRST = [900, 1600];   // ms after start: [min, spread]
  var AMBIENT_EVERY = [2500, 2500];  // ms between pulses: [min, spread]
  var AMBIENT_PAUSE = 4000;          // ms after pointer input before pulses resume
  var AMBIENT_PAIR = 0.25;           // chance of a second pulse close by
  var AMBIENT_AMP = 3.2;             // a click is 5.5
  var AMBIENT_SIGMA = 2.4;           // pulse width, in bond lengths
  var AMBIENT_LIVE = 1800;           // ms a pulse needs before it has faded
  var AMBIENT_FRAME = 1000 / 30;     // frame interval while a pulse is alive and the pointer is idle

  var ALPHA = [0.1, 0.18, 0.28, 0.42, 0.6];
  var STROKE = ALPHA.map(function (a) { return 'rgba(' + RGB + ', ' + a + ')'; });
  var FILL = ALPHA.map(function (a) { return 'rgba(' + RGB + ', ' + Math.min(1, a + 0.22) + ')'; });

  // Pointer waves: saturated red that runs hotter and whiter at high amplitude.
  // Index = brightness level (level 0, the resting lattice, is never red).
  var RED_STROKE = [null, 'rgba(255, 42, 42, 0.3)', 'rgba(255, 48, 40, 0.44)', 'rgba(255, 64, 48, 0.6)', 'rgba(255, 120, 96, 0.78)'];
  var RED_FILL = [null, null, 'rgba(255, 70, 56, 0.6)', 'rgba(255, 130, 110, 0.8)', 'rgba(255, 214, 204, 0.92)'];
  var RED_HALO = [null, null, null, 'rgba(255, 36, 36, 0.09)', 'rgba(255, 50, 40, 0.14)'];
  var RED_MIN = 0.6;   // px of pointer-field displacement for an atom to draw red
  var RED_DEAD = 0.02; // below this everywhere, the pointer field has died out

  var reduceMQ = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  function reduced() { return !!(reduceMQ && reduceMQ.matches); }

  var W = 0, H = 0, dpr = 1, bond = 19;
  var n = 0, nBonds = 0;
  var X, Y, UX, UY, VX, VY, AX, AY, PX, PY, E, NB, BA, BB;
  var RX, RY, RVX, RVY, RED, redAlive = false; // pointer field and per-atom red flag
  var cache = document.createElement('canvas');

  var running = false, raf = 0, timer = 0, last = 0, lastDraw = 0, acc = 0, lastKick = -1e9;
  var ptr = { x: 0, y: 0, lx: 0, ly: 0, inside: false, moved: false, pulse: null };
  var ambientAt = 0, ambientPair = null, lastAmbient = -1e9, lastInput = -1e9;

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
    UX = new Float32Array(n); UY = new Float32Array(n);
    VX = new Float32Array(n); VY = new Float32Array(n);
    AX = new Float32Array(n); AY = new Float32Array(n);
    PX = new Float32Array(n); PY = new Float32Array(n);
    E = new Float32Array(n);
    RX = new Float32Array(n); RY = new Float32Array(n);
    RVX = new Float32Array(n); RVY = new Float32Array(n);
    RED = new Uint8Array(n);
    redAlive = false;
    NB = new Int32Array(n * 3).fill(-1);
    var cnt = new Uint8Array(n);
    for (var k = 0; k < nBonds; k++) {
      var p = BA[k], q = BB[k];
      NB[p * 3 + cnt[p]++] = q;
      NB[q * 3 + cnt[q]++] = p;
    }

    // Background and the twisted lower layer, drawn once.
    cache.width = canvas.width;
    cache.height = canvas.height;
    var c = cache.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = BG;
    c.fillRect(0, 0, cache.width, cache.height);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    var low = honeycomb(W, H, bond, TWIST);
    c.beginPath();
    for (k = 0; k < low.ba.length; k++) {
      c.moveTo(low.xs[low.ba[k]], low.ys[low.ba[k]]);
      c.lineTo(low.xs[low.bb[k]], low.ys[low.bb[k]]);
    }
    c.strokeStyle = 'rgba(' + RGB + ', 0.05)';
    c.lineWidth = 0.75;
    c.stroke();

    // Let the heat bath reach a steady state before the first frame.
    if (!reduced()) for (k = 0; k < 60; k++) step();
  }

  function step() {
    advance(UX, UY, VX, VY, NOISE);
    if (redAlive && advance(RX, RY, RVX, RVY, 0) < RED_DEAD) {
      RX.fill(0); RY.fill(0); RVX.fill(0); RVY.fill(0);
      redAlive = false;
    }
  }

  // One step of the mass-spring network for one field. Returns the largest
  // displacement or velocity component, which tells when a field has died out.
  function advance(ux0, uy0, vx0, vy0, noise) {
    var i, k, o, j, ux, uy, lx, ly, big = 0;
    for (i = 0; i < n; i++) {
      o = i * 3; ux = ux0[i]; uy = uy0[i]; lx = 0; ly = 0;
      for (k = 0; k < 3; k++) {
        j = NB[o + k];
        if (j < 0) break;
        lx += ux0[j] - ux;
        ly += uy0[j] - uy;
      }
      AX[i] = K * lx - PIN * ux;
      AY[i] = K * ly - PIN * uy;
    }
    for (i = 0; i < n; i++) {
      vx0[i] += AX[i] - DAMP * vx0[i] + noise * (Math.random() - 0.5);
      vy0[i] += AY[i] - DAMP * vy0[i] + noise * (Math.random() - 0.5);
      ux0[i] += vx0[i];
      uy0[i] += vy0[i];
      if (!noise) {
        ux = Math.abs(ux0[i]) + Math.abs(vx0[i]) + Math.abs(uy0[i]) + Math.abs(vy0[i]);
        if (ux > big) big = ux;
      }
    }
    return big;
  }

  // Radial push around (x, y): zero at the centre, largest at sigma. With red
  // set, the push goes into the pointer field.
  function kick(x, y, amp, sigma, red) {
    var vx = red ? RVX : VX, vy = red ? RVY : VY;
    if (red) redAlive = true;
    var r = 3 * sigma, r2 = r * r, inv = 1 / (2 * sigma * sigma);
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
    var i, k, p, q, m2, ux, uy, f, L;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(cache, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    var red = redAlive, r2 = RED_MIN * RED_MIN, rx, ry;
    for (i = 0; i < n; i++) {
      ux = UX[i]; uy = UY[i];
      if (red) {
        rx = RX[i]; ry = RY[i];
        RED[i] = rx * rx + ry * ry > r2 ? 1 : 0;
        ux += rx; uy += ry;
      }
      m2 = ux * ux + uy * uy;
      E[i] = m2;
      if (m2 > UMAX * UMAX) { f = UMAX / Math.sqrt(m2); ux *= f; uy *= f; }
      PX[i] = X[i] + ux;
      PY[i] = Y[i] + uy;
    }

    var lines = [new Path2D(), new Path2D(), new Path2D(), new Path2D(), new Path2D()];
    var rlines = red ? [null, new Path2D(), new Path2D(), new Path2D(), new Path2D()] : null;
    var anyRed = false, path;
    for (k = 0; k < nBonds; k++) {
      p = BA[k]; q = BB[k];
      L = level(Math.sqrt(E[p] > E[q] ? E[p] : E[q]));
      path = lines[L];
      if (red && L > 0 && (RED[p] || RED[q])) { path = rlines[L]; anyRed = true; }
      path.moveTo(PX[p], PY[p]);
      path.lineTo(PX[q], PY[q]);
    }
    var dots = [null, null, new Path2D(), new Path2D(), new Path2D()];
    var rdots = red ? [null, null, new Path2D(), new Path2D(), new Path2D()] : null;
    var any = false;
    for (i = 0; i < n; i++) {
      L = level(Math.sqrt(E[i]));
      if (L >= 2) {
        (red && RED[i] ? rdots : dots)[L].rect(PX[i] - 0.9, PY[i] - 0.9, 1.8, 1.8);
        any = true;
      }
    }

    for (L = 0; L < 5; L++) {
      ctx.lineWidth = L < 2 ? 0.75 : 1;
      ctx.strokeStyle = STROKE[L];
      ctx.stroke(lines[L]);
    }
    if (any) {
      for (L = 2; L < 5; L++) {
        ctx.fillStyle = FILL[L];
        ctx.fill(dots[L]);
      }
    }
    if (anyRed) {
      // Additive, like light on a dark surface: a wide faint halo, then the core.
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineWidth = 3.5;
      for (L = 3; L < 5; L++) {
        ctx.strokeStyle = RED_HALO[L];
        ctx.stroke(rlines[L]);
      }
      ctx.lineWidth = 1;
      for (L = 1; L < 5; L++) {
        ctx.strokeStyle = RED_STROKE[L];
        ctx.stroke(rlines[L]);
      }
      for (L = 2; L < 5; L++) {
        ctx.fillStyle = RED_FILL[L];
        ctx.fill(rdots[L]);
      }
      ctx.globalCompositeOperation = 'source-over';
    }
  }

  function rand(a) { return a[0] + a[1] * Math.random(); }

  // Start an ambient pulse when one is due, unless the pointer was used in
  // the last AMBIENT_PAUSE ms. Points stay away from the viewport edges.
  function ambient(now) {
    if (ambientPair && now >= ambientPair[2]) {
      kick(ambientPair[0], ambientPair[1], AMBIENT_AMP * (0.7 + 0.3 * Math.random()), AMBIENT_SIGMA * bond);
      ambientPair = null;
      lastAmbient = now;
    }
    if (now < ambientAt) return;
    if (now - lastInput < AMBIENT_PAUSE) {
      ambientAt = lastInput + AMBIENT_PAUSE + 1000 * Math.random();
      return;
    }
    var x = W * (0.08 + 0.84 * Math.random()), y = H * (0.08 + 0.84 * Math.random());
    kick(x, y, AMBIENT_AMP * (0.8 + 0.4 * Math.random()), AMBIENT_SIGMA * bond);
    lastAmbient = now;
    if (Math.random() < AMBIENT_PAIR) {
      var a = 2 * Math.PI * Math.random(), r = bond * (4 + 3 * Math.random());
      ambientPair = [x + r * Math.cos(a), y + r * Math.sin(a), now + 250 + 450 * Math.random()];
    }
    ambientAt = now + rand(AMBIENT_EVERY);
  }

  // Minimum time between frames: every refresh for 3 s after pointer input,
  // 30 fps while an ambient pulse is alive, then 24 fps, and 12 fps once the
  // pointer has been idle for 10 s and no pulse is alive.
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
    var input = ptr.moved || ptr.pulse;
    if (!input && now - lastDraw < minFrame) {
      schedule(minFrame - (now - lastDraw));
      return;
    }

    ambient(now);

    if (ptr.pulse) {
      kick(ptr.pulse[0], ptr.pulse[1], CLICK_AMP, 2.2 * bond, true);
      ptr.pulse = null;
      lastKick = now;
    }
    if (ptr.moved) {
      var d = Math.hypot(ptr.x - ptr.lx, ptr.y - ptr.ly);
      if (d > 0.5) {
        kick(ptr.x, ptr.y, Math.min(d, 50) * MOVE_GAIN, 1.5 * bond, true);
        lastKick = now;
      }
      ptr.lx = ptr.x; ptr.ly = ptr.y; ptr.moved = false;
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
      ambientPair = null;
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
    ambientPair = null;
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
    ptr.x = p[0]; ptr.y = p[1]; ptr.moved = true;
    wake();
  }, { passive: true });

  window.addEventListener('pointerdown', function (e) {
    if (!running) return;
    input();
    var p = local(e);
    if (p) { ptr.pulse = p; wake(); }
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
        UX.fill(0); UY.fill(0); VX.fill(0); VY.fill(0);
        RX.fill(0); RY.fill(0); RVX.fill(0); RVY.fill(0);
        redAlive = false;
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
