/* models/objects.js — everyday household objects + abstract elements, built in code.
 *
 * Registers onto window.ORB.models (see docs/MODELS-objects.md for every function, its
 * options, its size and its origin). Units are metres. Unless noted, each model's origin is
 * the centre of its footprint on the floor (y = 0 is the floor, +y up, the object "faces" +z).
 *
 * Nothing is built at load. Geometries are cached and SHARED between instances
 * (geometry.userData.shared === true): never dispose them; dispose only materials you cloned.
 * Materials come from ORB.mats.* when it exists (at call time), else local fallbacks, and are
 * shared per finish/kind except for the few that a beat animates (lamp bulb + shade).
 */
(function () {
  'use strict';

  var ORB = (window.ORB = window.ORB || {});
  ORB.models = ORB.models || {};
  var MODELS = ORB.models;
  var T = window.THREE;

  var PI = Math.PI, TAU = Math.PI * 2;

  // ------------------------------------------------------------------------------------------
  // small math helpers
  // ------------------------------------------------------------------------------------------
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function rng(seed) { // mulberry32, deterministic per seed
    var s = (seed >>> 0) || 1;
    return function () {
      s = (s + 0x6d2b79f5) | 0;
      var t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ------------------------------------------------------------------------------------------
  // geometry cache (shared, never disposed by us)
  // ------------------------------------------------------------------------------------------
  var GEO = {};
  function cached(key, make) {
    var g = GEO[key];
    if (!g) { g = GEO[key] = make(); g.userData = g.userData || {}; g.userData.shared = true; }
    return g;
  }

  // ------------------------------------------------------------------------------------------
  // geometry helpers
  // ------------------------------------------------------------------------------------------

  // Rounded box: every edge and corner rounded with radius r, analytic normals.
  function roundedBox(w, h, d, r, seg) {
    seg = seg || 4;
    r = clamp(r, 1e-4, Math.min(w, h, d) / 2 - 1e-5);
    var n = 2 * seg + 1;
    var g = new T.BoxGeometry(1, 1, 1, n, n, n);
    var pos = g.attributes.position, nor = g.attributes.normal;
    var half = [w / 2, h / 2, d / 2];
    function remap(u, hf) {
      var k = Math.round((u + 0.5) * n), inner = hf - r, t;
      if (k <= seg) { t = (seg - k) / seg; return -inner - r * Math.tan(t * PI / 4); }
      t = (k - seg - 1) / seg; return inner + r * Math.tan(t * PI / 4);
    }
    // remember how each face's UVs run (axis + direction) before moving vertices, then re-derive
    // UVs from the final positions so textures span the face evenly (not squeezed into the edges)
    var uva = g.attributes.uv, per = (n + 1) * (n + 1), size = [w, h, d], uvMap = [];
    for (var f = 0; f < 6; f++) {
      var v0 = f * per, v1 = v0 + 1, v2 = v0 + n + 1, m = {};
      [['u', v1, 'getX'], ['v', v2, 'getY']].forEach(function (spec) {
        var o0 = [pos.getX(v0), pos.getY(v0), pos.getZ(v0)], o1 = [pos.getX(spec[1]), pos.getY(spec[1]), pos.getZ(spec[1])];
        for (var ax = 0; ax < 3; ax++) if (Math.abs(o1[ax] - o0[ax]) > 1e-9) {
          var du = uva[spec[2]](spec[1]) - uva[spec[2]](v0);
          m[spec[0]] = { ax: ax, sgn: du / (o1[ax] - o0[ax]) > 0 ? 1 : -1 };
        }
      });
      uvMap.push(m);
    }
    var p = [0, 0, 0], q = [0, 0, 0];
    for (var i = 0; i < pos.count; i++) {
      p[0] = remap(pos.getX(i), half[0]); p[1] = remap(pos.getY(i), half[1]); p[2] = remap(pos.getZ(i), half[2]);
      var len = 0;
      for (var a = 0; a < 3; a++) {
        var inner = half[a] - r;
        var c = clamp(p[a], -inner, inner);
        q[a] = p[a] - c; len += q[a] * q[a]; p[a] = c;
      }
      len = Math.sqrt(len) || 1;
      for (a = 0; a < 3; a++) { q[a] /= len; p[a] += q[a] * r; }
      pos.setXYZ(i, p[0], p[1], p[2]);
      nor.setXYZ(i, q[0], q[1], q[2]);
      var mm = uvMap[Math.floor(i / per)];
      if (mm && mm.u && mm.v) {
        uva.setXY(i, 0.5 + mm.u.sgn * p[mm.u.ax] / size[mm.u.ax], 0.5 + mm.v.sgn * p[mm.v.ax] / size[mm.v.ax]);
      }
    }
    pos.needsUpdate = nor.needsUpdate = uva.needsUpdate = true;
    g.computeBoundingBox(); g.computeBoundingSphere();
    return g;
  }

  // Fillet a 2D polyline. pts: [[x, y, r], ...]; r > 0 rounds that corner with radius r,
  // r < 0 keeps it as a hard crease (split normals), r = 0/undefined keeps it smooth-sharp.
  // Endpoints lying on the axis (x = 0) with r > 0 get a cap that meets the axis horizontally.
  function fillet(pts, steps) {
    steps = steps || 8;
    var out = [];
    function arc(c, rr, a0, a1, n, skipFirst) {
      var da = a1 - a0;
      while (da > PI) da -= TAU; while (da < -PI) da += TAU;
      for (var k = skipFirst ? 1 : 0; k <= n; k++) {
        var a = a0 + da * k / n;
        out.push({ x: c.x + Math.cos(a) * rr, y: c.y + Math.sin(a) * rr });
      }
    }
    for (var i = 0; i < pts.length; i++) {
      var P = { x: pts[i][0], y: pts[i][1] }, r = pts[i][2] || 0;
      var isEnd = i === 0 || i === pts.length - 1;
      if (r < 0) { out.push({ x: P.x, y: P.y, hard: true }); continue; }
      if (r === 0 || (isEnd && !(Math.abs(P.x) < 1e-9))) { out.push({ x: P.x, y: P.y }); continue; }
      var A, B;
      if (isEnd) { // axis endpoint: mirror the neighbour across the axis
        var N = i === 0 ? pts[1] : pts[i - 1];
        A = { x: N[0], y: N[1] }; B = { x: -N[0], y: N[1] };
      } else { A = { x: pts[i - 1][0], y: pts[i - 1][1] }; B = { x: pts[i + 1][0], y: pts[i + 1][1] }; }
      var v1x = A.x - P.x, v1y = A.y - P.y, l1 = Math.hypot(v1x, v1y); v1x /= l1; v1y /= l1;
      var v2x = B.x - P.x, v2y = B.y - P.y, l2 = Math.hypot(v2x, v2y); v2x /= l2; v2y /= l2;
      var cosA = clamp(v1x * v2x + v1y * v2y, -1, 1), ang = Math.acos(cosA);
      if (ang < 1e-3 || ang > PI - 1e-3) { out.push({ x: P.x, y: P.y }); continue; }
      var t = r / Math.tan(ang / 2);
      var tMax = Math.min(l1, l2) * (isEnd ? 0.9 : 0.49);
      if (t > tMax) { t = tMax; r = t * Math.tan(ang / 2); }
      var bx = v1x + v2x, by = v1y + v2y, bl = Math.hypot(bx, by); bx /= bl; by /= bl;
      var dist = r / Math.sin(ang / 2);
      var C = { x: P.x + bx * dist, y: P.y + by * dist };
      var a0 = Math.atan2(P.y + v1y * t - C.y, P.x + v1x * t - C.x);
      var a1 = Math.atan2(P.y + v2y * t - C.y, P.x + v2x * t - C.x);
      if (isEnd) {
        // arc from the tangent point to the axis apex
        var apexA = Math.atan2((P.y > C.y ? 1 : -1), 0);
        var tmp = [];
        var save = out; out = tmp;
        arc(C, r, a0, apexA, steps, false);
        out = save;
        if (i === 0) tmp.reverse();
        tmp[i === 0 ? 0 : tmp.length - 1].x = 0;
        for (var k = 0; k < tmp.length; k++) out.push(tmp[k]);
      } else {
        arc(C, r, a0, a1, steps, false);
      }
    }
    return out;
  }

  // Lathe around +y with normals from the profile (smooth unless a point is hard).
  // Winding is fixed automatically so faces point along the computed normals.
  // Profile convention: walk it with the material on the LEFT (outer walls go up).
  function lathe(profile, segs, filletSteps) {
    var P = Array.isArray(profile[0]) ? fillet(profile, filletSteps) : profile;
    var rows = [];
    function nrm(dx, dy) { var l = Math.hypot(dx, dy) || 1; return [dy / l, -dx / l]; }
    for (var i = 0; i < P.length; i++) {
      var p = P[i], prev = P[i - 1], next = P[i + 1];
      if (p.hard && prev && next) {
        var n1 = nrm(p.x - prev.x, p.y - prev.y), n2 = nrm(next.x - p.x, next.y - p.y);
        rows.push({ x: p.x, y: p.y, nx: n1[0], ny: n1[1], brk: true });
        rows.push({ x: p.x, y: p.y, nx: n2[0], ny: n2[1] });
      } else {
        var a = prev || p, b = next || p;
        var nn = nrm(b.x - a.x, b.y - a.y);
        if (Math.abs(p.x) < 1e-9) { nn = [0, nn[1] >= 0 ? 1 : -1]; }
        rows.push({ x: Math.max(0, p.x), y: p.y, nx: nn[0], ny: nn[1] });
      }
    }
    var cols = segs + 1, nv = rows.length * cols;
    var pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = new Float32Array(nv * 2);
    var len = [0];
    for (i = 1; i < rows.length; i++) len[i] = len[i - 1] + Math.hypot(rows[i].x - rows[i - 1].x, rows[i].y - rows[i - 1].y);
    var total = len[len.length - 1] || 1;
    for (i = 0; i < rows.length; i++) {
      var R = rows[i];
      for (var s = 0; s < cols; s++) {
        var phi = (s / segs) * TAU, sn = Math.sin(phi), cs = Math.cos(phi), o = i * cols + s;
        pos[o * 3] = R.x * sn; pos[o * 3 + 1] = R.y; pos[o * 3 + 2] = R.x * cs;
        nor[o * 3] = R.nx * sn; nor[o * 3 + 1] = R.ny; nor[o * 3 + 2] = R.nx * cs;
        uv[o * 2] = s / segs; uv[o * 2 + 1] = len[i] / total;
      }
    }
    var idx = [];
    for (i = 0; i < rows.length - 1; i++) {
      if (rows[i].brk) continue;
      for (s = 0; s < segs; s++) {
        var a0 = i * cols + s, b0 = a0 + cols, c0 = b0 + 1, d0 = a0 + 1;
        idx.push(a0, b0, d0, b0, c0, d0);
      }
    }
    var g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(pos, 3));
    g.setAttribute('normal', new T.BufferAttribute(nor, 3));
    g.setAttribute('uv', new T.BufferAttribute(uv, 2));
    g.setIndex(idx);
    fixWinding(g);
    g.computeBoundingBox(); g.computeBoundingSphere();
    return g;
  }

  // Make triangle winding agree with the stored normals (majority vote over sizeable faces).
  function fixWinding(g) {
    var p = g.attributes.position.array, n = g.attributes.normal.array, ix = g.index.array, vote = 0;
    for (var t = 0; t < ix.length; t += 3) {
      var a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      var ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
      var vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      var cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      var area = Math.hypot(cx, cy, cz);
      if (area < 1e-12) continue;
      var d = cx * (n[a] + n[b] + n[c]) + cy * (n[a + 1] + n[b + 1] + n[c + 1]) + cz * (n[a + 2] + n[b + 2] + n[c + 2]);
      vote += d > 0 ? area : -area;
    }
    if (vote < 0) {
      for (t = 0; t < ix.length; t += 3) { var tmp = ix[t + 1]; ix[t + 1] = ix[t + 2]; ix[t + 2] = tmp; }
      g.index.needsUpdate = true;
    }
    return g;
  }

  // Merge several (already transformed) geometries into one indexed geometry.
  function merge(geos) {
    var nv = 0, ni = 0, i, g;
    for (i = 0; i < geos.length; i++) {
      g = geos[i];
      nv += g.attributes.position.count;
      ni += g.index ? g.index.count : g.attributes.position.count;
    }
    var pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = new Float32Array(nv * 2);
    var idx = new (nv > 65535 ? Uint32Array : Uint16Array)(ni);
    var vo = 0, io = 0;
    for (i = 0; i < geos.length; i++) {
      g = geos[i];
      var c = g.attributes.position.count;
      if (!g.attributes.normal) g.computeVertexNormals();
      pos.set(g.attributes.position.array.subarray ? g.attributes.position.array.subarray(0, c * 3) : g.attributes.position.array, vo * 3);
      nor.set(g.attributes.normal.array.subarray(0, c * 3), vo * 3);
      if (g.attributes.uv) uv.set(g.attributes.uv.array.subarray(0, c * 2), vo * 2);
      if (g.index) { var gi = g.index.array; for (var k = 0; k < gi.length; k++) idx[io++] = gi[k] + vo; }
      else { for (k = 0; k < c; k++) idx[io++] = vo + k; }
      vo += c;
    }
    var out = new T.BufferGeometry();
    out.setAttribute('position', new T.BufferAttribute(pos, 3));
    out.setAttribute('normal', new T.BufferAttribute(nor, 3));
    out.setAttribute('uv', new T.BufferAttribute(uv, 2));
    out.setIndex(new T.BufferAttribute(idx, 1));
    out.computeBoundingBox(); out.computeBoundingSphere();
    return out;
  }

  // Sample a smooth Catmull-Rom spline through 2D control points (for organic lathe profiles).
  function spline2(ctrl, n) {
    var c = new T.SplineCurve(ctrl.map(function (p) { return new T.Vector2(p[0], p[1]); }));
    return c.getSpacedPoints(n).map(function (v) { return [v.x, v.y]; });
  }

  // A tapered round rod (with softened ends) from point a to point b.
  function rodGeo(len, r0, r1, segs) {
    var e = Math.min(r0, r1) * 0.5;
    var g = lathe([[0, 0], [r1, 0, e], [r0, len, e], [0, len]], segs || 20, 4);
    return g;
  }
  function placeBetween(geo, a, b) { // geo built along +y from 0 to len; orient it from a to b
    var dir = new T.Vector3().subVectors(b, a), len = dir.length();
    var q = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), dir.normalize());
    var m = new T.Matrix4().compose(a, q, new T.Vector3(1, 1, 1));
    return geo.clone().applyMatrix4(m);
  }

  // Extruded flat shape (front face toward +z, back at z = 0) with a soft bevel.
  function slab(shape, depth, bevel, curveSegs) {
    var g = new T.ExtrudeGeometry(shape, {
      depth: Math.max(1e-4, depth - 2 * bevel), bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel,
      bevelOffset: -bevel, bevelSegments: 4, curveSegments: curveSegs || 12, steps: 1
    });
    g.translate(0, 0, bevel);
    return g;
  }
  function roundRectShape(w, h, r, cx, cy) {
    cx = cx || 0; cy = cy || 0;
    var s = new T.Shape(), x = cx - w / 2, y = cy - h / 2;
    s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
    s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
    s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
    return s;
  }

  // ------------------------------------------------------------------------------------------
  // textures (canvas, cached)
  // ------------------------------------------------------------------------------------------
  var TEX = {};
  function canvasTex(key, w, h, draw, repeat) {
    if (TEX[key]) return TEX[key];
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    var t = new T.CanvasTexture(c);
    t.encoding = T.sRGBEncoding;
    t.anisotropy = 8;
    if (repeat) { t.wrapS = t.wrapT = T.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
    TEX[key] = t;
    return t;
  }
  function pageLinesTex() { // fine page lines for book blocks (horizontal stripes)
    return canvasTex('pages', 8, 256, function (g, w, h) {
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
      var r = rng(7);
      for (var y = 0; y < h; y += 2) { var v = 228 + Math.floor(r() * 22); g.fillStyle = 'rgb(' + v + ',' + v + ',' + (v - 2) + ')'; g.fillRect(0, y, w, 1); }
    });
  }
  function rugTex(real) {
    return canvasTex(real ? 'rugR' : 'rugC', 1024, 720, function (g, w, h) {
      var base = real ? [214, 205, 190] : [255, 255, 255], band = real ? [120, 112, 100] : [196, 192, 186];
      function col(c, k) { return 'rgb(' + Math.round(c[0] * k) + ',' + Math.round(c[1] * k) + ',' + Math.round(c[2] * k) + ')'; }
      g.fillStyle = col(base, 1); g.fillRect(0, 0, w, h);
      // border bands
      g.strokeStyle = col(band, 1); g.lineWidth = 14; g.strokeRect(46, 46, w - 92, h - 92);
      g.lineWidth = 4; g.strokeRect(80, 80, w - 160, h - 160);
      // field: a slightly deeper tone inside the borders, with a soft inner line
      g.fillStyle = col(band, real ? 1.55 : 1.2); g.fillRect(96, 96, w - 192, h - 192);
      g.strokeStyle = col(band, 1); g.lineWidth = 3; g.strokeRect(124, 124, w - 248, h - 248);
      // pile noise
      var r = rng(11), img = g.getImageData(0, 0, w, h), d = img.data;
      for (var i = 0; i < d.length; i += 4) { var n = (r() - 0.5) * 16; d[i] += n; d[i + 1] += n; d[i + 2] += n; }
      g.putImageData(img, 0, 0);
    });
  }
  function printTex() { // a quiet tonal landscape for the picture frame
    return canvasTex('print', 512, 640, function (g, w, h) {
      var sky = g.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, '#d9d5cf'); sky.addColorStop(1, '#ebe8e3');
      g.fillStyle = sky; g.fillRect(0, 0, w, h);
      g.fillStyle = '#bdb8b0'; g.beginPath(); g.arc(w * 0.66, h * 0.36, w * 0.13, 0, TAU); g.fill();
      g.fillStyle = '#a7a199';
      g.beginPath(); g.moveTo(0, h * 0.62);
      g.bezierCurveTo(w * 0.25, h * 0.5, w * 0.45, h * 0.58, w * 0.62, h * 0.66);
      g.bezierCurveTo(w * 0.8, h * 0.74, w * 0.9, h * 0.6, w, h * 0.58); g.lineTo(w, h); g.lineTo(0, h); g.fill();
      g.fillStyle = '#8c867e';
      g.beginPath(); g.moveTo(0, h * 0.8);
      g.bezierCurveTo(w * 0.3, h * 0.7, w * 0.6, h * 0.86, w, h * 0.76); g.lineTo(w, h); g.lineTo(0, h); g.fill();
    });
  }
  function grainTex() {
    return canvasTex('grain', 256, 1024, function (g, w, h) {
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
      var r = rng(3);
      for (var i = 0; i < 140; i++) {
        var x = r() * w, a = 0.04 + r() * 0.1, wd = 0.6 + r() * 2.4;
        g.strokeStyle = 'rgba(70,40,20,' + a + ')'; g.lineWidth = wd; g.beginPath(); g.moveTo(x, 0);
        for (var y = 0; y <= h; y += 32) g.lineTo(x + Math.sin(y * 0.01 + i) * 6 + (r() - 0.5) * 2, y);
        g.stroke();
      }
    }, [1, 1]);
  }

  // ------------------------------------------------------------------------------------------
  // materials
  // ------------------------------------------------------------------------------------------
  var CLAY_HEX = 0xebe7e1;
  // clay finish: one warm matte material in a few close tones (+ an ink for clock hands)
  var CLAY_TONE = {
    main: 0, wood: 0, fabric: 0, ceramic: 0, linen: 0.01, metal: -0.02, brass: -0.02, terracotta: -0.03,
    leaf: -0.03, stem: -0.07, soil: -0.6, pages: 0.035, paper: 0.035, coverA: 0, coverB: -0.04, coverC: -0.015,
    coverD: -0.06, coverE: 0.015, face: 0.03, rug: -0.01, accent: -0.05, print: 0.03, bulb: 0.06, ink: 'dark', glass: 0.05
  };
  var REAL = {
    main: { color: 0xece8e2, roughness: 0.8 },
    wood: { color: 0x7a5236, roughness: 0.55, grain: true },
    woodLight: { color: 0xc09a70, roughness: 0.55, grain: true },
    fabric: { color: 0x8f8a82, roughness: 0.97 },
    ceramic: { color: 0xf1ede6, roughness: 0.3 },
    linen: { color: 0xefe8db, roughness: 0.92 },
    metal: { color: 0xc8c8cc, roughness: 0.32, metalness: 0.75 },
    brass: { color: 0xc4a265, roughness: 0.3, metalness: 0.8 },
    terracotta: { color: 0xb46a4c, roughness: 0.88 },
    leaf: { color: 0x48653f, roughness: 0.5, double: true },
    stem: { color: 0x5b6a3d, roughness: 0.7 },
    soil: { color: 0x3a2e25, roughness: 1 },
    pages: { color: 0xf3efe6, roughness: 0.9, lines: true },
    paper: { color: 0xf3efe6, roughness: 0.9 },
    coverA: { color: 0x2f3b4c, roughness: 0.7 }, coverB: { color: 0x8a4c36, roughness: 0.7 },
    coverC: { color: 0x7b8873, roughness: 0.7 }, coverD: { color: 0xc8b597, roughness: 0.7 },
    coverE: { color: 0x2b2b2d, roughness: 0.6 },
    face: { color: 0xf5f3ef, roughness: 0.6 },
    ink: { color: 0x1c1c1e, roughness: 0.45 },
    rug: { color: 0xffffff, roughness: 1, rug: true },
    print: { color: 0xffffff, roughness: 0.85, print: true },
    bulb: { color: 0xfafafa, roughness: 0.25 },
    blackSteel: { color: 0x1d1d1f, roughness: 0.45, metalness: 0.3 },
    glass: { color: 0xffffff, roughness: 0.1 },
    accent: { color: 0x3b3733, roughness: 0.8 }
  };
  var MAT = {};
  // sRGB hex -> linear THREE.Color (r128 treats material colours as linear; matches ORB.util.color)
  function lin(hex) { return new T.Color(hex).convertSRGBToLinear(); }
  function baseClay() {
    if (ORB.mats && typeof ORB.mats.clay === 'function') return ORB.mats.clay();
    return new T.MeshStandardMaterial({ color: lin(CLAY_HEX), roughness: 0.8, metalness: 0, envMapIntensity: 0.32 });
  }
  function baseDark() {
    if (ORB.mats && typeof ORB.mats.dark === 'function') return ORB.mats.dark();
    return new T.MeshStandardMaterial({ color: lin(0x1c1c1e), roughness: 0.5, metalness: 0, envMapIntensity: 0.9 });
  }
  function makeMat(finish, kind) {
    var m;
    if (finish === 'real') {
      var d = REAL[kind] || REAL.main;
      m = new T.MeshStandardMaterial({ color: lin(d.color), roughness: d.roughness, metalness: d.metalness || 0,
        envMapIntensity: d.metalness ? 1.0 : d.roughness < 0.4 ? 0.6 : 0.32 });
      if (d.grain) m.map = grainTex();
      if (d.lines) m.map = pageLinesTex();
      if (d.rug) m.map = rugTex(true);
      if (d.print) m.map = printTex();
      if (d.double) { m.side = T.DoubleSide; m.emissive = m.color.clone().multiplyScalar(0.12); }
    } else {
      var tone = CLAY_TONE[kind];
      if (tone === 'dark') m = baseDark();
      else {
        m = baseClay();
        if (tone) m.color.copy(lin(CLAY_HEX)).convertLinearToSRGB().offsetHSL(0, 0, tone).convertSRGBToLinear();
      }
      if (kind === 'pages') m.map = pageLinesTex();
      if (kind === 'rug') m.map = rugTex(false);
      if (kind === 'print') { m.map = printTex(); m.color.setRGB(1, 1, 1); }
      if (kind === 'leaf') { m.side = T.DoubleSide; m.emissive = m.color.clone().multiplyScalar(0.07); } // thin leaves pass a little light
    }
    m.name = 'objects:' + finish + ':' + kind;
    m.userData.sharedObjectsMat = true;
    return m;
  }
  // opts.material overrides everything (sketch/blue states etc.); otherwise finish + kind.
  function mat(kind, opts) {
    if (opts && opts.material) {
      var om = opts.material;
      if (kind === 'leaf' && om.side !== T.DoubleSide) { // leaves are single sheets: need both faces
        var key = 'dbl:' + om.uuid;
        if (!MAT[key]) { MAT[key] = om.clone(); MAT[key].side = T.DoubleSide; }
        return MAT[key];
      }
      return om;
    }
    var finish = (opts && opts.finish) === 'real' ? 'real' : 'clay';
    var k = finish + ':' + kind;
    return MAT[k] || (MAT[k] = makeMat(finish, kind));
  }

  function mesh(geo, material, name) {
    var m = new T.Mesh(geo, material);
    m.castShadow = true; m.receiveShadow = true;
    if (name) m.name = name;
    return m;
  }
  function finish(group, name) {
    group.name = name;
    group.traverse(function (o) { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    group.userData.model = name;
    return group;
  }
  function applyCommon(group, opts) {
    if (opts && opts.scale) group.scale.setScalar(opts.scale);
    return group;
  }

  // ------------------------------------------------------------------------------------------
  // LAMP (the hero)
  // ------------------------------------------------------------------------------------------
  var LAMP = { baseR: 0.08, stemTop: 0.292, shadeY0: 0.248, shadeY1: 0.432, shadeR0: 0.138, shadeR1: 0.118, wall: 0.0032 };

  function shadeGeo(r0, r1, y0, y1, t, segs) {
    var mid = (y0 + y1) / 2, rm = (r0 + r1) / 2, e = t * 0.49;
    // closed loop, material on the left: up the outside, over the top lip, down the inside, under the bottom lip
    return lathe([
      [rm, mid], [r1, y1, e], [r1 - t, y1, e], [r0 - t, y0, e], [r0, y0, e], [rm, mid]
    ], segs || 112, 4);
  }

  function makeLamp(opts) {
    opts = opts || {};
    var L = LAMP;
    var g = new T.Group();
    var matBody = mat('ceramic', opts), matMetal = mat('brass', opts);

    var base = mesh(cached('lamp.base', function () {
      return lathe([[0, 0], [L.baseR - 0.004, 0, 0.003], [L.baseR, 0.012, 0.006], [0.05, 0.03, 0.02], [0.013, 0.036, 0.006], [0.013, 0.04, 0.002], [0, 0.04]], 96, 5);
    }), matBody, 'base');
    g.add(base);

    var stem = mesh(cached('lamp.stem', function () {
      return lathe([[0, 0.039], [0.0105, 0.039, 0.002], [0.0105, 0.05, 0.003], [0.0068, 0.056, 0.002], [0.0068, 0.268, 0.002],
        [0.0095, 0.271, 0.0015], [0.0095, 0.276, 0.0015], [0.0068, 0.279, 0.0015], [0.0068, L.stemTop, 0.0015], [0, L.stemTop]], 32, 4);
    }), matMetal, 'stem');
    g.add(stem);

    var socket = mesh(cached('lamp.socket', function () {
      var a = lathe([[0, L.stemTop - 0.002], [0.016, L.stemTop - 0.002, 0.004], [0.017, 0.33, 0.003], [0.0125, 0.333, 0.002], [0.0125, 0.338], [0, 0.338]], 40, 4);
      // little turn-knob switch on the socket
      var k = lathe([[0, 0], [0.0045, 0, 0.0015], [0.0045, 0.012, 0.0018], [0, 0.012]], 16, 3);
      k.rotateZ(-PI / 2); k.translate(0.015, 0.315, 0);
      return merge([a, k]);
    }), matMetal, 'socket');
    g.add(socket);

    // bulb: own material per lamp so it can be lit
    var bulbMat;
    if (opts.material) bulbMat = opts.material.clone();
    else {
      bulbMat = mat('bulb', opts).clone();
    }
    if (bulbMat.emissive) { bulbMat.emissive = lin(0xfff2e2); bulbMat.emissiveIntensity = 0; }
    var bulb = mesh(cached('lamp.bulb', function () {
      var pts = [[0, 0.336], [0.0115, 0.336, 0.002], [0.0115, 0.344, 0.004]];
      var c = 0.372, R = 0.03;
      for (var a = -64; a <= 90; a += 6) {
        var rad = a * PI / 180;
        pts.push([Math.cos(rad) * R, c + Math.sin(rad) * R]);
      }
      pts[pts.length - 1][0] = 0;
      return lathe(pts, 48, 4);
    }), bulbMat, 'bulb');
    bulb.castShadow = false;
    g.add(bulb);

    // shade: own material per lamp (it glows faintly when lit)
    var shadeMat = opts.material ? opts.material : mat('linen', opts).clone();
    if (!opts.material && shadeMat.emissive) { shadeMat.emissive = lin(0xfff2e2); shadeMat.emissiveIntensity = 0; }
    var shade = mesh(cached('lamp.shade', function () {
      var wall = shadeGeo(L.shadeR0, L.shadeR1, L.shadeY0, L.shadeY1, L.wall, 112);
      // rolled hems top and bottom (the wire rings under the fabric)
      var hb = new T.TorusGeometry(L.shadeR0 - L.wall / 2, 0.0026, 10, 112); hb.rotateX(PI / 2); hb.translate(0, L.shadeY0 + 0.002, 0);
      var ht = new T.TorusGeometry(L.shadeR1 - L.wall / 2, 0.0026, 10, 112); ht.rotateX(PI / 2); ht.translate(0, L.shadeY1 - 0.002, 0);
      return merge([wall, hb, ht]);
    }), shadeMat, 'shade');
    g.add(shade);

    // spider: three wires from the top ring to a washer + finial above the bulb
    var spider = mesh(cached('lamp.spider', function () {
      var parts = [], hub = new T.Vector3(0, 0.418, 0);
      for (var i = 0; i < 3; i++) {
        var a = i * TAU / 3 + PI / 6;
        var rim = new T.Vector3(Math.sin(a) * (L.shadeR1 - L.wall - 0.002), L.shadeY1 - 0.004, Math.cos(a) * (L.shadeR1 - L.wall - 0.002));
        parts.push(placeBetween(rodGeo(hub.distanceTo(rim), 0.0014, 0.0014, 8), hub, rim));
      }
      // harp: an inverted-U wire from a saddle under the socket, around the bulb, up to the hub
      var harp = new T.CatmullRomCurve3([
        new T.Vector3(-0.017, 0.296, 0), new T.Vector3(-0.036, 0.322, 0), new T.Vector3(-0.043, 0.365, 0), new T.Vector3(-0.036, 0.4, 0),
        new T.Vector3(-0.012, 0.414, 0), new T.Vector3(0, 0.4155, 0), new T.Vector3(0.012, 0.414, 0), new T.Vector3(0.036, 0.4, 0),
        new T.Vector3(0.043, 0.365, 0), new T.Vector3(0.036, 0.322, 0), new T.Vector3(0.017, 0.296, 0)
      ], false, 'catmullrom', 0.5);
      parts.push(new T.TubeGeometry(harp, 80, 0.0015, 8, false));
      var saddle = roundedBox(0.04, 0.004, 0.008, 0.0018, 2); saddle.translate(0, 0.294, 0); parts.push(saddle);
      parts.push(lathe([[0, 0.414], [0.012, 0.414, 0.001], [0.012, 0.418, 0.001], [0, 0.418]], 32, 2)); // washer
      parts.push(lathe([[0, 0.417], [0.0045, 0.417, 0.001], [0.0045, 0.421, 0.001], [0.0075, 0.428, 0.003], [0.0055, 0.437, 0.003], [0, 0.44, 0.001]], 32, 4)); // finial
      return merge(parts);
    }), matMetal, 'spider');
    g.add(spider);

    var light = null;
    if (opts.light) {
      light = new T.PointLight(0xfff0de, 0, 2.5, 2);
      light.position.set(0, 0.372, 0);
      light.castShadow = false;
      g.add(light);
    }

    var parts = {
      base: base, stem: stem, socket: socket, shade: shade, bulb: bulb, spider: spider, light: light,
      bulbY: 0.372, height: 0.44,
      level: 0,
      // k in 0..1: bulb emission, faint glow through the shade, optional point light
      setLight: function (k) {
        k = clamp(k, 0, 1); parts.level = k;
        if (bulb.material.emissive) bulb.material.emissiveIntensity = k * 2.4;
        if (!opts.material && shade.material.emissive) shade.material.emissiveIntensity = k * 0.62;
        if (light) light.intensity = k * (opts.lightIntensity || 1.6);
      }
    };
    g.userData.parts = parts;
    finish(g, 'lamp');
    bulb.castShadow = false;
    if (opts.lit) parts.setLight(opts.lit === true ? 1 : opts.lit);
    return applyCommon(g, opts);
  }

  // ------------------------------------------------------------------------------------------
  // FLOOR LAMP
  // ------------------------------------------------------------------------------------------
  function floorLamp(opts) {
    opts = opts || {};
    var g = new T.Group();
    var body = mat('blackSteel', opts), brass = mat('brass', opts);
    var Y0 = 1.27, Y1 = 1.6, R0 = 0.215, R1 = 0.19;
    g.add(mesh(cached('flamp.base', function () {
      return lathe([[0, 0], [0.155, 0, 0.004], [0.16, 0.012, 0.006], [0.14, 0.026, 0.012], [0.03, 0.034, 0.008], [0.02, 0.04, 0.003], [0, 0.04]], 96, 8);
    }), opts.finish === 'real' && !opts.material ? body : mat('main', opts), 'base'));
    g.add(mesh(cached('flamp.pole', function () {
      return lathe([[0, 0.038], [0.011, 0.038, 0.002], [0.011, 0.75, 0.002], [0.014, 0.755, 0.0015], [0.014, 0.77, 0.0015],
        [0.011, 0.775, 0.002], [0.011, 1.36, 0.002], [0, 1.36]], 28, 4);
    }), brass, 'pole'));
    g.add(mesh(cached('flamp.socket', function () {
      return lathe([[0, 1.355], [0.02, 1.355, 0.005], [0.021, 1.40, 0.004], [0.015, 1.404, 0.002], [0.015, 1.41], [0, 1.41]], 40, 4);
    }), brass, 'socket'));
    var bulbMat = (opts.material ? opts.material : mat('bulb', opts)).clone();
    if (bulbMat.emissive) { bulbMat.emissive = lin(0xfff2e2); bulbMat.emissiveIntensity = 0; }
    var bulb = mesh(cached('flamp.bulb', function () {
      var pts = [[0, 1.408], [0.014, 1.408, 0.002], [0.014, 1.418, 0.005]], c = 1.452, R = 0.038;
      for (var a = -62; a <= 90; a += 6) { var r = a * PI / 180; pts.push([Math.cos(r) * R, c + Math.sin(r) * R]); }
      pts[pts.length - 1][0] = 0;
      return lathe(pts, 48, 4);
    }), bulbMat, 'bulb');
    g.add(bulb);
    var shadeMat = opts.material ? opts.material : mat('linen', opts).clone();
    if (!opts.material && shadeMat.emissive) { shadeMat.emissive = lin(0xfff2e2); shadeMat.emissiveIntensity = 0; }
    var shade = mesh(cached('flamp.shade', function () {
      var w = shadeGeo(R0, R1, Y0, Y1, 0.0035, 128);
      var hb = new T.TorusGeometry(R0 - 0.0017, 0.003, 10, 128); hb.rotateX(PI / 2); hb.translate(0, Y0 + 0.002, 0);
      var ht = new T.TorusGeometry(R1 - 0.0017, 0.003, 10, 128); ht.rotateX(PI / 2); ht.translate(0, Y1 - 0.002, 0);
      var parts = [w, hb, ht], hub = new T.Vector3(0, 1.41, 0);
      for (var i = 0; i < 3; i++) {
        var a = i * TAU / 3 + PI / 6, rim = new T.Vector3(Math.sin(a) * (R0 - 0.006), Y0 + 0.004, Math.cos(a) * (R0 - 0.006));
        parts.push(placeBetween(rodGeo(hub.distanceTo(rim), 0.0018, 0.0018, 8), rim, hub));
      }
      return merge(parts);
    }), shadeMat, 'shade');
    g.add(shade);
    var light = null;
    if (opts.light) { light = new T.PointLight(0xfff0de, 0, 4, 2); light.position.set(0, 1.45, 0); g.add(light); }
    var parts = {
      shade: shade, bulb: bulb, light: light, bulbY: 1.452, height: 1.6, level: 0,
      setLight: function (k) {
        k = clamp(k, 0, 1); parts.level = k;
        if (bulb.material.emissive) bulb.material.emissiveIntensity = k * 2.4;
        if (!opts.material && shade.material.emissive) shade.material.emissiveIntensity = k * 0.62;
        if (light) light.intensity = k * (opts.lightIntensity || 2.2);
      }
    };
    g.userData.parts = parts;
    finish(g, 'floorLamp');
    bulb.castShadow = false;
    if (opts.lit) parts.setLight(opts.lit === true ? 1 : opts.lit);
    return applyCommon(g, opts);
  }

  // ------------------------------------------------------------------------------------------
  // ARMCHAIR
  // ------------------------------------------------------------------------------------------
  function armchair(opts) {
    opts = opts || {};
    var g = new T.Group();
    var fab = mat('fabric', opts), wood = mat('wood', opts);
    var W = 0.8, D = 0.8, LEG = 0.15;

    // legs: tapered, splayed slightly outward
    g.add(mesh(cached('chair.legs', function () {
      var parts = [];
      [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (s) {
        var top = new T.Vector3(s[0] * (W / 2 - 0.075), LEG + 0.01, s[1] * (D / 2 - 0.075));
        var bot = new T.Vector3(s[0] * (W / 2 - 0.05), 0, s[1] * (D / 2 - 0.05));
        parts.push(placeBetween(lathe([[0, 0], [0.011, 0, 0.003], [0.0175, 1, 0.003], [0, 1]].map(function (p) { return [p[0], p[1] * top.distanceTo(bot), p[2]]; }), 24, 4), bot, top));
      });
      return merge(parts);
    }), wood, 'legs'));

    // upholstered body
    var ARM_W = 0.115, ARM_H = 0.64, BACK_D = 0.17;
    var base = mesh(cached('chair.base', function () { return roundedBox(W - 2 * ARM_W + 0.02, 0.17, D - 0.06, 0.03, 4); }), fab, 'base');
    base.position.set(0, LEG + 0.085, 0.01); g.add(base);
    var armGeo = cached('chair.arm', function () { return roundedBox(ARM_W, ARM_H - LEG, D, 0.05, 5); });
    var armL = mesh(armGeo, fab, 'armL'); armL.position.set(-(W / 2 - ARM_W / 2), LEG + (ARM_H - LEG) / 2, 0); g.add(armL);
    var armR = mesh(armGeo, fab, 'armR'); armR.position.set(W / 2 - ARM_W / 2, LEG + (ARM_H - LEG) / 2, 0); g.add(armR);
    var back = mesh(cached('chair.back', function () { var b = roundedBox(W, 0.66, BACK_D, 0.06, 5); b.translate(0, 0.33, 0); return b; }), fab, 'back');
    back.position.set(0, LEG, -D / 2 + BACK_D / 2 + 0.005); back.rotation.x = -0.1; g.add(back);
    var seat = mesh(cached('chair.seat', function () { return roundedBox(W - 2 * ARM_W - 0.01, 0.12, D - BACK_D - 0.01, 0.05, 6); }), fab, 'seat');
    seat.position.set(0, LEG + 0.17 + 0.06 - 0.005, BACK_D / 2 + 0.01); g.add(seat);
    var cushion = mesh(cached('chair.cushion', function () { var b = roundedBox(W - 2 * ARM_W - 0.02, 0.4, 0.15, 0.065, 6); b.translate(0, 0.2, 0); return b; }), fab, 'cushion');
    cushion.position.set(0, LEG + 0.17 + 0.11, -D / 2 + BACK_D + 0.06); cushion.rotation.x = -0.2; g.add(cushion);

    g.children.forEach(function (c) { c.position.z += 0.027; });
    finish(g, 'armchair');
    return applyCommon(g, opts);
  }

  // ------------------------------------------------------------------------------------------
  // SIDE TABLE (round, three splayed legs, lower shelf)
  // ------------------------------------------------------------------------------------------
  function sideTable(opts) {
    opts = opts || {};
    var g = new T.Group(), wood = mat('wood', opts);
    var H = 0.55, R = 0.25, TH = 0.026;
    g.add(mesh(cached('stable.top', function () {
      return lathe([[0, H - TH], [R - 0.02, H - TH, 0.004], [R, H - TH + 0.012, 0.006], [R, H, 0.004], [0, H]], 128, 6);
    }), wood, 'top'));
    var SH = 0.2, SR = 0.192;
    g.add(mesh(cached('stable.shelf', function () {
      return lathe([[0, SH - 0.016], [SR, SH - 0.016, 0.005], [SR, SH, 0.005], [0, SH]], 96, 5);
    }), wood, 'shelf'));
    g.add(mesh(cached('stable.legs', function () {
      var parts = [];
      for (var i = 0; i < 3; i++) {
        var a = i * TAU / 3;
        var top = new T.Vector3(Math.sin(a) * 0.14, H - TH + 0.005, Math.cos(a) * 0.14);
        var bot = new T.Vector3(Math.sin(a) * 0.215, 0, Math.cos(a) * 0.215);
        var len = top.distanceTo(bot);
        parts.push(placeBetween(lathe([[0, 0], [0.0105, 0, 0.003], [0.0175, len, 0.002], [0, len]], 24, 4), bot, top));
      }
      return merge(parts);
    }), wood, 'legs'));
    finish(g, 'sideTable');
    return applyCommon(g, opts);
  }

  // ------------------------------------------------------------------------------------------
  // POTTED PLANT (leaves: one shaped leaf geometry, instanced by baking transforms into one mesh)
  // ------------------------------------------------------------------------------------------
  function leafGeo(droop, fold) {
    var NU = 14, NV = 4, pos = [], uv = [], idx = [];
    for (var i = 0; i <= NU; i++) {
      var u = i / NU;
      var w = 0.21 * Math.pow(Math.sin(PI * Math.pow(u, 0.75)), 0.85);
      for (var j = -NV; j <= NV; j++) {
        var v = j / NV;
        var x = v * w;
        var z = fold * Math.abs(v) * w - droop * u * u + 0.02 * Math.sin(PI * u) * (1 - v * v) * 0; // V-fold up, droop down
        pos.push(x, u, z);
        uv.push(v * 0.5 + 0.5, u);
      }
    }
    var cols = 2 * NV + 1;
    for (i = 0; i < NU; i++) for (j = 0; j < cols - 1; j++) {
      var a = i * cols + j, b = a + cols;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
    var g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    // make sure the "top" of the leaf (+z) is the front face
    var n = g.attributes.normal; if (n.getZ(Math.floor(n.count / 2)) < 0) {
      var ia = g.index.array; for (var t = 0; t < ia.length; t += 3) { var tmp = ia[t + 1]; ia[t + 1] = ia[t + 2]; ia[t + 2] = tmp; }
      g.computeVertexNormals();
    }
    return g;
  }

  function plant(opts) {
    opts = opts || {};
    var seed = opts.seed || 4;
    var g = new T.Group();
    var potM = mat(opts.finish === 'real' ? 'ceramic' : 'main', opts);
    var PH = 0.21;
    g.add(mesh(cached('plant.pot', function () {
      return lathe([[0, 0.004], [0.072, 0.004, 0.003], [0.076, 0, 0.003], [0.084, 0.008, 0.008], [0.106, PH - 0.006, 0.02], [0.108, PH, 0.003],
        [0.1, PH, 0.003], [0.096, 0.185, 0.004], [0, 0.183]], 96, 5);
    }), potM, 'pot'));
    g.add(mesh(cached('plant.soil', function () {
      return lathe([[0, 0.192], [0.07, 0.19, 0.01], [0.0975, 0.186, 0.003], [0.0975, 0.18], [0, 0.18]].reverse().map(function (p) { return p; }), 64, 4);
    }), mat('soil', opts), 'soil'));

    var key = 'plant.foliage.' + seed;
    var geos = cached(key, function () {
      var r = rng(seed), stems = [], leaves = [];
      var lg = [leafGeo(0.16, 0.2), leafGeo(0.3, 0.22), leafGeo(0.08, 0.17)];
      var N = 34, UP = new T.Vector3(0, 1, 0), m = new T.Matrix4();
      for (var i = 0; i < N; i++) {
        var k = i / (N - 1); // 0 = centre/tallest .. 1 = outer/lowest
        var a = i * 2.39996 + (r() - 0.5) * 0.5;
        var radial = new T.Vector3(Math.sin(a), 0, Math.cos(a));
        var R = 0.02 + 0.13 * Math.pow(k, 0.7) + r() * 0.025;
        var H = 0.5 - 0.24 * Math.pow(k, 0.9) + (r() - 0.5) * 0.05;
        var B = new T.Vector3(radial.x * 0.015 * r(), 0.185, radial.z * 0.015 * r());
        var C = new T.Vector3(radial.x * R * 0.25, 0.185 + (H - 0.185) * 0.85, radial.z * R * 0.25);
        var E = new T.Vector3(radial.x * R, H, radial.z * R);
        var curve = new T.QuadraticBezierCurve3(B, C, E);
        stems.push(new T.TubeGeometry(curve, 10, 0.0028 - 0.0008 * k, 5, false));
        // leaf continues the stem, tipping outward (more so for the outer ones) and arching down
        var tan = new T.Vector3().subVectors(E, C).normalize();
        var dir = tan.clone().multiplyScalar(0.7 - 0.3 * k).add(radial.clone().multiplyScalar(0.45 + 0.7 * k)).add(new T.Vector3(0, 0.35 - 0.4 * k, 0)).normalize();
        var X = new T.Vector3().crossVectors(dir, UP); if (X.lengthSq() < 1e-6) X.set(1, 0, 0); X.normalize();
        var Z = new T.Vector3().crossVectors(X, dir).normalize();
        var roll = (r() - 0.5) * 0.5;
        var q = new T.Quaternion().setFromAxisAngle(dir, roll);
        X.applyQuaternion(q); Z.applyQuaternion(q);
        var L = 0.15 + 0.08 * (1 - Math.abs(k - 0.4)) + r() * 0.04;
        m.makeBasis(X.multiplyScalar(L), dir.clone().multiplyScalar(L), Z.multiplyScalar(L));
        m.setPosition(E);
        var lgi = lg[i % 3].clone();
        lgi.applyMatrix4(m);
        leaves.push(lgi);
      }
      return { stems: merge(stems), leaves: merge(leaves) };
    });
    // the cache stores a pair; mark both shared
    geos.stems.userData.shared = geos.leaves.userData.shared = true;
    g.add(mesh(geos.stems, mat('stem', opts), 'stems'));
    g.add(mesh(geos.leaves, mat('leaf', opts), 'leaves'));
    finish(g, 'plant');
    return applyCommon(g, opts);
  }

  // ------------------------------------------------------------------------------------------
  // MUG
  // ------------------------------------------------------------------------------------------
  function mug(opts) {
    opts = opts || {};
    var g = new T.Group(), m = mat('ceramic', opts);
    g.add(mesh(cached('mug.body', function () {
      var body = lathe([[0, 0.003], [0.033, 0.003, 0.002], [0.035, 0, 0.0015], [0.0395, 0.0035, 0.004], [0.0412, 0.096, 0.0021], [0.0368, 0.096, 0.0021],
        [0.0362, 0.012, 0.007], [0, 0.0105]], 96, 6);
      var curve = new T.CatmullRomCurve3([
        new T.Vector3(0.037, 0.078, 0), new T.Vector3(0.055, 0.08, 0), new T.Vector3(0.068, 0.068, 0),
        new T.Vector3(0.069, 0.044, 0), new T.Vector3(0.058, 0.028, 0), new T.Vector3(0.0375, 0.024, 0)
      ], false, 'catmullrom', 0.5);
      var handle = new T.TubeGeometry(curve, 48, 0.0058, 14, false);
      handle.scale(1, 1, 1);
      return merge([body, handle]);
    }), m, 'mug'));
    finish(g, 'mug');
    return applyCommon(g, opts);
  }

  // ------------------------------------------------------------------------------------------
  // STACK OF BOOKS
  // ------------------------------------------------------------------------------------------
  function bookGeos(W, Th, D) { // cover boards + rounded spine + page block, spine along -x
    var key = 'book.' + W + '.' + Th + '.' + D;
    return cached(key, function () {
      var b = 0.0024, sp = 0.012;
      var bot = roundedBox(W, b, D, 0.0011, 2); bot.translate(0, b / 2, 0);
      var top = roundedBox(W, b, D, 0.0011, 2); top.translate(0, Th - b / 2, 0);
      var spine = roundedBox(sp, Th, D, Math.min(0.0055, Th / 2 - 0.0005), 4); spine.translate(-W / 2 + sp / 2, Th / 2, 0);
      var cover = merge([bot, top, spine]);
      var pw = W - 0.004 - sp / 2, ph = Th - 2 * b + 0.0004, pd = D - 0.006;
      var pages = roundedBox(pw, ph, pd, 0.0008, 1); pages.translate(-W / 2 + sp / 2 + pw / 2, Th / 2, 0);
      cover.userData.shared = pages.userData.shared = true;
      return { cover: cover, pages: pages };
    });
  }
  var BOOKS = [
    [0.245, 0.036, 0.172, 'coverA', 0.02, 0.0, 0],
    [0.228, 0.027, 0.158, 'coverB', -0.08, 0.008, PI],
    [0.212, 0.032, 0.148, 'coverC', 0.05, -0.006, 0],
    [0.19, 0.022, 0.132, 'coverD', -0.03, 0.004, PI],
    [0.205, 0.03, 0.14, 'coverE', 0.11, -0.01, 0],
    [0.176, 0.024, 0.122, 'coverA', -0.06, 0.006, PI]
  ];
  function books(opts) {
    opts = opts || {};
    var n = clamp(opts.count || 4, 1, BOOKS.length);
    var g = new T.Group(), y = 0;
    for (var i = 0; i < n; i++) {
      var B = BOOKS[i], geos = bookGeos(B[0], B[1], B[2]);
      var bk = new T.Group();
      bk.add(mesh(geos.cover, mat(B[3], opts), 'cover'));
      bk.add(mesh(geos.pages, mat('pages', opts), 'pages'));
      bk.position.set(B[5], y, B[5] * 0.6);
      bk.rotation.y = B[4] + B[6];
      bk.name = 'book' + i;
      g.add(bk);
      y += B[1];
    }
    g.userData.height = y;
    finish(g, 'books');
    return applyCommon(g, opts);
  }

  // ------------------------------------------------------------------------------------------
  // STOOL
  // ------------------------------------------------------------------------------------------
  function stool(opts) {
    opts = opts || {};
    var g = new T.Group(), wood = mat('wood', opts);
    var H = 0.46;
    g.add(mesh(cached('stool.seat', function () {
      return lathe([[0, H - 0.036], [0.158, H - 0.036, 0.01], [0.17, H - 0.018, 0.014], [0.166, H, 0.008], [0.08, H - 0.004, 0.04], [0, H - 0.003]], 112, 8);
    }), wood, 'seat'));
    g.add(mesh(cached('stool.apron', function () {
      return lathe([[0, H - 0.06], [0.095, H - 0.06, 0.006], [0.095, H - 0.03, 0.002], [0, H - 0.03]], 64, 4);
    }), wood, 'apron'));
    var ring = 0.165;
    g.add(mesh(cached('stool.legs', function () {
      var parts = [], top = H - 0.05, ringR = 0;
      for (var i = 0; i < 4; i++) {
        var a = i * TAU / 4 + PI / 4;
        var t = new T.Vector3(Math.sin(a) * 0.085, top, Math.cos(a) * 0.085);
        var b = new T.Vector3(Math.sin(a) * 0.165, 0, Math.cos(a) * 0.165);
        var len = t.distanceTo(b);
        parts.push(placeBetween(lathe([[0, 0], [0.011, 0, 0.003], [0.0155, len, 0.002], [0, len]], 24, 4), b, t));
      }
      // foot ring at the height where the legs sit at radius ~.143
      var k = ring / top; ringR = 0.165 + (0.085 - 0.165) * k;
      var tor = new T.TorusGeometry(ringR, 0.0075, 12, 96); tor.rotateX(PI / 2); tor.translate(0, ring, 0);
      parts.push(tor);
      return merge(parts);
    }), wood, 'legs'));
    finish(g, 'stool');
    return applyCommon(g, opts);
  }

  // ------------------------------------------------------------------------------------------
  // DESK
  // ------------------------------------------------------------------------------------------
  function desk(opts) {
    opts = opts || {};
    var g = new T.Group(), wood = mat(opts.finish === 'real' ? 'woodLight' : 'wood', opts), steel = mat('blackSteel', opts);
    var W = 1.4, D = 0.7, H = 0.74, TH = 0.028;
    var top = mesh(cached('desk.top', function () { var b = roundedBox(W, TH, D, 0.008, 4); b.translate(0, H - TH / 2, 0); return b; }), wood, 'top');
    g.add(top);
    g.add(mesh(cached('desk.frame', function () {
      var parts = [], lw = 0.032, inX = W / 2 - 0.05, inZ = D / 2 - 0.045;
      [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (s) {
        var l = roundedBox(lw, H - TH, lw, 0.007, 3); l.translate(s[0] * inX, (H - TH) / 2, s[1] * inZ); parts.push(l);
      });
      var rail = roundedBox(2 * inX, 0.05, 0.022, 0.006, 3); rail.translate(0, H - TH - 0.025, -inZ); parts.push(rail);
      [-1, 1].forEach(function (s) { var r = roundedBox(0.022, 0.05, 2 * inZ, 0.006, 3); r.translate(s * inX, H - TH - 0.025, 0); parts.push(r); });
      return merge(parts);
    }), opts.finish === 'real' ? steel : wood, 'frame'));
    // a slim drawer under the top, right of centre
    g.add(mesh(cached('desk.drawer', function () {
      var box = roundedBox(0.5, 0.075, 0.5, 0.008, 3); box.translate(0.26, H - TH - 0.0375, 0.07);
      return box;
    }), wood, 'drawer'));
    g.add(mesh(cached('desk.pull', function () {
      var p = roundedBox(0.12, 0.01, 0.012, 0.0045, 3); p.translate(0.26, H - TH - 0.04, 0.07 + 0.25 + 0.006);
      return p;
    }), opts.finish === 'real' ? steel : mat('accent', opts), 'pull'));
    finish(g, 'desk');
    return applyCommon(g, opts);
  }

  // ------------------------------------------------------------------------------------------
  // WALL CLOCK (faces +z; origin = bottom-centre of its back, so put it on a wall at z = wall)
  // ------------------------------------------------------------------------------------------
  function wallClock(opts) {
    opts = opts || {};
    var R = 0.15, DEP = 0.045, CY = R + 0.002;
    var g = new T.Group();
    var dial = new T.Group(); dial.position.set(0, CY, 0); g.add(dial);
    function face(geo) { geo.rotateX(PI / 2); return geo; } // lathe axis y → clock axis z
    dial.add(mesh(cached('clock.case', function () {
      return face(lathe([[0, 0], [R - 0.004, 0, 0.003], [R + 0.002, 0.028, 0.012], [R + 0.002, DEP, 0.005], [R - 0.012, DEP, 0.004], [R - 0.014, 0.024, 0.003], [0, 0.024]], 128, 8));
    }), mat(opts.finish === 'real' ? 'ink' : 'main', opts), 'case'));
    dial.add(mesh(cached('clock.face', function () {
      return face(lathe([[R - 0.0135, 0.0245], [0, 0.0245]], 128, 1)); // walked inward so it faces +z
    }), mat('face', opts), 'face'));
    var ink = mat('ink', opts);
    dial.add(mesh(cached('clock.ticks', function () {
      var parts = [];
      for (var i = 0; i < 60; i++) {
        var major = i % 5 === 0, len = major ? 0.022 : 0.008, wd = major ? 0.0042 : 0.0016;
        var t = roundedBox(wd, len, 0.0012, Math.min(wd, 0.0012) * 0.45, 1);
        var rr = R - 0.03 - len / 2;
        t.translate(0, rr, 0.0255); t.rotateZ(-i * TAU / 60);
        parts.push(t);
      }
      return merge(parts);
    }), ink, 'ticks'));
    function hand(key, len, back, w, th, z) {
      var geo = cached('clock.hand.' + key, function () {
        var b = roundedBox(w, len + back, th, Math.min(w, th) * 0.45, 2); b.translate(0, (len - back) / 2, z); return b;
      });
      var pivot = new T.Group(); pivot.add(mesh(geo, ink, key)); dial.add(pivot);
      return pivot;
    }
    var hour = hand('hour', 0.072, 0.014, 0.0075, 0.0018, 0.0275);
    var minute = hand('minute', 0.108, 0.016, 0.0052, 0.0016, 0.0295);
    var second = hand('second', 0.118, 0.03, 0.0014, 0.0012, 0.0315);
    dial.add(mesh(cached('clock.cap', function () { return face(lathe([[0, 0.024], [0.0055, 0.024, 0.001], [0.0055, 0.0335, 0.0015], [0, 0.034]], 32, 3)); }), ink, 'cap'));
    var parts = {
      hour: hour, minute: minute, second: second, centerY: CY,
      setTime: function (h, m, s) {
        s = s || 0; m = (m || 0) + s / 60; h = (h % 12) + m / 60;
        hour.rotation.z = -h * TAU / 12; minute.rotation.z = -m * TAU / 60; second.rotation.z = -s * TAU / 60;
      }
    };
    var tm = opts.time || [10, 9, 32];
    parts.setTime(tm[0], tm[1], tm[2]);
    g.userData.parts = parts;
    finish(g, 'wallClock');
    return applyCommon(g, opts);
  }

  // ------------------------------------------------------------------------------------------
  // VASE WITH STEMS
  // ------------------------------------------------------------------------------------------
  function vase(opts) {
    opts = opts || {};
    var g = new T.Group();
    g.add(mesh(cached('vase.body', function () {
      var outer = spline2([[0.054, 0.006], [0.064, 0.03], [0.077, 0.08], [0.074, 0.125], [0.056, 0.17], [0.034, 0.205], [0.0245, 0.236], [0.025, 0.262]], 48);
      var inner = spline2([[0.0205, 0.262], [0.0195, 0.238], [0.03, 0.205], [0.05, 0.17], [0.0675, 0.125], [0.07, 0.085], [0.058, 0.04], [0.04, 0.02]], 36);
      var pts = [[0, 0.004], [0.046, 0.004, 0.003], [0.05, 0, 0.003]].concat(outer.slice(0, -1), [[0.025, 0.268, 0.0025], [0.0205, 0.268, 0.0022]], inner.slice(1), [[0, 0.018]]);
      return lathe(pts, 80, 5);
    }), mat('ceramic', opts), 'vase'));
    var stemsGeo = cached('vase.stems', function () {
      var r = rng(21), stems = [], heads = [], leaves = [];
      var lf = leafGeo(0.05, 0.12);
      // [azimuth, height, lean, head radius]
      var spec = [[0.3, 0.6, 0.03, 0.017], [1.6, 0.55, 0.1, 0.015], [2.6, 0.5, 0.13, 0.013], [3.7, 0.57, 0.08, 0.016],
        [4.6, 0.47, 0.15, 0.012], [5.5, 0.53, 0.11, 0.014], [0.95, 0.44, 0.17, 0.011]];
      spec.forEach(function (sp, i) {
        var a = sp[0], H = sp[1], lean = sp[2];
        var d = new T.Vector3(Math.sin(a), 0, Math.cos(a));
        var B = new T.Vector3(d.x * 0.006, 0.19, d.z * 0.006);
        var C = new T.Vector3(d.x * lean * 0.15, 0.19 + (H - 0.19) * 0.55, d.z * lean * 0.15);
        var E = new T.Vector3(d.x * lean, H, d.z * lean);
        var curve = new T.QuadraticBezierCurve3(B, C, E);
        stems.push(new T.TubeGeometry(curve, 24, 0.0022, 7, false));
        var hs = new T.SphereGeometry(sp[3], 20, 14); hs.translate(E.x, E.y + sp[3] * 0.6, E.z); heads.push(hs);
        if (false) { // (leaves removed: read as blades at deck scale)
          var u = 0.45 + r() * 0.15, P = curve.getPoint(u), tan = curve.getTangent(u);
          var side = new T.Vector3(Math.cos(a + 1.3), 0, -Math.sin(a + 1.3));
          var dir = tan.clone().multiplyScalar(0.6).add(side.multiplyScalar(0.8)).normalize();
          var X = new T.Vector3().crossVectors(dir, new T.Vector3(0, 1, 0)).normalize(), Z = new T.Vector3().crossVectors(X, dir).normalize();
          var L = 0.09 + r() * 0.03, m4 = new T.Matrix4().makeBasis(X.multiplyScalar(L * 0.45), dir.multiplyScalar(L), Z.multiplyScalar(L));
          m4.setPosition(P); var lg = lf.clone(); lg.applyMatrix4(m4); leaves.push(lg);
        }
      });
      var s = merge(stems.concat(leaves)), h = merge(heads); s.userData.shared = h.userData.shared = true;
      return { stems: s, heads: h };
    });
    g.add(mesh(stemsGeo.stems, mat('stem', opts), 'stems'));
    g.add(mesh(stemsGeo.heads, mat(opts.finish === 'real' ? 'woodLight' : 'main', opts), 'heads'));
    finish(g, 'vase');
    return applyCommon(g, opts);
  }

  // ------------------------------------------------------------------------------------------
  // PICTURE FRAME (standing on a kickstand by default; opts.wall = true hangs it, back at z = 0)
  // ------------------------------------------------------------------------------------------
  function pictureFrame(opts) {
    opts = opts || {};
    var W = opts.width || 0.2, H = opts.height || 0.25, MW = 0.018, DEP = 0.018;
    var g = new T.Group(), body = new T.Group(); g.add(body);
    var k = W + 'x' + H;
    body.add(mesh(cached('frame.moulding.' + k, function () {
      var s = roundRectShape(W, H, 0.004, 0, H / 2);
      var hole = roundRectShape(W - 2 * MW, H - 2 * MW, 0.001, 0, H / 2);
      s.holes.push(hole);
      return slab(s, DEP, 0.003, 8);
    }), mat(opts.finish === 'real' ? 'wood' : 'main', opts), 'moulding'));
    body.add(mesh(cached('frame.mat.' + k, function () {
      var b = roundedBox(W - 2 * MW + 0.002, H - 2 * MW + 0.002, 0.004, 0.0008, 1); b.translate(0, H / 2, DEP - 0.009); return b;
    }), mat('paper', opts), 'mat'));
    var pw = (W - 2 * MW) * 0.7, ph = pw * 1.25;
    var printMesh = mesh(cached('frame.print.' + k, function () {
      var p = new T.PlaneGeometry(pw, ph); p.translate(0, H / 2 + (H - 2 * MW - ph) * 0.06, DEP - 0.0069); return p;
    }), opts.texture ? new T.MeshStandardMaterial({ map: opts.texture, roughness: 0.85 }) : mat('print', opts), 'print');
    body.add(printMesh);
    body.add(mesh(cached('frame.back.' + k, function () {
      var b = roundedBox(W - 0.01, H - 0.01, 0.003, 0.001, 1); b.translate(0, H / 2, 0.0015); return b;
    }), mat('accent', opts), 'back'));
    if (!opts.wall) {
      // lean back on a kickstand; the back's bottom edge rests on the floor at z = 0
      var lean = 0.2, sh = H * 0.52;
      body.rotation.x = -lean;
      var top = new T.Vector3(0, sh * Math.cos(lean), -sh * Math.sin(lean) + 0.0015);
      var foot = new T.Vector3(0, 0, -sh * Math.sin(lean) - 0.075);
      var stand = mesh(cached('frame.stand.' + k, function () {
        var len = top.distanceTo(foot);
        var b = roundedBox(0.032, len, 0.0035, 0.0014, 2); b.translate(0, len / 2, 0);
        return placeBetween(b, foot, top);
      }), mat('accent', opts), 'stand');
      g.add(stand);
      var cz = (foot.z + DEP) / 2; // centre the footprint on the origin
      body.position.z -= cz; stand.position.z -= cz;
    }
    finish(g, 'pictureFrame');
    return applyCommon(g, opts);
  }

  // ------------------------------------------------------------------------------------------
  // RUG
  // ------------------------------------------------------------------------------------------
  function rug(opts) {
    opts = opts || {};
    var W = opts.width || 2.0, D = opts.depth || 1.4, TH = 0.011;
    var g = new T.Group();
    g.add(mesh(cached('rug.body.' + W + 'x' + D, function () { var b = roundedBox(W, TH, D, 0.0045, 2); b.translate(0, TH / 2, 0); return b; }), mat('rug', opts), 'rug'));
    g.add(mesh(cached('rug.fringe.' + W + 'x' + D, function () {
      var r = rng(5), parts = [], n = Math.round(D / 0.022);
      [-1, 1].forEach(function (s) {
        for (var i = 0; i < n; i++) {
          var len = 0.045 + r() * 0.012, z = -D / 2 + 0.02 + i * (D - 0.04) / (n - 1);
          var f = new T.CylinderGeometry(0.0026, 0.0026, len, 6, 1); f.rotateZ(PI / 2);
          f.rotateY((r() - 0.5) * 0.25);
          f.translate(s * (W / 2 + len / 2 - 0.006), 0.0018, z + (r() - 0.5) * 0.004);
          parts.push(f);
        }
      });
      return merge(parts);
    }), mat(opts.finish === 'real' ? 'linen' : 'main', opts), 'fringe'));
    finish(g, 'rug');
    g.traverse(function (o) { if (o.isMesh) o.castShadow = false; });
    return applyCommon(g, opts);
  }

  // ------------------------------------------------------------------------------------------
  // ELEMENTS (abstract primitives for the chaos). Origin = centre by default (they float);
  // opts.origin = 'floor' puts it at the floor-centre like the household objects.
  // ------------------------------------------------------------------------------------------
  var ELEMENT_KINDS = ['cube', 'sphere', 'cone', 'torus', 'capsule'];
  function elementGeo(kind, s) {
    return cached('el.' + kind + '.' + s, function () {
      var h = s / 2;
      switch (kind) {
        case 'cube': return roundedBox(s * 0.86, s * 0.86, s * 0.86, s * 0.1, 5);
        case 'sphere': return new T.SphereGeometry(h, 64, 44);
        case 'cone': return lathe([[0, -h], [h * 0.98, -h, s * 0.04], [0, h, s * 0.025]], 72, 8);
        case 'torus': { var t = new T.TorusGeometry(s * 0.34, s * 0.14, 40, 96); t.rotateX(PI / 2); return t; }
        case 'capsule': {
          var r = s * 0.27, c = h - r, pts = [];
          for (var a = -90; a <= 0; a += 7.5) pts.push({ x: Math.cos(a * PI / 180) * r, y: -c + Math.sin(a * PI / 180) * r });
          for (a = 0; a <= 90; a += 7.5) pts.push({ x: Math.cos(a * PI / 180) * r, y: c + Math.sin(a * PI / 180) * r });
          pts[0].x = 0; pts[pts.length - 1].x = 0;
          return lathe(pts, 64);
        }
      }
      throw new Error('ORB.models.element: unknown kind ' + kind);
    });
  }
  function elementHalfHeight(kind, s) { return kind === 'cube' ? s * 0.43 : kind === 'torus' ? s * 0.14 : s / 2; }
  function element(kind, opts) {
    if (typeof kind === 'object') { opts = kind; kind = opts.kind; }
    opts = opts || {};
    kind = kind || 'cube';
    var s = opts.size || 0.2;
    var g = new T.Group();
    var m = mesh(elementGeo(kind, s), mat(opts.tone || 'main', opts), kind);
    if (opts.origin === 'floor') m.position.y = elementHalfHeight(kind, s);
    g.add(m);
    finish(g, 'element:' + kind);
    g.userData.kind = kind;
    return applyCommon(g, opts);
  }
  function elements(opts) {
    opts = opts || {};
    var g = new T.Group(), s = opts.size || 0.2, gap = opts.gap || s * 0.55;
    ELEMENT_KINDS.forEach(function (k, i) {
      var e = element(k, { size: s, material: opts.material, finish: opts.finish, origin: 'floor' });
      e.position.x = (i - 2) * (s + gap);
      g.add(e);
    });
    finish(g, 'elements');
    return applyCommon(g, opts);
  }

  // ------------------------------------------------------------------------------------------
  // registration
  // ------------------------------------------------------------------------------------------
  function guard(fn) { return function () { T = window.THREE; return fn.apply(null, arguments); }; }
  var API = {
    lamp: makeLamp, makeLamp: makeLamp, floorLamp: floorLamp, armchair: armchair, sideTable: sideTable, plant: plant,
    mug: mug, books: books, stool: stool, desk: desk, wallClock: wallClock, vase: vase, pictureFrame: pictureFrame,
    rug: rug, element: element, elements: elements
  };
  Object.keys(API).forEach(function (k) { MODELS[k] = guard(API[k]); });
  ['cube', 'sphere', 'cone', 'torus', 'capsule'].forEach(function (k) {
    MODELS['element' + k.charAt(0).toUpperCase() + k.slice(1)] = guard(function (o) { return element(k, o); });
  });
  // parts getter: works for lamp, floorLamp (setLight) and wallClock (setTime); null otherwise
  MODELS.parts = function (obj) {
    var o = obj; while (o && !(o.userData && o.userData.parts)) o = o.parent;
    return o ? o.userData.parts : null;
  };
  MODELS.lampParts = MODELS.parts;
  MODELS.elementKinds = ELEMENT_KINDS.slice();
  MODELS.householdNames = ['lamp', 'armchair', 'sideTable', 'plant', 'mug', 'books', 'stool', 'desk', 'wallClock', 'vase', 'pictureFrame', 'rug', 'floorLamp'];
  // exposed for other model files / scenes that want the same quality helpers (optional)
  MODELS._helpers = {
    roundedBox: guard(roundedBox), lathe: guard(lathe), merge: guard(merge), fillet: fillet
  };
})();
