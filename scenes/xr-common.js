/* ACAD 217 final (December 2026): helpers shared by the xr-* beats.
 * The deck is the IF deck's world (engine.js, models/*, the one ink-in-milk orb) with new beats.
 * What is new here is real footage: clips cut from the Vision Pro recording, playing on a lit window
 * that floats in the same black room as everything else. */
(function () {
  var THREE = ORB.THREE, U = ORB.util;
  var X = ORB.xr = {};

  /** The deck's one orb (scenes/_orb.js), at radius r metres. */
  X.orb = function (r) {
    var o = ORB.models.inkOrb();
    o.material.uniforms.uRadius.value = 1;      // the mesh's scale is the radius
    o.scale.setScalar(r);
    o.userData.r = r; o.userData.home = null;
    return o;
  };
  /** Every frame: the ink keeps folding, the orb breathes a little, and the engine's fades reach it. */
  X.orbTick = function (o, t, alpha) {
    var m = o.material, u = m.uniforms;
    u.uTime.value = 50 + t;
    u.uAlpha.value = (alpha == null ? 1 : alpha) * (m.opacity == null ? 1 : m.opacity);
    if (!o.userData.home) o.userData.home = o.position.clone();
    o.position.y = o.userData.home.y + Math.sin(t * 0.7) * o.userData.r * 0.09;
  };

  /** The words a beat may show on step n (script.json), by index. */
  X.word = function (ctx, n, i) {
    var st = ctx.script && ctx.script.steps && ctx.script.steps[n];
    return (st && st.onscreen && st.onscreen[i]) || '';
  };

  /** A window showing footage: `clips` are paths without extension (x.mp4 plays, x.jpg stands in until it does).
   *  show(n) dips the screen to black, changes clip and comes back. */
  X.footage = function (clips, width) {
    var items = clips.map(function (c) {
      var poster = new THREE.TextureLoader().load(c + '.jpg');
      poster.encoding = THREE.sRGBEncoding;
      var v = document.createElement('video');
      v.src = c + '.mp4'; v.muted = true; v.loop = true; v.playsInline = true; v.preload = 'auto';
      v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
      var tex = new THREE.VideoTexture(v);
      tex.encoding = THREE.sRGBEncoding;
      return { v: v, tex: tex, poster: poster, live: false };
    });
    var group = ORB.models.window({ texture: items[0].poster, size: [1280, 720], width: width || 2.4, reflect: 0.16, gloss: 0.42, edgeColor: '#2c2c2e' });
    var mat = null;
    group.traverse(function (n) {
      if (mat || !n.isMesh) return;
      var ms = Array.isArray(n.material) ? n.material : [n.material];
      for (var i = 0; i < ms.length; i++) if (ms[i] && ms[i].emissiveMap) { mat = ms[i]; break; }
    });
    var S = { cur: -1, want: 0, k: 1 };
    function use(i) {
      S.cur = i;
      items.forEach(function (it, j) {
        if (j === i) { var p = it.v.play(); if (p && p.catch) p.catch(function () {}); }
        else { try { it.v.pause(); } catch (e) {} }
      });
      var it = items[i];
      if (mat) { mat.emissiveMap = it.live ? it.tex : it.poster; mat.needsUpdate = true; }
    }
    return {
      group: group,
      show: function (n, instant) {
        S.want = Math.max(0, Math.min(items.length - 1, n));
        if (instant || S.cur < 0) { use(S.want); S.k = 1; if (mat) mat.emissiveIntensity = 1; }
      },
      tick: function (dt) {
        if (!mat) return;
        if (S.cur !== S.want) { S.k -= dt / 0.22; if (S.k <= 0) { S.k = 0; use(S.want); } }
        else if (S.k < 1) S.k = Math.min(1, S.k + dt / 0.45);
        mat.emissiveIntensity = S.k * S.k;
        var it = items[S.cur];
        if (it && !it.live && it.v.readyState >= 2 && !it.v.paused && it.v.currentTime > 0.05) { it.live = true; mat.emissiveMap = it.tex; mat.needsUpdate = true; }
      },
      pause: function () { items.forEach(function (it) { try { it.v.pause(); } catch (e) {} }); }
    };
  };
})();
