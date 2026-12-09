/* Beat 7 · handoff
 *
 * The talk ends where the cold open ended: Orb at rest in the black.
 * Everything the previous beat left on screen (its 3D and its words) dissolves into
 * sketch-blue points that are drawn into one place and become the orb: a small milky,
 * frosted sphere with a warm orange ribbon folding slowly through it, like ink in milk.
 * Then one line: the words from script.json (Say “Hey Orb.”), and the presenter puts the
 * headset on and says exactly that.
 *
 * Alive, not busy: the ink keeps folding and the orb breathes slowly (it is listening);
 * nothing else moves.
 * The camera does not move on the way in: the previous beat's framing is kept and the
 * orb is placed where the composition wants it in that view, so the room only sees
 * things gather, not a camera fly.
 *
 * Custom transitionIn (the engine 'morph' flies points on arcs into a formed mesh; here
 * the destination is a single point, so the motion is an inhale: points accelerate
 * inward, the near ones arrive first, the orb grows with what arrives).
 * Uses its own small points shader (same sprite look as the engine's morph points).
 */
(function () {
  var THREE = ORB.THREE, U = ORB.util;

  var ORB_X = 960, ORB_Y = 540;     // stage px: orb centre (where the cold open's point waited)
  var ORB_R = 66;                   // stage px: orb radius at rest
  var TEXT_Y = 716;                 // stage px: middle of the line
  var TEXT_SIZE = 44;
  var N_POINTS = 6000;
  var SKETCH = new THREE.Color('#7cc4ff');   // raw sRGB, written unconverted (as the engine's points)
  var DEFAULT_CAM = { pos: [0, 1.3, 5.2], look: [0, 1.3, 0], fov: 30 };

  function reduced() { return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); }

  /* ---------- stage px <-> world, from a design camera (pos/look/fov) ---------- */
  var _f = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
  function v3(a) { return a && a.isVector3 ? a.clone() : new THREE.Vector3(a[0], a[1], a[2]); }
  function basis(pos, look) {
    _f.subVectors(look, pos).normalize();
    _r.crossVectors(_f, _up); if (_r.lengthSq() < 1e-8) _r.set(1, 0, 0); _r.normalize();
    _u.crossVectors(_r, _f).normalize();
  }
  // world point at depth d (along the view axis) under stage pixel (sx, sy)
  function stageToWorld(sx, sy, d, pos, look, fov, out) {
    basis(pos, look);
    var H = 2 * d * Math.tan(fov * Math.PI / 360), k = H / 1080;
    return (out || new THREE.Vector3()).copy(pos)
      .addScaledVector(_f, d).addScaledVector(_r, (sx - 960) * k).addScaledVector(_u, (540 - sy) * k);
  }

  /* ---------- the orb: ink in milk (the one orb of the deck) ----------
   * A camera-facing quad that shades an analytic sphere. Registered as ORB.models.inkOrb; the cold
   * open, the orb beat and this beat all draw it, so it is one object everywhere.
   * The milk is a grey frosted body that brightens to near white at the rim. The ink is one folded
   * sheet (a domain-warped wave) with a soft layer of ink diffusing behind it, integrated along the
   * chord through the ball with the milk veiling what is deeper. The sheet itself is integrated
   * exactly between march steps, so where it turns edge-on it reads as a crisp, brighter lip.
   * Uniforms: uRadius (in the mesh's own units; the mesh's scale applies), uAA (edge width in
   * radii), uAlpha, uTime, uInk (0..1 amount), uBloom (0 = a single drop at the centre, 1 = the
   * unfurled ribbon). Colours are written as display values (no tone mapping). */
  var ORB_VS = [
    'uniform float uRadius;',
    'varying vec2 vP;',
    'void main() {',
    '  vP = position.xy * 2.0;',
    '  vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);',
    '  float sc = length(modelViewMatrix[0].xyz);',
    '  mv.xy += position.xy * 2.0 * uRadius * sc;',
    '  gl_Position = projectionMatrix * mv;',
    '}'].join('\n');
  var ORB_FS = [
    'uniform float uAA; uniform float uAlpha; uniform float uTime; uniform float uInk; uniform float uBloom;',
    'varying vec2 vP;',
    'float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }',
    'float noise(vec3 x) {',
    '  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);',
    '  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),',
    '             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);',
    '}',
    'mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }',
    'float erfa(float x) { float e = exp(-2.4 * clamp(x, -6.0, 6.0)); return (1.0 - e) / (1.0 + e); }',   // ~erf, without tanh (GLSL ES 1)
    // the ink at p (unit ball): x = the folded sheet's signed distance, y = the layer of ink behind it
    'vec2 ink(vec3 p, float t) {',
    '  vec3 q = p;',
    '  q.xz = rot(t * 0.11) * q.xz;',
    '  q.xy = rot(0.5 * sin(t * 0.07)) * q.xy;',
    '  vec3 w = vec3(noise(q * 0.9 + vec3(0.0, 0.0, t * 0.06)), noise(q * 0.9 + vec3(5.2, 1.3, -t * 0.05)), noise(q * 0.9 + vec3(-3.1, 7.7, t * 0.045))) - 0.5;',
    '  vec3 r = q + 0.9 * w;',
    '  float s = r.y + 0.55 * sin(r.x * 1.9 + t * 0.19) + 0.2 * sin(r.z * 1.6 - t * 0.15) + 0.12;',
    '  float mask = 1.0 - smoothstep(0.5, 1.05, length(r - vec3(0.25 * sin(t * 0.09), 0.05, 0.15 * cos(t * 0.08))));',
    '  float body = smoothstep(-0.1, 0.1, s) * exp(-max(s, 0.0) / 0.26) * (0.55 + 0.9 * noise(r * 4.2 + vec3(t * 0.08)));',
    // the bloom: before it unfurls, a single drop at the centre
    '  float reach = mix(0.14, 1.2, uBloom);',
    '  mask *= 1.0 - smoothstep(reach * 0.6, reach, length(p));',
    '  float drop = exp(-dot(p, p) / 0.018) * 1.4 * (1.0 - smoothstep(0.0, 0.7, uBloom));',
    '  return vec2(s, body * mask + drop);',
    '}',
    'void main() {',
    '  float r = length(vP);',
    '  float a = 1.0 - smoothstep(1.0 - uAA, 1.0 + uAA, r);',
    '  if (a <= 0.0) discard;',
    '  vec2 p = vP / max(r, 1.0); r = min(r, 1.0);',
    '  float z = sqrt(max(0.0, 1.0 - dot(p, p)));',
    '  const int N = 30; const float SIG = 0.05;',
    '  float dz = 2.0 * z / float(N);',
    '  float tau = 0.0, dep = 0.0, lip = 0.0, sPrev = 0.0, mPrev = 0.0;',
    '  for (int i = 0; i <= N; i++) {',
    '    float d = float(i) * dz;',
    '    vec2 f = ink(vec3(p, z - d), uTime);',
    '    float vis = exp(-d * 0.9);',
    '    float k = f.y * vis * dz;',
    '    tau += k; dep += k * d;',
    // the sheet itself, integrated exactly between samples (thin, so it is never stepped)
    '    if (i > 0) {',
    '      float ds = f.x - sPrev;',
    '      float seg = abs(ds) > 1e-3 ? abs(erfa(f.x / SIG) - erfa(sPrev / SIG)) * 0.886 * SIG * dz / abs(ds) : exp(-f.x * f.x / (SIG * SIG)) * dz;',
    '      lip += seg * vis * 0.5 * (f.y + mPrev);',
    '    }',
    '    sPrev = f.x; mPrev = f.y;',
    '  }',
    '  tau *= 17.0 * uInk; lip *= 12.0 * uInk;',
    '  dep = dep * 17.0 * uInk / max(tau, 1e-4);',
    '  float A = 1.0 - exp(-tau);',
    '  float Lp = 1.0 - exp(-lip * lip * 0.5);',
    // milk: a grey frosted body that brightens toward the rim
    '  vec3 milk = vec3(0.645, 0.645, 0.655) + vec3(0.31, 0.31, 0.305) * pow(r, 2.2);',
    '  vec3 thin = vec3(0.95, 0.62, 0.42), core = vec3(0.87, 0.40, 0.16), dense = vec3(0.56, 0.22, 0.12), lipC = vec3(0.98, 0.56, 0.26);',
    '  vec3 inkC = mix(thin, core, smoothstep(0.1, 0.7, A));',
    '  inkC = mix(inkC, dense, smoothstep(1.2, 4.0, tau) * 0.9);',
    '  inkC *= 0.88 + 0.22 * smoothstep(0.6, -0.8, p.y);',
    '  float glow = smoothstep(0.55, 1.0, noise(vec3(p * 1.7, uTime * 0.05 + 3.0))) * smoothstep(0.3, 0.8, A);',
    '  inkC = mix(inkC, vec3(1.0, 0.76, 0.55), glow * 0.3);',
    '  inkC = mix(inkC, milk, clamp(dep * 0.3, 0.0, 0.35));',
    '  vec3 col = mix(milk, inkC, A);',
    '  col = mix(col, lipC, Lp * 0.9);',
    '  float veil = 0.7 * smoothstep(0.55, 0.97, r);',
    '  col = mix(col, milk, veil * max(A, Lp));',
    '  col = mix(col, vec3(0.955), smoothstep(0.94, 1.0, r) * 0.6);',
    '  gl_FragColor = vec4(col, a * uAlpha);',
    '}'].join('\n');
  function makeOrb() {
    var g = new THREE.PlaneGeometry(1.25, 1.25);      // quad half-size .625 -> vP spans ±1.25
    var m = new THREE.ShaderMaterial({
      uniforms: {
        uRadius: { value: 0.03 }, uAA: { value: 0.02 }, uAlpha: { value: 1 }, uTime: { value: 0 }, uInk: { value: 1 }, uBloom: { value: 1 }
      },
      vertexShader: ORB_VS, fragmentShader: ORB_FS,
      transparent: true, depthWrite: false, depthTest: false, toneMapped: false
    });
    var mesh = new THREE.Mesh(g, m);
    mesh.frustumCulled = false; mesh.renderOrder = 20; mesh.name = 'handoffOrb';
    mesh.userData.morph = false;
    return mesh;
  }
  ORB.models.inkOrb = makeOrb;

  /* ---------- gather points: an inhale into one place ---------- */
  var GATHER_VS = [
    'attribute vec3 aFrom; attribute vec3 aCtrl; attribute float aDelay; attribute float aTravel; attribute float aSeed; attribute float aSize;',
    'uniform float uT; uniform float uSize; uniform float uPR; uniform float uRef;',
    'varying float vSeed; varying float vA;',
    'void main() {',
    '  float p = clamp((uT - aDelay) / aTravel, 0.0, 1.0);',
    '  float e = p * p * (2.0 - p);',                            // leaves from rest, arrives moving
    '  vec3 a = mix(aFrom, aCtrl, e); vec3 b = mix(aCtrl, position, e);',
    '  vec4 mv = modelViewMatrix * vec4(mix(a, b, e), 1.0);',
    '  gl_Position = projectionMatrix * mv;',
    '  float att = clamp(uRef / max(-mv.z, 0.001), 0.55, 2.4);',
    '  gl_PointSize = uSize * uPR * att * (0.8 + 0.4 * aSeed) * mix(aSize, 0.5, e);',
    '  vSeed = aSeed; vA = 1.0 - smoothstep(0.84, 0.97, p);',     // swallowed by the orb on arrival
    '}'].join('\n');
  var GATHER_FS = [
    'uniform vec3 uColor; uniform float uOpacity;',
    'varying float vSeed; varying float vA;',
    'void main() {',
    '  float d = length(gl_PointCoord - 0.5);',
    '  float a = 1.0 - smoothstep(0.30, 0.5, d);',
    '  if (a <= 0.0 || vA <= 0.0) discard;',
    '  vec3 c = mix(uColor, vec3(1.0), step(0.86, vSeed) * 0.45);',
    '  gl_FragColor = vec4(c, a * vA * uOpacity * (0.84 + 0.16 * vSeed));',
    '}'].join('\n');

  // Build the gather. src: Float32Array of world points; dest: Vector3; view: {pos, look}.
  function makeGather(src, dest, view, refDist, jitter, fineFrom) {
    var n = (src.length / 3) | 0;
    var rnd = U.rng(23);
    var P = new Float32Array(n * 3), A = new Float32Array(n * 3), C = new Float32Array(n * 3);
    var D = new Float32Array(n), T = new Float32Array(n), S = new Float32Array(n), Z = new Float32Array(n), arrive = new Float32Array(n);
    var fwd = new THREE.Vector3().subVectors(view.look, view.pos).normalize();
    var maxD = 1e-6, i, v = new THREE.Vector3(), w = new THREE.Vector3();
    for (i = 0; i < n; i++) {
      var dx = src[i * 3] - dest.x, dy = src[i * 3 + 1] - dest.y, dz = src[i * 3 + 2] - dest.z;
      maxD = Math.max(maxD, Math.sqrt(dx * dx + dy * dy + dz * dz));
    }
    for (i = 0; i < n; i++) {
      var fx = src[i * 3], fy = src[i * 3 + 1], fz = src[i * 3 + 2];
      A[i * 3] = fx; A[i * 3 + 1] = fy; A[i * 3 + 2] = fz;
      // land inside the orb, never beside it
      var th = rnd() * Math.PI * 2, ph = Math.acos(2 * rnd() - 1), rr = jitter * Math.cbrt(rnd());
      P[i * 3] = dest.x + rr * Math.sin(ph) * Math.cos(th);
      P[i * 3 + 1] = dest.y + rr * Math.cos(ph);
      P[i * 3 + 2] = dest.z + rr * Math.sin(ph) * Math.sin(th);
      // one shared sense of turn (a slight curl about the view axis) so the field reads as one inhale
      v.set(dest.x - fx, dest.y - fy, dest.z - fz);
      var len = v.length() || 1e-6;
      w.crossVectors(v, fwd); if (w.lengthSq() < 1e-10) w.set(0, 1, 0); w.normalize();
      var curl = len * (0.16 + 0.12 * rnd());
      C[i * 3] = fx + v.x * 0.5 + w.x * curl;
      C[i * 3 + 1] = fy + v.y * 0.5 + w.y * curl;
      C[i * 3 + 2] = fz + v.z * 0.5 + w.z * curl;
      var nd = len / maxD;
      D[i] = 0.06 + 0.16 * rnd();
      T[i] = 0.8 + 0.95 * Math.sqrt(nd) + 0.2 * rnd();
      S[i] = rnd();
      Z[i] = fineFrom != null && i >= fineFrom ? 0.62 : 1;   // points that were type start finer, so the glyphs still read
      arrive[i] = D[i] + T[i] * 0.9;
    }
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(P, 3));
    g.setAttribute('aFrom', new THREE.BufferAttribute(A, 3));
    g.setAttribute('aCtrl', new THREE.BufferAttribute(C, 3));
    g.setAttribute('aDelay', new THREE.BufferAttribute(D, 1));
    g.setAttribute('aTravel', new THREE.BufferAttribute(T, 1));
    g.setAttribute('aSeed', new THREE.BufferAttribute(S, 1));
    g.setAttribute('aSize', new THREE.BufferAttribute(Z, 1));
    var uniforms = {
      uT: { value: 0 }, uSize: { value: 2.7 }, uPR: { value: ORB.renderer.getPixelRatio() },
      uRef: { value: refDist }, uColor: { value: SKETCH.clone() }, uOpacity: { value: 0 }
    };
    var mat = new THREE.ShaderMaterial({ uniforms: uniforms, vertexShader: GATHER_VS, fragmentShader: GATHER_FS, transparent: true, depthWrite: false, depthTest: false });
    var pts = new THREE.Points(g, mat);
    pts.frustumCulled = false; pts.renderOrder = 15; pts.name = 'handoffGather';
    pts.userData.morph = false;
    ORB.world.add(pts);
    arrive.sort();
    var end = 0; for (i = 0; i < n; i++) end = Math.max(end, D[i] + T[i]);
    return {
      uniforms: uniforms, end: end, arrive: arrive, n: n,
      // fraction of points already swallowed at time t
      fraction: function (t) {
        if (!n) return 1;
        var lo = 0, hi = n;
        while (lo < hi) { var mid = (lo + hi) >> 1; if (arrive[mid] <= t) lo = mid + 1; else hi = mid; }
        return lo / n;
      },
      dispose: function () { if (pts.parent) pts.parent.remove(pts); g.dispose(); mat.dispose(); }
    };
  }

  /* ---------- the previous beat's words, as points (so the text gathers too, not just the 3D) ---------- */
  function textPoints(layer, max, view, d) {
    var stage = document.getElementById('stage');
    if (!layer || !stage || !max) return new Float32Array(0);
    var els = layer.querySelectorAll('.orb-t.on');
    if (!els.length) return new Float32Array(0);
    var sr = stage.getBoundingClientRect(), sc = sr.width / 1920 || 1;
    // half resolution: a quarter of the pixels to read back and scan, inside the click (was ~50 ms at full size)
    var K = 0.5, cw = 960, ch = 540;
    var cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
    var cx = cv.getContext('2d', { willReadFrequently: true });
    cx.fillStyle = '#fff'; cx.textBaseline = 'middle';
    var range = document.createRange(), drew = false;
    for (var e = 0; e < els.length; e++) {
      var walker = document.createTreeWalker(els[e], NodeFilter.SHOW_TEXT, null, false), node;
      while ((node = walker.nextNode())) {
        var cs = getComputedStyle(node.parentElement);
        if (parseFloat(cs.opacity) === 0) continue;
        var fs = parseFloat(cs.fontSize) || 40;
        cx.font = cs.fontWeight + ' ' + (fs * K) + 'px ' + cs.fontFamily;
        try { cx.letterSpacing = (parseFloat(cs.letterSpacing) || 0) * K + 'px'; } catch (er) {}
        var re = /\S+/g, m;
        while ((m = re.exec(node.data))) {
          range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length);
          var rc = range.getBoundingClientRect();
          if (!rc.width) continue;
          var x = (rc.left - sr.left) / sc, y = (rc.top + rc.height / 2 - sr.top) / sc;
          cx.fillText(m[0], x * K, y * K); drew = true;
        }
      }
    }
    if (!drew) return new Float32Array(0);
    var data = cx.getImageData(0, 0, cw, ch).data, px = [];
    for (var i = 0; i < cw * ch; i++) if (data[i * 4 + 3] > 110) px.push(i);
    if (!px.length) return new Float32Array(0);
    var n = Math.min(max, Math.max(400, Math.round(px.length * 0.6 / (K * K))));   // same density as at full size
    var out = new Float32Array(n * 3), rnd = U.rng(31), p = new THREE.Vector3();
    for (var j = 0; j < n; j++) {
      var q = px[(rnd() * px.length) | 0];
      stageToWorld(((q % cw) + rnd()) / K, (((q / cw) | 0) + rnd()) / K, d, view.pos, view.look, view.fov, p);
      out[j * 3] = p.x; out[j * 3 + 1] = p.y; out[j * 3 + 2] = p.z;
    }
    return out;
  }

  function concat(a, b) { var o = new Float32Array(a.length + b.length); o.set(a, 0); o.set(b, a.length); return o; }

  /* ---------- beat ---------- */
  ORB.registerBeat({
    id: 'handoff',
    steps: 1,
    autoRig: false,

    build: function (ctx) {
      var s = ctx.state;
      s.orb = makeOrb();
      ctx.group.add(s.orb);
      var words = ORB.text.words('handoff', 0);
      s.line = ORB.text.el(words[0] || '', { x: ORB_X, y: TEXT_Y, align: 'center', valign: 'middle', size: TEXT_SIZE, weight: 500, color: 'text' });
      s.view = { pos: v3(DEFAULT_CAM.pos), look: v3(DEFAULT_CAM.look), fov: DEFAULT_CAM.fov };
    },

    enter: function (ctx, info) {
      var s = ctx.state;
      if (s.tr && s.tr.gather) s.tr.gather.dispose();
      s.reduced = reduced();
      s.size = 1; s.vel = 0; s.goal = 1; s.alpha = 1; s.seed = 1; s.breathT = 0; s.inkT = 50;
      s.tr = null; s.textShown = false;
      // keep the previous beat's framing when we arrive live; a deep link gets the default view
      if (info && !info.settled && info.from) {
        var g = ORB.cam.goal;
        s.view = { pos: g.pos.clone(), look: g.look.clone(), fov: g.fov, drift: ORB.cam.drift || 0 };
      } else {
        s.view = { pos: v3(DEFAULT_CAM.pos), look: v3(DEFAULT_CAM.look), fov: DEFAULT_CAM.fov, drift: 0 };
      }
      this.place(ctx);
    },

    // put the orb under its stage position in the current view, at the look distance
    place: function (ctx) {
      var s = ctx.state, V = s.view;
      var d = V.pos.distanceTo(V.look) || 5;
      s.dist = d;
      stageToWorld(ORB_X, ORB_Y, d, V.pos, V.look, V.fov, s.orb.position);
      s.worldPerPx = 2 * d * Math.tan(V.fov * Math.PI / 360) / 1080;
    },

    step: function (ctx, n, info) {
      var s = ctx.state;
      if (info && info.settled) { ORB.text.show(s.line, true); s.textShown = true; }
      // live: the transition shows the line once the orb has gathered
    },

    settle: function (ctx) {
      var s = ctx.state;
      if (s.tr) this.land(ctx);
      s.size = 1; s.vel = 0; s.goal = 1; s.alpha = 1;
      ORB.text.show(s.line, true, { instant: true }); s.textShown = true;
      this.draw(ctx, 0);
    },

    camera: function (n, ctx) {
      var V = ctx && ctx.state.view;
      if (!V) return DEFAULT_CAM;
      return { pos: V.pos.toArray(), look: V.look.toArray(), fov: V.fov, drift: V.drift || 0 };
    },

    transitionIn: function (ctx, prev, done) {
      var s = ctx.state, V = s.view;
      var tr = s.tr = { t: 0, prev: prev, done: done, gather: null, drift0: ORB.cam.drift || 0 };
      ORB.cam.drift = tr.drift0;     // camera() just reset it; decay it smoothly instead
      s.size = 0; s.vel = 0; s.goal = 0.32; s.alpha = 0;
      if (!prev || s.reduced) return;

      // what the previous beat leaves behind: its 3D, plus its words where they stood
      var A = prev, srcMesh = null, srcText;
      A.group.updateMatrixWorld(true);
      try {
        if (typeof A.def.morphSource === 'function') srcMesh = A.def.morphSource.call(A.def, A, N_POINTS);
      } catch (e) { srcMesh = null; }
      if (!srcMesh || !srcMesh.length) srcMesh = U.samplePoints(A.group, N_POINTS);
      var live = { pos: ORB.cam.pos.clone(), look: ORB.cam.look.clone(), fov: ORB.cam.fov };
      srcText = textPoints(A.layer, 2400, live, live.pos.distanceTo(live.look) || s.dist);
      var nm = (srcMesh.length / 3) | 0, nt = (srcText.length / 3) | 0;
      if (nm && nt) srcMesh = srcMesh.subarray(0, Math.max(0, N_POINTS - nt) * 3);
      var src = nm && nt ? concat(srcMesh, srcText) : (nm ? srcMesh : srcText);
      if (src.length) {
        tr.gather = makeGather(src, s.orb.position, V, s.dist, ORB_R * 0.55 * s.worldPerPx, nm && nt ? src.length / 3 - nt : (nm ? null : 0));
      }
    },

    // leaving mid-gather (← or a hash jump): the points live in ORB.world, so clear them here
    exit: function (ctx) {
      var tr = ctx.state.tr;
      if (!tr) return;
      ctx.state.tr = null;
      if (tr.gather) tr.gather.dispose();
      ORB.cam.drift = 0;
      tr.done();
    },

    // finish the transition now (click during it, or a settle)
    land: function (ctx) {
      var s = ctx.state, tr = s.tr;
      if (!tr) return;
      s.tr = null;
      if (tr.gather) tr.gather.dispose();
      if (tr.prev) { tr.prev.layer.style.opacity = 0; }
      ORB.cam.drift = 0;
      s.goal = 1; s.size = 1; s.vel = 0; s.alpha = 1;
      if (!s.textShown) { ORB.text.show(s.line, true); s.textShown = true; }
      tr.done();
    },

    update: function (ctx, t, dt) {
      var s = ctx.state, tr = s.tr;

      if (tr) {
        // the engine landed the transition (a click): it has hidden the previous beat
        if (tr.prev && !tr.prev.active) { this.land(ctx); tr = null; }
      }
      if (tr) {
        tr.t += dt;
        var k = tr.t, A = tr.prev;
        if (A) {
          var fa = U.ease(k / 0.38);
          U.setOpacity(A.group, 1 - fa);
          if (fa >= 1) A.group.visible = false;
          A.layer.style.opacity = 1 - U.ease(k / 0.42);
        }
        ORB.cam.drift = tr.drift0 * (1 - U.easeInOut(k / 2.2));
        var G = tr.gather, f;
        if (G) {
          G.uniforms.uT.value = k;
          G.uniforms.uOpacity.value = U.ease(k / 0.25);
          f = G.fraction(k);
          // a seed appears where everything is headed, then grows with what arrives
          s.goal = 0.3 + 0.7 * U.ease(f);
          s.alpha = U.ease(k / 0.45);
          var finished = k >= G.end + 0.05;
        } else {
          // nothing to gather (no previous beat, or reduced motion): the orb simply arrives
          f = U.ease(k / 0.9);
          s.goal = f; s.alpha = U.ease(k / 0.6);
          finished = k >= 0.9;
        }
        if (!s.textShown && f >= 0.985 && k > 0.5) {
          ORB.text.show(s.line, true, { delay: 0.35 });
          s.textShown = true;
        }
        if (finished) {
          if (G) G.dispose();
          s.tr = null; s.goal = 1; ORB.cam.drift = 0;
          tr.done();
        }
      }

      // orb size: an underdamped spring toward its goal, so the last arrivals settle it with a little give
      if (!ORB.settling) {
        var w = 9, z = 0.62;
        var acc = w * w * (s.goal - s.size) - 2 * z * w * s.vel;
        s.vel += acc * dt; s.size += s.vel * dt;
      } else { s.size = s.goal; s.vel = 0; }

      // the ink never stops folding (slower under reduced motion)
      if (!ORB.settling) s.inkT += dt * (s.reduced ? 0.35 : 1);

      // at rest it breathes: slow, small, a listener not a pulse
      var b = 0;
      if (!s.reduced && !s.tr) {
        s.breathT += dt;
        var ph = (s.breathT % 5.2) / 5.2;
        b = 0.5 - 0.5 * Math.cos(ph * Math.PI * 2);
        b = b * b * (3 - 2 * b);
      }
      this.draw(ctx, b);
    },

    draw: function (ctx, b) {
      var s = ctx.state, u = s.orb.material.uniforms;
      var rPx = ORB_R * Math.max(0, s.size) * (1 + 0.025 * b);
      u.uRadius.value = rPx * s.worldPerPx;
      // ~1 device pixel of edge, whatever the screen
      var devPerStage = (ORB.renderer.domElement.height || 1080) / 1080;
      u.uAA.value = Math.min(0.5, 0.9 / Math.max(0.5, rPx * devPerStage));
      u.uAlpha.value = s.alpha;
      u.uTime.value = s.inkT || 0;
      // the ink arrives with the orb: a seed is mostly milk, a whole orb carries the ribbon
      u.uInk.value = U.smoothstep(0.25, 0.95, s.size);
    }
  });
})();
