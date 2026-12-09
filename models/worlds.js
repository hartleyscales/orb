/* models/worlds.js — miniature worlds, nature and space, built in code.
 *
 * Registers onto window.ORB.models (see docs/MODELS-worlds.md for every builder, its options,
 * its size and its live hooks). Units are metres, +y up, each model's front faces +z, and every
 * model's ORIGIN IS THE CENTRE of its bounding box (they float; none sits on a floor).
 *
 * Nothing is built at load. Geometry is built on the first call and cached; later calls share it
 * (geometry.userData.shared === true: never dispose it). Materials are shared across every
 * instance of every world model (fade with ORB.util.setOpacity, which clones; don't mutate them).
 * A model that moves has group.userData.update(t): a pure function of t (seconds), so a deep link,
 * ?at= or settle() can call it with any t and get exactly the live frame.
 * No lights are added (lights change shader programs between beats); the sun and the city's
 * windows are emissive/unlit materials instead.
 */
(function () {
  'use strict';

  var ORB = (window.ORB = window.ORB || {});
  ORB.models = ORB.models || {};
  var MODELS = ORB.models;

  var PI = Math.PI, TAU = PI * 2;
  function T() { return window.THREE; }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function sat(x) { return clamp(x, 0, 1); }
  function lerp(a, b, k) { return a + (b - a) * k; }
  function smooth(a, b, x) { var k = sat((x - a) / (b - a)); return k * k * (3 - 2 * k); }
  function frac(x) { return x - Math.floor(x); }
  function rng(seed) { // mulberry32
    var s = (seed >>> 0) || 1;
    return function () {
      s = (s + 0x6d2b79f5) | 0;
      var t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash(a, b) { var x = Math.sin(a * 127.1 + b * 311.7 + 74.7) * 43758.5453; return x - Math.floor(x); }

  // ---------------------------------------------------------------------------------------------
  // noise (improved Perlin, deterministic)
  // ---------------------------------------------------------------------------------------------
  var PERM = new Uint8Array(512);
  (function () {
    var r = rng(9127), p = [], i;
    for (i = 0; i < 256; i++) p[i] = i;
    for (i = 255; i > 0; i--) { var j = (r() * (i + 1)) | 0, t = p[i]; p[i] = p[j]; p[j] = t; }
    for (i = 0; i < 512; i++) PERM[i] = p[i & 255];
  })();
  function fade(t) { return t * t * t * (t * (t * 6 - 15) + 10); }
  function grad(h, x, y, z) { h &= 15; var u = h < 8 ? x : y, v = h < 4 ? y : (h === 12 || h === 14 ? x : z); return ((h & 1) ? -u : u) + ((h & 2) ? -v : v); }
  function noise3(x, y, z) {
    var fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z);
    var X = fx & 255, Y = fy & 255, Z = fz & 255;
    x -= fx; y -= fy; z -= fz;
    var u = fade(x), v = fade(y), w = fade(z), P = PERM;
    var A = P[X] + Y, AA = P[A] + Z, AB = P[A + 1] + Z, B = P[X + 1] + Y, BA = P[B] + Z, BB = P[B + 1] + Z;
    return lerp(
      lerp(lerp(grad(P[AA], x, y, z), grad(P[BA], x - 1, y, z), u), lerp(grad(P[AB], x, y - 1, z), grad(P[BB], x - 1, y - 1, z), u), v),
      lerp(lerp(grad(P[AA + 1], x, y, z - 1), grad(P[BA + 1], x - 1, y, z - 1), u), lerp(grad(P[AB + 1], x, y - 1, z - 1), grad(P[BB + 1], x - 1, y - 1, z - 1), u), v), w);
  }
  function fbm(x, y, z, oct) {
    var s = 0, a = 0.5, f = 1, n = 0;
    for (var i = 0; i < (oct || 4); i++) { s += a * noise3(x * f, y * f, z * f); n += a; a *= 0.5; f *= 2.03; }
    return s / n;
  }
  function ridged(x, y, z, oct) { // 0..1, sharp crests
    var s = 0, a = 0.5, f = 1, n = 0, w = 1;
    for (var i = 0; i < (oct || 5); i++) {
      var r = 1 - Math.abs(noise3(x * f, y * f, z * f)); r *= r; r *= w;
      w = clamp(r * 1.7, 0, 1); s += r * a; n += a; a *= 0.5; f *= 2.1;
    }
    return s / n;
  }

  // ---------------------------------------------------------------------------------------------
  // geometry helpers + cache
  // ---------------------------------------------------------------------------------------------
  var CACHE = {};
  function cached(key, make) {
    var v = CACHE[key];
    if (!v) {
      v = CACHE[key] = make();
      var mark = function (g) { if (g && g.isBufferGeometry) { g.userData = g.userData || {}; g.userData.shared = true; } };
      if (v.isBufferGeometry) mark(v); else for (var k in v) mark(v[k]);
    }
    return v;
  }
  function lin(hex) { return new (T().Color)(hex).convertSRGBToLinear(); }
  var _cc = {};
  function C(hex) { return _cc[hex] || (_cc[hex] = lin(hex)); }
  var _tmpC = null;
  function mixC(a, b, k) { _tmpC = _tmpC || new (T().Color)(); return _tmpC.copy(a).lerp(b, sat(k)); }

  function bufGeo(pos, idx, col, uv) {
    var THREE = T(), g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    if (col) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    if (uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    if (idx) g.setIndex(idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
  // flip triangle winding so normals agree with a reference direction (sampled over the mesh)
  function orient(g, refFn) {
    var p = g.attributes.position, n = g.attributes.normal, s = 0, step = Math.max(1, (p.count / 200) | 0);
    for (var i = 0; i < p.count; i += step) {
      var r = refFn(p.getX(i), p.getY(i), p.getZ(i));
      s += n.getX(i) * r[0] + n.getY(i) * r[1] + n.getZ(i) * r[2];
    }
    if (s < 0) {
      var I = g.index.array;
      for (var t = 0; t < I.length; t += 3) { var tmp = I[t + 1]; I[t + 1] = I[t + 2]; I[t + 2] = tmp; }
      g.index.needsUpdate = true; g.computeVertexNormals();
    }
    return g;
  }
  // weld duplicate positions (PolyhedronGeometry is non-indexed) → indexed, smooth-shadable
  function weld(g) {
    var pos = g.attributes.position, map = {}, verts = [], idx = [], q = 1e5, I = g.index, n = I ? I.count : pos.count;
    for (var i = 0; i < n; i++) {
      var vi = I ? I.getX(i) : i, x = pos.getX(vi), y = pos.getY(vi), z = pos.getZ(vi);
      var k = Math.round(x * q) + '_' + Math.round(y * q) + '_' + Math.round(z * q), id = map[k];
      if (id === undefined) { id = map[k] = verts.length / 3; verts.push(x, y, z); }
      idx.push(id);
    }
    var out = new (T().BufferGeometry)();
    out.setAttribute('position', new (T().Float32BufferAttribute)(verts, 3));
    out.setIndex(idx);
    return out;
  }
  // r128: detail = segments per icosahedron edge (20·(d+1)² faces), not recursive subdivisions
  function icosphere(detail) { return weld(new (T().IcosahedronGeometry)(1, detail)); }
  // merge [{g, m: Matrix4, c: '#hex'}] into one indexed geometry (position, normal, optional colour)
  function merge(parts) {
    var THREE = T(), pos = [], nor = [], col = [], idx = [], off = 0;
    var anyC = parts.some(function (p) { return p.c != null; });
    var v = new THREE.Vector3(), nm = new THREE.Matrix3(), I4 = new THREE.Matrix4();
    parts.forEach(function (p) {
      var g = p.g; if (!g.attributes.normal) g.computeVertexNormals();
      var P = g.attributes.position, N = g.attributes.normal, m = p.m || I4, flip = m.determinant() < 0;
      nm.getNormalMatrix(m);
      var c = p.c != null ? C(p.c) : C('#ffffff'), vc = g.attributes.color;
      for (var i = 0; i < P.count; i++) {
        v.fromBufferAttribute(P, i).applyMatrix4(m); pos.push(v.x, v.y, v.z);
        v.fromBufferAttribute(N, i).applyMatrix3(nm).normalize(); nor.push(v.x, v.y, v.z);
        if (anyC) { if (vc && p.c == null) col.push(vc.getX(i), vc.getY(i), vc.getZ(i)); else col.push(c.r, c.g, c.b); }
      }
      var Ix = g.index, cnt = Ix ? Ix.count : P.count;
      for (var t = 0; t + 2 < cnt; t += 3) {
        var a = Ix ? Ix.getX(t) : t, b = Ix ? Ix.getX(t + 1) : t + 1, d = Ix ? Ix.getX(t + 2) : t + 2;
        if (flip) idx.push(a + off, d + off, b + off); else idx.push(a + off, b + off, d + off);
      }
      off += P.count;
    });
    var out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    if (anyC) out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    out.setIndex(idx);
    out.computeBoundingSphere();
    return out;
  }
  function M4(x, y, z, rx, ry, rz, sx, sy, sz) {
    var THREE = T(), m = new THREE.Matrix4();
    m.compose(new THREE.Vector3(x || 0, y || 0, z || 0),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(rx || 0, ry || 0, rz || 0, 'YXZ')),
      new THREE.Vector3(sx == null ? 1 : sx, sy == null ? (sx == null ? 1 : sx) : sy, sz == null ? (sx == null ? 1 : sx) : sz));
    return m;
  }
  function rbox(w, h, d, r, seg) {
    var U = window.ORB && ORB.util;
    if (U && U.roundedBox) return U.roundedBox(w, h, d, r, seg);
    return new (T().BoxGeometry)(w, h, d);
  }
  function crease(g, deg) {
    var U = window.ORB && ORB.util;
    if (U && U.creaseNormals) return U.creaseNormals(g, deg);
    g.computeVertexNormals(); return g;
  }

  // ---------------------------------------------------------------------------------------------
  // materials (built once, on first use, from ORB.mats when the engine is there)
  // ---------------------------------------------------------------------------------------------
  var MAT = null;
  function engineMat(name, fb) { var O = window.ORB; return (O && O.mats && typeof O.mats[name] === 'function') ? O.mats[name]() : fb(); }
  function rimShader(power, gain) { // fresnel alpha for MeshBasic (thin atmosphere)
    return function (sh) {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWN;\nvarying vec3 vWV;')
        .replace('#include <project_vertex>', '#include <project_vertex>\n\tvWN = normalize( normalMatrix * normal );\n\tvWV = -mvPosition.xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWN;\nvarying vec3 vWV;')
        .replace('#include <tonemapping_fragment>',
          '\tfloat wF = 1.0 - abs( dot( normalize( vWN ), normalize( vWV ) ) );\n' +
          '\tgl_FragColor.a *= clamp( pow( wF, ' + power.toFixed(2) + ' ) * ' + gain.toFixed(2) + ', 0.0, 1.0 );\n' +
          '#include <tonemapping_fragment>');
    };
  }
  function fallShader(sh) { // waterfall: fade in at the lip, out toward the bottom (raw uv.y: 0 top → 1 bottom)
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vFall;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvFall = uv.y;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vFall;')
      .replace('#include <tonemapping_fragment>',
        '\tgl_FragColor.a *= smoothstep( 0.0, 0.05, vFall ) * ( 1.0 - smoothstep( 0.35, 1.0, vFall ) );\n#include <tonemapping_fragment>');
  }
  function mats() {
    if (MAT) return MAT;
    var THREE = T();
    function std(hex, rough, extra) {
      var o = { color: lin(hex), roughness: rough, metalness: 0, envMapIntensity: 0.32 };
      for (var k in extra) o[k] = extra[k];
      return new THREE.MeshStandardMaterial(o);
    }
    var clay = engineMat('clay', function () { return std('#ebe7e1', 0.8); });
    var clayVC = clay.clone(); clayVC.color.setRGB(1, 1, 1); clayVC.vertexColors = true; clayVC.roughness = 0.82;
    var clayDS = clayVC.clone(); clayDS.side = THREE.DoubleSide;
    var atmo = new THREE.MeshBasicMaterial({ color: lin('#a8d8ff'), transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false });
    atmo.onBeforeCompile = rimShader(3.2, 1.0);
    atmo.customProgramCacheKey = function () { return 'orbWorldsAtmo'; };
    var tex = fallTexture();
    var fall = new THREE.MeshBasicMaterial({ color: lin('#cfe9ff'), map: tex, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    fall.onBeforeCompile = fallShader;
    fall.customProgramCacheKey = function () { return 'orbWorldsFall'; };
    MAT = {
      clay: clay,
      clayVC: clayVC,                                   // the clay family, tinted per vertex
      clayDS: clayDS,                                   // thin parts (wings, sails, rings)
      soft: std('#f6f4f0', 0.93),                      // clouds, snow
      stone: std('#cfc7bc', 0.86),                     // rock, small moons
      rock: std('#cbc3b7', 0.9, { flatShading: true }), // faceted floating rocks
      dark: engineMat('dark', function () { return std('#1c1c1e', 0.5, { envMapIntensity: 0.9 }); }),
      water: std('#ffffff', 0.2, { vertexColors: true, envMapIntensity: 0.85 }),   // ocean (vertex coloured)
      sea: std('#3f76a2', 0.18, { envMapIntensity: 1.15 }),                           // flat water: planet ocean, ponds, lakes
      window: new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),  // instanceColor = off/lit
      rain: new THREE.MeshBasicMaterial({ color: lin('#9fd4ff'), transparent: true, opacity: 0.6, depthWrite: false, toneMapped: false }),
      ripple: new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }),
      orbit: new THREE.LineBasicMaterial({ color: lin('#f5f5f7'), transparent: true, opacity: 0.17, depthWrite: false }),
      sun: std('#f4eee6', 0.6, { emissive: lin('#fff1dc'), emissiveIntensity: 0.62, envMapIntensity: 0.2 }),
      atmo: atmo,
      fall: fall,
      fallTex: tex
    };
    return MAT;
  }
  function fallTexture() {
    var THREE = T(), w = 64, h = 256, cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    var cx = cv.getContext('2d'), r = rng(77);
    cx.clearRect(0, 0, w, h);
    for (var i = 0; i < 90; i++) {
      var x = r() * w, len = 30 + r() * 140, y = r() * h, a = 0.25 + r() * 0.6, lw = 0.8 + r() * 2.4;
      cx.strokeStyle = 'rgba(255,255,255,' + a.toFixed(2) + ')'; cx.lineWidth = lw;
      for (var k = -1; k <= 1; k++) { cx.beginPath(); cx.moveTo(x, y + k * h); cx.lineTo(x, y + len + k * h); cx.stroke(); }
    }
    var tex = new THREE.CanvasTexture(cv);
    tex.encoding = THREE.sRGBEncoding; tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  // ---------------------------------------------------------------------------------------------
  // shared building blocks: trees, houses, clouds, rocks
  // ---------------------------------------------------------------------------------------------
  // a round tree, 1 m tall (instance-scale it): trunk + lumpy canopy, vertex coloured
  function roundTreeGeo() {
    return cached('roundTree', function () {
      var THREE = T();
      var trunk = new THREE.CylinderGeometry(0.035, 0.05, 0.5, 8, 1); trunk.translate(0, 0.25, 0);
      var parts = [{ g: trunk, c: '#b9b0a4' }];
      [[0, 0.66, 0, 0.27], [0.11, 0.56, 0.05, 0.17], [-0.1, 0.58, -0.04, 0.18], [0.02, 0.84, -0.03, 0.17]].forEach(function (b, i) {
        var s = icosphere(i ? 2 : 3), p = s.attributes.position;
        for (var k = 0; k < p.count; k++) {
          var x = p.getX(k), y = p.getY(k), z = p.getZ(k), d = 1 + 0.09 * noise3(x * 2.2 + i * 3, y * 2.2, z * 2.2);
          p.setXYZ(k, x * d, y * d, z * d);
        }
        s.computeVertexNormals();
        parts.push({ g: s, m: M4(b[0], b[1], b[2], 0, 0, 0, b[3]), c: '#ebe7e1' });
      });
      return merge(parts);
    });
  }
  // a conifer, 1 m tall: trunk + three stacked cones
  function coniferGeo() {
    return cached('conifer', function () {
      var THREE = T(), parts = [];
      var trunk = new THREE.CylinderGeometry(0.03, 0.045, 0.22, 7, 1); trunk.translate(0, 0.11, 0);
      parts.push({ g: trunk, c: '#b9b0a4' });
      [[0.27, 0.42, 0.14], [0.21, 0.36, 0.4], [0.14, 0.3, 0.64]].forEach(function (c) {
        var g = new THREE.ConeGeometry(c[0], c[1], 11, 1); g.translate(0, c[2] + c[1] / 2, 0);
        parts.push({ g: g, c: '#e6e1da' });
      });
      return merge(parts);
    });
  }
  // a small gabled house, 1 m wide (instance-scale it): clay walls, graphite roof, dark door + windows
  function houseGeo() {
    return cached('house', function () {
      var THREE = T(), parts = [];
      parts.push({ g: rbox(1, 0.78, 1.3, 0.04, 2), m: M4(0, 0.39, 0), c: '#efebe5' });
      var sh = new THREE.Shape(); sh.moveTo(-0.6, 0); sh.lineTo(0.6, 0); sh.lineTo(0, 0.55); sh.lineTo(-0.6, 0);
      var roof = new THREE.ExtrudeGeometry(sh, { depth: 1.46, bevelEnabled: false }); roof.translate(0, 0, -0.73);
      parts.push({ g: roof, m: M4(0, 0.76, 0), c: '#5c5853' });
      parts.push({ g: rbox(0.18, 0.4, 0.18, 0.02, 1), m: M4(0.26, 1.02, -0.3), c: '#d8d1c7' });
      parts.push({ g: new THREE.BoxGeometry(0.2, 0.36, 0.04), m: M4(0, 0.18, 0.66), c: '#2c2c2e' });
      [[-0.3, 0.46], [0.3, 0.46]].forEach(function (w) { parts.push({ g: new THREE.BoxGeometry(0.16, 0.16, 0.04), m: M4(w[0], w[1], 0.66), c: '#2c2c2e' }); });
      [-0.3, 0.3].forEach(function (z) { parts.push({ g: new THREE.BoxGeometry(0.04, 0.16, 0.18), m: M4(0.51, 0.42, z), c: '#2c2c2e' }); parts.push({ g: new THREE.BoxGeometry(0.04, 0.16, 0.18), m: M4(-0.51, 0.42, z), c: '#2c2c2e' }); });
      return merge(parts);
    });
  }
  // a cumulus cloud ~0.44 m wide, flat underside
  function cloudGeo(seed) {
    seed = seed || 1;
    return cached('cloud:' + seed, function () {
      var THREE = T(), r = rng(seed * 31 + 7), parts = [];
      var blobs = [[0, 0.01, 0, 0.095], [-0.1, -0.005, 0.01, 0.072], [0.1, -0.01, 0, 0.068], [0.045, 0.05, -0.025, 0.068], [-0.05, 0.04, 0.03, 0.062],
        [0.175, -0.025, 0.02, 0.046], [-0.175, -0.028, -0.01, 0.046], [0, -0.005, 0.07, 0.062], [0.01, -0.005, -0.07, 0.06], [0.09, 0, 0.06, 0.052], [-0.09, 0, -0.06, 0.054]];
      blobs.forEach(function (b, i) {
        var g = new THREE.SphereGeometry(1, 22, 14), p = g.attributes.position, sc = b[3] * (0.92 + r() * 0.16), floorY = -0.045;
        for (var k = 0; k < p.count; k++) {
          var x = p.getX(k) * sc + b[0], y = p.getY(k) * sc + b[1], z = p.getZ(k) * sc + b[2];
          if (y < floorY) y = floorY + (y - floorY) * 0.06;
          p.setXYZ(k, x, y, z);
        }
        g.computeVertexNormals();
        parts.push({ g: g });
      });
      return merge(parts);
    });
  }
  // a lumpy rock, ~1 m, flat-ish top (instance-scale it)
  function rockGeo(seed) {
    return cached('rock:' + seed, function () {
      var g = icosphere(2), p = g.attributes.position;
      for (var k = 0; k < p.count; k++) {
        var x = p.getX(k), y = p.getY(k), z = p.getZ(k), d = 0.5 * (1 + 0.34 * noise3(x * 1.7 + seed, y * 1.7, z * 1.7) + 0.1 * noise3(x * 5, y * 5 + seed, z * 5));
        x *= d; y *= d; z *= d;
        if (y > 0.18) y = 0.18 + (y - 0.18) * 0.25;
        if (y < 0) { var tp = 1 + y * 0.9; x *= tp; z *= tp; y *= 1.5; }
        p.setXYZ(k, x, y, z);
      }
      g.computeVertexNormals(); g.computeBoundingSphere();
      return g;
    });
  }

  // ---------------------------------------------------------------------------------------------
  // model plumbing: centre on the bounds, shadows, material override, scale, dispose
  // ---------------------------------------------------------------------------------------------
  function boundsOf(root) {
    var THREE = T(), box = new THREE.Box3(), b = new THREE.Box3(), m = new THREE.Matrix4(), im = new THREE.Matrix4();
    root.updateMatrixWorld(true);
    var inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    root.traverse(function (o) {
      if (!(o.isMesh || o.isLine) || !o.geometry || !o.visible) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      var base = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
      if (o.isInstancedMesh) {
        for (var i = 0; i < o.count; i++) { o.getMatrixAt(i, im); if (im.elements[0] === 0 && im.elements[5] === 0) continue; m.multiplyMatrices(base, im); b.copy(o.geometry.boundingBox).applyMatrix4(m); box.union(b); }
      } else { b.copy(o.geometry.boundingBox).applyMatrix4(base); box.union(b); }
    });
    return box;
  }
  function finish(name, group, inner, opts, own, fixed) {
    var THREE = T();
    group.name = name;
    if (group.userData.update) group.userData.update(opts.t == null ? 0 : opts.t);
    var box = fixed || boundsOf(inner), c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
    inner.position.sub(c);
    group.userData.model = name;
    group.userData.size = [s.x * (opts.scale || 1), s.y * (opts.scale || 1), s.z * (opts.scale || 1)];
    group.traverse(function (o) {
      if (!o.isMesh) return;
      var m = o.material, solid = m && !m.transparent && !(m.isMeshBasicMaterial);
      o.castShadow = solid && o.userData.cast !== false;
      o.receiveShadow = solid;
      if (o.isInstancedMesh) o.frustumCulled = false;
    });
    if (opts.material) {
      group.traverse(function (o) {
        if (!o.isMesh) return;
        o.material = opts.material;
        if (o.instanceColor) { for (var i = 0; i < o.instanceColor.count; i++) o.instanceColor.setXYZ(i, 1, 1, 1); o.instanceColor.needsUpdate = true; }
      });
      group.userData.overridden = true;
    }
    if (opts.scale && opts.scale !== 1) group.scale.setScalar(opts.scale);
    own = own || {};
    group.userData.dispose = function () {
      (own.geos || []).forEach(function (g) { g.dispose(); });
      (own.mats || []).forEach(function (m) { m.dispose(); });
      (own.texs || []).forEach(function (t) { t.dispose(); });
      if (group.parent) group.parent.remove(group);
    };
    return group;
  }
  function newModel() { var THREE = T(), g = new THREE.Group(), inner = new THREE.Group(); inner.name = 'inner'; g.add(inner); return { group: g, inner: inner }; }
  // every InstancedMesh here carries an instanceColor (white unless set): three r128 doesn't switch
  // programs on instancingColor, so one material shared by instanced meshes with and without it
  // either drops the colours or throws (WebGLBindingStates reads object.instanceColor unguarded)
  function inst(geo, mat, n) {
    var THREE = T(), m = new THREE.InstancedMesh(geo, mat, n);
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3).fill(1), 3);
    m.frustumCulled = false; return m;
  }
  function speedOf(opts) { return (opts.speed == null ? 1 : opts.speed) * ((window.ORB && ORB.reducedMotion) ? 0.4 : 1); }

  // ---------------------------------------------------------------------------------------------
  // generic diorama pieces: a polar top surface and the skirt under it
  // ---------------------------------------------------------------------------------------------
  // top: centre vertex + J rings of S verts; rFn(a) = outline radius; hFn(x,z) = height; cFn(x,y,z) → Color
  function polarTop(S, J, rFn, hFn, cFn) {
    var pos = [], col = [], idx = [];
    var c0 = cFn(0, hFn(0, 0), 0); pos.push(0, hFn(0, 0), 0); col.push(c0.r, c0.g, c0.b);
    for (var j = 1; j <= J; j++) {
      var f = j / J;
      for (var s = 0; s < S; s++) {
        var a = s / S * TAU, r = rFn(a) * f, x = Math.cos(a) * r, z = Math.sin(a) * r, y = hFn(x, z), c = cFn(x, y, z);
        pos.push(x, y, z); col.push(c.r, c.g, c.b);
      }
    }
    for (s = 0; s < S; s++) idx.push(0, 1 + (s + 1) % S, 1 + s);
    for (j = 1; j < J; j++) {
      var r0 = 1 + (j - 1) * S, r1 = 1 + j * S;
      for (s = 0; s < S; s++) {
        var s1 = (s + 1) % S;
        idx.push(r0 + s, r0 + s1, r1 + s1, r0 + s, r1 + s1, r1 + s);
      }
    }
    var g = bufGeo(pos, idx, col);
    return orient(g, function () { return [0, 1, 0]; });
  }
  // skirt: K rings below the top's rim; ringFn(a, v) → [x, y, z, Color]; tip optional [x,y,z,Color]
  function skirt(S, K, ringFn, tip) {
    var pos = [], col = [], idx = [];
    for (var k = 0; k <= K; k++) for (var s = 0; s < S; s++) {
      var p = ringFn(s / S * TAU, k / K); pos.push(p[0], p[1], p[2]); col.push(p[3].r, p[3].g, p[3].b);
    }
    for (k = 0; k < K; k++) for (s = 0; s < S; s++) {
      var a = k * S + s, b = k * S + (s + 1) % S, c = (k + 1) * S + (s + 1) % S, d = (k + 1) * S + s;
      idx.push(a, b, c, a, c, d);
    }
    if (tip) {
      var ti = pos.length / 3; pos.push(tip[0], tip[1], tip[2]); col.push(tip[3].r, tip[3].g, tip[3].b);
      for (s = 0; s < S; s++) idx.push(K * S + s, K * S + (s + 1) % S, ti);
    }
    var g = bufGeo(pos, idx, col);
    return orient(g, function (x, y, z) { return [x, 0, z]; });
  }
  // flat water cut from a top surface's triangles near (cx, cz) and lifted to level y
  function waterFrom(top, cx, cz, rad, y) {
    var p = top.attributes.position, I = top.index.array, pos = [];
    for (var t = 0; t < I.length; t += 3) {
      var ok = true;
      for (var e = 0; e < 3; e++) { var v = I[t + e], dx = p.getX(v) - cx, dz = p.getZ(v) - cz; if (dx * dx + dz * dz > rad * rad) { ok = false; break; } }
      if (!ok) continue;
      for (e = 0; e < 3; e++) { v = I[t + e]; pos.push(p.getX(v), y, p.getZ(v)); }
    }
    var THREE = T(), g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    var n = []; for (var i = 0; i < pos.length / 3; i++) n.push(0, 1, 0);
    g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3));
    // winding: make every triangle face up
    for (t = 0; t < pos.length; t += 9) {
      var ax = pos[t + 3] - pos[t], az = pos[t + 5] - pos[t + 2], bx = pos[t + 6] - pos[t], bz = pos[t + 8] - pos[t + 2];
      if (az * bx - ax * bz < 0) { for (e = 0; e < 3; e++) { var tmp = pos[t + 3 + e]; pos[t + 3 + e] = pos[t + 6 + e]; pos[t + 6 + e] = tmp; } }
    }
    g.attributes.position.needsUpdate = true;
    g.computeBoundingSphere();
    return g;
  }

  // =============================================================================================
  // planet: clay continents over a glossy ocean, polar ice, drifting clouds, a thin atmosphere,
  // and a cratered moon on an inclined orbit
  // =============================================================================================
  function planetData(seed) {
    return cached('planet:' + seed, function () {
      var THREE = T(), land = icosphere(36), p = land.attributes.position, col = [];
      var so = seed * 3.1;
      for (var k = 0; k < p.count; k++) {
        var x = p.getX(k), y = p.getY(k), z = p.getZ(k);
        var n = fbm(x * 1.35 + so, y * 1.35, z * 1.35, 6) - 0.035;
        var ice = smooth(0.84, 0.92, Math.abs(y) + 0.05 * noise3(x * 6, y * 6, z * 6 + so));
        var e = ice > 0.001 ? Math.max(n, ice * 0.06) : n, c;
        // continuous through the waterline, so the coast is a smooth contour, not a stair-step
        var inland = smooth(0.03, 0.18, e), mtn = ridged(x * 2.4 + so, y * 2.4, z * 2.4, 3);
        var h = -0.018 + 0.026 * smooth(-0.03, 0.02, e) + Math.max(0, e) * 0.035 + mtn * mtn * 0.024 * inland;
        if (h > 0) {
          c = mixC(C('#e8e3dc'), C('#cdc5b9'), smooth(0.012, 0.03, h));
          c = mixC(c.clone(), C('#fbfaf8'), Math.max(ice, smooth(0.032, 0.04, h)));
        } else c = C('#c9c2b8');
        p.setXYZ(k, x * (1 + h), y * (1 + h), z * (1 + h));
        col.push(c.r, c.g, c.b);
      }
      land.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      land.computeVertexNormals(); land.computeBoundingSphere();
      var ocean = new THREE.SphereGeometry(1.0, 96, 64);
      // moon: craters with raised rims
      var moon = icosphere(16), mp = moon.attributes.position, r = rng(seed * 17 + 3), craters = [];
      for (var i = 0; i < 40; i++) {
        var u = r() * 2 - 1, a = r() * TAU, sr = Math.sqrt(1 - u * u);
        craters.push([sr * Math.cos(a), u, sr * Math.sin(a), 0.1 + Math.pow(r(), 2.2) * 0.42]);
      }
      var mcol = [];
      for (k = 0; k < mp.count; k++) {
        x = mp.getX(k); y = mp.getY(k); z = mp.getZ(k);
        var d = 0.015 * noise3(x * 4, y * 4, z * 4) + 0.006 * noise3(x * 11, y * 11, z * 11), floor = 0;
        for (var ci = 0; ci < craters.length; ci++) {
          var cr = craters[ci], ang = Math.acos(clamp(x * cr[0] + y * cr[1] + z * cr[2], -1, 1)), q0 = ang / cr[3];
          if (q0 < 1.5) { d += (q0 < 1 ? -0.16 * cr[3] * (1 - q0 * q0) : 0) + 0.07 * cr[3] * Math.exp(-Math.pow((q0 - 1) / 0.16, 2)); if (q0 < 0.9) floor = Math.max(floor, 1 - q0); }
        }
        mp.setXYZ(k, x * (1 + d), y * (1 + d), z * (1 + d));
        var mc = mixC(C('#e4dfd8'), C('#c8c0b5'), 0.5 + 0.5 * noise3(x * 2.2 + 7, y * 2.2, z * 2.2) + floor * 0.3);
        mcol.push(mc.r, mc.g, mc.b);
      }
      moon.setAttribute('color', new THREE.Float32BufferAttribute(mcol, 3));
      moon.computeVertexNormals();
      // weather systems: chains of flattened puffs strung along the latitude
      var parts = [], rc = rng(seed * 5 + 11), up = new THREE.Vector3(0, 1, 0);
      for (i = 0; i < 11; i++) {
        var lat = (rc() * 2 - 1) * 1.05, lon = rc() * TAU, n2 = 4 + ((rc() * 5) | 0), step2 = 0.07 + rc() * 0.04;
        for (var b = 0; b < n2; b++) {
          var lo = lon + (b - n2 / 2) * step2 * (1 + 0.2 * Math.sin(b)), la = lat + 0.05 * Math.sin(b * 1.7 + i), cl = Math.cos(la);
          var dir = new THREE.Vector3(cl * Math.cos(lo), Math.sin(la), cl * Math.sin(lo));
          var tang = new THREE.Vector3(-Math.sin(lo), 0, Math.cos(lo)), nrm = dir.clone(), bit = new THREE.Vector3().crossVectors(tang, nrm);
          var basis = new THREE.Matrix4().makeBasis(tang, nrm, bit), qq = new THREE.Quaternion().setFromRotationMatrix(basis);
          var taper = Math.sin((b + 0.5) / n2 * PI), sz = 0.03 + 0.045 * taper * (0.7 + rc() * 0.6);
          var m = new THREE.Matrix4().compose(dir.multiplyScalar(1.058 + 0.004 * rc()), qq, new THREE.Vector3(sz * 1.4, 0.02 + 0.01 * taper, sz));
          parts.push({ g: new THREE.SphereGeometry(1, 12, 7), m: m });
        }
      }
      var clouds = merge(parts);
      var atmo = new THREE.SphereGeometry(1.0, 64, 40);
      var ring = new THREE.BufferGeometry(), rp = [];
      for (i = 0; i <= 256; i++) { var aa2 = i / 256 * TAU; rp.push(Math.cos(aa2), 0, Math.sin(aa2)); }
      ring.setAttribute('position', new THREE.Float32BufferAttribute(rp, 3));
      return { land: land, ocean: ocean, moon: moon, clouds: clouds, atmo: atmo, ring: ring };
    });
  }
  MODELS.planet = function (opts) {
    opts = opts || {};
    var THREE = T(), M = mats(), D = planetData(opts.seed || 1), R = 0.25, mo = newModel(), inner = mo.inner, group = mo.group;
    var tilt = new THREE.Group(); tilt.rotation.z = 0.36; tilt.rotation.x = 0.12; inner.add(tilt);
    var spin = new THREE.Group(); tilt.add(spin);
    var land = new THREE.Mesh(D.land, M.clayVC); land.scale.setScalar(R); spin.add(land);
    var ocean = new THREE.Mesh(D.ocean, M.sea); ocean.scale.setScalar(R); spin.add(ocean);
    var cloudSpin = new THREE.Group(); tilt.add(cloudSpin);
    var clouds = new THREE.Mesh(D.clouds, M.soft); clouds.scale.setScalar(R); cloudSpin.add(clouds);
    var atmo = new THREE.Mesh(D.atmo, M.atmo); atmo.scale.setScalar(R * 1.05); atmo.userData.morph = false; atmo.renderOrder = 2; inner.add(atmo);
    var orbitR = opts.moonOrbit || 0.47, orbit = new THREE.Group(); orbit.rotation.x = 0.2; orbit.rotation.z = -0.08; inner.add(orbit);
    var ring = new THREE.Line(D.ring, M.orbit); ring.scale.setScalar(orbitR); ring.userData.morph = false; orbit.add(ring);
    var moonPivot = new THREE.Group(); orbit.add(moonPivot);
    var moon = new THREE.Mesh(D.moon, M.clayVC); moon.scale.setScalar(0.06); moon.position.x = orbitR; moonPivot.add(moon);
    if (opts.moon === false) orbit.visible = false;
    var sp = speedOf(opts);
    group.userData.parts = { land: land, ocean: ocean, clouds: clouds, atmosphere: atmo, moon: moon, orbit: orbit };
    group.userData.update = function (t) {
      t *= sp;
      spin.rotation.y = t * 0.16;
      cloudSpin.rotation.y = t * 0.11 + 0.4;
      moonPivot.rotation.y = -(t * 0.42 + 2.2);
      moon.rotation.y = 0.8;
    };
    return finish('planet', group, inner, opts);
  };

  // =============================================================================================
  // floating island: a clay meadow on a rock that tapers to a point, trees, a tiny village, a pond
  // spilling over the edge as a waterfall, and three satellite rocks
  // =============================================================================================
  function islandData(seed) {
    return cached('island:' + seed, function () {
      var THREE = T(), s0 = seed * 1.7, R = 0.34, D = 0.4, S = 144, J = 22, K = 34;
      function rTop(a) { var c = Math.cos(a), s = Math.sin(a); return R * (1 + 0.15 * noise3(c * 1.2 + s0, s * 1.2, 0.3) + 0.05 * noise3(c * 3.1, s * 3.1 + s0, 1.7)); }
      var pondA = 0.62, pondRho = 0.86, pc = [Math.cos(pondA) * rTop(pondA) * pondRho, Math.sin(pondA) * rTop(pondA) * pondRho];
      var hill = [-0.1, -0.06], village = [0.06, 0.11];
      function hTop(x, z) {
        var a = Math.atan2(z, x), rr = Math.sqrt(x * x + z * z) / rTop(a);
        var h = 0.03 * (1 - rr * rr);
        h += 0.08 * Math.exp(-((x - hill[0]) * (x - hill[0]) + (z - hill[1]) * (z - hill[1])) / 0.011);
        h += 0.008 * fbm(x * 8 + s0, 0.5, z * 8, 3);
        var dv = (x - village[0]) * (x - village[0]) + (z - village[1]) * (z - village[1]);
        h = lerp(h, 0.022, 0.7 * Math.exp(-dv / 0.006));            // flatten the village
        var dp = (x - pc[0]) * (x - pc[0]) + (z - pc[1]) * (z - pc[1]);
        h -= 0.032 * Math.exp(-dp / 0.0016);
        return h;
      }
      function topCol(x, y) { return mixC(C('#e7e2da'), C('#f1eee9'), smooth(0.02, 0.09, y)); }
      var top = polarTop(S, J, rTop, hTop, topCol);
      function rimY(a) { var r = rTop(a); return hTop(Math.cos(a) * r, Math.sin(a) * r); }
      function ring(a, v) {
        var c = Math.cos(a), s = Math.sin(a), r0 = rTop(a);
        var vv = v * 0.972, prof = Math.pow(1 - vv, 0.8) * (1 + 0.07 * Math.sin(Math.min(v / 0.12, 1) * PI));
        var y = lerp(rimY(a), -D, Math.pow(v, 1.05));
        var r = r0 * prof, px = c * r, pz = s * r;
        // displacement sampled in world space, so detail stays the same size all the way to the tip
        var n1 = noise3(px * 6 + s0, y * 6, pz * 6), n2 = noise3(px * 20, y * 5 + s0, pz * 20), lobes = noise3(px * 2.6 + 9, y * 2.2, pz * 2.6);
        var f = frac(v * (7 + 2 * lobes) + 0.9 * n1 + 0.3 * Math.sin(a * 3)), saw = f < 0.85 ? f / 0.85 : (1 - f) / 0.15;           // strata ledges
        var disp = (0.034 * n1 + 0.014 * Math.abs(n2) + 0.05 * lobes * v - 0.009 * saw * smooth(0.05, 0.15, v)) * smooth(0, 0.14, v);
        var rr = Math.max(0.004, r + disp * Math.min(1, r / 0.07));
        y += 0.02 * noise3(px * 4, 3.3, pz * 4) * v;
        var bx = 0.05 * v * v, bz = -0.035 * v * v;                                     // the lower rock leans
        var band = 0.5 + 0.5 * Math.sin(y * 85 + 3 * n1), col;
        if (v < 0.045) col = C('#ded8cf');
        else col = mixC(C('#d6cfc5'), C('#a99f92'), sat(band * band * 0.8 + v * 0.35));
        return [bx + c * rr, y, bz + s * rr, col];
      }
      var tipV = (K - 1) / K, tipRing = ring(0, tipV);
      var side = skirt(S, K - 1, function (a, v) { return ring(a, v * tipV); }, [0.05 * tipV * tipV, tipRing[1] - 0.022, -0.035 * tipV * tipV, C('#a99f92')]);
      // pond + waterfall
      var pondY = rimY(pondA) + 0.0035;
      var pond = waterFrom(top, pc[0], pc[1], 0.07, pondY);
      var fpos = [], fuv = [], fidx = [], NF = 26, fw = 0.032;
      for (var i = 0; i <= NF; i++) {
        var v = i / NF, vv = v * 0.75, a = pondA, p = ring(a, vv), out = 0.008 + 0.03 * v * v;
        var rx = Math.cos(a), rz = Math.sin(a), tx = -rz, tz = rx;
        var x = p[0] + rx * out, z = p[2] + rz * out, y = i === 0 ? pondY : Math.min(p[1], pondY - v * 0.01);
        var w = fw * (1 - 0.35 * v);
        fpos.push(x + tx * w / 2, y, z + tz * w / 2, x - tx * w / 2, y, z - tz * w / 2);
        fuv.push(0, v, 1, v);
        if (i < NF) { var b = i * 2; fidx.push(b, b + 1, b + 3, b, b + 3, b + 2); }
      }
      var fall = bufGeo(fpos, fidx, null, fuv);
      // trees + houses
      var rnd = rng(seed * 101 + 9), trees = [], houses = [];
      [[-0.042, 0.0, 0.5], [0.022, -0.04, -0.3], [0.05, 0.03, 0.9], [-0.008, 0.052, 0.1], [0.075, -0.012, -0.8]].forEach(function (h, i) {
        var x = village[0] + h[0], z = village[1] + h[1], w = 0.024 + rnd() * 0.008;
        var y = Math.min(hTop(x - w / 2, z - w / 2), hTop(x + w / 2, z + w / 2), hTop(x - w / 2, z + w / 2), hTop(x + w / 2, z - w / 2)) - 0.001;
        houses.push([x, y, z, w, h[2]]);
      });
      var tries = 0;
      while (trees.length < 30 && tries++ < 3000) {
        var tx2 = (rnd() * 2 - 1) * R, tz2 = (rnd() * 2 - 1) * R, ta = Math.atan2(tz2, tx2), rr2 = Math.sqrt(tx2 * tx2 + tz2 * tz2) / rTop(ta);
        if (rr2 > 0.84) continue;
        if (Math.hypot(tx2 - pc[0], tz2 - pc[1]) < 0.075) continue;
        if (Math.hypot(tx2 - village[0], tz2 - village[1]) < 0.095) continue;
        var near = trees.some(function (t) { return Math.hypot(t[0] - tx2, t[2] - tz2) < 0.034; });
        if (near) continue;
        var onHill = Math.hypot(tx2 - hill[0], tz2 - hill[1]) < 0.12;
        trees.push([tx2, hTop(tx2, tz2) - 0.002, tz2, 0.05 + rnd() * 0.035, (onHill || rnd() < 0.35) ? 1 : 0, rnd() * TAU]);
      }
      return { top: top, side: side, pond: pond, fall: fall, trees: trees, houses: houses, R: R, D: D };
    });
  }
  MODELS.floatingIsland = function (opts) {
    opts = opts || {};
    var THREE = T(), M = mats(), D = islandData(opts.seed || 1), mo = newModel(), inner = mo.inner, group = mo.group;
    var body = new THREE.Group(); inner.add(body);
    body.add(new THREE.Mesh(D.top, M.clayVC));
    body.add(new THREE.Mesh(D.side, M.clayVC));
    body.add(new THREE.Mesh(D.pond, M.sea));
    var fallMat = M.fall.clone(); fallMat.onBeforeCompile = M.fall.onBeforeCompile; fallMat.customProgramCacheKey = M.fall.customProgramCacheKey;
    var fallTex = M.fallTex.clone(); fallTex.needsUpdate = true; fallTex.repeat.set(1, 1.6); fallMat.map = fallTex;
    var fall = new THREE.Mesh(D.fall, fallMat); fall.renderOrder = 2; body.add(fall);
    var dummy = new THREE.Object3D();
    var round = D.trees.filter(function (t) { return !t[4]; }), con = D.trees.filter(function (t) { return t[4]; });
    [[round, roundTreeGeo()], [con, coniferGeo()]].forEach(function (set) {
      var im = inst(set[1], M.clayVC, set[0].length);
      set[0].forEach(function (t, i) { dummy.position.set(t[0], t[1], t[2]); dummy.rotation.set(0, t[5], 0); dummy.scale.setScalar(t[3]); dummy.updateMatrix(); im.setMatrixAt(i, dummy.matrix); });
      body.add(im);
    });
    var hm = inst(houseGeo(), M.clayVC, D.houses.length);
    D.houses.forEach(function (h, i) { dummy.position.set(h[0], h[1], h[2]); dummy.rotation.set(0, h[4], 0); dummy.scale.setScalar(h[3]); dummy.updateMatrix(); hm.setMatrixAt(i, dummy.matrix); });
    body.add(hm);
    var rocks = [[0.42, -0.06, 0.12, 0.055, 0], [-0.36, -0.14, 0.2, 0.04, 1], [-0.14, 0.02, -0.42, 0.032, 2]].map(function (r) {
      var m = new THREE.Mesh(rockGeo(r[4] + 3), M.rock); m.scale.setScalar(r[3] * 2); m.position.set(r[0], r[1], r[2]); m.rotation.y = r[4] * 2.1; inner.add(m);
      return { m: m, y: r[1], ph: r[4] * 2.3 };
    });
    var sp = speedOf(opts);
    group.userData.parts = { body: body, waterfall: fall, rocks: rocks.map(function (r) { return r.m; }) };
    group.userData.update = function (t) {
      t *= sp;
      body.position.y = 0.008 * Math.sin(t * 0.7);
      rocks.forEach(function (r) { r.m.position.y = r.y + 0.012 * Math.sin(t * 0.9 + r.ph); r.m.rotation.y = r.ph * 2 + t * 0.05; });
      fallTex.offset.y = -((t * 0.9) % 1);
    };
    return finish('floatingIsland', group, inner, opts, { mats: [fallMat], texs: [fallTex] });
  };

  // =============================================================================================
  // city block: nine blocks on a dark plinth, a setback tower in the middle, a park, cars on the
  // streets, and ~2,400 windows that light up as dusk falls
  // =============================================================================================
  function cityData(seed) {
    return cached('city:' + seed, function () {
      var THREE = T(), rnd = rng(seed * 13 + 5);
      var S = 0.72, mg = 0.034, ws = 0.052, b = (S - 2 * mg - 2 * ws) / 3, step = b + ws;
      var parts = [], wins = [], trees = [], lanes = [];
      var tones = ['#ebe7e1', '#e5e0d9', '#efece7', '#dfd9d0', '#e9e5df'];
      function tone() { return tones[(rnd() * tones.length) | 0]; }
      function windows(x, z, w, d, h, y0) {
        [[0, 0, d / 2, w], [PI, 0, -d / 2, w], [PI / 2, w / 2, 0, d], [-PI / 2, -w / 2, 0, d]].forEach(function (f) {
          var fw = f[3], cols = Math.max(1, Math.floor((fw - 0.008) / 0.0148)), sx = (fw - 0.008) / cols, rows = Math.floor((h - 0.014) / 0.0182);
          for (var r = 0; r < rows; r++) for (var c = 0; c < cols; c++) {
            var u = -fw / 2 + 0.004 + sx * (c + 0.5), wy = y0 + 0.011 + r * 0.0182 + 0.0058;
            var px, pz;
            if (f[0] === 0 || f[0] === PI) { px = x + (f[0] === 0 ? u : -u); pz = z + f[2] + (f[0] === 0 ? 0.0006 : -0.0006); }
            else { px = x + f[1] + (f[0] > 0 ? 0.0006 : -0.0006); pz = z + (f[0] > 0 ? -u : u); }
            var never = rnd() < 0.16, th = never ? 9 : rnd();
            wins.push([px, wy, pz, f[0], Math.min(sx * 0.62, 0.0092), 0.0108, th, rnd() < 0.2 ? 1 : 0]);
          }
        });
      }
      function building(x, z, w, d, h, y0, c) {
        parts.push({ g: rbox(w, h, d, 0.0022, 2), m: M4(x, y0 + h / 2, z), c: c });
        windows(x, z, w, d, h, y0);
      }
      function roof(x, z, w, d, y) {
        var n = (rnd() * 3) | 0;
        for (var i = 0; i < n; i++) {
          var bw = 0.008 + rnd() * 0.012, bd = 0.008 + rnd() * 0.01, bx = x + (rnd() - 0.5) * (w - bw - 0.008), bz = z + (rnd() - 0.5) * (d - bd - 0.008);
          if (rnd() < 0.3) { var cy = new THREE.CylinderGeometry(0.005, 0.005, 0.012, 10); parts.push({ g: cy, m: M4(bx, y + 0.006, bz), c: '#d4cdc3' }); }
          else parts.push({ g: rbox(bw, 0.006, bd, 0.0012, 1), m: M4(bx, y + 0.003, bz), c: '#d4cdc3' });
        }
      }
      var cityCenterTone = '#efece7';
      for (var bi = 0; bi < 3; bi++) for (var bj = 0; bj < 3; bj++) {
        var cx = (bi - 1) * step, cz = (bj - 1) * step;
        var park = bi === 0 && bj === 2;
        parts.push({ g: rbox(b, 0.006, b, 0.003, 2), m: M4(cx, 0.003, cz), c: park ? '#e4dfd6' : '#cdc6bc' });
        if (bi === 1 && bj === 1) {           // the setback tower
          var tw = b - 0.03;
          building(cx, cz, tw, tw, 0.2, 0.006, cityCenterTone);
          building(cx, cz, tw * 0.74, tw * 0.74, 0.14, 0.206, cityCenterTone);
          building(cx, cz, tw * 0.5, tw * 0.5, 0.07, 0.346, cityCenterTone);
          parts.push({ g: new THREE.CylinderGeometry(0.0012, 0.002, 0.07, 6), m: M4(cx, 0.451, cz), c: '#d4cdc3' });
          roof(cx, cz, tw, tw, 0.206);
          continue;
        }
        if (park) {
          parts.push({ g: rbox(b * 0.34, 0.004, b * 0.34, 0.002, 1), m: M4(cx + 0.02, 0.008, cz - 0.015), c: '#d6cfc5' });
          for (var k = 0; k < 9; k++) {
            var px = cx + (rnd() - 0.5) * (b - 0.03), pz = cz + (rnd() - 0.5) * (b - 0.03);
            if (Math.hypot(px - cx - 0.02, pz - cz + 0.015) < 0.04) continue;
            trees.push([px, 0.006, pz, 0.03 + rnd() * 0.018, rnd() * TAU]);
          }
          continue;
        }
        var dist = Math.hypot(cx, cz) / step, hmax = 0.3 - 0.11 * dist;
        var sch = rnd(), lots;
        if (sch < 0.3) lots = [[cx, cz, b - 0.024, b - 0.024]];
        else if (sch < 0.65) { var half = (b - 0.03) / 2; lots = rnd() < 0.5 ? [[cx - half / 2 - 0.003, cz, half, b - 0.024], [cx + half / 2 + 0.003, cz, half, b - 0.024]] : [[cx, cz - half / 2 - 0.003, b - 0.024, half], [cx, cz + half / 2 + 0.003, b - 0.024, half]]; }
        else { var q = (b - 0.03) / 2; lots = [[cx - q / 2 - 0.003, cz - q / 2 - 0.003, q, q], [cx + q / 2 + 0.003, cz - q / 2 - 0.003, q, q], [cx - q / 2 - 0.003, cz + q / 2 + 0.003, q, q], [cx + q / 2 + 0.003, cz + q / 2 + 0.003, q, q]]; }
        lots.forEach(function (L) {
          var h = lerp(0.05, hmax, Math.pow(rnd(), 0.9)), c = tone();
          building(L[0], L[1], L[2], L[3], h, 0.006, c);
          if (h > 0.13 && rnd() < 0.55) { var h2 = 0.03 + rnd() * 0.06; building(L[0], L[1], L[2] * 0.7, L[3] * 0.7, h2, 0.006 + h, c); roof(L[0], L[1], L[2] * 0.7, L[3] * 0.7, 0.006 + h + h2); }
          else roof(L[0], L[1], L[2], L[3], 0.006 + h);
        });
        // a street tree at two corners
        [[-1, -1], [1, 1]].forEach(function (s) { if (rnd() < 0.7) trees.push([cx + s[0] * (b / 2 - 0.006), 0.006, cz + s[1] * (b / 2 - 0.006), 0.02 + rnd() * 0.006, rnd() * TAU]); });
      }
      // lane dashes + crosswalks on the plinth
      var dash = new THREE.PlaneGeometry(1, 1); dash.rotateX(-PI / 2);
      [-1, 1].forEach(function (sgn) {
        var c = sgn * step / 2;
        for (var u = -S / 2 + 0.02; u < S / 2 - 0.02; u += 0.022) {
          var nearX = Math.abs(Math.abs(u) - step / 2) < ws / 2 + 0.004;
          if (nearX) continue;
          parts.push({ g: dash, m: M4(u, 0.0004, c, 0, 0, 0, 0.011, 1, 0.0013), c: '#7a7a7e' });
          parts.push({ g: dash, m: M4(c, 0.0004, u, 0, 0, 0, 0.0013, 1, 0.011), c: '#7a7a7e' });
        }
        // crosswalk stripes at each intersection edge
        [-1, 1].forEach(function (sgn2) {
          var c2 = sgn2 * step / 2;
          for (var k2 = -3; k2 <= 3; k2++) {
            parts.push({ g: dash, m: M4(c + k2 * 0.0062, 0.0004, c2 - ws / 2 - 0.006, 0, 0, 0, 0.0032, 1, 0.009), c: '#8a8a8e' });
            parts.push({ g: dash, m: M4(c2 - ws / 2 - 0.006, 0.0004, c + k2 * 0.0062, 0, 0, 0, 0.009, 1, 0.0032), c: '#8a8a8e' });
          }
        });
        lanes.push({ axis: 'x', c: c - 0.012, dir: 1 }, { axis: 'x', c: c + 0.012, dir: -1 }, { axis: 'z', c: c - 0.012, dir: -1 }, { axis: 'z', c: c + 0.012, dir: 1 });
      });
      var cityGeo = merge(parts);
      var plinth = rbox(S + 0.02, 0.045, S + 0.02, 0.01, 3); plinth.translate(0, -0.0225, 0);
      var car = merge([{ g: rbox(0.017, 0.0055, 0.0085, 0.002, 1), m: M4(0, 0.00375, 0), c: '#f1eee9' }, { g: rbox(0.009, 0.0042, 0.0074, 0.0015, 1), m: M4(-0.0015, 0.0075, 0), c: '#3a3a3c' }]);
      var cars = [], rc = rng(seed * 7 + 2);
      for (var i = 0; i < 22; i++) cars.push({ lane: lanes[i % lanes.length], ph: rc(), v: 0.045 + rc() * 0.03, dark: rc() < 0.25 });
      return { city: cityGeo, plinth: plinth, wins: wins, trees: trees, car: car, cars: cars, S: S };
    });
  }
  MODELS.cityBlock = function (opts) {
    opts = opts || {};
    var THREE = T(), M = mats(), D = cityData(opts.seed || 1), mo = newModel(), inner = mo.inner, group = mo.group;
    var plinth = new THREE.Mesh(D.plinth, M.dark); inner.add(plinth);
    inner.add(new THREE.Mesh(D.city, M.clayVC));
    var dummy = new THREE.Object3D(), N = D.wins.length;
    var plane = cached('winPlane', function () { return new THREE.PlaneGeometry(1, 1); });
    var win = inst(plane, M.window, N);
    D.wins.forEach(function (w, i) { dummy.position.set(w[0], w[1], w[2]); dummy.rotation.set(0, w[3], 0); dummy.scale.set(w[4], w[5], 1); dummy.updateMatrix(); win.setMatrixAt(i, dummy.matrix); win.setColorAt(i, C('#000000')); });
    win.userData.cast = false;
    inner.add(win);
    var trees = inst(roundTreeGeo(), M.clayVC, D.trees.length);
    D.trees.forEach(function (t, i) { dummy.position.set(t[0], t[1], t[2]); dummy.rotation.set(0, t[4], 0); dummy.scale.setScalar(t[3]); dummy.updateMatrix(); trees.setMatrixAt(i, dummy.matrix); });
    inner.add(trees);
    var cars = inst(D.car, M.clayVC, D.cars.length);
    D.cars.forEach(function (c, i) { cars.setColorAt(i, c.dark ? C('#5a5856') : C('#ffffff')); });
    if (opts.cars === false) cars.visible = false;
    inner.add(cars);
    var OFF = C('#38383b'), WARM = C('#ffc47a'), COOL = C('#ffdcaa'), arr = win.instanceColor.array, sp = speedOf(opts);
    var litOverride = typeof opts.lit === 'number' ? opts.lit : null, lastLit = -1;
    function litAt(t) { return litOverride != null ? litOverride : 0.08 + 0.86 * smooth(0.2, 4.2, t); }
    group.userData.setLit = function (k) { litOverride = k == null ? null : clamp(k, 0, 1); };
    group.userData.parts = { windows: win, cars: cars, trees: trees, plinth: plinth };
    group.userData.update = function (t) {
      t *= sp;
      if (!group.userData.overridden) {
        var L = litAt(t), epoch = Math.floor(t * 0.5);
        for (var i = 0; i < N; i++) {
          var w = D.wins[i], on = sat((L - w[6]) * 14);
          if (on > 0 && hash(i, epoch) < 0.012) on = 1 - on;            // the odd light switching
          var lit = w[7] ? COOL : WARM, o = i * 3;
          arr[o] = OFF.r + (lit.r - OFF.r) * on; arr[o + 1] = OFF.g + (lit.g - OFF.g) * on; arr[o + 2] = OFF.b + (lit.b - OFF.b) * on;
        }
        win.instanceColor.needsUpdate = true;
      }
      var half = D.S / 2 - 0.008;
      D.cars.forEach(function (c, i) {
        var u = frac(c.ph + t * c.v / D.S) * 2 * half - half, along = c.lane.dir > 0 ? u : -u;
        var edge = smooth(half, half - 0.03, Math.abs(along));
        if (c.lane.axis === 'x') { dummy.position.set(along, 0, c.lane.c); dummy.rotation.set(0, c.lane.dir > 0 ? 0 : PI, 0); }
        else { dummy.position.set(c.lane.c, 0, along); dummy.rotation.set(0, c.lane.dir > 0 ? -PI / 2 : PI / 2, 0); }
        dummy.scale.setScalar(Math.max(edge, 1e-4)); dummy.updateMatrix(); cars.setMatrixAt(i, dummy.matrix);
      });
      cars.instanceMatrix.needsUpdate = true;
    };
    return finish('cityBlock', group, inner, opts);
  };

  // =============================================================================================
  // ocean swell: a cut block of sea, Gerstner swell with foam on the crests, a small sailboat
  // =============================================================================================
  var WAVES = [ // dir (deg), wavelength, amplitude, steepness, phase
    [20, 0.62, 0.023, 0.85, 0.0], [-35, 0.37, 0.012, 0.85, 1.3], [62, 0.22, 0.0055, 0.8, 2.1], [-78, 0.135, 0.003, 0.75, 0.4], [8, 0.085, 0.0014, 0.7, 3.3], [110, 0.052, 0.0007, 0.6, 5.1]
  ].map(function (w) { var a = w[0] * PI / 180, k = TAU / w[1]; return { dx: Math.cos(a), dz: Math.sin(a), k: k, A: w[2], Q: w[3], w: Math.sqrt(9.81 * k) * 0.24, ph: w[4] }; });
  function waveH(x, z, t) { var h = 0; for (var i = 0; i < WAVES.length; i++) { var W = WAVES[i]; h += W.A * Math.sin(W.k * (W.dx * x + W.dz * z) - W.w * t + W.ph); } return h; }
  function waveGrad(x, z, t, out) {
    var gx = 0, gz = 0;
    for (var i = 0; i < WAVES.length; i++) { var W = WAVES[i], c = W.A * W.k * Math.cos(W.k * (W.dx * x + W.dz * z) - W.w * t + W.ph); gx += c * W.dx; gz += c * W.dz; }
    out[0] = gx; out[1] = gz; return out;
  }
  function boatGeo() {
    return cached('boat', function () {
      var THREE = T(), hull = new THREE.SphereGeometry(1, 24, 12, 0, TAU, PI / 2, PI / 2), p = hull.attributes.position;
      for (var k = 0; k < p.count; k++) {
        var x = p.getX(k), y = p.getY(k), z = p.getZ(k), bow = z > 0 ? 1 - 0.75 * z * z : 1 - 0.25 * z * z;
        p.setXYZ(k, x * 0.016 * bow, y * 0.011, z * 0.045);
      }
      hull.computeVertexNormals();
      var deck = new THREE.CircleGeometry(1, 24); deck.rotateX(-PI / 2); var dp = deck.attributes.position;
      for (k = 0; k < dp.count; k++) { var dz = dp.getZ(k), b2 = dz > 0 ? 1 - 0.75 * dz * dz : 1 - 0.25 * dz * dz; dp.setXYZ(k, dp.getX(k) * 0.016 * b2, 0.0005, dz * 0.045); }
      var mast = new THREE.CylinderGeometry(0.0011, 0.0014, 0.085, 6); mast.translate(0, 0.0425, 0.006);
      return merge([{ g: hull, c: '#efebe5' }, { g: deck, c: '#d7d0c6' }, { g: mast, c: '#bdb5aa' }, { g: rbox(0.012, 0.005, 0.016, 0.0015, 1), m: M4(0, 0.003, -0.012), c: '#e3ddd5' }]);
    });
  }
  function sailGeo() {
    return cached('sail', function () {
      var THREE = T(), pos = [], idx = [], col = [], N = 10;
      // main sail: luff along the mast, slight belly
      for (var i = 0; i <= N; i++) {
        var v = i / N, y = 0.008 + v * 0.072, foot = 0.04 * (1 - v);
        for (var j = 0; j <= 4; j++) { var u = j / 4; pos.push(Math.sin(u * PI) * 0.004 * (1 - v), y, 0.004 - u * foot); }
      }
      for (i = 0; i < N; i++) for (var j2 = 0; j2 < 4; j2++) { var a = i * 5 + j2; idx.push(a, a + 1, a + 6, a, a + 6, a + 5); }
      // jib
      var o = pos.length / 3;
      pos.push(0, 0.006, 0.04, 0, 0.07, 0.008, 0, 0.006, 0.01, 0.002, 0.03, 0.022);
      idx.push(o, o + 3, o + 2, o + 3, o + 1, o + 2);
      var sc = C('#f4f1ec'); for (var v = 0; v < pos.length / 3; v++) col.push(sc.r, sc.g, sc.b);
      return bufGeo(pos, idx, col);
    });
  }
  MODELS.ocean = function (opts) {
    opts = opts || {};
    var THREE = T(), M = mats(), S = opts.size || 0.8, DEP = opts.depth || 0.16, N = opts.segments || 72, mo = newModel(), inner = mo.inner, group = mo.group;
    var surf = new THREE.PlaneGeometry(S, S, N, N); surf.rotateX(-PI / 2);
    var sp0 = surf.attributes.position, nV = sp0.count;
    var base = new Float32Array(nV * 2); for (var i = 0; i < nV; i++) { base[i * 2] = sp0.getX(i); base[i * 2 + 1] = sp0.getZ(i); }
    surf.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(nV * 3), 3));
    var top = new THREE.Mesh(surf, M.water); inner.add(top);
    // four walls: top edge follows the surface, vertex colour darkens with depth
    var E = N + 1, wall = new THREE.BufferGeometry(), wpos = new Float32Array(4 * E * 2 * 3), wcol = new Float32Array(4 * E * 2 * 3), widx = [];
    var edges = [];
    for (var e = 0; e < 4; e++) for (var k = 0; k < E; k++) {
      var gi = e === 0 ? N * E + k : e === 1 ? (N - k) * E + N : e === 2 ? (N - k) : k * E;   // front(+z), right(+x), back(-z), left(-x)
      edges.push(gi);
    }
    for (e = 0; e < 4; e++) for (k = 0; k < N; k++) { var a = (e * E + k) * 2; widx.push(a, a + 3, a + 2, a, a + 1, a + 3); }
    wall.setAttribute('position', new THREE.BufferAttribute(wpos, 3));
    wall.setAttribute('color', new THREE.BufferAttribute(wcol, 3));
    wall.setIndex(widx);
    var walls = new THREE.Mesh(wall, M.water); inner.add(walls);
    var bottom = new THREE.Mesh(cached('oceanBottom', function () { var g = new THREE.PlaneGeometry(1, 1); g.rotateX(PI / 2); return g; }), M.dark);
    bottom.scale.set(S, 1, S); bottom.position.y = -DEP; inner.add(bottom);
    // wall colours are static (top lighter, deep below)
    var WT = C('#24577f'), WB = C('#060f18');
    for (i = 0; i < 4 * E; i++) { wcol.set([WT.r, WT.g, WT.b], i * 6); wcol.set([WB.r, WB.g, WB.b], i * 6 + 3); }
    var boat = new THREE.Group(); boat.add(new THREE.Mesh(boatGeo(), M.clayVC)); var sail = new THREE.Mesh(sailGeo(), M.clayDS); boat.add(sail);
    if (opts.boat === false) boat.visible = false;
    inner.add(boat);
    var DEEP = C('#0d263b'), MID = C('#1b4a6e'), CREST = C('#3f7ba6'), FOAM = C('#f1f4f6'), col = surf.attributes.color.array, pos = sp0.array, nor = surf.attributes.normal.array;
    var g2 = [0, 0], up = new THREE.Vector3(0, 1, 0), nrm = new THREE.Vector3(), q = new THREE.Quaternion(), qy = new THREE.Quaternion(), sp = speedOf(opts);
    var half = S / 2, Hmax = WAVES.reduce(function (s, w) { return s + w.A; }, 0);
    group.userData.parts = { surface: top, walls: walls, boat: boat };
    group.userData.update = function (t) {
      t *= sp;
      for (var i = 0; i < nV; i++) {
        var x = base[i * 2], z = base[i * 2 + 1], dx = 0, dz = 0, h = 0, jac = 0;
        var ef = smooth(0, 0.07, half - Math.abs(x)) * smooth(0, 0.07, half - Math.abs(z));
        for (var w = 0; w < WAVES.length; w++) {
          var W = WAVES[w], th = W.k * (W.dx * x + W.dz * z) - W.w * t + W.ph, s = Math.sin(th), c = Math.cos(th);
          h += W.A * s; dx -= W.Q * W.A * W.dx * c; dz -= W.Q * W.A * W.dz * c; jac += W.Q * W.A * W.k * s;
        }
        pos[i * 3] = x + dx * ef; pos[i * 3 + 1] = h; pos[i * 3 + 2] = z + dz * ef;
        var k = sat((h / Hmax) * 0.5 + 0.5), cc = k < 0.6 ? mixC(DEEP, MID, k / 0.6) : mixC(MID, CREST, (k - 0.6) / 0.4);
        var cr = cc.r, cg = cc.g, cb = cc.b, foam = smooth(0.56, 0.72, jac) * ef * 0.85;
        col[i * 3] = cr + (FOAM.r - cr) * foam; col[i * 3 + 1] = cg + (FOAM.g - cg) * foam; col[i * 3 + 2] = cb + (FOAM.b - cb) * foam;
      }
      // normals from grid neighbours
      for (var r = 0; r <= N; r++) for (var cI = 0; cI <= N; cI++) {
        var id = r * E + cI, l = r * E + Math.max(0, cI - 1), rr = r * E + Math.min(N, cI + 1), u = Math.max(0, r - 1) * E + cI, d = Math.min(N, r + 1) * E + cI;
        var ax = pos[rr * 3] - pos[l * 3], ay = pos[rr * 3 + 1] - pos[l * 3 + 1], az = pos[rr * 3 + 2] - pos[l * 3 + 2];
        var bx = pos[d * 3] - pos[u * 3], by = pos[d * 3 + 1] - pos[u * 3 + 1], bz = pos[d * 3 + 2] - pos[u * 3 + 2];
        var nx = by * az - bz * ay, ny = bz * ax - bx * az, nz = bx * ay - by * ax, ln = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        nor[id * 3] = nx / ln; nor[id * 3 + 1] = ny / ln; nor[id * 3 + 2] = nz / ln;
      }
      surf.attributes.position.needsUpdate = true; surf.attributes.normal.needsUpdate = true; surf.attributes.color.needsUpdate = true;
      for (var j = 0; j < edges.length; j++) {
        var v = edges[j], o = j * 6;
        wpos[o] = pos[v * 3]; wpos[o + 1] = pos[v * 3 + 1]; wpos[o + 2] = pos[v * 3 + 2];
        wpos[o + 3] = pos[v * 3]; wpos[o + 4] = -DEP; wpos[o + 5] = pos[v * 3 + 2];
      }
      wall.attributes.position.needsUpdate = true; wall.computeVertexNormals();
      // boat: drift on a slow loop, sit on the swell, lean with it
      var bx2 = 0.11 + 0.05 * Math.sin(t * 0.09), bz2 = -0.04 + 0.06 * Math.cos(t * 0.07);
      waveGrad(bx2, bz2, t, g2);
      boat.position.set(bx2, waveH(bx2, bz2, t) - 0.003, bz2);
      nrm.set(-g2[0], 1, -g2[1]).normalize();
      q.setFromUnitVectors(up, nrm); qy.setFromAxisAngle(up, 0.9 + 0.3 * Math.sin(t * 0.05));
      boat.quaternion.copy(q).multiply(qy);
    };
    return finish('ocean', group, inner, opts, { geos: [surf, wall] });
  };

  // =============================================================================================
  // weather: a cumulus cloud raining onto a small clay landscape, ripples where drops land
  // =============================================================================================
  function weatherData(seed) {
    return cached('weather:' + seed, function () {
      var R = 0.2, s0 = seed * 2.3, pud = [0.055, 0.045];
      function rFn() { return R; }
      function hFn(x, z) {
        var h = 0.012 * fbm(x * 9 + s0, 1.3, z * 9, 3) + 0.03 * Math.exp(-((x + 0.07) * (x + 0.07) + (z + 0.04) * (z + 0.04)) / 0.006);
        var rr = Math.sqrt(x * x + z * z) / R; h *= 1 - 0.4 * rr * rr;
        h -= 0.016 * Math.exp(-((x - pud[0]) * (x - pud[0]) + (z - pud[1]) * (z - pud[1])) / 0.0016);
        return h + 0.006;
      }
      var top = polarTop(120, 16, rFn, hFn, function (x, y) { return mixC(C('#e6e1d9'), C('#f0ede8'), smooth(0.0, 0.04, y)); });
      var side = skirt(120, 6, function (a, v) {
        var c = Math.cos(a), s = Math.sin(a), y0 = hFn(c * R, s * R), y = lerp(y0, -0.04, v);
        return [c * R, y, s * R, v < 0.12 ? C('#d9d2c8') : mixC(C('#d6cfc5'), C('#c3bbb0'), 0.5 + 0.5 * Math.sin(y * 260))];
      });
      var puddle = waterFrom(top, pud[0], pud[1], 0.05, hFn(pud[0], pud[1]) + 0.009);
      return { top: top, side: side, puddle: puddle, hFn: hFn, R: R };
    });
  }
  MODELS.weather = function (opts) {
    opts = opts || {};
    var THREE = T(), M = mats(), D = weatherData(opts.seed || 1), mo = newModel(), inner = mo.inner, group = mo.group;
    inner.add(new THREE.Mesh(D.top, M.clayVC)); inner.add(new THREE.Mesh(D.side, M.clayVC)); inner.add(new THREE.Mesh(D.puddle, M.sea));
    var tr1 = new THREE.Mesh(coniferGeo(), M.clayVC); tr1.scale.setScalar(0.075); tr1.position.set(-0.07, D.hFn(-0.07, -0.04) - 0.002, -0.04); inner.add(tr1);
    var tr2 = new THREE.Mesh(roundTreeGeo(), M.clayVC); tr2.scale.setScalar(0.055); tr2.position.set(-0.12, D.hFn(-0.12, 0.05) - 0.002, 0.05); inner.add(tr2);
    var tr3 = new THREE.Mesh(coniferGeo(), M.clayVC); tr3.scale.setScalar(0.05); tr3.position.set(-0.025, D.hFn(-0.025, -0.1) - 0.002, -0.1); inner.add(tr3);
    [[0.1, -0.11, 0.06, 0], [0.13, 0.1, 0.045, 1], [-0.15, -0.07, 0.04, 0]].forEach(function (p) {
      var m = new THREE.Mesh(p[3] ? roundTreeGeo() : coniferGeo(), M.clayVC); m.scale.setScalar(p[2]); m.position.set(p[0], D.hFn(p[0], p[1]) - 0.002, p[1]); m.rotation.y = p[0] * 9; inner.add(m);
    });
    var cloudY = 0.4, cloud = new THREE.Mesh(cloudGeo(2), M.soft); cloud.position.y = cloudY; inner.add(cloud);
    var ND = opts.drops || 150, drop = cached('drop', function () { var g = new THREE.CylinderGeometry(0.0011, 0.0011, 1, 5, 1); return g; });
    var rain = inst(drop, M.rain, ND); rain.userData.cast = false; inner.add(rain);
    var NR = 22, ring = cached('rippleRing', function () { var g = new THREE.RingGeometry(0.82, 1, 40); g.rotateX(-PI / 2); return g; });
    var rip = inst(ring, M.ripple, NR); rip.userData.morph = false; inner.add(rip);
    for (var i = 0; i < NR; i++) rip.setColorAt(i, C('#000000'));
    var r = rng(41), drops = [];
    for (i = 0; i < ND; i++) drops.push({ ph: r(), sp: 0.85 + r() * 0.3 });
    var dummy = new THREE.Object3D(), top = cloudY - 0.05, L = 0.4, LEN = 0.045, sp = speedOf(opts), rc = rip.instanceColor.array;
    function spot(i, n) { // where drop i falls in cycle n: inside the cloud's footprint, on the tile
      var a = hash(i, n * 1.7) * TAU, rr = Math.sqrt(hash(i + 0.5, n)) ;
      return [Math.cos(a) * rr * 0.16, Math.sin(a) * rr * 0.085];
    }
    group.userData.parts = { cloud: cloud, rain: rain, ripples: rip };
    group.userData.update = function (t) {
      t *= sp;
      cloud.position.y = cloudY + 0.006 * Math.sin(t * 0.6);
      cloud.rotation.y = 0.08 * Math.sin(t * 0.17);
      for (var i = 0; i < ND; i++) {
        var d = drops[i], f = t * d.sp * 2.2 / L + d.ph, n = Math.floor(f), c = f - n, p = spot(i, n);
        var g = D.hFn(p[0], p[1]), y = top - c * (top - g);
        var s = smooth(0, 0.08, c) * smooth(1, 0.94, c);
        dummy.position.set(p[0], y + LEN / 2 * s, p[1]); dummy.rotation.set(0, 0, 0); dummy.scale.set(1, LEN * Math.max(s, 1e-3), 1); dummy.updateMatrix();
        rain.setMatrixAt(i, dummy.matrix);
        if (i < NR) {
          var age = c * L / (d.sp * 2.2), pp = spot(i, n - 1), rad = 0.003 + age * 0.07, fadeK = sat(1 - age / 0.26);
          dummy.position.set(pp[0], D.hFn(pp[0], pp[1]) + 0.0015, pp[1]); dummy.scale.setScalar(rad); dummy.updateMatrix();
          rip.setMatrixAt(i, dummy.matrix);
          var v = fadeK * fadeK * 0.45; rc[i * 3] = rc[i * 3 + 1] = rc[i * 3 + 2] = v;
        }
      }
      rain.instanceMatrix.needsUpdate = true; rip.instanceMatrix.needsUpdate = true; rip.instanceColor.needsUpdate = true;
    };
    return finish('weather', group, inner, opts);
  };

  // =============================================================================================
  // solar system: an emissive sun, six planets on hairline orbits (one banded, one ringed, one with
  // a moon), and an asteroid belt
  // =============================================================================================
  function solarData() {
    return cached('solar', function () {
      var THREE = T(), sphere = new THREE.SphereGeometry(1, 40, 28);
      var banded = new THREE.SphereGeometry(1, 48, 32), bp = banded.attributes.position, col = [];
      for (var k = 0; k < bp.count; k++) {
        var y = bp.getY(k), b = 0.5 + 0.5 * Math.sin(y * 13 + 1.5 * noise3(bp.getX(k) * 2, y * 6, bp.getZ(k) * 2));
        var c = mixC(C('#efebe5'), C('#b9ae9f'), b * b * b); col.push(c.r, c.g, c.b);
      }
      banded.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      var blue = new THREE.SphereGeometry(1, 40, 28), bl = blue.attributes.position, col2 = [];
      for (k = 0; k < bl.count; k++) { var n = fbm(bl.getX(k) * 1.6, bl.getY(k) * 1.6, bl.getZ(k) * 1.6 + 4, 4); var c2 = n > 0.04 ? C('#e9e4dd') : C('#8fb5d4'); if (Math.abs(bl.getY(k)) > 0.86) c2 = C('#f7f6f3'); col2.push(c2.r, c2.g, c2.b); }
      blue.setAttribute('color', new THREE.Float32BufferAttribute(col2, 3));
      var ring = new THREE.RingGeometry(1.35, 2.25, 96, 6), rp = ring.attributes.position, rcol = [];
      for (k = 0; k < rp.count; k++) { var rr = Math.hypot(rp.getX(k), rp.getY(k)), c3 = mixC(C('#e2dcd3'), C('#c8bfb3'), 0.5 + 0.5 * Math.sin(rr * 26)); if (rr > 1.95 && rr < 2.02) c3 = C('#8c857c'); rcol.push(c3.r, c3.g, c3.b); }
      ring.setAttribute('color', new THREE.Float32BufferAttribute(rcol, 3)); ring.rotateX(-PI / 2);
      var loop = new THREE.BufferGeometry(), lp = [];
      for (k = 0; k <= 200; k++) { var a = k / 200 * TAU; lp.push(Math.cos(a), 0, Math.sin(a)); }
      loop.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
      var rock = new THREE.IcosahedronGeometry(1, 0);
      return { sphere: sphere, banded: banded, blue: blue, ring: ring, loop: loop, rock: rock };
    });
  }
  MODELS.solarSystem = function (opts) {
    opts = opts || {};
    var THREE = T(), M = mats(), D = solarData(), mo = newModel(), inner = mo.inner, group = mo.group;
    var sun = new THREE.Mesh(D.sphere, M.sun); sun.scale.setScalar(0.072); sun.userData.cast = false; inner.add(sun);
    var stone = M.stone || (M.stone = new THREE.MeshStandardMaterial({ color: lin('#cfc8be'), roughness: 0.85, envMapIntensity: 0.3 }));
    var defs = [ // orbit r, size, geometry, material, phase
      [0.14, 0.015, 'sphere', stone, 0.4], [0.195, 0.024, 'sphere', M.clay, 2.6], [0.26, 0.027, 'blue', M.clayVC, 4.4],
      [0.325, 0.019, 'sphere', stone, 1.1], [0.43, 0.056, 'banded', M.clayVC, 3.3], [0.555, 0.042, 'banded', M.clayVC, 5.4]
    ];
    var planets = defs.map(function (d, i) {
      var pivot = new THREE.Group(); inner.add(pivot);
      var line = new THREE.Line(D.loop, M.orbit); line.scale.setScalar(d[0]); line.userData.morph = false; inner.add(line);
      var p = new THREE.Mesh(D[d[2]], d[3]); p.scale.setScalar(d[1]); p.position.x = d[0]; pivot.add(p);
      if (i === 5) { var holder = new THREE.Group(); holder.position.x = d[0]; holder.rotation.z = 0.42; holder.rotation.x = 0.18; pivot.add(holder); var rg = new THREE.Mesh(D.ring, M.clayDS); rg.scale.setScalar(d[1]); holder.add(rg); }
      var moon = null;
      if (i === 2) { moon = new THREE.Mesh(D.sphere, stone); moon.scale.setScalar(0.0075); pivot.add(moon); }
      return { pivot: pivot, p: p, r: d[0], ph: d[4], w: 0.95 * Math.pow(0.15 / d[0], 1.5), moon: moon };
    });
    var NA = 140, belt = inst(D.rock, stone, NA), r = rng(5), rocks = [], dummy = new THREE.Object3D();
    for (var i = 0; i < NA; i++) {
      var a = r() * TAU, rr = 0.36 + r() * 0.04 + (r() - 0.5) * 0.012, s = 0.0018 + r() * r() * 0.004;
      dummy.position.set(Math.cos(a) * rr, (r() - 0.5) * 0.01, Math.sin(a) * rr); dummy.rotation.set(r() * 3, r() * 3, r() * 3); dummy.scale.set(s, s * (0.6 + r() * 0.4), s * (0.7 + r() * 0.5)); dummy.updateMatrix();
      belt.setMatrixAt(i, dummy.matrix);
    }
    var beltPivot = new THREE.Group(); beltPivot.add(belt); inner.add(beltPivot);
    var sp = speedOf(opts);
    group.userData.parts = { sun: sun, planets: planets.map(function (p) { return p.p; }), belt: belt };
    group.userData.update = function (t) {
      t *= sp;
      planets.forEach(function (p, i) {
        p.pivot.rotation.y = -(p.ph + t * p.w * 0.5);
        p.p.rotation.y = t * (0.6 + i * 0.1);
        if (p.moon) { var ma = t * 1.6; p.moon.position.set(p.r + Math.cos(ma) * 0.045, 0.005 * Math.sin(ma), Math.sin(ma) * 0.045); }
      });
      beltPivot.rotation.y = -t * 0.05;
      sun.rotation.y = t * 0.05;
    };
    return finish('solarSystem', group, inner, opts);
  };

  // =============================================================================================
  // whale: a humpback, ~1 m long, throat pleats, tubercles, long scalloped flippers, notched
  // flukes; swims with a slow vertical tail beat
  // =============================================================================================
  function keyed(keys, s) {
    if (s <= keys[0][0]) return keys[0][1];
    for (var i = 1; i < keys.length; i++) if (s <= keys[i][0]) {
      var a = keys[i - 1], b = keys[i], k = (s - a[0]) / (b[0] - a[0]);
      // Catmull-Rom between neighbours for a smooth profile
      var p0 = (keys[i - 2] || a)[1], p1 = a[1], p2 = b[1], p3 = (keys[i + 1] || b)[1], k2 = k * k, k3 = k2 * k;
      return 0.5 * (2 * p1 + (-p0 + p2) * k + (2 * p0 - 5 * p1 + 4 * p2 - p3) * k2 + (-p0 + 3 * p1 - 3 * p2 + p3) * k3);
    }
    return keys[keys.length - 1][1];
  }
  var WH = {
    Lb: 0.8, z0: 0.48,
    W: [[0, 0.01], [0.02, 0.031], [0.06, 0.05], [0.13, 0.066], [0.23, 0.082], [0.34, 0.088], [0.47, 0.082], [0.6, 0.066], [0.73, 0.045], [0.85, 0.026], [0.94, 0.014], [1, 0.008]],
    H: [[0, 0.007], [0.02, 0.02], [0.06, 0.034], [0.13, 0.05], [0.23, 0.066], [0.34, 0.075], [0.47, 0.073], [0.6, 0.064], [0.73, 0.05], [0.85, 0.034], [0.94, 0.022], [1, 0.014]],
    Y: [[0, -0.014], [0.12, -0.006], [0.3, 0], [0.6, 0.004], [1, 0.006]]
  };
  function whaleData() {
    return cached('whale', function () {
      var THREE = T(), NS = 84, NC = 144, pos = [], idx = [], sArr = [];
      var tub = []; var rt = rng(23);
      for (var i = 0; i < 22; i++) tub.push([0.02 + rt() * 0.16, PI / 2 + (rt() - 0.5) * 1.3, 0.0016 + rt() * 0.0012]);
      for (i = 0; i < 8; i++) tub.push([0.03 + rt() * 0.1, (rt() < 0.5 ? -0.25 : PI + 0.25) + (rt() - 0.5) * 0.2, 0.0014]);
      function surf(s, ph) {
        var w = keyed(WH.W, s), h = keyed(WH.H, s), cy = keyed(WH.Y, s), c = Math.cos(ph), sn = Math.sin(ph), e = 2.5;
        var x = w * Math.sign(c) * Math.pow(Math.abs(c), 2 / e), y = h * Math.sign(sn) * Math.pow(Math.abs(sn), 2 / e);
        if (sn > 0) y *= lerp(0.78, 1, smooth(0.04, 0.32, s));
        else y *= 1 + 0.14 * smooth(0.04, 0.16, s) * (1 - smooth(0.3, 0.5, s));
        var rad = 1;
        // throat pleats
        var env = smooth(0.03, 0.1, s) * (1 - smooth(0.36, 0.5, s)) * smooth(-0.3, -0.6, sn);
        rad -= 0.03 * env * (0.5 + 0.5 * Math.cos(ph * 36));
        // mouth line along each side
        var psi = Math.atan2(sn, Math.abs(c)), mp = -0.22 + 0.5 * s, me = 1 - smooth(0.15, 0.2, s);
        rad -= 0.05 * me * Math.exp(-Math.pow((psi - mp) / 0.045, 2));
        // tubercles
        for (var k = 0; k < tub.length; k++) {
          var tb = tub[k], dph = Math.atan2(Math.sin(ph - tb[1]), Math.cos(ph - tb[1])), ds = s - tb[0];
          var b = Math.exp(-(ds * ds) / 0.00006 - (dph * dph) / 0.006);
          if (b > 0.01) rad += b * tb[2] / Math.max(0.02, Math.hypot(x, y));
        }
        return [x * rad, cy + y * rad];
      }
      var z0 = WH.z0, Lb = WH.Lb;
      pos.push(0, keyed(WH.Y, 0), z0 + 0.004); sArr.push(0);
      for (i = 1; i < NS; i++) {
        var s = Math.pow(i / NS, 1.1);
        for (var j = 0; j < NC; j++) { var p = surf(s, j / NC * TAU); pos.push(p[0], p[1], z0 - s * Lb); sArr.push(s); }
      }
      pos.push(0, keyed(WH.Y, 1), z0 - Lb - 0.004); sArr.push(1);
      for (j = 0; j < NC; j++) idx.push(0, 1 + (j + 1) % NC, 1 + j);
      for (i = 0; i < NS - 2; i++) for (j = 0; j < NC; j++) {
        var a = 1 + i * NC + j, b2 = 1 + i * NC + (j + 1) % NC, c2 = 1 + (i + 1) * NC + (j + 1) % NC, d2 = 1 + (i + 1) * NC + j;
        idx.push(a, b2, c2, a, c2, d2);
      }
      var last = 1 + (NS - 2) * NC, tip = last + NC;
      for (j = 0; j < NC; j++) idx.push(last + j, last + (j + 1) % NC, tip);
      var body = bufGeo(pos, idx);
      orient(body, function (x, y, z) { return [x, y - keyed(WH.Y, 0.4), 0]; });
      body.setAttribute('sAlong', new THREE.Float32BufferAttribute(sArr, 1));
      // pectoral flipper: lofted, scalloped leading edge, pointing +x
      var NU = 44, NA = 18, fp = [], fi = [], span = 0.27;
      for (i = 0; i < NU; i++) {
        var u = i / NU, ch = 0.066 * (1 - 0.68 * u) * Math.sqrt(Math.max(0, 1 - Math.pow(u, 6))), sw = -0.055 * Math.pow(u, 1.4);
        var le = sw + ch * 0.42 + 0.0032 * Math.max(0, Math.sin(u * PI * 11)) * smooth(0.15, 0.35, u), te = sw - ch * 0.58, th = 0.24 * ch * (1 - 0.35 * u);
        for (j = 0; j < NA; j++) {
          var al = j / NA * TAU, zc = (le + te) / 2 + (le - te) / 2 * Math.cos(al), yy = th / 2 * Math.sin(al) * (Math.cos(al) > 0 ? 1 : 0.75);
          fp.push(u * span, yy - 0.012 * u * u, zc);
        }
      }
      fp.push(span + 0.004, -0.013, -0.058);
      for (i = 0; i < NU - 1; i++) for (j = 0; j < NA; j++) { var a3 = i * NA + j, b3 = i * NA + (j + 1) % NA, c3 = (i + 1) * NA + (j + 1) % NA, d3 = (i + 1) * NA + j; fi.push(a3, b3, c3, a3, c3, d3); }
      var ft = fp.length / 3 - 1, fl = (NU - 1) * NA;
      for (j = 0; j < NA; j++) fi.push(fl + j, fl + (j + 1) % NA, ft);
      var fin = bufGeo(fp, fi);
      orient(fin, function (x, y, z) { return [0, y + 0.012 * (x / span) * (x / span), z + 0.055 * Math.pow(x / span, 1.4) - 0.004]; });
      // flukes: outline in the x/y plane, extruded thin, laid flat (shape +y → +z)
      var sh = new THREE.Shape(), NP = 26, sp2 = 0.155, pts = [];
      for (i = 0; i <= NP; i++) { var x = i / NP * sp2; pts.push([x, 0.032 - 0.1 * Math.pow(i / NP, 1.9)]); }
      pts.push([sp2 + 0.004, -0.074]);
      for (i = NP; i >= 0; i--) { x = i / NP * sp2; pts.push([x, -0.034 - 0.045 * (i / NP) + 0.0024 * Math.sin(i * 1.9) * (i > 3 && i < NP - 2 ? 1 : 0) + (i === 0 ? 0.008 : 0)]); }
      var full = pts.concat(pts.slice().reverse().map(function (p) { return [-p[0], p[1]]; }));
      sh.moveTo(full[0][0], full[0][1]); for (i = 1; i < full.length; i++) sh.lineTo(full[i][0], full[i][1]);
      var fl2 = new THREE.ExtrudeGeometry(sh, { depth: 0.004, bevelEnabled: true, bevelThickness: 0.0028, bevelSize: 0.0032, bevelSegments: 3, curveSegments: 4 });
      fl2.translate(0, 0, -0.002); fl2.rotateX(PI / 2);
      fl2 = crease(fl2, 60);
      // dorsal fin
      var ds2 = new THREE.Shape(); ds2.moveTo(0.03, 0); ds2.quadraticCurveTo(0.008, 0.008, -0.004, 0.026); ds2.quadraticCurveTo(-0.012, 0.03, -0.016, 0.022); ds2.quadraticCurveTo(-0.025, 0.006, -0.04, 0); ds2.lineTo(0.03, 0);
      var dorsal = new THREE.ExtrudeGeometry(ds2, { depth: 0.004, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.003, bevelSegments: 3, curveSegments: 8 });
      dorsal.translate(0, -0.004, -0.002); dorsal.rotateY(PI / 2);   // shape x → -z (front to +z after flip below)
      dorsal.rotateY(PI);
      dorsal = crease(dorsal, 60);
      return { body: body, fin: fin, flukes: fl2, dorsal: dorsal, eye: new THREE.SphereGeometry(1, 12, 8) };
    });
  }
  MODELS.whale = function (opts) {
    opts = opts || {};
    var THREE = T(), M = mats(), D = whaleData(), mo = newModel(), inner = mo.inner, group = mo.group;
    var geo = D.body.clone(); // per instance: deformed every frame
    var body = new THREE.Mesh(geo, M.clay); inner.add(body);
    var P = geo.attributes.position, N = geo.attributes.normal, S = geo.attributes.sAlong;
    var bp = Float32Array.from(P.array), bn = Float32Array.from(N.array);
    var z0 = WH.z0, Lb = WH.Lb;
    function at(s) { return { y: keyed(WH.Y, s), z: z0 - s * Lb, w: keyed(WH.W, s), h: keyed(WH.H, s) }; }
    var flukes = new THREE.Mesh(D.flukes, M.clay); var tailPivot = new THREE.Group(); tailPivot.add(flukes); inner.add(tailPivot);
    flukes.position.z = 0.012;
    var dorsal = new THREE.Mesh(D.dorsal, M.clay); var dPivot = new THREE.Group(); dPivot.add(dorsal); inner.add(dPivot);
    var fins = [1, -1].map(function (sd) {
      var pv = new THREE.Group(), m = new THREE.Mesh(D.fin, M.clay); pv.add(m); pv.scale.x = sd; inner.add(pv);
      return { pv: pv, m: m, sd: sd };
    });
    var eyes = [1, -1].map(function (sd) { var e = new THREE.Mesh(D.eye, M.dark); e.scale.set(0.0042, 0.0034, 0.0046); inner.add(e); return { m: e, sd: sd }; });
    var sp = speedOf(opts), NSAMP = 101, dyS = new Float32Array(NSAMP), slS = new Float32Array(NSAMP);
    var om = TAU * 0.3, kap = 2.6;
    function dy(s, t) { var A = 0.003 + 0.04 * Math.pow(smooth(0.32, 1, s), 1.5); return A * Math.sin(om * t - kap * s) - 0.004 * (1 - s) * Math.sin(om * t + 0.6); }
    group.userData.parts = { body: body, flukes: flukes, dorsal: dorsal, flippers: fins.map(function (f) { return f.m; }) };
    group.userData.update = function (t) {
      t *= sp;
      for (var i = 0; i < NSAMP; i++) { var s = i / (NSAMP - 1); dyS[i] = dy(s, t); slS[i] = -(dy(Math.min(1, s + 0.005), t) - dy(Math.max(0, s - 0.005), t)) / (0.01 * Lb) * (s > 0.005 && s < 0.995 ? 1 : 0.5); }
      var pa = P.array, na = N.array, sa = S.array;
      for (var v = 0; v < P.count; v++) {
        var f = sa[v] * (NSAMP - 1), i0 = Math.min(NSAMP - 2, f | 0), k = f - i0, d = dyS[i0] + (dyS[i0 + 1] - dyS[i0]) * k, sl = slS[i0] + (slS[i0 + 1] - slS[i0]) * k;
        pa[v * 3 + 1] = bp[v * 3 + 1] + d;
        var nx = bn[v * 3], ny = bn[v * 3 + 1], nz = bn[v * 3 + 2] - sl * bn[v * 3 + 1], ln = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        na[v * 3] = nx / ln; na[v * 3 + 1] = ny / ln; na[v * 3 + 2] = nz / ln;
      }
      P.needsUpdate = true; N.needsUpdate = true;
      // the slope here is dy/dz (z runs nose → tail as s grows, so d/dz = -d/ds / Lb)
      var e = at(1), tailSl = slS[NSAMP - 1];
      tailPivot.position.set(0, e.y + dyS[NSAMP - 1], e.z + 0.004);
      tailPivot.rotation.x = Math.atan(tailSl) * -1 - 0.32 * Math.cos(om * t - kap - 0.4);
      var ds = 0.64, dd = at(ds), di = Math.round(ds * (NSAMP - 1));
      dPivot.position.set(0, dd.y + dd.h * 0.98 + dyS[di] - 0.002, dd.z); dPivot.rotation.x = -Math.atan(slS[di]);
      var fs = 0.23, fa = at(fs), fiI = Math.round(fs * (NSAMP - 1));
      fins.forEach(function (fn) {
        fn.pv.position.set(fa.w * 0.8 * fn.sd, fa.y - fa.h * 0.48 + dyS[fiI], fa.z);
        fn.pv.rotation.set(0.1, fn.sd * 0.42, fn.sd * (-0.55 + 0.09 * Math.sin(om * t * 0.5 + 0.7)), 'YXZ');
      });
      var es = 0.19, ea = at(es), eI = Math.round(es * (NSAMP - 1));
      eyes.forEach(function (ey) { ey.m.position.set(ea.w * 0.93 * ey.sd, ea.y - ea.h * 0.12 + dyS[eI], ea.z); ey.m.rotation.y = ey.sd * 0.3; });
    };
    return finish('whale', group, inner, opts, { geos: [geo] });
  };

  // =============================================================================================
  // flock: instanced birds streaming along a figure-eight, flapping and gliding, banking in turns
  // =============================================================================================
  function birdData() {
    return cached('bird', function () {
      var THREE = T();
      var body = new THREE.SphereGeometry(1, 14, 10), head = new THREE.SphereGeometry(1, 12, 8), beak = new THREE.ConeGeometry(0.0016, 0.007, 6);
      beak.rotateX(PI / 2);
      var tail = new THREE.Shape(); tail.moveTo(-0.004, 0); tail.lineTo(0.004, 0); tail.lineTo(0.007, -0.013); tail.lineTo(0, -0.01); tail.lineTo(-0.007, -0.013); tail.lineTo(-0.004, 0);
      var tg = new THREE.ShapeGeometry(tail); tg.rotateX(-PI / 2); tg.rotateX(PI); tg.translate(0, 0, -0.016);
      var tgn = new THREE.ShapeGeometry(tail); tgn.rotateX(PI / 2); tgn.translate(0, 0.0003, -0.016);
      var bodyGeo = merge([
        { g: body, m: M4(0, 0, 0, 0, 0, 0, 0.0046, 0.0044, 0.018), c: '#efebe5' },
        { g: head, m: M4(0, 0.0018, 0.0145, 0, 0, 0, 0.0039), c: '#f2efea' },
        { g: beak, m: M4(0, 0.0014, 0.0205, 0, 0, 0, 0.75), c: '#77716a' },
        { g: tgn, c: '#e2ddd5' }
      ]);
      // wing: root at x=0, tip at +x, swept with a gull bend; thin double-sided
      var w = new THREE.Shape();
      w.moveTo(0, 0.007); w.bezierCurveTo(0.012, 0.01, 0.022, 0.0095, 0.03, 0.005); w.bezierCurveTo(0.04, 0.0, 0.05, -0.008, 0.058, -0.017);
      w.bezierCurveTo(0.047, -0.011, 0.034, -0.007, 0.022, -0.007); w.bezierCurveTo(0.012, -0.007, 0.005, -0.006, 0, -0.006); w.lineTo(0, 0.007);
      var wing = new THREE.ShapeGeometry(w, 10); wing.rotateX(PI / 2);   // shape y → z
      var wp = wing.attributes.position; for (var k = 0; k < wp.count; k++) { var x = wp.getX(k); wp.setY(k, 0.0016 * Math.sin(Math.min(1, x / 0.03) * PI)); }
      wing.computeVertexNormals();
      var cols = []; for (k = 0; k < wp.count; k++) { var c = wp.getX(k) > 0.046 ? C('#a59e95') : C('#efebe5'); cols.push(c.r, c.g, c.b); }
      wing.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
      var wingL = wing.clone(); wingL.scale(-1, 1, 1);
      var I = wingL.index.array; for (k = 0; k < I.length; k += 3) { var tmp = I[k + 1]; I[k + 1] = I[k + 2]; I[k + 2] = tmp; }
      wingL.computeVertexNormals();
      return { body: bodyGeo, wingR: wing, wingL: wingL };
    });
  }
  MODELS.flock = function (opts) {
    opts = opts || {};
    var THREE = T(), M = mats(), D = birdData(), NB = opts.count || 56, mo = newModel(), inner = mo.inner, group = mo.group;
    var body = inst(D.body, M.clayVC, NB), wr = inst(D.wingR, M.clayDS, NB), wl = inst(D.wingL, M.clayDS, NB);
    inner.add(body, wr, wl);
    var r = rng(opts.seed || 8), birds = [];
    for (var i = 0; i < NB; i++) birds.push({ lag: Math.pow(r(), 1.3) * 3.0, ox: (r() - 0.5) * 0.14, oy: (r() - 0.5) * 0.08, ph: r() * TAU, fr: 5.2 + r() * 1.6, wob: r() * TAU, s: 0.85 + r() * 0.3 });
    var SX = 0.42, SZ = 0.27, SY = 0.07;
    function path(u, out) { out.set(SX * Math.sin(u), SY * Math.sin(2 * u + 0.6), SZ * Math.sin(2 * u)); return out; }
    var P0 = new THREE.Vector3(), P1 = new THREE.Vector3(), P2 = new THREE.Vector3(), fw = new THREE.Vector3(), side = new THREE.Vector3(), up = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
    var tv = new THREE.Vector3(), ZA = new THREE.Vector3(0, 0, 1), mB = new THREE.Matrix4(), mW = new THREE.Matrix4(), mR = new THREE.Matrix4(), mT = new THREE.Matrix4(), q = new THREE.Quaternion(), qb = new THREE.Quaternion(), sc = new THREE.Vector3();
    var sp = speedOf(opts);
    group.userData.parts = { bodies: body, wings: [wr, wl] };
    group.userData.update = function (t) {
      t *= sp;
      for (var i = 0; i < NB; i++) {
        var b = birds[i], u = t * 0.42 - b.lag;
        path(u, P0); path(u + 0.01, P1); path(u + 0.02, P2);
        fw.subVectors(P1, P0).normalize();
        side.crossVectors(Y, fw).normalize();
        var turn = tv.subVectors(P2, P1).normalize().sub(fw).dot(side) * 60;    // lateral curvature
        var ox = b.ox * (1 + 0.35 * Math.sin(t * 0.7 + b.wob)), oy = b.oy + 0.012 * Math.sin(t * 1.1 + b.wob);
        P0.addScaledVector(side, ox).addScaledVector(Y, oy);
        up.crossVectors(fw, side).normalize();
        mB.makeBasis(side, up, fw);                            // right-handed: side × up = forward
        q.setFromRotationMatrix(mB);
        qb.setFromAxisAngle(ZA, clamp(-turn, -0.7, 0.7)); q.multiply(qb);
        sc.setScalar(b.s);
        mB.compose(P0, q, sc);
        body.setMatrixAt(i, mB);
        var glide = smooth(0.2, 0.75, Math.sin(t * 0.55 + b.wob * 2)), flap = (1 - glide) * Math.sin(t * b.fr + b.ph);
        var ang = 0.12 + 0.62 * flap - 0.05 * glide;
        mR.makeRotationZ(ang); mT.makeTranslation(0.0032, 0.0018, 0.003); mW.multiplyMatrices(mB, mT).multiply(mR); wr.setMatrixAt(i, mW);
        mR.makeRotationZ(-ang); mT.makeTranslation(-0.0032, 0.0018, 0.003); mW.multiplyMatrices(mB, mT).multiply(mR); wl.setMatrixAt(i, mW);
      }
      body.instanceMatrix.needsUpdate = wr.instanceMatrix.needsUpdate = wl.instanceMatrix.needsUpdate = true;
    };
    var B = new THREE.Box3(new THREE.Vector3(-SX - 0.13, -SY - 0.07, -SZ - 0.12), new THREE.Vector3(SX + 0.13, SY + 0.07, SZ + 0.12));
    return finish('flock', group, inner, opts, null, B);
  };

  // =============================================================================================
  // mountain range: a cut block of terrain (ridged peaks, snow above the line, strata on the cut
  // faces), a lake in a valley, conifer forest on the low slopes, two clouds drifting through
  // =============================================================================================
  function mountainData(seed) {
    return cached('mountains:' + seed, function () {
      var THREE = T(), W = 1.0, Dp = 0.56, NX = 150, NZ = 84, s0 = seed * 4.1, lake = [0.24, 0.165, 0.07];
      // massifs: [x, z, sigma, height]
      var peaks = [[-0.1, -0.05, 0.11, 0.19], [0.14, -0.09, 0.09, 0.15], [-0.34, -0.03, 0.08, 0.11], [0.37, -0.1, 0.07, 0.08], [0.02, -0.17, 0.07, 0.09], [-0.22, -0.16, 0.06, 0.07]];
      function H(x, z) {
        var ridgeZ = 0.04 * Math.sin(x * 4.5 + 0.6) - 0.05;
        var m = Math.exp(-Math.pow((z - ridgeZ) / 0.16, 2));
        var r = ridged(x * 3.1 + s0, 0.37, z * 3.1, 5), r2 = ridged(x * 7, 1.3, z * 7 + s0, 3);
        var mass = m * 0.07;
        for (var k = 0; k < peaks.length; k++) { var p = peaks[k], dx = x - p[0], dz = z - p[1]; mass += p[3] * Math.exp(-(dx * dx + dz * dz) / (p[2] * p[2])); }
        var h = 0.032 + mass * (0.3 + 1.05 * Math.pow(r, 1.25)) + 0.06 * mass * r2 + 0.007 * (fbm(x * 9, 1.7, z * 9 + s0, 3) + 0.5);
        h = 0.032 + (h - 0.032) * 1.3;
        h *= 1 - 0.3 * smooth(0.38, 0.5, Math.abs(x));
        var dl = Math.hypot(x - lake[0], (z - lake[1]) * 1.25);
        h = lerp(h, 0.018 + Math.max(0, dl - lake[2] * 0.7) * 0.3, smooth(lake[2] * 1.6, lake[2] * 0.75, dl));
        return h;
      }
      var pos = [], col = [], idx = [], hs = new Float32Array((NX + 1) * (NZ + 1));
      for (var j = 0; j <= NZ; j++) for (var i = 0; i <= NX; i++) hs[j * (NX + 1) + i] = H(-W / 2 + W * i / NX, -Dp / 2 + Dp * j / NZ);
      var snowLine = 0.19;
      for (j = 0; j <= NZ; j++) for (i = 0; i <= NX; i++) {
        var x = -W / 2 + W * i / NX, z = -Dp / 2 + Dp * j / NZ, h = hs[j * (NX + 1) + i];
        var hx = hs[j * (NX + 1) + Math.min(NX, i + 1)] - hs[j * (NX + 1) + Math.max(0, i - 1)], hz = hs[Math.min(NZ, j + 1) * (NX + 1) + i] - hs[Math.max(0, j - 1) * (NX + 1) + i];
        var slope = Math.hypot(hx / (2 * W / NX), hz / (2 * Dp / NZ));
        var c = mixC(C('#e9e4dc'), C('#cbc1b4'), smooth(0.05, 0.12, h)).clone();
        c.lerp(C('#9b9083'), smooth(0.8, 1.7, slope) * smooth(0.05, 0.1, h));
        var snow = smooth(snowLine - 0.015, snowLine + 0.015, h + 0.025 * noise3(x * 16, z * 16, s0)) * (1 - smooth(1.2, 2.0, slope));
        c.lerp(C('#fbfaf8'), snow);
        pos.push(x, h, z); col.push(c.r, c.g, c.b);
      }
      for (j = 0; j < NZ; j++) for (i = 0; i < NX; i++) { var a = j * (NX + 1) + i, b = a + 1, c2 = a + NX + 2, d = a + NX + 1; idx.push(a, d, c2, a, c2, b); }
      var top = bufGeo(pos, idx, col);
      orient(top, function () { return [0, 1, 0]; });
      // cut faces: strips around the edge, strata by height
      var sp = [], scol = [], sidx = [], ROWS = 16;
      function strip(pts, nx, nz) {
        var o = sp.length / 3;
        pts.forEach(function (p) {
          for (var r = 0; r <= ROWS; r++) {
            var y = p[1] * (1 - r / ROWS), band = 0.5 + 0.5 * Math.sin(y * 150 + 2.5 * noise3(p[0] * 7, y * 9, p[2] * 7));
            var cc = mixC(C('#ddd6cc'), C('#ada295'), band * band);
            if (r === 0) cc = C('#d2cbc1');
            sp.push(p[0], y, p[2]); scol.push(cc.r, cc.g, cc.b);
          }
        });
        for (var k = 0; k < pts.length - 1; k++) for (var r2 = 0; r2 < ROWS; r2++) { var a4 = o + k * (ROWS + 1) + r2, b4 = a4 + ROWS + 1; sidx.push(a4, a4 + 1, b4 + 1, a4, b4 + 1, b4); }
      }
      var fr = [], bk = [], lf = [], rt = [];
      for (i = 0; i <= NX; i++) { fr.push([-W / 2 + W * i / NX, hs[NZ * (NX + 1) + i], Dp / 2]); bk.push([-W / 2 + W * i / NX, hs[i], -Dp / 2]); }
      for (j = 0; j <= NZ; j++) { lf.push([-W / 2, hs[j * (NX + 1)], -Dp / 2 + Dp * j / NZ]); rt.push([W / 2, hs[j * (NX + 1) + NX], -Dp / 2 + Dp * j / NZ]); }
      strip(fr); strip(bk); strip(lf); strip(rt);
      var sides = new THREE.BufferGeometry();
      sides.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3)); sides.setAttribute('color', new THREE.Float32BufferAttribute(scol, 3)); sides.setIndex(sidx);
      // flat normals per strip (outward)
      var sn = []; [[0, 0, 1, fr], [0, 0, -1, bk], [-1, 0, 0, lf], [1, 0, 0, rt]].forEach(function (d) { for (var k = 0; k < d[3].length * (ROWS + 1); k++) sn.push(d[0], d[1], d[2]); });
      sides.setAttribute('normal', new THREE.Float32BufferAttribute(sn, 3));
      // fix strip winding to match the outward normals
      var tmpG = sides.clone(); tmpG.computeVertexNormals();
      var tn = tmpG.attributes.normal, flipAll = [];
      var offs = 0; [fr, bk, lf, rt].forEach(function (pts, si) { var mid = offs + ((pts.length / 2) | 0) * (ROWS + 1) + 2, dir = [[0, 0, 1], [0, 0, -1], [-1, 0, 0], [1, 0, 0]][si]; flipAll.push(tn.getX(mid) * dir[0] + tn.getZ(mid) * dir[2] < 0); offs += pts.length * (ROWS + 1); });
      var SI = sides.index.array, triPer = [fr, bk, lf, rt].map(function (p) { return (p.length - 1) * ROWS * 2; }), tri = 0;
      flipAll.forEach(function (fl, si) { for (var k = 0; k < triPer[si]; k++, tri++) if (fl) { var t3 = tri * 3, tmp = SI[t3 + 1]; SI[t3 + 1] = SI[t3 + 2]; SI[t3 + 2] = tmp; } });
      tmpG.dispose(); sides.computeBoundingSphere();
      var plinth = rbox(W + 0.016, 0.014, Dp + 0.016, 0.004, 2); plinth.translate(0, -0.007, 0);
      var lakeY = 0.026, lakeG = waterFrom(top, lake[0], lake[1], lake[2] * 1.5, lakeY);
      // conifers on the low, gentle slopes
      var rnd = rng(seed * 3 + 1), trees = [], tries = 0;
      while (trees.length < 200 && tries++ < 9000) {
        var tx = (rnd() - 0.5) * (W - 0.03), tz = (rnd() - 0.5) * (Dp - 0.03), th = H(tx, tz);
        var gx = (H(tx + 0.004, tz) - H(tx - 0.004, tz)) / 0.008, gz = (H(tx, tz + 0.004) - H(tx, tz - 0.004)) / 0.008;
        if (th > 0.1 || th < lakeY + 0.003 || Math.hypot(gx, gz) > 0.75) continue;
        if (noise3(tx * 9, 2.5, tz * 9) < -0.12) continue;                 // clearings
        trees.push([tx, th - 0.0012, tz, 0.014 + rnd() * 0.012, rnd() * TAU]);
      }
      return { top: top, sides: sides, plinth: plinth, lake: lakeG, trees: trees, W: W, D: Dp };
    });
  }
  MODELS.mountains = function (opts) {
    opts = opts || {};
    var THREE = T(), M = mats(), D = mountainData(opts.seed || 1), mo = newModel(), inner = mo.inner, group = mo.group;
    inner.add(new THREE.Mesh(D.top, M.clayVC)); inner.add(new THREE.Mesh(D.sides, M.clayVC));
    inner.add(new THREE.Mesh(D.plinth, M.dark)); inner.add(new THREE.Mesh(D.lake, M.sea));
    var dummy = new THREE.Object3D(), trees = inst(coniferGeo(), M.clayVC, D.trees.length);
    D.trees.forEach(function (t, i) { dummy.position.set(t[0], t[1], t[2]); dummy.rotation.set(0, t[4], 0); dummy.scale.setScalar(t[3]); dummy.updateMatrix(); trees.setMatrixAt(i, dummy.matrix); });
    inner.add(trees);
    var clouds = [[0.62, 0.25, 0.05, 0.4, 0], [0.18, 0.21, -0.17, 0.3, 1]].map(function (c) {
      var m = new THREE.Mesh(cloudGeo(3 + c[4]), M.soft); m.scale.set(c[3], c[3] * 0.62, c[3] * 0.8); m.position.set(0, c[1], c[2]); m.userData.cast = c[4] === 0;
      if (opts.clouds === false) m.visible = false;
      inner.add(m); return { m: m, ph: c[0], s: c[3] };
    });
    var sp = speedOf(opts), span = D.W + 0.2;
    group.userData.parts = { trees: trees, clouds: clouds.map(function (c) { return c.m; }) };
    group.userData.update = function (t) {
      t *= sp;
      clouds.forEach(function (c, i) {
        var u = frac(c.ph + t * 0.01), x = -span / 2 + u * span, f = smooth(0, 0.14, u) * smooth(1, 0.86, u);
        c.m.position.x = x; c.m.scale.set(c.s * f + 1e-4, c.s * 0.62 * f + 1e-4, c.s * 0.8 * f + 1e-4);
      });
    };
    var g = finish('mountains', group, inner, opts);
    return g;
  };


  // =============================================================================================
  // villa: a pavilion in the Barcelona manner, built to read at ~150 px. A travertine plinth with
  // steps, a shallow light-blue pool, one thin roof slab cantilevered on slender steel columns, glass
  // planes and a free-standing stone wall under it, two trees. Front faces +z.
  // =============================================================================================
  var VILLA = null;
  function villaMats() {
    if (VILLA) return VILLA;
    var THREE = T();
    function std(hex, rough, metal, extra) {
      var o = { color: lin(hex), roughness: rough, metalness: metal || 0, envMapIntensity: 0.5 };
      for (var k in extra) o[k] = extra[k];
      return new THREE.MeshStandardMaterial(o);
    }
    VILLA = {
      trav: std('#e4dacb', 0.82),
      roof: engineMat('clay', function () { return std('#ebe7e1', 0.8); }),
      soffit: std('#f2efea', 0.7),
      stone: std('#b9ab99', 0.55, 0, { envMapIntensity: 0.8 }),
      steel: std('#d0d2d5', 0.25, 0.9, { envMapIntensity: 1.2 }),
      pool: std('#6db4e2', 0.12, 0, { envMapIntensity: 1.1 }),
      glass: new THREE.MeshStandardMaterial({ color: lin('#b8cad6'), roughness: 0.05, metalness: 0, transparent: true, opacity: 0.32, envMapIntensity: 1.6, depthWrite: false, side: THREE.DoubleSide }),
      mullion: std('#3a3a3c', 0.4, 0.6),
      tree: std('#d9d4cb', 0.85),
      trunk: std('#8e8e93', 0.6)
    };
    return VILLA;
  }
  MODELS.villa = function (opts) {
    opts = opts || {};
    var THREE = T(), V = villaMats(), mo = newModel(), inner = mo.inner, group = mo.group;
    function add(geo, mat, x, y, z) { var m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); inner.add(m); return m; }
    var PW = 1.0, PD = 0.6, PH = 0.05;
    add(cached('vlPlinth', function () { return rbox(PW, PH, PD, 0.006, 2); }), V.trav, 0, PH / 2, 0);
    for (var st = 0; st < 3; st++) {
      (function (st) {
        add(cached('vlStep' + st, function () { return rbox(0.2, PH * (st + 1) / 3, 0.03, 0.003, 1); }), V.trav, 0.26, PH * (st + 1) / 6, PD / 2 + 0.015 + (2 - st) * 0.03);
      })(st);
    }
    // the pool, cut into the plinth's left half (water just under the deck)
    add(cached('vlPool', function () { return rbox(0.36, 0.006, 0.36, 0.002, 1); }), V.pool, -0.28, PH - 0.002, 0.04);
    // the roof: one thin slab, cantilevered well past its columns on every side
    var RY = 0.31, RT = 0.018;
    add(cached('vlRoof', function () { return rbox(0.62, RT, 0.42, 0.004, 2); }), V.roof, 0.14, PH + RY + RT / 2, -0.03);
    add(cached('vlSoffit', function () { return rbox(0.6, 0.002, 0.4, 0.001, 1); }), V.soffit, 0.14, PH + RY - 0.001, -0.03);
    // eight slender cruciform-thin steel columns
    var colG = cached('vlCol', function () { return new THREE.CylinderGeometry(0.0045, 0.0045, RY, 10); });
    [[-0.04, -0.15], [0.14, -0.15], [0.32, -0.15], [-0.04, 0.09], [0.14, 0.09], [0.32, 0.09]].forEach(function (p) { add(colG, V.steel, p[0], PH + RY / 2, p[1]); });
    // glass room under the roof: front and side planes with thin dark mullions
    var gh = RY - 0.004;
    var gFront = cached('vlGlassF', function () { return new THREE.PlaneGeometry(0.3, gh); });
    var gSide = cached('vlGlassS', function () { return new THREE.PlaneGeometry(0.18, gh); });
    var gf = add(gFront, V.glass, 0.17, PH + gh / 2, 0.04); gf.renderOrder = 3;
    var gs = add(gSide, V.glass, 0.32, PH + gh / 2, -0.05); gs.rotation.y = PI / 2; gs.renderOrder = 3;
    var mulG = cached('vlMul', function () { return new THREE.BoxGeometry(0.003, gh, 0.003); });
    [0.02, 0.12, 0.22, 0.32].forEach(function (x) { add(mulG, V.mullion, x, PH + gh / 2, 0.04); });
    // the free-standing stone wall, sliding out from under the roof toward the pool
    add(cached('vlWall', function () { return rbox(0.34, RY * 0.92, 0.014, 0.002, 1); }), V.stone, -0.12, PH + RY * 0.46, -0.17);
    add(cached('vlWall2', function () { return rbox(0.014, RY * 0.92, 0.2, 0.002, 1); }), V.stone, 0.42, PH + RY * 0.46, -0.12);
    // a low bench by the pool, two trees at the back corner
    add(cached('vlBench', function () { return rbox(0.18, 0.016, 0.03, 0.003, 1); }), V.trav, -0.28, PH + 0.008, 0.25);
    var crown = cached('vlCrown', function () { return new THREE.IcosahedronGeometry(0.045, 2); });
    var trunk = cached('vlTrunk', function () { var g = new THREE.CylinderGeometry(0.003, 0.004, 0.1, 8); g.translate(0, 0.05, 0); return g; });
    [[-0.44, -0.22, 1], [-0.34, -0.25, 0.8]].forEach(function (p) {
      add(trunk, V.trunk, p[0], PH, p[1]).scale.setScalar(p[2]);
      var c = add(crown, V.tree, p[0], PH + 0.12 * p[2], p[1]); c.scale.set(p[2], 1.15 * p[2], p[2]);
    });
    group.userData.update = function () {};
    var g = finish('villa', group, inner, opts);
    gf.castShadow = gs.castShadow = false;
    return g;
  };

  // ---------------------------------------------------------------------------------------------
  // index
  // ---------------------------------------------------------------------------------------------
  MODELS.worldNames = ['planet', 'floatingIsland', 'cityBlock', 'ocean', 'weather', 'solarSystem', 'whale', 'flock', 'mountains', 'villa'];
  MODELS.world = function (name, opts) { return MODELS[name] ? MODELS[name](opts) : null; };
  MODELS._worlds = { noise3: noise3, fbm: fbm, cloudGeo: cloudGeo, roundTreeGeo: roundTreeGeo, coniferGeo: coniferGeo, houseGeo: houseGeo, mats: mats, boundsOf: boundsOf };
})();
