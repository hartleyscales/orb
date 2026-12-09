/* Beat 4 · "turn": the last slide is the app's first screen. The orb alone in the black, and the
 * words the headset shows when it goes on: Say "Hey Orb". The deck ends by handing over. */
(function () {
  var T = ORB.text, X = ORB.xr;
  var R = 0.34;

  ORB.registerBeat({
    id: 'turn',
    steps: 1,
    transitionIn: 'morph',
    build: function (ctx) {
      var s = ctx.state;
      s.orb = X.orb(R); s.orb.position.set(0, 1.14, 0); ctx.group.add(s.orb);
      s.say = T.el(X.word(ctx, 0, 0), { x: 960, y: 748, size: 96, align: 'center' });
      s.then = T.el(X.word(ctx, 0, 1), { x: 960, y: 880, size: 'small', color: 'quiet', align: 'center' });
    },
    step: function (ctx) {
      var s = ctx.state;
      T.show(s.say, true, { delay: 0.4 }); T.show(s.then, true, { delay: 0.8 });
    },
    update: function (ctx, t) { X.orbTick(ctx.state.orb, t, Math.min(1, t / 0.6)); },
    camera: function () { return { pos: [0, 1.0, 3.4], look: [0, 1.0, 0], fov: 30, drift: 0.012 }; }
  });
})();
