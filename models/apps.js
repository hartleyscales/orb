/* models/apps.js — apps, games and machines, for the cold open's sea of things Orb can build.
 *
 * Five floating app windows with live content (chart, map, music, messages, code), a chess game
 * mid-play, a race track diorama, a platformer level, a rocket, a drone swarm, a globe with flight
 * arcs, a rising 3D bar chart and an architectural pavilion.
 * Registers onto window.ORB.models. Units are metres, +y up, windows face +z.
 * See docs/MODELS-apps.md for every function, its options, size and animation hook.
 *
 * Contract for every model here:
 *   - returns a THREE.Group whose origin is the centre of its bounding box (0.3–1.2 m across)
 *   - nothing is built at load; ORB.mats / ORB.util are read at call time (local fallbacks otherwise)
 *   - geometries and static UI canvases are CACHED and shared between instances (never dispose them);
 *     userData.dispose() frees only that instance's own materials, textures and geometries
 *   - living models expose userData.update(t): t = seconds since the model appeared. It is a pure
 *     function of t (no internal clock), so scrubbing, fast-forward and loops are all safe.
 */
(function () {
  'use strict';

  var ORB = (window.ORB = window.ORB || {});
  ORB.models = ORB.models || {};
  var MODELS = ORB.models;

  var PI = Math.PI, TAU = PI * 2;
  function T() { return window.THREE; }
  function UT() { return (window.ORB && window.ORB.util) || null; }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, k) { return a + (b - a) * k; }
  function sat(k) { return clamp(k, 0, 1); }
  function ease(k) { k = sat(k); var i = 1 - k; return 1 - i * i * i; }
  function easeInOut(k) { k = sat(k); return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; }
  function smooth(a, b, x) { var k = sat((x - a) / (b - a)); return k * k * (3 - 2 * k); }
  function fract(x) { return x - Math.floor(x); }
  function hash(n) { var s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); }
  function noise1(x) { var i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return lerp(hash(i), hash(i + 1), u) * 2 - 1; }
  function rng(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s = (s + 0x6d2b79f5) | 0;
      var t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function lin(hex) { return new (T().Color)(hex).convertSRGBToLinear(); }

  // =============================================================================================
  // palette, fonts
  // =============================================================================================
  var C = {
    win: '#1c1c1e', win2: '#232326', card: '#2c2c2e', field: '#323236', line: 'rgba(255,255,255,0.08)',
    t1: '#f5f5f7', t2: '#a1a1a6', t3: '#6e6e73', t4: '#48484a',
    blue: '#7cc4ff', blueDeep: '#2c5f8a', clay: '#ebe7e1', black: '#0b0b0c'
  };
  var FONT = 'system-ui, -apple-system, "SF Pro Text", "Inter", "Helvetica Neue", Arial, sans-serif';
  var MONO = '"SF Mono", Menlo, Monaco, ui-monospace, monospace';

  // =============================================================================================
  // materials (new per model instance; ORB.mats when present)
  // =============================================================================================
  var FALL = {
    clay: function () { return new (T().MeshStandardMaterial)({ color: lin('#ebe7e1'), roughness: 0.8, metalness: 0, envMapIntensity: 0.32 }); },
    dark: function () { return new (T().MeshStandardMaterial)({ color: lin('#1c1c1e'), roughness: 0.5, metalness: 0, envMapIntensity: 0.9 }); },
    metal: function () { return new (T().MeshStandardMaterial)({ color: lin('#a1a1a6'), roughness: 0.35, metalness: 0.8, envMapIntensity: 1.0 }); }
  };
  function mat(name) {
    var O = window.ORB;
    if (O && O.mats && typeof O.mats[name] === 'function') return O.mats[name]();
    return FALL[name]();
  }
  function std(hex, rough, metal, extra) {
    var p = { color: lin(hex), roughness: rough == null ? 0.6 : rough, metalness: metal || 0 };
    if (extra) for (var k in extra) p[k] = extra[k];
    return new (T().MeshStandardMaterial)(p);
  }
  function unlit(hex, extra) {
    var p = { color: lin(hex) };
    if (extra) for (var k in extra) p[k] = extra[k];
    var m = new (T().MeshBasicMaterial)(p);
    m.toneMapped = false;
    return m;
  }
  // Emissive UI face that still catches a soft sheen (same recipe as models/interface.js).
  function screenMat(tex, o) {
    o = o || {};
    var m = new (T().MeshStandardMaterial)({
      color: 0x000000, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: o.brightness == null ? 1 : o.brightness,
      roughness: o.gloss == null ? 0.32 : o.gloss, metalness: 0, envMapIntensity: o.reflect == null ? 0.3 : o.reflect
    });
    m.toneMapped = false;
    return m;
  }

  // per-instance bookkeeping: everything registered here is freed by userData.dispose()
  function owner() {
    var list = [];
    return {
      own: function (x) { if (x) list.push(x); return x; },
      dispose: function (root) {
        return function () {
          list.forEach(function (x) { if (x && x.dispose) x.dispose(); });
          list.length = 0;
          if (root && root.parent) root.parent.remove(root);
        };
      }
    };
  }

  // =============================================================================================
  // geometry helpers (shared cache)
  // =============================================================================================
  var GEO = {};
  function cached(key, make) {
    var g = GEO[key];
    if (!g) { g = GEO[key] = make(); g.userData = g.userData || {}; g.userData.shared = true; }
    return g;
  }
  function rbox(w, h, d, r, seg) {
    var U = UT();
    if (U && U.roundedBox) return U.roundedBox(w, h, d, r, seg == null ? 3 : seg);
    return new (T().BoxGeometry)(w, h, d);
  }
  function crease(g, deg) {
    var U = UT();
    if (U && U.creaseNormals) return U.creaseNormals(g, deg == null ? 35 : deg);
    g.computeVertexNormals(); return g;
  }
  function lathe(pts, seg, deg) {
    var THREE = T();
    var g = new THREE.LatheGeometry(pts.map(function (p) { return new THREE.Vector2(Math.max(0, p[0]), p[1]); }), seg || 32);
    return crease(g, deg == null ? 38 : deg);
  }
  function arc(cx, cy, r, a0, a1, n) {
    var out = [];
    for (var i = 0; i <= n; i++) { var a = lerp(a0, a1, i / n); out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
    return out;
  }
  // merge geometries (position/normal/uv[/color]) into one indexed geometry
  function merge(list) {
    var THREE = T(), P = [], N = [], UV = [], I = [], off = 0;
    list.forEach(function (g) {
      var pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv;
      if (!nor) { g.computeVertexNormals(); nor = g.attributes.normal; }
      for (var i = 0; i < pos.count; i++) {
        P.push(pos.getX(i), pos.getY(i), pos.getZ(i));
        N.push(nor.getX(i), nor.getY(i), nor.getZ(i));
        if (uv) UV.push(uv.getX(i), uv.getY(i)); else UV.push(0, 0);
      }
      if (g.index) for (var k = 0; k < g.index.count; k++) I.push(g.index.getX(k) + off);
      else for (var j = 0; j < pos.count; j++) I.push(j + off);
      off += pos.count;
    });
    var out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    out.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    out.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
    out.setIndex(off > 65535 ? new THREE.Uint32BufferAttribute(I, 1) : new THREE.Uint16BufferAttribute(I, 1));
    out.computeBoundingSphere();
    return out;
  }
  function moved(g, x, y, z, rx, ry, rz, sx, sy, sz) {
    var THREE = T(), m = new THREE.Matrix4();
    m.compose(new THREE.Vector3(x || 0, y || 0, z || 0), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx || 0, ry || 0, rz || 0)),
      new THREE.Vector3(sx == null ? 1 : sx, sy == null ? (sx == null ? 1 : sx) : sy, sz == null ? (sx == null ? 1 : sx) : sz));
    var c = g.clone(); c.applyMatrix4(m); return c;
  }
  // flat rounded slab lying in the xz plane (top face up), centred
  function plate(w, d, h, r, bevel) {
    var U = UT(), THREE = T(), g;
    if (U && U.roundedSlab) g = U.roundedSlab(w, d, h, r, bevel == null ? Math.min(h * 0.35, 0.004) : bevel, 10);
    else g = new THREE.BoxGeometry(w, d, h);
    g = g.clone(); g.rotateX(-PI / 2);
    return g;
  }
  // a quad in the xy plane with explicit corners and uv rect (u0,v0)-(u1,v1)
  function setQuad(pos, uv, q, x0, y0, x1, y1, z, u0, v0, u1, v1) {
    var o = q * 12;
    pos[o] = x0; pos[o + 1] = y0; pos[o + 2] = z;
    pos[o + 3] = x1; pos[o + 4] = y0; pos[o + 5] = z;
    pos[o + 6] = x1; pos[o + 7] = y1; pos[o + 8] = z;
    pos[o + 9] = x0; pos[o + 10] = y1; pos[o + 11] = z;
    if (uv) { var p = q * 8; uv[p] = u0; uv[p + 1] = v0; uv[p + 2] = u1; uv[p + 3] = v0; uv[p + 4] = u1; uv[p + 5] = v1; uv[p + 6] = u0; uv[p + 7] = v1; }
  }
  function quadBuffer(n, withUV) {
    var THREE = T(), g = new THREE.BufferGeometry(), idx = [];
    for (var q = 0; q < n; q++) { var b = q * 4; idx.push(b, b + 1, b + 2, b, b + 2, b + 3); }
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 12), 3).setUsage(THREE.DynamicDrawUsage));
    if (withUV) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 8), 2).setUsage(THREE.DynamicDrawUsage));
    var nor = new Float32Array(n * 12); for (var i = 0; i < n * 4; i++) nor[i * 3 + 2] = 1;
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setIndex(idx);
    return g;
  }

  // centre the content on the origin: returns outer group with inner offset (bbox taken now)
  function centred(inner, name, exclude) {
    var THREE = T(), g = new THREE.Group();
    g.name = name;
    var hidden = [];
    (exclude || []).forEach(function (o) { if (o.visible) { o.visible = false; hidden.push(o); } });
    inner.updateMatrixWorld(true);
    var box = new THREE.Box3();
    inner.traverse(function (o) {
      if (!o.visible || !o.geometry || (!o.isMesh)) return;
      var hiddenParent = false; for (var p = o; p; p = p.parent) if (!p.visible) { hiddenParent = true; break; }
      if (hiddenParent) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      if (o.isInstancedMesh) {
        var m = new THREE.Matrix4(), bb = new THREE.Box3();
        for (var i = 0; i < o.count; i++) { o.getMatrixAt(i, m); bb.copy(o.geometry.boundingBox).applyMatrix4(m).applyMatrix4(o.matrixWorld); box.union(bb); }
      } else box.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld));
    });
    hidden.forEach(function (o) { o.visible = true; });
    var c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
    inner.position.sub(c);
    g.add(inner);
    g.userData.size = [s.x, s.y, s.z];
    return g;
  }
  function shadowsOn(root, cast, receive) {
    root.traverse(function (o) { if (o.isMesh) { o.castShadow = cast !== false; o.receiveShadow = receive !== false; } });
  }

  // =============================================================================================
  // canvas helpers
  // =============================================================================================
  function newCanvas(w, h, scale) {
    var c = document.createElement('canvas');
    c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    var x = c.getContext('2d');
    x.setTransform(scale, 0, 0, scale, 0, 0);
    x.textBaseline = 'middle';
    return { canvas: c, ctx: x };
  }
  function canvasTex(canvas) {
    var THREE = T(), t = new THREE.CanvasTexture(canvas);
    t.encoding = THREE.sRGBEncoding;
    try { t.anisotropy = window.ORB && ORB.renderer ? Math.min(8, ORB.renderer.capabilities.getMaxAnisotropy()) : 4; } catch (e) { t.anisotropy = 4; }
    t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true;
    t.needsUpdate = true;
    return t;
  }
  var TEX = {};
  function cachedTex(key, w, h, scale, paint) {
    var e = TEX[key];
    if (e) return e;
    var c = newCanvas(w, h, scale);
    paint(c.ctx, w, h);
    e = TEX[key] = { texture: canvasTex(c.canvas), canvas: c.canvas, w: w, h: h };
    e.texture.userData = { shared: true };
    return e;
  }
  function rr(x, X, Y, W, H, R) {
    R = Math.min(R, W / 2, H / 2);
    x.beginPath(); x.moveTo(X + R, Y); x.arcTo(X + W, Y, X + W, Y + H, R); x.arcTo(X + W, Y + H, X, Y + H, R);
    x.arcTo(X, Y + H, X, Y, R); x.arcTo(X, Y, X + W, Y, R); x.closePath();
  }
  function fillRR(x, X, Y, W, H, R, c) { rr(x, X, Y, W, H, R); x.fillStyle = c; x.fill(); }
  function txt(x, s, X, Y, font, color, align) { x.font = font; x.fillStyle = color; x.textAlign = align || 'left'; x.fillText(s, X, Y); }
  function circle(x, X, Y, R, c) { x.beginPath(); x.arc(X, Y, R, 0, TAU); x.fillStyle = c; x.fill(); }
  // the dark window ground: a hint of light at the top, like glass catching a ceiling
  function windowGround(x, W, H) {
    var g = x.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#242427'); g.addColorStop(0.35, '#1d1d1f'); g.addColorStop(1, '#1a1a1c');
    x.fillStyle = g; x.fillRect(0, 0, W, H);
  }

  // =============================================================================================
  // the floating window (visionOS-like): rounded slab, UI face, grabber bar underneath
  // =============================================================================================
  function appWindow(B, o) {
    var THREE = T();
    var ui = cachedTex(o.key, o.wpx, o.hpx, 2, o.paint);
    var s = o.width / o.wpx, W = o.width, H = o.hpx * s;
    var D = Math.max(0.005, W * 0.008), r = (o.radius || 26) * s;
    var I = MODELS._interface;
    var front = B.own(screenMat(ui.texture, o));
    var edge = B.own(std('#3a3a3d', 0.42, 0, { envMapIntensity: 0.6 }));
    var back = B.own(std('#161618', 0.6, 0));
    var g = new THREE.Group();
    var body;
    if (I && I.slab && I.roundedRectPts) {
      var geo = cached('win|' + W.toFixed(4) + '|' + H.toFixed(4), function () { return I.slab(I.roundedRectPts(W, H, r, 10), D, Math.min(D * 0.45, W * 0.0022), { edgeSeg: 4 }); });
      body = new THREE.Mesh(geo, [front, back, edge]);
    } else {
      var shape = UT() && UT().roundedRectShape ? UT().roundedRectShape(W, H, r) : null;
      var sg = cached('winf|' + W.toFixed(4) + '|' + H.toFixed(4), function () {
        var f = shape ? new THREE.ShapeGeometry(shape, 12) : new THREE.PlaneGeometry(W, H);
        var p = f.attributes.position, uv = f.attributes.uv;
        for (var i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / W + 0.5, p.getY(i) / H + 0.5);
        return f;
      });
      body = new THREE.Mesh(cached('winb|' + W.toFixed(4) + '|' + H.toFixed(4), function () { return rbox(W, H, D, Math.min(r, D / 2), 3); }), back);
      var face = new THREE.Mesh(sg, front); face.position.z = D / 2 + 0.0002; body.add(face);
    }
    body.name = 'window'; body.castShadow = true; body.receiveShadow = false;
    g.add(body);
    if (o.grabber !== false) {
      var gw = Math.min(0.11, W * 0.16), gh = 0.0085;
      var grab = new THREE.Mesh(cached('grab|' + gw.toFixed(4), function () { return rbox(gw, gh, 0.004, gh / 2 - 0.0002, 4); }), B.own(std('#8e8e93', 0.4, 0, { envMapIntensity: 0.6 })));
      grab.position.set(0, -H / 2 - 0.022, 0.004); grab.name = 'grabber'; grab.castShadow = true;
      g.add(grab);
    }
    var zf = D / 2;
    return {
      group: g, body: body, s: s, W: W, H: H, D: D, zf: zf, front: front,
      x: function (px) { return -W / 2 + px * s; },
      y: function (py) { return H / 2 - py * s; },
      z: function (layer) { return zf + 0.0005 + 0.00045 * (layer || 0); }
    };
  }
  // an unlit overlay mesh on a window face
  function overlay(geo, material, order) {
    var m = new (T().Mesh)(geo, material);
    m.renderOrder = 2 + (order || 0); m.castShadow = false; m.receiveShadow = false;
    m.raycast = function () {};
    return m;
  }
  function overlayMat(hex, extra) {
    var p = { transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 };
    if (extra) for (var k in extra) p[k] = extra[k];
    return unlit(hex, p);
  }
  function quadGeo() { return cached('quad', function () { return new (T().PlaneGeometry)(1, 1); }); }
  function discGeo() { return cached('disc', function () { return new (T().CircleGeometry)(1, 40); }); }
  function ringGeo() { return cached('ring', function () { return new (T().RingGeometry)(0.82, 1, 48); }); }

  // a polyline ribbon in a window's px space, written into a dynamic geometry
  function ribbon(n) {
    var THREE = T(), g = new THREE.BufferGeometry(), idx = [];
    for (var i = 0; i < n - 1; i++) { var a = i * 2; idx.push(a, a + 1, a + 3, a, a + 3, a + 2); }
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 6), 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 4), 2));
    g.setIndex(idx);
    return g;
  }
  // writes a ribbon of half-width hw through pts [[x,y]...] (already in metres) at depth z
  function writeRibbon(g, pts, hw, z, count) {
    var p = g.attributes.position.array, n = count == null ? pts.length : count;
    for (var i = 0; i < n; i++) {
      var a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
      var tx = b[0] - a[0], ty = b[1] - a[1], l = Math.hypot(tx, ty) || 1;
      var nx = -ty / l, ny = tx / l;
      // miter: lengthen at bends (bounded)
      var m = 1;
      if (i > 0 && i < n - 1) {
        var ax = pts[i][0] - a[0], ay = pts[i][1] - a[1], al = Math.hypot(ax, ay) || 1;
        var c = (ax / al) * (tx / l) + (ay / al) * (ty / l);
        m = 1 / Math.max(0.6, Math.sqrt((1 + c) / 2));
      }
      var o = i * 6;
      p[o] = pts[i][0] + nx * hw * m; p[o + 1] = pts[i][1] + ny * hw * m; p[o + 2] = z;
      p[o + 3] = pts[i][0] - nx * hw * m; p[o + 4] = pts[i][1] - ny * hw * m; p[o + 5] = z;
    }
    g.attributes.position.needsUpdate = true;
    g.setDrawRange(0, Math.max(0, n - 1) * 6);
  }

  // =============================================================================================
  // 1. CHART APP: a revenue line that keeps arriving
  // =============================================================================================
  var CH = { W: 800, H: 520, x0: 40, x1: 712, y0: 200, y1: 448, vMin: 3.6, vMax: 5.4, N: 96 };
  function chartValue(x) {
    return 4.42 + 0.34 * Math.sin(x * 0.083) + 0.16 * Math.sin(x * 0.21 + 1.3) + 0.1 * noise1(x * 0.45) + 0.03 * noise1(x * 1.7 + 7);
  }
  function paintChart(x, W, H) {
    windowGround(x, W, H);
    // header
    txt(x, 'Revenue', 40, 46, '600 17px ' + FONT, C.t2);
    // segmented control
    var segs = ['1D', '1W', '1M', '1Y'], sx = W - 40 - 4 * 52;
    fillRR(x, sx - 4, 30, 4 * 52 + 8, 34, 17, C.card);
    fillRR(x, sx + 2 * 52, 34, 52, 26, 13, '#4a4a4e');
    segs.forEach(function (s, i) { txt(x, s, sx + i * 52 + 26, 47.5, (i === 2 ? '600 ' : '500 ') + '13px ' + FONT, i === 2 ? C.t1 : C.t2, 'center'); });
    // grid + axis labels
    var levels = [5.2, 4.8, 4.4, 4.0, 3.6];
    levels.forEach(function (v) {
      var y = CH.y1 - (v - CH.vMin) / (CH.vMax - CH.vMin) * (CH.y1 - CH.y0);
      x.fillStyle = C.line; x.fillRect(CH.x0, Math.round(y) + 0.5, CH.x1 - CH.x0, 1);
      txt(x, '$' + v.toFixed(1) + 'M', W - 40, y, '500 12px ' + FONT, C.t3, 'right');
    });
    ['Oct 7', 'Oct 14', 'Oct 21', 'Oct 28', 'Nov 4'].forEach(function (s, i) {
      txt(x, s, CH.x0 + 4 + i * (CH.x1 - CH.x0 - 40) / 4, CH.y1 + 30, '500 12px ' + FONT, C.t3, i === 0 ? 'left' : 'center');
    });
    // live chip beside the title
    fillRR(x, 120, 34, 58, 24, 12, 'rgba(124,196,255,0.14)');
    circle(x, 134, 46, 3.5, C.blue); txt(x, 'Live', 143, 46.5, '600 12px ' + FONT, C.blue);
  }
  var _fillTex = null;
  function fillGradient() {
    if (_fillTex) return _fillTex;
    var c = newCanvas(4, 256, 1), x = c.ctx, g = x.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, 'rgba(124,196,255,0.30)'); g.addColorStop(0.55, 'rgba(124,196,255,0.08)'); g.addColorStop(1, 'rgba(124,196,255,0)');
    x.fillStyle = g; x.fillRect(0, 0, 4, 256);
    _fillTex = canvasTex(c.canvas); _fillTex.userData = { shared: true };
    return _fillTex;
  }
  MODELS.chartApp = function (opts) {
    var THREE = T(), o = opts || {}, B = owner();
    var win = appWindow(B, { key: 'app|chart', wpx: CH.W, hpx: CH.H, width: o.width || 0.72, paint: paintChart, radius: 28 });
    var g = win.group, N = CH.N;
    // live value readout (small canvas, redrawn only when the number changes)
    var val = newCanvas(380, 96, 2), valTex = B.own(canvasTex(val.canvas));
    var valMesh = overlay(quadGeo(), B.own(overlayMat('#ffffff', { map: valTex })), 1);
    valMesh.scale.set(380 * win.s, 96 * win.s, 1); valMesh.position.set(win.x(30 + 190), win.y(64 + 48), win.z(1));
    g.add(valMesh);
    var lastStr = '';
    function drawValue(v, d) {
      var s = '$' + v.toFixed(2) + 'M';
      var ds = (d >= 0 ? '+' : '−') + Math.abs(d * 100).toFixed(1) + '% this month';
      if (s + ds === lastStr) return;
      lastStr = s + ds;
      var x = val.ctx; x.clearRect(0, 0, 380, 96);
      txt(x, s, 10, 30, '700 46px ' + FONT, C.t1);
      txt(x, ds, 12, 76, '600 15px ' + FONT, d >= 0 ? C.blue : C.t2);
      valTex.needsUpdate = true;
    }
    // fill under the line, then the line, then the live dot
    var fillG = B.own(ribbon(N)), lineG = B.own(ribbon(N));
    var fill = overlay(fillG, B.own(overlayMat('#ffffff', { map: fillGradient() })), 0);
    var line = overlay(lineG, B.own(overlayMat(C.blue)), 1);
    var halo = overlay(discGeo(), B.own(overlayMat('#1d1d1f')), 2), dot = overlay(discGeo(), B.own(overlayMat(C.blue)), 3);
    var pulse = overlay(ringGeo(), B.own(overlayMat(C.blue, { opacity: 0.6 })), 2);
    halo.scale.setScalar(9 * win.s); dot.scale.setScalar(5.5 * win.s);
    g.add(fill, line, pulse, halo, dot);
    var pts = []; for (var i = 0; i < N; i++) pts.push([0, 0]);
    var fp = fillG.attributes.position.array, fuv = fillG.attributes.uv.array;
    function ypx(v) { return CH.y1 - (v - CH.vMin) / (CH.vMax - CH.vMin) * (CH.y1 - CH.y0); }
    var zf = win.z(0), zl = win.z(1), top = win.y(CH.y0), bot = win.y(CH.y1);
    function update(t) {
      t = Math.max(0, t || 0);
      var rate = 1.6, scroll = t * rate, base = Math.floor(scroll), fr = scroll - base;
      var reveal = ease(t / 1.8), shown = Math.max(2, Math.ceil(N * reveal));
      for (var i = 0; i < N; i++) {
        var xi = base + i + fr - N;           // series coordinate, scrolls left
        var px = CH.x0 + i / (N - 1) * (CH.x1 - CH.x0 - 18);
        pts[i][0] = win.x(px); pts[i][1] = win.y(ypx(chartValue(xi)));
        var o = i * 6;
        fp[o] = pts[i][0]; fp[o + 1] = pts[i][1]; fp[o + 2] = zf;
        fp[o + 3] = pts[i][0]; fp[o + 4] = bot; fp[o + 5] = zf;
        // uv.v: 1 at the chart's top, 0 at its baseline (the gradient is bright at its top)
        fuv[i * 4] = 0.5; fuv[i * 4 + 1] = clamp((pts[i][1] - bot) / (top - bot), 0, 1); fuv[i * 4 + 2] = 0.5; fuv[i * 4 + 3] = 0;
      }
      fillG.attributes.position.needsUpdate = true; fillG.attributes.uv.needsUpdate = true;
      fillG.setDrawRange(0, (shown - 1) * 6);
      writeRibbon(lineG, pts, 1.6 * win.s, zl, shown);
      var tip = pts[shown - 1];
      dot.position.set(tip[0], tip[1], win.z(3)); halo.position.set(tip[0], tip[1], win.z(2));
      var ph = fract(t / 1.6);
      pulse.position.set(tip[0], tip[1], win.z(2)); pulse.scale.setScalar((7 + 16 * ease(ph)) * win.s);
      pulse.material.opacity = 0.55 * (1 - ph) * (t > 1.8 ? 1 : 0);
      var vNow = chartValue(base + fr - 1), v0 = chartValue(base + fr - N);
      drawValue(vNow, (vNow - v0) / v0);
    }
    update(o.t || 0);
    g.name = 'chartApp';
    g.userData = { update: update, size: [win.W, win.H + 0.03, win.D], kind: 'chartApp', dispose: B.dispose(g) };
    return g;
  };

  // =============================================================================================
  // 2. MAP APP: a city, a route drawing itself, a puck travelling it, a pin standing out of glass
  // =============================================================================================
  var MP = { W: 760, H: 540 };
  var ROUTE = [[234, 380], [438, 380], [438, 260], [642, 260], [642, 150]];
  function paintMap(x, W, H) {
    x.fillStyle = '#1a1a1c'; x.fillRect(0, 0, W, H);
    // blocks (land between streets)
    var xs = [], ys = [], i, j;
    for (i = 0; i < 12; i++) xs.push(30 + i * 68);
    for (j = 0; j < 10; j++) ys.push(20 + j * 60);
    x.fillStyle = '#212123';
    for (i = 0; i < xs.length - 1; i++) for (j = 0; j < ys.length - 1; j++) {
      var bw = xs[i + 1] - xs[i] - 10, bh = ys[j + 1] - ys[j] - 10;
      rr(x, xs[i] + 5, ys[j] + 5, bw, bh, 5); x.fill();
    }
    // park
    fillRR(x, 103, 145, 126, 110, 7, '#1f2622');
    x.fillStyle = 'rgba(255,255,255,0.05)'; for (i = 0; i < 9; i++) { circle(x, 120 + (i % 3) * 44 + (j = (i * 37) % 11), 165 + Math.floor(i / 3) * 34, 8, 'rgba(160,190,170,0.07)'); }
    // minor streets
    x.strokeStyle = '#2c2c30'; x.lineWidth = 6; x.lineCap = 'round';
    xs.forEach(function (v) { x.beginPath(); x.moveTo(v, 0); x.lineTo(v, H); x.stroke(); });
    ys.forEach(function (v) { x.beginPath(); x.moveTo(0, v); x.lineTo(W, v); x.stroke(); });
    // avenues
    x.strokeStyle = '#3a3a3f'; x.lineWidth = 11;
    [[302, 0, 302, H], [0, 260, W, 260]].forEach(function (s) { x.beginPath(); x.moveTo(s[0], s[1]); x.lineTo(s[2], s[3]); x.stroke(); });
    // the diagonal boulevard
    x.strokeStyle = '#34343a'; x.lineWidth = 9;
    x.beginPath(); x.moveTo(0, 540); x.lineTo(760, 90); x.stroke();
    // the bay
    x.fillStyle = '#0f1b26';
    x.beginPath(); x.moveTo(520, -2); x.bezierCurveTo(560, 60, 640, 40, 690, 70); x.bezierCurveTo(720, 86, 740, 112, 762, 116); x.lineTo(762, -2); x.closePath(); x.fill();
    x.strokeStyle = 'rgba(124,196,255,0.10)'; x.lineWidth = 1.5;
    x.beginPath(); x.moveTo(520, -2); x.bezierCurveTo(560, 60, 640, 40, 690, 70); x.bezierCurveTo(720, 86, 740, 112, 762, 116); x.stroke();
    // a bridge over the bay
    x.strokeStyle = '#3a3a3f'; x.lineWidth = 8; x.beginPath(); x.moveTo(574, 20); x.lineTo(640, -4); x.stroke();
    // labels
    function label(s, X, Y, rot, c, f) { x.save(); x.translate(X, Y); x.rotate(rot || 0); txt(x, s, 0, 0, f || '500 11px ' + FONT, c || C.t3, 'center'); x.restore(); }
    label('MARKET ST', 160, 253, 0, '#7a7a80', '600 10px ' + FONT);
    label('3RD AVE', 309, 470, -PI / 2, '#7a7a80', '600 10px ' + FONT);
    label('Union Park', 166, 200, 0, '#6f8a78', '500 12px ' + FONT);
    label('Mission Bay', 628, 26, 0, '#4a7fa8', 'italic 500 12px ' + FONT);
    label('Harbor Blvd', 520, 198, -0.565, '#6a6a70', '500 10px ' + FONT);
    // search pill
    fillRR(x, 20, 20, 236, 40, 20, 'rgba(36,36,39,0.96)');
    x.strokeStyle = C.t2; x.lineWidth = 2; x.beginPath(); x.arc(42, 39, 6, 0, TAU); x.stroke();
    x.beginPath(); x.moveTo(46.5, 43.5); x.lineTo(51, 48); x.stroke();
    txt(x, 'Search Maps', 60, 40.5, '500 15px ' + FONT, C.t2);
    // map controls
    fillRR(x, W - 60, 20, 40, 84, 12, 'rgba(36,36,39,0.96)');
    x.fillStyle = C.blue; x.beginPath(); x.moveTo(W - 40, 31); x.lineTo(W - 33, 49); x.lineTo(W - 40, 45); x.lineTo(W - 47, 49); x.closePath(); x.fill();
    x.fillStyle = C.line; x.fillRect(W - 54, 62, 28, 1);
    txt(x, '3D', W - 40, 83, '600 13px ' + FONT, C.t1, 'center');
    // route card
    fillRR(x, 20, H - 124, 312, 104, 20, 'rgba(36,36,39,0.97)');
    txt(x, '12 min', 40, H - 92, '700 26px ' + FONT, C.t1);
    txt(x, '3.4 km · Fastest route', 40, H - 60, '500 14px ' + FONT, C.t2);
    fillRR(x, 236, H - 100, 76, 40, 20, C.blue);
    txt(x, 'Go', 274, H - 79.5, '700 16px ' + FONT, '#0b1620', 'center');
  }
  function filletPath(pts, r, step) {
    // polyline with rounded corners, sampled every `step` px
    var out = [];
    function push(p) { var l = out[out.length - 1]; if (!l || Math.hypot(l[0] - p[0], l[1] - p[1]) > 1e-6) out.push(p); }
    function line(a, b) { var d = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(d / step)); for (var i = 0; i <= n; i++) push([lerp(a[0], b[0], i / n), lerp(a[1], b[1], i / n)]); }
    var cur = pts[0];
    for (var i = 1; i < pts.length; i++) {
      var p = pts[i];
      if (i < pts.length - 1) {
        var q = pts[i + 1];
        var d1 = [p[0] - cur[0], p[1] - cur[1]], l1 = Math.hypot(d1[0], d1[1]);
        var d2 = [q[0] - p[0], q[1] - p[1]], l2 = Math.hypot(d2[0], d2[1]);
        var rr2 = Math.min(r, l1 / 2, l2 / 2);
        var a = [p[0] - d1[0] / l1 * rr2, p[1] - d1[1] / l1 * rr2], b = [p[0] + d2[0] / l2 * rr2, p[1] + d2[1] / l2 * rr2];
        line(cur, a);
        for (var k = 1; k <= 8; k++) { var u = k / 8, v = 1 - u; push([v * v * a[0] + 2 * v * u * p[0] + u * u * b[0], v * v * a[1] + 2 * v * u * p[1] + u * u * b[1]]); }
        cur = b;
      } else line(cur, p);
    }
    return out;
  }
  MODELS.mapApp = function (opts) {
    var THREE = T(), o = opts || {}, B = owner();
    var win = appWindow(B, { key: 'app|map', wpx: MP.W, hpx: MP.H, width: o.width || 0.7, paint: paintMap, radius: 30 });
    var g = win.group, s = win.s;
    var path = filletPath(ROUTE, 22, 4), n = path.length, cum = [0];
    for (var i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
    var L = cum[n - 1];
    var P = path.map(function (p) { return [win.x(p[0]), win.y(p[1])]; });
    var casingG = B.own(ribbon(n)), routeG = B.own(ribbon(n));
    var casing = overlay(casingG, B.own(overlayMat('#1b4a73')), 0), route = overlay(routeG, B.own(overlayMat(C.blue)), 1);
    writeRibbon(casingG, P, 7.5 * s, win.z(0)); writeRibbon(routeG, P, 4.5 * s, win.z(1));
    g.add(casing, route);
    // start dot
    var sRing = overlay(discGeo(), B.own(overlayMat('#ffffff')), 2), sDot = overlay(discGeo(), B.own(overlayMat(C.blue)), 3);
    sRing.scale.setScalar(8 * s); sDot.scale.setScalar(5 * s);
    sRing.position.set(P[0][0], P[0][1], win.z(2)); sDot.position.set(P[0][0], P[0][1], win.z(3));
    g.add(sRing, sDot);
    // the puck (you), with a heading wedge
    var puck = new THREE.Group();
    var pShadow = overlay(discGeo(), B.own(overlayMat('#000000', { opacity: 0.35 })), 4); pShadow.scale.setScalar(13 * s);
    var pRing = overlay(discGeo(), B.own(overlayMat('#ffffff')), 5); pRing.scale.setScalar(10 * s);
    var pDot = overlay(discGeo(), B.own(overlayMat('#2f8fe0')), 6); pDot.scale.setScalar(7 * s);
    pShadow.position.z = win.z(4); pRing.position.z = win.z(5); pDot.position.z = win.z(6);
    puck.add(pShadow, pRing, pDot); g.add(puck);
    // destination: a pulse on the glass and a real pin standing out of it
    var end = P[n - 1];
    var pulse = overlay(ringGeo(), B.own(overlayMat(C.blue, { opacity: 0.5 })), 2); pulse.position.set(end[0], end[1], win.z(2));
    var pinBase = overlay(discGeo(), B.own(overlayMat('#000000', { opacity: 0.45 })), 2); pinBase.scale.setScalar(5 * s); pinBase.position.set(end[0], end[1], win.z(2));
    g.add(pulse, pinBase);
    var pin = new THREE.Group();
    var needle = new THREE.Mesh(cached('pinNeedle', function () { var c = new THREE.CylinderGeometry(0.0013, 0.0007, 0.042, 12); c.rotateX(PI / 2); c.translate(0, 0, 0.021); return c; }), B.own(mat('metal')));
    var head = new THREE.Mesh(cached('pinHead', function () { return new THREE.SphereGeometry(0.0115, 40, 24); }), B.own(std(C.blue, 0.3, 0, { envMapIntensity: 0.7 })));
    head.position.z = 0.045; needle.castShadow = head.castShadow = true;
    pin.add(needle, head); pin.position.set(end[0], end[1], win.zf); g.add(pin);
    var tmp = [0, 0];
    function at(f) {
      var d = f * L, lo = 0, hi = n - 1;
      while (lo < hi - 1) { var m = (lo + hi) >> 1; if (cum[m] < d) lo = m; else hi = m; }
      var k = (d - cum[lo]) / Math.max(1e-6, cum[hi] - cum[lo]);
      tmp[0] = lerp(P[lo][0], P[hi][0], k); tmp[1] = lerp(P[lo][1], P[hi][1], k);
      return lo;
    }
    function update(t) {
      t = Math.max(0, t || 0);
      var draw = ease((t - 0.2) / 1.6);
      var idx = at(draw);
      var cnt = draw >= 1 ? n : Math.max(1, idx + 1);
      routeG.setDrawRange(0, (cnt - 1) * 6); casingG.setDrawRange(0, (cnt - 1) * 6);
      // pin drops in toward the glass as the route arrives
      var drop = ease((t - 1.4) / 0.7);
      pin.visible = t > 1.35;
      pin.position.z = win.zf + (1 - drop) * 0.06; pin.scale.setScalar(0.4 + 0.6 * drop);
      pinBase.material.opacity = 0.45 * drop;
      // puck travels the route on a loop (8 s), easing at both ends
      var T0 = 2.2, per = 8;
      var ph = t < T0 ? 0 : ((t - T0) % per) / per;
      var f = easeInOut(sat(ph / 0.85));
      at(f);
      puck.position.set(tmp[0], tmp[1], 0);
      var vis = t < T0 ? ease((t - 1.6) / 0.5) : (t - T0 < per ? 1 : smooth(0, 0.04, ph)) * (1 - smooth(0.9, 0.97, ph));
      puck.scale.setScalar(Math.max(0.001, vis));
      var pp = fract(t / 1.8);
      pulse.scale.setScalar((6 + 22 * ease(pp)) * s); pulse.material.opacity = 0.5 * (1 - pp) * drop;
    }
    update(o.t || 0);
    g.name = 'mapApp';
    g.userData = { update: update, size: [win.W, win.H + 0.03, win.D + 0.045], kind: 'mapApp', dispose: B.dispose(g) };
    return g;
  };

  // =============================================================================================
  // 3. MUSIC APP: album art, a waveform scrubber that plays
  // =============================================================================================
  var MU = { W: 480, H: 700, bars: 58, wx0: 40, wx1: 440, wy: 560 };
  var WAVE = (function () { var a = []; for (var i = 0; i < 58; i++) { var k = i / 57; a.push(0.18 + 0.82 * Math.pow(Math.abs(Math.sin(k * 7.3 + 0.6) * 0.6 + Math.sin(k * 19.1) * 0.25 + noise1(i * 0.9) * 0.35), 0.8)); } return a; })();
  function paintMusic(x, W, H) {
    windowGround(x, W, H);
    // album art: a low sun over striped water
    var ax = 40, ay = 40, as = 400;
    x.save(); rr(x, ax, ay, as, as, 22); x.clip();
    var sky = x.createLinearGradient(0, ay, 0, ay + as); sky.addColorStop(0, '#101317'); sky.addColorStop(0.55, '#1b2836'); sky.addColorStop(1, '#0c0f13');
    x.fillStyle = sky; x.fillRect(ax, ay, as, as);
    circle(x, ax + as * 0.5, ay + as * 0.56, as * 0.24, '#ebe7e1');
    x.fillStyle = '#101418'; x.fillRect(ax, ay + as * 0.6, as, as * 0.4);
    for (var i = 0; i < 9; i++) {
      var yy = ay + as * 0.6 + 8 + i * i * 2.6 + i * 6, ww = as * (0.34 - i * 0.026), hh = 3 + i * 0.7;
      fillRR(x, ax + as / 2 - ww / 2, yy, ww, hh, hh / 2, i < 3 ? 'rgba(235,231,225,0.8)' : 'rgba(124,196,255,' + (0.75 - i * 0.06).toFixed(2) + ')');
    }
    x.restore();
    // title
    txt(x, 'Golden Hour', 40, 478, '700 22px ' + FONT, C.t1);
    txt(x, 'Kites & Static', 40, 506, '500 17px ' + FONT, C.t2);
    // more button
    fillRR(x, W - 76, 474, 36, 36, 18, C.card);
    [-7, 0, 7].forEach(function (d) { circle(x, W - 58 + d, 492, 2, C.t1); });
    // time labels
    txt(x, '1:12', 40, 596, '500 12px ' + FONT, C.t3);
    txt(x, '−2:31', W - 40, 596, '500 12px ' + FONT, C.t3, 'right');
    // transport
    var cy = 650;
    x.fillStyle = C.t1;
    function prev(X, dir) {
      x.beginPath(); x.moveTo(X, cy); x.lineTo(X + 16 * dir, cy - 11); x.lineTo(X + 16 * dir, cy + 11); x.closePath(); x.fill();
      x.beginPath(); x.moveTo(X + 14 * dir, cy); x.lineTo(X + 30 * dir, cy - 11); x.lineTo(X + 30 * dir, cy + 11); x.closePath(); x.fill();
    }
    prev(W / 2 - 112, 1); prev(W / 2 + 112, -1);
    fillRR(x, W / 2 - 12, cy - 17, 8, 34, 2.5, C.t1); fillRR(x, W / 2 + 4, cy - 17, 8, 34, 2.5, C.t1);
  }
  MODELS.musicApp = function (opts) {
    var THREE = T(), o = opts || {}, B = owner();
    var win = appWindow(B, { key: 'app|music', wpx: MU.W, hpx: MU.H, width: o.width || 0.42, paint: paintMusic, radius: 34 });
    var g = win.group, s = win.s, nb = MU.bars;
    var geo = B.own(quadBuffer(nb, false));
    var col = new Float32Array(nb * 12);
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    var bars = overlay(geo, B.own(overlayMat('#ffffff', { vertexColors: true })), 1);
    g.add(bars);
    var pos = geo.attributes.position.array, played = lin(C.t1), rest = lin('#4a4a4f'), z = win.z(1);
    var pitch = (MU.wx1 - MU.wx0) / nb, bw = pitch * 0.56;
    function update(t) {
      t = Math.max(0, t || 0);
      var prog = 0.31 + (t / 60) % 0.69, intro = ease(t / 1.2);
      for (var i = 0; i < nb; i++) {
        var px = MU.wx0 + i * pitch + (pitch - bw) / 2, k = i / nb;
        var near = Math.exp(-Math.pow((k - prog) * 14, 2));
        var live = 1 + 0.35 * near * Math.sin(t * 9 + i * 1.7) + 0.12 * Math.sin(t * 2.3 + i * 0.6) * (k < prog ? 1 : 0.3);
        var h = Math.max(3, 34 * WAVE[i] * live * intro);
        setQuad(pos, null, i, win.x(px), win.y(MU.wy + h / 2), win.x(px + bw), win.y(MU.wy - h / 2), z);
        var c = k < prog ? played : rest;
        for (var v = 0; v < 4; v++) { col[i * 12 + v * 3] = c.r; col[i * 12 + v * 3 + 1] = c.g; col[i * 12 + v * 3 + 2] = c.b; }
      }
      geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true;
    }
    update(o.t || 0);
    g.name = 'musicApp';
    g.userData = { update: update, size: [win.W, win.H + 0.03, win.D], kind: 'musicApp', dispose: B.dispose(g) };
    return g;
  };

  // =============================================================================================
  // 4. MESSAGES APP: a thread that types itself
  // =============================================================================================
  var MS = {
    W: 460, H: 640, top: 100, bottom: 574, maxW: 250,
    msgs: [
      { me: false, text: 'is the game ready for tonight?', at: 0.5 },
      { me: true, text: 'almost. adding a second level', at: 2.1 },
      { me: false, text: 'the one with the floating islands?', at: 4.3 },
      { me: true, text: 'and a whale', at: 5.6 },
      { me: false, text: 'send it when it’s built', at: 7.9 },
      { me: true, text: 'it’s built', at: 9.6 }
    ],
    period: 15
  };
  function paintMessages(x, W, H) {
    windowGround(x, W, H);
    // header: avatar + name
    var g = x.createLinearGradient(0, 14, 0, 58); g.addColorStop(0, '#f1ede8'); g.addColorStop(1, '#cfc9c1');
    x.fillStyle = g; x.beginPath(); x.arc(W / 2, 36, 22, 0, TAU); x.fill();
    txt(x, 'M', W / 2, 37, '600 20px ' + FONT, '#3a3632', 'center');
    txt(x, 'Maya', W / 2, 76, '600 13px ' + FONT, C.t1, 'center');
    x.fillStyle = C.line; x.fillRect(0, 94, W, 1);
    // input
    rr(x, 18, 592, W - 36, 34, 17); x.strokeStyle = 'rgba(255,255,255,0.16)'; x.lineWidth = 1; x.stroke();
    txt(x, 'Message', 34, 609.5, '400 15px ' + FONT, C.t3);
    circle(x, W - 36, 609, 13, C.blue);
    x.strokeStyle = '#0b1620'; x.lineWidth = 2.2; x.lineCap = 'round';
    x.beginPath(); x.moveTo(W - 36, 616); x.lineTo(W - 36, 603); x.moveTo(W - 41.5, 607.5); x.lineTo(W - 36, 602); x.lineTo(W - 30.5, 607.5); x.stroke();
  }
  var _msgAtlas = null;
  function messageAtlas() {
    if (_msgAtlas) return _msgAtlas;
    var meas = newCanvas(4, 4, 1).ctx; meas.font = '400 15px ' + FONT;
    var items = [], y = 0;
    MS.msgs.forEach(function (m) {
      // wrap
      var words = m.text.split(' '), lines = [], cur = '';
      words.forEach(function (w) { var tst = cur ? cur + ' ' + w : w; if (meas.measureText(tst).width > MS.maxW - 28 && cur) { lines.push(cur); cur = w; } else cur = tst; });
      lines.push(cur);
      var tw = Math.max.apply(null, lines.map(function (l) { return meas.measureText(l).width; }));
      var w = Math.ceil(tw + 28), h = lines.length * 20 + 16;
      items.push({ lines: lines, w: w, h: h, y: y, me: m.me }); y += h + 4;
    });
    var typing = { w: 62, h: 36, y: y, typing: true }; items.push(typing); y += 40;
    var AW = MS.maxW + 4, AH = y;
    var c = newCanvas(AW, AH, 2), x = c.ctx;
    items.forEach(function (it) {
      fillRR(x, 0, it.y, it.w, it.h, 18, it.typing ? C.card : it.me ? C.blue : C.card);
      if (it.lines) it.lines.forEach(function (l, i) { txt(x, l, 14, it.y + 18 + i * 20, (it.me ? '500 ' : '400 ') + '15px ' + FONT, it.me ? '#0b1620' : C.t1); });
    });
    _msgAtlas = { texture: canvasTex(c.canvas), items: items, W: AW, H: AH };
    _msgAtlas.texture.userData = { shared: true };
    return _msgAtlas;
  }
  MODELS.messagesApp = function (opts) {
    var THREE = T(), o = opts || {}, B = owner();
    var win = appWindow(B, { key: 'app|messages', wpx: MS.W, hpx: MS.H, width: o.width || 0.4, paint: paintMessages, radius: 34 });
    var g = win.group, s = win.s, A = messageAtlas();
    function bubbleMesh(it, order) {
      var geo = B.own(quadBuffer(1, true));
      setQuad(geo.attributes.position.array, geo.attributes.uv.array, 0, -it.w / 2 * s, -it.h / 2 * s, it.w / 2 * s, it.h / 2 * s, 0,
        0, 1 - (it.y + it.h) / A.H, it.w / A.W, 1 - it.y / A.H);
      var m = overlay(geo, B.own(overlayMat('#ffffff', { map: A.texture, opacity: 0 })), order);
      m.position.z = win.z(1); g.add(m);
      return m;
    }
    var bubbles = A.items.slice(0, MS.msgs.length).map(function (it, i) { return { it: it, mesh: bubbleMesh(it, 1), msg: MS.msgs[i] }; });
    var typIt = A.items[A.items.length - 1], typ = bubbleMesh(typIt, 1);
    var dots = [0, 1, 2].map(function () { var d = overlay(discGeo(), B.own(overlayMat('#8e8e93', { opacity: 0 })), 2); d.scale.setScalar(3.6 * s); d.position.z = win.z(2); g.add(d); return d; });
    var GAP = 8, TYPH = typIt.h;
    function update(t) {
      t = Math.max(0, t || 0);
      var ph = t % MS.period, out = 1 - smooth(MS.period - 1.6, MS.period - 0.7, ph);
      // slot heights from newest (bottom) to oldest
      var y = MS.bottom, typingOn = 0, typingY = 0;
      for (var i = bubbles.length - 1; i >= 0; i--) {
        var b = bubbles[i], m = b.msg, h = 0, a = 0, sc = 1;
        var tIn = m.me ? m.at - 0.32 : m.at - 1.2;           // they type for a moment first
        if (!m.me && ph >= tIn && ph < m.at) {
          var k = ease((ph - tIn) / 0.3);
          typingOn = k; typingY = y - TYPH / 2 * k;
          h = (TYPH + GAP) * k;
        }
        if (ph >= m.at) {
          var e = ease((ph - m.at) / 0.34);
          h = lerp(m.me ? 0 : TYPH + GAP, b.it.h + GAP, e);
          a = e; sc = 0.86 + 0.14 * e;
          if (!m.me && ph - m.at < 0.25) { typingOn = Math.max(typingOn, 1 - (ph - m.at) / 0.25); typingY = y - TYPH / 2; }
        } else if (m.me && ph >= tIn) {
          h = (b.it.h + GAP) * ease((ph - tIn) / 0.32);
        }
        var cy = y - b.it.h / 2;
        var cx = m.me ? MS.W - 18 - b.it.w / 2 : 18 + b.it.w / 2;
        // anchor scale at the sender-side bottom corner
        var ax = m.me ? MS.W - 18 : 18, ay = y;
        var px = ax + (cx - ax) * sc, py = ay + (cy - ay) * sc;
        b.mesh.position.set(win.x(px), win.y(py), win.z(1));
        b.mesh.scale.set(sc, sc, 1);
        var topY = y - b.it.h;
        var fade = smooth(MS.top - 6, MS.top + 26, topY);
        b.mesh.material.opacity = a * fade * out;
        b.mesh.visible = b.mesh.material.opacity > 0.003;
        y -= h;
      }
      // typing bubble + dots
      var tx = 18 + typIt.w / 2;
      typ.position.set(win.x(tx), win.y(typingY), win.z(1));
      typ.material.opacity = typingOn * out; typ.visible = typingOn > 0.003;
      dots.forEach(function (d, j) {
        var bob = Math.max(0, Math.sin(t * 7 - j * 0.9));
        d.position.set(win.x(tx - 11 + j * 11), win.y(typingY - 3 * bob), win.z(2));
        d.material.opacity = typingOn * out * (0.55 + 0.45 * bob); d.visible = typ.visible;
      });
    }
    update(o.t || 0);
    g.name = 'messagesApp';
    g.userData = { update: update, size: [win.W, win.H + 0.03, win.D], kind: 'messagesApp', dispose: B.dispose(g) };
    return g;
  };

  // =============================================================================================
  // 5. CODE APP: an editor that writes a world
  // =============================================================================================
  var CD = {
    W: 760, H: 520, lh: 23, top: 82, gx: 52, tx: 70, cps: 34,
    lines: [
      'struct Archipelago: World {',
      '    var islands = 12',
      '    var sky: Sky = .goldenHour',
      '',
      '    func build(in space: Space) {',
      '        let sea = Ocean(swell: 0.6)',
      '        space.add(sea)',
      '        for i in 0..<islands {',
      '            let isle = Island(seed: i)',
      '            isle.grow(trees: 40, houses: 3)',
      '            sea.float(isle, near: space.center)',
      '        }',
      '        space.add(Whale(path: .lazyCircle))',
      '    }',
      '}'
    ]
  };
  var KW = { struct: 1, var: 1, let: 1, func: 1, 'for': 1, 'in': 1, 'return': 1, self: 1, 'import': 1 };
  function tokens(line) {
    var out = [], re = /(\s+|[A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?|\.\.<|\.[A-Za-z_]\w*|.)/g, m;
    while ((m = re.exec(line))) {
      var s = m[0], c = '#c7c7cc';
      if (KW[s]) c = C.blue;
      else if (/^[A-Z]/.test(s)) c = C.clay;
      else if (/^\d/.test(s)) c = '#a9d7ff';
      else if (/^\.[A-Za-z]/.test(s)) c = '#9fb7c9';
      else if (/^[{}()\[\]:,=<]$|^\.\.<$/.test(s)) c = '#8e8e93';
      out.push([s, c]);
    }
    return out;
  }
  function paintCodeBase(x, W, H) {
    windowGround(x, W, H);
    // title bar with tabs
    x.fillStyle = 'rgba(255,255,255,0.025)'; x.fillRect(0, 0, W, 50);
    [0, 1, 2].forEach(function (i) { circle(x, 26 + i * 20, 25, 6, '#4a4a4e'); });
    fillRR(x, 96, 11, 178, 30, 9, C.card);
    txt(x, 'Archipelago.swift', 116, 26.5, '500 13px ' + FONT, C.t1);
    txt(x, 'Weather.swift', 296, 26.5, '500 13px ' + FONT, C.t3);
    txt(x, 'Whale.swift', 410, 26.5, '500 13px ' + FONT, C.t3);
    x.fillStyle = C.line; x.fillRect(0, 50, W, 1);
    // gutter rule
    x.fillStyle = 'rgba(255,255,255,0.05)'; x.fillRect(CD.gx + 6, 51, 1, H - 51 - 30);
    // status bar
    x.fillStyle = C.line; x.fillRect(0, H - 30, W, 1);
    circle(x, 22, H - 15, 4, C.blue);
    txt(x, 'Live preview', 32, H - 14.5, '500 12px ' + FONT, C.t2);
    txt(x, 'Swift  ·  Spaces: 4', W - 20, H - 14.5, '500 12px ' + FONT, C.t3, 'right');
  }
  var _codeLayer = null;
  function codeLayer() {
    if (_codeLayer) return _codeLayer;
    var c = newCanvas(CD.W, CD.H, 2), x = c.ctx;
    x.font = '500 14.5px ' + MONO;
    var cw = x.measureText('M').width;
    CD.lines.forEach(function (l, i) {
      var y = CD.top + i * CD.lh;
      txt(x, String(i + 1), CD.gx - 6, y, '500 12.5px ' + MONO, C.t4, 'right');
      var X = CD.tx;
      x.font = '500 14.5px ' + MONO; x.textAlign = 'left';
      tokens(l).forEach(function (tk) { x.fillStyle = tk[1]; x.fillText(tk[0], X, y); X += tk[0].length * cw; });
    });
    _codeLayer = { texture: canvasTex(c.canvas), cw: cw };
    _codeLayer.texture.userData = { shared: true };
    // schedule: start time and duration of each line
    var t = 0.35, sched = [];
    CD.lines.forEach(function (l) {
      var lead = l.length - l.replace(/^\s+/, '').length, body = l.length - lead;
      sched.push({ t0: t, lead: lead, len: l.length, dur: body / CD.cps });
      t += body / CD.cps + (body ? 0.16 : 0.06);
    });
    _codeLayer.sched = sched; _codeLayer.typed = t;
    return _codeLayer;
  }
  MODELS.codeApp = function (opts) {
    var THREE = T(), o = opts || {}, B = owner();
    var win = appWindow(B, { key: 'app|code', wpx: CD.W, hpx: CD.H, width: o.width || 0.68, paint: paintCodeBase, radius: 26 });
    var g = win.group, s = win.s, L = codeLayer(), nl = CD.lines.length;
    var geo = B.own(quadBuffer(nl * 2, true));
    var layerMat = B.own(overlayMat('#ffffff', { map: L.texture }));
    var code = overlay(geo, layerMat, 2); g.add(code);
    var hl = overlay(quadGeo(), B.own(overlayMat('#ffffff', { opacity: 0.045 })), 1);
    hl.scale.set((CD.W - CD.gx - 10) * s, CD.lh * s, 1); g.add(hl);
    var caret = overlay(quadGeo(), B.own(overlayMat(C.blue)), 3);
    caret.scale.set(2 * s, 18 * s, 1); g.add(caret);
    var pos = geo.attributes.position.array, uv = geo.attributes.uv.array, z = win.z(2);
    var period = L.typed + 3.6;
    function update(t) {
      t = Math.max(0, t || 0);
      var ph = t % period, fade = 1 - smooth(period - 0.9, period - 0.25, ph);
      var curLine = 0, curCol = 0;
      for (var i = 0; i < nl; i++) {
        var S = L.sched[i], y = CD.top + i * CD.lh, y0 = y - CD.lh / 2, y1 = y + CD.lh / 2;
        var started = ph >= S.t0;
        var chars = started ? Math.min(S.len, S.lead + Math.floor((ph - S.t0) * CD.cps)) : 0;
        if (started) { curLine = i; curCol = chars; }
        var nx1 = started ? CD.gx + 2 : 0;
        setQuad(pos, uv, i * 2, win.x(0), win.y(y1), win.x(nx1), win.y(y0), z, 0, 1 - y1 / CD.H, nx1 / CD.W, 1 - y0 / CD.H);
        var tx1 = CD.tx + chars * L.cw;
        if (!chars) tx1 = CD.tx;
        setQuad(pos, uv, i * 2 + 1, win.x(CD.tx), win.y(y1), win.x(tx1), win.y(y0), z, CD.tx / CD.W, 1 - y1 / CD.H, tx1 / CD.W, 1 - y0 / CD.H);
      }
      geo.attributes.position.needsUpdate = true; geo.attributes.uv.needsUpdate = true;
      layerMat.opacity = fade;
      var cy = CD.top + curLine * CD.lh;
      hl.position.set(win.x(CD.gx + 10 + (CD.W - CD.gx - 10) / 2), win.y(cy), win.z(1)); hl.material.opacity = 0.045 * fade;
      var typing = ph < L.typed;
      caret.position.set(win.x(CD.tx + curCol * L.cw + 1), win.y(cy), win.z(3));
      caret.material.opacity = fade * (typing ? 1 : (Math.sin(t * 6.5) > 0 ? 1 : 0.0));
    }
    update(o.t || 0);
    g.name = 'codeApp';
    g.userData = { update: update, size: [win.W, win.H + 0.03, win.D], kind: 'codeApp', dispose: B.dispose(g), lines: CD.lines.slice() };
    return g;
  };

  // =============================================================================================
  // 6. CHESS: a game mid-play, two knights dancing a repetition
  // =============================================================================================
  var SQ = 0.058;
  function chessGeo(type) {
    return cached('chess|' + type, function () {
      var THREE = T();
      // shared Staunton base: foot, bead, waist
      function base(r) {
        return [[0, 0], [r, 0], [r * 1.02, 0.0018], [r * 0.98, 0.0042], [r * 0.86, 0.0058], [r * 0.88, 0.0074], [r * 0.8, 0.0088], [r * 0.66, 0.0098]];
      }
      var p, extra = [];
      if (type === 'pawn') {
        p = base(0.0168).concat([[0.0078, 0.014], [0.0058, 0.021], [0.0052, 0.0255], [0.0092, 0.0268], [0.0094, 0.0282], [0.0058, 0.0298]])
          .concat(arc(0, 0.0352, 0.0074, -PI / 2 + 0.75, PI / 2, 12));
      } else if (type === 'rook') {
        p = base(0.019).concat([[0.0118, 0.016], [0.0108, 0.034], [0.0112, 0.038], [0.0142, 0.0405], [0.0146, 0.0435], [0.0128, 0.0448], [0.0132, 0.051], [0.0136, 0.0526],
          [0.0128, 0.054], [0.0094, 0.054], [0.0092, 0.0505], [0, 0.0505]]);
      } else if (type === 'bishop') {
        p = base(0.0178).concat([[0.0088, 0.016], [0.0064, 0.034], [0.0062, 0.0385], [0.0108, 0.0402], [0.011, 0.0418], [0.0068, 0.0434]])
          .concat([[0.0084, 0.046], [0.0094, 0.0505], [0.0086, 0.055], [0.0062, 0.0595], [0.0034, 0.0625], [0.0026, 0.0636]])
          .concat(arc(0, 0.0662, 0.0032, -PI / 2 + 0.6, PI / 2, 8));
      } else if (type === 'queen') {
        p = base(0.0198).concat([[0.0098, 0.018], [0.0068, 0.042], [0.0066, 0.0478], [0.0118, 0.0496], [0.012, 0.0514], [0.0074, 0.0532]])
          .concat([[0.0088, 0.058], [0.0116, 0.0646], [0.0122, 0.0672], [0.0094, 0.0688], [0.0056, 0.0702]])
          .concat(arc(0, 0.0742, 0.0046, -PI / 2 + 0.5, PI / 2, 10));
      } else if (type === 'king') {
        p = base(0.0202).concat([[0.0102, 0.018], [0.0072, 0.045], [0.0068, 0.0512], [0.0122, 0.053], [0.0124, 0.0548], [0.0078, 0.0566]])
          .concat([[0.009, 0.061], [0.0112, 0.0688], [0.0112, 0.0712], [0.0068, 0.0728], [0, 0.0734]]);
        extra.push(moved(rbox(0.0042, 0.016, 0.0042, 0.0012, 2), 0, 0.0802, 0), moved(rbox(0.0118, 0.0042, 0.0042, 0.0012, 2), 0, 0.0822, 0));
      } else if (type === 'knight') {
        p = base(0.0182).concat([[0.0122, 0.0128], [0.0114, 0.0152], [0, 0.0152]]);
        // the head: a smoothed horse silhouette, extruded and bevelled
        var sil = [[0.15, 0], [0.86, 0], [0.82, 0.13], [0.7, 0.27], [0.68, 0.38], [0.8, 0.46], [0.94, 0.53], [1.0, 0.61], [0.97, 0.7], [0.84, 0.78],
          [0.66, 0.89], [0.58, 1.0], [0.5, 0.92], [0.43, 0.98], [0.34, 0.87], [0.2, 0.72], [0.1, 0.52], [0.07, 0.3], [0.1, 0.12]];
        for (var it = 0; it < 2; it++) { // Chaikin smoothing
          var sm = [];
          for (var i = 0; i < sil.length; i++) { var a = sil[i], b = sil[(i + 1) % sil.length]; sm.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]); }
          sil = sm;
        }
        var HW = 0.03, HH = 0.05;
        var shape = new THREE.Shape(sil.map(function (q) { return new THREE.Vector2((q[0] - 0.5) * HW, q[1] * HH); }));
        var head = new THREE.ExtrudeGeometry(shape, { depth: 0.0105, bevelEnabled: true, bevelThickness: 0.0022, bevelSize: 0.0017, bevelSegments: 4, curveSegments: 4 });
        head.translate(0, 0, -0.00525); head.translate(0, 0.0138, 0);   // profile in the xy plane, muzzle toward +x
        head = crease(head, 50);
        extra.push(head);
      }
      var g = lathe(p, 24);
      if (type === 'rook') {   // four merlons around the rim
        extra = [0, 1, 2, 3].map(function (k2) { var a3 = k2 * PI / 2 + PI / 4; return moved(rbox(0.0068, 0.0052, 0.0058, 0.0011, 2), Math.sin(a3) * 0.0108, 0.0566, Math.cos(a3) * 0.0108, 0, a3, 0); });
      }
      var parts = [g].concat(extra).map(function (q) { return q.index ? q.toNonIndexed() : q; });
      var m = merge(parts);
      m.computeBoundingBox();
      return m;
    });
  }
  function boardTex() {
    return cachedTex('chessboard', 512, 512, 2, function (x) {
      for (var f = 0; f < 8; f++) for (var r = 0; r < 8; r++) {
        x.fillStyle = (f + r) % 2 === 0 ? '#8d8780' : '#e7e2db';
        x.fillRect(f * 64, r * 64, 64, 64);
      }
    });
  }
  MODELS.chess = function (opts) {
    var THREE = T(), o = opts || {}, B = owner();
    var inner = new THREE.Group();
    var clay = B.own(mat('clay')), white = B.own(std('#ebe7e1', 0.55, 0, { envMapIntensity: 0.5 }));
    var black = B.own(std('#18181a', 0.32, 0, { envMapIntensity: 1.0 }));
    // board: dark satin frame with an inlaid playing field
    var frame = new THREE.Mesh(cached('chessFrame', function () { return rbox(8 * SQ + 0.05, 0.03, 8 * SQ + 0.05, 0.006, 3); }), B.own(std('#1c1c1e', 0.45, 0, { envMapIntensity: 0.9 })));
    frame.position.y = -0.015; inner.add(frame);
    var field = new THREE.Mesh(cached('chessField', function () { var p = new THREE.PlaneGeometry(8 * SQ, 8 * SQ); p.rotateX(-PI / 2); return p; }),
      B.own(new THREE.MeshStandardMaterial({ map: boardTex().texture, roughness: 0.6, metalness: 0, envMapIntensity: 0.4 })));
    field.position.y = 0.0004; field.receiveShadow = true; inner.add(field);
    function sq(file, rank) { return [(file - 3.5) * SQ, (3.5 - rank) * SQ]; }   // file 0=a, rank 0=1st (near +z)
    function fr(s) { return [s.charCodeAt(0) - 97, +s[1] - 1]; }
    var setup = {
      w: { king: ['g1'], queen: ['d1'], rook: ['a1', 'f1'], bishop: ['c4', 'g5'], knight: ['c3'], pawn: ['a2', 'b2', 'c2', 'd3', 'e4', 'f2', 'g2', 'h3'] },
      b: { king: ['g8'], queen: ['e7'], rook: ['a8', 'f8'], bishop: ['c5', 'e6'], knight: ['c6'], pawn: ['a7', 'b7', 'c7', 'd6', 'e5', 'f7', 'g7', 'h6'] }
    };
    var dummy = new THREE.Object3D();
    ['w', 'b'].forEach(function (side) {
      Object.keys(setup[side]).forEach(function (type) {
        var list = setup[side][type];
        var im = new THREE.InstancedMesh(chessGeo(type), side === 'w' ? white : black, list.length);
        list.forEach(function (s, i) {
          var p = sq.apply(null, fr(s));
          dummy.position.set(p[0], 0, p[1]); dummy.rotation.set(0, side === 'w' ? 0 : PI, 0);   // knights face each other across the board
          dummy.updateMatrix(); im.setMatrixAt(i, dummy.matrix);
        });
        im.castShadow = true; im.receiveShadow = true; im.name = side + type;
        inner.add(im);
      });
    });
    // the two dancing knights
    var wn = new THREE.Mesh(chessGeo('knight'), white), bn = new THREE.Mesh(chessGeo('knight'), black);
    wn.castShadow = bn.castShadow = true; wn.receiveShadow = bn.receiveShadow = true;
    inner.add(wn, bn);
    // last-move highlight
    var hlMat = B.own(unlit(C.blue, { transparent: true, opacity: 0.32, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    var hlGeo = cached('chessHL', function () { var p = new THREE.PlaneGeometry(SQ, SQ); p.rotateX(-PI / 2); return p; });
    var hlA = new THREE.Mesh(hlGeo, hlMat), hlB = new THREE.Mesh(hlGeo, hlMat);
    hlA.position.y = hlB.position.y = 0.0008; hlA.renderOrder = hlB.renderOrder = 1;
    inner.add(hlA, hlB);
    // a repetition: Nf3-h4, Nf6-h5, Nh4-f3, Nh5-f6 (both sides keep the dance going)
    var W1 = sq.apply(null, fr('f3')), W2 = sq.apply(null, fr('h4')), B1 = sq.apply(null, fr('f6')), B2 = sq.apply(null, fr('h5'));
    var plies = [[wn, W1, W2], [bn, B1, B2], [wn, W2, W1], [bn, B2, B1]];
    var PLY = 2.1, HOP = 0.7;
    var yawW = 0, yawB = PI;
    function place(m, p, y, yaw, tilt) { m.position.set(p[0], y, p[1]); m.rotation.set(0, yaw, 0); m.rotateX(tilt || 0); }
    function update(t) {
      t = Math.max(0, t || 0);
      var n = Math.floor(t / PLY), ph = t - n * PLY, cur = n % 4;
      // resting squares after the n plies already played (white moves on plies 0,2; black on 1,3)
      var wDone = Math.floor((n + 3) / 4) + Math.floor((n + 1) / 4);
      var bDone = Math.floor((n + 2) / 4) + Math.floor(n / 4);
      var wPos = wDone % 2 === 0 ? W1 : W2, bPos = bDone % 2 === 0 ? B1 : B2;
      place(wn, wPos, 0, yawW); place(bn, bPos, 0, yawB);
      var P2 = plies[cur], k = sat((ph - 0.5) / HOP), e = easeInOut(k);
      var from = P2[1], to = P2[2], mv = P2[0];
      if (ph >= 0.5) {
        var px = [lerp(from[0], to[0], e), lerp(from[1], to[1], e)];
        place(mv, px, Math.sin(PI * e) * 0.045, mv === wn ? yawW : yawB, 0);
      } else place(mv, from, 0, mv === wn ? yawW : yawB);
      // highlight: the move being made (or the last one)
      var hf = ph >= 0.5 ? P2 : plies[(cur + 3) % 4];
      hlA.position.x = hf[1][0]; hlA.position.z = hf[1][1]; hlB.position.x = hf[2][0]; hlB.position.z = hf[2][1];
      hlMat.opacity = n === 0 && ph < 0.5 ? 0 : 0.3;
    }
    update(0);
    var g = centred(inner, 'chess');
    shadowsOn(frame, true, true);
    g.userData.update = update; g.userData.kind = 'chess'; g.userData.dispose = B.dispose(g); g.userData.instanced = true;
    update(o.t || 0);
    return g;
  };
  MODELS.boardGame = MODELS.chess;

  // =============================================================================================
  // 7. RACE TRACK: a circuit on a clay island, two cars lapping it
  // =============================================================================================
  var TRACK_PTS = [[-0.36, -0.15], [-0.12, -0.19], [0.16, -0.18], [0.36, -0.125], [0.42, 0.02], [0.36, 0.17], [0.2, 0.2], [0.08, 0.14], [-0.04, 0.12], [-0.16, 0.19], [-0.32, 0.21], [-0.43, 0.08]];
  function carGeo(part) {
    return cached('car|' + part, function () {
      var THREE = T();
      if (part === 'body') {
        var a = rbox(0.058, 0.0085, 0.025, 0.0036, 3); a.translate(0, 0.0078, 0);
        var nose = rbox(0.022, 0.006, 0.016, 0.0026, 3); nose.translate(0.031, 0.0066, 0);
        var wing = rbox(0.006, 0.0022, 0.028, 0.0009, 2); wing.translate(-0.029, 0.0178, 0);
        var s1 = rbox(0.003, 0.007, 0.0016, 0.0006, 1); s1.translate(-0.028, 0.0132, 0.008);
        var s2 = s1.clone(); s2.translate(0, 0, -0.016);
        return merge([a, nose, wing, s1, s2].map(function (q) { return q.index ? q.toNonIndexed() : q; }));
      }
      if (part === 'cabin') { var c = rbox(0.02, 0.0075, 0.016, 0.0034, 3); c.translate(-0.003, 0.0145, 0); return c; }
      var w = new THREE.CylinderGeometry(0.0062, 0.0062, 0.0052, 20); w.rotateX(PI / 2); return w;
    });
  }
  function makeCar(B, bodyMat, accent) {
    var THREE = T(), car = new THREE.Group();
    var body = new THREE.Mesh(carGeo('body'), bodyMat), cabin = new THREE.Mesh(carGeo('cabin'), B.own(std('#0e0f11', 0.18, 0, { envMapIntensity: 1.2 })));
    car.add(body, cabin);
    var stripe = new THREE.Mesh(cached('carStripe', function () { var r = rbox(0.05, 0.0012, 0.005, 0.0005, 1); r.translate(0.004, 0.0122, 0); return r; }), accent);
    car.add(stripe);
    var wm = B.own(std('#141416', 0.6, 0)), wheels = [];
    [[0.019, 0.0128], [0.019, -0.0128], [-0.019, 0.0128], [-0.019, -0.0128]].forEach(function (p) {
      var w = new THREE.Mesh(carGeo('wheel'), wm); w.position.set(p[0], 0.0062, p[1]); car.add(w); wheels.push(w);
    });
    shadowsOn(car, true, false);
    car.scale.setScalar(1.3);
    car.userData.wheels = wheels;
    return car;
  }
  MODELS.raceTrack = function (opts) {
    var THREE = T(), o = opts || {}, B = owner();
    var inner = new THREE.Group();
    var BW = 1.02, BD = 0.62, BH = 0.03, top = BH / 2;
    var base = new THREE.Mesh(cached('trackBase', function () { return plate(BW, BD, BH, 0.09, 0.006); }), B.own(mat('clay')));
    base.receiveShadow = true; base.castShadow = true; inner.add(base);
    var curve = new THREE.CatmullRomCurve3(TRACK_PTS.map(function (p) { return new THREE.Vector3(p[0], 0, p[1]); }), true, 'centripetal');
    var M = 360, TW = 0.066, RH = 0.0032;   // road width, how far the road stands proud of the base
    var S = cached('trackSamples', function () {
      var pts = curve.getSpacedPoints(M), tans = [], len = curve.getLength();
      for (var i = 0; i < M; i++) tans.push(curve.getTangentAt(i / M));
      var kap = [];
      for (i = 0; i < M; i++) { var a = tans[(i - 1 + M) % M], b = tans[(i + 1) % M]; var cr = a.x * b.z - a.z * b.x; kap.push(cr / (2 * len / M)); }
      // smooth curvature
      var ks = kap.map(function (_, i2) { var s2 = 0; for (var d = -6; d <= 6; d++) s2 += kap[(i2 + d + M) % M]; return s2 / 13; });
      // time table for a speed profile that brakes for corners
      var tt = [0], vmax = 0.32;
      for (i = 0; i < M; i++) { var v = vmax / (1 + 0.045 * Math.abs(ks[i]) * 2.2); tt.push(tt[i] + (len / M) / v); }
      var g = new THREE.BufferGeometry();
      return { pts: pts.slice(0, M), tans: tans, kap: ks, len: len, tt: tt, lap: tt[M], geo: g };
    });
    function lateral(i) { var t = S.tans[i]; return [-t.z, t.x]; }   // left of travel
    function stripGeo(key, off, width, y) {
      return cached(key, function () {
        var P = [], I = [], N = [];
        for (var i = 0; i < M; i++) {
          var p = S.pts[i], l = lateral(i);
          P.push(p.x + l[0] * (off + width / 2), y, p.z + l[1] * (off + width / 2), p.x + l[0] * (off - width / 2), y, p.z + l[1] * (off - width / 2));
          N.push(0, 1, 0, 0, 1, 0);
          var a = i * 2, b = ((i + 1) % M) * 2;
          I.push(a, b, a + 1, a + 1, b, b + 1);
        }
        var g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setIndex(I);
        g.computeBoundingSphere();
        return g;
      });
    }
    function wallGeo(key, off) {
      return cached(key, function () {
        var P = [], I = [], N = [];
        for (var i = 0; i < M; i++) {
          var p = S.pts[i], l = lateral(i), sgn = off > 0 ? 1 : -1;
          P.push(p.x + l[0] * off, top + RH, p.z + l[1] * off, p.x + l[0] * off, top - 0.001, p.z + l[1] * off);
          N.push(l[0] * sgn, 0, l[1] * sgn, l[0] * sgn, 0, l[1] * sgn);
          var a = i * 2, b = ((i + 1) % M) * 2;
          if (sgn > 0) I.push(a, a + 1, b, b, a + 1, b + 1); else I.push(a, b, a + 1, a + 1, b, b + 1);
        }
        var g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setIndex(I);
        return g;
      });
    }
    var asphalt = B.own(std('#2a2a2d', 0.78, 0, { envMapIntensity: 0.4, side: THREE.DoubleSide }));
    var road = new THREE.Mesh(stripGeo('trackRoad', 0, TW, top + RH), asphalt);
    road.receiveShadow = true; inner.add(road);
    inner.add(new THREE.Mesh(wallGeo('trackWallL', TW / 2), asphalt), new THREE.Mesh(wallGeo('trackWallR', -TW / 2), asphalt));
    var lineMat = B.own(std('#f5f5f7', 0.6, 0));
    inner.add(new THREE.Mesh(stripGeo('trackL', TW / 2 - 0.0035, 0.002, top + RH + 0.0004), lineMat), new THREE.Mesh(stripGeo('trackR', -TW / 2 + 0.0035, 0.002, top + RH + 0.0004), lineMat));
    // kerbs on the inside of corners: sketch blue and white blocks
    var kerb = cached('trackKerbs', function () {
      var P = [], N = [], Cc = [], I = [], kw = 0.013, n = 0, blue = lin(C.blue), wht = lin('#f5f5f7'), y = top + 0.0014;
      for (var i = 0; i < M; i++) {
        var k = S.kap[i]; if (Math.abs(k) < 3.6) continue;
        var side = k > 0 ? 1 : -1, l = lateral(i), l2 = lateral((i + 1) % M), p = S.pts[i], q = S.pts[(i + 1) % M];
        var o1 = side * (TW / 2 + 0.0005), o2 = side * (TW / 2 + kw);
        P.push(p.x + l[0] * o1, y, p.z + l[1] * o1, p.x + l[0] * o2, y, p.z + l[1] * o2, q.x + l2[0] * o2, y, q.z + l2[1] * o2, q.x + l2[0] * o1, y, q.z + l2[1] * o1);
        var c = Math.floor(i / 2) % 2 ? blue : wht;
        for (var v = 0; v < 4; v++) { N.push(0, 1, 0); Cc.push(c.r, c.g, c.b); }
        I.push(n, n + 1, n + 2, n, n + 2, n + 3); n += 4;
      }
      var g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(Cc, 3)); g.setIndex(I);
      return g;
    });
    var km = B.own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide }));
    var kerbs = new THREE.Mesh(kerb, km); kerbs.receiveShadow = true; inner.add(kerbs);
    // start / finish chequer
    var chq = cachedTex('chequer', 64, 16, 2, function (x) { for (var i = 0; i < 16; i++) for (var j = 0; j < 4; j++) { x.fillStyle = (i + j) % 2 ? '#f5f5f7' : '#1a1a1c'; x.fillRect(i * 4, j * 4, 4, 4); } });
    var sf = new THREE.Mesh(cached('trackSF', function () { var p = new THREE.PlaneGeometry(TW, 0.012); p.rotateX(-PI / 2); return p; }), B.own(new THREE.MeshStandardMaterial({ map: chq.texture, roughness: 0.7 })));
    var i0 = Math.round(M * 0.06), p0 = S.pts[i0], t0 = S.tans[i0];
    sf.position.set(p0.x, top + RH + 0.0005, p0.z); sf.rotation.y = Math.atan2(-t0.z, t0.x) + PI / 2; sf.receiveShadow = true; inner.add(sf);
    // grandstand along the back straight
    var stand = new THREE.Group(), sm = B.own(std('#d9d4cc', 0.8, 0));
    for (var r2 = 0; r2 < 4; r2++) { var st = new THREE.Mesh(cached('stand' + r2, function () { return rbox(0.26, 0.01, 0.014, 0.0015, 1); }), sm); st.position.set(0, top + 0.005 + r2 * 0.01, -r2 * 0.012); stand.add(st); }
    var roof = new THREE.Mesh(cached('standRoof', function () { return rbox(0.28, 0.003, 0.06, 0.001, 1); }), B.own(mat('dark'))); roof.position.set(0, top + 0.07, -0.02); roof.rotation.x = -0.12; stand.add(roof);
    var postM = B.own(mat('metal'));
    [-0.13, 0, 0.13].forEach(function (x) { var post = new THREE.Mesh(cached('standPost', function () { return new THREE.CylinderGeometry(0.0015, 0.0015, 0.07, 8); }), postM); post.position.set(x, top + 0.035, -0.045); stand.add(post); });
    stand.position.set(0.02, 0, -0.262); inner.add(stand);
    // timing tower by the start line, inside the circuit
    var tower = new THREE.Group();
    var tw1 = new THREE.Mesh(cached('towerBody', function () { var b = rbox(0.022, 0.11, 0.022, 0.003, 2); b.translate(0, 0.055, 0); return b; }), B.own(std('#ebe7e1', 0.7, 0)));
    var tw2 = new THREE.Mesh(cached('towerGlass', function () { var b = rbox(0.0236, 0.026, 0.0236, 0.002, 2); b.translate(0, 0.09, 0); return b; }), B.own(std('#0e0f11', 0.15, 0, { envMapIntensity: 1.3 })));
    var tw3 = new THREE.Mesh(cached('towerCap', function () { var b = rbox(0.03, 0.004, 0.03, 0.0015, 2); b.translate(0, 0.106, 0); return b; }), B.own(std('#ebe7e1', 0.7, 0)));
    tower.add(tw1, tw2, tw3); tower.position.set(S.pts[Math.round(M * 0.06)].x + 0.02, top, S.pts[Math.round(M * 0.06)].z + 0.07); inner.add(tower);
    // trees on the infield and around the edge
    var rnd = rng(77), trees = [];
    for (var tries = 0; tries < 400 && trees.length < 22; tries++) {
      var tx = (rnd() - 0.5) * (BW - 0.1), tz = (rnd() - 0.5) * (BD - 0.1);
      if (Math.abs(tx) / (BW / 2 - 0.05) + 0 > 1 || Math.abs(tz) > BD / 2 - 0.05) continue;
      var ok = true;
      for (var q = 0; q < M; q += 3) { var pp = S.pts[q]; if (Math.hypot(pp.x - tx, pp.z - tz) < TW / 2 + 0.03) { ok = false; break; } }
      if (tz < -0.2 && Math.abs(tx - 0.02) < 0.17) ok = false;
      if (Math.hypot(tx - tower.position.x, tz - tower.position.z) < 0.04) ok = false;
      for (var e2 = 0; e2 < trees.length && ok; e2++) if (Math.hypot(trees[e2][0] - tx, trees[e2][1] - tz) < 0.04) ok = false;
      if (ok) trees.push([tx, tz, 0.8 + rnd() * 0.5]);
    }
    var crownG = cached('treeCrown', function () { return new THREE.IcosahedronGeometry(0.016, 3); });
    var trunkG = cached('treeTrunk', function () { var c = new THREE.CylinderGeometry(0.0022, 0.003, 0.022, 8); c.translate(0, 0.011, 0); return c; });
    var crowns = new THREE.InstancedMesh(crownG, B.own(std('#cfcac2', 0.85, 0)), trees.length), trunks = new THREE.InstancedMesh(trunkG, B.own(std('#5b5753', 0.8, 0)), trees.length);
    var d = new THREE.Object3D();
    trees.forEach(function (tr, i) {
      d.position.set(tr[0], top, tr[1]); d.scale.setScalar(tr[2]); d.rotation.set(0, 0, 0); d.updateMatrix(); trunks.setMatrixAt(i, d.matrix);
      d.position.set(tr[0], top + 0.03 * tr[2], tr[1]); d.scale.set(tr[2], tr[2] * 1.15, tr[2]); d.rotation.y = i; d.updateMatrix(); crowns.setMatrixAt(i, d.matrix);
    });
    crowns.castShadow = trunks.castShadow = true; crowns.receiveShadow = true; inner.add(crowns, trunks);
    // cars
    var carA = makeCar(B, B.own(std('#ebe7e1', 0.42, 0, { envMapIntensity: 0.6 })), B.own(std(C.blue, 0.4, 0)));
    var carB = makeCar(B, B.own(std('#1c1c1e', 0.3, 0, { envMapIntensity: 1.0 })), B.own(std('#ebe7e1', 0.5, 0)));
    inner.add(carA, carB);
    function sAt(time) {
      var tm = ((time % S.lap) + S.lap) % S.lap, lo = 0, hi = M;
      while (lo < hi - 1) { var mid = (lo + hi) >> 1; if (S.tt[mid] <= tm) lo = mid; else hi = mid; }
      return lo + (tm - S.tt[lo]) / (S.tt[lo + 1] - S.tt[lo]);
    }
    function put(car, si, lane, t) {
      var i = Math.floor(si) % M, j = (i + 1) % M, f = si - Math.floor(si);
      var p = S.pts[i], q = S.pts[j], ta = S.tans[i], tb = S.tans[j];
      var tx = lerp(ta.x, tb.x, f), tz = lerp(ta.z, tb.z, f), l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
      car.position.set(lerp(p.x, q.x, f) - tz * lane, top + RH, lerp(p.z, q.z, f) + tx * lane);
      car.rotation.set(0, Math.atan2(-tz, tx), 0);
      car.rotateX(-clamp(S.kap[i] * 0.004, -0.08, 0.08));
      car.userData.wheels.forEach(function (w) { w.rotation.z = -t * 34; });
    }
    function update(t) {
      t = Math.max(0, t || 0);
      put(carA, sAt(t + S.lap * 0.05), 0.014, t);
      put(carB, sAt(t * 0.985), -0.014, t);
    }
    update(0);
    var g = centred(inner, 'raceTrack');
    g.userData.update = update; g.userData.kind = 'raceTrack'; g.userData.dispose = B.dispose(g); g.userData.instanced = true;
    update(o.t || 0);
    return g;
  };

  // =============================================================================================
  // 8. PLATFORMER: a little level, a hero who runs it
  // =============================================================================================
  var TL = 0.05, GY = -0.12;   // tile size, ground top
  var HERO_PATH = [
    // [t0, t1, type, x0, y0, x1, y1, apex]
    [0.0, 0.35, 'hold', -0.46, GY, -0.46, GY],
    [0.35, 0.8, 'run', -0.46, GY, -0.36, GY],
    [0.8, 1.3, 'jump', -0.36, GY, -0.3, GY, -0.05],
    [1.3, 1.75, 'run', -0.3, GY, -0.135, GY],
    [1.75, 2.3, 'jump', -0.135, GY, 0.0, -0.08, 0.02],
    [2.3, 2.5, 'hold', 0.0, -0.08, 0.0, -0.08],
    [2.5, 3.0, 'jump', 0.0, -0.08, 0.135, GY, 0.02],
    [3.0, 3.15, 'run', 0.135, GY, 0.165, GY],
    [3.15, 3.55, 'jump', 0.165, GY, 0.215, GY + 0.1, GY + 0.16],
    [3.55, 3.75, 'hold', 0.215, GY + 0.1, 0.215, GY + 0.1],
    [3.75, 4.35, 'jump', 0.215, GY + 0.1, 0.418, GY + 0.22, GY + 0.27],
    [4.35, 5.1, 'slide', 0.418, GY + 0.22, 0.418, GY],
    [5.1, 5.5, 'jump', 0.418, GY, 0.465, GY, GY + 0.05],
    [5.5, 6.6, 'hold', 0.465, GY, 0.465, GY]
  ];
  var HERO_PERIOD = 6.6;
  function heroAt(ph, out) {
    for (var i = 0; i < HERO_PATH.length; i++) {
      var s = HERO_PATH[i];
      if (ph < s[1] || i === HERO_PATH.length - 1) {
        var k = sat((ph - s[0]) / (s[1] - s[0]));
        out.type = s[2]; out.k = k; out.seg = i;
        if (s[2] === 'jump') {
          out.x = lerp(s[3], s[5], k);
          var H = s[7] - (s[4] + s[6]) / 2;
          out.y = lerp(s[4], s[6], k) + 4 * H * k * (1 - k);
        } else if (s[2] === 'slide') { out.x = s[3]; out.y = lerp(s[4], s[6], easeInOut(k)); }
        else { out.x = lerp(s[3], s[5], s[2] === 'run' ? k : k); out.y = s[4]; }
        return out;
      }
    }
    return out;
  }
  MODELS.platformer = function (opts) {
    var THREE = T(), o = opts || {}, B = owner();
    var inner = new THREE.Group();
    var clay = B.own(mat('clay')), dark = B.own(std('#1c1c1e', 0.42, 0, { envMapIntensity: 0.9 })), blue = B.own(std(C.blue, 0.45, 0, { envMapIntensity: 0.5 }));
    var tileG = cached('pfTile', function () { return rbox(TL * 0.96, TL * 0.96, TL * 0.96, 0.006, 2); });
    // ground: two floating chunks, three tiles deep, two tall
    var tiles = [];
    function chunk(x0, n) { for (var i = 0; i < n; i++) for (var r = 0; r < 2; r++) for (var zz = -1; zz <= 1; zz++) tiles.push([x0 + (i + 0.5) * TL, GY - (r + 0.5) * TL, zz * TL]); }
    chunk(-0.5, 8); chunk(0.1, 8);
    // a step under the flag
    tiles.push([0.425, GY + TL / 2, 0]);
    var ground = new THREE.InstancedMesh(tileG, clay, tiles.length), d = new THREE.Object3D();
    tiles.forEach(function (p, i) { d.position.set(p[0], p[1], p[2]); d.updateMatrix(); ground.setMatrixAt(i, d.matrix); });
    ground.castShadow = ground.receiveShadow = true; inner.add(ground);
    // floating bricks + the ? block
    var bricks = [-0.375, -0.275, -0.225].map(function (x) { var m = new THREE.Mesh(tileG, clay); m.position.set(x, 0.03, 0); inner.add(m); return m; });
    var qb = new THREE.Mesh(tileG, blue); qb.position.set(-0.325, 0.03, 0); inner.add(qb);
    var qMark = new THREE.Mesh(cached('pfQ', function () { var t = new THREE.TorusGeometry(0.009, 0.0032, 10, 24, PI * 1.35); t.rotateZ(-PI * 0.18); var dot = new THREE.SphereGeometry(0.0034, 12, 8); dot.translate(-0.0005, -0.019, 0); var stem = new THREE.CylinderGeometry(0.0032, 0.0032, 0.007, 10); stem.translate(-0.0005, -0.0085, 0); return merge([t.toNonIndexed(), dot.toNonIndexed(), stem.toNonIndexed()]); }), clay);
    qMark.position.set(0, 0.004, TL * 0.48); qb.add(qMark);
    // pit platform
    var plat = new THREE.Mesh(cached('pfPlat', function () { return rbox(0.1, 0.02, 0.1, 0.006, 3); }), dark);
    plat.position.set(0, -0.09, 0); inner.add(plat);
    // pipe
    var pipe = new THREE.Group();
    var pBody = new THREE.Mesh(cached('pfPipe', function () { return lathe([[0, 0], [0.033, 0], [0.033, 0.075], [0.04, 0.076], [0.041, 0.078], [0.041, 0.098], [0.039, 0.1], [0.03, 0.1], [0.03, 0.094], [0, 0.094]], 40, 50); }), dark);
    pipe.add(pBody); pipe.position.set(0.215, GY, 0); inner.add(pipe);
    // flagpole and flag
    var poleH = 0.3;
    var pole = new THREE.Mesh(cached('pfPole', function () { var c = new THREE.CylinderGeometry(0.0028, 0.0028, poleH, 12); c.translate(0, poleH / 2, 0); return c; }), B.own(mat('metal')));
    pole.position.set(0.425, GY + TL, 0); inner.add(pole);
    var ball = new THREE.Mesh(cached('pfBall', function () { return new THREE.SphereGeometry(0.008, 20, 14); }), clay); ball.position.set(0.425, GY + TL + poleH + 0.006, 0); inner.add(ball);
    var flagG = B.own(new THREE.PlaneGeometry(0.075, 0.05, 8, 3));
    flagG.translate(0.0375 + 0.003, -0.025, 0);
    var flagBase = flagG.attributes.position.array.slice();
    var flag = new THREE.Mesh(flagG, B.own(std(C.blue, 0.55, 0, { side: THREE.DoubleSide })));
    flag.position.set(0.425, GY + TL + poleH - 0.012, 0); inner.add(flag);
    // coins (one waits inside the ? block)
    var coinG = cached('pfCoin', function () { var c = lathe([[0, -0.003], [0.0148, -0.003], [0.0168, -0.0015], [0.0168, 0.0015], [0.0148, 0.003], [0, 0.003]], 36, 50); c.rotateX(PI / 2); return c; });
    var coinM = B.own(std('#f2efe9', 0.22, 0.85, { envMapIntensity: 1.2 }));
    var coinXY = [[-0.07, -0.02], [-0.03, 0.0], [0.03, 0.0], [0.07, -0.02], [-0.325, 0.09]];
    var coins = coinXY.map(function (c) { var m = new THREE.Mesh(coinG, coinM); m.position.set(c[0], c[1], 0); inner.add(m); return m; });
    // clouds
    var cloudG = cached('pfCloud', function () {
      var parts = [[0, 0, 0.032], [0.034, -0.006, 0.024], [-0.034, -0.008, 0.022], [0.012, 0.02, 0.024]].map(function (s) { var sp = new THREE.SphereGeometry(s[2], 24, 16); sp.translate(s[0], s[1], 0); sp.scale(1, 0.8, 0.6); return sp.toNonIndexed(); });
      var m = merge(parts); return m;
    });
    var cloudM = B.own(std('#f0ede8', 0.9, 0));
    [[-0.2, 0.2, -0.12, 1], [0.24, 0.24, -0.14, 0.8]].forEach(function (c) { var m = new THREE.Mesh(cloudG, cloudM); m.position.set(c[0], c[1], c[2]); m.scale.setScalar(c[3]); inner.add(m); });
    // enemy: a dark walker
    var foe = new THREE.Group();
    var foeBody = new THREE.Mesh(cached('pfFoe', function () { return lathe(arc(0, 0.004, 0.02, -0.15, PI / 2, 14).concat([[0, 0.024]]).reverse().concat([]).reverse().map(function (p) { return p; }).concat([]), 28, 60); }), dark);
    foe.add(foeBody);
    var eyeW = B.own(std('#f5f5f7', 0.4, 0)), eyeG = cached('pfEye', function () { return new THREE.SphereGeometry(0.0042, 14, 10); });
    var pupilG = cached('pfPupil', function () { return new THREE.SphereGeometry(0.0021, 10, 8); });
    [-1, 1].forEach(function (s) { var e = new THREE.Mesh(eyeG, eyeW); e.position.set(0.012, 0.014, s * 0.0065); foe.add(e); });
    var feetG = cached('pfFoot', function () { var s = new THREE.SphereGeometry(0.0065, 14, 10); s.scale(1.3, 0.6, 1); return s; });
    var foeFeet = [-1, 1].map(function (s) { var f = new THREE.Mesh(feetG, dark); f.position.set(0, 0.002, s * 0.009); foe.add(f); return f; });
    foe.position.set(0.32, GY, 0); inner.add(foe);
    // hero: a clay bean in a blue cap
    var hero = new THREE.Group(), heroBody = new THREE.Group();
    var bean = new THREE.Mesh(cached('pfBean', function () { var s = new THREE.SphereGeometry(0.02, 32, 22); s.scale(1, 1.18, 1); s.translate(0, 0.0236, 0); return s; }), clay);
    heroBody.add(bean);
    var eyeD = B.own(std('#111113', 0.3, 0, { envMapIntensity: 1 })), heroEyeG = cached('pfHeroEye', function () { var s = new THREE.SphereGeometry(0.0034, 14, 10); s.scale(0.7, 1.25, 0.8); return s; });
    [-1, 1].forEach(function (s) { var e = new THREE.Mesh(heroEyeG, eyeD); e.position.set(0.0178, 0.028, s * 0.0062); heroBody.add(e); });
    var cap = new THREE.Mesh(cached('pfCap', function () { var s = new THREE.SphereGeometry(0.0206, 28, 12, 0, TAU, 0, PI * 0.42); s.scale(1, 1.1, 1); s.translate(0, 0.0275, 0); var brim = new THREE.CylinderGeometry(0.013, 0.013, 0.0022, 24, 1, false, -PI / 2, PI); brim.scale(1.25, 1, 1.2); brim.translate(0.014, 0.034, 0); return merge([s.toNonIndexed(), brim.toNonIndexed()]); }), blue);
    heroBody.add(cap);
    var feet = [-1, 1].map(function (s) { var f = new THREE.Mesh(feetG, dark); f.position.set(0, 0.0025, s * 0.009); heroBody.add(f); return f; });
    hero.add(heroBody); inner.add(hero);
    shadowsOn(inner, true, true);
    flag.receiveShadow = false;
    var H = {};
    function update(t) {
      t = Math.max(0, t || 0);
      var ph = t % HERO_PERIOD;
      heroAt(ph, H);
      var seg = HERO_PATH[H.seg], y = H.y;
      if (H.seg === 5) y += Math.sin(t * 2.4) * 0.004;
      hero.position.set(H.x, y, 0);
      // squash on take-off and landing, stretch in the air
      var sq = 1;
      if (H.type === 'jump') sq = 1 + 0.12 * Math.sin(PI * H.k) - (H.k > 0.92 ? 0.15 * (H.k - 0.92) / 0.08 : 0);
      else if (H.type === 'hold' || H.type === 'run') { var since = ph - seg[0]; if (since < 0.14 && H.seg > 0) sq = 1 - 0.16 * Math.sin(PI * since / 0.14); }
      heroBody.scale.set(1 / Math.sqrt(sq), sq, 1 / Math.sqrt(sq));
      var run = H.type === 'run';
      feet[0].position.x = run ? Math.sin(t * 26) * 0.006 : 0; feet[1].position.x = run ? -Math.sin(t * 26) * 0.006 : 0;
      heroBody.rotation.z = H.type === 'jump' ? -0.15 * Math.sin(PI * H.k) : run ? -0.08 : 0;
      // appear / vanish around the loop seam
      var vis = Math.min(smooth(0.0, 0.3, ph), 1 - smooth(5.9, 6.3, ph));
      hero.scale.setScalar(Math.max(0.001, vis) * 1.18);
      // ? block bump at the top of the bonk jump
      var bump = Math.max(0, Math.sin(PI * sat((ph - 1.02) / 0.22)));
      qb.position.y = 0.03 + 0.012 * bump;
      // coins: spin; collected as the hero passes (pop up, shrink); the block coin pops out on the bump
      coins.forEach(function (c, i) {
        var cx = coinXY[i][0], cy = coinXY[i][1];
        var tHit = -1;
        if (i < 4) { // time the hero is nearest
          for (var k = 0; k < HERO_PATH.length; k++) { var s = HERO_PATH[k]; if (s[2] === 'jump' && cx >= Math.min(s[3], s[5]) && cx <= Math.max(s[3], s[5])) { tHit = s[0] + (s[1] - s[0]) * (cx - s[3]) / (s[5] - s[3]); break; } }
          var since = ph - tHit;
          var pop = since > 0 ? ease(since / 0.35) : 0;
          c.position.set(cx, cy + 0.035 * pop, 0); c.scale.setScalar(Math.max(0.001, 1 - pop));
          c.rotation.y = t * 3 + i * 0.7 + pop * 10;
        } else {
          var since2 = ph - 1.05, k2 = since2 > 0 ? sat(since2 / 0.55) : 0;
          c.visible = since2 > 0 && k2 < 1;
          c.position.set(cx, 0.06 + 0.07 * Math.sin(PI * k2 * 0.8), 0); c.scale.setScalar(1 - smooth(0.7, 1, k2));
          c.rotation.y = t * 14;
        }
      });
      // flag slides down with the hero, then back up after the respawn
      var fl = H.seg === 11 ? easeInOut(H.k) : (ph >= 5.1 && ph < 6.3 ? 1 : 0);
      if (ph >= 5.6) fl = 1 - smooth(5.6, 6.3, ph);
      flag.position.y = GY + TL + poleH - 0.012 - fl * (poleH - 0.07);
      var fp = flagG.attributes.position.array;
      for (var v = 0; v < fp.length; v += 3) { var u = (flagBase[v] - 0.003) / 0.075; fp[v + 2] = Math.sin(flagBase[v] * 70 - t * 6) * 0.006 * u; }
      flagG.attributes.position.needsUpdate = true; flagG.computeVertexNormals();
      // enemy patrols between the pipe and the flag
      var e = fract(t / 4.2), dir = e < 0.5 ? 1 : -1, ex = lerp(0.285, 0.375, e < 0.5 ? easeInOut(e * 2) : easeInOut((1 - e) * 2));
      foe.position.x = ex; foe.rotation.y = dir > 0 ? 0 : PI;
      foeFeet[0].position.x = Math.sin(t * 14) * 0.004; foeFeet[1].position.x = -Math.sin(t * 14) * 0.004;
      foeBody.position.y = Math.abs(Math.sin(t * 14)) * 0.0015;
      plat.position.y = -0.09 + Math.sin(t * 2.4) * 0.004;
    }
    update(1.1);
    var g = centred(inner, 'platformer');
    g.userData.update = update; g.userData.kind = 'platformer'; g.userData.dispose = B.dispose(g); g.userData.instanced = true;
    update(o.t || 0);
    return g;
  };

  // =============================================================================================
  // 9. ROCKET: clay body, dark fins, an exhaust of points
  // =============================================================================================
  var _dotTex = null;
  function dotTex() {
    if (_dotTex) return _dotTex;
    var c = newCanvas(64, 64, 1), x = c.ctx, g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.45, 'rgba(255,255,255,0.9)'); g.addColorStop(0.75, 'rgba(255,255,255,0.25)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.fillRect(0, 0, 64, 64);
    _dotTex = canvasTex(c.canvas); _dotTex.userData = { shared: true };
    return _dotTex;
  }
  MODELS.rocket = function (opts) {
    var THREE = T(), o = opts || {}, B = owner();
    var inner = new THREE.Group(), R = 0.046, R2 = 0.04;
    // booster + upper stage + tangent-ogive nose, one lathe
    var body = new THREE.Mesh(cached('rocketBody2', function () {
      var p = [[0, 0.0], [0.034, 0.0], [0.041, 0.008], [R, 0.026], [R, 0.3]];
      p.push([R, 0.306], [R2 + 0.0015, 0.322], [R2, 0.33], [R2, 0.43]);      // interstage taper
      var L = 0.15, rho = (R2 * R2 + L * L) / (2 * R2);
      for (var i = 1; i <= 22; i++) {
        var x = L * (1 - i / 22);                                            // distance from the tip
        var r = Math.sqrt(Math.max(0, rho * rho - (L - x) * (L - x))) + R2 - rho;
        p.push([Math.max(0, r), 0.43 + (L - x)]);
      }
      p[p.length - 1] = [0, 0.43 + L];
      p.splice(p.length - 1, 0, [0.0016, 0.43 + L - 0.0012]);               // a softened tip
      return lathe(p, 56, 24);
    }), B.own(mat('clay')));
    inner.add(body);
    var dark = B.own(mat('dark'));
    // a dark interstage ring, and a dark band at the base of the nose
    var band = new THREE.Mesh(cached('rocketBand2', function () { return lathe([[R + 0.0005, 0.288], [R + 0.0011, 0.2895], [R + 0.0011, 0.3045], [R + 0.0005, 0.306]], 56, 30); }), dark);
    inner.add(band);
    var ports = new THREE.Group();
    var portG = cached('rocketPort2', function () { var c = new THREE.CylinderGeometry(0.0072, 0.0072, 0.004, 28); c.rotateX(PI / 2); return c; });
    var rimG = cached('rocketRim2', function () { return new THREE.TorusGeometry(0.0078, 0.0013, 10, 32); });
    var glassM = B.own(std('#0c0d0f', 0.1, 0, { envMapIntensity: 1.5 })), rimM = B.own(mat('metal'));
    [0.39, 0.364].forEach(function (y) {
      var pt = new THREE.Mesh(portG, glassM); pt.position.set(0, y, R2 - 0.0008); ports.add(pt);
      var rm = new THREE.Mesh(rimG, rimM); rm.position.set(0, y, R2 + 0.0004); ports.add(rm);
    });
    inner.add(ports);
    // fins
    var finG = cached('rocketFin2', function () {
      var s = new THREE.Shape(); s.moveTo(0, 0.0); s.lineTo(0.046, -0.026); s.quadraticCurveTo(0.054, -0.03, 0.054, -0.022); s.lineTo(0.05, 0.02); s.quadraticCurveTo(0.02, 0.07, 0, 0.11); s.closePath();
      var e = new THREE.ExtrudeGeometry(s, { depth: 0.0032, bevelEnabled: true, bevelThickness: 0.0014, bevelSize: 0.0014, bevelSegments: 3, curveSegments: 10 });
      e.translate(0, 0, -0.0016); return crease(e, 50);
    });
    for (var f = 0; f < 4; f++) {
      var fin = new THREE.Mesh(finG, dark), a = f * PI / 2 + PI / 4;
      fin.rotation.y = a; fin.position.set(Math.cos(-a) * (R - 0.003), 0.022, Math.sin(-a) * (R - 0.003)); inner.add(fin);
    }
    // engine bell
    var bell = new THREE.Mesh(cached('rocketBell2', function () { return lathe([[0.013, 0.0], [0.016, -0.004], [0.024, -0.022], [0.031, -0.04], [0.0295, -0.0405], [0.022, -0.025], [0.014, -0.006], [0.011, 0]], 44, 50); }),
      B.own(std('#3a3a3d', 0.32, 0.85, { envMapIntensity: 1.1, side: THREE.DoubleSide })));
    inner.add(bell);
    shadowsOn(inner, true, true);
    // flame: the app's own sketch material, a translucent blue cone that breathes
    var flameM = B.own((window.ORB && ORB.mats && ORB.mats.sketch) ? ORB.mats.sketch() : unlit(C.blue, { transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide }));
    flameM.opacity = 0.42;
    var flame = new THREE.Mesh(cached('rocketFlame', function () {
      var p = []; for (var i = 0; i <= 24; i++) { var k = i / 24; p.push([0.027 * Math.pow(Math.sin(PI * Math.min(1, k * 1.15 + 0.08)), 0.7) * (1 - k * 0.6), -k]); }
      p.push([0, -1]);
      var g = new THREE.LatheGeometry(p.map(function (q) { return new THREE.Vector2(q[0], q[1]); }), 40); return g;
    }), flameM);
    flame.position.y = -0.038; flame.renderOrder = 4; flame.castShadow = false; flame.userData.morph = false; inner.add(flame);
    // exhaust points
    var NP = o.particles || 1100, pos = new Float32Array(NP * 3), col = new Float32Array(NP * 3);
    var pg = B.own(new THREE.BufferGeometry());
    pg.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    pg.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    var pm = B.own(new THREE.PointsMaterial({ size: 0.0085, map: dotTex(), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true }));
    pm.toneMapped = false;
    var plume = new THREE.Points(pg, pm); plume.frustumCulled = false; plume.name = 'exhaust'; plume.userData.morph = false;
    inner.add(plume);
    var W = lin('#ffffff'), Bl = lin(C.blue), seeds = new Float32Array(NP * 4);
    for (var i = 0; i < NP; i++) { seeds[i * 4] = hash(i * 1.37); seeds[i * 4 + 1] = hash(i * 2.11 + 5); seeds[i * 4 + 2] = hash(i * 3.7 + 9); seeds[i * 4 + 3] = hash(i * 0.73 + 2); }
    var solid = [body, band, ports, bell].concat(inner.children.filter(function (c) { return c.geometry === finG; }));
    solid.forEach(function (c) { c.userData.x0 = c.position.x; });
    function update(t) {
      t = Math.max(0, t || 0);
      var thr = ease(t / 0.8);
      for (var i = 0; i < NP; i++) {
        var s0 = seeds[i * 4], s1 = seeds[i * 4 + 1], s2 = seeds[i * 4 + 2], s3 = seeds[i * 4 + 3];
        var life = 0.5 + 0.35 * s1, tt = t + s0 * life, cyc = Math.floor(tt / life), age = (tt - cyc * life) / life;
        var h1 = hash(i * 7.1 + cyc * 13.3), h2 = hash(i * 3.3 + cyc * 5.9);
        var a = h1 * TAU, len = (0.34 + 0.14 * s2) * thr;
        var r = (0.006 + 0.016 * age + 0.05 * Math.pow(age, 2.2) * (0.4 + h2)) * Math.sqrt(h2 * 0.8 + 0.2) * thr;
        var y = -0.04 - Math.pow(age, 0.85) * len - 0.012 * s3 * age;
        var wob = Math.sin(t * 9 + i) * 0.004 * age * age;
        pos[i * 3] = Math.cos(a) * r + wob; pos[i * 3 + 1] = y; pos[i * 3 + 2] = Math.sin(a) * r;
        var cool = smooth(0.05, 0.5, age), fade = Math.pow(1 - age, 1.4) * 0.85 * thr;
        col[i * 3] = lerp(W.r, Bl.r, cool) * fade; col[i * 3 + 1] = lerp(W.g, Bl.g, cool) * fade; col[i * 3 + 2] = lerp(W.b, Bl.b, cool) * fade;
      }
      pg.attributes.position.needsUpdate = true; pg.attributes.color.needsUpdate = true;
      var fl = 1 + 0.08 * Math.sin(t * 31) + 0.05 * Math.sin(t * 47 + 1);
      flame.scale.set(fl * thr + 0.001, (0.16 + 0.03 * Math.sin(t * 23)) * thr + 0.001, fl * thr + 0.001);
      // the faint shudder of thrust, and a slow roll
      var sh = 0.0005 * thr * Math.sin(t * 53);
      solid.forEach(function (c) { c.position.x = c.userData.x0 + sh; });
      inner.rotation.y = t * 0.25;
    }
    var g = centred(inner, 'rocket', [plume, flame]);
    g.userData.update = update; g.userData.kind = 'rocket'; g.userData.dispose = B.dispose(g);
    g.userData.size = [0.15, 0.62, 0.15]; g.userData.plume = 0.4;
    update(o.t == null ? 1.2 : o.t);
    return g;
  };

  // =============================================================================================
  // 10. DRONE SWARM: thirty quadcopters flowing between formations
  // =============================================================================================
  function droneGeo(part) {
    return cached('drone|' + part, function () {
      var THREE = T(), arm = 0.024, list = [];
      if (part === 'body') {
        list.push(rbox(0.022, 0.0075, 0.026, 0.0032, 3));
        var top = rbox(0.012, 0.003, 0.014, 0.0012, 2); top.translate(0, 0.0045, -0.002); list.push(top);
      } else if (part === 'frame') {
        [PI / 4, -PI / 4].forEach(function (a) { var b = rbox(arm * 2 * 1.02, 0.0028, 0.0034, 0.0012, 2); b.rotateY(a); list.push(b); });
        [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(function (s) {
          var px = s[0] * arm * Math.SQRT1_2, pz = s[1] * arm * Math.SQRT1_2;
          var m = new THREE.CylinderGeometry(0.0034, 0.0034, 0.0052, 10); m.translate(px, 0.0018, pz); list.push(m);
          var ring = new THREE.TorusGeometry(0.0118, 0.0009, 4, 24); ring.rotateX(PI / 2); ring.translate(px, 0.003, pz); list.push(ring);
        });
      } else if (part === 'rotor') {
        var d = new THREE.CircleGeometry(0.0108, 20); d.rotateX(-PI / 2); return d;
      } else if (part === 'led') { return new THREE.SphereGeometry(0.0016, 8, 6); }
      return merge(list.map(function (q) { return q.index ? q.toNonIndexed() : q; }));
    });
  }
  MODELS.droneSwarm = function (opts) {
    var THREE = T(), o = opts || {}, B = owner(), N = o.count || 24, DS = o.droneScale || 1.5, GR = Math.ceil(N / 6);
    var inner = new THREE.Group();
    var bodies = new THREE.InstancedMesh(droneGeo('body'), B.own(std('#ebe7e1', 0.55, 0, { envMapIntensity: 0.6 })), N);
    var frames = new THREE.InstancedMesh(droneGeo('frame'), B.own(std('#1c1c1e', 0.4, 0, { envMapIntensity: 0.9 })), N);
    var rotors = new THREE.InstancedMesh(droneGeo('rotor'), B.own(new THREE.MeshBasicMaterial({ color: lin('#b9c3cc'), transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide })), N * 4);
    var leds = new THREE.InstancedMesh(droneGeo('led'), B.own(unlit(C.blue)), N);
    rotors.material.toneMapped = false; rotors.userData.morph = false; leds.userData.morph = false;
    bodies.castShadow = frames.castShadow = true; bodies.receiveShadow = frames.receiveShadow = true;
    [bodies, frames, rotors, leds].forEach(function (m) { m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; inner.add(m); });
    var arm = 0.024 * Math.SQRT1_2, rotorOff = [[arm, arm], [arm, -arm], [-arm, arm], [-arm, -arm]];
    function form(f, i, t, out) {
      var k = i / N;
      if (f === 0) { var a = k * TAU + t * 0.25; out.set(Math.cos(a) * 0.4, 0.035 * Math.sin(3 * a + t * 1.4), Math.sin(a) * 0.4); }
      else if (f === 1) { var c = i % 6, r = Math.floor(i / 6); var x = (c - 2.5) * 0.13; out.set(x, (r - (GR - 1) / 2) * 0.13, 0.06 * Math.sin(x * 9 + t * 2.2)); }
      else if (f === 2) { var a2 = k * TAU * 2 + t * 0.6; out.set(Math.cos(a2) * 0.2, (k - 0.5) * 0.62, Math.sin(a2) * 0.2); }
      else { var y = 1 - 2 * (i + 0.5) / N, rr2 = Math.sqrt(1 - y * y), th = i * 2.39996 + t * 0.35; out.set(Math.cos(th) * rr2 * 0.3, y * 0.3, Math.sin(th) * rr2 * 0.3); }
      return out;
    }
    var HOLD = 2.3, MOVE = 1.5, PER = HOLD + MOVE, NF = 4;
    var A = new THREE.Vector3(), Bv = new THREE.Vector3(), P0 = new THREE.Vector3(), P1 = new THREE.Vector3();
    function posAt(i, t, out) {
      var cyc = Math.floor(t / PER), ph = t - cyc * PER, f0 = cyc % NF, f1 = (cyc + 1) % NF;
      form(f0, i, t, A);
      var delay = (i / N) * 0.55, k = easeInOut(sat((ph - HOLD + 0.35 - delay) / (MOVE - 0.2)));
      if (k > 0) { form(f1, i, t, Bv); A.lerp(Bv, k); A.y += Math.sin(PI * k) * 0.05; }
      // arrive: the swarm unfolds from a tight cluster
      var intro = easeInOut(sat(t / 1.6));
      if (intro < 1) { out.set(Math.cos(i * 2.4) * 0.04, (i / N - 0.5) * 0.06, Math.sin(i * 2.4) * 0.04).lerp(A, intro); }
      else out.copy(A);
      out.y += Math.sin(t * 2.1 + i * 1.3) * 0.004;
      return out;
    }
    var dm = new THREE.Object3D(), rm = new THREE.Matrix4(), off = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
    function update(t) {
      t = Math.max(0, t || 0);
      for (var i = 0; i < N; i++) {
        posAt(i, t, P0); posAt(i, t + 0.05, P1);
        var vx = (P1.x - P0.x) / 0.05, vz = (P1.z - P0.z) / 0.05;
        dm.position.copy(P0);
        e.set(clamp(vz * 0.55, -0.45, 0.45), 0, clamp(-vx * 0.55, -0.45, 0.45));
        dm.rotation.copy(e); dm.scale.setScalar(DS); dm.updateMatrix();
        bodies.setMatrixAt(i, dm.matrix); frames.setMatrixAt(i, dm.matrix);
        for (var r = 0; r < 4; r++) { off.makeTranslation(rotorOff[r][0], 0.0058, rotorOff[r][1]); rm.multiplyMatrices(dm.matrix, off); rotors.setMatrixAt(i * 4 + r, rm); }
        off.makeTranslation(0, 0.0005, 0.0131); rm.multiplyMatrices(dm.matrix, off); leds.setMatrixAt(i, rm);
      }
      bodies.instanceMatrix.needsUpdate = frames.instanceMatrix.needsUpdate = rotors.instanceMatrix.needsUpdate = leds.instanceMatrix.needsUpdate = true;
      rotors.material.opacity = 0.12 + 0.05 * Math.sin(t * 40);
    }
    update(3.0);
    var g = centred(inner, 'droneSwarm');
    inner.position.set(0, 0, 0);
    g.userData.size = [0.9, 0.7, 0.9];
    g.userData.update = update; g.userData.kind = 'droneSwarm'; g.userData.dispose = B.dispose(g); g.userData.instanced = true;
    update(o.t || 0);
    return g;
  };

  // =============================================================================================
  // 11. GLOBE: dot-matrix continents, flights arcing between cities
  // =============================================================================================
  var LAND = [
    // North America
    [[-166, 68], [-156, 71.3], [-141, 69.7], [-130, 70], [-115, 68.5], [-105, 68.5], [-95, 71.5], [-94, 64], [-93, 59], [-88, 56.5], [-82, 55], [-79.5, 51.5], [-78.5, 55], [-77, 60], [-78, 62.5],
     [-72, 62], [-65, 60], [-62, 57], [-56, 53], [-59, 48], [-64, 44], [-70, 43], [-70.5, 41.5], [-74, 40.5], [-76, 37], [-75.5, 35.2], [-81, 31.5], [-80.2, 27], [-80.4, 25.2], [-81.8, 26.5], [-82.7, 28],
     [-84, 30], [-88, 30.4], [-90, 29.2], [-94, 29.6], [-97.2, 27.5], [-97.5, 24], [-97.8, 22], [-96, 19], [-94.5, 18.2], [-91, 18.8], [-90.5, 21], [-87, 21.5], [-88, 16], [-84, 15.8], [-83.5, 11],
     [-81.5, 9], [-79, 9.4], [-77.5, 8.5], [-80, 7.4], [-83, 8.2], [-85.7, 10], [-87.5, 13], [-91.5, 14], [-94.5, 16], [-97, 15.8], [-101, 17.3], [-105.5, 20], [-105.5, 22.8], [-109.5, 25], [-112, 29],
     [-114.6, 31.5], [-113, 29], [-111, 25.5], [-109.9, 23], [-112, 24.8], [-114, 28], [-116.5, 31.5], [-117.2, 32.7], [-120.5, 34.5], [-122.5, 37.5], [-124.2, 40.5], [-124, 46], [-124.7, 48.4],
     [-123, 49], [-127.5, 50.5], [-130, 54.5], [-133, 57.5], [-137, 58.8], [-141, 60], [-146, 60.8], [-150, 59.5], [-154, 57.5], [-158, 56.5], [-162, 55], [-164.5, 54.5], [-160, 58.5], [-162, 59.8],
     [-165, 62], [-164.5, 63.2], [-161, 64.4], [-166, 65.3], [-168, 65.6]],
    // Greenland
    [[-73, 78], [-67, 80.5], [-55, 82.3], [-35, 83.5], [-20, 82], [-12, 81], [-18, 77], [-19, 72], [-22, 70.3], [-26, 68.4], [-32, 68], [-40, 65], [-43, 60], [-48, 61], [-51, 64], [-53.5, 67], [-54, 70], [-56, 72.5], [-58, 75.5], [-66, 76.2]],
    // Arctic Canada
    [[-80, 73.5], [-72, 71.7], [-68, 70], [-66, 67], [-62, 66.5], [-65, 63], [-72, 63.5], [-77, 64.5], [-74, 67], [-82, 69.5], [-90, 72.5]],
    [[-120, 72], [-105, 73.5], [-98, 77], [-90, 80.5], [-70, 82.8], [-62, 82], [-78, 77], [-90, 74.5], [-100, 70.5], [-115, 70.5]],
    // South America
    [[-77, 8.6], [-75.5, 10.8], [-71.5, 12.4], [-70, 11.5], [-66, 10.6], [-62, 10.7], [-60, 8.4], [-57, 6], [-52, 5], [-50, 1.8], [-48.5, -1], [-44, -2.5], [-40, -2.9], [-35.2, -5.4], [-35, -9], [-37, -12.5],
     [-39, -15.5], [-39.5, -19], [-41, -22.5], [-44.5, -23.2], [-48.5, -26.5], [-48.7, -28.5], [-51, -31], [-53.5, -34.2], [-57, -34.5], [-57.5, -37.5], [-62, -39], [-65, -41], [-63.7, -42.5], [-65.5, -45],
     [-67.5, -46.5], [-66, -48], [-69, -51], [-68.5, -52.5], [-70, -53.5], [-72.5, -53.2], [-74.5, -51], [-75.3, -47], [-73.6, -43.5], [-73.5, -40], [-73.2, -37], [-71.6, -33], [-71.4, -28], [-70.4, -23],
     [-70.2, -18.5], [-75, -15.5], [-76.3, -13.5], [-79.4, -7.8], [-81.2, -5.8], [-80.3, -3.4], [-80, 0], [-78.8, 1.5], [-77.4, 4], [-77.3, 6.5]],
    // Africa
    [[-5.9, 35.8], [-2, 35.1], [3, 36.8], [10.2, 37.2], [11, 35.5], [10.2, 33.7], [15.2, 32.3], [19.5, 30.4], [20.2, 32.2], [25, 32], [29.1, 30.9], [32.3, 31.3], [34, 27.5], [35.5, 23.8], [37.3, 18.5],
     [38.6, 17.9], [39.7, 15.1], [41.6, 13.4], [43.3, 11.5], [47, 11.1], [51.2, 11.8], [51, 10.5], [49.8, 7.5], [48, 4.6], [45.5, 2], [42, -1], [40.2, -2.8], [39.2, -4.7], [38.8, -6.5], [39.5, -10.5],
     [40.5, -11.5], [40.6, -15], [36.9, -17.8], [35.3, -22.2], [35.5, -24], [32.9, -26], [32.6, -28.5], [31, -29.9], [28, -33], [25.6, -33.9], [22.6, -33.9], [20, -34.8], [18.4, -34.2], [18.2, -31.5],
     [17.2, -29], [15.2, -26.7], [14.5, -22.8], [13.3, -20.9], [11.8, -17.3], [11.7, -15.8], [12.4, -13.5], [13.6, -11.5], [13.2, -9], [12, -5.5], [9.6, -2.1], [9.3, 0.6], [9.8, 3], [8.7, 4.4], [6.1, 4.3],
     [4.3, 6.4], [1.5, 6.1], [-2, 4.8], [-4.8, 5.2], [-7.5, 4.4], [-11.5, 6.9], [-13.3, 8.8], [-15.2, 11], [-16.7, 12.4], [-17.5, 14.7], [-16.5, 16.2], [-16.1, 18.5], [-16.9, 21.3], [-15, 24.5],
     [-13.2, 27.4], [-9.8, 29.9], [-9.5, 32.5], [-6.8, 34.1]],
    [[49.3, -12], [50.4, -15.5], [49.6, -17], [48, -22], [47.1, -24.9], [45.2, -25.5], [43.6, -23.5], [43.3, -21.8], [44.3, -18], [44, -16.8], [46.3, -15.7], [48, -13.5]],
    // Eurasia
    [[-5.6, 36], [-9, 37], [-8.8, 42.8], [-9.2, 43.2], [-1.5, 43.5], [-1.2, 46], [-4.5, 47.8], [-1.5, 48.7], [1.5, 50.2], [4, 51.5], [5, 53.4], [8.6, 53.9], [8.1, 55.5], [8.6, 57.1], [10.6, 57.7],
     [10.3, 56.2], [11, 54.4], [14, 54], [18.5, 54.7], [21, 55.6], [21.1, 57], [24, 57.3], [23.5, 59.3], [28, 59.6], [29.8, 60], [25, 60.2], [22.5, 60.2], [21.5, 61.5], [21.3, 63], [23.2, 64],
     [25.4, 65.2], [22.4, 65.8], [21, 64.5], [19.5, 63.4], [17.4, 62.3], [17.2, 60.7], [18.8, 59.8], [16.7, 57.4], [16, 56.2], [14.2, 55.4], [12.8, 55.7], [11.8, 58.2], [10.6, 59.1], [8, 58.1],
     [5.6, 58.9], [5, 61.8], [7, 63], [10, 64.5], [13, 67.5], [15.5, 68.9], [19, 70.2], [23.5, 71], [28, 71.1], [31, 70.3], [33, 69.3], [36, 69], [41, 67.5], [44, 68.5], [53, 68.4], [58, 68.9],
     [60.5, 69.8], [66, 69.3], [69, 72.8], [80, 73.5], [87, 75.2], [98, 76.5], [104.3, 77.7], [113, 75.8], [113.4, 73.4], [128, 73], [131, 71], [139, 71.5], [150, 71.5], [160, 69.6], [170, 70],
     [180, 69], [186, 66.5], [190, 65.8], [182, 65], [179, 62.5], [173, 61.5], [170, 60], [163.5, 59.8], [162, 57.8], [163, 56], [160, 53], [156.7, 51], [156, 53.5], [155.5, 57.5], [157, 58],
     [152, 59.2], [143, 59.3], [137.5, 54], [141, 53], [141.3, 48.5], [138, 47], [135, 43.5], [131.8, 43], [129.7, 40.8], [129.4, 37], [129, 35.2], [126.4, 34.5], [126.2, 37.3], [125.1, 37.8],
     [124.7, 39.6], [122, 40.5], [119.5, 39.5], [117.7, 39], [118.9, 37.4], [122.5, 37.3], [120, 36], [119.2, 34.5], [121, 32], [121.9, 30.9], [122, 29.5], [119.6, 25.5], [116.5, 22.9],
     [113.5, 22.2], [110.5, 21], [110, 20.3], [108.5, 21.6], [106.6, 20.2], [105.7, 18.8], [108.8, 15.4], [109.3, 12], [107, 10.5], [104.8, 8.6], [104.5, 10.5], [102.8, 12.2], [100.9, 13.4],
     [100, 12], [99.2, 9.2], [100.3, 7], [101.3, 6.9], [103.4, 4.6], [103.5, 1.4], [101.3, 2.8], [100.3, 5], [98.3, 8], [98.5, 10], [98.6, 13.5], [97.7, 16.5], [94.4, 16], [94.2, 18.8], [92.3, 20.7],
     [91.8, 22.3], [90.5, 22], [88, 21.8], [86.9, 21], [85, 19.3], [82.3, 16.6], [80.2, 15.2], [80.3, 13], [79.8, 10.3], [77.5, 8.1], [76.3, 9.5], [75, 12.7], [73.4, 16], [72.8, 19.3], [72.7, 21.4],
     [70.2, 22.6], [68.8, 23.6], [66.8, 25.3], [61.6, 25.2], [57.3, 25.8], [56.4, 27.1], [54, 26.6], [51.6, 27.8], [50, 30.2], [48, 30], [48.5, 28.5], [50.2, 26.2], [51.6, 24.2], [54, 24.1],
     [56, 26.1], [56.4, 24.5], [58.6, 23.6], [59.8, 22.4], [58.5, 20.4], [57.7, 19], [55, 17], [52.2, 15.6], [48.7, 14], [45, 12.8], [43.5, 12.7], [42.8, 15.2], [42.7, 16.6], [41.2, 19.6],
     [39.2, 21.5], [38.4, 23.8], [36.7, 25.9], [35.1, 28.1], [34.9, 29.5], [34.2, 31.2], [34.9, 32.8], [35.9, 35.2], [36.2, 36.6], [34.6, 36.8], [32, 36.3], [30.5, 36.5], [28.2, 36.7], [27.3, 37.9],
     [26.3, 39.4], [26.2, 40.6], [26, 40.8], [24, 40.7], [22.6, 40.3], [23.2, 38], [22.2, 36.5], [21.2, 37.8], [19.5, 40.5], [19.4, 41.8], [16, 43.5], [13.7, 45.6], [12.3, 45.3], [12.4, 44],
     [14.4, 42], [16.2, 41.3], [18.5, 40.1], [17, 39], [16.6, 38], [15.6, 38], [15.7, 40], [14, 40.9], [12, 41.9], [10.5, 43.5], [8.8, 44.4], [7.5, 43.8], [5.5, 43.2], [3.2, 43.1], [3.2, 42],
     [0.8, 41], [-0.3, 39.4], [0.2, 38.7], [-0.7, 37.6], [-2.1, 36.7], [-4.4, 36.7]],
    // islands
    [[-5.7, 50], [-3, 50.6], [1.3, 51.2], [1.7, 52.7], [0.2, 53.5], [-0.3, 54.5], [-1.6, 55.6], [-2.1, 57.1], [-1.8, 57.6], [-4, 57.6], [-3, 58.6], [-5, 58.6], [-6.2, 57.5], [-5.6, 56.3], [-4.9, 55], [-3, 54.9], [-3.4, 54.3], [-3, 53.4], [-4.6, 53.3], [-4.2, 52.3], [-5.2, 51.7], [-3.4, 51.4]],
    [[-6, 52], [-6.2, 53.9], [-5.6, 54.6], [-7.3, 55.3], [-8.5, 54.4], [-10, 53.6], [-9.9, 51.7], [-8.2, 51.7]],
    [[-22.5, 63.9], [-24, 65.5], [-22, 66.4], [-17, 66.2], [-14.5, 65.4], [-13.6, 64.9], [-15, 64.3], [-18.7, 63.4]],
    [[129.7, 33.2], [131, 34.4], [132.9, 35.5], [136, 35.7], [136.9, 37.3], [139.5, 38.2], [140, 40.5], [141.4, 41.4], [141.9, 39.5], [141, 38], [140.9, 36.5], [140.3, 35.1], [139.1, 34.9], [137, 34.6], [135.2, 33.8], [134.3, 33.5], [132.5, 32.8], [131.7, 31.4], [130.5, 31.1]],
    [[140, 41.5], [141, 43.2], [141.6, 45.4], [143, 44.4], [145.5, 43.3], [143.3, 42], [141.2, 41.8]],
    [[79.9, 6.1], [81.8, 6.9], [81.3, 8.6], [80, 9.8]],
    [[120.2, 22.5], [120.9, 25.2], [121.9, 25], [121, 22]],
    [[120.6, 18.5], [122.3, 18.4], [122, 16.2], [121.4, 13.8], [120.6, 14.4], [119.8, 16.3]],
    [[122, 7], [126.5, 7], [126.2, 9.3], [125.4, 9.8], [123.5, 8.6]],
    [[95.3, 5.6], [97.5, 5.2], [100.4, 2.2], [104.5, -1.4], [106, -3.2], [105.8, -5.8], [104.5, -5.8], [102.3, -4], [100.3, -0.9], [98.6, 1.7]],
    [[105.2, -6.8], [106.5, -6], [108.3, -6.2], [110.4, -6.9], [112.6, -6.9], [114.5, -7.7], [114.4, -8.6], [110, -8.1], [106.4, -7.4]],
    [[109, -1], [109.6, 1.9], [111.3, 2.5], [113, 3.2], [115.4, 5], [117, 7], [118.6, 5.3], [117.9, 1], [117.5, 0], [116.5, -1.5], [116, -3.8], [114.5, -3.6], [111.7, -3], [110, -1.8]],
    [[119.4, -5.6], [119.5, -3.5], [118.8, -2.7], [119.9, 0.2], [120.5, 1.2], [124.8, 1.5], [121, 0.5], [121.5, -1.9], [123, -4.6], [121.5, -4.7], [120.5, -2.8], [120.3, -5.5]],
    [[131, -1.2], [134, -0.9], [138, -1.6], [141, -2.6], [145, -4.2], [146, -6.4], [147.8, -8], [150.5, -10.5], [147, -10], [143.6, -9], [142.5, -9.3], [140.8, -9.1], [138.5, -8.3], [137.8, -5.3], [135, -4.4], [132.8, -4.1], [131.9, -2.8]],
    // Australia
    [[113.5, -22], [114, -26.5], [115, -29.5], [115, -33.6], [116.6, -35], [118, -35.1], [121, -33.8], [124, -33], [126, -32.3], [129, -31.6], [131.2, -31.5], [134.2, -32.7], [135.9, -34.8], [137.6, -33],
     [138.5, -34.9], [139.7, -37], [141, -38.1], [144, -38.5], [146.3, -39.1], [148.3, -37.8], [150, -37.3], [151.2, -33.9], [153.1, -30.5], [153.5, -28], [153, -25.5], [151, -23.5], [149.5, -22.3],
     [146.2, -19], [145.4, -16], [143.6, -14], [142.5, -10.7], [141.6, -13], [141.5, -16.5], [140, -17.7], [137.7, -16.2], [135.5, -14.9], [136.9, -12.2], [132.6, -11.5], [131, -12.2], [129.5, -14.9],
     [126.6, -14], [125, -15.5], [122.2, -17.4], [121, -19.6], [117, -20.6], [114.2, -21.8]],
    [[144.6, -40.7], [148.3, -40.9], [148, -43.2], [146, -43.6], [145.2, -42.2]],
    [[172.7, -34.4], [174.7, -36.8], [178.5, -37.7], [177.9, -39.2], [176.9, -39.6], [175.2, -41.6], [174.6, -41.3], [173.8, -39.2], [174.6, -38.5]],
    [[172.7, -40.5], [174.2, -41.7], [173.2, -43.5], [171.2, -44.5], [170.6, -45.9], [168.4, -46.6], [166.5, -45.8], [168.1, -44], [170.5, -42.9]],
    [[-84.9, 21.9], [-80, 23.1], [-75, 20.1], [-77.7, 19.9], [-80.5, 21.7]],
    [[-74.4, 18.4], [-72.8, 19.9], [-70, 19.7], [-68.4, 18.5], [-71.4, 17.6]],
    [[-59.3, 47.6], [-55.5, 51.6], [-53, 49], [-52.7, 47.5], [-56, 46.8]],
    [[11, 78], [17, 80.5], [27, 80], [22, 77.5], [15, 77]],
    [[52, 71.5], [56, 73.5], [60, 76.3], [68, 76.8], [60, 74.5], [55, 71]],
    [[142, 46], [143.5, 49], [143, 53.5], [142.5, 54.3], [142, 51]],
    [[12.4, 38], [15.6, 38.3], [15.1, 36.7]],
    // Antarctica
    [[-180, -78], [-158, -78], [-150, -76], [-130, -74], [-100, -73], [-75, -72.5], [-68, -68], [-62, -64.5], [-57, -63.3], [-58, -66], [-62, -70], [-60, -75], [-45, -78], [-30, -77], [-20, -73.5], [0, -70],
     [30, -69.5], [60, -67], [90, -66], [120, -66.5], [150, -68.5], [166, -71], [170, -73], [165, -78], [180, -78], [180, -90], [-180, -90]]
  ];
  var WATER = [
    [[27.5, 42.5], [28, 41.2], [29, 41.2], [31.5, 41.2], [35, 42], [38, 40.9], [41.5, 41.5], [41.7, 42.7], [39.5, 44], [37.5, 44.8], [36.5, 45.3], [35, 44.6], [33.5, 44.5], [32.5, 45.4], [33.5, 46], [31, 46.6], [30, 45.5], [29.6, 45], [28.6, 44], [27.8, 42.8]],
    [[49.5, 46.5], [53, 47], [53, 45.2], [51.3, 44.5], [52.7, 41.7], [54, 40.8], [53.9, 37.3], [51.5, 36.8], [49, 37.6], [49.2, 40.2], [48.6, 41.8], [47.5, 43], [47.3, 44.8]]
  ];
  var CITIES = {
    nyc: [-74, 40.7], lon: [-0.1, 51.5], par: [2.35, 48.9], dxb: [55.3, 25.2], tyo: [139.7, 35.7], sin: [103.8, 1.35], syd: [151.2, -33.9], lax: [-118.2, 34],
    gru: [-46.6, -23.5], los: [3.4, 6.5], bom: [72.9, 19.1], sfo: [-122.4, 37.8], hkg: [114.2, 22.3], jnb: [28, -26.2], mex: [-99.1, 19.4]
  };
  var FLIGHTS = [['nyc', 'lon'], ['lax', 'tyo'], ['lon', 'dxb'], ['dxb', 'sin'], ['sin', 'syd'], ['nyc', 'gru'], ['par', 'los'], ['bom', 'lon'], ['sfo', 'hkg'], ['jnb', 'dxb'], ['mex', 'par'], ['tyo', 'syd']];
  function landDots(R) {
    return cached('globeDots', function () {
      var c = newCanvas(720, 360, 1), x = c.ctx;
      x.fillStyle = '#000'; x.fillRect(0, 0, 720, 360);
      function poly(list, fill) {
        [-360, 0, 360].forEach(function (sh) {
          x.beginPath();
          list.forEach(function (p, i) { var X = (p[0] + 180 + sh) * 2, Y = (90 - p[1]) * 2; if (i) x.lineTo(X, Y); else x.moveTo(X, Y); });
          x.closePath(); x.fillStyle = fill; x.fill();
        });
      }
      LAND.forEach(function (p) { poly(p, '#fff'); });
      WATER.forEach(function (p) { poly(p, '#000'); });
      var data = x.getImageData(0, 0, 720, 360).data, out = [];
      var step = 2.25;
      for (var lat = -84; lat <= 84; lat += step) {
        var n = Math.max(1, Math.round(360 * Math.cos(lat * PI / 180) / step));
        for (var j = 0; j < n; j++) {
          var lon = -180 + (j + (Math.round(lat / step) % 2 ? 0.5 : 0)) * 360 / n;
          var px = Math.floor((lon + 180) * 2) % 720, py = Math.floor((90 - lat) * 2);
          if (data[(py * 720 + px) * 4] > 127) out.push(lon, lat);
        }
      }
      var g = new (T().BufferGeometry)(); g.userData = { dots: out };
      return g;
    }).userData.dots;
  }
  function llv(lon, lat, r, out) {
    var phi = (90 - lat) * PI / 180, th = (lon + 180) * PI / 180;
    out.set(-r * Math.sin(phi) * Math.cos(th), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(th));
    return out;
  }
  MODELS.globe = function (opts) {
    var THREE = T(), o = opts || {}, B = owner(), R = o.radius || 0.3;
    var inner = new THREE.Group(), spin = new THREE.Group();
    inner.add(spin); inner.rotation.z = 0.32; inner.rotation.x = 0.12;
    var ocean = new THREE.Mesh(cached('globeOcean', function () { return new THREE.SphereGeometry(1, 96, 64); }), B.own(std('#141416', 0.6, 0, { envMapIntensity: 0.7 })));
    ocean.scale.setScalar(R); ocean.castShadow = true; ocean.receiveShadow = true; spin.add(ocean);
    var dots = landDots(R), nd = dots.length / 2;
    var dotG = cached('globeDot', function () { return new THREE.CircleGeometry(1, 10); });
    var land = new THREE.InstancedMesh(dotG, B.own(std('#ebe7e1', 0.6, 0, { envMapIntensity: 0.4 })), nd);
    var dm = new THREE.Object3D(), v = new THREE.Vector3(), zero = new THREE.Vector3();
    for (var i = 0; i < nd; i++) {
      llv(dots[i * 2], dots[i * 2 + 1], R * 1.002, v);
      dm.position.copy(v); dm.lookAt(v.clone().multiplyScalar(2)); dm.scale.setScalar(R * 0.0128); dm.updateMatrix();
      land.setMatrixAt(i, dm.matrix);
    }
    land.receiveShadow = true; spin.add(land);
    // flights
    var arcMat = B.own(unlit(C.blue)), headG = cached('globeHead', function () { return new THREE.SphereGeometry(1, 14, 10); });
    var cityMat = B.own(unlit('#f5f5f7')), cityG = cached('globeCity', function () { return new THREE.CircleGeometry(1, 20); });
    var cities = new THREE.InstancedMesh(cityG, cityMat, FLIGHTS.length * 2), cityDm = new THREE.Object3D(), cityN = 0;
    cities.userData.morph = false; spin.add(cities);
    var flights = FLIGHTS.map(function (f, k) {
      var a = llv(CITIES[f[0]][0], CITIES[f[0]][1], 1, new THREE.Vector3()), b = llv(CITIES[f[1]][0], CITIES[f[1]][1], 1, new THREE.Vector3());
      var ang = a.angleTo(b), pts = [];
      for (var j = 0; j <= 48; j++) {
        var u = j / 48, s = Math.sin(ang);
        var p = a.clone().multiplyScalar(Math.sin((1 - u) * ang) / s).add(b.clone().multiplyScalar(Math.sin(u * ang) / s));
        p.normalize().multiplyScalar(R * (1.004 + (0.06 + 0.32 * ang / PI) * Math.sin(PI * u)));
        pts.push(p);
      }
      var curve = new THREE.CatmullRomCurve3(pts);
      var tg = B.own(new THREE.TubeGeometry(curve, 64, R * 0.0062, 6, false));
      var tube = new THREE.Mesh(tg, arcMat); tube.userData.morph = false; spin.add(tube);
      var head = new THREE.Mesh(headG, arcMat); head.scale.setScalar(R * 0.011); spin.add(head);
      var pulse = new THREE.Mesh(ringGeo(), B.own(unlit(C.blue, { transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide })));
      var bp = b.clone().multiplyScalar(R * 1.004); pulse.position.copy(bp); pulse.lookAt(bp.clone().multiplyScalar(2)); spin.add(pulse);
      [a, b].forEach(function (p) { var cp = p.clone().multiplyScalar(R * 1.003); cityDm.position.copy(cp); cityDm.lookAt(cp.clone().multiplyScalar(2)); cityDm.scale.setScalar(R * 0.012); cityDm.updateMatrix(); cities.setMatrixAt(cityN++, cityDm.matrix); });
      return { curve: curve, geo: tg, tube: tube, head: head, pulse: pulse, off: k * 0.83, dur: 1.5 + ang * 0.6 };
    });
    var segIdx = 6 * 6;   // indices per tubular segment
    var PER = 5.2;
    function update(t) {
      t = Math.max(0, t || 0);
      spin.rotation.y = (o.lon0 == null ? -1.6 : o.lon0) + t * 0.09;
      flights.forEach(function (f) {
        var lt = t - f.off * (t < PER ? 0.35 : 1), cyc = PER + 1.2, ph = ((lt % cyc) + cyc) % cyc;
        if (lt < 0) ph = -1;
        var head = ph < 0 ? 0 : ease(ph / f.dur), tail = ph < 0 ? 0 : easeInOut(sat((ph - f.dur * 0.55) / f.dur));
        var a0 = Math.floor(tail * 64), a1 = Math.ceil(head * 64);
        f.geo.setDrawRange(a0 * segIdx, Math.max(0, a1 - a0) * segIdx);
        f.tube.visible = a1 > a0;
        f.head.visible = ph >= 0 && head < 0.999 && head > 0.001;
        if (f.head.visible) f.curve.getPointAt(head, f.head.position);
        var land2 = ph - f.dur;
        var k = land2 > 0 ? sat(land2 / 1.1) : -1;
        f.pulse.visible = k >= 0 && k < 1;
        if (f.pulse.visible) { f.pulse.scale.setScalar(R * (0.012 + 0.06 * ease(k))); f.pulse.material.opacity = 0.7 * (1 - k); }
      });
    }
    update(0);
    var g = centred(inner, 'globe');
    g.userData.update = update; g.userData.kind = 'globe'; g.userData.dispose = B.dispose(g); g.userData.instanced = true;
    update(o.t || 0);
    return g;
  };

  // =============================================================================================
  // 12. BAR CHART: rounded bars rising out of a dark plinth
  // =============================================================================================
  function barParts(w, r) {
    return cached('bar|' + w + '|' + r, function () {
      var THREE = T(), seg = 4, out = [], hw = w / 2 - r;
      // rounded-rect outline with analytic normals (counter-clockwise from +x)
      [[hw, hw, 0], [-hw, hw, PI / 2], [-hw, -hw, PI], [hw, -hw, PI * 1.5]].forEach(function (c) {
        for (var i = 0; i <= seg; i++) { var a = c[2] + i / seg * PI / 2; out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a), Math.cos(a), Math.sin(a)]); }
      });
      var P = [], N = [], I = [], n = out.length;
      for (var i = 0; i < n; i++) { var p = out[i]; P.push(p[0], 0, p[1], p[0], 1, p[1]); N.push(p[2], 0, p[3], p[2], 0, p[3]); }
      for (i = 0; i < n; i++) { var a = i * 2, b = ((i + 1) % n) * 2; I.push(a, a + 1, b + 1, a, b + 1, b); }
      // lid at y = 1 (a fan), so the shaft is a closed volume for the shadow pass
      var c0 = P.length / 3; P.push(0, 1, 0); N.push(0, 1, 0);
      for (i = 0; i < n; i++) { P.push(out[i][0], 1, out[i][1]); N.push(0, 1, 0); }
      for (i = 0; i < n; i++) I.push(c0, c0 + 1 + ((i + 1) % n), c0 + 1 + i);
      var shaft = new THREE.BufferGeometry();
      shaft.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); shaft.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
      shaft.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(P.length / 3 * 2), 2)); shaft.setIndex(I);
      // cap: the upper half of a rounded box of height 2r
      var box = rbox(w, 2 * r + 1e-5, w, r, seg).toNonIndexed(), bp = box.attributes.position, bn = box.attributes.normal, cp = [], cn = [];
      for (var t = 0; t < bp.count; t += 3) {
        if (bp.getY(t) < -1e-6 || bp.getY(t + 1) < -1e-6 || bp.getY(t + 2) < -1e-6) continue;
        for (var k = 0; k < 3; k++) { cp.push(bp.getX(t + k), Math.max(0, bp.getY(t + k)), bp.getZ(t + k)); cn.push(bn.getX(t + k), bn.getY(t + k), bn.getZ(t + k)); }
      }
      var cap = new THREE.BufferGeometry();
      cap.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3)); cap.setAttribute('normal', new THREE.Float32BufferAttribute(cn, 3));
      cap.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(cp.length / 3 * 2), 2));
      var both = new THREE.BufferGeometry(); both.userData = { shaft: shaft, cap: cap };
      return both;
    }).userData;
  }
  var BAR_DATA = [
    [0.32, 0.44, 0.52, 0.48, 0.66, 0.78, 0.92],
    [0.24, 0.3, 0.36, 0.42, 0.4, 0.5, 0.58],
    [0.18, 0.2, 0.26, 0.24, 0.3, 0.34, 0.38],
    [0.1, 0.14, 0.12, 0.18, 0.2, 0.22, 0.26]
  ];
  MODELS.barChart3d = function (opts) {
    var THREE = T(), o = opts || {}, B = owner();
    var inner = new THREE.Group(), COLS = 7, ROWS = 4, w = 0.064, pitch = 0.09, r = 0.008, HMAX = 0.44;
    var PW = COLS * pitch + 0.08, PD = ROWS * pitch + 0.1, PH = 0.03;
    var base = new THREE.Mesh(cached('barBase', function () { return plate(PW, PD, PH, 0.03, 0.005); }), B.own(std('#1c1c1e', 0.45, 0, { envMapIntensity: 0.9 })));
    base.position.y = -PH / 2; base.receiveShadow = true; base.castShadow = true; inner.add(base);
    // engraved grid + month labels on the plinth top
    var gt = cachedTex('barGrid', 640, 400, 2, function (x, W, H) {
      x.fillStyle = '#1c1c1e'; x.fillRect(0, 0, W, H);
      x.fillStyle = 'rgba(255,255,255,0.07)';
      for (var c = 0; c <= COLS; c++) x.fillRect(Math.round(40 + c * (W - 80) / COLS), 26, 1, H - 70);
      for (var rr3 = 0; rr3 <= ROWS; rr3++) x.fillRect(40, Math.round(26 + rr3 * (H - 70) / ROWS), W - 80, 1);
      ['Q1', 'Q2', 'Q3', 'Q4', 'Q1', 'Q2', 'Q3'].forEach(function (s, i) { txt(x, s, 40 + (i + 0.5) * (W - 80) / COLS, H - 22, '600 15px ' + FONT, '#6e6e73', 'center'); });
    });
    var top = new THREE.Mesh(cached('barTop', function () { var p = new THREE.PlaneGeometry(PW - 0.04, PD - 0.04); p.rotateX(-PI / 2); return p; }),
      B.own(new THREE.MeshStandardMaterial({ map: gt.texture, roughness: 0.5, envMapIntensity: 0.6 })));
    top.position.y = 0.0003; top.receiveShadow = true; inner.add(top);
    var P = barParts(w, r), n = COLS * ROWS;
    var m = B.own(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0, envMapIntensity: 0.7 }));
    var shafts = new THREE.InstancedMesh(P.shaft, m, n), caps = new THREE.InstancedMesh(P.cap, m, n);
    var rowCol = [lin(C.blue), lin('#ebe7e1'), lin('#bdb8b1'), lin('#8d8984')];
    for (var i = 0; i < n; i++) { var row = Math.floor(i / COLS); shafts.setColorAt(i, rowCol[row]); caps.setColorAt(i, rowCol[row]); }
    [shafts, caps].forEach(function (im) { im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); im.castShadow = true; im.receiveShadow = false; im.frustumCulled = false; inner.add(im); });
    // bars shadow the plinth but not each other: bar-on-bar shadows came out stair-stepped at shadow-map resolution
    caps.castShadow = false;
    var dm = new THREE.Object3D();
    var CYC = 7;
    function height(row, col, t) {
      var k = Math.floor(t / CYC), ph = (t - k * CYC) / CYC, a = BAR_DATA[row][col], b = BAR_DATA[row][(col + 3 + k) % COLS] * 0.35 + a * 0.65;
      var pa = (k % 2 === 0) ? a : b, pb = (k % 2 === 0) ? b : a;
      var hh = lerp(pa, pb, easeInOut(smooth(0.55, 0.95, ph)));
      var rise = ease((t - 0.1 - col * 0.07 - (ROWS - 1 - row) * 0.05) / 1.1);
      return Math.max(r * 1.05, hh * HMAX * rise);
    }
    function update(t) {
      t = Math.max(0, t || 0);
      for (var row = 0; row < ROWS; row++) for (var col = 0; col < COLS; col++) {
        var i = row * COLS + col, h = height(row, col, t);
        var x = (col - (COLS - 1) / 2) * pitch, z = (row - (ROWS - 1) / 2) * pitch - 0.012;
        dm.position.set(x, 0, z); dm.scale.set(1, Math.max(1e-4, h - r), 1); dm.updateMatrix(); shafts.setMatrixAt(i, dm.matrix);
        dm.position.set(x, h - r, z); dm.scale.set(1, 1, 1); dm.updateMatrix(); caps.setMatrixAt(i, dm.matrix);
      }
      shafts.instanceMatrix.needsUpdate = caps.instanceMatrix.needsUpdate = true;
    }
    update(30);
    var g = centred(inner, 'barChart3d');
    g.userData.update = update; g.userData.kind = 'barChart3d'; g.userData.dispose = B.dispose(g); g.userData.instanced = true;
    update(o.t || 0);
    return g;
  };
  MODELS.barChart = MODELS.barChart3d;

  // =============================================================================================
  // 13. PAVILION: a modernist pavilion as an architect's clay model (1:50)
  // =============================================================================================
  // a thin undulating canopy on slender columns over a plinth, a curved glass room, a pool
  var CAN = { cx: 0.07, cz: -0.015, rx: 0.36, rz: 0.2, th: 0.0026 };
  function canR(th) { return 1 + 0.11 * Math.sin(3 * th + 0.5) + 0.05 * Math.sin(5 * th + 1.3); }
  function canY(x, z, rho) { return 0.074 + 0.017 * Math.sin(9 * x + 0.6) + 0.01 * Math.cos(13 * z + 4 * x) - 0.026 * Math.pow(rho, 3); }
  function canopyGeo(part) {
    return cached('canopy|' + part, function () {
      var THREE = T(), NS = 120, J = 18, P = [], I = [];
      for (var j = 0; j <= J; j++) {
        var rho = j / J;
        for (var i = 0; i < NS; i++) {
          var th = i / NS * TAU, R = canR(th);
          var x = CAN.cx + CAN.rx * R * rho * Math.cos(th), z = CAN.cz + CAN.rz * R * rho * Math.sin(th);
          P.push(x, canY(x, z, rho) - (part === 'under' ? CAN.th : 0), z);
        }
      }
      if (part === 'edge') {
        P = []; var N = [];
        for (var k = 0; k < NS; k++) {
          var t2 = k / NS * TAU, R2 = canR(t2), ex = CAN.cx + CAN.rx * R2 * Math.cos(t2), ez = CAN.cz + CAN.rz * R2 * Math.sin(t2), ey = canY(ex, ez, 1);
          var nx = Math.cos(t2) / CAN.rx, nz = Math.sin(t2) / CAN.rz, nl = Math.hypot(nx, nz);
          P.push(ex, ey, ez, ex, ey - CAN.th, ez); N.push(nx / nl, 0, nz / nl, nx / nl, 0, nz / nl);
          var a = k * 2, b = ((k + 1) % NS) * 2; I.push(a, b, a + 1, b, b + 1, a + 1);
        }
        var eg = new THREE.BufferGeometry();
        eg.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); eg.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); eg.setIndex(I);
        return eg;
      }
      for (j = 0; j < J; j++) for (var q = 0; q < NS; q++) {
        var a0 = j * NS + q, a1 = j * NS + (q + 1) % NS, b0 = (j + 1) * NS + q, b1 = (j + 1) * NS + (q + 1) % NS;
        if (part === 'under') I.push(a0, b0, a1, a1, b0, b1); else I.push(a0, a1, b0, a1, b1, b0);
      }
      var g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setIndex(I); g.computeVertexNormals();
      return g;
    });
  }
  MODELS.pavilion = function (opts) {
    var THREE = T(), o = opts || {}, B = owner();
    var inner = new THREE.Group();
    var clay = B.own(mat('clay'));
    var water = B.own(std('#0c0e11', 0.05, 0, { envMapIntensity: 1.6 }));
    var glass = B.own(new THREE.MeshStandardMaterial({ color: lin('#a9bccb'), roughness: 0.04, metalness: 0, transparent: true, opacity: 0.2, envMapIntensity: 1.6, depthWrite: false, side: THREE.DoubleSide }));
    var mirror = B.own(std('#d6d8db', 0.16, 0.95, { envMapIntensity: 1.25 }));
    var steel = B.own(std('#c7c9cc', 0.25, 0.9, { envMapIntensity: 1.2 }));
    var figM = B.own(std('#8e8e93', 0.6, 0));
    // plinth, steps, pool
    var PW = 0.96, PD = 0.52, PH = 0.034;
    var plinth = new THREE.Mesh(cached('pvPlinth', function () { return plate(PW, PD, PH, 0.03, 0.004); }), clay); plinth.position.y = -PH / 2; inner.add(plinth);
    for (var st = 0; st < 3; st++) {
      var step = new THREE.Mesh(cached('pvStep' + st, function () { return rbox(0.13, PH * (st + 1) / 4, 0.022, 0.0018, 2); }), clay);
      step.position.set(0.12, -PH + PH * (st + 1) / 8, PD / 2 + 0.011 + (2 - st) * 0.022); inner.add(step);
    }
    var pool = new THREE.Mesh(cached('pvPool', function () { return rbox(0.24, 0.004, 0.27, 0.0015, 2); }), water); pool.position.set(-0.33, -0.0012, -0.06); inner.add(pool);
    // canopy: clay above, polished metal beneath, a hairline edge
    var top = new THREE.Mesh(canopyGeo('top'), clay), under = new THREE.Mesh(canopyGeo('under'), mirror), edge = new THREE.Mesh(canopyGeo('edge'), clay);
    inner.add(top, under, edge);
    // columns: slender, scattered, each reaching the sheet above it
    var rnd = rng(31), cols = [];
    for (var tries = 0; tries < 600 && cols.length < 15; tries++) {
      var th = rnd() * TAU, rho = Math.sqrt(rnd()) * 0.86, R = canR(th);
      var x = CAN.cx + CAN.rx * R * rho * Math.cos(th), z = CAN.cz + CAN.rz * R * rho * Math.sin(th);
      var ok = true; for (var c = 0; c < cols.length; c++) if (Math.hypot(cols[c][0] - x, cols[c][1] - z) < 0.075) { ok = false; break; }
      if (ok) cols.push([x, z, canY(x, z, rho) - CAN.th]);
    }
    var colG = cached('pvColumn', function () { var cg = new THREE.CylinderGeometry(0.0013, 0.0013, 1, 8); cg.translate(0, 0.5, 0); return cg; });
    var columns = new THREE.InstancedMesh(colG, steel, cols.length), dm = new THREE.Object3D();
    cols.forEach(function (cc, i) { dm.position.set(cc[0], 0, cc[1]); dm.scale.set(1, cc[2], 1); dm.updateMatrix(); columns.setMatrixAt(i, dm.matrix); });
    inner.add(columns);
    // the curved glass room under the canopy
    var room = new THREE.Mesh(cached('pvRoom', function () {
      var NS = 90, P = [], I = [];
      for (var k = 0; k < NS; k++) {
        var t2 = k / NS * TAU, r2 = 1 + 0.16 * Math.sin(2 * t2 + 0.9) + 0.06 * Math.sin(4 * t2);
        var gx = 0.14 + 0.13 * r2 * Math.cos(t2), gz = -0.03 + 0.09 * r2 * Math.sin(t2);
        var rr4 = Math.hypot((gx - CAN.cx) / CAN.rx, (gz - CAN.cz) / CAN.rz);
        P.push(gx, 0, gz, gx, canY(gx, gz, Math.min(1, rr4 / canR(Math.atan2((gz - CAN.cz) / CAN.rz, (gx - CAN.cx) / CAN.rx)))) - CAN.th - 0.0005, gz);
        var a = k * 2, b = ((k + 1) % NS) * 2; I.push(a, b, a + 1, a + 1, b, b + 1);
      }
      var g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setIndex(I); g.computeVertexNormals(); return g;
    }), glass);
    room.renderOrder = 3; inner.add(room);
    // a bench, a low wall that holds the pool's far end, people for scale, a few trees
    var bench = new THREE.Mesh(cached('pvBench', function () { return rbox(0.16, 0.012, 0.026, 0.002, 2); }), clay); bench.position.set(-0.33, 0.006, 0.15); inner.add(bench);
    var wall = new THREE.Mesh(cached('pvWall', function () { return rbox(0.006, 0.05, 0.22, 0.001, 1); }), clay); wall.position.set(-0.46, 0.025, -0.07); inner.add(wall);
    var personG = cached('pvPerson', function () {
      var body = new THREE.CylinderGeometry(0.0034, 0.0027, 0.025, 10); body.translate(0, 0.0185, 0);
      var legs = new THREE.CylinderGeometry(0.0025, 0.0017, 0.012, 8); legs.translate(0, 0.006, 0);
      var head = new THREE.SphereGeometry(0.0031, 12, 8); head.translate(0, 0.0345, 0);
      return merge([body.toNonIndexed(), legs.toNonIndexed(), head.toNonIndexed()]);
    });
    [[-0.16, 0.12], [-0.12, 0.135], [0.32, 0.12], [0.05, 0.16], [-0.38, 0.17]].forEach(function (p) { var m = new THREE.Mesh(personG, figM); m.position.set(p[0], 0, p[1]); inner.add(m); });
    var crownG = cached('treeCrown', function () { return new THREE.IcosahedronGeometry(0.016, 3); });
    var trunkG = cached('pvTrunk', function () { var cg = new THREE.CylinderGeometry(0.0018, 0.0026, 0.06, 8); cg.translate(0, 0.03, 0); return cg; });
    var treeM = B.own(std('#d7d2ca', 0.85, 0));
    [[-0.41, 0.21, 1], [0.43, -0.21, 1.1], [0.41, 0.2, 0.9], [-0.2, -0.23, 0.95]].forEach(function (p) {
      var tr = new THREE.Mesh(trunkG, figM); tr.position.set(p[0], 0, p[1]); tr.scale.setScalar(p[2]); inner.add(tr);
      var cr = new THREE.Mesh(crownG, treeM); cr.position.set(p[0], 0.075 * p[2], p[1]); cr.scale.set(1.7 * p[2], 2.0 * p[2], 1.7 * p[2]); inner.add(cr);
    });
    shadowsOn(inner, true, true);
    room.castShadow = room.receiveShadow = false; under.castShadow = false;
    var g = centred(inner, 'pavilion');
    g.userData.kind = 'pavilion'; g.userData.dispose = B.dispose(g); g.userData.instanced = true;
    g.userData.update = function () {};
    return g;
  };

  // =============================================================================================
  // registry
  // =============================================================================================
  MODELS.appKinds = ['chartApp', 'mapApp', 'musicApp', 'messagesApp', 'codeApp', 'chess', 'raceTrack', 'platformer', 'rocket', 'droneSwarm', 'globe', 'barChart3d', 'pavilion'];
  MODELS.app = function (name, opts) { return MODELS.appKinds.indexOf(name) >= 0 ? MODELS[name](opts) : null; };
  MODELS._apps = { appWindow: appWindow, cachedTex: cachedTex, merge: merge, centred: centred };
})();
