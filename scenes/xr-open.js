/* Beat 0 · "open": the orb, alone in the black, and its name. One click: what it does. */
(function () {
  var U = ORB.util, T = ORB.text, X = ORB.xr;
  var R = 0.3;

  ORB.registerBeat({
    id: 'open',
    steps: 2,
    transitionIn: 'fade',
    build: function (ctx) {
      var s = ctx.state;
      s.orb = X.orb(R); s.orb.position.set(0.74, 1.0, 0); ctx.group.add(s.orb);
      s.title = T.el(X.word(ctx, 0, 0), { x: 128, y: 300, size: 'hero' });
      s.line = T.el(X.word(ctx, 1, 0), { x: 134, y: 540, size: 68, w: 980 });   // the one sentence the deck is for
      s.by = T.el(X.word(ctx, 1, 1), { x: 138, y: 930, size: 'label', color: 'quiet' });
    },
    step: function (ctx, n) {
      var s = ctx.state;
      T.show(s.title, true, { delay: n === 0 ? 0.5 : 0 });
      T.show(s.line, n >= 1); T.show(s.by, n >= 1, { delay: 0.2 });
    },
    update: function (ctx, t) {
      var s = ctx.state, form = U.ease(Math.min(1, t / 2.0)), u = s.orb.material.uniforms;
      // it blooms from a single drop
      s.orb.scale.setScalar(R * (0.18 + 0.82 * form));
      u.uBloom.value = form; u.uInk.value = U.smoothstep(0.2, 1.0, form);
      X.orbTick(s.orb, t, Math.min(1, t / 0.5));
    },
    camera: function () { return { pos: [0, 1.0, 3.4], look: [0, 1.0, 0], fov: 30, drift: 0.012 }; }
  });
})();
