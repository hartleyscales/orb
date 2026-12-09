/* models/interface.js — today's software, built as objects.
 *
 * Flat windows and panels (editor, inspector, code, files, nested menus), a laptop, the 1980
 * media-room wall display, a generic MR headset, and a growable chart curve.
 * Registers onto window.ORB.models. Units are metres; +y up; every model faces +z.
 * See docs/MODELS-interface.md for every function, its options, sizes and origin.
 *
 * Nothing is built at load. Materials come from ORB.mats.* at call time when present, else local
 * fallbacks. UI textures are drawn on 2D canvases at 2x and CACHED per (kind, options): they are
 * shared between instances, never dispose them (userData.dispose() leaves them alone).
 */
(function () {
  'use strict';

  var ORB = (window.ORB = window.ORB || {});
  ORB.models = ORB.models || {};
  var MODELS = ORB.models;

  var PI = Math.PI;
  function T() { return window.THREE; }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function rng(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s = (s + 0x6d2b79f5) | 0;
      var t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // =============================================================================================
  // materials
  // =============================================================================================
  function lin(hex) { return new (T().Color)(hex).convertSRGBToLinear(); }

  // Fallbacks mirror engine.js's ORB.mats (sRGB hex → linear, same roughness / env intensity).
  var FALL = {
    clay: function () { return new (T().MeshStandardMaterial)({ color: lin('#ebe7e1'), roughness: 0.8, metalness: 0, envMapIntensity: 0.32 }); },
    dark: function () { return new (T().MeshStandardMaterial)({ color: lin('#1c1c1e'), roughness: 0.5, metalness: 0, envMapIntensity: 0.9 }); },
    metal: function () { return new (T().MeshStandardMaterial)({ color: lin('#a1a1a6'), roughness: 0.35, metalness: 0.8, envMapIntensity: 1.0 }); },
    sketch: function () {
      return new (T().MeshBasicMaterial)({ color: lin('#7cc4ff'), transparent: true, opacity: 0.35, depthWrite: false, toneMapped: false });
    }
  };
  function mat(name) {
    var O = window.ORB;
    if (O && O.mats && typeof O.mats[name] === 'function') return O.mats[name]();
    return FALL[name]();
  }

  // A small studio environment (softboxes on black) so metal and glass have something to
  // reflect. Used only when the world has no environment of its own; needs ORB.renderer.
  var _env = null;
  function studioEnv() {
    var THREE = T(), O = window.ORB;
    if (O && O.world && O.world.environment) return O.world.environment;
    if (_env) return _env;
    var r = O && O.renderer;
    if (!r || !THREE.PMREMGenerator) return null;
    // same studio as engine.js: black room, overhead box, side and rim strips, low front fill
    var s = new THREE.Scene();
    var geos = [], mats = [];
    function soft(w, h, k, x, y, z) {
      var g = new THREE.PlaneGeometry(w, h), m = new THREE.MeshBasicMaterial({ color: new THREE.Color(k, k, k), side: THREE.DoubleSide });
      var mesh = new THREE.Mesh(g, m); mesh.position.set(x, y, z); mesh.lookAt(0, 0, 0); s.add(mesh);
      geos.push(g); mats.push(m);
    }
    var sg = new THREE.SphereGeometry(20, 32, 16), sm = new THREE.MeshBasicMaterial({ color: 0x020202, side: THREE.BackSide });
    s.add(new THREE.Mesh(sg, sm)); geos.push(sg); mats.push(sm);
    soft(10, 6, 2.6, 0, 12, 1.5);
    soft(3, 9, 1.5, -11, 3, 5);
    soft(2.5, 9, 1.8, 10, 4, -7);
    soft(2.5, 9, 0.9, -9, 4, -9);
    soft(9, 1.6, 0.35, 0, 1, 12);
    var pm = new THREE.PMREMGenerator(r);
    _env = pm.fromScene(s, 0.04).texture;
    pm.dispose();
    geos.forEach(function (g) { g.dispose(); }); mats.forEach(function (m) { m.dispose(); });
    return _env;
  }
  function withEnv(m, k) {
    if (m && m.isMeshStandardMaterial && !m.envMap) {
      var e = studioEnv();
      if (e) { m.envMap = e; m.envMapIntensity = k == null ? 1 : k; m.needsUpdate = true; }
    }
    return m;
  }
  function std(hex, rough, metal, extra) {
    var THREE = T(), p = { color: lin(hex), roughness: rough, metalness: metal || 0 };
    if (extra) for (var k in extra) p[k] = extra[k];
    return new THREE.MeshStandardMaterial(p);
  }
  function glass(hex, rough) {
    var THREE = T();
    return withEnv(new THREE.MeshPhysicalMaterial({
      color: lin(hex || '#050506'), roughness: rough == null ? 0.12 : rough, metalness: 0,
      clearcoat: 1, clearcoatRoughness: 0.04, reflectivity: 0.6
    }), 1.0);
  }
  // Emissive screen that still takes a specular sheen (reads as glass, not a sticker).
  function screenMat(tex, o) {
    o = o || {};
    var THREE = T();
    var m = new THREE.MeshStandardMaterial({
      color: 0x000000, emissive: 0xffffff, emissiveMap: tex,
      emissiveIntensity: o.brightness == null ? 1 : o.brightness,
      roughness: o.gloss == null ? 0.3 : o.gloss, metalness: 0
    });
    m.toneMapped = false;
    return withEnv(m, o.reflect == null ? 0.35 : o.reflect);
  }

  // =============================================================================================
  // geometry helpers (outline → rounded slab with analytic normals, bend, sweep, merge)
  // =============================================================================================
  function signedArea(pts) {
    var a = 0;
    for (var i = 0, n = pts.length; i < n; i++) { var p = pts[i], q = pts[(i + 1) % n]; a += p[0] * q[1] - q[0] * p[1]; }
    return a / 2;
  }
  function oriented(pts, ccw) { var c = pts.slice(); if ((signedArea(c) > 0) !== ccw) c.reverse(); return c; }
  function normals2(pts) { // unit normal to the right of travel
    var n = pts.length, out = [];
    for (var i = 0; i < n; i++) {
      var a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n];
      var tx = b[0] - a[0], ty = b[1] - a[1], l = Math.hypot(tx, ty) || 1;
      out.push([ty / l, -tx / l]);
    }
    return out;
  }
  function subdivide(pts, maxEdge) {
    var out = [];
    for (var i = 0, n = pts.length; i < n; i++) {
      var p = pts[i], q = pts[(i + 1) % n];
      out.push(p);
      var k = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / maxEdge);
      for (var j = 1; j < k; j++) out.push([p[0] + (q[0] - p[0]) * j / k, p[1] + (q[1] - p[1]) * j / k]);
    }
    return out;
  }
  // Rounded rectangle outline, CCW, centred on the origin.
  function roundedRectPts(w, h, r, seg, maxEdge) {
    r = clamp(r, 1e-5, Math.min(w, h) / 2 - 1e-6);
    seg = seg || 10;
    var hw = w / 2, hh = h / 2, pts = [];
    var cs = [[hw - r, hh - r, 0], [-hw + r, hh - r, PI / 2], [-hw + r, -hh + r, PI], [hw - r, -hh + r, 1.5 * PI]];
    for (var c = 0; c < 4; c++) {
      for (var i = 0; i <= seg; i++) {
        var a = cs[c][2] + (i / seg) * PI / 2;
        pts.push([cs[c][0] + r * Math.cos(a), cs[c][1] + r * Math.sin(a)]);
      }
    }
    return maxEdge ? subdivide(pts, maxEdge) : pts;
  }
  // Superellipse ("squircle") outline: |x/a|^n + |y/b|^n = 1.
  function squirclePts(a, b, n, count) {
    var pts = [];
    for (var i = 0; i < count; i++) {
      var t = (i / count) * 2 * PI, c = Math.cos(t), s = Math.sin(t);
      pts.push([a * Math.sign(c) * Math.pow(Math.abs(c), 2 / n), b * Math.sign(s) * Math.pow(Math.abs(s), 2 / n)]);
    }
    return pts;
  }

  // Slab: extrude a closed outline to `depth` (along z, centred) with every edge rounded by
  // `edgeR` (quarter-circle profile, analytic normals). opts.holes = [outline,…].
  // Groups: 0 front cap (+z, UV 0..1 over the outline's bounds), 1 back cap, 2 sides.
  function slab(outline, depth, edgeR, opts) {
    var THREE = T();
    opts = opts || {};
    var es = opts.edgeSeg || 5, hd = depth / 2;
    var e = clamp(edgeR || 0, 0, hd);
    var rings = [], j, i;
    if (e < 1e-7) rings = [[0, hd, 1, 0], [0, -hd, 1, 0]];
    else {
      for (j = 0; j <= es; j++) { var a = (j / es) * PI / 2; rings.push([e * Math.sin(a), hd - e + e * Math.cos(a), Math.sin(a), Math.cos(a)]); }
      for (j = 0; j <= es; j++) { var b = PI / 2 + (j / es) * PI / 2; rings.push([e * Math.sin(b), -hd + e + e * Math.cos(b), Math.sin(b), Math.cos(b)]); }
    }
    var loops = [oriented(outline, true)].concat((opts.holes || []).map(function (h) { return oriented(h, false); }));
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    loops[0].forEach(function (p) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); });
    var bw = maxX - minX || 1, bh = maxY - minY || 1;
    var data = loops.map(function (pts) {
      var N = normals2(pts);
      return { pts: pts, N: N, inset: pts.map(function (p, k) { return [p[0] - N[k][0] * e, p[1] - N[k][1] * e]; }) };
    });
    var pos = [], nor = [], uv = [], idx = [];
    var contour = data[0].inset.map(function (p) { return new THREE.Vector2(p[0], p[1]); });
    var holeV = data.slice(1).map(function (L) { return L.inset.map(function (p) { return new THREE.Vector2(p[0], p[1]); }); });
    var flat = contour.concat.apply(contour, holeV);
    var faces;
    if (opts.radialCap && !holeV.length) {
      // star-shaped outline: concentric rings toward the origin (smooth under bending, no T-junctions)
      var RC = opts.radialCap, nC = contour.length, ringsC = [];
      flat = [];
      for (var rc = RC; rc >= 1; rc--) {
        var f = 1 - Math.pow(1 - rc / RC, 1.3);
        var ringIdx = [];
        for (var q = 0; q < nC; q++) { ringIdx.push(flat.length); flat.push(new THREE.Vector2(contour[q].x * f, contour[q].y * f)); }
        ringsC.push(ringIdx);
      }
      var ctrI = flat.length; flat.push(new THREE.Vector2(0, 0));
      faces = [];
      for (var rr = 0; rr < ringsC.length; rr++) for (q = 0; q < nC; q++) {
        var A0 = ringsC[rr][q], B0 = ringsC[rr][(q + 1) % nC];
        if (rr === ringsC.length - 1) { faces.push([A0, B0, ctrI]); continue; }
        var C0 = ringsC[rr + 1][(q + 1) % nC], D0 = ringsC[rr + 1][q];
        faces.push([A0, B0, C0], [A0, C0, D0]);
      }
    } else faces = THREE.ShapeUtils.triangulateShape(contour.slice(), holeV.map(function (h) { return h.slice(); }));
    function cap(z, sgn, mirror) {
      var base = pos.length / 3;
      flat.forEach(function (v) {
        pos.push(v.x, v.y, z); nor.push(0, 0, sgn);
        var u = (v.x - minX) / bw; uv.push(mirror ? 1 - u : u, (v.y - minY) / bh);
      });
      faces.forEach(function (f) {
        var A = flat[f[0]], B = flat[f[1]], C = flat[f[2]];
        var cz = (B.x - A.x) * (C.y - A.y) - (B.y - A.y) * (C.x - A.x);
        if (cz * sgn >= 0) idx.push(base + f[0], base + f[1], base + f[2]);
        else idx.push(base + f[0], base + f[2], base + f[1]);
      });
    }
    var g = new THREE.BufferGeometry();
    cap(hd, 1, false); g.addGroup(0, idx.length, 0);
    var s1 = idx.length; cap(-hd, -1, true); g.addGroup(s1, idx.length - s1, 1);
    var s2 = idx.length;
    data.forEach(function (L) {
      var n = L.pts.length, base = pos.length / 3, R = rings.length;
      for (j = 0; j < R; j++) {
        var rg = rings[j];
        for (i = 0; i < n; i++) {
          var c = L.inset[i], N = L.N[i];
          pos.push(c[0] + N[0] * rg[0], c[1] + N[1] * rg[0], rg[1]);
          nor.push(N[0] * rg[2], N[1] * rg[2], rg[3]);
          uv.push(i / n, j / (R - 1));
        }
      }
      for (j = 0; j < R - 1; j++) for (i = 0; i < n; i++) {
        var A = base + j * n + i, B = base + j * n + (i + 1) % n, C = base + (j + 1) * n + (i + 1) % n, D = base + (j + 1) * n + i;
        idx.push(A, D, B, B, D, C);
      }
    });
    g.addGroup(s2, idx.length - s2, 2);
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeBoundingBox(); g.computeBoundingSphere();
    return g;
  }
  // Split long triangles (uniform barycentric subdivision) so a later bend stays smooth.
  // Keeps groups; shared edges get identical vertices, so bending cannot open cracks.
  function tessellate(g, maxEdge) {
    var THREE = T();
    var P = g.attributes.position.array, N = g.attributes.normal.array, U = g.attributes.uv.array, I = g.index.array;
    var pos = Array.prototype.slice.call(P), nor = Array.prototype.slice.call(N), uv = Array.prototype.slice.call(U), idx = [];
    var groups = g.groups.length ? g.groups : [{ start: 0, count: I.length, materialIndex: 0 }];
    var out = new THREE.BufferGeometry();
    groups.forEach(function (gr) {
      var s0 = idx.length;
      for (var t = gr.start; t < gr.start + gr.count; t += 3) {
        var a = I[t], b = I[t + 1], c = I[t + 2];
        function d(i, j) { return Math.hypot(P[i * 3] - P[j * 3], P[i * 3 + 1] - P[j * 3 + 1], P[i * 3 + 2] - P[j * 3 + 2]); }
        var n = Math.ceil(Math.max(d(a, b), d(b, c), d(c, a)) / maxEdge);
        if (n <= 1) { idx.push(a, b, c); continue; }
        var grid = [];
        for (var i = 0; i <= n; i++) {
          grid.push([]);
          for (var j = 0; j <= n - i; j++) {
            var wa = (n - i - j) / n, wb = i / n, wc = j / n, k;
            var vi = pos.length / 3;
            for (k = 0; k < 3; k++) pos.push(P[a * 3 + k] * wa + P[b * 3 + k] * wb + P[c * 3 + k] * wc);
            for (k = 0; k < 3; k++) nor.push(N[a * 3 + k] * wa + N[b * 3 + k] * wb + N[c * 3 + k] * wc);
            for (k = 0; k < 2; k++) uv.push(U[a * 2 + k] * wa + U[b * 2 + k] * wb + U[c * 2 + k] * wc);
            grid[i].push(vi);
          }
        }
        for (i = 0; i < n; i++) for (j = 0; j < n - i; j++) {
          idx.push(grid[i][j], grid[i + 1][j], grid[i][j + 1]);
          if (j < n - i - 1) idx.push(grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]);
        }
      }
      out.addGroup(s0, idx.length - s0, gr.materialIndex);
    });
    out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    out.setIndex(idx);
    g.dispose();
    return out;
  }
  function roundedBox(w, h, d, r, seg) {
    r = clamp(r, 1e-4, Math.min(w, h, d) / 2 - 1e-5);
    return slab(roundedRectPts(w, h, r * 1.02, seg || 5), d, r, { edgeSeg: seg || 5 });
  }
  // Bend a geometry around a vertical axis at z = -R (x → arc). Positions and normals.
  function bendY(g, R) {
    var p = g.attributes.position, n = g.attributes.normal;
    for (var i = 0; i < p.count; i++) {
      var x = p.getX(i), z = p.getZ(i), th = x / R, c = Math.cos(th), s = Math.sin(th);
      p.setX(i, (R + z) * s); p.setZ(i, (R + z) * c - R);
      var nx = n.getX(i), nz = n.getZ(i);
      n.setX(i, nx * c + nz * s); n.setZ(i, -nx * s + nz * c);
    }
    p.needsUpdate = n.needsUpdate = true;
    g.computeBoundingBox(); g.computeBoundingSphere();
    return g;
  }
  // Sweep a closed 2D profile (x = side, y = up) along a 3D path.
  function sweep(path, profile, up) {
    var THREE = T();
    up = up || new THREE.Vector3(0, 1, 0);
    var prof = oriented(profile, true), PN = normals2(prof), m = prof.length, n = path.length;
    var pos = [], nor = [], uv = [], idx = [];
    var tng = new THREE.Vector3(), side = new THREE.Vector3(), u = new THREE.Vector3();
    for (var i = 0; i < n; i++) {
      var a = path[Math.max(0, i - 1)], b = path[Math.min(n - 1, i + 1)];
      tng.subVectors(b, a).normalize();
      side.crossVectors(tng, up).normalize();
      u.crossVectors(side, tng).normalize();
      for (var k = 0; k < m; k++) {
        var P = path[i], q = prof[k], N = PN[k];
        pos.push(P.x + side.x * q[0] + u.x * q[1], P.y + side.y * q[0] + u.y * q[1], P.z + side.z * q[0] + u.z * q[1]);
        nor.push(side.x * N[0] + u.x * N[1], side.y * N[0] + u.y * N[1], side.z * N[0] + u.z * N[1]);
        uv.push(k / m, i / (n - 1));
      }
    }
    for (i = 0; i < n - 1; i++) for (var k2 = 0; k2 < m; k2++) {
      var A = i * m + k2, B = i * m + (k2 + 1) % m, C = (i + 1) * m + (k2 + 1) % m, D = (i + 1) * m + k2;
      idx.push(A, B, D, B, C, D);
    }
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    fixWinding(g);
    g.computeBoundingBox(); g.computeBoundingSphere();
    return g;
  }
  // Flip all triangles if most of them face against their vertex normals.
  function fixWinding(g) {
    var p = g.attributes.position, n = g.attributes.normal, ix = g.index.array, good = 0, bad = 0;
    for (var t = 0; t < ix.length; t += 3 * Math.max(1, Math.floor(ix.length / 600))) {
      var a = ix[t], b = ix[t + 1], c = ix[t + 2];
      var ux = p.getX(b) - p.getX(a), uy = p.getY(b) - p.getY(a), uz = p.getZ(b) - p.getZ(a);
      var vx = p.getX(c) - p.getX(a), vy = p.getY(c) - p.getY(a), vz = p.getZ(c) - p.getZ(a);
      var cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      var d = cx * (n.getX(a) + n.getX(b) + n.getX(c)) + cy * (n.getY(a) + n.getY(b) + n.getY(c)) + cz * (n.getZ(a) + n.getZ(b) + n.getZ(c));
      if (d > 0) good++; else if (d < 0) bad++;
    }
    if (bad > good) for (var i = 0; i < ix.length; i += 3) { var tmp = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = tmp; }
    g.index.needsUpdate = true;
    return g;
  }
  function merge(list) {
    var THREE = T(), pos = [], nor = [], uv = [], idx = [], off = 0;
    list.forEach(function (g) {
      var p = g.attributes.position, n = g.attributes.normal, u = g.attributes.uv, i;
      for (i = 0; i < p.count; i++) {
        pos.push(p.getX(i), p.getY(i), p.getZ(i)); nor.push(n.getX(i), n.getY(i), n.getZ(i));
        uv.push(u ? u.getX(i) : 0, u ? u.getY(i) : 0);
      }
      if (g.index) for (i = 0; i < g.index.count; i++) idx.push(g.index.getX(i) + off);
      else for (i = 0; i < p.count; i++) idx.push(i + off);
      off += p.count;
      g.dispose();
    });
    var out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    out.setIndex(idx);
    out.computeBoundingBox(); out.computeBoundingSphere();
    return out;
  }
  // Flat rounded-rect plane (+z normal) with UVs 0..1 over its bounds.
  function roundedPlane(w, h, r, seg) {
    var THREE = T();
    var shape = new THREE.Shape(), pts = roundedRectPts(w, h, r, seg || 8);
    shape.moveTo(pts[0][0], pts[0][1]);
    for (var i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], pts[i][1]);
    var g = new THREE.ShapeGeometry(shape);
    var p = g.attributes.position, uv = g.attributes.uv;
    for (i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / w + 0.5, p.getY(i) / h + 0.5);
    uv.needsUpdate = true;
    return g;
  }
  function disposer(group) {
    return function () {
      group.traverse(function (o) {
        if (o.geometry && !(o.geometry.userData && o.geometry.userData.shared)) o.geometry.dispose();
        var ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
        ms.forEach(function (m) { if (m && !(m.userData && m.userData.shared)) m.dispose(); });
      });
    };
  }
  function shadowy(o, cast, receive) {
    o.traverse(function (m) { if (m.isMesh) { m.castShadow = cast !== false; m.receiveShadow = receive !== false; } });
    return o;
  }

  // =============================================================================================
  // 2D UI kit (macOS-like dark mode, drawn at 2x)
  // =============================================================================================
  var FONT = 'system-ui, -apple-system, "SF Pro Text", "Inter", "Helvetica Neue", Arial, sans-serif';
  var MONO = '"SF Mono", ui-monospace, Menlo, Monaco, monospace';
  var C = {
    win: '#1e1e20', bar: '#2b2b2e', side: '#232326', view: '#141416', panel: '#262629',
    field: '#323236', field2: '#3a3a3f', line: 'rgba(255,255,255,0.075)', line2: 'rgba(255,255,255,0.13)',
    t1: '#ececf0', t2: '#a1a1a6', t3: '#6e6e73', t4: '#4a4a4f',
    blue: '#7cc4ff', blueSel: 'rgba(124,196,255,0.22)', blueSolid: '#3a76ab', clay: '#ebe7e1', white: '#f5f5f7'
  };

  function newCanvas(w, h, scale) {
    var c = document.createElement('canvas');
    c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    var x = c.getContext('2d');
    x.setTransform(scale, 0, 0, scale, 0, 0);
    x.textBaseline = 'middle';
    return { canvas: c, ctx: x };
  }
  function maxAniso() {
    var O = window.ORB;
    try { return O && O.renderer ? Math.min(16, O.renderer.capabilities.getMaxAnisotropy()) : 8; } catch (e) { return 8; }
  }
  function canvasTex(canvas) {
    var THREE = T(), t = new THREE.CanvasTexture(canvas);
    t.encoding = THREE.sRGBEncoding;
    t.anisotropy = maxAniso();
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.needsUpdate = true;
    return t;
  }
  function rrect(x, X, Y, W, H, R) {
    R = Math.min(R, W / 2, H / 2);
    x.beginPath();
    x.moveTo(X + R, Y); x.lineTo(X + W - R, Y); x.arcTo(X + W, Y, X + W, Y + R, R);
    x.lineTo(X + W, Y + H - R); x.arcTo(X + W, Y + H, X + W - R, Y + H, R);
    x.lineTo(X + R, Y + H); x.arcTo(X, Y + H, X, Y + H - R, R);
    x.lineTo(X, Y + R); x.arcTo(X, Y, X + R, Y, R); x.closePath();
  }
  function fillRR(x, X, Y, W, H, R, col) { rrect(x, X, Y, W, H, R); x.fillStyle = col; x.fill(); }
  function strokeRR(x, X, Y, W, H, R, col, lw) { rrect(x, X, Y, W, H, R); x.strokeStyle = col; x.lineWidth = lw || 1; x.stroke(); }
  function hline(x, X0, X1, Y, col) { x.fillStyle = col || C.line; x.fillRect(X0, Math.round(Y), X1 - X0, 1); }
  function vline(x, X, Y0, Y1, col) { x.fillStyle = col || C.line; x.fillRect(Math.round(X), Y0, 1, Y1 - Y0); }
  function txt(x, s, X, Y, o) {
    o = o || {};
    x.font = (o.weight || 400) + ' ' + (o.size || 12) + 'px ' + (o.mono ? MONO : FONT);
    x.fillStyle = o.color || C.t1;
    x.textAlign = o.align || 'left';
    if (o.max) {
      var str = s;
      while (str.length > 1 && x.measureText(str).width > o.max) str = str.slice(0, -1);
      if (str !== s) s = str.slice(0, -1) + '…';
    }
    x.fillText(s, X, Y);
    return x.measureText(s).width;
  }
  function circle(x, X, Y, r, col) { x.beginPath(); x.arc(X, Y, r, 0, 2 * PI); x.fillStyle = col; x.fill(); }
  // Line icons on a 16-unit grid, centred at (X, Y), drawn s px tall.
  function icon(x, kind, X, Y, s, col) {
    x.save(); x.translate(X, Y); x.scale(s / 16, s / 16);
    x.strokeStyle = col || C.t2; x.fillStyle = col || C.t2; x.lineWidth = 1.35; x.lineCap = 'round'; x.lineJoin = 'round';
    x.beginPath();
    switch (kind) {
      case 'sidebar': rrect(x, -7, -6, 14, 12, 2.5); x.stroke(); x.beginPath(); x.moveTo(-2, -6); x.lineTo(-2, 6); x.stroke(); break;
      case 'sidebarR': rrect(x, -7, -6, 14, 12, 2.5); x.stroke(); x.beginPath(); x.moveTo(2, -6); x.lineTo(2, 6); x.stroke(); break;
      case 'plus': x.moveTo(-6, 0); x.lineTo(6, 0); x.moveTo(0, -6); x.lineTo(0, 6); x.stroke(); break;
      case 'minus': x.moveTo(-6, 0); x.lineTo(6, 0); x.stroke(); break;
      case 'play': x.moveTo(-4, -6); x.lineTo(6, 0); x.lineTo(-4, 6); x.closePath(); x.fill(); break;
      case 'pause': x.fillRect(-5, -6, 3.5, 12); x.fillRect(1.5, -6, 3.5, 12); break;
      case 'stop': rrect(x, -5, -5, 10, 10, 1.5); x.fill(); break;
      case 'step': x.moveTo(-5, -6); x.lineTo(3, 0); x.lineTo(-5, 6); x.closePath(); x.fill(); x.fillRect(4, -6, 2, 12); break;
      case 'search': x.arc(-1.5, -1.5, 4.8, 0, 2 * PI); x.moveTo(2.2, 2.2); x.lineTo(6, 6); x.stroke(); break;
      case 'gear':
        x.arc(0, 0, 2.6, 0, 2 * PI); x.stroke(); x.beginPath(); x.arc(0, 0, 5.2, 0, 2 * PI); x.stroke();
        for (var g = 0; g < 8; g++) { var a = g * PI / 4; x.moveTo(Math.cos(a) * 5.2, Math.sin(a) * 5.2); x.lineTo(Math.cos(a) * 7, Math.sin(a) * 7); }
        x.stroke(); break;
      case 'cube':
        x.moveTo(0, -7); x.lineTo(6, -3.5); x.lineTo(6, 3.5); x.lineTo(0, 7); x.lineTo(-6, 3.5); x.lineTo(-6, -3.5); x.closePath();
        x.moveTo(-6, -3.5); x.lineTo(0, 0); x.lineTo(6, -3.5); x.moveTo(0, 0); x.lineTo(0, 7); x.stroke(); break;
      case 'mesh':
        x.moveTo(-6, 5); x.lineTo(0, -6); x.lineTo(6, 5); x.closePath(); x.moveTo(-3, -0.5); x.lineTo(3, -0.5); x.lineTo(0, 5); x.closePath(); x.stroke(); break;
      case 'sphere': x.arc(0, 0, 6, 0, 2 * PI); x.moveTo(6, 0); x.ellipse(0, 0, 6, 2.2, 0, 0, 2 * PI); x.stroke(); break;
      case 'sun':
        x.arc(0, 0, 3, 0, 2 * PI); x.stroke(); x.beginPath();
        for (var r2 = 0; r2 < 8; r2++) { var b2 = r2 * PI / 4; x.moveTo(Math.cos(b2) * 5, Math.sin(b2) * 5); x.lineTo(Math.cos(b2) * 7, Math.sin(b2) * 7); }
        x.stroke(); break;
      case 'camera': rrect(x, -7, -4.5, 10, 9, 2); x.stroke(); x.beginPath(); x.moveTo(3, -1.5); x.lineTo(7, -4); x.lineTo(7, 4); x.lineTo(3, 1.5); x.stroke(); break;
      case 'speaker': x.moveTo(-6, -2.5); x.lineTo(-3, -2.5); x.lineTo(1, -6); x.lineTo(1, 6); x.lineTo(-3, 2.5); x.lineTo(-6, 2.5); x.closePath(); x.stroke(); x.beginPath(); x.arc(1, 0, 5, -0.8, 0.8); x.stroke(); break;
      case 'grid':
        for (var gx = -1; gx <= 1; gx++) for (var gy = -1; gy <= 1; gy++) { rrect(x, gx * 5 - 2, gy * 5 - 2, 4, 4, 0.8); x.fill(); x.beginPath(); }
        break;
      case 'list': for (var l = -1; l <= 1; l++) { x.moveTo(-3, l * 4.5); x.lineTo(7, l * 4.5); x.moveTo(-7, l * 4.5); x.lineTo(-6, l * 4.5); } x.stroke(); break;
      case 'columns': rrect(x, -7, -6, 14, 12, 2); x.stroke(); x.beginPath(); x.moveTo(-2.3, -6); x.lineTo(-2.3, 6); x.moveTo(2.3, -6); x.lineTo(2.3, 6); x.stroke(); break;
      case 'magnet': x.moveTo(-5, -6); x.lineTo(-5, 1); x.arc(0, 1, 5, PI, 0, true); x.lineTo(5, -6); x.moveTo(-5, -3); x.lineTo(-2, -3); x.moveTo(5, -3); x.lineTo(2, -3); x.stroke(); break;
      case 'move':
        x.moveTo(0, -7); x.lineTo(0, 7); x.moveTo(-7, 0); x.lineTo(7, 0);
        x.moveTo(-2, -5); x.lineTo(0, -7); x.lineTo(2, -5); x.moveTo(-2, 5); x.lineTo(0, 7); x.lineTo(2, 5);
        x.moveTo(-5, -2); x.lineTo(-7, 0); x.lineTo(-5, 2); x.moveTo(5, -2); x.lineTo(7, 0); x.lineTo(5, 2); x.stroke(); break;
      case 'rotate': x.arc(0, 0, 5.5, -PI * 0.15, PI * 1.45); x.moveTo(5.2, -4.8); x.lineTo(5.2, -1.5); x.lineTo(2, -1.8); x.stroke(); break;
      case 'scale': rrect(x, -7, -1, 8, 8, 1.2); x.stroke(); x.beginPath(); x.moveTo(-1, 1); x.lineTo(6, -6); x.moveTo(2, -6); x.lineTo(6, -6); x.lineTo(6, -2); x.stroke(); break;
      case 'chevD': x.moveTo(-4, -2); x.lineTo(0, 2); x.lineTo(4, -2); x.stroke(); break;
      case 'chevR': x.moveTo(-2, -4); x.lineTo(2, 0); x.lineTo(-2, 4); x.stroke(); break;
      case 'chevL': x.moveTo(2, -4); x.lineTo(-2, 0); x.lineTo(2, 4); x.stroke(); break;
      case 'updown': x.moveTo(-3, -1.5); x.lineTo(0, -4.5); x.lineTo(3, -1.5); x.moveTo(-3, 1.5); x.lineTo(0, 4.5); x.lineTo(3, 1.5); x.stroke(); break;
      case 'triD': x.moveTo(-4, -2); x.lineTo(4, -2); x.lineTo(0, 3); x.closePath(); x.fill(); break;
      case 'triR': x.moveTo(-2, -4); x.lineTo(3, 0); x.lineTo(-2, 4); x.closePath(); x.fill(); break;
      case 'share': x.moveTo(-4, -2); x.lineTo(-6, -2); x.lineTo(-6, 7); x.lineTo(6, 7); x.lineTo(6, -2); x.lineTo(4, -2); x.moveTo(0, 3); x.lineTo(0, -7); x.moveTo(-3, -4); x.lineTo(0, -7); x.lineTo(3, -4); x.stroke(); break;
      case 'layers': x.moveTo(0, -6); x.lineTo(7, -2.5); x.lineTo(0, 1); x.lineTo(-7, -2.5); x.closePath(); x.moveTo(-7, 1.5); x.lineTo(0, 5); x.lineTo(7, 1.5); x.stroke(); break;
      case 'eye': x.moveTo(-7, 0); x.quadraticCurveTo(0, -8, 7, 0); x.quadraticCurveTo(0, 8, -7, 0); x.stroke(); x.beginPath(); x.arc(0, 0, 2.3, 0, 2 * PI); x.fill(); break;
      case 'lock': rrect(x, -5, -1, 10, 8, 1.5); x.stroke(); x.beginPath(); x.arc(0, -2, 3.2, PI, 0); x.lineTo(3.2, -1); x.moveTo(-3.2, -1); x.lineTo(-3.2, -2); x.stroke(); break;
      case 'folder': x.moveTo(-7, -4.5); x.lineTo(-2.5, -4.5); x.lineTo(-1, -3); x.lineTo(7, -3); x.lineTo(7, 5.5); x.lineTo(-7, 5.5); x.closePath(); x.stroke(); x.beginPath(); x.moveTo(-7, -1); x.lineTo(7, -1); x.stroke(); break;
      case 'folderFill': x.moveTo(-7, -4.5); x.lineTo(-2.5, -4.5); x.lineTo(-1, -3); x.lineTo(7, -3); x.lineTo(7, 5.5); x.lineTo(-7, 5.5); x.closePath(); x.fill(); break;
      case 'doc': x.moveTo(-5, -7); x.lineTo(2, -7); x.lineTo(5, -4); x.lineTo(5, 7); x.lineTo(-5, 7); x.closePath(); x.moveTo(2, -7); x.lineTo(2, -4); x.lineTo(5, -4); x.stroke(); break;
      case 'ellipsis': circle(x, -5, 0, 1.4, col || C.t2); circle(x, 0, 0, 1.4, col || C.t2); circle(x, 5, 0, 1.4, col || C.t2); break;
      case 'warn': x.moveTo(0, -6.5); x.lineTo(7, 6); x.lineTo(-7, 6); x.closePath(); x.stroke(); x.beginPath(); x.moveTo(0, -2); x.lineTo(0, 2); x.stroke(); circle(x, 0, 4, 0.9, col || C.t2); break;
      case 'clock': x.arc(0, 0, 6.5, 0, 2 * PI); x.moveTo(0, -4); x.lineTo(0, 0); x.lineTo(3, 2); x.stroke(); break;
      case 'download': x.arc(0, 0, 6.5, 0, 2 * PI); x.moveTo(0, -3.5); x.lineTo(0, 3); x.moveTo(-3, 0.5); x.lineTo(0, 3.5); x.lineTo(3, 0.5); x.stroke(); break;
      case 'desktop': rrect(x, -7, -6, 14, 9.5, 1.5); x.stroke(); x.beginPath(); x.moveTo(-3, 6.5); x.lineTo(3, 6.5); x.moveTo(0, 3.5); x.lineTo(0, 6.5); x.stroke(); break;
      case 'apps': rrect(x, -6.5, -6.5, 5.5, 5.5, 1.3); x.stroke(); rrect(x, 1, -6.5, 5.5, 5.5, 1.3); x.stroke(); rrect(x, -6.5, 1, 5.5, 5.5, 1.3); x.stroke(); rrect(x, 1, 1, 5.5, 5.5, 1.3); x.stroke(); break;
      case 'cloud': x.moveTo(-5, 4.5); x.arc(-4, 1, 3.6, PI * 0.6, PI * 1.5); x.arc(0.5, -1.5, 4.6, PI * 1.1, PI * 1.95); x.arc(4.2, 1.6, 3, PI * 1.5, PI * 0.45); x.closePath(); x.stroke(); break;
      case 'disk': rrect(x, -7, -3.5, 14, 7, 2); x.stroke(); circle(x, 4, 0, 1, col || C.t2); break;
      case 'globe': x.arc(0, 0, 6.5, 0, 2 * PI); x.moveTo(-6.5, 0); x.lineTo(6.5, 0); x.moveTo(0, -6.5); x.ellipse(0, 0, 2.8, 6.5, 0, -PI / 2, 1.5 * PI); x.stroke(); break;
      case 'branch': x.arc(-3, -5, 1.7, 0, 2 * PI); x.moveTo(-1.3 + 0, 5); x.arc(-3, 5, 1.7, 0, 2 * PI); x.moveTo(5.7, -2); x.arc(4, -2, 1.7, 0, 2 * PI); x.moveTo(-3, -3.3); x.lineTo(-3, 3.3); x.moveTo(4, -0.3); x.quadraticCurveTo(4, 2.5, -3, 2.8); x.stroke(); break;
      case 'bell': x.moveTo(-5.5, 4); x.lineTo(5.5, 4); x.moveTo(-4.5, 4); x.lineTo(-4.5, -1); x.arc(0, -1, 4.5, PI, 0); x.lineTo(4.5, 4); x.moveTo(-1.5, 6); x.lineTo(1.5, 6); x.stroke(); break;
      case 'wifi': x.arc(0, 5, 2.5, -PI * 0.75, -PI * 0.25); x.stroke(); x.beginPath(); x.arc(0, 5, 6, -PI * 0.75, -PI * 0.25); x.stroke(); x.beginPath(); x.arc(0, 5, 9.5, -PI * 0.75, -PI * 0.25); x.stroke(); break;
      case 'battery': rrect(x, -8, -4, 14, 8, 2); x.stroke(); x.fillRect(-6.5, -2.5, 8, 5); x.fillRect(7, -1.5, 1.4, 3); break;
      case 'toggles': rrect(x, -7, -6, 14, 5, 2.5); x.stroke(); circle(x, 4.5, -3.5, 1.6, col || C.t2); x.beginPath(); rrect(x, -7, 1, 14, 5, 2.5); x.stroke(); circle(x, -4.5, 3.5, 1.6, col || C.t2); break;
      case 'target': x.arc(0, 0, 5, 0, 2 * PI); x.stroke(); circle(x, 0, 0, 1.7, col || C.t2); break;
      case 'dropper': x.moveTo(-6, 6); x.lineTo(-5, 3); x.lineTo(2, -4); x.moveTo(-6, 6); x.lineTo(-3, 5); x.lineTo(4, -2); x.moveTo(1, -5); x.lineTo(5, -1); x.moveTo(3, -5.5); x.lineTo(5, -7); x.lineTo(7, -5); x.lineTo(5.5, -3.5); x.stroke(); break;
      case 'question': x.arc(0, 0, 6.5, 0, 2 * PI); x.stroke(); x.beginPath(); x.arc(0, -1.5, 2.3, PI * 1.1, PI * 0.45); x.lineTo(0, 1.8); x.stroke(); circle(x, 0, 3.8, 0.8, col || C.t2); break;
      case 'xmark': x.moveTo(-4, -4); x.lineTo(4, 4); x.moveTo(4, -4); x.lineTo(-4, 4); x.stroke(); break;
      case 'check': x.moveTo(-4.5, 0.5); x.lineTo(-1.5, 3.5); x.lineTo(4.5, -3.5); x.stroke(); break;
      case 'hammer': x.moveTo(-6, 6); x.lineTo(2, -2); x.moveTo(-1, -6); x.lineTo(5, 0); x.moveTo(-1, -6); x.lineTo(2, -6.5); x.lineTo(7, -1.5); x.lineTo(5, 0); x.stroke(); break;
      default: x.arc(0, 0, 5, 0, 2 * PI); x.stroke();
    }
    x.restore();
  }
  function traffic(x, X, Y, colored) {
    var cols = colored ? ['#ff5f57', '#febc2e', '#28c840'] : ['#4f4f53', '#4f4f53', '#4f4f53'];
    for (var i = 0; i < 3; i++) {
      circle(x, X + i * 20, Y, 6, cols[i]);
      x.beginPath(); x.arc(X + i * 20, Y, 5.75, 0, 2 * PI); x.strokeStyle = 'rgba(0,0,0,0.22)'; x.lineWidth = 0.5; x.stroke();
    }
  }
  function chrome(x, W, H, o) {
    o = o || {};
    var R = o.radius || 14, tb = o.toolbar == null ? 52 : o.toolbar;
    x.save(); rrect(x, 0, 0, W, H, R); x.clip();
    x.fillStyle = o.bg || C.win; x.fillRect(0, 0, W, H);
    if (tb) { x.fillStyle = C.bar; x.fillRect(0, 0, W, tb); hline(x, 0, W, tb - 1, 'rgba(0,0,0,0.45)'); }
    traffic(x, 21, tb ? tb / 2 : 18, o.traffic);
    return tb;
  }
  function endChrome(x, W, H, R) {
    x.restore();
    strokeRR(x, 0.5, 0.5, W - 1, H - 1, (R || 14) - 0.5, 'rgba(255,255,255,0.17)', 1);
  }
  function field(x, X, Y, W, H, o) {
    o = o || {};
    fillRR(x, X, Y, W, H, 4.5, o.bg || C.field);
    x.save(); rrect(x, X, Y, W, H, 4.5); x.clip(); hline(x, X, X + W, Y, 'rgba(255,255,255,0.06)'); x.restore();
  }
  function pill(x, X, Y, label, o) {
    o = o || {};
    x.font = '500 11.5px ' + FONT;
    var w = x.measureText(label).width + (o.icon ? 22 : 0) + (o.chev ? 16 : 0) + 18;
    fillRR(x, X, Y - 11, w, 22, 6, o.on ? 'rgba(124,196,255,0.24)' : 'rgba(255,255,255,0.075)');
    var cx = X + 9;
    if (o.icon) { icon(x, o.icon, cx + 7, Y, 12, o.on ? C.blue : C.t2); cx += 22; }
    txt(x, label, cx, Y + 0.5, { size: 11.5, weight: 500, color: o.on ? C.blue : C.t1 });
    if (o.chev) icon(x, 'chevD', X + w - 12, Y + 0.5, 10, C.t2);
    return w;
  }
  function seg(x, X, Y, icons, on, o) {
    o = o || {};
    var cw = o.w || 30, w = cw * icons.length;
    fillRR(x, X, Y - 12, w, 24, 6, 'rgba(255,255,255,0.075)');
    icons.forEach(function (ic, i) {
      if (i === on) fillRR(x, X + i * cw + 2, Y - 10, cw - 4, 20, 4.5, 'rgba(255,255,255,0.16)');
      else if (i > 0 && i - 1 !== on) vline(x, X + i * cw, Y - 6, Y + 6, 'rgba(255,255,255,0.12)');
      icon(x, ic, X + i * cw + cw / 2, Y, 13, i === on ? C.white : C.t2);
    });
    return w;
  }
  function checkbox(x, X, Y, on) {
    if (on) { fillRR(x, X, Y - 7, 14, 14, 3.5, C.blueSolid); icon(x, 'check', X + 7, Y, 11, '#fff'); }
    else { fillRR(x, X, Y - 7, 14, 14, 3.5, C.field2); strokeRR(x, X + 0.5, Y - 6.5, 13, 13, 3, 'rgba(255,255,255,0.08)'); }
  }
  function disclose(x, X, Y, open, col) { icon(x, open ? 'triD' : 'triR', X, Y, 9, col || C.t3); }

  // ---------------------------------------------------------------------------------------------
  // inspector body: sections of property rows, full of numbers
  // ---------------------------------------------------------------------------------------------
  var INSPECTOR = [
    ['Transform', 'move', [['Position', 'xyz', ['0.000', '0.742', '-1.375']], ['Rotation', 'xyz', ['0', '12.5', '0']], ['Scale', 'xyz', ['1', '1', '1.04']]]],
    ['Mesh Renderer', 'mesh', [['Materials', 'obj', 'M_Shade_Linen'], ['Cast Shadows', 'drop', 'Two Sided'], ['Receive Shadows', 'check', true],
      ['Light Probes', 'drop', 'Blend Probes'], ['Reflection Probes', 'drop', 'Blend Probes'], ['Anchor Override', 'obj', 'None (Transform)'],
      ['Motion Vectors', 'drop', 'Per Object Motion'], ['Dynamic Occlusion', 'check', true]]],
    ['Point Light', 'sun', [['Color', 'swatch', '#f3dcbc'], ['Intensity', 'slider', 0.62, '1.20'], ['Range', 'num', '4.50'], ['Temperature', 'num', '2700 K'],
      ['Shadow Type', 'drop', 'Soft Shadows'], ['Strength', 'slider', 0.86, '0.86'], ['Bias', 'num', '0.050'], ['Normal Bias', 'num', '0.400'],
      ['Near Plane', 'num', '0.20'], ['Culling Mask', 'drop', 'Everything']]],
    ['Rigidbody', 'cube', [['Mass', 'num', '1.40'], ['Drag', 'num', '0.05'], ['Angular Drag', 'num', '0.05'], ['Use Gravity', 'check', true],
      ['Is Kinematic', 'check', false], ['Interpolate', 'drop', 'None'], ['Collision', 'drop', 'Continuous Dynamic'],
      ['Freeze Position', 'checks3', [false, true, false]], ['Freeze Rotation', 'checks3', [true, false, true]]]],
    ['Lamp Controller', 'doc', [['Script', 'obj', 'LampController'], ['Warmth', 'num', '2700'], ['Fade Time', 'num', '0.35'],
      ['Flicker Amount', 'slider', 0.0, '0.00'], ['Dim Curve', 'drop', 'Ease In Out'], ['Target', 'obj', 'None (Transform)'], ['On Start', 'check', true]]],
    ['Audio Source', 'speaker', [['Clip', 'obj', 'lamp_click_02'], ['Volume', 'slider', 0.7, '0.70'], ['Pitch', 'num', '1.00'], ['Spatial Blend', 'slider', 1, '1.00'],
      ['Play On Awake', 'check', false], ['Loop', 'check', false], ['Min Distance', 'num', '0.25'], ['Max Distance', 'num', '12.0']]]
  ];
  function inspectorBody(x, X, Y, W, H, o) {
    o = o || {};
    x.save(); x.beginPath(); x.rect(X, Y, W, H); x.clip();
    var pad = 12, lw = Math.round(W * 0.34), y = Y + 8;
    var fx = X + pad + lw, fw = W - pad * 2 - lw;
    // object header
    icon(x, 'cube', X + pad + 8, y + 12, 15, C.t1);
    field(x, X + pad + 22, y + 2, W - pad * 2 - 86, 20);
    txt(x, o.name || 'Lamp_v3', X + pad + 30, y + 12.5, { size: 12, weight: 500 });
    checkbox(x, X + W - pad - 56, y + 12, true);
    txt(x, 'Static', X + W - pad - 38, y + 12.5, { size: 11.5, color: C.t2 });
    y += 30;
    txt(x, 'Tag', X + pad, y + 10, { size: 11.5, color: C.t2 });
    field(x, X + pad + 28, y, W / 2 - pad - 34, 20); txt(x, 'Untagged', X + pad + 36, y + 10.5, { size: 11.5 }); icon(x, 'updown', X + W / 2 - 16, y + 10, 10, C.t2);
    txt(x, 'Layer', X + W / 2 + 4, y + 10, { size: 11.5, color: C.t2 });
    field(x, X + W / 2 + 38, y, W / 2 - pad - 38, 20); txt(x, 'Default', X + W / 2 + 46, y + 10.5, { size: 11.5 }); icon(x, 'updown', X + W - pad - 10, y + 10, 10, C.t2);
    y += 30; hline(x, X, X + W, y, C.line2); y += 1;
    var secs = o.sections || INSPECTOR;
    for (var s = 0; s < secs.length && y < Y + H; s++) {
      var sec = secs[s];
      x.fillStyle = 'rgba(255,255,255,0.03)'; x.fillRect(X, y, W, 28);
      disclose(x, X + pad + 3, y + 14, true, C.t2);
      icon(x, sec[1], X + pad + 20, y + 14, 13, C.t1);
      if (s > 0) checkbox(x, X + pad + 32, y + 14, true);
      txt(x, sec[0], X + pad + (s > 0 ? 52 : 34), y + 14.5, { size: 12, weight: 600 });
      icon(x, 'question', X + W - pad - 30, y + 14, 12, C.t3);
      icon(x, 'ellipsis', X + W - pad - 8, y + 14, 12, C.t3);
      y += 30;
      sec[2].forEach(function (row) {
        var cy = y + 11;
        txt(x, row[0], X + pad + 14, cy, { size: 11.5, color: C.t2, max: lw - 18 });
        var k = row[1], v = row[2];
        if (k === 'xyz') {
          var cw = (fw - 8) / 3;
          ['X', 'Y', 'Z'].forEach(function (ax, i) {
            var fx2 = fx + i * (cw + 4);
            field(x, fx2, y + 1, cw, 20);
            txt(x, ax, fx2 + 5, cy + 0.5, { size: 9.5, weight: 700, color: C.t3 });
            txt(x, v[i], fx2 + cw - 5, cy + 0.5, { size: 10.5, mono: true, align: 'right' });
          });
        } else if (k === 'num') {
          field(x, fx, y + 1, fw * 0.5, 20); txt(x, v, fx + fw * 0.5 - 6, cy + 0.5, { size: 11, mono: true, align: 'right' });
        } else if (k === 'drop') {
          field(x, fx, y + 1, fw, 20); txt(x, v, fx + 8, cy + 0.5, { size: 11.5, max: fw - 28 }); icon(x, 'updown', fx + fw - 10, cy, 10, C.t2);
        } else if (k === 'check') {
          checkbox(x, fx, cy, v);
        } else if (k === 'checks3') {
          ['X', 'Y', 'Z'].forEach(function (ax, i) { checkbox(x, fx + i * 42, cy, v[i]); txt(x, ax, fx + i * 42 + 19, cy + 0.5, { size: 11, color: C.t2 }); });
        } else if (k === 'slider') {
          var sw = fw - 52;
          fillRR(x, fx, cy - 2, sw, 4, 2, C.field2);
          fillRR(x, fx, cy - 2, Math.max(4, sw * v), 4, 2, C.blue);
          circle(x, fx + sw * v, cy, 6.5, '#d9d9de');
          field(x, fx + sw + 8, y + 1, 44, 20); txt(x, row[3], fx + fw - 6, cy + 0.5, { size: 11, mono: true, align: 'right' });
        } else if (k === 'swatch') {
          fillRR(x, fx, y + 1, fw - 28, 20, 4.5, v); strokeRR(x, fx + 0.5, y + 1.5, fw - 29, 19, 4, 'rgba(255,255,255,0.15)');
          icon(x, 'dropper', fx + fw - 10, cy, 12, C.t2);
        } else if (k === 'obj') {
          field(x, fx, y + 1, fw, 20); icon(x, 'doc', fx + 11, cy, 11, C.t2);
          txt(x, v, fx + 22, cy + 0.5, { size: 11.5, max: fw - 44 }); icon(x, 'target', fx + fw - 11, cy, 11, C.t2);
        }
        y += 24;
      });
      y += 6; hline(x, X, X + W, y, C.line2); y += 1;
    }
    if (y + 40 < Y + H) {
      fillRR(x, X + W / 2 - 70, y + 14, 140, 24, 6, 'rgba(255,255,255,0.08)');
      txt(x, 'Add Component', X + W / 2, y + 26.5, { size: 12, weight: 500, align: 'center' });
    }
    x.restore();
  }

  // ---------------------------------------------------------------------------------------------
  // editor: a 3D-scene editor window (hierarchy, viewport, inspector, timeline)
  // ---------------------------------------------------------------------------------------------
  var TREE = [
    [0, 1, 'Living Room', 'layers'], [1, 1, 'Environment', 'folder'], [2, 0, 'Sky Light', 'sun'], [2, 0, 'Reflection Probe', 'sphere'],
    [2, 0, 'Post Process Volume', 'cube'], [1, 1, 'Furniture', 'folder'], [2, 1, 'Lamp_v3', 'cube', 'sel'], [3, 0, 'Base', 'mesh'],
    [3, 0, 'Stem', 'mesh'], [3, 0, 'Shade', 'mesh'], [3, 0, 'Bulb (Point Light)', 'sun'], [2, 0, 'Armchair', 'cube'], [2, 0, 'Side Table', 'cube'],
    [2, 0, 'Bookshelf', 'cube'], [2, 0, 'Rug', 'cube'], [2, 0, 'Floor Lamp (old)', 'cube', 'dim'], [1, 2, 'Cameras', 'folder'],
    [1, 2, 'Audio Sources', 'folder'], [1, 2, 'UI Canvas', 'folder'], [1, 0, 'Navigation Mesh', 'grid'], [1, 0, 'Occlusion Area', 'cube'],
    [1, 0, 'Global Volume', 'cube'], [1, 2, 'Prefabs (unused)', 'folder'], [1, 0, 'Lightmap Settings', 'sun'], [1, 2, 'Archive', 'folder']
  ];
  function treeList(x, X, Y, W, H, rows, o) {
    o = o || {};
    x.save(); x.beginPath(); x.rect(X, Y, W, H); x.clip();
    var y = Y;
    rows.forEach(function (r) {
      if (y > Y + H) return;
      var ind = X + 12 + r[0] * 14, cy = y + 11;
      if (r[4] === 'sel') fillRR(x, X + 6, y + 1, W - 12, 20, 5, C.blueSolid);
      if (r[1]) disclose(x, ind + 3, cy, r[1] === 1, r[4] === 'sel' ? '#fff' : C.t3);
      var col = r[4] === 'sel' ? '#fff' : r[4] === 'dim' ? C.t3 : C.t1;
      icon(x, r[3], ind + 18, cy, 12, r[4] === 'sel' ? '#fff' : r[3] === 'folder' ? C.blue : C.t2);
      txt(x, r[2], ind + 30, cy + 0.5, { size: 12, color: col, max: W - (ind - X) - 40 });
      if (r[4] === 'sel') { icon(x, 'eye', X + W - 30, cy, 11, '#fff'); icon(x, 'lock', X + W - 14, cy, 10, 'rgba(255,255,255,0.6)'); }
      y += o.rowH || 22;
    });
    x.restore();
  }
  function lookCam(pos, tgt, f, cx, cy) {
    var fx = tgt[0] - pos[0], fy = tgt[1] - pos[1], fz = tgt[2] - pos[2], fl = Math.hypot(fx, fy, fz);
    fx /= fl; fy /= fl; fz /= fl;
    var rx = fy * 0 - fz * 1, ry = fz * 0 - fx * 0, rz = fx * 1 - fy * 0, rl = Math.hypot(rx, ry, rz); // f × up
    rx /= rl; ry /= rl; rz /= rl;
    var ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;
    return { p: pos, f: [fx, fy, fz], r: [rx, ry, rz], u: [ux, uy, uz], fl: f, cx: cx, cy: cy };
  }
  function project(P, c) {
    var dx = P[0] - c.p[0], dy = P[1] - c.p[1], dz = P[2] - c.p[2];
    var z = dx * c.f[0] + dy * c.f[1] + dz * c.f[2];
    var x = dx * c.r[0] + dy * c.r[1] + dz * c.r[2];
    var y = dx * c.u[0] + dy * c.u[1] + dz * c.u[2];
    return [c.cx + c.fl * x / z, c.cy - c.fl * y / z, z];
  }
  function viewport(x, X, Y, W, H) {
    x.save(); x.beginPath(); x.rect(X, Y, W, H); x.clip();
    x.fillStyle = C.view; x.fillRect(X, Y, W, H);
    var cam = lookCam([-1.15, 1.25, 0.25], [0.3, 0.36, 2.6], W * 1.05, X + W * 0.5, Y + H * 0.54);
    function L(a, b, col, lw) {
      var p = project(a, cam), q = project(b, cam);
      if (p[2] < 0.05 || q[2] < 0.05) return;
      x.beginPath(); x.moveTo(p[0], p[1]); x.lineTo(q[0], q[1]); x.strokeStyle = col; x.lineWidth = lw || 1; x.stroke();
    }
    // floor grid
    for (var i = -12; i <= 12; i++) {
      var major = i % 4 === 0;
      for (var s = 0; s < 12; s++) {
        var z0 = 0.4 + s * 1.2, z1 = z0 + 1.2, fade = Math.max(0, 1 - s / 11);
        L([i * 0.5, 0, z0], [i * 0.5, 0, z1], 'rgba(255,255,255,' + ((major ? 0.12 : 0.055) * fade).toFixed(3) + ')');
      }
    }
    for (var zz = 0; zz <= 28; zz++) {
      var zv = 0.4 + zz * 0.5, f2 = Math.max(0, 1 - zz / 26);
      L([-6, 0, zv], [6, 0, zv], 'rgba(255,255,255,' + ((zz % 4 === 0 ? 0.12 : 0.055) * f2).toFixed(3) + ')');
    }
    // other furniture as quiet wire boxes
    function box(cx, cz, w, h, d, col) {
      var a = [[cx - w / 2, 0, cz - d / 2], [cx + w / 2, 0, cz - d / 2], [cx + w / 2, 0, cz + d / 2], [cx - w / 2, 0, cz + d / 2]];
      var b = a.map(function (p) { return [p[0], h, p[2]]; });
      for (var k = 0; k < 4; k++) { L(a[k], a[(k + 1) % 4], col); L(b[k], b[(k + 1) % 4], col); L(a[k], b[k], col); }
    }
    box(-1.5, 3.4, 0.9, 0.8, 0.85, 'rgba(255,255,255,0.22)');
    box(1.9, 3.6, 0.5, 0.55, 0.5, 'rgba(255,255,255,0.22)');
    box(-0.2, 5.6, 1.6, 1.9, 0.4, 'rgba(255,255,255,0.14)');
    // the lamp: shaded silhouette in clay tones
    var lx = 0.25, lz = 2.6;
    function ring(y, r, n) { var out = []; for (var k = 0; k < n; k++) { var a = k / n * 2 * PI; out.push(project([lx + Math.cos(a) * r, y, lz + Math.sin(a) * r], cam)); } return out; }
    function poly(pts, col) { x.beginPath(); pts.forEach(function (p, k) { if (k) x.lineTo(p[0], p[1]); else x.moveTo(p[0], p[1]); }); x.closePath(); x.fillStyle = col; x.fill(); }
    function band(r0, r1, colA, colB) { // side of a frustum: hull from two rings
      var n = r0.length, pts = [];
      for (var k = 0; k < n; k++) pts.push(r0[k]);
      var all = r0.concat(r1);
      var minI = 0, maxI = 0;
      all.forEach(function (p, k) { if (p[0] < all[minI][0]) minI = k; if (p[0] > all[maxI][0]) maxI = k; });
      var g = x.createLinearGradient(all[minI][0], 0, all[maxI][0], 0); g.addColorStop(0, colA); g.addColorStop(1, colB);
      // convex hull (gift wrap)
      var hull = convexHull(all.map(function (p) { return [p[0], p[1]]; }));
      poly(hull, g);
    }
    var b0 = ring(0, 0.16, 40), b1 = ring(0.035, 0.16, 40);
    band(b0, b1, '#8c8781', '#5d5a56'); poly(b1, '#b6b1aa');
    var s0 = ring(0.035, 0.014, 16), s1 = ring(0.62, 0.014, 16);
    band(s0, s1, '#a7a29b', '#6a6661');
    var h0 = ring(0.5, 0.27, 48), h1 = ring(0.8, 0.15, 48);
    band(h0, h1, '#e6e1d9', '#a29d96');
    poly(h1, '#3a3836');
    // selection box (blue)
    var bx = [lx - 0.29, lx + 0.29], by = [0, 0.82], bz = [lz - 0.29, lz + 0.29], sc = 'rgba(124,196,255,0.85)';
    [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(function (c, k, arr) {
      var n2 = arr[(k + 1) % 4];
      L([bx[c[0]], by[0], bz[c[1]]], [bx[n2[0]], by[0], bz[n2[1]]], sc);
      L([bx[c[0]], by[1], bz[c[1]]], [bx[n2[0]], by[1], bz[n2[1]]], sc);
      L([bx[c[0]], by[0], bz[c[1]]], [bx[c[0]], by[1], bz[c[1]]], sc);
    });
    // transform gizmo
    var o = [lx, 0.42, lz];
    var axes = [[[lx + 0.45, 0.42, lz], C.clay, 'X'], [[lx, 0.98, lz], C.white, 'Y'], [[lx, 0.42, lz - 0.45], C.blue, 'Z']];
    axes.forEach(function (a) {
      L(o, a[0], a[1], 2.2);
      var p = project(a[0], cam), q = project(o, cam), ang = Math.atan2(p[1] - q[1], p[0] - q[0]);
      x.save(); x.translate(p[0], p[1]); x.rotate(ang); x.beginPath(); x.moveTo(8, 0); x.lineTo(-4, -5); x.lineTo(-4, 5); x.closePath(); x.fillStyle = a[1]; x.fill(); x.restore();
      txt(x, a[2], p[0] + 10, p[1] - 8, { size: 11, weight: 700, color: a[1] });
    });
    var oc = project(o, cam); fillRR(x, oc[0] - 4, oc[1] - 4, 8, 8, 1.5, '#fff');
    // overlays
    var px = X + 12;
    px += pill(x, px, Y + 22, 'Perspective', { chev: true }) + 6;
    px += pill(x, px, Y + 22, 'Lit', { icon: 'sun', chev: true }) + 6;
    px += pill(x, px, Y + 22, 'Gizmos', { chev: true }) + 6;
    px += pill(x, px, Y + 22, '2D') + 6;
    px += pill(x, px, Y + 22, 'Snap 0.25', { icon: 'magnet', on: true, chev: true }) + 6;
    // orientation widget
    var ox = X + W - 44, oy = Y + 50;
    circle(x, ox, oy, 26, 'rgba(255,255,255,0.05)');
    [[18, 6, C.clay, 'X'], [0, -20, C.white, 'Y'], [-12, 12, C.blue, 'Z']].forEach(function (a) {
      x.beginPath(); x.moveTo(ox, oy); x.lineTo(ox + a[0], oy + a[1]); x.strokeStyle = a[2]; x.lineWidth = 1.6; x.stroke();
      circle(x, ox + a[0], oy + a[1], 6.5, a[2]); txt(x, a[3], ox + a[0], oy + a[1] + 0.5, { size: 8.5, weight: 800, color: '#141416', align: 'center' });
    });
    txt(x, '1,248,302 tris   ·   412 draw calls   ·   59.8 fps   ·   38.2 ms GPU', X + 12, Y + H - 14, { size: 10.5, mono: true, color: C.t3 });
    x.restore();
  }
  function convexHull(pts) {
    pts = pts.slice().sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    function cross(o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); }
    var lo = [], up = [], i;
    for (i = 0; i < pts.length; i++) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], pts[i]) <= 0) lo.pop(); lo.push(pts[i]); }
    for (i = pts.length - 1; i >= 0; i--) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], pts[i]) <= 0) up.pop(); up.push(pts[i]); }
    up.pop(); lo.pop(); return lo.concat(up);
  }
  function timeline(x, X, Y, W, H) {
    x.save(); x.beginPath(); x.rect(X, Y, W, H); x.clip();
    x.fillStyle = C.side; x.fillRect(X, Y, W, H);
    hline(x, X, X + W, Y, 'rgba(0,0,0,0.5)');
    var tx = X + 10;
    ['Timeline', 'Console', 'Assets', 'Profiler', 'Animator'].forEach(function (t, i) {
      x.font = '500 11.5px ' + FONT; var w = x.measureText(t).width + 20;
      if (i === 0) fillRR(x, tx, Y + 6, w, 22, 6, 'rgba(255,255,255,0.1)');
      txt(x, t, tx + 10, Y + 17.5, { size: 11.5, weight: 500, color: i === 0 ? C.t1 : C.t2 }); tx += w + 4;
    });
    icon(x, 'play', X + W - 112, Y + 17, 11, C.t1); icon(x, 'step', X + W - 90, Y + 17, 11, C.t2);
    txt(x, '00:02:14', X + W - 12, Y + 17.5, { size: 11, mono: true, color: C.t2, align: 'right' });
    var top = Y + 34, lab = 170, tw = W - lab;
    hline(x, X, X + W, top, C.line);
    // ruler
    for (var s = 0; s <= 40; s++) {
      var rx = X + lab + 12 + s * (tw - 24) / 40;
      x.fillStyle = s % 5 === 0 ? C.t3 : C.t4; x.fillRect(rx, top + (s % 5 === 0 ? 10 : 13), 1, s % 5 === 0 ? 10 : 6);
      if (s % 5 === 0) txt(x, (s / 5) + 's', rx + 5, top + 9, { size: 9.5, mono: true, color: C.t3 });
    }
    var tracks = ['Lamp_v3 · Position', 'Lamp_v3 · Rotation', 'Shade · Emission', 'Bulb · Intensity', 'Bulb · Temperature', 'Camera · Field of View', 'Audio · lamp_click_02'];
    var r = rng(7);
    tracks.forEach(function (t, i) {
      var ty = top + 22 + i * 22;
      if (i % 2 === 0) { x.fillStyle = 'rgba(255,255,255,0.025)'; x.fillRect(X, ty, W, 22); }
      icon(x, i < 2 ? 'move' : i < 5 ? 'sun' : i < 6 ? 'camera' : 'speaker', X + 16, ty + 11, 11, C.t2);
      txt(x, t, X + 30, ty + 11.5, { size: 11, color: C.t1, max: lab - 36 });
      var k = 3 + Math.floor(r() * 5), last = 0;
      for (var j = 0; j < k; j++) {
        last = Math.min(0.96, last + 0.08 + r() * 0.2);
        var kx = X + lab + 12 + last * (tw - 24);
        x.save(); x.translate(kx, ty + 11); x.rotate(PI / 4); x.fillStyle = i === 2 ? C.blue : '#cfcfd4'; x.fillRect(-3.5, -3.5, 7, 7); x.restore();
      }
    });
    vline(x, X + lab, top, Y + H, C.line2);
    var ph = X + lab + 12 + 0.28 * (tw - 24);
    vline(x, ph, top, Y + H, C.blue);
    x.beginPath(); x.moveTo(ph - 5, top); x.lineTo(ph + 6, top); x.lineTo(ph + 0.5, top + 7); x.closePath(); x.fillStyle = C.blue; x.fill();
    x.restore();
  }
  function paintEditor(x, W, H, o) {
    var R = 14, tb = chrome(x, W, H, { traffic: o.traffic });
    // toolbar
    icon(x, 'sidebar', 100, tb / 2, 15, C.t2);
    txt(x, o.title || 'Living Room', 126, tb / 2 - 7, { size: 13, weight: 700 });
    txt(x, 'Edited · main', 126, tb / 2 + 9, { size: 11, color: C.t3 });
    var px = 250;
    px += seg(x, px, tb / 2, ['move', 'rotate', 'scale', 'grid'], 0) + 10;
    px += pill(x, px, tb / 2, 'Pivot', { chev: true }) + 6;
    px += pill(x, px, tb / 2, 'Local', { chev: true }) + 6;
    px += pill(x, px, tb / 2, 'Snap', { icon: 'magnet', chev: true }) + 14;
    seg(x, W / 2 + 60, tb / 2, ['play', 'pause', 'step'], -1, { w: 32 });
    // scheme / status capsule
    var cx0 = W / 2 + 180, cw = W - cx0 - 140;
    fillRR(x, cx0, tb / 2 - 13, cw, 26, 7, 'rgba(255,255,255,0.07)');
    icon(x, 'hammer', cx0 + 16, tb / 2, 12, C.t2);
    txt(x, 'Studio  ›  Vision Simulator', cx0 + 30, tb / 2 + 0.5, { size: 11.5, weight: 500, max: cw * 0.5 });
    txt(x, 'Indexing  63%', cx0 + cw - 12, tb / 2 - 3, { size: 10.5, color: C.t2, align: 'right' });
    fillRR(x, cx0 + cw - 92, tb / 2 + 6, 80, 3, 1.5, 'rgba(255,255,255,0.12)'); fillRR(x, cx0 + cw - 92, tb / 2 + 6, 50, 3, 1.5, C.blue);
    icon(x, 'warn', W - 118, tb / 2, 13, C.t2); txt(x, '14', W - 106, tb / 2 + 0.5, { size: 11, color: C.t2 });
    icon(x, 'search', W - 80, tb / 2, 14, C.t2); icon(x, 'plus', W - 54, tb / 2, 13, C.t2); icon(x, 'sidebarR', W - 26, tb / 2, 15, C.t2);
    var sb = Math.round(W * 0.18), ib = Math.round(W * 0.25), st = 24, tl = Math.round(H * 0.25);
    // left sidebar
    x.fillStyle = C.side; x.fillRect(0, tb, sb, H - tb - st);
    var tix = 16;
    ['layers', 'folder', 'search', 'warn', 'branch', 'clock'].forEach(function (ic, i) { icon(x, ic, tix + i * 30 + 8, tb + 16, 13, i === 0 ? C.blue : C.t2); });
    hline(x, 0, sb, tb + 32, C.line);
    treeList(x, 0, tb + 40, sb, H - tb - st - 80, TREE);
    field(x, 10, H - st - 34, sb - 20, 22); icon(x, 'search', 22, H - st - 23, 11, C.t3); txt(x, 'Filter', 34, H - st - 22.5, { size: 11.5, color: C.t3 });
    vline(x, sb, tb, H - st, 'rgba(0,0,0,0.5)');
    // inspector column
    x.fillStyle = C.side; x.fillRect(W - ib, tb, ib, H - tb - st);
    vline(x, W - ib - 1, tb, H - st, 'rgba(0,0,0,0.5)');
    var iy = tb;
    ['doc', 'clock', 'question', 'cube', 'sun'].forEach(function (ic, i) { icon(x, ic, W - ib + 22 + i * 30, iy + 16, 13, i === 3 ? C.blue : C.t2); });
    hline(x, W - ib, W, iy + 32, C.line);
    inspectorBody(x, W - ib, iy + 33, ib, H - iy - 33 - st);
    // viewport + timeline
    viewport(x, sb + 1, tb, W - sb - ib - 2, H - tb - st - tl);
    timeline(x, sb + 1, H - st - tl, W - sb - ib - 2, tl);
    // status bar
    x.fillStyle = C.bar; x.fillRect(0, H - st, W, st); hline(x, 0, W, H - st, 'rgba(0,0,0,0.5)');
    circle(x, 14, H - st / 2, 3.5, C.blue);
    txt(x, 'Lamp_v3 selected  ·  4 children  ·  3 components modified', 24, H - st / 2 + 0.5, { size: 11, color: C.t2 });
    txt(x, 'Grid 0.25 m   Units: Meters   Build 2026.11.4 (8114)', W - 14, H - st / 2 + 0.5, { size: 11, color: C.t3, align: 'right' });
    endChrome(x, W, H, R);
  }
  function paintInspector(x, W, H, o) {
    var tb = chrome(x, W, H, { toolbar: 40, traffic: o.traffic, bg: C.side });
    txt(x, o.title || 'Inspector', W / 2 + 30, 20.5, { size: 12.5, weight: 700, align: 'center' });
    icon(x, 'ellipsis', W - 20, 20, 13, C.t2);
    var iy = tb;
    ['doc', 'clock', 'question', 'cube', 'sun'].forEach(function (ic, i) { icon(x, ic, 22 + i * 30, iy + 16, 13, i === 3 ? C.blue : C.t2); });
    hline(x, 0, W, iy + 32, C.line);
    inspectorBody(x, 0, iy + 33, W, H - iy - 33);
    endChrome(x, W, H, 14);
  }

  // ---------------------------------------------------------------------------------------------
  // code editor
  // ---------------------------------------------------------------------------------------------
  var CODE = [
    'import RealityKit',
    'import SwiftUI',
    '',
    '/// Builds the lamp from the parameters in the inspector.',
    'struct LampBuilder {',
    '    var baseRadius: Float = 0.085',
    '    var stemHeight: Float = 0.42',
    '    var shadeTop: Float = 0.11',
    '    var shadeBottom: Float = 0.19',
    '    var warmth: Int = 2700',
    '',
    '    func build(in scene: Scene) async throws -> Entity {',
    '        let root = Entity()',
    '        let base = try await makeBase(radius: baseRadius)',
    '        base.position = [0, 0.012, 0]',
    '        root.addChild(base)',
    '',
    '        let stem = ModelEntity(mesh: .generateCylinder(height: stemHeight, radius: 0.006))',
    '        stem.position.y = stemHeight / 2 + 0.024',
    '        stem.model?.materials = [SimpleMaterial(color: .init(white: 0.92, alpha: 1), roughness: 0.8, isMetallic: false)]',
    '        root.addChild(stem)',
    '',
    '        let shade = try buildShade(from: shadeBottom, to: shadeTop)',
    '        shade.position.y = stemHeight + 0.06',
    '        shade.components.set(OpacityComponent(opacity: 0.94))',
    '        root.addChild(shade)',
    '',
    '        var light = PointLightComponent(color: .init(kelvin: warmth), intensity: 1200)',
    '        light.attenuationRadius = 4.5',
    '        let bulb = Entity()',
    '        bulb.components.set(light)',
    '        shade.addChild(bulb)',
    '',
    '        // TODO: anchor to the side table, not the floor',
    '        let anchor = AnchorEntity(.plane(.horizontal, classification: .table, minimumBounds: [0.3, 0.3]))',
    '        anchor.addChild(root)',
    '        scene.addAnchor(anchor)',
    '        return root',
    '    }',
    '}'
  ];
  var KW = { 'import': 1, 'struct': 1, 'var': 1, 'let': 1, 'func': 1, 'async': 1, 'throws': 1, 'try': 1, 'await': 1, 'return': 1, 'in': 1, 'self': 1, 'class': 1, 'if': 1, 'else': 1, 'guard': 1, 'true': 1, 'false': 1, 'nil': 1 };
  function codeLine(x, s, X, Y, cw) {
    var re = /(\/\/.*$)|("(?:[^"\\]|\\.)*")|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*)|(\s+)|(.)/g, m, col = 0;
    while ((m = re.exec(s))) {
      var t = m[0], c = '#cfcfd4', w = 400;
      if (m[1]) c = C.t3;
      else if (m[2]) c = '#d9c7b0';
      else if (m[3]) c = '#a9d8ff';
      else if (m[4]) {
        if (KW[t]) { c = C.blue; w = 600; }
        else if (/^[A-Z]/.test(t)) c = C.clay;
        else if (s.charAt(m.index + t.length) === '(') c = C.white;
        else if (s.charAt(m.index - 1) === '.') c = '#b7b7bd';
      }
      if (!m[5]) txt(x, t, X + col * cw, Y, { size: 12.5, mono: true, color: c, weight: w });
      col += t.length;
    }
  }
  function paintCode(x, W, H, o) {
    var tb = chrome(x, W, H, { traffic: o.traffic });
    icon(x, 'sidebar', 100, tb / 2, 15, C.t2);
    txt(x, 'Studio', 126, tb / 2 - 7, { size: 13, weight: 700 }); txt(x, 'main', 126, tb / 2 + 9, { size: 11, color: C.t3 });
    seg(x, 200, tb / 2, ['play', 'stop'], -1, { w: 32 });
    var cx0 = 290, cw0 = W - cx0 - 120;
    fillRR(x, cx0, tb / 2 - 13, cw0, 26, 7, 'rgba(255,255,255,0.07)');
    txt(x, 'Build Failed  |  2 errors, 14 warnings', cx0 + cw0 / 2, tb / 2 + 0.5, { size: 11.5, weight: 500, color: C.t2, align: 'center' });
    icon(x, 'warn', W - 88, tb / 2, 13, C.t2); icon(x, 'plus', W - 58, tb / 2, 13, C.t2); icon(x, 'sidebarR', W - 26, tb / 2, 15, C.t2);
    // tabs
    var ty = tb, th = 30;
    x.fillStyle = '#19191b'; x.fillRect(0, ty, W, th);
    var tabs = ['LampBuilder.swift', 'SceneGraph.swift', 'Materials.swift', 'Inspector+Bindings.swift', 'AnchorRules.swift'], tx = 0;
    tabs.forEach(function (t, i) {
      x.font = '500 11.5px ' + FONT; var w = x.measureText(t).width + 54;
      if (i === 0) { x.fillStyle = C.win; x.fillRect(tx, ty, w, th); }
      icon(x, 'doc', tx + 16, ty + th / 2, 11, i === 0 ? C.blue : C.t3);
      txt(x, t, tx + 28, ty + th / 2 + 0.5, { size: 11.5, weight: 500, color: i === 0 ? C.t1 : C.t2 });
      if (i === 0) icon(x, 'xmark', tx + w - 14, ty + th / 2, 9, C.t2);
      vline(x, tx + w, ty, ty + th, 'rgba(0,0,0,0.5)'); tx += w + 1;
    });
    hline(x, 0, W, ty + th, 'rgba(0,0,0,0.5)');
    // jump bar
    var jy = ty + th + 1;
    var crumbs = ['Studio', 'Sources', 'Builders', 'LampBuilder.swift', 'build(in:)'], jx = 14;
    crumbs.forEach(function (c, i) {
      jx += txt(x, c, jx, jy + 12, { size: 11, color: i === crumbs.length - 1 ? C.t1 : C.t2 }) + 6;
      if (i < crumbs.length - 1) { icon(x, 'chevR', jx + 3, jy + 12, 8, C.t3); jx += 14; }
    });
    hline(x, 0, W, jy + 24, C.line);
    // body
    var by = jy + 25, gw = 50, mm = 84, lh = 19, cw = 7.52;
    x.font = '400 12.5px ' + MONO; cw = x.measureText('M').width;
    var bodyH = H - by - 24;
    x.save(); x.beginPath(); x.rect(0, by, W, bodyH); x.clip();
    x.fillStyle = '#1a1a1c'; x.fillRect(0, by, gw, bodyH);
    var cur = 19, issue = 19;
    for (var i = 0; i < CODE.length; i++) {
      var yy = by + 10 + i * lh;
      if (yy > by + bodyH) break;
      if (i === cur) { x.fillStyle = 'rgba(255,255,255,0.045)'; x.fillRect(gw, yy - 2, W - gw - mm, lh); }
      txt(x, String(i + 1), gw - 10, yy + lh / 2 - 1, { size: 11, mono: true, color: i === cur ? C.t1 : C.t4, align: 'right' });
      x.save(); x.beginPath(); x.rect(gw, yy - 2, W - gw - mm - 8, lh); x.clip(); codeLine(x, CODE[i], gw + 14, yy + lh / 2 - 1, cw); x.restore();
      if (i === issue) {
        var msg = "Extra argument 'isMetallic' in call";
        x.font = '500 11px ' + FONT; var mw = x.measureText(msg).width + 34;
        var mx = W - mm - mw - 10;
        fillRR(x, mx, yy, mw, lh - 2, 4, '#3b2f2a');
        fillRR(x, mx, yy, 22, lh - 2, 4, '#7a4f3a');
        icon(x, 'xmark', mx + 11, yy + lh / 2 - 1, 8, '#fff');
        txt(x, msg, mx + 28, yy + lh / 2 - 0.5, { size: 11, weight: 500, color: C.clay });
      }
    }
    // minimap
    x.fillStyle = '#1b1b1d'; x.fillRect(W - mm, by, mm, bodyH); vline(x, W - mm, by, by + bodyH, C.line);
    fillRR(x, W - mm + 2, by + 4, mm - 4, 120, 3, 'rgba(255,255,255,0.06)');
    for (var k = 0; k < 90; k++) {
      var line = CODE[k % CODE.length], ind = line.search(/\S/);
      if (ind < 0) continue;
      x.fillStyle = k % CODE.length === issue ? 'rgba(235,160,120,0.55)' : 'rgba(255,255,255,0.18)';
      x.fillRect(W - mm + 8 + ind * 0.9, by + 6 + k * 3.2, Math.min(mm - 16 - ind, line.trim().length * 0.9), 1.8);
    }
    x.restore();
    // status bar
    x.fillStyle = C.bar; x.fillRect(0, H - 24, W, 24); hline(x, 0, W, H - 24, 'rgba(0,0,0,0.5)');
    icon(x, 'branch', 16, H - 12, 11, C.t2); txt(x, 'main', 28, H - 11.5, { size: 11, color: C.t2 });
    txt(x, 'Ln 20, Col 118    Spaces: 4    UTF-8    LF    Swift', W - 14, H - 11.5, { size: 11, color: C.t3, align: 'right' });
    endChrome(x, W, H, 14);
  }

  // ---------------------------------------------------------------------------------------------
  // files (column view)
  // ---------------------------------------------------------------------------------------------
  function paintFiles(x, W, H, o) {
    var tb = chrome(x, W, H, { traffic: o.traffic, bg: C.win });
    var sb = 190;
    x.fillStyle = C.side; x.fillRect(0, tb, sb, H - tb); vline(x, sb, tb, H, 'rgba(0,0,0,0.45)');
    icon(x, 'chevL', sb + 22, tb / 2, 13, C.t2); icon(x, 'chevR', sb + 46, tb / 2, 13, C.t4);
    txt(x, o.title || 'Exports', sb + 66, tb / 2 + 0.5, { size: 13.5, weight: 700 });
    seg(x, W - 420, tb / 2, ['grid', 'list', 'columns', 'desktop'], 2, { w: 30 });
    icon(x, 'apps', W - 284, tb / 2, 13, C.t2); icon(x, 'share', W - 252, tb / 2, 14, C.t2); icon(x, 'ellipsis', W - 222, tb / 2, 14, C.t2);
    field(x, W - 196, tb / 2 - 12, 180, 24); icon(x, 'search', W - 182, tb / 2, 12, C.t3); txt(x, 'Search', W - 168, tb / 2 + 0.5, { size: 12, color: C.t3 });
    // sidebar
    var y = tb + 14;
    function head(t) { txt(x, t, 16, y + 8, { size: 10.5, weight: 700, color: C.t3 }); y += 22; }
    function item(t, ic, sel) {
      if (sel) fillRR(x, 8, y, sb - 16, 22, 5, 'rgba(255,255,255,0.09)');
      icon(x, ic, 26, y + 11, 13, C.blue); txt(x, t, 42, y + 11.5, { size: 12.5 }); y += 24;
    }
    head('Favorites'); item('Recents', 'clock'); item('Applications', 'apps'); item('Desktop', 'desktop'); item('Documents', 'doc', true); item('Downloads', 'download');
    y += 6; head('Cloud'); item('Cloud Drive', 'cloud'); item('Shared', 'folder');
    y += 6; head('Locations'); item('Studio HD', 'disk'); item('Network', 'globe');
    y += 6; head('Tags');
    ['Final', 'Needs review', 'Client', 'Old'].forEach(function (t, i) { circle(x, 26, y + 11, 5, ['#7cc4ff', '#ebe7e1', '#a1a1a6', '#5a5a5e'][i]); txt(x, t, 42, y + 11.5, { size: 12.5 }); y += 24; });
    // columns
    var cols = [
      [['Lamp Study', 1, 'sel'], ['Living Room', 1], ['IF Deck', 1], ['Moodboards', 1], ['Archive', 1], ['Client — Hotel', 1], ['Tutorials', 1], ['Untitled Folder', 1], ['Untitled Folder 2', 1]],
      [['Assets', 1], ['Exports', 1, 'sel'], ['Materials', 1], ['References', 1], ['Scenes', 1], ['Scripts', 1], ['Textures', 1], ['Build', 1], ['DerivedData', 1], ['README.md', 0], ['Lamp Study.studioproj', 0]],
      [['Lamp_v1.usdz', 0], ['Lamp_v2.usdz', 0], ['Lamp_v2_fixed.usdz', 0], ['Lamp_v3.usdz', 0], ['Lamp_v3_final.usdz', 0], ['Lamp_v3_final_FINAL.usdz', 0, 'sel'],
        ['Lamp_v3_final_FINAL (1).usdz', 0], ['Lamp_v3_final_FINAL_use this.usdz', 0], ['shade_linen_4k.png', 0], ['shade_linen_normal_4k.png', 0], ['shade_linen_rough_4k.png', 0],
        ['lamp_turntable.mov', 0], ['lamp_turntable_v2.mov', 0], ['notes from review.txt', 0], ['export_log_2026-11-04.txt', 0]]
    ];
    var cw = 196, cx = sb + 1;
    cols.forEach(function (col, ci) {
      var yy = tb + 6;
      col.forEach(function (it) {
        if (yy > H - 40) return;
        if (it[2]) fillRR(x, cx + 5, yy, cw - 10, 21, 5, ci === 2 ? C.blueSolid : 'rgba(255,255,255,0.11)');
        icon(x, it[1] ? 'folderFill' : 'doc', cx + 20, yy + 10.5, 13, it[1] ? (it[2] && ci === 2 ? '#fff' : '#6aa7d8') : (it[2] ? '#fff' : C.t2));
        txt(x, it[0], cx + 34, yy + 11, { size: 12, color: C.t1, max: cw - 60 });
        if (it[1]) icon(x, 'chevR', cx + cw - 16, yy + 10.5, 8, it[2] ? C.t1 : C.t3);
        yy += 22;
      });
      vline(x, cx + cw, tb, H - 24, C.line); cx += cw + 1;
    });
    // preview
    var pxs = cx + 1, pw = W - pxs;
    var icx = pxs + pw / 2, icy = tb + 110;
    x.save(); x.translate(icx, icy);
    x.beginPath(); x.moveTo(0, -52); x.lineTo(46, -26); x.lineTo(46, 26); x.lineTo(0, 52); x.lineTo(-46, 26); x.lineTo(-46, -26); x.closePath();
    x.fillStyle = '#2f2f33'; x.fill();
    x.beginPath(); x.moveTo(0, -52); x.lineTo(46, -26); x.lineTo(0, 0); x.lineTo(-46, -26); x.closePath(); x.fillStyle = '#4a4a4f'; x.fill();
    x.beginPath(); x.moveTo(0, 0); x.lineTo(46, -26); x.lineTo(46, 26); x.lineTo(0, 52); x.closePath(); x.fillStyle = '#3a3a3e'; x.fill();
    x.restore();
    txt(x, 'Lamp_v3_final_FINAL.usdz', icx, icy + 78, { size: 13, weight: 600, align: 'center', max: pw - 20 });
    txt(x, 'USDZ 3D model · 48.2 MB', icx, icy + 97, { size: 11.5, color: C.t2, align: 'center' });
    var iy = icy + 128;
    txt(x, 'Information', pxs + 16, iy, { size: 12, weight: 700 }); txt(x, 'Show Less', pxs + pw - 14, iy, { size: 11.5, color: C.blue, align: 'right' });
    iy += 12; hline(x, pxs + 16, pxs + pw - 14, iy, C.line); iy += 14;
    [['Created', 'Nov 4, 2026, 11:52 PM'], ['Modified', 'Nov 5, 2026, 2:07 AM'], ['Last opened', 'Today, 9:14 AM'], ['Dimensions', '0.36 × 0.82 × 0.36 m'],
      ['Polygons', '412,880'], ['Materials', '7'], ['Textures', '21 (4096 px)'], ['Where', 'Lamp Study › Exports']].forEach(function (r) {
      txt(x, r[0], pxs + 16, iy, { size: 11, color: C.t2 }); txt(x, r[1], pxs + pw - 14, iy, { size: 11, align: 'right', max: pw - 112 }); iy += 21;
    });
    // path + status
    hline(x, sb, W, H - 24, C.line);
    x.fillStyle = C.win; x.fillRect(sb + 1, H - 23, W - sb, 23);
    txt(x, 'Studio HD  ›  Users  ›  you  ›  Documents  ›  Lamp Study  ›  Exports  ›  Lamp_v3_final_FINAL.usdz', sb + 14, H - 11.5, { size: 11, color: C.t2, max: W - sb - 220 });
    txt(x, '15 items, 214.6 GB available', W - 14, H - 11.5, { size: 11, color: C.t3, align: 'right' });
    endChrome(x, W, H, 14);
  }

  // ---------------------------------------------------------------------------------------------
  // menus
  // ---------------------------------------------------------------------------------------------
  var MENUS = [
    { title: 'Object', items: [['New Object', '⌘N'], ['Duplicate', '⌘D'], ['Delete', '⌫'], '-', ['Group', '⌘G'], ['Ungroup', '⇧⌘G'], '-', ['Transform', '>', 1], ['Arrange', '>'], ['Snap', '>'], ['Constraints', '>'], '-', ['Convert to Mesh', ''], ['Apply Modifiers', '⌥⌘A'], ['Bake Lighting…', ''], '-', ['Properties…', '⌘I']] },
    { title: 'Transform', items: [['Move', '⌘M'], ['Rotate', '⌘R'], ['Scale', '⌘S'], '-', ['Reset Position', ''], ['Reset Rotation', ''], ['Reset Scale', ''], '-', ['Pivot', '>'], ['Align', '>', 1], ['Mirror', '>'], '-', ['Freeze Transforms', '⇧⌘F']] },
    { title: 'Align', items: [['Left Edges', ''], ['Centers (X)', ''], ['Right Edges', ''], '-', ['Top Edges', ''], ['Middles (Y)', ''], ['Bottom Edges', ''], '-', ['Distribute', '>', 1], ['To Selection', ''], ['To Grid', ''], ['To Surface Normal', '']] },
    { title: 'Distribute', items: [['Horizontally', ''], ['Vertically', ''], ['Along Depth (Z)', ''], '-', ['By Spacing…', ''], ['By Center', ''], ['Along Path', '>', 1], '-', ['Options…', '⌥⌘D']] },
    { title: 'Along Path', items: [['Linear', ''], ['Bezier', ''], ['Catmull-Rom', ''], '-', ['Spacing Mode', '>'], ['Spline Settings…', '']] }
  ];
  var MENU_W = 236, MENU_ROW = 22, MENU_SEP = 11, MENU_PAD = 5;
  function menuLayout(items) {
    var y = MENU_PAD, rows = [];
    items.forEach(function (it) { rows.push(y); y += it === '-' ? MENU_SEP : MENU_ROW; });
    return { rows: rows, h: y + MENU_PAD };
  }
  function paintMenuPanel(x, X, Y, menu, o) {
    o = o || {};
    var L = menuLayout(menu.items), W = MENU_W;
    if (o.shadow) { x.save(); x.shadowColor = 'rgba(0,0,0,0.55)'; x.shadowBlur = 24; x.shadowOffsetY = 10; fillRR(x, X, Y, W, L.h, 9, '#2a2a2d'); x.restore(); }
    fillRR(x, X, Y, W, L.h, 9, '#2a2a2d');
    strokeRR(x, X + 0.5, Y + 0.5, W - 1, L.h - 1, 8.5, 'rgba(255,255,255,0.16)', 1);
    menu.items.forEach(function (it, i) {
      var y = Y + L.rows[i];
      if (it === '-') { hline(x, X + 12, X + W - 12, y + MENU_SEP / 2, 'rgba(255,255,255,0.1)'); return; }
      var hi = it[2] === 1 && o.highlight !== false;
      if (hi) fillRR(x, X + 5, y, W - 10, MENU_ROW, 5, C.blueSolid);
      txt(x, it[0], X + 14, y + MENU_ROW / 2 + 0.5, { size: 13, color: hi ? '#fff' : C.t1 });
      if (it[1] === '>') icon(x, 'chevR', X + W - 18, y + MENU_ROW / 2, 9, hi ? '#fff' : C.t2);
      else if (it[1]) txt(x, it[1], X + W - 14, y + MENU_ROW / 2 + 0.5, { size: 12.5, color: hi ? '#fff' : C.t3, align: 'right' });
    });
    return L;
  }
  var MENUBAR = ['File', 'Edit', 'View', 'Insert', 'Object', 'Render', 'Window', 'Help'];
  function paintMenubar(x, X, Y, W, H, o) {
    o = o || {};
    x.fillStyle = o.bg || '#1b1b1d'; x.fillRect(X, Y, W, H);
    var mx = X + 16, objX = 0;
    circle(x, mx + 6, Y + H / 2, 6.5, C.t1); mx += 26;
    mx += txt(x, o.app || 'Studio', mx, Y + H / 2 + 0.5, { size: 13, weight: 700 }) + 20;
    MENUBAR.forEach(function (m) {
      x.font = '400 13px ' + FONT; var w = x.measureText(m).width;
      if (m === 'Object') { fillRR(x, mx - 9, Y + 3, w + 18, H - 6, 5, 'rgba(255,255,255,0.18)'); objX = mx - 9; }
      txt(x, m, mx, Y + H / 2 + 0.5, { size: 13 }); mx += w + 20;
    });
    if (o.status !== false) {
      var rx = X + W - 16;
      rx -= txt(x, o.clock || 'Fri Nov 6  9:41 AM', rx, Y + H / 2 + 0.5, { size: 13, align: 'right' }) + 18;
      icon(x, 'toggles', rx, Y + H / 2, 13, C.t1); rx -= 28;
      icon(x, 'search', rx, Y + H / 2, 13, C.t1); rx -= 30;
      icon(x, 'battery', rx, Y + H / 2, 15, C.t1); rx -= 28;
      icon(x, 'wifi', rx, Y + H / 2 + 1, 13, C.t1);
    }
    return objX;
  }
  // Cascade of nested menus drawn flat (used by the desktop screen).
  function paintCascade(x, X, Y, levels) {
    var px = X, py = Y;
    for (var l = 0; l < levels; l++) {
      var m = MENUS[l], L = paintMenuPanel(x, px, py, m, { shadow: true, highlight: l < levels - 1 });
      var hiI = -1; m.items.forEach(function (it, i) { if (it !== '-' && it[2] === 1) hiI = i; });
      if (hiI < 0) break;
      px += MENU_W - 4; py += L.rows[hiI] - MENU_PAD;
    }
  }

  // ---------------------------------------------------------------------------------------------
  // desktop (the laptop's screen): menubar, editor window, cascading menus, dock
  // ---------------------------------------------------------------------------------------------
  function paintDesktop(x, W, H, o) {
    x.fillStyle = '#0b0b0c'; x.fillRect(0, 0, W, H);
    // a quiet wallpaper: two large soft clay forms, very low contrast
    x.fillStyle = '#121213'; x.beginPath(); x.ellipse(W * 0.78, H * 0.92, W * 0.5, H * 0.42, -0.2, 0, 2 * PI); x.fill();
    x.fillStyle = '#0f0f10'; x.beginPath(); x.ellipse(W * 0.12, H * 0.08, W * 0.4, H * 0.35, 0.3, 0, 2 * PI); x.fill();
    var mb = 24;
    // editor window
    x.save(); x.translate(26, mb + 14);
    x.save(); x.shadowColor = 'rgba(0,0,0,0.6)'; x.shadowBlur = 40; x.shadowOffsetY = 16; fillRR(x, 0, 0, W - 52, H - mb - 100, 12, '#000'); x.restore();
    paintEditor(x, W - 52, H - mb - 100, { title: 'Living Room', traffic: true });
    x.restore();
    var objX = paintMenubar(x, 0, 0, W, mb, {});
    paintCascade(x, objX, mb + 2, o.levels || 4);
    // dock
    var n = 12, s = 46, gap = 8, dw = n * (s + gap) + gap + 10, dx = (W - dw) / 2, dy = H - s - 18;
    fillRR(x, dx, dy - gap, dw, s + gap * 2, 18, 'rgba(40,40,43,0.92)');
    strokeRR(x, dx + 0.5, dy - gap + 0.5, dw - 1, s + gap * 2 - 1, 17.5, 'rgba(255,255,255,0.14)');
    var ics = ['folder', 'globe', 'apps', 'cube', 'layers', 'doc', 'camera', 'speaker', 'gear', 'clock', 'hammer', 'download'];
    var bgs = ['#3a3a3e', '#2d2d31', '#46464b', '#ebe7e1', '#2f3f4c', '#3a3a3e', '#2d2d31', '#46464b', '#58585d', '#2d2d31', '#3a3a3e', '#2d2d31'];
    for (var i = 0; i < n; i++) {
      var ix = dx + gap + 5 + i * (s + gap);
      if (i === 9) { vline(x, ix - gap / 2 - 0.5, dy + 4, dy + s - 4, 'rgba(255,255,255,0.18)'); }
      fillRR(x, ix, dy, s, s, 11, bgs[i]);
      icon(x, ics[i], ix + s / 2, dy + s / 2, 22, i === 3 ? '#1c1c1e' : i === 4 ? C.blue : C.t1);
      if (i < 4 || i === 6) circle(x, ix + s / 2, dy + s + 5, 1.6, C.t2);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // texture factory (cached)
  // ---------------------------------------------------------------------------------------------
  var KINDS = {
    editor: { size: [1280, 800], paint: paintEditor },
    inspector: { size: [320, 1040], paint: paintInspector },
    code: { size: [960, 640], paint: paintCode },
    files: { size: [1000, 620], paint: paintFiles },
    desktop: { size: [1280, 800], paint: paintDesktop, radius: 0 }
  };
  var TEX_CACHE = {};
  function uiTexture(kind, o) {
    o = o || {};
    var K = KINDS[kind];
    if (!K && !o.draw) throw new Error('ORB.models.uiTexture: unknown kind ' + kind);
    var size = o.size || (K ? K.size : [1024, 640]);
    var scale = o.scale || 2;
    var key = o.draw ? null : [kind, size[0], size[1], scale, o.title || '', o.traffic ? 1 : 0, o.levels || 0].join('|');
    if (key && TEX_CACHE[key]) return TEX_CACHE[key];
    var c = newCanvas(size[0], size[1], scale);
    (o.draw || K.paint)(c.ctx, size[0], size[1], o);
    var t = canvasTex(c.canvas);
    t.userData = { shared: !!key };
    var out = { texture: t, canvas: c.canvas, w: size[0], h: size[1], radius: K && K.radius != null ? K.radius : 14 };
    if (key) TEX_CACHE[key] = out;
    return out;
  }

  // =============================================================================================
  // MODELS
  // =============================================================================================

  // ---- window / panel -------------------------------------------------------------------------
  var DEFAULT_W = { editor: 1.2, inspector: 0.36, code: 0.96, files: 1.0, desktop: 1.2 };
  function windowModel(o) {
    var THREE = T();
    o = o || {};
    var kind = o.kind || 'editor';
    var ui = o.texture ? { texture: o.texture, w: (o.size || [16, 10])[0], h: (o.size || [16, 10])[1], radius: 14 } : uiTexture(kind, o);
    var width = o.width || DEFAULT_W[kind] || 1.0;
    var height = width * ui.h / ui.w;
    var depth = o.depth != null ? o.depth : Math.max(0.004, width * 0.007);
    var r = Math.max(0.002, (ui.radius || 14) / ui.w * width);
    var e = Math.min(depth * 0.45, width * 0.0022);
    var geo = slab(roundedRectPts(width, height, r, 10), depth, e, { edgeSeg: 4 });
    var front = screenMat(ui.texture, o);
    var edge = std(o.edgeColor || '#3a3a3d', 0.42, 0.0);
    withEnv(edge, 0.6);
    var back = std('#161618', 0.6, 0);
    var mesh = new THREE.Mesh(geo, [front, back, edge]);
    mesh.name = 'panel';
    var g = new THREE.Group(); g.name = 'window:' + kind;
    g.add(mesh);
    shadowy(g, o.castShadow !== false, false);
    g.userData = {
      kind: kind, width: width, height: height, depth: depth, mesh: mesh, texture: ui.texture, canvas: ui.canvas,
      screenMaterial: front,
      setTexture: function (t) { front.emissiveMap = t && t.isWebGLRenderTarget ? t.texture : t; front.needsUpdate = true; },
      dispose: disposer(g)
    };
    return g;
  }

  // ---- nested menus as separate floating panels ----------------------------------------------
  function menuModel(o) {
    var THREE = T();
    o = o || {};
    var levels = clamp(o.levels || 4, 1, MENUS.length);
    var S = o.pxSize || 0.0016, zStep = o.zStep == null ? 0.03 : o.zStep, scale = o.scale || 2;
    var depth = o.depth || 0.004;
    var g = new THREE.Group(); g.name = 'menu';
    var panels = [];
    var edge = withEnv(std('#3a3a3d', 0.42, 0), 0.6), back = std('#161618', 0.6, 0);
    function panel(wpx, hpx, rpx, paint, px, py, z, name) {
      var key = 'menu|' + name + '|' + scale + '|' + (o.highlightLast ? 1 : 0);
      var ui = TEX_CACHE[key];
      if (!ui) {
        var c = newCanvas(wpx, hpx, scale); paint(c.ctx);
        var t = canvasTex(c.canvas); t.userData = { shared: true };
        ui = TEX_CACHE[key] = { texture: t, canvas: c.canvas, w: wpx, h: hpx };
      }
      var w = wpx * S, h = hpx * S;
      var geo = slab(roundedRectPts(w, h, rpx * S, 8), depth, Math.min(depth * 0.45, 0.0012), { edgeSeg: 3 });
      var m = new THREE.Mesh(geo, [screenMat(ui.texture, o), back, edge]);
      m.position.set(px * S + w / 2, -(py * S + h / 2), z);
      m.name = name; m.castShadow = true;
      g.add(m); panels.push(m);
      return m;
    }
    // menubar strip
    var barW = 660, barH = 28, objX = 0;
    panel(barW, barH, 8, function (x) {
      x.save(); rrect(x, 0, 0, barW, barH, 8); x.clip();
      objX = paintMenubar(x, 0, 0, barW, barH, { status: false, bg: '#232326' });
      x.restore();
      strokeRR(x, 0.5, 0.5, barW - 1, barH - 1, 7.5, 'rgba(255,255,255,0.16)');
    }, 0, 0, 0, 'menubar');
    if (!objX) { // texture came from cache: recompute the Object x
      var mc = newCanvas(4, 4, 1).ctx; objX = 16 + 26; mc.font = '700 13px ' + FONT; objX += mc.measureText('Studio').width + 20;
      mc.font = '400 13px ' + FONT;
      for (var q = 0; q < MENUBAR.length && MENUBAR[q] !== 'Object'; q++) objX += mc.measureText(MENUBAR[q]).width + 20;
      objX -= 9;
    }
    var px = objX, py = barH + 4;
    for (var l = 0; l < levels; l++) {
      var menu = MENUS[l], L = menuLayout(menu.items);
      var last = l === levels - 1;
      (function (menu, L, last) {
        panel(MENU_W, L.h, 9, function (x) { paintMenuPanel(x, 0, 0, menu, { highlight: !last || !!o.highlightLast }); }, px, py, (l + 1) * zStep, 'menu' + l + (last && !o.highlightLast ? 'x' : ''));
      })(menu, L, last);
      var hiI = -1; menu.items.forEach(function (it, i) { if (it !== '-' && it[2] === 1) hiI = i; });
      px += MENU_W - 6; py += L.rows[Math.max(0, hiI)] - MENU_PAD;
    }
    // centre the whole cascade on the origin
    var box = new THREE.Box3().setFromObject(g), ctr = box.getCenter(new THREE.Vector3());
    panels.forEach(function (m) { m.position.x -= ctr.x; m.position.y -= ctr.y; m.position.z -= ctr.z; });
    var size = box.getSize(new THREE.Vector3());
    g.userData = { panels: panels, width: size.x, height: size.y, dispose: disposer(g) };
    return g;
  }

  // ---- laptop -----------------------------------------------------------------------------------
  // A current 14-inch pro laptop, built to read in a product shot. Base and lid are solids with a
  // small radius on the top edge (catches one crisp highlight) and a softer one underneath (falls
  // into shade), a front finger scoop, rubber feet, ports on both sides. Black glass covers the
  // whole inside of the lid; thin borders, a camera dot, no notch, no marks.
  function laptop(o) {
    var THREE = T();
    o = o || {};
    var W = 0.3126, D = 0.2212, cr = 0.0105;          // footprint, plan corner radius
    var FEET = 0.0007, Hb = 0.0101, Hl = 0.0047;      // feet, base, lid: ~15.5 mm closed
    var TOP = FEET + Hb;                              // keyboard deck height
    var HID = 0.006, L = D - 0.005;                   // lid drops HID below the hinge axis, behind the base
    var RIM = 0.0007, BZ = 0.0037;                    // aluminium lip around the glass; glass edge to pixels
    var g = new THREE.Group(); g.name = 'laptop';
    var space = o.finish === 'space';
    // bead-blasted anodised aluminium: fully metallic (no diffuse wash) at a satin roughness, so the
    // top takes the overhead soft box, the front and sides fall off, and edges carry the highlights
    var metal = space ? std('#707276', 0.44, 1.0) : std('#cfd0d3', 0.44, 1.0);
    withEnv(metal, 1.0);

    // Closed solid from a plan outline (x, y; +y = back), standing on y = 0, height H, +y up, front +z.
    // Top edge radius rt, bottom edge radius rb (0: square bottom, no bottom cap). `bands` are extra
    // inset rings on the top cap (m, from the cap's edge) so it can be deformed locally.
    // Groups: 0 top cap (UV over the outline's bounds), 1 bottom cap, 2 sides. Analytic normals.
    function shell(outline, H, rt, rb, st, sb, bands) {
      var pts = oriented(outline, true), N = normals2(pts), n = pts.length;
      var pos = [], nor = [], uv = [], idx = [], i, j;
      var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      pts.forEach(function (p) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); });
      var bw = maxX - minX, bh = maxY - minY;
      function ring(inset, y, hs, vs, v, capUV, mirror) {
        var r0 = pos.length / 3;
        for (var i = 0; i < n; i++) {
          var x = pts[i][0] - N[i][0] * inset, py = pts[i][1] - N[i][1] * inset;
          pos.push(x, y, -py); nor.push(N[i][0] * hs, vs, -N[i][1] * hs);
          if (capUV) { var u = (x - minX) / bw; uv.push(mirror ? 1 - u : u, (py - minY) / bh); } else uv.push(i / n, v);
        }
        return r0;
      }
      function tri(a, b, c) {   // wind every triangle to face its vertex normals
        var A = a * 3, B = b * 3, C = c * 3;
        var ux = pos[B] - pos[A], uy = pos[B + 1] - pos[A + 1], uz = pos[B + 2] - pos[A + 2];
        var vx = pos[C] - pos[A], vy = pos[C + 1] - pos[A + 1], vz = pos[C + 2] - pos[A + 2];
        var d = (uy * vz - uz * vy) * (nor[A] + nor[B] + nor[C]) + (uz * vx - ux * vz) * (nor[A + 1] + nor[B + 1] + nor[C + 1]) + (ux * vy - uy * vx) * (nor[A + 2] + nor[B + 2] + nor[C + 2]);
        if (d >= 0) idx.push(a, b, c); else idx.push(a, c, b);
      }
      function strip(r0, r1) { for (var i = 0; i < n; i++) { var k = (i + 1) % n; tri(r0 + i, r0 + k, r1 + k); tri(r0 + i, r1 + k, r1 + i); } }
      function cap(r0, inset) {
        var c = pts.map(function (p, i) { return new THREE.Vector2(p[0] - N[i][0] * inset, p[1] - N[i][1] * inset); });
        THREE.ShapeUtils.triangulateShape(c, []).forEach(function (f) { tri(r0 + f[0], r0 + f[1], r0 + f[2]); });
      }
      var ins = [0].concat(bands || []), tops = ins.map(function (b) { return ring(rt + b, H, 0, 1, 0, true); });
      for (j = 0; j < tops.length - 1; j++) strip(tops[j], tops[j + 1]);
      cap(tops[tops.length - 1], rt + ins[ins.length - 1]);
      var gs = [idx.length];
      if (rb > 0) cap(ring(rb, 0, 0, -1, 0, true, true), rb);
      gs.push(idx.length);
      var prof = [];
      for (j = 0; j <= st; j++) { var a = (j / st) * PI / 2; prof.push([rt * (1 - Math.sin(a)), H - rt + rt * Math.cos(a), Math.sin(a), Math.cos(a)]); }
      if (rb > 0) for (j = 0; j <= sb; j++) { var b = PI / 2 + (j / sb) * PI / 2; prof.push([rb * (1 - Math.sin(b)), rb + rb * Math.cos(b), Math.sin(b), Math.cos(b)]); }
      else prof.push([0, 0, 1, 0]);
      var rs = prof.map(function (q, k) { return ring(q[0], q[1], q[2], q[3], k / (prof.length - 1)); });
      for (j = 0; j < rs.length - 1; j++) strip(rs[j], rs[j + 1]);
      var geo = new THREE.BufferGeometry();
      geo.addGroup(0, gs[0], 0); geo.addGroup(gs[0], gs[1] - gs[0], 1); geo.addGroup(gs[1], idx.length - gs[1], 2);
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
      geo.computeBoundingBox(); geo.computeBoundingSphere();
      return geo;
    }
    // Rounded rect outline with its own radius per corner (top-right, top-left, bottom-left, bottom-right).
    function rr4(w, h, r, seg) {
      var hw = w / 2, hh = h / 2, pts = [], cs = [[hw, hh, 0], [-hw, hh, PI / 2], [-hw, -hh, PI], [hw, -hh, 1.5 * PI]];
      cs.forEach(function (c, k) {
        var R = Math.max(r[k], 1e-6), cx = c[0] - Math.sign(c[0]) * R, cy = c[1] - Math.sign(c[1]) * R;
        for (var i = 0; i <= seg; i++) { var a = c[2] + (i / seg) * PI / 2; pts.push([cx + R * Math.cos(a), cy + R * Math.sin(a)]); }
      });
      return pts;
    }

    // ---- deck texture (aluminium, black keyboard well, speaker grilles, trackpad seam) ----
    var deck = newCanvas(1250, 885, 1), x = deck.ctx, mm = 4; // 4 px per mm, (0,0) = back-left
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, 1250, 885);
    var u = 18.9, kbw = 14.5 * u, kx0 = (312.6 - kbw) / 2, kTop = 9, kbd = 6 * u;
    fillRR(x, (kx0 - 0.5) * mm, (kTop - 0.5) * mm, (kbw + 1) * mm, (kbd + 1) * mm, 2.6 * mm, '#0c0c0d');
    x.fillStyle = '#1c1c1e';
    [[kx0 - 13.5, kx0 - 4], [kx0 + kbw + 4, kx0 + kbw + 13.5]].forEach(function (sx) {
      for (var gx = sx[0]; gx <= sx[1]; gx += 1.05) for (var gy = kTop + 0.6; gy < kTop + kbd - 0.4; gy += 1.05) { x.beginPath(); x.arc(gx * mm, gy * mm, 0.34 * mm, 0, 2 * PI); x.fill(); }
    });
    var tpW = 134, tpD = 81, tpZ = 221.2 - 10 - tpD;   // mm from the back edge; 10 mm of deck in front
    strokeRR(x, (156.3 - tpW / 2) * mm, tpZ * mm, tpW * mm, tpD * mm, 5 * mm, '#77777c', 1.3);
    var deckTex = canvasTex(deck.canvas);
    var deckMat = metal.clone(); deckMat.map = deckTex; deckMat.needsUpdate = true;

    // ---- base: front edge densified across the scoop, inset bands on the deck for the scoop ----
    var SW = 0.031, SD = 0.0024, SL = 0.0072;          // scoop half-width, depth at the lip, reach into the deck
    var ob = [];
    roundedRectPts(W, D, cr, 10).forEach(function (p, i, a) {
      ob.push(p);
      var q = a[(i + 1) % a.length];
      if (Math.abs(p[1] + D / 2) < 1e-7 && Math.abs(q[1] + D / 2) < 1e-7 && q[0] > p[0])
        for (var fx = -SW - 0.006; fx <= SW + 0.006; fx += 0.0011) if (fx > p[0] + 1e-4 && fx < q[0] - 1e-4) ob.push([fx, p[1]]);
    });
    var baseGeo = shell(ob, Hb, 0.0009, 0.0026, 5, 6, [0.0005, 0.0012, 0.0021, 0.0032, 0.0045, 0.006, 0.0078]);
    // the scoop: the top-front edge is carried down (deepest at the centre, flat-bottomed at the lip,
    // easing into the deck), front face compressed below it; normals follow the deformation exactly
    (function () {
      var H0 = 0.0074, P = baseGeo.attributes.position, Nm = baseGeo.attributes.normal, e = 1e-6;
      function dy(x, y, z) {
        var s = Math.abs(x) / SW, t = (D / 2 - z) / SL, h = Hb - y;
        if (s >= 1 || t >= 1 || h >= H0) return 0;
        t = Math.max(t, 0);
        var a = 1 - s * s, c = 1 - t * t * (3 - 2 * t), k = 1 - h / H0;
        return -SD * a * a * c * k * k;
      }
      for (var i = 0; i < P.count; i++) {
        var px = P.getX(i), py = P.getY(i), pz = P.getZ(i), d0 = dy(px, py, pz);
        if (!d0) continue;
        var gx = (dy(px + e, py, pz) - dy(px - e, py, pz)) / (2 * e);
        var gy = 1 + (dy(px, py + e, pz) - dy(px, py - e, pz)) / (2 * e);
        var gz = (dy(px, py, pz + e) - dy(px, py, pz - e)) / (2 * e);
        var nx = Nm.getX(i), ny = Nm.getY(i), nz = Nm.getZ(i), my = ny / gy;   // n' = J^-T n
        var v = new THREE.Vector3(nx - gx * my, my, nz - gz * my).normalize();
        P.setY(i, py + d0); Nm.setXYZ(i, v.x, v.y, v.z);
      }
      baseGeo.computeBoundingBox(); baseGeo.computeBoundingSphere();
    })();
    var base = new THREE.Mesh(baseGeo, [deckMat, metal, metal]);
    base.position.y = FEET; base.name = 'base';
    g.add(base);
    var rubber = std('#0e0e0f', 0.85, 0);
    var footGeo = new THREE.CylinderGeometry(0.0058, 0.0058, FEET + 0.0002, 20, 1);
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (s) {
      var f = new THREE.Mesh(footGeo, rubber); f.position.set(s[0] * (W / 2 - 0.026), (FEET + 0.0002) / 2, s[1] * (D / 2 - 0.024)); g.add(f);
    });

    // ---- keys: 78 caps, full-height function row, inverted-T arrows; one merged mesh ----
    // satin black caps: dielectric with a soft sheen, so key tops pick up the soft box at a glance
    var keyMat = std('#0e0e10', 0.5, 0);
    withEnv(keyMat, 1.0);
    var keyGeos = [], gap = 2.4;
    function key(cxmm, czmm, wmm, dmm) {
      var kg = shell(roundedRectPts(wmm / 1000, dmm / 1000, 0.0017, 4), 0.0011, 0.0007, 0, 2, 0, null);
      kg.translate((cxmm - 156.3) / 1000, TOP - 0.0004, (czmm - 110.6) / 1000);
      keyGeos.push(kg);
    }
    var rows = [
      [1.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
      [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.5],
      [1.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
      [1.75, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.75],
      [2.25, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2.25],
      [1, 1, 1, 1.25, 5, 1.25, 1, 'arrows']
    ];
    rows.forEach(function (row, r) {
      var xx = kx0, zc = kTop + (r + 0.5) * u, kd = u - gap;
      row.forEach(function (k) {
        if (k === 'arrows') {
          var hd = (kd - 1.2) / 2;
          key(xx + u / 2, zc + kd / 4 + 0.3, u - gap, hd);
          key(xx + 1.5 * u, zc - kd / 4 - 0.3, u - gap, hd);
          key(xx + 1.5 * u, zc + kd / 4 + 0.3, u - gap, hd);
          key(xx + 2.5 * u, zc + kd / 4 + 0.3, u - gap, hd);
          xx += 3 * u; return;
        }
        key(xx + k * u / 2, zc, k * u - gap, kd);
        xx += k * u;
      });
    });
    var keys = new THREE.Mesh(merge(keyGeos), keyMat); keys.name = 'keys';
    g.add(keys);

    // ---- trackpad (flush glass in the deck's finish, a touch smoother) ----
    var tpMat = metal.clone(); tpMat.roughness = 0.38; tpMat.color.multiplyScalar(0.95); tpMat.needsUpdate = true;
    var tpGeo = slab(roundedRectPts(tpW / 1000, tpD / 1000, 0.0048, 8), 0.0005, 0.0002, { edgeSeg: 2 });
    tpGeo.rotateX(-PI / 2);
    var tp = new THREE.Mesh(tpGeo, tpMat); tp.position.set(0, TOP - 0.0002, (tpZ + tpD / 2 - 110.6) / 1000); tp.name = 'trackpad';
    g.add(tp);

    // ---- ports: left MagSafe, two USB-C, headphone; right HDMI, USB-C, SD slot ----
    var portMat = std('#0a0a0b', 0.6, 0), py0 = FEET + 0.0026 + (Hb - 0.0026 - 0.0009) / 2;
    function port(side, z, len, h, r) {
      var pg = slab(roundedRectPts(len, h, r, 4), 0.0012, 0.0002, { edgeSeg: 1 });
      pg.rotateY(-PI / 2);
      var p = new THREE.Mesh(pg, portMat); p.position.set(side * (W / 2 - 0.00048), py0, z); g.add(p);
    }
    port(-1, -0.074, 0.0158, 0.0046, 0.0023);   // MagSafe
    port(-1, -0.051, 0.0084, 0.003, 0.0015);
    port(-1, -0.036, 0.0084, 0.003, 0.0015);
    port(-1, -0.006, 0.0036, 0.0036, 0.0018);   // headphone
    port(1, -0.064, 0.0142, 0.0045, 0.0009);    // HDMI
    port(1, -0.044, 0.0084, 0.003, 0.0015);
    port(1, -0.014, 0.0246, 0.0019, 0.0006);    // SDXC slot

    // ---- hinge and lid ----
    var hingeMat = std('#161617', 0.5, 0);
    var hinge = new THREE.Mesh(new THREE.CylinderGeometry(0.0036, 0.0036, W - 0.072, 28, 1), hingeMat);
    hinge.rotation.z = PI / 2; hinge.name = 'hinge';
    g.add(hinge);
    var pivot = new THREE.Group(); pivot.name = 'lidPivot';
    g.add(pivot);
    // lid: thin front radius (one hairline of aluminium round the glass), softer back
    var lidGeo = shell(roundedRectPts(W, L, cr, 10), Hl, 0.0005, 0.0016, 3, 5, null);
    lidGeo.rotateX(PI / 2);
    lidGeo.translate(0, L / 2 - HID, -Hl / 2);
    var lid = new THREE.Mesh(lidGeo, [metal, metal, metal]); lid.name = 'lid';
    pivot.add(lid);
    var lidY = L / 2 - HID, faceZ = Hl / 2;
    var bezel = new THREE.Mesh(slab(roundedRectPts(W - 2 * RIM, L - 2 * RIM, cr - RIM, 10), 0.0004, 0.00012, { edgeSeg: 2 }), glass('#040405', 0.06));
    bezel.geometry.translate(0, lidY, faceZ - 0.0001); bezel.name = 'bezel';
    pivot.add(bezel);
    var sw = W - 2 * (RIM + BZ), sh = sw / 1.6;        // 16:10
    var ui = o.screen && (o.screen.isTexture || o.screen.isWebGLRenderTarget) ? null : uiTexture(typeof o.screen === 'string' ? o.screen : 'desktop', o.screenOptions || {});
    var sTex = ui ? ui.texture : (o.screen.isWebGLRenderTarget ? o.screen.texture : o.screen);
    var smat = screenMat(sTex, { gloss: 0.12, reflect: 0.3, brightness: o.brightness });
    var sp = rr4(sw, sh, [0.0026, 0.0026, 0.0005, 0.0005], 8), shp = new THREE.Shape();
    shp.moveTo(sp[0][0], sp[0][1]); for (var i = 1; i < sp.length; i++) shp.lineTo(sp[i][0], sp[i][1]);
    var sGeo = new THREE.ShapeGeometry(shp), suv = sGeo.attributes.uv, spos = sGeo.attributes.position;
    for (i = 0; i < spos.count; i++) suv.setXY(i, spos.getX(i) / sw + 0.5, spos.getY(i) / sh + 0.5);
    var screen = new THREE.Mesh(sGeo, smat);
    var sTop = L - HID - RIM - BZ;
    screen.position.set(0, sTop - sh / 2, faceZ + 0.00016); screen.name = 'screen';
    pivot.add(screen);
    // camera: a dark lens with a faint ring, centred in the top border
    var lensMat = std('#0b0d14', 0.18, 0); withEnv(lensMat, 1.2);
    var ringMat = std('#18181b', 0.4, 0);
    var camRing = new THREE.Mesh(new THREE.CircleGeometry(0.00105, 24), ringMat);
    var lens = new THREE.Mesh(new THREE.CircleGeometry(0.0006, 20), lensMat);
    camRing.position.set(0, sTop + BZ / 2, faceZ + 0.00013); lens.position.set(0, sTop + BZ / 2, faceZ + 0.00016);
    camRing.name = 'camera'; pivot.add(camRing, lens);

    shadowy(g, true, true);
    [screen, bezel, camRing, lens].forEach(function (m) { m.castShadow = false; });
    // hinge axis sits just behind the base, below the deck, so the lid's chin rises out of a dark slot;
    // closing slides it up onto the deck so the lid rests flat
    var openAx = [TOP - 0.0026, -D / 2 - 0.0028], shutAx = [TOP + Hl / 2 + 0.0003, D / 2 - L + HID];
    function setOpen(deg) {
      var k = clamp(deg / 95, 0, 1); k = k * k * (3 - 2 * k);
      var ay = shutAx[0] + (openAx[0] - shutAx[0]) * k, az = shutAx[1] + (openAx[1] - shutAx[1]) * k;
      pivot.position.set(0, ay, az); hinge.position.set(0, ay, az);
      pivot.rotation.x = -(deg - 90) * PI / 180; g.userData.open = deg;
    }
    g.userData = {
      lid: pivot, screen: screen, screenMaterial: smat, base: base, keys: keys, trackpad: tp,
      screenSize: [sw, sh], width: W, depth: D,
      setOpen: setOpen,
      setScreen: function (t) { smat.emissiveMap = t && t.isWebGLRenderTarget ? t.texture : t; smat.needsUpdate = true; },
      dispose: function () { disposer(g)(); deckTex.dispose(); }
    };
    setOpen(o.open == null ? 108 : o.open);
    return g;
  }

  // ---- wall display (1980 media room) ----------------------------------------------------------
  var SHAPES = [
    { id: 'circle', type: 'circle', x: 0.22, y: 0.64, size: 0.075, color: '#7cc4ff' },
    { id: 'square', type: 'square', x: 0.5, y: 0.36, size: 0.068, color: '#ebe7e1' },
    { id: 'triangle', type: 'triangle', x: 0.77, y: 0.66, size: 0.08, color: '#f5f5f7' },
    { id: 'diamond', type: 'diamond', x: 0.36, y: 0.27, size: 0.062, color: '#9fd3ff' },
    { id: 'hexagon', type: 'hexagon', x: 0.66, y: 0.24, size: 0.06, color: '#d8d3cb' }
  ];
  function wallDisplay(o) {
    var THREE = T();
    o = o || {};
    var W = o.width || 3.2, H = o.height || W * 0.75, B = o.bezel == null ? 0.14 : o.bezel, Dp = o.depth || 0.32;
    var elev = o.elevation == null ? 0.42 : o.elevation;
    var g = new THREE.Group(); g.name = 'wallDisplay';
    var frameMat = o.frameMaterial || std('#121213', 0.62, 0);
    withEnv(frameMat, 0.45);
    var lipMat = std('#0b0b0c', 0.7, 0);
    var outer = roundedRectPts(W + 2 * B, H + 2 * B, 0.05, 10, 0.25);
    var hole = roundedRectPts(W + 0.012, H + 0.012, 0.018, 6, 0.25);
    var frameGeo = slab(outer, 0.09, 0.022, { holes: [hole], edgeSeg: 6 });
    var frame = new THREE.Mesh(frameGeo, frameMat); frame.position.z = -0.01; frame.name = 'frame';
    var cab = new THREE.Mesh(slab(roundedRectPts(W + 2 * B - 0.02, H + 2 * B - 0.02, 0.04, 8), Dp - 0.05, 0.01, { edgeSeg: 3 }), lipMat);
    cab.position.z = -0.005 - (Dp - 0.05) / 2; cab.name = 'cabinet';
    // screen canvas
    var cw = o.canvasWidth || 1600, ch = Math.round(cw * H / W);
    var main = newCanvas(cw, ch, 1), bg = newCanvas(cw, ch, 1);
    var bx = bg.ctx;
    bx.fillStyle = '#04070a'; bx.fillRect(0, 0, cw, ch);
    if (o.grid !== false) {
      var step = cw / 16;
      for (var gx = step; gx < cw; gx += step) { bx.fillStyle = 'rgba(124,196,255,0.055)'; bx.fillRect(Math.round(gx), 0, 1.5, ch); }
      for (var gy = step; gy < ch; gy += step) { bx.fillStyle = 'rgba(124,196,255,0.055)'; bx.fillRect(0, Math.round(gy), cw, 1.5); }
    }
    for (var sy = 0; sy < ch; sy += 3) { bx.fillStyle = 'rgba(0,0,0,0.22)'; bx.fillRect(0, sy, cw, 1); }
    var tex = canvasTex(main.canvas);
    var smat = new THREE.MeshBasicMaterial({ map: tex }); smat.toneMapped = false;
    var screen = new THREE.Mesh(new THREE.PlaneGeometry(W, H), smat); screen.name = 'screen';
    var holder = new THREE.Group(); holder.position.y = elev + H / 2;
    holder.add(frame, cab, screen); g.add(holder);
    shadowy(g, true, true); screen.castShadow = false;

    var shapes = (o.shapes || SHAPES).map(function (s) {
      return { id: s.id, type: s.type, x: s.x, y: s.y, tx: s.x, ty: s.y, size: s.size || 0.07, color: s.color || '#7cc4ff', selected: false, visible: s.visible !== false, alpha: s.visible === false ? 0 : 1, ghosts: [] };
    });
    var cursor = { x: 0.5, y: 0.5, visible: false };
    var dirty = true, rate = o.rate || 4.0;
    function shapePath(x, s, px, py, r) {
      x.beginPath();
      if (s.type === 'circle') x.arc(px, py, r, 0, 2 * PI);
      else if (s.type === 'square') x.rect(px - r * 0.9, py - r * 0.9, r * 1.8, r * 1.8);
      else if (s.type === 'triangle') { x.moveTo(px, py - r * 1.05); x.lineTo(px + r * 1.05, py + r * 0.8); x.lineTo(px - r * 1.05, py + r * 0.8); x.closePath(); }
      else if (s.type === 'diamond') { x.moveTo(px, py - r * 1.15); x.lineTo(px + r, py); x.lineTo(px, py + r * 1.15); x.lineTo(px - r, py); x.closePath(); }
      else if (s.type === 'hexagon') { for (var k = 0; k < 6; k++) { var a = k * PI / 3 + PI / 6; if (k) x.lineTo(px + Math.cos(a) * r, py + Math.sin(a) * r); else x.moveTo(px + Math.cos(a) * r, py + Math.sin(a) * r); } x.closePath(); }
      else x.arc(px, py, r, 0, 2 * PI);
    }
    // each shape is rendered once into a sprite, then blitted. Crisp: no halation under-pass (the brief
    // allows no glows, and a 1980 vector display doesn't bloom); only a 1.2 px soften so edges don't alias.
    var sprites = {};
    function sprite(s) {
      var r = s.size * cw * 0.5, key = s.type + '|' + s.color + '|' + r.toFixed(1);
      if (sprites[key]) return sprites[key];
      var pad = Math.ceil(r * 0.6), sz = Math.ceil(r * 2.4 + pad * 2), c = newCanvas(sz, sz, 1), x = c.ctx, m = sz / 2;
      x.fillStyle = s.color;
      x.filter = 'blur(1.2px)'; x.globalAlpha = 0.97;
      shapePath(x, s, m, m, r); x.fill();
      return (sprites[key] = { canvas: c.canvas, half: m });
    }
    function draw() {
      var mx = main.ctx;
      mx.globalAlpha = 1; mx.drawImage(bg.canvas, 0, 0);
      // phosphor persistence: a short decaying wake of recent positions
      shapes.forEach(function (s) {
        if (!s.visible || s.alpha <= 0.01 || !s.ghosts.length) return;
        var sp = sprite(s), n = s.ghosts.length;
        for (var i = 0; i < n; i++) {
          mx.globalAlpha = 0.22 * s.alpha * (i + 1) / n;
          mx.drawImage(sp.canvas, s.ghosts[i][0] * cw - sp.half, (1 - s.ghosts[i][1]) * ch - sp.half);
        }
      });
      shapes.forEach(function (s) {
        if (!s.visible || s.alpha <= 0.01) return;
        var px = s.x * cw, py = (1 - s.y) * ch, r = s.size * cw * 0.5, sp = sprite(s);
        mx.globalAlpha = s.alpha; mx.drawImage(sp.canvas, px - sp.half, py - sp.half);
        if (s.selected) {
          mx.save(); mx.strokeStyle = '#f5f5f7'; mx.lineWidth = 3; mx.setLineDash([10, 8]);
          mx.beginPath(); mx.arc(px, py, r * 1.55, 0, 2 * PI); mx.stroke(); mx.restore();
        }
      });
      mx.globalAlpha = 1;
      if (cursor.visible) {
        var cx = cursor.x * cw, cy = (1 - cursor.y) * ch, cr2 = cw * 0.016;
        mx.strokeStyle = '#f5f5f7'; mx.lineWidth = 3;
        mx.beginPath(); mx.moveTo(cx - cr2 * 1.8, cy); mx.lineTo(cx - cr2 * 0.6, cy); mx.moveTo(cx + cr2 * 0.6, cy); mx.lineTo(cx + cr2 * 1.8, cy);
        mx.moveTo(cx, cy - cr2 * 1.8); mx.lineTo(cx, cy - cr2 * 0.6); mx.moveTo(cx, cy + cr2 * 0.6); mx.lineTo(cx, cy + cr2 * 1.8); mx.stroke();
        mx.beginPath(); mx.arc(cx, cy, cr2, 0, 2 * PI); mx.stroke();
      }
      tex.needsUpdate = true;
    }
    var api = {
      screen: screen, frame: frame, texture: tex, canvas: main.canvas, shapes: shapes, cursor: cursor,
      screenSize: [W, H], screenCenter: new THREE.Vector3(0, elev + H / 2, 0),
      shape: function (id) { for (var i = 0; i < shapes.length; i++) if (shapes[i].id === id) return shapes[i]; return null; },
      moveShape: function (id, x, y, opt) { var s = api.shape(id); if (!s) return; s.tx = x; s.ty = y; if (opt && opt.instant) { s.x = x; s.y = y; } dirty = true; },
      addShape: function (s) { var n = { id: s.id, type: s.type, x: s.x, y: s.y, tx: s.x, ty: s.y, size: s.size || 0.07, color: s.color || '#7cc4ff', selected: false, visible: true, alpha: s.alpha == null ? 1 : s.alpha, ghosts: [] }; shapes.push(n); dirty = true; return n; },
      removeShape: function (id) { var i = shapes.indexOf(api.shape(id)); if (i >= 0) shapes.splice(i, 1); dirty = true; },
      select: function (id) { shapes.forEach(function (s) { s.selected = s.id === id; }); dirty = true; },
      setCursor: function (x, y, visible) { cursor.x = x; cursor.y = y; cursor.visible = visible !== false; dirty = true; },
      redraw: function () { dirty = true; },
      update: function (dt) {
        dt = Math.min(dt || 0.016, 0.05);
        var k = 1 - Math.exp(-dt * rate), active = false;
        shapes.forEach(function (s) {
          var dx = s.tx - s.x, dy = s.ty - s.y, moving = false;
          if (Math.abs(dx) + Math.abs(dy) > 0.0004) { s.x += dx * k; s.y += dy * k; moving = true; }
          else if (dx || dy) { s.x = s.tx; s.y = s.ty; moving = true; }
          if (moving) { s.ghosts.push([s.x, s.y]); if (s.ghosts.length > 14) s.ghosts.shift(); }
          else if (s.ghosts.length) s.ghosts.shift();
          if (moving || s.ghosts.length) active = true;
        });
        if (active || dirty) { draw(); dirty = false; }
      },
      uvToWorld: function (u, v, target) {
        var p = (target || new THREE.Vector3()).set((u - 0.5) * W, (v - 0.5) * H, 0.001);
        screen.updateWorldMatrix(true, false);
        return p.applyMatrix4(screen.matrixWorld);
      },
      dispose: function () { disposer(g)(); tex.dispose(); }
    };
    g.userData = api;
    draw();
    return g;
  }

  // ---- spatial-computer headset (Vision Pro-like) ----------------------------------------------
  // Curved black glass front (one long highlight from the rim light), a continuous brushed-aluminium
  // frame around it, a grey fabric light seal behind, and a ribbed dark-grey knit band round the back.
  function headset(o) {
    var THREE = T();
    o = o || {};
    var g = new THREE.Group(); g.name = 'headset';
    var Rb = 0.15;   // horizontal wrap radius of the front
    var Rv = 0.34;   // gentle vertical curve of the front
    function visorOutline(a, b, notch, count) {
      var pts = squirclePts(a, b, 4.0, count || 160);
      return pts.map(function (p) {
        if (p[1] < 0) { var f = Math.pow(Math.max(0, -p[1] / b), 3); p = [p[0], p[1] + notch * Math.exp(-(p[0] * p[0]) / (2 * 0.026 * 0.026)) * f]; }
        return p;
      });
    }
    // bend around a horizontal axis at z = -R (y -> arc), positions and normals, like bendY
    function bendX(geo, R) {
      var p = geo.attributes.position, n = geo.attributes.normal;
      for (var i = 0; i < p.count; i++) {
        var y = p.getY(i), z = p.getZ(i), th = y / R, c = Math.cos(th), s = Math.sin(th);
        p.setY(i, (R + z) * s); p.setZ(i, (R + z) * c - R);
        var ny = n.getY(i), nz = n.getZ(i);
        n.setY(i, ny * c + nz * s); n.setZ(i, -ny * s + nz * c);
      }
      p.needsUpdate = n.needsUpdate = true;
      geo.computeBoundingBox(); geo.computeBoundingSphere();
      return geo;
    }
    function curved(geo) { bendX(geo, Rv); bendY(geo, Rb); return geo; }

    // front glass: near-black, smooth enough for one clean highlight, not so smooth it sparkles
    var glassMat = withEnv(new THREE.MeshPhysicalMaterial({
      color: lin('#050506'), roughness: 0.07, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.06, reflectivity: 0.55
    }), 1.1);
    // frame: the shared brushed aluminium (ORB.mats.metal), with a touch more environment
    var frameMat = withEnv(mat('metal'), 1.15);
    if (o.finish === 'dark') { frameMat = withEnv(std('#3a3a3d', 0.4, 0.8), 1.0); }
    if (o.finish === 'clay') { frameMat = mat('clay'); }
    var sealMat = std('#47474b', 1.0, 0);                 // grey fabric
    var bandColor = o.strapColor || '#38383c';             // dark-grey knit

    // glass: sits proud of the frame by ~1.5 mm
    var glassGeo = curved((function () { var gg = slab(visorOutline(0.096, 0.047, 0.015), 0.008, 0.0038, { edgeSeg: 6, radialCap: 16 }); gg.translate(0, 0, 0.0035); return gg; })());
    var glassM = new THREE.Mesh(glassGeo, glassMat); glassM.name = 'glass';
    // frame: 6 mm wider than the glass all round, a continuous band you can see from any side
    var frameGeo = curved((function () { var gg = slab(visorOutline(0.102, 0.053, 0.016), 0.024, 0.006, { edgeSeg: 7, radialCap: 10 }); gg.translate(0, 0, -0.009); return gg; })());
    var frame = new THREE.Mesh(frameGeo, frameMat); frame.name = 'frame';
    // light seal: soft grey cushion behind the frame
    var sealGeo = curved((function () { var gg = slab(visorOutline(0.094, 0.046, 0.024), 0.028, 0.012, { edgeSeg: 6, radialCap: 10 }); gg.translate(0, -0.002, -0.034); return gg; })());
    var seal = new THREE.Mesh(sealGeo, sealMat); seal.name = 'seal';
    g.add(glassM, frame, seal);

    // Solo Knit band: a wide soft band round the back of the head, ribbed across its width
    var zc = -0.118, rx = 0.094, rz = 0.122, phMax = 2.1, path = [];
    for (var i = 0; i <= 120; i++) {
      var ph = -phMax + (i / 120) * 2 * phMax;
      var drop = -0.012 * Math.pow(Math.max(0, Math.cos(ph)), 1.4);
      path.push(new THREE.Vector3(rx * Math.sin(ph), drop - 0.004, zc - rz * Math.cos(ph)));
    }
    var bandGeo = sweep(path, roundedRectPts(0.009, 0.046, 0.0042, 6));
    // ribs: a fine stripe bump along the band's length (UV v runs along the path)
    var rib = newCanvas(8, 256, 1), rx2 = rib.ctx;
    for (var y = 0; y < 256; y++) { var v = 0.5 + 0.5 * Math.sin(y / 256 * Math.PI * 2 * 4); rx2.fillStyle = 'rgb(' + [Math.round(v * 255), Math.round(v * 255), Math.round(v * 255)] + ')'; rx2.fillRect(0, y, 8, 1); }
    var ribTex = new THREE.CanvasTexture(rib.canvas);
    ribTex.wrapS = ribTex.wrapT = THREE.RepeatWrapping; ribTex.repeat.set(1, 30);
    ribTex.minFilter = THREE.LinearMipmapLinearFilter; ribTex.anisotropy = maxAniso();
    var bandMat = std(bandColor, 0.92, 0, { bumpMap: ribTex, bumpScale: 0.0012 });
    var band = new THREE.Mesh(bandGeo, bandMat); band.name = 'strap';
    g.add(band);
    // aluminium temple connectors where the band meets the frame
    [-1, 1].forEach(function (sgn) {
      var pod = new THREE.Mesh(roundedBox(0.011, 0.026, 0.046, 0.0052, 5), frameMat);
      var ph = sgn * phMax;
      pod.position.set(rx * Math.sin(ph) + sgn * 0.0008, -0.004, zc - rz * Math.cos(ph) + 0.008);
      pod.rotation.y = sgn * 0.3;
      pod.name = 'pod'; g.add(pod);
    });
    // fit dial on the band's side, like the real thing
    var prof = [], dr = 0.0125, dd = 0.008, rr0 = 0.003;
    prof.push(new THREE.Vector2(0.0001, -dd / 2));
    for (var k = 0; k <= 8; k++) { var a = -PI / 2 + k / 8 * PI / 2; prof.push(new THREE.Vector2(dr - rr0 + Math.cos(a) * rr0, -dd / 2 + rr0 + Math.sin(a) * rr0)); }
    for (k = 0; k <= 8; k++) { var b2 = k / 8 * PI / 2; prof.push(new THREE.Vector2(dr - rr0 + Math.cos(b2) * rr0, dd / 2 - rr0 + Math.sin(b2) * rr0)); }
    prof.push(new THREE.Vector2(0.0001, dd / 2));
    var dial = new THREE.Mesh(new THREE.LatheGeometry(prof, 48), frameMat);
    var phd = 1.32, dn = new THREE.Vector3(Math.sin(phd) / rx, 0, -Math.cos(phd) / rz).normalize();
    dial.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dn);   // lathe axis -> outward from the band
    dial.position.set(rx * Math.sin(phd), -0.008, zc - rz * Math.cos(phd)).addScaledVector(dn, 0.0045 + dd / 2 - 0.001);
    dial.name = 'dial';
    g.add(dial);
    // origin at the wearer's eyes (≈ behind the seal)
    g.children.forEach(function (c) { c.position.z += 0.068; });
    shadowy(g, true, true);
    g.userData = { glass: glassM, shell: frame, frame: frame, seal: seal, strap: band, dispose: function () { disposer(g)(); ribTex.dispose(); } };
    return g;
  }

  // ---- chart curve -----------------------------------------------------------------------------
  function curve(points, o) {
    var THREE = T();
    o = o || {};
    var v = points.map(function (p) { return p.isVector3 ? p.clone() : new THREE.Vector3(p[0], p[1], p[2] || 0); });
    var c = new THREE.CatmullRomCurve3(v, false, o.curveType || 'centripetal', o.tension == null ? 0.5 : o.tension);
    var ts = o.tubularSegments || Math.min(800, Math.max(120, Math.round(c.getLength() / (o.radius || 0.01) * 1.2)));
    var rs = o.radialSegments || 16, r = o.radius || 0.01;
    var geo = new THREE.TubeGeometry(c, ts, r, rs, false);
    var m = o.material || mat('clay');
    var mesh = new THREE.Mesh(geo, m); mesh.name = 'curve';
    var capGeo = new THREE.SphereGeometry(r, rs, Math.max(8, rs / 2));
    var head = new THREE.Mesh(capGeo, m), tail = new THREE.Mesh(capGeo, m);
    head.name = 'head'; tail.name = 'tail';
    tail.position.copy(c.getPointAt(0));
    mesh.add(head, tail);
    mesh.castShadow = head.castShadow = tail.castShadow = o.castShadow !== false;
    var prog = 1;
    function setProgress(k) {
      prog = clamp(k, 0, 1);
      var segs = Math.round(prog * ts);
      geo.setDrawRange(0, segs * rs * 6);
      head.position.copy(c.getPointAt(segs / ts));
      head.visible = tail.visible = prog > 0;
      mesh.visible = prog > 0 || o.keepVisible === true;
    }
    mesh.userData = {
      curve: c, segments: ts,
      setProgress: setProgress,
      getProgress: function () { return prog; },
      pointAt: function (k, target) { return c.getPointAt(clamp(k, 0, 1), target || new THREE.Vector3()); },
      dispose: function () { geo.dispose(); capGeo.dispose(); if (!o.material) m.dispose(); }
    };
    mesh.setProgress = setProgress;
    setProgress(o.progress == null ? 1 : o.progress);
    return mesh;
  }

  // =============================================================================================
  // register
  // =============================================================================================
  MODELS.window = windowModel;
  MODELS.uiWindow = windowModel;
  MODELS.editorWindow = function (o) { o = Object.assign({}, o || {}); o.kind = 'editor'; return windowModel(o); };
  MODELS.inspectorPanel = function (o) { o = Object.assign({}, o || {}); o.kind = 'inspector'; return windowModel(o); };
  MODELS.codeWindow = function (o) { o = Object.assign({}, o || {}); o.kind = 'code'; return windowModel(o); };
  MODELS.filesWindow = function (o) { o = Object.assign({}, o || {}); o.kind = 'files'; return windowModel(o); };
  MODELS.menu = menuModel;
  MODELS.laptop = laptop;
  MODELS.wallDisplay = wallDisplay;
  MODELS.headset = headset;
  MODELS.curve = curve;
  MODELS.uiTexture = uiTexture;
  MODELS._interface = {
    slab: slab, roundedRectPts: roundedRectPts, squirclePts: squirclePts, roundedBox: roundedBox, bendY: bendY,
    sweep: sweep, merge: merge, tessellate: tessellate, roundedPlane: roundedPlane, studioEnv: studioEnv, kinds: Object.keys(KINDS)
  };
})();
