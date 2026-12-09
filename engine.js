/* ORB engine.
 * Implements docs/CONTRACT.md exactly. Everything a scene author needs beyond the
 * contract (gotchas, extra helpers, debug URLs) is in docs/ENGINE.md.
 * Plain browser JS, no modules. Depends on the global THREE (r128).
 */
(function () {
  'use strict';

  var THREE = window.THREE;
  var Q = new URLSearchParams(location.search);
  var TEST = Q.has('test');
  var AT = Q.has('at') ? Math.max(0, parseFloat(Q.get('at')) || 0) : null;
  var REDUCED = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  var STAGE_W = 1920, STAGE_H = 1080, GUTTER = 16;
  var SKETCH = '#7cc4ff';
  var DEFAULT_OMEGA = 3.1;          // camera spring stiffness (rad/s): ~1.5 s to settle a big move
  var MORPH_POINTS = 6000;          // per side, beat-to-beat morph

  var ORB = window.ORB = {
    THREE: THREE, models: {}, beats: {}, script: {}, contexts: {},
    settling: false, frozen: false, time: 0, reducedMotion: REDUCED, test: TEST
  };

  if (!THREE) {
    console.error('[ORB] three.js did not load; nothing will render.');
    ORB.registerBeat = function () {}; ORB.start = function () {};
    return;
  }

  /* ------------------------------------------------------------------ *
   * Renderer, world, camera
   * ------------------------------------------------------------------ */
  var canvas = document.getElementById('gl');
  if (!canvas) { canvas = document.createElement('canvas'); canvas.id = 'gl'; document.body.prepend(canvas); }
  var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: false, stencil: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setClearColor(0x000000, 1);

  var world = new THREE.Scene();
  world.name = 'world';
  var camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.05, 500);
  camera.position.set(0, 1.4, 7);
  world.add(camera);

  ORB.renderer = renderer; ORB.world = world; ORB.camera = camera;

  /* ------------------------------------------------------------------ *
   * Utilities
   * ------------------------------------------------------------------ */
  var util = ORB.util = {};
  util.clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  util.lerp = function (a, b, k) { return a + (b - a) * k; };
  util.ease = function (k) { k = util.clamp(k, 0, 1); var i = 1 - k; return 1 - i * i * i; };
  util.easeInOut = function (k) { k = util.clamp(k, 0, 1); return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; };
  util.approach = function (v, goal, dt, rate) { return v + (goal - v) * (1 - Math.exp(-(rate == null ? 6 : rate) * dt)); };
  util.smoothstep = function (a, b, x) { var k = util.clamp((x - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); };
  /* eased 0..1 progress of a window that starts at t0 and lasts dur (handy inside update(t)) */
  util.span = function (t, t0, dur, fn) { return (fn || util.ease)((t - t0) / (dur || 1)); };
  util.rng = function (seed) {
    var s = (seed == null ? 1337 : seed) >>> 0;
    return function () { s = (s + 0x6D2B79F5) >>> 0; var t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  };
  /* sRGB hex/CSS colour -> THREE.Color in linear space (r128 treats material colours as linear) */
  util.color = function (c) { return new THREE.Color(c).convertSRGBToLinear(); };

  function toV3(v, out) {
    out = out || new THREE.Vector3();
    if (!v) return out;
    if (v.isVector3) return out.copy(v);
    return out.set(v[0] || 0, v[1] || 0, v[2] || 0);
  }

  /* ---- opacity with per-root material clones (restored at o = 1) ---- */
  function cloneMat(m) {
    var c = m.clone();
    c.onBeforeCompile = m.onBeforeCompile;          // r128 clone() drops it
    if (m.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey) c.customProgramCacheKey = m.customProgramCacheKey;
    return c;
  }
  function applyOpacity(c, m, o) {
    c.opacity = (m.opacity == null ? 1 : m.opacity) * o;
    c.transparent = true;
    c.visible = m.visible && o > 0.004;
    c.depthWrite = m.depthWrite && o > 0.6;
    if (m.color && c.color) c.color.copy(m.color);
    if (m.emissive && c.emissive) { c.emissive.copy(m.emissive); c.emissiveIntensity = m.emissiveIntensity; }
    if (m.uniforms && c.uniforms) {
      for (var k in m.uniforms) {
        if (k === 'uOpacity' || k === 'opacity') c.uniforms[k].value = (m.uniforms[k].value == null ? 1 : m.uniforms[k].value) * o;
        else c.uniforms[k] = m.uniforms[k];
      }
    }
  }
  util.setOpacity = function (root, o) {
    if (!root) return;
    o = util.clamp(o, 0, 1);
    var cache = root.userData._orbClones || (root.userData._orbClones = new Map());
    root.traverse(function (n) {
      if (!n.material || n.userData.orbOverlay) return;
      var orig = n.userData._orbMat;
      if (o >= 0.999) {
        if (orig) { n.material = orig; n.userData._orbMat = null; }
        return;
      }
      if (!orig) {
        orig = n.userData._orbMat = n.material;
        var get = function (m) { var c = cache.get(m); if (!c) { c = cloneMat(m); cache.set(m, c); } return c; };
        n.material = Array.isArray(orig) ? orig.map(get) : get(orig);
      }
      if (Array.isArray(orig)) for (var i = 0; i < orig.length; i++) applyOpacity(n.material[i], orig[i], o);
      else applyOpacity(n.material, orig, o);
    });
  };

  /* ---- area-weighted surface sampling (world space) ---- */
  var _v = new THREE.Vector3(), _im = new THREE.Matrix4();
  var _scratch = { triV: new Float32Array(9 * 65536), cumA: new Float64Array(65537), wp: new Float32Array(3 * 65536) };
  function collectMeshes(root, out) {
    (function walk(o) {
      if (!o.visible || (o.userData && o.userData.morph === false) || o.userData.orbOverlay) return;
      if (o.isMesh && o.geometry && o.geometry.attributes && o.geometry.attributes.position) {
        var mats = Array.isArray(o.material) ? o.material : [o.material];
        var ok = mats.some(function (m) {
          return m && m.visible !== false && !m.isShadowMaterial && m.colorWrite !== false && !(m.transparent && m.opacity < 0.02);
        });
        if (ok) out.push(o);
      }
      for (var i = 0; i < o.children.length; i++) walk(o.children[i]);
    })(root);
    return out;
  }
  util.samplePoints = function (root, n, opts) {
    opts = opts || {};
    n = Math.max(0, n | 0);
    var out = new Float32Array(n * 3);
    if (!root || !n) return out;
    root.updateMatrixWorld(true);
    var meshes = collectMeshes(root, []);
    // world-space triangles of every visible mesh (and instance), in reused scratch buffers
    var total = 0, triN = 0;
    var triV = _scratch.triV, cumA = _scratch.cumA;
    function grow() {
      var nv = new Float32Array(triV.length * 2); nv.set(triV); triV = _scratch.triV = nv;
      var nc = new Float64Array(triV.length / 9 + 1); nc.set(cumA); cumA = _scratch.cumA = nc;
    }
    var a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), ab = new THREE.Vector3(), ac = new THREE.Vector3();
    meshes.forEach(function (mesh) {
      var g = mesh.geometry, pos = g.attributes.position, idx = g.index;
      var count = idx ? idx.count : pos.count;
      var mats = [];
      if (mesh.isInstancedMesh) {
        for (var i = 0; i < mesh.count; i++) { mesh.getMatrixAt(i, _im); mats.push(new THREE.Matrix4().multiplyMatrices(mesh.matrixWorld, _im)); }
      } else mats.push(mesh.matrixWorld);
      // world positions once per matrix
      mats.forEach(function (M) {
        if (_scratch.wp.length < pos.count * 3) _scratch.wp = new Float32Array(pos.count * 3 * 2);
        var wp = _scratch.wp, e = M.elements, src = pos.array, st = pos.itemSize, stride = pos.isInterleavedBufferAttribute ? pos.data.stride : st, off = pos.isInterleavedBufferAttribute ? pos.offset : 0;
        if (pos.isInterleavedBufferAttribute) src = pos.data.array;
        for (var v = 0; v < pos.count; v++) {
          var x = src[v * stride + off], y = src[v * stride + off + 1], z = src[v * stride + off + 2];
          wp[v * 3] = e[0] * x + e[4] * y + e[8] * z + e[12];
          wp[v * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
          wp[v * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
        }
        for (var t = 0; t + 2 < count; t += 3) {
          var i0 = idx ? idx.getX(t) : t, i1 = idx ? idx.getX(t + 1) : t + 1, i2 = idx ? idx.getX(t + 2) : t + 2;
          a.set(wp[i0 * 3], wp[i0 * 3 + 1], wp[i0 * 3 + 2]);
          b.set(wp[i1 * 3], wp[i1 * 3 + 1], wp[i1 * 3 + 2]);
          c.set(wp[i2 * 3], wp[i2 * 3 + 1], wp[i2 * 3 + 2]);
          var area = ab.subVectors(b, a).cross(ac.subVectors(c, a)).length() * 0.5;
          if (!(area > 1e-12)) continue;
          if ((triN + 1) * 9 > triV.length) grow();
          var o9 = triN * 9;
          triV[o9] = a.x; triV[o9 + 1] = a.y; triV[o9 + 2] = a.z;
          triV[o9 + 3] = b.x; triV[o9 + 4] = b.y; triV[o9 + 5] = b.z;
          triV[o9 + 6] = c.x; triV[o9 + 7] = c.y; triV[o9 + 8] = c.z;
          total += area; cumA[triN] = total; triN++;
        }
      });
    });
    var rnd = util.rng(opts.seed == null ? 7 : opts.seed);
    if (triN === 0 || total <= 0) {
      // no surfaces: fall back to the vertices of Points / Lines in the subtree
      var verts = [];
      root.traverse(function (o) {
        if (!(o.isPoints || o.isLine) || !o.visible || !o.geometry || !o.geometry.attributes.position) return;
        var p = o.geometry.attributes.position, dr = o.geometry.drawRange, end = Math.min(p.count, dr.start + dr.count);
        for (var i = dr.start; i < end; i++) { _v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); verts.push(_v.x, _v.y, _v.z); }
      });
      if (!verts.length) return new Float32Array(0);
      var vc = verts.length / 3;
      for (var j = 0; j < n; j++) { var k = (rnd() * vc) | 0; out[j * 3] = verts[k * 3]; out[j * 3 + 1] = verts[k * 3 + 1]; out[j * 3 + 2] = verts[k * 3 + 2]; }
      return out;
    }
    // stratified area-weighted pick, uniform inside each triangle
    for (var s = 0; s < n; s++) {
      var u = (s + rnd()) / n * total;
      var lo = 0, hi = triN - 1;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (cumA[mid] < u) lo = mid + 1; else hi = mid; }
      var r1 = rnd(), r2 = rnd();
      if (r1 + r2 > 1) { r1 = 1 - r1; r2 = 1 - r2; }
      var q = lo * 9, w0 = 1 - r1 - r2;
      out[s * 3] = triV[q] * w0 + triV[q + 3] * r1 + triV[q + 6] * r2;
      out[s * 3 + 1] = triV[q + 1] * w0 + triV[q + 4] * r1 + triV[q + 7] * r2;
      out[s * 3 + 2] = triV[q + 2] * w0 + triV[q + 5] * r1 + triV[q + 8] * r2;
    }
    // shuffle so any prefix is an even sample
    for (var z = n - 1; z > 0; z--) {
      var y = (rnd() * (z + 1)) | 0;
      for (var e = 0; e < 3; e++) { var tmp = out[z * 3 + e]; out[z * 3 + e] = out[y * 3 + e]; out[y * 3 + e] = tmp; }
    }
    return out;
  };

  /* ---- textures, floors, shadows ---- */
  util.canvasTexture = function (w, h, draw) {
    var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    var cx = cv.getContext('2d');
    if (draw) draw(cx, w, h);
    var tex = new THREE.CanvasTexture(cv);
    tex.encoding = THREE.sRGBEncoding;
    tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    tex.userData = tex.userData || {}; tex.userData.canvas = cv;
    tex.redraw = function (fn) { if (fn) fn(cx, w, h); tex.needsUpdate = true; };
    return tex;
  };
  util.shadowFloor = function (y, opts) {
    opts = opts || {};
    var size = opts.size || 80;
    var m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.ShadowMaterial({ opacity: opts.opacity == null ? 0.42 : opts.opacity }));
    m.rotation.x = -Math.PI / 2; m.position.y = y || 0;
    m.receiveShadow = true; m.userData.morph = false; m.name = 'shadowFloor';
    return m;
  };
  /* A dark matte floor disc that fades into the void, so shadows have something to land on
   * (on pure black, a shadow on an invisible ShadowMaterial floor can't be seen). */
  var _floorAlpha = null;
  util.floor = function (radius, opts) {
    opts = opts || {};
    if (!_floorAlpha) {
      _floorAlpha = util.canvasTexture(512, 512, function (cx, W, H) {
        var g = cx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, W / 2);
        g.addColorStop(0, '#fff'); g.addColorStop(0.35, '#e0e0e0'); g.addColorStop(0.7, '#4a4a4a'); g.addColorStop(1, '#000');
        cx.fillStyle = g; cx.fillRect(0, 0, W, H);
      });
      _floorAlpha.encoding = THREE.LinearEncoding;
    }
    // Lambert on purpose: no grazing specular, so the floor stays a whisper and only shadows read
    var m = new THREE.Mesh(new THREE.CircleGeometry(radius || 3, 96), new THREE.MeshLambertMaterial({
      color: util.color(opts.color || '#1c1c1e'), alphaMap: _floorAlpha, transparent: true, depthWrite: false
    }));
    m.rotation.x = -Math.PI / 2; m.position.y = opts.y || 0;
    m.receiveShadow = true; m.renderOrder = -2; m.userData.morph = false; m.name = 'floor';
    return m;
  };
  var _contactTex = null;
  util.contactShadow = function (w, d, opts) {
    opts = opts || {};
    if (!_contactTex) {
      _contactTex = util.canvasTexture(256, 256, function (cx, W, H) {
        var g = cx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, W / 2);
        g.addColorStop(0, 'rgba(0,0,0,1)'); g.addColorStop(0.35, 'rgba(0,0,0,0.62)');
        g.addColorStop(0.7, 'rgba(0,0,0,0.18)'); g.addColorStop(1, 'rgba(0,0,0,0)');
        cx.fillStyle = g; cx.fillRect(0, 0, W, H);
      });
      _contactTex.encoding = THREE.LinearEncoding;
    }
    var m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({ map: _contactTex, color: 0x000000, transparent: true, opacity: opts.opacity == null ? 0.6 : opts.opacity, depthWrite: false, toneMapped: false }));
    m.rotation.x = -Math.PI / 2; m.position.y = opts.y == null ? 0.002 : opts.y;
    m.userData.morph = false; m.renderOrder = -1; m.name = 'contactShadow';
    return m;
  };
  util.shadows = function (obj, cast, receive) {
    obj.traverse(function (o) { if (o.isMesh) { o.castShadow = cast !== false; o.receiveShadow = receive !== false; } });
    return obj;
  };
  util.dispose = function (obj) {
    if (!obj) return;
    obj.traverse(function (o) {
      if (o.geometry) o.geometry.dispose();
      var ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
      ms.forEach(function (m) { if (m && m.dispose) m.dispose(); });
    });
    if (obj.parent) obj.parent.remove(obj);
  };

  /* ---- geometry ---- */
  /* Box with truly rounded edges and corners. Vertices sit on the arcs at even angles
   * (seg per 45°, so 2*seg per edge quarter-round); flat faces are a single quad, so
   * cost doesn't grow with size. Normals are analytic (exact, no seams). */
  util.roundedBox = function (w, h, d, r, seg) {
    w = w || 1; h = h || 1; d = d || 1;
    seg = Math.max(1, Math.round(seg == null ? 4 : seg));
    var half = [w / 2, h / 2, d / 2];
    r = Math.max(0, Math.min(r == null ? Math.min(w, h, d) * 0.1 : r, half[0], half[1], half[2]));
    if (r < 1e-6) return new THREE.BoxGeometry(w, h, d);
    var inner = [half[0] - r, half[1] - r, half[2] - r];
    function coords(ax) {
      var L = [], hi = inner[ax], k;
      for (k = seg; k >= 1; k--) L.push(-hi - r * Math.tan(k * Math.PI / 4 / seg));
      L.push(-hi);
      if (hi > 1e-7) L.push(hi);
      for (k = 1; k <= seg; k++) L.push(hi + r * Math.tan(k * Math.PI / 4 / seg));
      return L;
    }
    var C = [coords(0), coords(1), coords(2)];
    var P = [], N = [], UV = [], I = [];
    var p = [0, 0, 0], q = [0, 0, 0];
    for (var a = 0; a < 3; a++) {
      var u = (a + 1) % 3, v = (a + 2) % 3;
      for (var s = -1; s <= 1; s += 2) {
        var base = P.length / 3, Lu = C[u], Lv = C[v];
        for (var j = 0; j < Lv.length; j++) {
          for (var i = 0; i < Lu.length; i++) {
            p[a] = s * half[a]; p[u] = Lu[i]; p[v] = Lv[j];
            for (var e = 0; e < 3; e++) q[e] = Math.max(-inner[e], Math.min(inner[e], p[e]));
            var nx = p[0] - q[0], ny = p[1] - q[1], nz = p[2] - q[2];
            var len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
            nx /= len; ny /= len; nz /= len;
            P.push(q[0] + nx * r, q[1] + ny * r, q[2] + nz * r);
            N.push(nx, ny, nz);
            UV.push((Lu[i] + half[u]) / (2 * half[u]), (Lv[j] + half[v]) / (2 * half[v]));
          }
        }
        var nu = Lu.length;
        for (j = 0; j < Lv.length - 1; j++) {
          for (i = 0; i < nu - 1; i++) {
            var i0 = base + j * nu + i, i1 = i0 + 1, i2 = i0 + nu + 1, i3 = i0 + nu;
            if (s > 0) I.push(i0, i1, i2, i0, i2, i3); else I.push(i0, i2, i1, i0, i3, i2);
          }
        }
      }
    }
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
    g.setIndex(I);
    g.computeBoundingSphere();
    return g;
  };

  util.roundedRectShape = function (w, h, r) {
    var x = -w / 2, y = -h / 2;
    r = Math.max(0, Math.min(r || 0, w / 2, h / 2));
    var s = new THREE.Shape();
    s.moveTo(x + r, y);
    s.lineTo(x + w - r, y); s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
    s.lineTo(x + w, y + h - r); s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
    s.lineTo(x + r, y + h); s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
    s.lineTo(x, y + r); s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
    return s;
  };

  /* Smooth normals across shared positions, keeping edges sharper than `crease` degrees hard.
   * Use on ExtrudeGeometry / merged shapes whose computed normals come out faceted. */
  util.creaseNormals = function (geo, crease) {
    var g = geo.index ? geo.toNonIndexed() : geo;
    var pos = g.attributes.position, n = pos.count, cosC = Math.cos((crease == null ? 40 : crease) * Math.PI / 180);
    var faceN = new Float32Array(n * 3), unitN = new Float32Array(n * 3);
    var A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), t1 = new THREE.Vector3(), t2 = new THREE.Vector3();
    var i, k;
    for (i = 0; i + 2 < n; i += 3) {
      A.fromBufferAttribute(pos, i); B.fromBufferAttribute(pos, i + 1); C.fromBufferAttribute(pos, i + 2);
      t1.subVectors(B, A).cross(t2.subVectors(C, A));          // length = 2 × area (area weighting)
      var len = t1.length() || 1;
      for (k = 0; k < 3; k++) {
        var o = (i + k) * 3;
        faceN[o] = t1.x; faceN[o + 1] = t1.y; faceN[o + 2] = t1.z;
        unitN[o] = t1.x / len; unitN[o + 1] = t1.y / len; unitN[o + 2] = t1.z / len;
      }
    }
    var map = new Map(), q = 1e4;
    for (i = 0; i < n; i++) {
      var key = Math.round(pos.getX(i) * q) + '_' + Math.round(pos.getY(i) * q) + '_' + Math.round(pos.getZ(i) * q);
      var arr = map.get(key); if (!arr) map.set(key, arr = []); arr.push(i);
    }
    var out = new Float32Array(n * 3);
    map.forEach(function (list) {
      for (var a = 0; a < list.length; a++) {
        var vi = list[a] * 3, x = 0, y = 0, z = 0;
        for (var b = 0; b < list.length; b++) {
          var vj = list[b] * 3;
          if (unitN[vi] * unitN[vj] + unitN[vi + 1] * unitN[vj + 1] + unitN[vi + 2] * unitN[vj + 2] >= cosC) { x += faceN[vj]; y += faceN[vj + 1]; z += faceN[vj + 2]; }
        }
        var l = Math.sqrt(x * x + y * y + z * z) || 1;
        out[vi] = x / l; out[vi + 1] = y / l; out[vi + 2] = z / l;
      }
    });
    g.setAttribute('normal', new THREE.BufferAttribute(out, 3));
    return g;
  };

  /* Slab with large rounded corners in the w×h plane and a small rounded bevel on its
   * edges (phones, screens, panels, tablets). Centred, facing +z. */
  util.roundedSlab = function (w, h, d, r, bevel, seg) {
    bevel = Math.max(0.0001, Math.min(bevel == null ? d * 0.3 : bevel, d / 2 - 1e-4, Math.min(w, h) / 4));
    var shape = util.roundedRectShape(w - 2 * bevel, h - 2 * bevel, Math.max(0, (r || 0) - bevel));
    var depth = Math.max(1e-4, d - 2 * bevel);
    var g = new THREE.ExtrudeGeometry(shape, { depth: depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 5, curveSegments: seg || 12 });
    g.translate(0, 0, -depth / 2);
    g = util.creaseNormals(g, 50);
    g.computeBoundingSphere();
    return g;
  };

  /* project a world point into 1920×1080 stage px (for labels that track 3D) */
  var _p = new THREE.Vector3();
  util.toStage = function (v) {
    toV3(v, _p).project(camera);
    var x = (_p.x * 0.5 + 0.5) * view.W, y = (-_p.y * 0.5 + 0.5) * view.H;
    return { x: (x - view.ox) / view.s, y: (y - view.oy) / view.s, visible: _p.z > -1 && _p.z < 1 };
  };

  /* ------------------------------------------------------------------ *
   * Materials
   * ------------------------------------------------------------------ */
  function sketchShader(shader) {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vOrbN;\nvarying vec3 vOrbV;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n\tvOrbN = normalize( normalMatrix * normal );\n\tvOrbV = -mvPosition.xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vOrbN;\nvarying vec3 vOrbV;')
      .replace('#include <tonemapping_fragment>',
        '\tfloat orbF = 1.0 - abs( dot( normalize( vOrbN ), normalize( vOrbV ) ) );\n' +
        '\tgl_FragColor.a *= mix( 0.5, 1.85, orbF * orbF );\n' +
        '\tgl_FragColor.rgb = mix( gl_FragColor.rgb, vec3( 1.0 ), pow( orbF, 5.0 ) * 0.22 );\n' +
        '#include <tonemapping_fragment>');
  }
  var mats = ORB.mats = {
    clay: function () { return new THREE.MeshStandardMaterial({ color: util.color('#ebe7e1'), roughness: 0.8, metalness: 0, envMapIntensity: 0.32 }); },
    sketch: function () {
      var m = new THREE.MeshBasicMaterial({ color: util.color(SKETCH), transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
      m.onBeforeCompile = sketchShader; m.userData.orbSketch = true;
      return m;
    },
    line: function () { return new THREE.LineBasicMaterial({ color: util.color(SKETCH), transparent: true, opacity: 0.9, toneMapped: false }); },
    dark: function () { return new THREE.MeshStandardMaterial({ color: util.color('#1c1c1e'), roughness: 0.5, metalness: 0, envMapIntensity: 0.9 }); },
    metal: function () { return new THREE.MeshStandardMaterial({ color: util.color('#a1a1a6'), roughness: 0.35, metalness: 0.8, envMapIntensity: 1.0 }); },
    screen: function (texture) { return new THREE.MeshBasicMaterial({ map: texture || null, toneMapped: false }); }
  };

  /* Studio environment for PBR reflections: black room with a few soft boxes. Reflection only;
   * world.background stays black. */
  (function buildEnvironment() {
    try {
      var env = new THREE.Scene();
      env.add(new THREE.Mesh(new THREE.SphereGeometry(20, 32, 16), new THREE.MeshBasicMaterial({ color: 0x020202, side: THREE.BackSide })));
      function box(w, h, intensity, x, y, z) {
        var m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1, 1).multiplyScalar(intensity), side: THREE.DoubleSide }));
        m.position.set(x, y, z); m.lookAt(0, 0, 0); env.add(m);
      }
      box(10, 6, 2.6, 0, 12, 1.5);     // overhead soft box
      box(3, 9, 1.5, -11, 3, 5);       // key-side strip
      box(2.5, 9, 1.8, 10, 4, -7);     // rim strip, behind right
      box(2.5, 9, 0.9, -9, 4, -9);     // rim strip, behind left
      box(9, 1.6, 0.35, 0, 1, 12);     // low front fill
      box(4, 8, 2.8, 11, 2.5, 5);      // fill strip, front right: the key's shadow side reads as form, not a void
      var pm = new THREE.PMREMGenerator(renderer);
      world.environment = pm.fromScene(env, 0.04).texture;
      pm.dispose();
    } catch (e) { console.warn('[ORB] environment failed', e); }
  })();

  /* ------------------------------------------------------------------ *
   * Light rig: key (shadows) + rim + low hemisphere. Reset on every beat enter.
   * ------------------------------------------------------------------ */
  var rig = new THREE.Group(); rig.name = 'rig';
  var key = new THREE.DirectionalLight(0xfff5ec, 2.1);
  var rim = new THREE.DirectionalLight(0xe8efff, 1.6);
  var hemi = new THREE.HemisphereLight(0xffffff, 0x1a1a1a, 0.28);
  var rigTarget = new THREE.Object3D(); rigTarget.name = 'rigTarget';
  key.target = rigTarget; rim.target = rigTarget;
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.bias = -0.00025; key.shadow.normalBias = 0.02;
  rig.add(key, rim, hemi, rigTarget);
  world.add(rig);
  /* A side key, low on fill: clay cylinders get real falloff (lit side ~215/255, shadow side
   * ~100) instead of sitting flat at the albedo, which also leaves an emissive shade headroom to
   * visibly brighten when a lamp turns on. Scenes that scale the rig read ORB.rig.defaults. */
  var RIG_DEFAULT = {
    keyDir: new THREE.Vector3(-1.0, 0.8, 0.4).normalize(), rimDir: new THREE.Vector3(0.8, 0.5, -1).normalize(),
    key: 1.1, rim: 1.5, hemi: 0.05, keyColor: 0xfff5ec, rimColor: 0xe8efff
  };
  rig.key = key; rig.rim = rim; rig.hemi = hemi; rig.target = rigTarget; rig.defaults = RIG_DEFAULT;
  /* keyDir / rimDir are defined for a camera looking down -z. With rig.follow on (default) the
   * rig turns with the camera's azimuth (eased), so every camera angle gets a front-left key and a
   * back rim, like a product shot. Set ORB.rig.follow = false in enter() for a world-fixed sun. */
  rig.keyDir = RIG_DEFAULT.keyDir.clone(); rig.rimDir = RIG_DEFAULT.rimDir.clone();
  rig.follow = true; rig.azimuth = 0; rig.goalAzimuth = 0;
  rig.center = new THREE.Vector3(0, 0.6, 0); rig.radius = 5;
  var _kd = new THREE.Vector3(), _rd = new THREE.Vector3(), _yAxis = new THREE.Vector3(0, 1, 0);
  rig.place = function () {
    var a = rig.follow ? rig.azimuth : 0, c = rig.center, R = rig.radius;
    _kd.copy(rig.keyDir).applyAxisAngle(_yAxis, a); _rd.copy(rig.rimDir).applyAxisAngle(_yAxis, a);
    var dist = R * 3 + 10;
    rigTarget.position.copy(c);
    key.position.copy(c).addScaledVector(_kd, dist);
    rim.position.copy(c).addScaledVector(_rd, dist);
    var sc = key.shadow.camera;
    sc.left = -R; sc.right = R; sc.top = R; sc.bottom = -R;
    sc.near = Math.max(0.1, dist - R * 2.5); sc.far = dist + R * 2.5;
    sc.updateProjectionMatrix();
    rig.updateMatrixWorld(true);
  };
  rig.focus = function (center, radius) {
    toV3(center, rig.center); rig.radius = Math.max(0.5, radius || 4);
    rig.place();
  };
  rig.aim = function (pos, look, instant) {
    var p = toV3(pos), l = toV3(look);
    var a = Math.atan2(p.x - l.x, p.z - l.z);
    // keep the goal on the near side of the current angle so it eases the short way round
    while (a - rig.azimuth > Math.PI) a -= Math.PI * 2;
    while (a - rig.azimuth < -Math.PI) a += Math.PI * 2;
    rig.goalAzimuth = a;
    if (instant) { rig.azimuth = a; rig.place(); }
  };
  rig.update = function (dt) {
    if (!rig.follow || dt <= 0) return;
    var d = rig.goalAzimuth - rig.azimuth;
    if (Math.abs(d) < 1e-4) return;
    rig.azimuth += d * (1 - Math.exp(-cam.omega * 0.85 * dt));
    rig.place();
  };
  rig.reset = function () {
    rig.keyDir.copy(RIG_DEFAULT.keyDir); rig.rimDir.copy(RIG_DEFAULT.rimDir);
    key.intensity = RIG_DEFAULT.key; rim.intensity = RIG_DEFAULT.rim; hemi.intensity = RIG_DEFAULT.hemi;
    key.color.setHex(RIG_DEFAULT.keyColor); rim.color.setHex(RIG_DEFAULT.rimColor);
    key.castShadow = true; rig.visible = true; rig.follow = true;
  };
  rig.focus([0, 0.6, 0], 5);
  ORB.rig = rig;

  /* ------------------------------------------------------------------ *
   * Stage (1920×1080 overlay) and view mapping
   * ------------------------------------------------------------------ */
  var stage = document.getElementById('stage');
  if (!stage) { stage = document.createElement('div'); stage.id = 'stage'; document.body.appendChild(stage); }
  var view = { W: 1, H: 1, s: 1, ox: 0, oy: 0 };
  ORB.view = view;
  function layout() {
    var W = Math.max(1, window.innerWidth), H = Math.max(1, window.innerHeight);
    var s = Math.max(0.05, Math.min((W - GUTTER * 2) / STAGE_W, H / STAGE_H));
    view.W = W; view.H = H; view.s = s;
    view.ox = (W - STAGE_W * s) / 2; view.oy = (H - STAGE_H * s) / 2;
    stage.style.transform = 'translate(' + view.ox + 'px,' + view.oy + 'px) scale(' + s + ')';
    var pr = Math.min(window.devicePixelRatio || 1, 2);
    if (pr !== renderer.getPixelRatio()) {
      renderer.setPixelRatio(pr);
      // point shaders size their sprites in device px: carry the new ratio to every uPR uniform
      world.traverse(function (o) {
        var ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
        ms.forEach(function (m) { if (m && m.uniforms && m.uniforms.uPR) m.uniforms.uPR.value = pr; });
      });
    }
    renderer.setSize(W, H);
    camera.aspect = W / H;
    applyFov();
  }
  /* The design fov describes the stage's height. The canvas is full-bleed, so we widen the
   * real fov until the stage rect maps exactly onto the 16:9 design frame: 3D and overlay
   * text line up at any window size, and the 3D simply continues past the stage edges. */
  function applyFov() {
    var f = cam.fov * Math.PI / 180;
    camera.fov = 2 * Math.atan(Math.tan(f / 2) * view.H / (STAGE_H * view.s)) * 180 / Math.PI;
    camera.updateProjectionMatrix();
  }

  /* ------------------------------------------------------------------ *
   * Camera: critically damped spring on position, look target and fov
   * ------------------------------------------------------------------ */
  var cam = ORB.cam = {
    pos: new THREE.Vector3(0, 1.4, 7), look: new THREE.Vector3(0, 0.8, 0), fov: 30,
    vPos: new THREE.Vector3(), vLook: new THREE.Vector3(), vFov: 0,
    goal: { pos: new THREE.Vector3(0, 1.4, 7), look: new THREE.Vector3(0, 0.8, 0), fov: 30 },
    omega: DEFAULT_OMEGA, drift: 0, up: new THREE.Vector3(0, 1, 0)
  };
  cam.set = function (t, o) {
    if (!t) return;
    if (t.pos) toV3(t.pos, cam.goal.pos);
    if (t.look) toV3(t.look, cam.goal.look);
    if (t.fov) cam.goal.fov = t.fov;
    cam.omega = t.omega || DEFAULT_OMEGA;
    cam.drift = t.drift || 0;
    if ((o && o.instant) || ORB.settling) cam.snap();
  };
  cam.snap = function () {
    cam.pos.copy(cam.goal.pos); cam.look.copy(cam.goal.look); cam.fov = cam.goal.fov;
    cam.vPos.set(0, 0, 0); cam.vLook.set(0, 0, 0); cam.vFov = 0;
    applyCamera();
  };
  cam.get = function () { return { pos: cam.pos.toArray(), look: cam.look.toArray(), fov: cam.fov }; };
  function spring1(x, v, g, w, dt) {
    var d = x - g, e = Math.exp(-w * dt), k = v + w * d;
    return [g + (d + k * dt) * e, (v - w * k * dt) * e];
  }
  function springV(x, v, g, w, dt) {
    var r;
    r = spring1(x.x, v.x, g.x, w, dt); x.x = r[0]; v.x = r[1];
    r = spring1(x.y, v.y, g.y, w, dt); x.y = r[0]; v.y = r[1];
    r = spring1(x.z, v.z, g.z, w, dt); x.z = r[0]; v.z = r[1];
  }
  var _drift = new THREE.Vector3();
  function applyCamera() {
    camera.position.copy(cam.pos);
    if (cam.drift) {
      var t = ORB.time;
      _drift.set(Math.sin(t * 0.21) * cam.drift, Math.sin(t * 0.17 + 1.3) * cam.drift * 0.55, Math.sin(t * 0.13 + 2.1) * cam.drift * 0.4);
      camera.position.add(_drift);
    }
    camera.up.copy(cam.up);
    camera.lookAt(cam.look);
    applyFov();
  }
  function camUpdate(dt) {
    if (dt > 0) {
      springV(cam.pos, cam.vPos, cam.goal.pos, cam.omega, dt);
      springV(cam.look, cam.vLook, cam.goal.look, cam.omega, dt);
      var r = spring1(cam.fov, cam.vFov, cam.goal.fov, cam.omega, dt); cam.fov = r[0]; cam.vFov = r[1];
    }
    applyCamera();
  }

  /* ------------------------------------------------------------------ *
   * Morph: sketch-blue points, GPU-interpolated along a gentle arc
   * ------------------------------------------------------------------ */
  var POINT_VS = [
    'attribute vec3 aFrom; attribute vec3 aCtrl; attribute float aDelay; attribute float aSeed;',
    'uniform float uT; uniform float uTravel; uniform float uSize; uniform float uPR; uniform float uRef;',
    'varying float vSeed; varying float vP;',
    'void main() {',
    '  float p = clamp((uT - aDelay) / uTravel, 0.0, 1.0);',
    '  float e = p < 0.5 ? 4.0 * p * p * p : 1.0 - pow(-2.0 * p + 2.0, 3.0) / 2.0;',
    '  vec3 a = mix(aFrom, aCtrl, e); vec3 b = mix(aCtrl, position, e);',
    '  vec4 mv = modelViewMatrix * vec4(mix(a, b, e), 1.0);',
    '  gl_Position = projectionMatrix * mv;',
    '  float att = clamp(uRef / max(-mv.z, 0.001), 0.55, 2.4);',
    '  gl_PointSize = uSize * uPR * att * (0.8 + 0.4 * aSeed);',
    '  vSeed = aSeed; vP = p;',
    '}'].join('\n');
  var POINT_FS = [
    'uniform vec3 uColor; uniform float uOpacity;',
    'varying float vSeed; varying float vP;',
    'void main() {',
    '  float d = length(gl_PointCoord - 0.5);',
    '  float a = 1.0 - smoothstep(0.30, 0.5, d);',
    '  if (a <= 0.0) discard;',
    '  vec3 c = mix(uColor, vec3(1.0), step(0.86, vSeed) * 0.45);',
    '  gl_FragColor = vec4(c, a * uOpacity * (0.84 + 0.16 * vSeed));',
    '}'].join('\n');

  function mortonOrder(arr, n) {
    var minx = Infinity, miny = Infinity, minz = Infinity, maxx = -Infinity, maxy = -Infinity, maxz = -Infinity, i;
    for (i = 0; i < n; i++) {
      var x = arr[i * 3], y = arr[i * 3 + 1], z = arr[i * 3 + 2];
      if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y; if (z < minz) minz = z; if (z > maxz) maxz = z;
    }
    var sx = 1023 / Math.max(1e-6, maxx - minx), sy = 1023 / Math.max(1e-6, maxy - miny), sz = 1023 / Math.max(1e-6, maxz - minz);
    function spread(v) { v &= 1023; v = (v | (v << 16)) & 0x030000FF; v = (v | (v << 8)) & 0x0300F00F; v = (v | (v << 4)) & 0x030C30C3; v = (v | (v << 2)) & 0x09249249; return v; }
    // pack (code, index) into one float64 and sort natively: no comparator, no garbage
    var keys = new Float64Array(n);
    for (i = 0; i < n; i++) {
      // y is the most significant axis so the overall structure maps bottom to bottom
      var code = spread(((arr[i * 3 + 1] - miny) * sy) | 0) * 4 + spread(((arr[i * 3] - minx) * sx) | 0) * 2 + spread(((arr[i * 3 + 2] - minz) * sz) | 0);
      keys[i] = code * 65536 + i;
    }
    keys.sort();
    var idx = new Uint32Array(n);
    for (i = 0; i < n; i++) idx[i] = keys[i] % 65536;
    return idx;
  }

  function makePoints(from, to, o) {
    o = o || {};
    var nf = (from.length / 3) | 0, nt = (to.length / 3) | 0;
    var n = Math.max(1, o.count || Math.max(nf, nt));
    var rnd = util.rng(o.seed == null ? 11 : o.seed);
    var A = new Float32Array(n * 3), B = new Float32Array(n * 3), i, k;
    var fi = o.match === false || !nf ? null : mortonOrder(from, nf);
    var ti = o.match === false || !nt ? null : mortonOrder(to, nt);
    for (i = 0; i < n; i++) {
      var f = nf ? (fi ? fi[Math.floor(i * nf / n)] : i % nf) : -1;
      var t = nt ? (ti ? ti[Math.floor(i * nt / n)] : i % nt) : -1;
      for (k = 0; k < 3; k++) {
        A[i * 3 + k] = f >= 0 ? from[f * 3 + k] : (t >= 0 ? to[t * 3 + k] : 0);
        B[i * 3 + k] = t >= 0 ? to[t * 3 + k] : A[i * 3 + k];
      }
    }
    var arc = o.arc == null ? 0.16 : o.arc, stagger = o.stagger == null ? 0.42 : o.stagger;
    var C = new Float32Array(n * 3), D = new Float32Array(n), S = new Float32Array(n);
    var miny = Infinity, maxy = -Infinity;
    for (i = 0; i < n; i++) { var yy = B[i * 3 + 1]; if (yy < miny) miny = yy; if (yy > maxy) maxy = yy; }
    for (i = 0; i < n; i++) {
      var ax = A[i * 3], ay = A[i * 3 + 1], az = A[i * 3 + 2], bx = B[i * 3], by = B[i * 3 + 1], bz = B[i * 3 + 2];
      var dx = bx - ax, dy = by - ay, dz = bz - az, len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      var side = (rnd() - 0.5) * 0.7, lift = arc * len * (0.75 + 0.5 * rnd());
      // sideways = horizontal perpendicular to the travel direction
      var hx = -dz, hz = dx, hl = Math.sqrt(hx * hx + hz * hz) || 1;
      C[i * 3] = (ax + bx) / 2 + hx / hl * side * arc * len;
      C[i * 3 + 1] = (ay + by) / 2 + lift;
      C[i * 3 + 2] = (az + bz) / 2 + hz / hl * side * arc * len;
      var sweep = maxy > miny ? (by - miny) / (maxy - miny) : 0.5;
      D[i] = stagger * (0.62 * sweep + 0.38 * rnd());
      S[i] = rnd();
    }
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(B, 3));
    g.setAttribute('aFrom', new THREE.BufferAttribute(A, 3));
    g.setAttribute('aCtrl', new THREE.BufferAttribute(C, 3));
    g.setAttribute('aDelay', new THREE.BufferAttribute(D, 1));
    g.setAttribute('aSeed', new THREE.BufferAttribute(S, 1));
    var duration = o.duration == null ? 1.6 : o.duration;
    var uniforms = {
      uT: { value: 0 }, uTravel: { value: Math.max(0.05, duration - stagger) },
      uSize: { value: o.size == null ? 2.7 : o.size }, uPR: { value: renderer.getPixelRatio() },
      uRef: { value: o.refDist || camera.position.distanceTo(cam.look) || 6 },
      uColor: { value: new THREE.Color(o.color || SKETCH) },   // raw sRGB on purpose (shader writes it unconverted)
      uOpacity: { value: 0 }
    };
    var mat = new THREE.ShaderMaterial({ uniforms: uniforms, vertexShader: POINT_VS, fragmentShader: POINT_FS, transparent: true, depthWrite: false, depthTest: true });
    var pts = new THREE.Points(g, mat);
    pts.frustumCulled = false; pts.renderOrder = 10; pts.name = 'orbMorphPoints';
    pts.userData.morph = false;
    (o.parent || world).add(pts);
    return {
      object: pts, uniforms: uniforms, duration: duration, from: A, to: B,
      dispose: function () { if (pts.parent) pts.parent.remove(pts); g.dispose(); mat.dispose(); }
    };
  }

  /* form/dissolve: the sketch-blue overlay that sits on the real meshes while they solidify */
  function formState(obj) {
    var st = { obj: obj, overlays: [], mat: mats.sketch() };
    st.mat.polygonOffset = true; st.mat.polygonOffsetFactor = -1; st.mat.polygonOffsetUnits = -1;
    st.mat.side = THREE.FrontSide; st.mat.opacity = 0;
    var list = collectMeshes(obj, []);
    list.forEach(function (m) {
      if (m.isSkinnedMesh || m.isInstancedMesh) return;
      var ov = new THREE.Mesh(m.geometry, st.mat);
      ov.userData.orbOverlay = true; ov.userData.morph = false; ov.renderOrder = 5;
      ov.raycast = function () {};
      m.add(ov); st.overlays.push(ov);
    });
    return st;
  }
  function formApply(st, k) {
    // k: 0 = nothing, 1 = solid. Sketch light rises first, the real material follows.
    var real = util.easeInOut((k - 0.16) / 0.84);
    util.setOpacity(st.obj, real);
    st.mat.opacity = 0.36 * (k < 0.22 ? util.ease(k / 0.22) : 1 - util.smoothstep(0.42, 1, k));
    if (k >= 1) formDone(st);
  }
  function formDone(st) {
    st.overlays.forEach(function (ov) { if (ov.parent) ov.parent.remove(ov); });
    st.overlays.length = 0;
    st.mat.dispose();
    util.setOpacity(st.obj, 1);
  }

  /* active morph handles, ticked by the frame loop */
  var handles = [];
  var curCtx = null;
  function register(h) {
    h.owner = curCtx; handles.push(h);
    if (ORB.settling) h.finish();
    return h;
  }
  function unregister(h) { var i = handles.indexOf(h); if (i >= 0) handles.splice(i, 1); }
  function tickHandles(dt) {
    for (var i = handles.length - 1; i >= 0; i--) { var h = handles[i]; if (h && h.tick) h.tick(dt); }
  }
  function finishOwned(ctx) {
    handles.slice().forEach(function (h) { if (h.owner === ctx) h.finish(); });
  }
  function promiseHandle(h) {
    h.ended = new Promise(function (res) { h._resolve = res; });
    return h;
  }

  /* Generic morph sequence: fromObj dissolves into points, points fly, toObj forms.
   * Any of fromObj/toObj may be null. Returns a controller (tick/finish). */
  function sequence(o) {
    var src = o.src, dst = o.dst;
    var flight = o.duration == null ? 1.6 : o.duration;
    var formDur = o.formDuration == null ? 0.8 : o.formDuration;
    var overlap = Math.min(flight * 0.35, 0.3);
    var formStart = Math.max(0, flight - overlap);
    var total = o.toObj ? formStart + formDur : flight + (o.fadeOut == null ? 0.5 : o.fadeOut);
    var P = makePoints(src, dst, { duration: flight, stagger: o.stagger, arc: o.arc, size: o.size, color: o.color, count: o.count, refDist: o.refDist, match: o.match });
    var fs = null, t = 0, done = false;
    if (o.toObj) { o.toObj.visible = false; }
    var c = {
      total: total, points: P,
      tick: function (dt) {
        if (done) return;
        t += dt; P.uniforms.uT.value = t;
        var pa = util.ease(t / 0.28);
        if (o.fromObj) {
          var k = util.clamp(t / (o.dissolve || 0.32), 0, 1);
          util.setOpacity(o.fromObj, 1 - util.ease(k));
          if (k >= 1) o.fromObj.visible = false;
        }
        if (o.toObj) {
          if (t >= formStart) {
            if (!fs) { o.toObj.visible = true; fs = formState(o.toObj); formApply(fs, 0); if (o.onForm) o.onForm(); }
            var f = util.clamp((t - formStart) / formDur, 0, 1);
            formApply(fs, f);
            pa *= 1 - util.smoothstep(0, 0.7, f);
          }
        } else if (t > flight) {
          pa *= 1 - util.smoothstep(flight, total, t);
        }
        if (o.alpha) pa = o.alpha(t / total, pa);
        P.uniforms.uOpacity.value = pa;
        if (o.onTick) o.onTick(t, total);
        if (t >= total) c.finish();
      },
      finish: function () {
        if (done) return; done = true;
        if (o.fromObj) { util.setOpacity(o.fromObj, 1); o.fromObj.visible = o.keepFrom ? true : false; }
        if (o.toObj) { o.toObj.visible = true; if (fs) formDone(fs); else util.setOpacity(o.toObj, 1); }
        P.dispose();
        if (o.onDone) o.onDone();
      }
    };
    return c;
  }

  function fallbackCloud(obj, n) {
    var c = new THREE.Vector3();
    if (obj) { new THREE.Box3().setFromObject(obj).getCenter(c); if (!isFinite(c.x)) c.set(0, 0, 0); }
    else c.copy(cam.look);
    var a = new Float32Array(n * 3), rnd = util.rng(5);
    for (var i = 0; i < n; i++) { a[i * 3] = c.x + (rnd() - 0.5) * 0.02; a[i * 3 + 1] = c.y + (rnd() - 0.5) * 0.02; a[i * 3 + 2] = c.z + (rnd() - 0.5) * 0.02; }
    return a;
  }
  function sampleVisible(obj, n) {
    var was = obj.visible; obj.visible = true;
    var a = util.samplePoints(obj, n);
    obj.visible = was;
    return a;
  }

  var morph = ORB.morph = {
    /* points from one world-space array to another */
    points: function (fromArray, toArray, opts) {
      opts = opts || {};
      var P = makePoints(fromArray, toArray, opts);
      var t = 0, arrived = false, done = false;
      var fadeOut = opts.hold ? Infinity : (opts.fadeOut == null ? 0.5 : opts.fadeOut);
      var h = promiseHandle({
        object: P.object, uniforms: P.uniforms, opacity: 1,
        tick: function (dt) {
          if (done) return;
          t += dt; P.uniforms.uT.value = t;
          var a = util.ease(t / 0.25);
          if (t > P.duration) {
            if (!arrived) { arrived = true; if (opts.onDone) opts.onDone(); }
            if (fadeOut !== Infinity) a *= 1 - util.clamp((t - P.duration) / Math.max(1e-3, fadeOut), 0, 1);
            if (t > P.duration + fadeOut) { h.finish(); return; }
          }
          P.uniforms.uOpacity.value = a * h.opacity;
        },
        finish: function () {
          if (done) return; done = true;
          if (!arrived) { arrived = true; if (opts.onDone) opts.onDone(); }
          P.dispose(); unregister(h); h._resolve();
        },
        cancel: function () { h.finish(); }
      });
      P.uniforms.uOpacity.value = 0;
      return register(h);
    },
    /* object -> points that drift a little and fade (object ends hidden) */
    dissolve: function (obj, opts) {
      opts = opts || {};
      var n = opts.count || 3000;
      var src = sampleVisible(obj, n);
      if (!src.length) { obj.visible = false; if (opts.onDone) opts.onDone(); return promiseHandle({ finish: function () {}, cancel: function () {}, tick: null }); }
      var box = new THREE.Box3().setFromObject(obj), ctr = box.getCenter(new THREE.Vector3()), rad = box.getSize(new THREE.Vector3()).length() / 2 || 1;
      var dst = new Float32Array(src.length), rnd = util.rng(3);
      for (var i = 0; i < src.length; i += 3) {
        var dx = src[i] - ctr.x, dy = src[i + 1] - ctr.y, dz = src[i + 2] - ctr.z, l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
        var push = rad * (0.08 + 0.14 * rnd());
        dst[i] = src[i] + dx / l * push; dst[i + 1] = src[i + 1] + dy / l * push + rad * 0.12 * rnd(); dst[i + 2] = src[i + 2] + dz / l * push;
      }
      var dur = opts.duration == null ? 0.9 : opts.duration;
      var h;
      var seq = sequence({ src: src, dst: dst, fromObj: obj, duration: dur, fadeOut: 0, stagger: dur * 0.3, arc: 0.05, dissolve: dur * 0.3,
        alpha: function (k) { return util.ease(k / 0.15) * (1 - util.smoothstep(0.35, 1, k)); },
        onDone: function () { unregister(h); if (opts.onDone) opts.onDone(); h._resolve(); } });
      h = promiseHandle({ samples: src, tick: seq.tick, finish: seq.finish, cancel: seq.finish });
      return register(h);
    },
    /* points -> object. from: Float32Array of world points, or null to condense out of a loose cloud */
    form: function (obj, opts) {
      opts = opts || {};
      var n = opts.count || 3000;
      var dst = sampleVisible(obj, n);
      if (!dst.length) { obj.visible = true; if (opts.onDone) opts.onDone(); return promiseHandle({ finish: function () {}, cancel: function () {}, tick: null }); }
      var src = opts.from;
      if (!src || !src.length) {
        var box = new THREE.Box3().setFromObject(obj), ctr = box.getCenter(new THREE.Vector3()), rad = box.getSize(new THREE.Vector3()).length() / 2 || 1;
        src = new Float32Array(dst.length); var rnd = util.rng(4);
        for (var i = 0; i < dst.length; i += 3) {
          var dx = dst[i] - ctr.x, dy = dst[i + 1] - ctr.y, dz = dst[i + 2] - ctr.z, l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
          var push = rad * (0.25 + 0.35 * rnd());
          src[i] = dst[i] + dx / l * push; src[i + 1] = dst[i + 1] + dy / l * push + rad * 0.2; src[i + 2] = dst[i + 2] + dz / l * push;
        }
      }
      var dur = opts.duration == null ? 1.1 : opts.duration;
      var h;
      var seq = sequence({ src: src, dst: dst, toObj: obj, duration: dur * 0.75, formDuration: dur * 0.5, stagger: opts.stagger == null ? dur * 0.25 : opts.stagger, arc: opts.arc == null ? 0.1 : opts.arc,
        onDone: function () { unregister(h); if (opts.onDone) opts.onDone(); h._resolve(); } });
      h = promiseHandle({ tick: seq.tick, finish: seq.finish, cancel: seq.finish });
      return register(h);
    },
    /* a dissolves, its points fly to b's surface, b forms. a ends hidden. */
    between: function (a, b, opts) {
      opts = opts || {};
      var n = opts.count || 3000;
      var src = a ? sampleVisible(a, n) : null, dst = b ? sampleVisible(b, n) : null;
      if (!src || !src.length) src = fallbackCloud(a, n);
      if (!dst || !dst.length) dst = fallbackCloud(b, n);
      var h;
      var seq = sequence({ src: src, dst: dst, fromObj: a, toObj: b, duration: opts.duration, formDuration: opts.formDuration, stagger: opts.stagger, arc: opts.arc, size: opts.size, color: opts.color,
        onDone: function () { unregister(h); if (opts.onDone) opts.onDone(); h._resolve(); } });
      h = promiseHandle({ tick: seq.tick, finish: seq.finish, cancel: seq.finish });
      return register(h);
    }
  };

  /* ------------------------------------------------------------------ *
   * Text
   * ------------------------------------------------------------------ */
  var SIZES = { hero: 180, big: 140, mid: 92, small: 40, label: 26 };
  var COLORS = { text: '#f5f5f7', accent: '#7cc4ff', quiet: '#86868b', sample: '#ffb340' };
  var text = ORB.text = {
    size: SIZES, colors: COLORS,
    font: '"SF Pro Display", -apple-system, BlinkMacSystemFont, "Inter", "Helvetica Neue", sans-serif'
  };
  function trackingFor(px) { return px >= 140 ? '-0.03em' : px >= 80 ? '-0.022em' : px >= 36 ? '-0.012em' : '-0.003em'; }
  function leadingFor(px) { return px >= 80 ? '1.04' : px >= 36 ? '1.18' : '1.3'; }
  text.el = function (html, o) {
    o = o || {};
    var px = typeof o.size === 'string' ? (SIZES[o.size] || 92) : (o.size || 92);
    var d = document.createElement('div');
    d.className = 'orb-t' + (o.cls ? ' ' + o.cls : '');
    d.innerHTML = html == null ? '' : html;
    var st = d.style, align = o.align || 'left';
    st.fontSize = px + 'px';
    st.fontWeight = o.weight || (px >= 80 ? 600 : px >= 36 ? 500 : 500);
    st.color = COLORS[o.color] || o.color || COLORS.text;
    st.letterSpacing = o.tracking || trackingFor(px);
    st.lineHeight = o.leading || leadingFor(px);
    st.textAlign = align;
    var x = o.x == null ? STAGE_W / 2 : o.x, y = o.y == null ? STAGE_H / 2 : o.y;
    var ty = o.valign === 'middle' ? '-50%' : o.valign === 'bottom' ? '-100%' : '0';
    if (o.w) {
      st.width = o.w + 'px';
      st.left = (align === 'center' ? x - o.w / 2 : align === 'right' ? x - o.w : x) + 'px';
      st.transform = 'translateY(' + ty + ')';
    } else {
      st.whiteSpace = 'nowrap';
      st.left = x + 'px';
      st.transform = 'translate(' + (align === 'center' ? '-50%' : align === 'right' ? '-100%' : '0') + ',' + ty + ')';
    }
    st.top = y + 'px';
    (o.parent || (curCtx && curCtx.layer) || stage).appendChild(d);
    return d;
  };
  function instant(el, fn) {
    el.style.transition = 'none';
    fn(); void el.offsetWidth;
    el.style.transition = '';
  }
  text.show = function (el, on, o) {
    if (!el) return;
    o = o || {};
    var delay = o.delay || 0;
    if (delay > 0 && delay < 20) delay *= 1000;     // seconds or ms both accepted
    on = on !== false;
    if (ORB.settling || o.instant) {
      instant(el, function () { el.classList.toggle('on', on); el.classList.remove('out'); el.style.transitionDelay = '0ms'; });
      return;
    }
    if (on) {
      if (el.classList.contains('out')) instant(el, function () { el.classList.remove('out'); });
      el.style.transitionDelay = delay + 'ms';
      el.classList.add('on');
    } else {
      if (!el.classList.contains('on')) return;
      el.style.transitionDelay = delay + 'ms';
      el.classList.remove('on'); el.classList.add('out');
    }
  };
  text.set = function (el, html) { if (el) el.innerHTML = html; };
  text.replay = function (layer, stagger) {
    var list = (layer || stage).querySelectorAll('.orb-t.on');
    for (var i = 0; i < list.length; i++) {
      (function (el, i) {
        instant(el, function () { el.classList.remove('on'); el.classList.remove('out'); });
        text.show(el, true, { delay: i * (stagger == null ? 90 : stagger) });
      })(list[i], i);
    }
  };
  text.hideAll = function (layer) {
    var list = (layer || stage).querySelectorAll('.orb-t.on');
    for (var i = 0; i < list.length; i++) text.show(list[i], false);
  };
  /* words for a step from script.json: ORB.text.words('ptt', 0) -> ['Put-That-There', '1980'] */
  text.words = function (id, n) {
    var b = ORB.script[id]; var s = b && b.steps && b.steps[n];
    return (s && s.onscreen) || [];
  };

  /* ------------------------------------------------------------------ *
   * Audio (Web Audio, unlocked by the first click/key)
   * ------------------------------------------------------------------ */
  var audio = ORB.audio = { ctx: null, master: null, buffers: {}, active: [] };
  audio.unlock = function () {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!audio.ctx) { audio.ctx = new AC(); audio.master = audio.ctx.createGain(); audio.master.connect(audio.ctx.destination); }
    if (audio.ctx.state === 'suspended') audio.ctx.resume();
    return audio.ctx;
  };
  function getArrayBuffer(url) {
    function xhr() {
      return new Promise(function (res, rej) {
        var x = new XMLHttpRequest(); x.open('GET', url); x.responseType = 'arraybuffer';
        x.onload = function () { (x.status === 200 || (x.status === 0 && x.response && x.response.byteLength)) ? res(x.response) : rej(new Error('status ' + x.status)); };
        x.onerror = function () { rej(new Error('xhr failed')); };
        try { x.send(); } catch (e) { rej(e); }
      });
    }
    if (location.protocol === 'file:') return xhr();
    return fetch(url).then(function (r) { if (!r.ok) throw new Error('status ' + r.status); return r.arrayBuffer(); }).catch(xhr);
  }
  audio.load = function (name) {
    if (audio.buffers[name]) return audio.buffers[name];
    var p = getArrayBuffer('audio/' + name + '.mp3').then(function (ab) {
      var ac = audio.ctx || audio.unlock();
      return new Promise(function (res, rej) { ac.decodeAudioData(ab, res, rej); });
    });
    audio.buffers[name] = p;
    p.catch(function () { delete audio.buffers[name]; });
    return p;
  };
  audio.preload = function (names) { (names || []).forEach(function (n) { audio.load(n).catch(function () {}); }); };
  audio.play = function (name, o) {
    o = o || {};
    var h = { name: name, playing: false, stopped: false, duration: 0 };
    h.ended = new Promise(function (res) { h._res = res; });
    function end(ok) { if (h._done) return; h._done = true; h.playing = false; var i = audio.active.indexOf(h); if (i >= 0) audio.active.splice(i, 1); h._res({ ok: ok, duration: h.duration, stopped: h.stopped }); }
    h.stop = function () { h.stopped = true; try { if (h.src) h.src.stop(); } catch (e) {} if (h.el) { h.el.pause(); } end(true); };
    if (ORB.settling) { end(false); return h; }
    audio.active.push(h);
    audio.unlock();
    var vol = o.volume == null ? 1 : o.volume;
    audio.load(name).then(function (buf) {
      if (h.stopped) return;
      var ac = audio.ctx, src = ac.createBufferSource(), g = ac.createGain();
      src.buffer = buf; src.loop = !!o.loop; g.gain.value = vol;
      var node = g;
      if (o.pan && ac.createStereoPanner) { var p = ac.createStereoPanner(); p.pan.value = o.pan; g.connect(p); node = p; }
      src.connect(g); node.connect(audio.master);
      h.src = src; h.gain = g; h.duration = buf.duration; h.playing = true;
      src.onended = function () { end(true); };
      h.startAt = ac.currentTime + (o.delay || 0);     // context time the clip's first sample is scheduled for
      src.start(h.startAt, o.offset || 0);
    }).catch(function () {
      if (h.stopped) return;
      // file:// without file access, or no Web Audio: a plain media element still plays
      var el = new Audio('audio/' + name + '.mp3');
      el.volume = util.clamp(vol, 0, 1); el.loop = !!o.loop; h.el = el;
      el.onloadedmetadata = function () { h.duration = el.duration; };
      el.onended = function () { end(true); };
      el.onerror = function () { end(false); };
      setTimeout(function () { el.play().then(function () { h.playing = true; }).catch(function () { end(false); }); }, (o.delay || 0) * 1000);
    });
    return h;
  };
  audio.stopAll = function () { audio.active.slice().forEach(function (h) { h.stop(); }); };
  audio.find = function (name) { for (var i = 0; i < audio.active.length; i++) if (audio.active[i].name === name) return audio.active[i]; return null; };

  /* ------------------------------------------------------------------ *
   * Beats and navigation
   * ------------------------------------------------------------------ */
  var ORDER = [];         // contexts in play order
  var cur = -1;           // index into ORDER (-1 = pre-roll black)
  var trans = null;       // running beat transition
  var outgoing = [];      // contexts still updating while they leave
  var started = false;
  var talkStart = 0, beatStart = 0;

  ORB.registerBeat = function (def) {
    if (!def || !def.id) { console.warn('[ORB] registerBeat needs an id'); return; }
    ORB.beats[def.id] = def;
  };

  function call(ctx, name, args) {
    var fn = ctx.def[name];
    if (typeof fn !== 'function') return undefined;
    var prev = curCtx; curCtx = ctx;
    try { return fn.apply(ctx.def, [ctx].concat(args || [])); }
    catch (e) {
      ctx.errors = (ctx.errors || 0) + 1;
      if (ctx.errors < 4) console.error('[ORB] ' + ctx.id + '.' + name + ' threw', e);
    } finally { curCtx = prev; }
    return undefined;
  }
  function stepCount(ctx) { return Math.max(1, (ctx.def.steps | 0) || 1); }

  function showLayer(ctx, on, o) {
    var L = ctx.layer;
    if (on) { L.style.visibility = 'visible'; L.style.opacity = o == null ? 1 : o; }
    else { L.style.opacity = 0; L.style.visibility = 'hidden'; }
  }
  function enterBeat(ctx, info) {
    ctx.active = true; ctx.t = 0; ctx.step = -1; ctx.errors = 0;
    ctx.group.visible = true;
    util.setOpacity(ctx.group, 1);
    showLayer(ctx, true);
    rig.reset();
    call(ctx, 'enter', [info]);
  }
  function hideBeat(ctx) {
    finishOwned(ctx);
    ctx.active = false;
    ctx.group.visible = false;
    util.setOpacity(ctx.group, 1);
    showLayer(ctx, false);
  }
  function cameraFor(ctx, n) {
    var c = null;
    if (typeof ctx.def.camera === 'function') {
      try { c = ctx.def.camera.call(ctx.def, n, ctx); } catch (e) { console.error('[ORB] ' + ctx.id + '.camera threw', e); }
    }
    return c && (c.pos || c.look || c.fov) ? c : null;
  }
  function applyStep(ctx, n, info) {
    ctx.step = n;
    var c = cameraFor(ctx, n);
    if (c && ctx.def.autoRig !== false) {
      var look = toV3(c.look || cam.goal.look), pos = toV3(c.pos || cam.goal.pos);
      var fov = (c.fov || cam.goal.fov) * Math.PI / 180;
      rig.focus(look, util.clamp(pos.distanceTo(look) * Math.tan(fov / 2) * 2.1, 1.5, 18));
      rig.aim(pos, look, !!info.settled);
    }
    if (c) cam.set(c, { instant: !!info.settled });
    call(ctx, 'step', [n, info]);       // after camera/rig so a beat may override both here
    if (!ORB.settling) afterStep();
  }
  function settleStep(ctx, n) {
    var was = ORB.settling; ORB.settling = true;
    if (typeof ctx.def.settle === 'function') call(ctx, 'settle', [n]);
    else fastForward(ctx, 20);
    finishOwned(ctx);
    ORB.settling = was;
  }
  function fastForward(ctx, secs) {
    var dt = 0.05;
    for (var k = 0; k < secs / dt; k++) { ctx.t += dt; call(ctx, 'update', [ctx.t, dt]); }
  }

  function setHash(ctx) {
    if (AT != null) return;
    try { history.replaceState(null, '', location.pathname + location.search + '#' + ctx.id + '.' + ctx.step); } catch (e) {}
  }
  function afterStep() {
    var c = ORDER[cur];
    if (c) { setHash(c); flashProgress(); renderNotes(); }
    if (rehearsal.on) rehearse();
  }

  /* jump to beat index / step, fully settled, no transition */
  function jumpTo(index, n, opts) {
    opts = opts || {};
    if (trans) finishTransition();
    outgoing.slice().forEach(hideBeat); outgoing.length = 0;
    var old = cur >= 0 ? ORDER[cur] : null;
    if (old) { call(old, 'exit'); hideBeat(old); }
    // a jump never carries sound across (rehearsal replays the new step's clip from afterStep)
    audio.stopAll();
    if (index !== cur) beatStart = performance.now();   // a back step inside a beat keeps the beat clock
    cur = index;
    if (index < 0) {
      try { if (AT == null) history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
      if (rehearsal.on) rehearsal.token++;
      flashProgress(); renderNotes();
      warmLightConfigs();          // back at the pre-roll: finish any warm-up that is still pending
      return;
    }
    var ctx = ORDER[index];
    n = util.clamp(n | 0, 0, stepCount(ctx) - 1);
    ORB.settling = true;
    enterBeat(ctx, { from: null, settled: true });
    for (var k = 0; k <= n; k++) {
      applyStep(ctx, k, { settled: true });
      settleStep(ctx, k);
    }
    ORB.settling = false;
    var c = cameraFor(ctx, n);
    if (c) cam.set(c, { instant: true });
    cam.snap();
    afterStep();
  }
  /* Back steps go through a short black veil. Presses that arrive while the veil is down move a
   * pending target instead of the live beat (← ← ← lands three steps back; ← then → cancels), and
   * the jump happens once, 180 ms after the last press. */
  var veilPending = null, veilTimer = 0;
  function stepBefore(p) {
    if (p.index < 0) return null;
    if (p.step > 0) return { index: p.index, step: p.step - 1 };
    if (p.index > 0) return { index: p.index - 1, step: stepCount(ORDER[p.index - 1]) - 1 };
    return { index: -1, step: 0 };
  }
  function stepAfter(p) {
    if (p.index < 0) return { index: 0, step: 0 };
    if (p.step < stepCount(ORDER[p.index]) - 1) return { index: p.index, step: p.step + 1 };
    if (p.index < ORDER.length - 1) return { index: p.index + 1, step: 0 };
    return null;
  }
  function veilJump(index, n) {
    var v = document.getElementById('veil');
    if (!v || REDUCED) { jumpTo(index, n); return; }
    veilPending = { index: index, step: index < 0 ? 0 : n };
    v.classList.add('on');
    clearTimeout(veilTimer);
    veilTimer = setTimeout(function () {
      var p = veilPending; veilPending = null;
      var here = cur >= 0 ? ORDER[cur] : null;
      if (p && !(p.index === cur && (cur < 0 || (here && here.step === p.step)))) jumpTo(p.index, p.step);
      requestAnimationFrame(function () { v.classList.remove('on'); });
    }, 180);
  }

  function next() {
    if (!started || !ORDER.length) return;
    if (!talkStart) talkStart = performance.now();
    if (veilPending) { var f = stepAfter(veilPending); if (f) veilJump(f.index, f.step); return; }
    if (trans) { finishTransition(); return; }
    if (cur < 0) { goBeat(0); return; }
    var c = ORDER[cur];
    if (c.step < stepCount(c) - 1) applyStep(c, c.step + 1, { settled: false });
    else if (cur < ORDER.length - 1) goBeat(cur + 1);
    else if (rehearsal.on) endRehearsal();
  }
  function back() {
    if (!started || !ORDER.length) return;
    if (trans) finishTransition();
    var b = stepBefore(veilPending || { index: cur, step: cur >= 0 ? ORDER[cur].step : 0 });
    if (b) veilJump(b.index, b.step);
  }

  function goBeat(index) {
    var A = cur >= 0 ? ORDER[cur] : null, B = ORDER[index];
    var kind = B.def.transitionIn == null ? 'fade' : B.def.transitionIn;
    if (!A && kind === 'morph') kind = 'none';
    if (REDUCED && kind === 'morph') kind = 'fade';
    if (A) call(A, 'exit');
    cur = index;
    beatStart = performance.now();
    enterBeat(B, { from: A ? A.id : null, settled: false });
    if (A) outgoing.push(A);
    if (kind === 'morph') {
      startMorph(A, B);
    } else {
      applyStep(B, 0, { settled: false, from: A ? A.id : null });
      if (typeof kind === 'function') startCustom(kind, A, B);
      else if (kind === 'fade' && A) startFade(A, B);
      else if (A) { hideBeat(A); outgoing.length = 0; }
    }
  }

  function endTransition() {
    var t = trans; trans = null;
    if (!t) return;
    if (t.A) { hideBeat(t.A); var i = outgoing.indexOf(t.A); if (i >= 0) outgoing.splice(i, 1); }
  }
  function finishTransition() { if (trans) { trans.finish(); endTransition(); } }

  function startFade(A, B) {
    var t = 0, dur = 0.75;
    util.setOpacity(B.group, 0); showLayer(B, true, 0);
    trans = {
      A: A, B: B,
      tick: function (dt) {
        t += dt;
        var ka = util.easeInOut(t / 0.45), kb = util.easeInOut((t - 0.25) / 0.5);
        util.setOpacity(A.group, 1 - ka); A.layer.style.opacity = 1 - ka;
        util.setOpacity(B.group, kb); B.layer.style.opacity = kb;
        if (t >= dur) { trans.finish(); endTransition(); }
      },
      finish: function () { util.setOpacity(B.group, 1); showLayer(B, true, 1); }
    };
  }

  function startCustom(fn, A, B) {
    var finished = false, timer = null;
    trans = {
      A: A, B: B,
      tick: function () {},
      finish: function () { finished = true; clearTimeout(timer); util.setOpacity(B.group, 1); showLayer(B, true, 1); }
    };
    var me = trans;
    var done = function () { if (finished || trans !== me) return; finished = true; clearTimeout(timer); endTransition(); };
    timer = setTimeout(done, 10000);
    var prev = curCtx; curCtx = B;
    try { fn.call(B.def, B, A, done); } catch (e) { console.error('[ORB] ' + B.id + '.transitionIn threw', e); done(); }
    finally { curCtx = prev; }
  }

  function startMorph(A, B) {
    // the incoming first look must exist before we sample it
    applyStep(B, 0, { settled: false, from: A.id, morph: true });
    settleStep(B, 0);
    var n = MORPH_POINTS;
    A.group.updateMatrixWorld(true); B.group.updateMatrixWorld(true);
    var src = (typeof A.def.morphSource === 'function' && call(A, 'morphSource', [n])) || util.samplePoints(A.group, n);
    var dst = (typeof B.def.morphTarget === 'function' && call(B, 'morphTarget', [n])) || util.samplePoints(B.group, n);
    if (!src || !src.length) src = fallbackCloud(null, n);
    if (!dst || !dst.length) dst = fallbackCloud(B.group, n);
    showLayer(B, true, 0);
    var replayed = false, me = null;
    var seq = sequence({
      src: src, dst: dst, fromObj: A.group, toObj: B.group,
      duration: 1.6, formDuration: 0.85, stagger: 0.45, arc: 0.16, dissolve: 0.34,
      refDist: cam.goal.pos.distanceTo(cam.goal.look),
      onForm: function () { if (!replayed) { replayed = true; text.replay(B.layer); } },
      onTick: function (t, total) {
        A.layer.style.opacity = 1 - util.ease(t / 0.4);
        if (replayed) B.layer.style.opacity = util.ease((t - (total - 0.85)) / 0.5);
      },
      onDone: function () { showLayer(B, true, 1); if (trans === me) endTransition(); }
    });
    me = trans = { A: A, B: B, tick: seq.tick, finish: seq.finish };
  }

  /* ------------------------------------------------------------------ *
   * Presenter chrome: progress hairline, notes (N), timer (T), rehearsal (R), full screen (F)
   * ------------------------------------------------------------------ */
  var progress = document.getElementById('progress');
  var progressTimer = null;
  function flashProgress() {
    if (!progress || !ORDER.length) return;
    var total = 0, pos = 0;
    ORDER.forEach(function (c, i) { var s = stepCount(c); if (i < cur) pos += s; total += s; });
    if (cur >= 0) pos += ORDER[cur].step + 1;
    var bar = progress.firstElementChild;
    if (bar) bar.style.transform = 'scaleX(' + (total ? pos / total : 0) + ')';
    if (cur < 0) { progress.classList.remove('on'); return; }
    progress.classList.add('on');
    clearTimeout(progressTimer);
    progressTimer = setTimeout(function () { progress.classList.remove('on'); }, 1800);
  }

  var notesEl = document.getElementById('notes');
  var timerEl = document.getElementById('timer');
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function stepNotes(id, n) { var b = ORB.script[id], s = b && b.steps && b.steps[n]; return s ? (s.notes || '') : ''; }
  function stepCue(id, n) { var b = ORB.script[id], s = b && b.steps && b.steps[n]; return s ? (s.cue || '') : ''; }
  function renderNotes() {
    if (!notesEl || !notesEl.classList.contains('on')) return;
    if (cur < 0) { notesEl.innerHTML = '<div class="nh">Ready · click to begin</div>' + (ORDER[0] ? '<div class="nn">' + esc(stepNotes(ORDER[0].id, 0)) + '</div>' : ''); return; }
    var c = ORDER[cur], n = c.step, steps = stepCount(c);
    var nextLabel = n < steps - 1 ? c.id + ' ' + (n + 2) : (ORDER[cur + 1] ? ORDER[cur + 1].id : 'end');
    var nextWords = n < steps - 1 ? text.words(c.id, n + 1) : (ORDER[cur + 1] ? text.words(ORDER[cur + 1].id, 0) : []);
    notesEl.innerHTML =
      '<div class="nh">' + esc(c.id) + ' · ' + (n + 1) + ' / ' + steps + (rehearsal.on ? ' · rehearsal' : '') + '</div>' +
      (stepCue(c.id, n) ? '<div class="nc">' + esc(stepCue(c.id, n)) + '</div>' : '') +
      '<div class="nn">' + (esc(stepNotes(c.id, n)) || '<span class="nq">No notes for this step.</span>') + '</div>' +
      '<div class="nx">Next · ' + esc(nextLabel) + (nextWords.length ? ' · ' + esc(nextWords.join(' / ')) : '') + '</div>';
  }
  function fmt(s) { s = Math.max(0, Math.floor(s)); return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
  var lastTimer = '';
  function renderTimer() {
    if (!timerEl || !timerEl.classList.contains('on')) return;
    var now = performance.now();
    var c = cur >= 0 ? ORDER[cur] : null;
    var target = c && ORB.script[c.id] && ORB.script[c.id].target;
    var talkT = (ORB.script.meta && ORB.script.meta.talkTargetSeconds) || 125;
    var be = c ? (now - beatStart) / 1000 : 0, te = talkStart ? (now - talkStart) / 1000 : 0;
    var html = '<span class="tb' + (target && be > target ? ' over' : '') + '">' + (c ? esc(c.id) : '—') + ' ' + fmt(be) + (target ? ' / ' + fmt(target) : '') + '</span>' +
      '<span class="tt' + (te > talkT ? ' over' : '') + '">' + fmt(te) + ' / ' + fmt(talkT) + '</span>' + (rehearsal.on ? '<span class="tr">R</span>' : '');
    if (html !== lastTimer) { timerEl.innerHTML = html; lastTimer = html; }
  }
  function toggle(el, cls) { if (!el) return false; el.classList.toggle(cls || 'on'); return el.classList.contains(cls || 'on'); }

  /* Rehearsal: play the notes recording for each step, advance when it ends. */
  var rehearsal = ORB.rehearsal = { on: false, token: 0, clip: null, log: [], stepStart: 0 };
  function wordsSeconds(s) { var w = (s || '').trim().split(/\s+/).filter(Boolean).length; return w ? w / 2.6 + 0.6 : 2; }
  function rehearse() {
    var tok = ++rehearsal.token;
    if (rehearsal.clip) { rehearsal.clip.stop(); rehearsal.clip = null; }
    if (cur < 0) return;
    var c = ORDER[cur], n = c.step;
    if (rehearsal.last) rehearsal.log.push({ beat: rehearsal.last.beat, step: rehearsal.last.step, seconds: +((performance.now() - rehearsal.stepStart) / 1000).toFixed(2) });
    rehearsal.last = { beat: c.id, step: n }; rehearsal.stepStart = performance.now();
    var cold = c.id === 'coldopen' && n === 0;
    var name = cold ? 'coldopen' : 'notes/' + c.id + '.' + n;
    var fallback = cold ? ((ORB.script.coldopen && ORB.script.coldopen.target) || 20) : wordsSeconds(stepNotes(c.id, n));
    /* advance after ms, but never cut a running transition short: a step lasts
     * max(its clip, its arrival), as it does for a live speaker who waits on the visuals */
    var advance = function (ms) {
      setTimeout(function wait() {
        if (tok !== rehearsal.token || !rehearsal.on) return;
        if (trans) { requestAnimationFrame(function () { wait(); }); return; }
        next();
      }, ms);
    };
    var go = function (r) {
      if (tok !== rehearsal.token || !rehearsal.on) return;
      if (!(r && r.ok)) {
        var elapsed = (performance.now() - rehearsal.stepStart) / 1000;
        advance(Math.max(0, fallback - elapsed) * 1000);
        return;
      }
      advance(350);
    };
    if (cold) {
      // the cold open scene may already be playing its own mix: follow it instead of doubling it
      setTimeout(function () {
        if (tok !== rehearsal.token) return;
        var h = audio.find('coldopen');
        if (h) { h.ended.then(go); return; }
        if (audio.active.length) { go({ ok: false }); return; }   // scene plays its own voices: time it by target
        h = audio.play('coldopen'); rehearsal.clip = h;
        h.ended.then(go);
      }, 500);
    } else {
      var h = audio.play(name); rehearsal.clip = h;
      h.ended.then(go);
    }
  }
  function endRehearsal() {
    if (rehearsal.last) rehearsal.log.push({ beat: rehearsal.last.beat, step: rehearsal.last.step, seconds: +((performance.now() - rehearsal.stepStart) / 1000).toFixed(2) });
    rehearsal.last = null;
    rehearsal.on = false; rehearsal.token++;
    var byBeat = {}, total = 0;
    rehearsal.log.forEach(function (r) { byBeat[r.beat] = (byBeat[r.beat] || 0) + r.seconds; total += r.seconds; });
    rehearsal.summary = { total: +total.toFixed(1), byBeat: byBeat };
    console.log('[ORB] rehearsal finished', rehearsal.summary); try { console.table(rehearsal.log); } catch (e) {}
    renderNotes();
  }
  function toggleRehearsal() {
    rehearsal.on = !rehearsal.on;
    rehearsal.token++;
    if (rehearsal.clip) { rehearsal.clip.stop(); rehearsal.clip = null; }
    if (rehearsal.on) {
      rehearsal.log = []; rehearsal.last = null;
      if (!talkStart) talkStart = performance.now();
      if (cur < 0) next(); else rehearse();
    }
    renderNotes();
  }

  /* input */
  var lastNav = 0;
  /* one navigation per 220 ms from any source: swallows double clicks, a bouncing clicker and
   * a held key's auto-repeat (which would otherwise skip steps and start the next beat) */
  function navOK() {
    var now = performance.now();
    if (now - lastNav < 220) return false;
    lastNav = now;
    return true;
  }
  function onPointer(e) {
    if (e.button !== 0) return;
    audio.unlock();
    if (!navOK()) return;
    if (e.clientX < window.innerWidth * 0.2) back(); else next();
  }
  function onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    var k = e.key;
    audio.unlock();
    if (k === 'ArrowRight' || k === ' ' || k === 'PageDown' || k === 'Enter' || k === 'ArrowDown') { e.preventDefault(); if (!e.repeat && navOK()) next(); }
    else if (k === 'ArrowLeft' || k === 'Backspace' || k === 'PageUp' || k === 'ArrowUp') { e.preventDefault(); if (!e.repeat && navOK()) back(); }
    else if (k === 'n' || k === 'N') { toggle(notesEl); renderNotes(); }
    else if (k === 't' || k === 'T') { toggle(timerEl); lastTimer = ''; renderTimer(); }
    else if (k === 'r' || k === 'R') { toggleRehearsal(); }
    else if (k === 'f' || k === 'F') {
      if (!document.fullscreenElement) { var d = document.documentElement; (d.requestFullscreen || d.webkitRequestFullscreen || function () {}).call(d); }
      else (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    }
  }
  window.addEventListener('pointerdown', onPointer);
  window.addEventListener('keydown', onKey);
  window.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  window.addEventListener('resize', layout);
  /* moving the window between a Retina panel and a 1× projector changes devicePixelRatio,
   * often without a resize event */
  (function watchDPR() {
    if (!window.matchMedia) return;
    try {
      matchMedia('(resolution: ' + (window.devicePixelRatio || 1) + 'dppx)').addEventListener('change', function () { layout(); watchDPR(); }, { once: true });
    } catch (e) { /* old browsers: resize still covers most cases */ }
  })();
  var idleTimer = null;
  window.addEventListener('mousemove', function () {
    document.body.classList.remove('idle'); clearTimeout(idleTimer);
    idleTimer = setTimeout(function () { document.body.classList.add('idle'); }, 1800);
  });

  function parseHash() {
    var h = decodeURIComponent((location.hash || '').replace(/^#/, ''));
    if (!h) return null;
    var m = h.match(/^([^.]+)(?:\.(\d+))?$/);
    if (!m) return null;
    for (var i = 0; i < ORDER.length; i++) if (ORDER[i].id === m[1]) return { index: i, step: m[2] ? parseInt(m[2], 10) : 0 };
    return null;
  }
  window.addEventListener('hashchange', function () {
    var r = parseHash();
    if (!r) return;
    var c = ORDER[cur];
    if (c && cur === r.index && c.step === r.step) return;
    veilJump(r.index, r.step);
  });

  /* ------------------------------------------------------------------ *
   * Start-up
   * ------------------------------------------------------------------ */
  function loadScriptJSON() {
    function viaXHR() {
      return new Promise(function (res, rej) {
        var x = new XMLHttpRequest(); x.open('GET', 'script.json'); x.overrideMimeType('application/json');
        x.onload = function () { try { res(JSON.parse(x.responseText)); } catch (e) { rej(e); } };
        x.onerror = function () { rej(new Error('xhr')); };
        try { x.send(); } catch (e) { rej(e); }
      });
    }
    var p = location.protocol === 'file:' ? viaXHR() :
      fetch('script.json', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }).catch(viaXHR);
    return p.catch(function () {
      if (window.ORB_SCRIPT) return window.ORB_SCRIPT;
      console.warn('[ORB] script.json not readable (file:// needs --allow-file-access-from-files, or serve the folder); continuing without it');
      return {};
    });
  }

  function buildAll(order) {
    order.forEach(function (id) {
      var def = ORB.beats[id];
      if (!def) { console.warn('[ORB] beat "' + id + '" is not registered; skipping'); return; }
      var group = new THREE.Group(); group.name = 'beat:' + id; group.visible = false;
      world.add(group);
      var layer = document.createElement('div'); layer.className = 'layer'; layer.dataset.beat = id;
      stage.appendChild(layer);
      var ctx = { id: id, group: group, layer: layer, script: ORB.script[id] || {}, state: {}, def: def, step: -1, t: 0, active: false };
      showLayer(ctx, false);
      ctx.steps = stepCount(ctx);
      var ok = true;
      var prev = curCtx; curCtx = ctx;
      try { if (typeof def.build === 'function') def.build(ctx); }
      catch (e) { ok = false; console.error('[ORB] ' + id + '.build threw; beat removed from the deck', e); }
      finally { curCtx = prev; }
      if (!ok) { util.dispose(group); layer.remove(); return; }
      ORB.contexts[id] = ctx;
      ORDER.push(ctx);
    });
    // compile every material once (incl. the sketch/points shaders) and warm the sampling code,
    // so the first morph/fade doesn't hitch
    var warmPts = null;
    try {
      ORDER.forEach(function (c) { c.group.visible = true; });
      var warmMesh = new THREE.Mesh(new THREE.SphereGeometry(0.1, 48, 24), mats.clay());
      var warmSketch = new THREE.Mesh(warmMesh.geometry, formState(warmMesh).mat);
      world.add(warmMesh); world.add(warmSketch);
      for (var w = 0; w < 4; w++) { var wa = util.samplePoints(warmMesh, MORPH_POINTS); var wp = makePoints(wa, wa, {}); if (w < 3) wp.dispose(); else warmPts = wp; }
      util.setOpacity(warmMesh, 0.5);
      renderer.compile(world, camera);
      util.setOpacity(warmMesh, 1);
      warmPts.dispose(); world.remove(warmMesh); world.remove(warmSketch);
      warmMesh.traverse(function (o) { o.children.slice().forEach(function (c) { o.remove(c); }); });
      warmMesh.geometry.dispose();
    } catch (e) { /* not fatal */ }
    ORDER.forEach(function (c) { c.group.visible = false; });
  }

  ORB.start = function (order) {
    if (started) return;
    order = (TEST && ORB.testOrder) ? ORB.testOrder.slice() : (order || []).slice();
    loadScriptJSON().then(function (data) {
      ORB.script = data || {};
      buildAll(order);
      started = true;
      ORB.order = ORDER.map(function (c) { return c.id; });
      var r = parseHash();
      if (r && AT != null) {
        debugAt(r.index, r.step, AT);
      } else if (r) { jumpTo(r.index, r.step); warmLightConfigs(); }   // a reload mid-deck still warms (until the first click)
      else { flashProgress(); warmLightConfigs(); }
      ORB.ready = true;
      document.documentElement.classList.add('orb-ready');
    });
  };

  /* Pre-roll shader warm-up (integration). three r128 keys every lit program on the number of
   * visible lights, and each beat brings its own lights, so the build-time compile (all groups on
   * at once) matches no real frame: measured on an M5 Max, the first entry into now/imagine stalled
   * 0.3-0.8 s compiling. While the pre-roll is black, compile each beat alone and each adjacent
   * pair (both are visible during a transition), each twice: as built and with every descendant
   * visible (lamps that light up later). Only that config's own materials are compiled (a temporary
   * scene borrows the world's children), one config per frame; it stops when the talk starts. */
  /* Resumable: one queue per page. It pauses on a transition or once the talk is running away from
   * the pre-roll, and resumes when called again (start, every return to the pre-roll). Beats may
   * push their own warm jobs onto ORB.prewarm (run first, one per frame, same rules). */
  ORB.prewarm = ORB.prewarm || [];
  var warmQ = null, warmRunning = false, warmT0 = 0, warmP0 = 0, warmDone = 0;
  function warmLightConfigs() {
    if (AT != null || !ORDER.length) return;
    if (!warmQ) {
      warmQ = [];
      ORDER.forEach(function (c, i) {
        warmQ.push([[i], false], [[i], true]);
        if (i + 1 < ORDER.length) warmQ.push([[i, i + 1], false], [[i, i + 1], true]);
      });
      warmT0 = performance.now(); warmP0 = renderer.info.programs.length;
    }
    if (warmRunning || (!warmQ.length && !ORB.prewarm.length)) return;
    warmRunning = true;
    function report() { ORB.warm = { pending: warmQ.length + ORB.prewarm.length, configs: warmDone, programs: renderer.info.programs.length - warmP0, ms: Math.round(performance.now() - warmT0) }; }
    report();
    (function nextJob() {
      if (trans || (cur >= 0 && talkStart) || (!warmQ.length && !ORB.prewarm.length)) { warmRunning = false; report(); return; }
      if (ORB.prewarm.length) { try { ORB.prewarm.shift()(); } catch (e) { /* not fatal */ } }
      else { var job = warmQ.shift(); compileConfig(job[0], job[1]); warmDone++; }
      report();
      requestAnimationFrame(nextJob);
    })();
  }
  function compileConfig(idx, all) {
    var keep = idx.map(function (i) { return ORDER[i].group; });
    var saved = world.children.slice(), vis = [];
    var tmp = new THREE.Scene();
    tmp.environment = world.environment;
    tmp.children = saved.filter(function (o) { return !/^beat:/.test(o.name) || keep.indexOf(o) >= 0; });
    tmp.children.forEach(function (o) { o.parent = tmp; });
    keep.forEach(function (g) {
      vis.push([g, g.visible]); g.visible = true;
      if (all) g.traverse(function (o) { if (o !== g) { vis.push([o, o.visible]); o.visible = true; } });
    });
    try { renderer.compile(tmp, camera); }
    catch (e) { /* not fatal */ }
    finally {
      for (var k = vis.length - 1; k >= 0; k--) vis[k][0].visible = vis[k][1];
      tmp.children = [];
      saved.forEach(function (o) { o.parent = world; });
      world.children = saved;
    }
  }

  /* ?at=<seconds>#beat.step : open the state just before that step settled, advance into it,
   * simulate <seconds> and freeze (for screenshots of transitions and auto-sequences). */
  function debugAt(index, n, secs) {
    if (n > 0) jumpTo(index, n - 1);
    else if (index > 0) jumpTo(index - 1, stepCount(ORDER[index - 1]) - 1);
    else jumpTo(-1, 0);
    next();
    var dt = 1 / 60;
    for (var k = 0; k < Math.round(secs / dt); k++) tick(dt);
    ORB.frozen = true;
  }

  /* expose navigation for scenes/tests */
  ORB.next = next; ORB.back = back;
  ORB.go = function (id, n) { for (var i = 0; i < ORDER.length; i++) if (ORDER[i].id === id) { jumpTo(i, n || 0); return true; } return false; };
  ORB.current = function () { var c = ORDER[cur]; return c ? { id: c.id, step: c.step, t: c.t, transitioning: !!trans } : null; };
  ORB.tick = function (dt) { tick(dt); };

  /* ------------------------------------------------------------------ *
   * Frame loop
   * ------------------------------------------------------------------ */
  function tick(dt) {
    ORB.time += dt;
    if (trans) trans.tick(dt);
    for (var i = 0; i < outgoing.length; i++) { var o = outgoing[i]; o.t += dt; call(o, 'update', [o.t, dt]); }
    var c = cur >= 0 ? ORDER[cur] : null;
    if (c && c.active) { c.t += dt; call(c, 'update', [c.t, dt]); }
    tickHandles(dt);
    camUpdate(dt);
    rig.update(dt);
  }
  var last = performance.now();
  var perf = { i: 0, n: 0, tick: new Float32Array(240), render: new Float32Array(240), frame: new Float32Array(240) };
  function frame(now) {
    requestAnimationFrame(frame);
    var dtMs = now - last;
    var dt = Math.min(0.05, Math.max(0, dtMs / 1000)); last = now;
    if (ORB.frozen) dt = 0;
    var t0 = performance.now();
    if (started && dt > 0) tick(dt); else applyCamera();
    var t1 = performance.now();
    renderer.render(world, camera);
    var t2 = performance.now();
    perf.tick[perf.i] = t1 - t0; perf.render[perf.i] = t2 - t1; perf.frame[perf.i] = dtMs;
    perf.i = (perf.i + 1) % 240; perf.n = Math.min(240, perf.n + 1);
    renderTimer();
  }
  /* ORB.stats(): CPU cost of the last ~4 s of frames (ms). render is CPU submit time, not GPU time. */
  ORB.stats = function () {
    function q(a) { var x = Array.prototype.slice.call(a, 0, perf.n).sort(function (p, r) { return p - r; }); return { median: +(x[x.length >> 1] || 0).toFixed(2), p95: +(x[Math.floor(x.length * 0.95)] || 0).toFixed(2), max: +(x[x.length - 1] || 0).toFixed(2) }; }
    var r = renderer.info.render;
    return { frames: perf.n, tick: q(perf.tick), render: q(perf.render), frameInterval: q(perf.frame), calls: r.calls, triangles: r.triangles, points: r.points, programs: renderer.info.programs.length, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures };
  };
  layout();
  applyCamera();
  requestAnimationFrame(frame);
})();
