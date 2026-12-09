/* models/people.js
 * Stylized clay human figure (posable joint rig) and standalone hands for the Orb IF deck.
 * Registers ORB.models.figure(opts) and ORB.models.hand(opts). Pure code geometry, THREE r128.
 * Units: metres. Figure faces +Z, Y up, origin on the floor between the feet (standing).
 * Docs: docs/MODELS-people.md
 */
(function () {
  'use strict';
  var ORB = window.ORB = window.ORB || { models: {} };
  ORB.models = ORB.models || {};

  var D2R = Math.PI / 180;
  var GEO = {};                       // geometry cache, shared by every figure / hand
  function T() { return window.THREE; }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  /* ------------------------------------------------------------------ *
   * Geometry helpers                                                    *
   * ------------------------------------------------------------------ */

  // Catmull-Rom on scalars
  function crs(a, b, c, d, t) {
    var t2 = t * t, t3 = t2 * t;
    return 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
  }
  var FIELDS = ['y', 'rx', 'rz', 'x', 'z', 'p'];
  function nr(r) { return { y: r.y, rx: r.rx, rz: r.rz == null ? r.rx : r.rz, x: r.x || 0, z: r.z || 0, p: r.p || 2 }; }

  // Smooth a list of key rings (top→bottom) into `sub` rings per span.
  function splineRings(keys, sub) {
    keys = keys.map(nr);
    var out = [], n = keys.length;
    for (var i = 0; i < n - 1; i++) {
      var p0 = keys[Math.max(i - 1, 0)], p1 = keys[i], p2 = keys[i + 1], p3 = keys[Math.min(i + 2, n - 1)];
      for (var k = 0; k < sub; k++) {
        var t = k / sub, r = {};
        for (var f = 0; f < FIELDS.length; f++) { var F = FIELDS[f]; r[F] = crs(p0[F], p1[F], p2[F], p3[F], t); }
        out.push(r);
      }
    }
    out.push(keys[n - 1]);
    return out;
  }

  // Elliptic dome closing a ring to a pole. dir +1 = up, -1 = down. Excludes base ring, ends with the pole.
  function domeRings(ring, h, dir, n, pole) {
    var out = [];
    for (var k = 1; k <= n; k++) {
      var th = k / n * Math.PI / 2, c = Math.cos(th), s = Math.sin(th), b = 1 - c;
      out.push({
        y: ring.y + dir * h * s,
        rx: k === n ? 0 : ring.rx * c, rz: k === n ? 0 : ring.rz * c,
        x: ring.x + ((pole && pole.x != null ? pole.x : ring.x) - ring.x) * b,
        z: ring.z + ((pole && pole.z != null ? pole.z : ring.z) - ring.z) * b,
        p: 2 + (ring.p - 2) * c
      });
    }
    return out;
  }

  // Closed surface of revolution from rings (superellipse cross-sections, per-ring centre offset).
  // Rings with rx=rz=0 become single pole vertices. Indexed, wrap-around (no seam), smooth normals.
  function revolve(rings, M) {
    var THREE = T();
    if (rings[0].y < rings[rings.length - 1].y) rings = rings.slice().reverse();
    var pos = [], idx = [], starts = [], cs = [], sn = [];
    for (var j = 0; j < M; j++) { var a = j / M * Math.PI * 2; cs.push(Math.cos(a)); sn.push(Math.sin(a)); }
    for (var i = 0; i < rings.length; i++) {
      var r = rings[i], pole = r.rx < 1e-7 && r.rz < 1e-7;
      starts.push({ pole: pole, i: pos.length / 3 });
      if (pole) { pos.push(r.x, r.y, r.z); continue; }
      var e = 2 / (r.p || 2);
      for (j = 0; j < M; j++) {
        var c = cs[j], s = sn[j];
        var cx = (c < 0 ? -1 : 1) * Math.pow(Math.abs(c), e), sz = (s < 0 ? -1 : 1) * Math.pow(Math.abs(s), e);
        pos.push(r.x + r.rx * cx, r.y, r.z + r.rz * sz);
      }
    }
    for (i = 0; i < rings.length - 1; i++) {
      var A = starts[i], B = starts[i + 1];
      for (j = 0; j < M; j++) {
        var j1 = (j + 1) % M;
        if (A.pole && !B.pole) idx.push(A.i, B.i + j1, B.i + j);
        else if (!A.pole && B.pole) idx.push(A.i + j, A.i + j1, B.i);
        else if (!A.pole && !B.pole) {
          var a0 = A.i + j, b0 = A.i + j1, c0 = B.i + j, d0 = B.i + j1;
          idx.push(a0, b0, c0, b0, d0, c0);
        }
      }
    }
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }

  // Lofted body from key rings with domed ends.
  function loft(keys, o) {
    var body = splineRings(keys, o.sub || 6);
    var top = domeRings(body[0], o.topH, 1, o.domeN || 10, o.topPole).reverse();
    var bot = domeRings(body[body.length - 1], o.botH, -1, o.domeN || 10, o.botPole);
    return revolve(top.concat(body, bot), o.M || 48);
  }

  // Limb: two spheres (r1 at y=0, r2 at y=-L) joined by their tangent cone (C1-continuous),
  // plus an optional muscle bulge (radial) and a z drift (e.g. calf) that fade to zero at the
  // tangent points. Joint spheres sit exactly on the pivots, so the joint stays round at any angle.
  function limbRings(L, r1, r2, o, N) {
    o = o || {};
    var ex = o.ex || 1, ez = o.ez || 1, bulge = o.bulge || 0, back = o.back || 0, peak = o.peak || 0.4;
    var sa = clamp((r1 - r2) / L, -0.95, 0.95), ca = Math.sqrt(1 - sa * sa), al = Math.asin(sa);
    var a1 = r1 * (al + Math.PI / 2), a2 = L * ca, a3 = r2 * (Math.PI / 2 - al), A = a1 + a2 + a3;
    var q = Math.log(0.5) / Math.log(clamp(peak, 0.3, 0.7));
    var out = [];
    for (var i = 0; i <= N; i++) {
      var d = i / N * A, rho, s, zo = 0;
      if (d <= a1) { var p1 = -Math.PI / 2 + d / r1; rho = r1 * Math.cos(p1); s = r1 * Math.sin(p1); }
      else if (d <= a1 + a2) {
        var u = (d - a1) / a2;
        rho = r1 * ca + (r2 - r1) * ca * u;
        s = r1 * sa + (L + r2 * sa - r1 * sa) * u;
        var w = Math.pow(Math.sin(Math.PI * Math.pow(u, q)), 2);
        rho += bulge * w; zo = back * w;
      } else { var p2 = al + (d - a1 - a2) / r2; rho = r2 * Math.cos(p2); s = L + r2 * Math.sin(p2); }
      if (i === 0 || i === N) rho = 0;
      out.push({ y: -s, rx: rho * ex, rz: rho * ez, x: 0, z: zo, p: o.p || 2 });
    }
    return out;
  }
  function limbGeo(L, r1, r2, o, N, M) {
    o = o || {};
    var key = 'limb|' + [L, r1, r2, o.ex, o.ez, o.bulge, o.back, o.peak, o.up, N, M].join(',');
    if (GEO[key]) return GEO[key];
    var rings = limbRings(L, r1, r2, o, N);
    if (o.up) rings = rings.map(function (r) { return { y: -r.y, rx: r.rx, rz: r.rz, x: r.x, z: r.z, p: r.p }; });
    return (GEO[key] = revolve(rings, M));
  }
  function cached(key, fn) { return GEO[key] || (GEO[key] = fn()); }

  /* ------------------------------------------------------------------ *
   * Materials                                                           *
   * ------------------------------------------------------------------ */
  function clayMat() {
    if (ORB.mats && typeof ORB.mats.clay === 'function') return ORB.mats.clay();
    var THREE = T();
    return new THREE.MeshStandardMaterial({ color: 0xebe7e1, roughness: 0.8, metalness: 0 });
  }

  /* ------------------------------------------------------------------ *
   * Hand                                                                *
   * Canonical frame: origin at the wrist joint, fingers along +Y, palm   *
   * facing +Z. Right hand: thumb on +X. Left hand is the exact mirror.   *
   *                                                                      *
   * The hand is ONE closed surface: a signed-distance sculpt (palm,      *
   * thenar and hypothenar pads, knuckles, phalanges, finger pads, wrist) *
   * polygonised once with surface nets and shaded with the field's own   *
   * gradient, so there are no seams between palm, fingers and thumb.     *
   * It is skinned on the CPU to the joint rig: each vertex near a joint  *
   * turns about that joint's pivot by a fraction of the joint's rotation *
   * (angle interpolation, not matrix blending), so knuckles stay round   *
   * when the fingers curl.                                               *
   * ------------------------------------------------------------------ */
  // Joint centres (right hand) and per-finger radii at [MCP, PIP, DIP, tip centre].
  // L = joint-centre lengths of the proximal, middle and distal phalanx (the last one to the centre
  // of the fingertip's end sphere). Proportions follow adult anthropometry: middle > ring > index > pinky,
  // distal phalanges short, the pinky's tip level with the ring finger's last joint.
  var HAND = {
    index:  { x: 0.0262, y: 0.0925, z: 0.0010, L: [0.0395, 0.0232, 0.0128], radii: [0.0094, 0.0089, 0.0082, 0.0075], splay: 3 },
    middle: { x: 0.0088, y: 0.0960, z: 0.0000, L: [0.0445, 0.0270, 0.0140], radii: [0.0096, 0.0091, 0.0084, 0.0077], splay: 0 },
    ring:   { x: -0.0090, y: 0.0930, z: 0.0005, L: [0.0415, 0.0262, 0.0140], radii: [0.0091, 0.0086, 0.0079, 0.0073], splay: -3 },
    pinky:  { x: -0.0258, y: 0.0855, z: 0.0020, L: [0.0325, 0.0188, 0.0128], radii: [0.0081, 0.0076, 0.0071, 0.0066], splay: -7 },
    // CMC joint at the base of the palm; the metacarpal lives inside the thenar pad.
    thumb:  { x: 0.0190, y: 0.0175, z: 0.0070, L: [0.0430, 0.0305, 0.0190], radii: [0.0122, 0.0108, 0.0100, 0.0089],
              tilt: 34, palmar: 22, pron: 66 }
  };
  var FINGERS = ['index', 'middle', 'ring', 'pinky'];
  var CHAINS = ['index', 'middle', 'ring', 'pinky', 'thumb'];
  // (2026-11-07 fix pass) knuckle definition: PIP/DIP joints a touch fuller than the shafts between them
  // (the bones' waist does the rest) and the fingertips narrower, so fingers stop reading as uniform tubes
  FINGERS.forEach(function (n) { var r = HAND[n].radii; r[1] *= 1.05; r[2] *= 1.05; r[3] *= 0.88; });
  FINGERS.concat(['thumb']).forEach(function (n) { HAND[n].r = HAND[n].radii[0]; });
  var HAND_LENGTH = HAND.middle.y + HAND.middle.L[0] + HAND.middle.L[1] + HAND.middle.L[2] + HAND.middle.radii[3]; // ≈ 0.190

  // The pose the surface is sculpted in: fingers straight and fanned wide enough that neighbours never
  // touch beyond the web (the skin brings them back together), thumb at its rest angle.
  var BUILD = { index0: [0, 0, -10], middle0: [0, 0, 0], ring0: [0, 0, 9], pinky0: [0, 0, 17] };

  function handDetail(name) {
    if (name === 'xlow') return { name: 'xlow', h: 0.0036 };   // figures seen from across a room
    if (name === 'low') return { name: 'low', h: 0.0027 };
    if (name === 'med') return { name: 'med', h: 0.0019 };
    return { name: 'high', h: 0.0014 };
  }

  // Joint skeleton only (no meshes). Same joint names, pivots and rest quaternions for both sides.
  function buildSkeleton(s) {
    var THREE = T();
    var root = new THREE.Group();
    root.name = 'hand-' + (s > 0 ? 'R' : 'L');
    var joints = {}, tips = {};
    FINGERS.forEach(function (name) {
      var f = HAND[name], parent = root;
      for (var k = 0; k < 3; k++) {
        var j = new THREE.Group();
        j.name = name + k;
        if (k === 0) j.position.set(s * f.x, f.y, f.z); else j.position.set(0, f.L[k - 1], 0);
        var rest = new THREE.Quaternion();
        if (k === 0) rest.setFromEuler(new THREE.Euler(0, 0, -s * f.splay * D2R));
        j.quaternion.copy(rest);
        parent.add(j);
        joints[name + k] = { node: j, rest: rest };
        parent = j;
      }
      var tip = new THREE.Object3D(); tip.name = name + 'Tip'; tip.position.set(0, f.L[2], 0); parent.add(tip);
      tips[name] = tip; tip.userData.r = f.radii[3];
    });
    // Thumb: CMC on the radial side of the palm base; twisted about its own axis so it flexes across the
    // palm (opposition), tilted away from the index in the palm plane, and lifted toward the palm side.
    var th = HAND.thumb, parent = root;
    for (var k = 0; k < 3; k++) {
      var j = new THREE.Group();
      j.name = 'thumb' + k;
      var rest = new THREE.Quaternion();
      if (k === 0) {
        j.position.set(s * th.x, th.y, th.z);
        var qx = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), th.palmar * D2R);
        var qz = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -s * th.tilt * D2R);
        var qy = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -s * th.pron * D2R);
        rest.copy(qx).multiply(qz).multiply(qy);
      } else j.position.set(0, th.L[k - 1], 0);
      j.quaternion.copy(rest);
      parent.add(j);
      joints['thumb' + k] = { node: j, rest: rest };
      parent = j;
    }
    var ttip = new THREE.Object3D(); ttip.name = 'thumbTip'; ttip.position.set(0, th.L[2], 0); parent.add(ttip);
    tips.thumb = ttip; ttip.userData.r = th.radii[3];
    return { root: root, joints: joints, tips: tips, side: s };
  }

  /* ---------------- signed-distance sculpt (right hand, build pose) ---------------- */
  function smin(a, b, k) { var h = k - Math.abs(a - b); var m = a < b ? a : b; return h <= 0 ? m : m - h * h * 0.25 / k; }
  function smax(a, b, k) { return -smin(-a, -b, k); }
  // 2D uneven capsule in (rho, y): circle r1 at y=0, circle r2 at y=h, joined by tangents
  function capsule2(rho, y, r1, r2, h) {
    var b = (r1 - r2) / h, a = Math.sqrt(1 - b * b), k = -b * rho + a * y;
    if (k < 0) return Math.sqrt(rho * rho + y * y) - r1;
    if (k > a * h) { var dy = y - h; return Math.sqrt(rho * rho + dy * dy) - r2; }
    return a * rho + b * y - r1;
  }
  function ellipsoid(x, y, z, rx, ry, rz) {
    var ax = x / rx, ay = y / ry, az = z / rz;
    var k0 = Math.sqrt(ax * ax + ay * ay + az * az);
    var bx = ax / rx, by = ay / ry, bz = az / rz;
    var k1 = Math.sqrt(bx * bx + by * by + bz * bz);
    return k1 < 1e-12 ? -Math.min(rx, ry, rz) : k0 * (k0 - 1) / k1;
  }
  // 3x4 row-major affine helpers
  function invFrame(pos, quat) {          // root → local for a frame at pos with rotation quat
    var THREE = T(), m = new THREE.Matrix4().compose(pos, quat, new THREE.Vector3(1, 1, 1)).invert(), e = m.elements;
    return [e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14]];
  }

  // Palm core: a loft of superellipse sections (half-width a, dorsal / palmar half-depths bd / bp,
  // centre offset cx, exponent n) from the forearm stub up to the knuckle line. Keys every 2 cm in y.
  var PALM_Y0 = -0.06, PALM_DY = 0.02;
  var PALM_KEYS = [
    //  a       bd      bp      cx       n
    // below the wrist the stub tapers a little, so a scene's own (often slimmer) forearm can take over
    [0.0238, 0.0170, 0.0170, 0.0000, 2.05],   // y -0.06 stub end
    [0.0262, 0.0172, 0.0174, 0.0000, 2.10],   // y -0.04
    [0.0284, 0.0168, 0.0172, 0.0000, 2.20],   // y -0.02 wrist
    [0.0298, 0.0158, 0.0176, 0.0010, 2.30],   // y  0.00 wrist joint
    [0.0345, 0.0142, 0.0160, 0.0020, 2.45],   // y  0.02 heel of the hand
    [0.0390, 0.0128, 0.0138, 0.0018, 2.55],   // y  0.04
    [0.0408, 0.0119, 0.0124, 0.0008, 2.6],   // y  0.06
    [0.0410, 0.0112, 0.0116, 0.0002, 2.6],   // y  0.08 knuckle line
    [0.0400, 0.0106, 0.0110, 0.0000, 2.6]    // y  0.10
  ];
  function palmKey(y, out) {
    var t = (y - PALM_Y0) / PALM_DY, n = PALM_KEYS.length;
    if (t < 0) t = 0; if (t > n - 1) t = n - 1;
    var i = Math.min(Math.floor(t), n - 2), u = t - i;
    var a = PALM_KEYS[Math.max(i - 1, 0)], b = PALM_KEYS[i], c = PALM_KEYS[i + 1], d = PALM_KEYS[Math.min(i + 2, n - 1)];
    for (var f = 0; f < 5; f++) out[f] = crs(a[f], b[f], c[f], d[f], u);
    return out;
  }
  // knuckle-line height across the hand (dorsal top edge of the palm), through the MCP joints
  function knuckleY(x) {
    var P = [[-0.040, HAND.pinky.y - 0.010], [HAND.pinky.x, HAND.pinky.y], [HAND.ring.x, HAND.ring.y],
             [HAND.middle.x, HAND.middle.y], [HAND.index.x, HAND.index.y], [0.042, HAND.index.y - 0.008]];
    if (x <= P[0][0]) return P[0][1];
    for (var i = 0; i < P.length - 1; i++) {
      if (x <= P[i + 1][0]) { var u = (x - P[i][0]) / (P[i + 1][0] - P[i][0]); u = u * u * (3 - 2 * u); return P[i][1] + (P[i + 1][1] - P[i][1]) * u; }
    }
    return P[P.length - 1][1];
  }

  // Sculpt description from the build-pose skeleton (right hand). Returns { sdf(x,y,z), chains, bounds }.
  function handSculpt(wristLen) {
    var THREE = T();
    var sk = buildSkeleton(1);
    Object.keys(BUILD).forEach(function (n) { setJoint(sk.joints[n], BUILD[n], 1); });
    sk.root.updateMatrixWorld(true);
    var P = new THREE.Vector3(), Q = new THREE.Quaternion(), S = new THREE.Vector3();
    function frame(node) { node.matrixWorld.decompose(P, Q, S); return { p: P.clone(), q: Q.clone() }; }

    // bones: { inv, L, r1, r2, ez, zo } in the joint's own frame (Y along the bone, Z palmar)
    var chains = CHAINS.map(function (name) {
      var f = HAND[name], R = f.radii, isT = name === 'thumb', fr = [], bones = [];
      for (var k = 0; k < 3; k++) fr.push(frame(sk.joints[name + k].node));
      var tipF = frame(sk.tips[name]);
      var dir2 = new THREE.Vector3(0, 1, 0).applyQuaternion(fr[2].q);
      var end = tipF.p.clone().addScaledVector(dir2, R[3]);
      for (k = 0; k < 3; k++) {
        bones.push({
          inv: invFrame(fr[k].p, fr[k].q), L: f.L[k],
          r1: isT && k === 0 ? 0.0105 : R[k], r2: R[k + 1],
          ez1: isT ? [0.9, 0.86, 0.84][k] : [0.92, 0.89, 0.87][k], ez2: isT ? [0.86, 0.84, 0.8][k] : [0.89, 0.87, 0.85][k],
          zo1: isT ? [0.0010, 0.0007, 0.0005][k] : [0.0008, 0.0005, 0.0004][k], zo2: isT ? [0.0007, 0.0005, 0.0004][k] : [0.0005, 0.0004, 0.0003][k],
          waist: isT ? [0, 0.0006, 0][k] : [0.0009, 0.0008, 0.0003][k]
        });
      }
      var dir0 = new THREE.Vector3(0, 1, 0).applyQuaternion(fr[0].q);
      var base = isT ? fr[0].p.clone().addScaledVector(dir0, -0.022)
                     : new THREE.Vector3(f.x * 0.55, 0.012, -0.001);
      return {
        name: name, thumb: isT, bones: bones, frames: fr, R: R,
        // polyline for skin binding: base → joint 0 → joint 1 → joint 2 → fingertip end
        pts: [base, fr[0].p.clone(), fr[1].p.clone(), fr[2].p.clone(), end],
        axes: [0, 1, 2].map(function (k) {     // joint k's bone axis, averaged with its parent's so the zone plane bisects the joint
          var a = new THREE.Vector3(0, 1, 0).applyQuaternion(fr[k].q);
          var b = k ? new THREE.Vector3(0, 1, 0).applyQuaternion(fr[k - 1].q) : (isT ? a.clone() : fr[0].p.clone().sub(base).normalize());
          return a.add(b).normalize();
        }),
        rad: isT ? [0.015, R[0], R[1], R[2], R[3]] : [0.012, R[0], R[1], R[2], R[3]],
        // per joint skin zone [from, to] in metres of arc length around the joint
        zones: isT ? [[0.0, 0.034], [-0.0085, 0.0085], [-0.0065, 0.0065]] : [[-0.0085, 0.0095], [-0.0068, 0.0068], [-0.0058, 0.0058]],
        // cheap bound for culling: segment from joint 0 to the fingertip end
        b0: fr[0].p.clone(), b1: end, bR: (isT ? 0.0135 : 0.0105)
      };
    });

    // palm details, root space
    var th = chains[4], tA = th.frames[0].p, tB = th.frames[1].p;
    var tu = tB.clone().sub(tA).normalize();
    var tv = new THREE.Vector3(0, 0, 1).addScaledVector(tu, -tu.z).normalize();       // palmar, ⟂ thumb
    var tw = new THREE.Vector3().crossVectors(tu, tv);
    var thC = tA.clone().addScaledVector(tu, 0.017).addScaledVector(tv, -0.0045).add(new THREE.Vector3(-0.0065, -0.002, 0));
    var thenar = { c: thC, inv: invFrame(thC, new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(tw, tu, tv))),
                   r: [0.0160, 0.0285, 0.0120] };
    var hypo = { c: new THREE.Vector3(-0.0262, 0.036, 0.0045), r: [0.0118, 0.031, 0.0112] };
    var heads = FINGERS.map(function (n, i) {
      var f = HAND[n];
      return { x: f.x, y: f.y - 0.0015, z: f.z - 0.0016, r: f.radii[0] * 1.02,           // dorsal knuckle (metacarpal head)
               px: f.x * 1.04, py: f.y - 0.002, pz: f.z + 0.0036 };                        // palmar pad ridge
    });
    var bottom = wristLen > 0 ? -wristLen : -0.006;
    var kv = [0, 0, 0, 0, 0];

    function bone(b, x, y, z) {
      var m = b.inv;
      var lx = m[0] * x + m[1] * y + m[2] * z + m[3];
      var ly = m[4] * x + m[5] * y + m[6] * z + m[7];
      var t = ly / b.L; t = t < 0 ? 0 : t > 1 ? 1 : t; t = t * t * (3 - 2 * t);
      var ez = b.ez1 + (b.ez2 - b.ez1) * t, zo = b.zo1 + (b.zo2 - b.zo1) * t;
      var lz = (m[8] * x + m[9] * y + m[10] * z + m[11] - zo) / ez;
      var d = capsule2(Math.sqrt(lx * lx + lz * lz), ly, b.r1, b.r2, b.L) * ez;
      if (b.waist && ly > 0 && ly < b.L) { var sw = Math.sin(Math.PI * ly / b.L); d += b.waist * sw * sw; }
      return d;
    }
    function chainSdf(c, x, y, z) {
      var B = c.bones, R = c.R;
      var d = bone(B[0], x, y, z);
      d = Math.min(d, bone(B[1], x, y, z));     // consecutive bones share the joint sphere and its section,
      d = Math.min(d, bone(B[2], x, y, z));     // so a plain union is already smooth there
      // the fingertip pad (palmar)
      var m2 = B[2].inv, L2 = B[2].L, r3 = R[3];
      var px = m2[0] * x + m2[1] * y + m2[2] * z + m2[3], py = m2[4] * x + m2[5] * y + m2[6] * z + m2[7] - L2 * 0.42, pz = m2[8] * x + m2[9] * y + m2[10] * z + m2[11] - r3 * 0.34;
      d = smin(d, ellipsoid(px, py, pz, r3 * 0.84, L2 * 0.6 + r3 * 0.4, r3 * 0.55), 0.004);
      return d;
    }
    function segDist(x, y, z, a, b) {
      var abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z, apx = x - a.x, apy = y - a.y, apz = z - a.z;
      var t = (apx * abx + apy * aby + apz * abz) / (abx * abx + aby * aby + abz * abz);
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      var dx = apx - abx * t, dy = apy - aby * t, dz = apz - abz * t;
      return Math.sqrt(dx * dx + dy * dy + dz * dz);
    }
    function palmSdf(x, y, z) {
      palmKey(y, kv);
      var a = kv[0], bd = kv[1], bp = kv[2], cx = kv[3], n = kv[4];
      var u = Math.abs(x - cx) / a, b = z < 0 ? bd : bp, v = Math.abs(z) / b;
      var un = Math.pow(u, n), vn = Math.pow(v, n), r = Math.pow(un + vn, 1 / n), d;
      if (r < 1e-4) d = -Math.min(a, b);
      else {
        var rp = Math.pow(r, 1 - n), gx = (u > 0 ? un / u : 0) / a, gz = (v > 0 ? vn / v : 0) / b;
        var g = rp * Math.sqrt(gx * gx + gz * gz);
        d = (r - 1) / Math.max(g, 1e-4);
      }
      d = smax(d, y - (knuckleY(x) - 0.0015), 0.013);                     // rounded knuckle-line top
      d = smax(d, bottom - y, wristLen > 0 ? 0.008 : 0.018);               // forearm cut / rounded heel
      // thenar (ball of the thumb) and hypothenar (outer heel)
      var m = thenar.inv, ex = x - 0, lx = m[0] * x + m[1] * y + m[2] * z + m[3], ly = m[4] * x + m[5] * y + m[6] * z + m[7], lz = m[8] * x + m[9] * y + m[10] * z + m[11];
      d = smin(d, ellipsoid(lx, ly, lz, thenar.r[0], thenar.r[1], thenar.r[2]), 0.022);
      d = smin(d, ellipsoid(x - hypo.c.x, y - hypo.c.y, z - hypo.c.z, hypo.r[0], hypo.r[1], hypo.r[2]), 0.014);
      for (var i = 0; i < 4; i++) {
        var H = heads[i];
        var hx = x - H.x, hy = y - H.y, hz = z - H.z;
        d = smin(d, Math.sqrt(hx * hx + hy * hy + hz * hz) - H.r, 0.008);
      }
      // the pad ridge under the knuckles, palm side: a low soft rise
      for (i = 0; i < 3; i++) {
        var A = heads[i], Bq = heads[i + 1];
        d = smin(d, segDist(x, y, (z - A.pz) * 1.6 + A.pz, { x: A.px, y: A.py, z: A.pz }, { x: Bq.px, y: Bq.py, z: Bq.pz }) * 0.625 - 0.0044, 0.02);
      }
      return d;
    }
    var KF = 0.0062, KT = 0.014;
    function sdf(x, y, z) {
      var p = palmSdf(x, y, z), d = p;
      for (var c = 0; c < 5; c++) {
        var C = chains[c], k = C.thumb ? KT : KF;
        if (segDist(x, y, z, C.b0, C.b1) - C.bR - 0.002 >= p + k) continue;   // can't affect the blend
        var v = smin(p, chainSdf(C, x, y, z), k);
        if (v < d) d = v;
      }
      return d;
    }
    // bounds of the build-pose hand
    var lo = new THREE.Vector3(-0.048, bottom - 0.004, -0.024), hi = new THREE.Vector3(0.048, 0.1, 0.03);
    chains.forEach(function (c) { c.pts.forEach(function (p) { lo.min(p); hi.max(p); }); });
    lo.addScalar(-0.016); hi.addScalar(0.016);
    return { sdf: sdf, chains: chains, lo: lo, hi: hi, skeleton: sk };
  }

  /* ---------------- surface nets (dual contouring with gradient projection) ---------------- */
  function surfaceNets(sdf, lo, hi, h) {
    var nx = Math.ceil((hi.x - lo.x) / h) + 1, ny = Math.ceil((hi.y - lo.y) / h) + 1, nz = Math.ceil((hi.z - lo.z) / h) + 1;
    var F = new Float32Array(nx * ny * nz), sxy = nx * ny;
    // block culling: evaluate blocks far from the surface once, by their centre
    var B = 4, bx = Math.ceil((nx - 1) / B), by = Math.ceil((ny - 1) / B), bz = Math.ceil((nz - 1) / B);
    var bexact = new Uint8Array(bx * by * bz), bval = new Float32Array(bx * by * bz);
    var thr = B * h * 0.866 * 1.5 + h, i, j, k;
    for (k = 0; k < bz; k++) for (j = 0; j < by; j++) for (i = 0; i < bx; i++) {
      var v0 = sdf(lo.x + (i * B + B / 2) * h, lo.y + (j * B + B / 2) * h, lo.z + (k * B + B / 2) * h);
      var bi = i + bx * (j + by * k); bval[bi] = v0; bexact[bi] = Math.abs(v0) < thr ? 1 : 0;
    }
    function bidx(a, n) { return Math.min(Math.floor(a / B), n - 1); }
    for (k = 0; k < nz; k++) {
      var kz0 = bidx(k, bz), kz1 = k > 0 ? bidx(k - 1, bz) : kz0, z = lo.z + k * h;
      for (j = 0; j < ny; j++) {
        var jy0 = bidx(j, by), jy1 = j > 0 ? bidx(j - 1, by) : jy0, y = lo.y + j * h;
        for (i = 0; i < nx; i++) {
          var ix0 = bidx(i, bx), ix1 = i > 0 ? bidx(i - 1, bx) : ix0;
          var ex = bexact[ix0 + bx * (jy0 + by * kz0)] | bexact[ix1 + bx * (jy0 + by * kz0)] | bexact[ix0 + bx * (jy1 + by * kz0)] | bexact[ix1 + bx * (jy1 + by * kz0)] |
                   bexact[ix0 + bx * (jy0 + by * kz1)] | bexact[ix1 + bx * (jy0 + by * kz1)] | bexact[ix0 + bx * (jy1 + by * kz1)] | bexact[ix1 + bx * (jy1 + by * kz1)];
          F[i + nx * j + sxy * k] = ex ? sdf(lo.x + i * h, y, z) : bval[ix0 + bx * (jy0 + by * kz0)];
        }
      }
    }
    // one vertex per sign-changing cell
    var cnx = nx - 1, cny = ny - 1, cnz = nz - 1, cid = new Int32Array(cnx * cny * cnz).fill(-1);
    var pos = [], nrm = [];
    var CO = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
    var ED = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    var fv = new Float32Array(8), e = h * 0.3;
    for (k = 0; k < cnz; k++) for (j = 0; j < cny; j++) for (i = 0; i < cnx; i++) {
      var base = i + nx * j + sxy * k, mask = 0;
      for (var c = 0; c < 8; c++) { var o = CO[c]; fv[c] = F[base + o[0] + nx * o[1] + sxy * o[2]]; if (fv[c] < 0) mask |= 1 << c; }
      if (mask === 0 || mask === 255) continue;
      var ax = 0, ay = 0, az = 0, cnt = 0;
      for (var q = 0; q < 12; q++) {
        var e0 = ED[q][0], e1 = ED[q][1], f0 = fv[e0], f1 = fv[e1];
        if ((f0 < 0) === (f1 < 0)) continue;
        var t = f0 / (f0 - f1), A = CO[e0], Bc = CO[e1];
        ax += A[0] + (Bc[0] - A[0]) * t; ay += A[1] + (Bc[1] - A[1]) * t; az += A[2] + (Bc[2] - A[2]) * t; cnt++;
      }
      var px = lo.x + (i + ax / cnt) * h, py = lo.y + (j + ay / cnt) * h, pz = lo.z + (k + az / cnt) * h;
      // project onto the surface along the field gradient (tetrahedral differences), twice
      var gx = 0, gy = 0, gz = 0;
      for (var it = 0; it < 2; it++) {
        var a1 = sdf(px + e, py - e, pz - e), a2 = sdf(px - e, py - e, pz + e), a3 = sdf(px - e, py + e, pz - e), a4 = sdf(px + e, py + e, pz + e);
        gx = a1 - a2 - a3 + a4; gy = -a1 - a2 + a3 + a4; gz = -a1 + a2 - a3 + a4;
        var f = (a1 + a2 + a3 + a4) * 0.25, gl = Math.sqrt(gx * gx + gy * gy + gz * gz) / (4 * e);
        if (gl > 1e-6 && it === 0) {
          var sc = f / (gl * gl * 4 * e);
          var mx = -gx * sc, my = -gy * sc, mz = -gz * sc, ml = Math.sqrt(mx * mx + my * my + mz * mz);
          if (ml > h) { mx *= h / ml; my *= h / ml; mz *= h / ml; }
          px += mx; py += my; pz += mz;
        }
      }
      var gn = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
      cid[i + cnx * j + cnx * cny * k] = pos.length / 3;
      pos.push(px, py, pz); nrm.push(gx / gn, gy / gn, gz / gn);
    }
    // quads across every sign-changing grid edge
    var idx = [];
    function cell(a, b, c) { return cid[a + cnx * b + cnx * cny * c]; }
    function quad(v0, v1, v2, v3, flip) {
      if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return;
      if (flip) { var tmp = v1; v1 = v3; v3 = tmp; }
      // split along the shorter diagonal
      var d02 = (pos[v0 * 3] - pos[v2 * 3]) ** 2 + (pos[v0 * 3 + 1] - pos[v2 * 3 + 1]) ** 2 + (pos[v0 * 3 + 2] - pos[v2 * 3 + 2]) ** 2;
      var d13 = (pos[v1 * 3] - pos[v3 * 3]) ** 2 + (pos[v1 * 3 + 1] - pos[v3 * 3 + 1]) ** 2 + (pos[v1 * 3 + 2] - pos[v3 * 3 + 2]) ** 2;
      if (d02 <= d13) idx.push(v0, v1, v2, v0, v2, v3); else idx.push(v0, v1, v3, v1, v2, v3);
    }
    for (k = 1; k < cnz; k++) for (j = 1; j < cny; j++) for (i = 0; i < cnx; i++) {        // x edges
      var a0 = F[i + nx * j + sxy * k], a1x = F[i + 1 + nx * j + sxy * k];
      if ((a0 < 0) !== (a1x < 0)) quad(cell(i, j - 1, k - 1), cell(i, j, k - 1), cell(i, j, k), cell(i, j - 1, k), a0 >= 0);
    }
    for (k = 1; k < cnz; k++) for (j = 0; j < cny; j++) for (i = 1; i < cnx; i++) {        // y edges
      var b0 = F[i + nx * j + sxy * k], b1 = F[i + nx * (j + 1) + sxy * k];
      if ((b0 < 0) !== (b1 < 0)) quad(cell(i - 1, j, k - 1), cell(i - 1, j, k), cell(i, j, k), cell(i, j, k - 1), b0 >= 0);
    }
    for (k = 0; k < cnz; k++) for (j = 1; j < cny; j++) for (i = 1; i < cnx; i++) {        // z edges
      var c0 = F[i + nx * j + sxy * k], c1 = F[i + nx * j + sxy * (k + 1)];
      if ((c0 < 0) !== (c1 < 0)) quad(cell(i - 1, j - 1, k), cell(i, j - 1, k), cell(i, j, k), cell(i - 1, j, k), c0 >= 0);
    }
    // make every triangle face outward (agree with the field gradient)
    for (var tI = 0; tI < idx.length; tI += 3) {
      var A0 = idx[tI] * 3, B0 = idx[tI + 1] * 3, C0 = idx[tI + 2] * 3;
      var ux = pos[B0] - pos[A0], uy = pos[B0 + 1] - pos[A0 + 1], uz = pos[B0 + 2] - pos[A0 + 2];
      var vx = pos[C0] - pos[A0], vy = pos[C0 + 1] - pos[A0 + 1], vz = pos[C0 + 2] - pos[A0 + 2];
      var fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
      var sx = nrm[A0] + nrm[B0] + nrm[C0], sy = nrm[A0 + 1] + nrm[B0 + 1] + nrm[C0 + 1], sz = nrm[A0 + 2] + nrm[B0 + 2] + nrm[C0 + 2];
      if (fx * sx + fy * sy + fz * sz < 0) { var sw = idx[tI + 1]; idx[tI + 1] = idx[tI + 2]; idx[tI + 2] = sw; }
    }
    return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), idx: idx };
  }

  /* ---------------- skin binding ---------------- */
  // For each vertex: up to two influences (chain joint + fraction of that joint's rotation) and a mix.
  // code = chain*3 + joint, or -1 for the rigid palm.
  function bindSkin(pos, chains) {
    var nV = pos.length / 3;
    var NI = 3, bcode = new Int8Array(nV * NI), frac = new Float32Array(nV * NI), mix = new Float32Array(nV * NI);
    var nC = chains.length, dC = new Float64Array(nC), cC = new Int8Array(nC), wC = new Float64Array(nC);
    // arc-length tables
    chains.forEach(function (c) {
      c.s = [0];
      for (var i = 1; i < c.pts.length; i++) c.s.push(c.s[i - 1] + c.pts[i].distanceTo(c.pts[i - 1]));
    });
    for (var v = 0; v < nV; v++) {
      var x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
      for (var ci = 0; ci < nC; ci++) {
        var C = chains[ci], best = 1e9, bs = 0;
        for (var g = 0; g < C.pts.length - 1; g++) {
          var a = C.pts[g], b = C.pts[g + 1];
          var abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z, L2 = abx * abx + aby * aby + abz * abz;
          var t = ((x - a.x) * abx + (y - a.y) * aby + (z - a.z) * abz) / L2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          var dx = x - a.x - abx * t, dy = y - a.y - aby * t, dz = z - a.z - abz * t;
          var d = Math.sqrt(dx * dx + dy * dy + dz * dz) - (C.rad[g] + (C.rad[g + 1] - C.rad[g]) * t);
          if (d < best) { best = d; bs = C.s[g] + (C.s[g + 1] - C.s[g]) * t; }
        }
        dC[ci] = best;
        // joint level and fraction: the last joint whose zone has started. Measured along each joint's own
        // bone axis from its pivot (a plane), so it is smooth everywhere, unlike a polyline projection.
        var code = -1, w = 0;
        for (var jn = 2; jn >= 0; jn--) {
          var pv = C.pts[jn + 1], ax = C.axes[jn];
          var ts = (x - pv.x) * ax.x + (y - pv.y) * ax.y + (z - pv.z) * ax.z;
          if (ts > C.zones[jn][0]) { var u = Math.min((ts - C.zones[jn][0]) / (C.zones[jn][1] - C.zones[jn][0]), 1); w = u * u * (3 - 2 * u); code = ci * 3 + jn; break; }
        }
        cC[ci] = code; wC[ci] = w;
      }
      // soft-min over all chains (continuous everywhere): fingers hand over sharply to their neighbours,
      // the thumb softly, so the thenar and the first web stretch instead of folding
      var dmin = 1e9;
      for (ci = 0; ci < nC; ci++) if (dC[ci] < dmin) dmin = dC[ci];
      var ws = [], tot = 0;
      for (ci = 0; ci < nC; ci++) {
        var ww = Math.exp(-(dC[ci] - dmin) / (chains[ci].thumb ? 0.0085 : 0.0011));
        ws.push([ww, ci]); tot += ww;
      }
      ws.sort(function (a, b) { return b[0] - a[0]; });
      var kept = ws[0][0] + ws[1][0] + ws[2][0];
      for (var n = 0; n < NI; n++) {
        var o = v * NI + n, cc = ws[n][1];
        bcode[o] = cC[cc]; frac[o] = wC[cc]; mix[o] = ws[n][0] / kept;
      }
    }
    return { NI: NI, code: bcode, frac: frac, mix: mix };
  }

  // Shared, per (detail, wrist length): rest surface + binding for the right hand; the left is mirrored.
  function handSurface(det, wristLen, s) {
    var key = 'handsurf|' + det.name + '|' + wristLen;
    var R = GEO[key];
    if (!R) {
      var t0 = (window.performance || Date).now();
      var sc = handSculpt(wristLen);
      var m = surfaceNets(sc.sdf, sc.lo, sc.hi, det.h);
      var bind = bindSkin(m.pos, sc.chains);
      // build-pose joint frames (root space) for the skin, by chain*3 + joint
      var frames = [];
      sc.chains.forEach(function (c) { c.frames.forEach(function (f) { frames.push(f); }); });
      var buildLocal = [];
      CHAINS.forEach(function (n) { for (var k = 0; k < 3; k++) buildLocal.push(sc.skeleton.joints[n + k].node.quaternion.clone()); });
      R = GEO[key] = { pos: m.pos, nrm: m.nrm, idx: m.idx, bind: bind, frames: frames, buildLocal: buildLocal,
                       ms: (window.performance || Date).now() - t0 };
    }
    if (s > 0) return R;
    var keyL = key + '|L';
    if (!GEO[keyL]) {
      var p = new Float32Array(R.pos), n = new Float32Array(R.nrm), ix = R.idx.slice();
      for (var i = 0; i < p.length; i += 3) { p[i] = -p[i]; n[i] = -n[i]; }
      for (i = 0; i < ix.length; i += 3) { var t = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = t; }
      var THREE = T();
      var frames = R.frames.map(function (f) {   // mirror across x: p.x → -p.x, rotation (x,y,z,w) → (x,-y,-z,w)
        return { p: new THREE.Vector3(-f.p.x, f.p.y, f.p.z), q: new THREE.Quaternion(f.q.x, -f.q.y, -f.q.z, f.q.w) };
      });
      var bl = R.buildLocal.map(function (q) { return new THREE.Quaternion(q.x, -q.y, -q.z, q.w); });
      GEO[keyL] = { pos: p, nrm: n, idx: ix, bind: R.bind, frames: frames, buildLocal: bl, ms: 0 };
    }
    return GEO[keyL];
  }

  // A skinned hand surface for one rig. Returns { mesh, update(force) }.
  var NQ = 16;
  function handSkin(sk, mat, det, wristLen) {
    var THREE = T();
    var S = handSurface(det, wristLen, sk.side);
    var nV = S.pos.length / 3;
    var g = new THREE.BufferGeometry();
    var pa = new THREE.BufferAttribute(new Float32Array(S.pos), 3), na = new THREE.BufferAttribute(new Float32Array(S.nrm), 3);
    pa.setUsage(THREE.DynamicDrawUsage); na.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', pa); g.setAttribute('normal', na);
    g.setIndex(S.idx);
    g.computeBoundingSphere();
    g.boundingSphere.radius *= 1.08;
    var mesh = new THREE.Mesh(g, mat);
    mesh.name = 'hand-surface';
    mesh.castShadow = true; mesh.receiveShadow = true;

    var J = [];
    CHAINS.forEach(function (n) { for (var k = 0; k < 3; k++) J.push(sk.joints[n + k].node); });
    var last = new Float32Array(J.length * 4).fill(NaN);
    var M = new Float32Array(J.length * (NQ + 1) * 12);
    var qb = new THREE.Quaternion(), qr = new THREE.Quaternion(), qw = new THREE.Quaternion(), qi = new THREE.Quaternion();
    var Sp = new Float32Array(12), Sn = new Float32Array(12), Dm = new Float32Array(12);
    var P = S.pos, N = S.nrm, bind = S.bind, out = pa.array, outN = na.array;

    function setRot(q, o) {   // quaternion → 3x3 into o[0..2,4..6,8..10]
      var x = q.x, y = q.y, z = q.z, w = q.w, x2 = x + x, y2 = y + y, z2 = z + z;
      var xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
      o[0] = 1 - (yy + zz); o[1] = xy - wz; o[2] = xz + wy;
      o[4] = xy + wz; o[5] = 1 - (xx + zz); o[6] = yz - wx;
      o[8] = xz - wy; o[9] = yz + wx; o[10] = 1 - (xx + yy);
    }
    function mul(A, B, o, off) {   // o[off..] = A * B (3x4 affine)
      for (var r = 0; r < 3; r++) {
        var a0 = A[r * 4], a1 = A[r * 4 + 1], a2 = A[r * 4 + 2], a3 = A[r * 4 + 3];
        o[off + r * 4] = a0 * B[0] + a1 * B[4] + a2 * B[8];
        o[off + r * 4 + 1] = a0 * B[1] + a1 * B[5] + a2 * B[9];
        o[off + r * 4 + 2] = a0 * B[2] + a1 * B[6] + a2 * B[10];
        o[off + r * 4 + 3] = a0 * B[3] + a1 * B[7] + a2 * B[11] + a3;
      }
    }
    function update(force) {
      var changed = !!force;
      for (var j = 0; j < J.length; j++) {
        var q = J[j].quaternion, o = j * 4;
        if (last[o] !== q.x || last[o + 1] !== q.y || last[o + 2] !== q.z || last[o + 3] !== q.w) {
          changed = true; last[o] = q.x; last[o + 1] = q.y; last[o + 2] = q.z; last[o + 3] = q.w;
        }
      }
      if (!changed) return false;
      // per joint: rotation about the build-pose pivot by a fraction of the joint's change since the build pose
      for (var c = 0; c < 5; c++) {
        Sp.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
        for (var k = 0; k < 3; k++) {
          var ji = c * 3 + k, F = S.frames[ji];
          qr.copy(S.buildLocal[ji]).invert().multiply(J[ji].quaternion);             // local change
          qb.copy(F.q).multiply(qr).multiply(qi.copy(F.q).invert());                   // in root space
          if (qb.w < 0) { qb.x = -qb.x; qb.y = -qb.y; qb.z = -qb.z; qb.w = -qb.w; }
          for (var s = 0; s <= NQ; s++) {
            qw.set(0, 0, 0, 1).slerp(qb, s / NQ);
            setRot(qw, Dm);
            var px = F.p.x, py = F.p.y, pz = F.p.z;
            Dm[3] = px - (Dm[0] * px + Dm[1] * py + Dm[2] * pz);
            Dm[7] = py - (Dm[4] * px + Dm[5] * py + Dm[6] * pz);
            Dm[11] = pz - (Dm[8] * px + Dm[9] * py + Dm[10] * pz);
            mul(Sp, Dm, M, (ji * (NQ + 1) + s) * 12);
          }
          var e = (ji * (NQ + 1) + NQ) * 12;
          for (var u = 0; u < 12; u++) Sn[u] = M[e + u];
          Sp.set(Sn);
        }
      }
      var bc = bind.code, bf = bind.frac, bm = bind.mix, NI = bind.NI;
      var m = Dm;
      for (var v = 0; v < nV; v++) {
        for (var z = 0; z < 12; z++) m[z] = 0;
        for (var n = 0, o = v * NI; n < NI; n++, o++) acc(bc[o], bf[o], bm[o]);
        var i3 = v * 3, x = P[i3], y = P[i3 + 1], zz = P[i3 + 2];
        out[i3] = m[0] * x + m[1] * y + m[2] * zz + m[3];
        out[i3 + 1] = m[4] * x + m[5] * y + m[6] * zz + m[7];
        out[i3 + 2] = m[8] * x + m[9] * y + m[10] * zz + m[11];
        x = N[i3]; y = N[i3 + 1]; zz = N[i3 + 2];
        var nx = m[0] * x + m[1] * y + m[2] * zz, ny = m[4] * x + m[5] * y + m[6] * zz, nz = m[8] * x + m[9] * y + m[10] * zz;
        var l = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
        outN[i3] = nx * l; outN[i3 + 1] = ny * l; outN[i3 + 2] = nz * l;
      }
      pa.needsUpdate = true; na.needsUpdate = true;
      return true;
      function acc(code, w, wt) {
        if (wt <= 0) return;
        if (code < 0) { m[0] += wt; m[5] += wt; m[10] += wt; return; }
        var f = w * NQ, i0 = Math.min(Math.floor(f), NQ - 1), t = f - i0;
        var b0 = (code * (NQ + 1) + i0) * 12, b1 = b0 + 12, w0 = wt * (1 - t), w1 = wt * t;
        for (var z2 = 0; z2 < 12; z2++) m[z2] += M[b0 + z2] * w0 + M[b1 + z2] * w1;
      }
    }
    // safety net for code that turns finger joints directly: re-skin before drawing if they moved
    mesh.onBeforeRender = function () { update(false); };
    return { mesh: mesh, update: update, verts: nV, buildMs: S.ms };
  }

  function buildHandRig(side, mat, det, wristLen) {
    var s = (side === 'left' || side === 'L' || side === -1) ? -1 : 1;
    var sk = buildSkeleton(s);
    var skin = handSkin(sk, mat, det, wristLen || 0);
    sk.root.add(skin.mesh);
    sk.meshes = [skin.mesh];
    sk.skin = skin.update;
    sk.skinInfo = skin;
    return sk;
  }

  /* Hand shapes. Angles in degrees, right-hand convention (mirrored automatically for the left).
   * Finger joints: [flex (toward palm, +), twist, spread].
   * Shorthand: fingers: [mcp, pip, dip]; spread: [index, middle, ring, pinky], + = away from the middle
   * finger (middle: + = toward the index). */
  var SHAPES = {
    // the hand at rest: a soft cascade, each finger a little more curled than the one before it
    relaxed: { index: [10, 24, 12], middle: [14, 30, 15], ring: [18, 33, 16], pinky: [22, 34, 17], spread: [-2, 0, -2.5, -4],
               thumb: [[6, 4, -8], [10], [12]] },
    // a flat open hand, fingers gently fanned (never dead straight: a few degrees of natural flex)
    open:    { index: [2, 5, 3], middle: [2, 5, 3], ring: [2, 6, 3], pinky: [3, 7, 4], spread: [2, 0, 2, 3],
               thumb: [[-8, 0, 6], [2], [-4]] },
    // (2026-11-07 fix pass) middle/ring/pinky curl fully so their tips press into the palm (no OK-sign hole),
    // ring and pinky drawn in toward the middle; the index keeps a few degrees of life instead of a dead-straight stick
    point:   { index: [8, 6, 3], middle: [94, 102, 66], ring: [95, 102, 64], pinky: [96, 100, 60], spread: [0, -2, -5, -9],
               thumb: 'tuck' },
    pinch:   { index: [36, 42, 16], middle: [38, 40, 18], ring: [46, 42, 20], pinky: [54, 44, 22], spread: [0, 0, -2, -3],
               thumb: 'pinch' },
    fist:    { index: [86, 100, 54], middle: [88, 102, 52], ring: [90, 100, 52], pinky: [92, 96, 48], spread: [0, -1, -3, -5],
               thumb: 'tuckIndex' }
  };
  var SOLVED = {};   // solved thumb angles per side+shape

  function shapeFingerAngles(name) {
    var sh = SHAPES[name] || SHAPES.relaxed, out = {};
    FINGERS.forEach(function (f, i) {
      // right hand: +z rotation turns a finger toward -X (the ulnar side, away from the thumb)
      var a = sh[f], sp = sh.spread[i] * (f === 'index' || f === 'middle' ? -1 : 1);
      out[f + '0'] = [a[0], 0, sp]; out[f + '1'] = [a[1], 0, 0]; out[f + '2'] = [a[2], 0, 0];
    });
    return out;
  }

  // Euler degrees (right-hand convention) → quaternion for side s
  var _e, _q;
  function quatFrom(a, s, target) {
    var THREE = T();
    _e = _e || new THREE.Euler();
    target = target || new THREE.Quaternion();
    _e.set((a[0] || 0) * D2R, (a[1] || 0) * D2R * s, (a[2] || 0) * D2R * s, 'XYZ');
    return target.setFromEuler(_e);
  }
  function setJoint(j, a, s) {
    _q = _q || new (T().Quaternion)();
    quatFrom(a, s, _q);
    j.node.quaternion.copy(j.rest).multiply(_q);
  }

  // Coordinate-descent solve of the thumb chain so its tip lands on a target (pinch / tuck).
  function solveThumb(rig, angles, mode) {
    var THREE = T(), s = rig.side, J = rig.joints;
    var key = s + '|' + mode;
    if (SOLVED[key]) return SOLVED[key];
    var saved = {};
    Object.keys(J).forEach(function (n) { saved[n] = J[n].node.quaternion.clone(); });
    Object.keys(angles).forEach(function (n) { if (J[n]) setJoint(J[n], angles[n], s); });
    var root = rig.root, inv = new THREE.Matrix4();
    var v = new THREE.Vector3(), tgt = new THREE.Vector3(), ax = new THREE.Vector3(), mq = new THREE.Quaternion();
    root.updateMatrixWorld(true);
    inv.copy(root.matrixWorld).invert();
    function local(o, out) { return out.setFromMatrixPosition(o.matrixWorld).applyMatrix4(inv); }
    var rT = rig.tips.thumb.userData.r;
    // target, in hand-root space
    if (mode === 'pinch') {
      var it = rig.tips.index, rI = it.userData.r;
      local(it, tgt);
      // pad side of the index tip: its local +Z (palmar), leaning a little toward the thumb side
      mq.setFromRotationMatrix(new THREE.Matrix4().extractRotation(it.matrixWorld));
      var rootQ = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(root.matrixWorld)).invert();
      ax.set(s * 0.35, -0.25, 1).normalize().applyQuaternion(mq).applyQuaternion(rootQ);
      tgt.addScaledVector(ax, (rI + rT) * 0.92);
    } else {
      // tuck: thumb pad rests on the back of the middle (or index) finger's middle phalanx
      var fn = mode === 'tuckIndex' ? 'index1' : 'middle1';
      var jn = J[fn].node, len = HAND[fn.replace(/\d/, '')].L[1], rF = HAND[fn.replace(/\d/, '')].r * 0.86;
      var mid = new THREE.Vector3(0, len * 0.55, 0); jn.localToWorld(mid); mid.applyMatrix4(inv);
      mq.setFromRotationMatrix(new THREE.Matrix4().extractRotation(jn.matrixWorld));
      var rootQ2 = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(root.matrixWorld)).invert();
      ax.set(0, 0, -1).applyQuaternion(mq).applyQuaternion(rootQ2);
      tgt.copy(mid).addScaledVector(ax, (rF + rT) * 0.9);
    }
    var init = mode === 'pinch' ? [34, 0, -10, 16, 12] : [30, 0, -14, 36, 26];
    var lo = [-30, -20, -45, -10, -20], hi = [70, 20, 30, 70, 80];
    function apply(p) {
      setJoint(J.thumb0, [p[0], p[1], p[2]], s); setJoint(J.thumb1, [p[3], 0, 0], s); setJoint(J.thumb2, [p[4], 0, 0], s);
      root.updateMatrixWorld(true);
    }
    // keep the thumb clear of the index finger's middle phalanx and the palm while reaching
    var avoid = [];
    function cost(p) {
      for (var i = 0; i < 5; i++) if (p[i] < lo[i] || p[i] > hi[i]) return 1e9;
      apply(p);
      local(rig.tips.thumb, v);
      var e = v.distanceTo(tgt) / 0.001, reg = 0;
      for (i = 0; i < 5; i++) { var dd = (p[i] - init[i]) / 45; reg += dd * dd; }
      return e * e + reg * 2;
    }
    var p = init.slice(), c = cost(p), step = 10;
    for (var it2 = 0; it2 < 600 && step > 0.03; it2++) {
      var improved = false;
      for (var i = 0; i < 5; i++) for (var sg = -1; sg <= 1; sg += 2) {
        var q = p.slice(); q[i] += sg * step;
        var cq = cost(q);
        if (cq < c) { p = q; c = cq; improved = true; }
      }
      if (!improved) step *= 0.5;
    }
    Object.keys(saved).forEach(function (n) { J[n].node.quaternion.copy(saved[n]); });
    root.updateMatrixWorld(true);
    var res = { thumb0: [p[0], p[1], p[2]], thumb1: [p[3], 0, 0], thumb2: [p[4], 0, 0] };
    SOLVED[key] = res;
    return res;
  }

  // shape name → joint-angle map (right-hand convention). Needs a rig for solved thumbs.
  function handShapeAngles(name, rig) {
    var sh = SHAPES[name] || SHAPES.relaxed, out = shapeFingerAngles(name);
    if (Array.isArray(sh.thumb)) { out.thumb0 = sh.thumb[0]; out.thumb1 = sh.thumb[1]; out.thumb2 = sh.thumb[2]; }
    else {
      var sol = solveThumb(rig, out, sh.thumb);
      out.thumb0 = sol.thumb0; out.thumb1 = sol.thumb1; out.thumb2 = sol.thumb2;
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * Pose machinery (shared): a resolved pose = { q: {joint: Quaternion}, root: Vector3 }
   * ------------------------------------------------------------------ */
  function makePoser(joints, resolve, applyRoot) {
    var THREE = T(), ID = new THREE.Quaternion(), tmp = new THREE.Quaternion();
    var names = Object.keys(joints);
    var current = null, committed = null, cache = {};
    function res(target) {
      if (target && target.q && target.root) return target;
      if (typeof target === 'string') return cache[target] || (cache[target] = resolve(target));
      return resolve(target);
    }
    function apply(a, b, t) {
      for (var i = 0; i < names.length; i++) {
        var n = names[i], J = joints[n];
        var qa = a.q[n] || ID, qb = b ? (b.q[n] || ID) : null;
        if (b) tmp.copy(qa).slerp(qb, t); else tmp.copy(qa);
        J.node.quaternion.copy(J.rest).multiply(tmp);
      }
      var r = new THREE.Vector3().copy(a.root);
      if (b) r.lerp(b.root, t);
      applyRoot(r);
    }
    return {
      pose: function (target, t) {
        var to = res(target);
        if (t == null || t >= 1 || !committed) { apply(to); committed = to; current = to; return; }
        apply(committed, to, clamp(t, 0, 1));
      },
      blend: function (a, b, t) { apply(res(a), res(b), clamp(t, 0, 1)); },
      resolve: res,
      committed: function () { return committed; }
    };
  }

  /* ------------------------------------------------------------------ *
   * ORB.models.hand(opts)                                               *
   * ------------------------------------------------------------------ */
  function hand(opts) {
    opts = opts || {};
    var THREE = T();
    var mat = opts.material || clayMat();
    var det = handDetail(opts.detail || 'high');
    var rig = buildHandRig(opts.side || 'right', mat, det, opts.wrist == null ? 0.055 : opts.wrist);
    var group = new THREE.Group();
    group.name = 'hand';
    group.add(rig.root);
    if (opts.scale) group.scale.setScalar(opts.scale);

    var joints = {};
    Object.keys(rig.joints).forEach(function (n) { joints[n] = rig.joints[n]; });
    joints.wrist = { node: rig.root, rest: new THREE.Quaternion() };

    function resolve(spec) {
      var base = {}, ang = {};
      if (typeof spec === 'string') spec = { shape: spec };
      if (spec.shape || spec.extends) base = handShapeAngles(spec.shape || spec.extends, rig);
      Object.keys(base).forEach(function (n) { ang[n] = base[n]; });
      Object.keys(spec).forEach(function (n) { if (joints[n]) ang[n] = spec[n]; });
      var q = {};
      Object.keys(ang).forEach(function (n) { q[n] = quatFrom(ang[n], rig.side); });
      return { q: q, root: new THREE.Vector3() };
    }
    var poser = makePoser(joints, resolve, function () { rig.skin(); });
    poser.pose(opts.pose || 'open');

    return {
      group: group,
      joints: joints,
      side: rig.side > 0 ? 'right' : 'left',
      shapes: Object.keys(SHAPES),
      length: HAND_LENGTH,
      pose: poser.pose,
      blend: poser.blend,
      tip: function (name, out) {
        out = out || new THREE.Vector3();
        group.updateMatrixWorld(true);
        return out.setFromMatrixPosition(rig.tips[name || 'index'].matrixWorld);
      },
      tipNode: function (name) { return rig.tips[name || 'index']; },
      // re-skin now (pose/blend do this themselves; call it after turning finger joints by hand)
      update: function () { rig.skin(true); },
      meshes: rig.meshes,
      info: { verts: rig.skinInfo.verts, tris: rig.meshes[0].geometry.index.count / 3, buildMs: rig.skinInfo.buildMs },
      dispose: function () { if (!opts.material && mat.dispose) mat.dispose(); }
    };
  }
  hand.shapes = Object.keys(SHAPES);

  /* ------------------------------------------------------------------ *
   * Figure                                                              *
   * ------------------------------------------------------------------ */
  var FIG = {
    pelvisY: 0.98,
    torsoOff: [0, 0.08, 0],
    neckOff: [0, 0.425, -0.016],
    headOff: [0, 0.072, 0.006],
    shoulderOff: [0.182, 0.352, -0.006],
    hipOff: [0.091, -0.07, 0.004],
    upperArm: { L: 0.295, r1: 0.050, r2: 0.036, o: { bulge: 0.005, peak: 0.34, ez: 0.96 } },
    forearm:  { L: 0.255, r1: 0.036, r2: 0.0245, o: { bulge: 0.0055, peak: 0.3, ex: 1.12, ez: 0.84 } },
    thigh:    { L: 0.420, r1: 0.087, r2: 0.051, o: { bulge: 0.004, peak: 0.3, back: -0.004 } },
    shin:     { L: 0.405, r1: 0.049, r2: 0.0325, o: { bulge: 0.0095, peak: 0.32, back: -0.011, ex: 0.94 } },
    neck:     { L: 0.075, r1: 0.054, r2: 0.049 },
    ankleY: 0.085,
    height: 1.75
  };

  function figDetail(name) {
    if (name === 'low') return { M: 20, N: 22, bodyM: 32, sub: 3, hand: handDetail('xlow') };
    if (name === 'med') return { M: 28, N: 32, bodyM: 44, sub: 4, hand: handDetail('xlow') };
    return { M: 40, N: 44, bodyM: 64, sub: 6, hand: handDetail('low') };
  }

  function pelvisGeo(det) {
    return cached('pelvis|' + det.bodyM, function () {
      // local to the pelvis joint (world y 0.98 standing)
      var keys = [
        { y: 0.115, rx: 0.128, rz: 0.090, z: 0.004, p: 2.2 },
        { y: 0.050, rx: 0.141, rz: 0.097, z: -0.004, p: 2.3 },
        { y: -0.020, rx: 0.157, rz: 0.108, z: -0.016, p: 2.4 },
        { y: -0.072, rx: 0.150, rz: 0.104, z: -0.022, p: 2.4 },
        { y: -0.108, rx: 0.112, rz: 0.084, z: -0.022, p: 2.2 }
      ];
      return loft(keys, { sub: det.sub + 2, topH: 0.03, botH: 0.04, M: det.bodyM, domeN: 10, botPole: { z: -0.008 } });
    });
  }
  function chestGeo(det) {
    return cached('chest|' + det.bodyM, function () {
      // local to the torso joint (world y 1.06 standing). Waist → ribcage → chest → shoulder line → neck base.
      var keys = [
        { y: 0.392, rx: 0.090, rz: 0.066, z: -0.014, p: 2.2 },
        { y: 0.365, rx: 0.138, rz: 0.088, z: -0.006, p: 2.5 },
        { y: 0.325, rx: 0.160, rz: 0.104, z: 0.004, p: 2.6 },
        { y: 0.265, rx: 0.160, rz: 0.110, z: 0.012, p: 2.5 },
        { y: 0.185, rx: 0.149, rz: 0.106, z: 0.012, p: 2.35 },
        { y: 0.100, rx: 0.135, rz: 0.096, z: 0.006, p: 2.2 },
        { y: 0.020, rx: 0.126, rz: 0.090, z: 0.003, p: 2.2 }
      ];
      return loft(keys, { sub: det.sub + 2, topH: 0.03, botH: 0.05, M: det.bodyM, domeN: 12, topPole: { z: -0.016 } });
    });
  }
  // Trapezius: a flattened soft bar from the neck base down to each shoulder joint, so the shoulder
  // line slopes from the neck into the deltoid instead of reading as a box with arms attached.
  function trapGeo(s, det) {
    return cached('trap|' + s + '|' + det.M, function () {
      var THREE = T();
      var a = new THREE.Vector3(s * 0.052, FIG.shoulderOff[1] + 0.046, FIG.shoulderOff[2] - 0.004);
      var b = new THREE.Vector3(s * (FIG.shoulderOff[0] - 0.012), FIG.shoulderOff[1] + 0.004, FIG.shoulderOff[2]);
      var L = a.distanceTo(b);
      var g = limbGeo(L, 0.036, 0.043, { bulge: 0.003, peak: 0.5, ex: 1.0, ez: 0.8 }, det.N, det.M).clone();
      var q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), b.clone().sub(a).normalize());
      g.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(q));
      g.translate(a.x, a.y, a.z);
      return g;
    });
  }
  function headGeo(det) {
    return cached('head|' + det.bodyM, function () {
      // local to the head joint (world y ≈ 1.565). Crown ≈ +0.185, chin ≈ -0.035.
      var keys = [
        { y: 0.128, rx: 0.0720, rz: 0.0950, z: -0.006 },
        { y: 0.085, rx: 0.0745, rz: 0.0975, z: 0.002 },
        { y: 0.042, rx: 0.0710, rz: 0.0910, z: 0.012 },
        { y: 0.008, rx: 0.0630, rz: 0.0770, z: 0.022 }
      ];
      return loft(keys, { sub: det.sub + 2, topH: 0.057, botH: 0.045, M: det.bodyM, domeN: 14,
                          topPole: { z: -0.014 }, botPole: { z: 0.034 } });
    });
  }
  function footGeo(s, det) {
    return cached('foot|' + s + '|' + det.bodyM, function () {
      // built along +Y (= forward after rotation); ring z = -(height of the section centre above the ankle)
      // every section's underside sits on the floor (ankle at 0.085)
      function k(t, w, h, v, x) { return { y: t, rx: w, rz: h, z: -v, x: -s * (x || 0), p: 2.7 }; }
      var keys = [
        k(0.168, 0.040, 0.020, -0.065, 0.006),
        k(0.125, 0.047, 0.026, -0.059, 0.004),
        k(0.065, 0.043, 0.040, -0.045, 0.002),
        k(0.010, 0.036, 0.050, -0.035, 0.000),
        k(-0.032, 0.031, 0.040, -0.045, 0.000)
      ];
      var g = loft(keys, { sub: det.sub, topH: 0.040, botH: 0.032, M: det.bodyM, domeN: 10 });
      g = g.clone(); g.rotateX(Math.PI / 2);   // +Y → +Z (forward), ring z → -y (down)
      return g;
    });
  }

  // Pose library for the figure. Raw Euler degrees per joint (XYZ order), see MODELS-people.md.
  function seatedBase(o) {
    var seatH = o.seatHeight, sig = 8 * D2R, pelvisX = -10;
    var hipOff = FIG.hipOff, pr = pelvisX * D2R;
    var offY = hipOff[1] * Math.cos(pr) - hipOff[2] * Math.sin(pr);
    var offZ = hipOff[1] * Math.sin(pr) + hipOff[2] * Math.cos(pr);
    var hipY = seatH + FIG.thigh.r1 * 0.96;
    var kneeY = FIG.ankleY + FIG.shin.L * Math.cos(sig);
    var phi = Math.asin(clamp((kneeY - hipY) / FIG.thigh.L, -0.9, 0.9));
    var thW = -(90 * D2R + phi), shW = -sig;
    var thighX = (thW - pr) / D2R, shinX = (shW - thW) / D2R, footX = -shW / D2R;
    var pelvisY = hipY - offY;
    return {
      root: [0, pelvisY - FIG.pelvisY, -offZ],
      pelvis: [pelvisX, 0, 0], torso: [-5, 0, 0], neck: [8, 0, 0], head: [7, 0, 0],
      thighL: [thighX, 4, 4], thighR: [thighX, -4, -4],
      shinL: [shinX, 0, -2], shinR: [shinX, 0, 2],
      footL: [footX, 6, 0], footR: [footX, -6, 0],
      upperArmL: [-6, 0, 9], upperArmR: [-6, 0, -9],
      lowerArmL: [-58, -70, 0], lowerArmR: [-58, 70, 0],
      handL: [14, 0, 8], handR: [14, 0, -8],
      shapeL: 'relaxed', shapeR: 'relaxed'
    };
  }
  var FIG_POSES = {
    stand: function () {
      return {
        root: [0, 0, 0],
        pelvis: [0, 0, 1.2], torso: [1.5, 0, -1.8], neck: [9, 0, 0.6], head: [-2, 0, 0],
        thighL: [0.5, 0, 2.4], thighR: [-0.5, 0, -1.4], shinL: [0, 0, -2.4], shinR: [0.6, 0, 1.0],
        footL: [-0.5, 9, -1.2], footR: [0, -8, 0.4],
        upperArmL: [-2, 0, 7.5], upperArmR: [-3, 0, -7.5],
        lowerArmL: [-12, -18, 0], lowerArmR: [-10, 18, 0],
        handL: [0, 0, 4], handR: [0, 0, -4],
        shapeL: 'relaxed', shapeR: 'relaxed'
      };
    },
    standPoint: function () {
      return {
        extends: 'stand',
        torso: [1, -8, -1.5], neck: [8, -4, 0], head: [-6, -8, 0],
        upperArmR: [-84, 0, -16], lowerArmR: [-6, 62, 0], handR: [-6, 0, -4],
        shapeR: 'point'
      };
    },
    seated: function (o) { return seatedBase(o); },
    seatedPoint: function (o) {
      var b = seatedBase(o);
      b.torso = [-3, -6, 0]; b.neck = [6, -4, 0]; b.head = [2, -6, 0];
      b.upperArmR = [-88, 0, -14]; b.lowerArmR = [-6, 62, 0]; b.handR = [-6, 0, -4];
      b.shapeR = 'point';
      return b;
    }
  };
  var FIG_JOINTS = ['pelvis', 'torso', 'neck', 'head', 'upperArmL', 'lowerArmL', 'handL', 'upperArmR', 'lowerArmR', 'handR',
                    'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR'];

  function figure(opts) {
    opts = opts || {};
    var THREE = T();
    var mat = opts.material || clayMat();
    var det = figDetail(opts.detail || 'high');
    var seatHeight = opts.seatHeight == null ? 0.43 : opts.seatHeight;
    var group = new THREE.Group();
    group.name = 'figure';
    var joints = {}, meshes = [], tipNodes = {};
    function mesh(g) { var m = new THREE.Mesh(g, mat); m.castShadow = opts.castShadow !== false; m.receiveShadow = true; meshes.push(m); return m; }
    function joint(name, parent, p) {
      var j = new THREE.Group(); j.name = name; j.position.set(p[0], p[1], p[2]); parent.add(j);
      joints[name] = { node: j, rest: new THREE.Quaternion() };
      return j;
    }
    function limb(spec) { return mesh(limbGeo(spec.L, spec.r1, spec.r2, spec.o, det.N, det.M)); }

    var pelvis = joint('pelvis', group, [0, FIG.pelvisY, 0]);
    var pelvisBase = new THREE.Vector3(0, FIG.pelvisY, 0);
    pelvis.add(mesh(pelvisGeo(det)));
    var torso = joint('torso', pelvis, FIG.torsoOff);
    torso.add(mesh(chestGeo(det)));
    torso.add(mesh(trapGeo(1, det))); torso.add(mesh(trapGeo(-1, det)));
    var neck = joint('neck', torso, FIG.neckOff);
    var nm = mesh(limbGeo(FIG.neck.L + 0.01, FIG.neck.r1, FIG.neck.r2, { up: true, ez: 0.98 }, det.N, det.M));
    nm.position.y = -0.01; neck.add(nm);
    var head = joint('head', neck, [FIG.headOff[0], FIG.neck.L + FIG.headOff[1] - 0.072, FIG.headOff[2]]);
    head.add(mesh(headGeo(det)));

    // hand mount quaternions: canonical hand (fingers +Y, palm +Z, thumb ±X) → hanging arm,
    // palm facing the thigh, thumb forward.
    function mountQ(s) {
      var m = new THREE.Matrix4();
      // columns: where canonical X, Y, Z go
      if (s > 0) m.makeBasis(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, -1, 0), new THREE.Vector3(1, 0, 0));
      else m.makeBasis(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -1, 0), new THREE.Vector3(-1, 0, 0));
      return new THREE.Quaternion().setFromRotationMatrix(m);
    }
    var rigs = {};
    ['L', 'R'].forEach(function (S) {
      var s = S === 'L' ? 1 : -1;  // figure's left is +X
      var sh = joint('upperArm' + S, torso, [s * FIG.shoulderOff[0], FIG.shoulderOff[1], FIG.shoulderOff[2]]);
      sh.add(limb(FIG.upperArm));
      var el = joint('lowerArm' + S, sh, [0, -FIG.upperArm.L, 0]);
      el.add(limb(FIG.forearm));
      var wr = joint('hand' + S, el, [0, -FIG.forearm.L, 0]);
      if (opts.hands !== false) {
        var mount = new THREE.Group(); mount.quaternion.copy(mountQ(S === 'R' ? 1 : -1)); wr.add(mount);
        var rig = buildHandRig(S === 'R' ? 'right' : 'left', mat, det.hand, 0);
        rig.root.scale.setScalar(opts.handScale || 1);
        mount.add(rig.root);
        rig.meshes.forEach(function (m) { m.castShadow = opts.castShadow !== false; meshes.push(m); });
        Object.keys(rig.joints).forEach(function (n) { joints[S + '.' + n] = rig.joints[n]; });
        rigs[S] = rig;
        tipNodes[S] = rig.tips.index;
      }
      var hp = joint('thigh' + S, pelvis, [s * FIG.hipOff[0], FIG.hipOff[1], FIG.hipOff[2]]);
      hp.add(limb(FIG.thigh));
      var kn = joint('shin' + S, hp, [0, -FIG.thigh.L, 0]);
      kn.add(limb(FIG.shin));
      var an = joint('foot' + S, kn, [0, -FIG.shin.L, 0]);
      an.add(mesh(footGeo(s, det)));
    });

    function resolve(spec) {
      var o = { seatHeight: seatHeight };
      function flat(sp) {
        if (typeof sp === 'string') { if (!FIG_POSES[sp]) throw new Error('figure: unknown pose ' + sp); sp = FIG_POSES[sp](o); }
        else if (typeof sp === 'function') sp = sp(o);
        var out = {};
        if (sp.extends) { var b = flat(sp.extends); Object.keys(b).forEach(function (k) { out[k] = b[k]; }); }
        Object.keys(sp).forEach(function (k) { if (k !== 'extends') out[k] = sp[k]; });
        return out;
      }
      var a = flat(spec), q = {};
      FIG_JOINTS.forEach(function (n) { if (a[n]) q[n] = quatFrom(a[n], 1); });
      ['L', 'R'].forEach(function (S) {
        if (!rigs[S]) return;
        var sh = a['shape' + S] || 'relaxed';
        var ang = typeof sh === 'string' ? handShapeAngles(sh, rigs[S]) : sh;
        Object.keys(ang).forEach(function (n) { q[S + '.' + n] = quatFrom(ang[n], rigs[S].side); });
      });
      var r = a.root || [0, 0, 0];
      return { q: q, root: new THREE.Vector3(r[0], r[1], r[2]) };
    }
    var poser = makePoser(joints, resolve, function (r) {
      pelvis.position.copy(pelvisBase).add(r);
      if (rigs.L) rigs.L.skin(); if (rigs.R) rigs.R.skin();
    });
    poser.pose(opts.pose || 'stand');

    // aim(side, worldPoint, weight): swing the upper arm so the index fingertip lines up with the
    // shoulder→point ray, and turn the head part of the way. Call after pose() each frame.
    var _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _d = new THREE.Vector3(), _c = new THREE.Vector3();
    var _pq = new THREE.Quaternion(), _rq = new THREE.Quaternion(), _q0 = new THREE.Quaternion();
    function rotateToward(node, from, to, w) {
      // rotate node (about its own origin) so world direction `from` turns into `to`, by weight w
      _rq.setFromUnitVectors(from, to);
      if (w < 1) _rq.slerp(_q0.identity(), 1 - w);
      node.parent.getWorldQuaternion(_pq);
      var local = _pq.clone().invert().multiply(_rq).multiply(_pq);
      node.quaternion.premultiply(local);
      node.updateMatrixWorld(true);
    }
    function aim(side, point, weight, o2) {
      o2 = o2 || {};
      var S = (side === 'L' || side === 'left') ? 'L' : 'R';
      var w = weight == null ? 1 : weight;
      var sh = joints['upperArm' + S].node, tip = tipNodes[S] || joints['hand' + S].node;
      group.updateMatrixWorld(true);
      for (var i = 0; i < 4; i++) {
        sh.getWorldPosition(_v1); tip.getWorldPosition(_v2);
        _c.subVectors(_v2, _v1).normalize(); _d.subVectors(point, _v1).normalize();
        rotateToward(sh, _c, _d, i === 0 ? w : (w >= 1 ? 1 : 0));
        if (w < 1) break;
      }
      var hf = o2.head == null ? 0.55 : o2.head;
      if (hf > 0) {
        var hn = joints.head.node;
        hn.getWorldPosition(_v1); _v1.y += 0.08;
        hn.getWorldQuaternion(_pq);
        _c.set(0, 0, 1).applyQuaternion(_pq).normalize();
        _d.subVectors(point, _v1).normalize();
        rotateToward(hn, _c, _d, hf * w);
      }
    }

    return {
      group: group,
      joints: joints,
      poses: Object.keys(FIG_POSES),
      dims: {
        height: FIG.height, shoulderY: 1.415, hipY: 0.91, kneeY: 0.49, ankleY: FIG.ankleY, eyeY: 1.64,
        seatHeight: seatHeight, handLength: HAND_LENGTH
      },
      pose: poser.pose,
      blend: poser.blend,
      aim: aim,
      fingertip: function (side, out) {
        out = out || new THREE.Vector3();
        var S = (side === 'L' || side === 'left') ? 'L' : 'R';
        group.updateMatrixWorld(true);
        return out.setFromMatrixPosition((tipNodes[S] || joints['hand' + S].node).matrixWorld);
      },
      meshes: meshes,
      dispose: function () { if (!opts.material && mat.dispose) mat.dispose(); }
    };
  }
  figure.poses = Object.keys(FIG_POSES);
  figure.dims = { height: 1.75, defaultSeatHeight: 0.43 };

  ORB.models.figure = figure;
  ORB.models.hand = hand;
  ORB.models._people = { FIG: FIG, HAND: HAND, SHAPES: SHAPES, FIG_POSES: FIG_POSES };
})();
