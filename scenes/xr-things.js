/* Beats 2–3 · footage from the headset, two examples of Orb at work: `how` is the harp (ask, shape
 * the guess, it becomes real); `more` is a skeleton dog that breathes fire, a calendar, and changes
 * made by talking. Both are simply Orb: the deck draws no line between them (Hartley, 2026-12-08:
 * "There needn't be a difference for these purposes"). Each is the same
 * scene: a window of real footage from the Vision Pro, the orb beside it, what was said, and one short
 * line per click. A click changes the clip. Words come from script.json:
 *   step 0: [title, said, line]     later steps: [line]  or  [said, line]  */
(function () {
  var U = ORB.util, T = ORB.text, X = ORB.xr;
  var WIN = [0.6, 0.98, 0], W = 2.5;

  function beat(def) {
    ORB.registerBeat({
      id: def.id,
      steps: def.clips.length,
      transitionIn: def.transitionIn || 'fade',
      build: function (ctx) {
        var s = ctx.state, G = ctx.group, n, w;
        G.add(U.floor(3.4));
        s.win = X.footage(def.clips.map(function (c) { return 'footage/' + c; }), W);
        s.win.group.position.fromArray(WIN); s.win.group.rotation.y = -0.13; U.shadows(s.win.group); G.add(s.win.group);
        var cs = U.contactShadow(2.2, 0.3, { opacity: 0.3 }); cs.position.set(WIN[0], 0, 0); G.add(cs);
        s.orb = X.orb(0.085); s.orb.position.set(-1.54, 0.93, 0.5); G.add(s.orb);       // between what was said and what came of it

        s.title = T.el(X.word(ctx, 0, 0), { x: 128, y: 104, size: 'mid', w: 520 });
        s.said = []; s.line = [];
        for (n = 0; n < def.clips.length; n++) {
          w = ctx.script.steps && ctx.script.steps[n] ? ctx.script.steps[n].onscreen.slice(n === 0 ? 1 : 0) : [];
          s.said[n] = w.length > 1 ? T.el(w[0], { x: 134, y: 346, size: 'small', color: 'quiet', w: 450 }) : null;
          s.line[n] = T.el(w[w.length - 1] || '', { x: 134, y: 720, size: 'small', w: 470 });
        }
      },
      step: function (ctx, n, info) {
        var s = ctx.state, i, saidAt = -1;
        for (i = 0; i <= n; i++) if (s.said[i]) saidAt = i;      // what was said stays until something else is
        T.show(s.title, true);
        s.said.forEach(function (el, j) { if (el) T.show(el, j === saidAt, { delay: 0.15 }); });
        s.line.forEach(function (el, j) { T.show(el, j === n, { delay: 0.3 }); });
        s.win.show(n, !!(info && info.settled) || n === 0);
      },
      update: function (ctx, t, dt) { ctx.state.win.tick(dt); X.orbTick(ctx.state.orb, t); },
      exit: function (ctx) { ctx.state.win.pause(); },
      camera: function (n) {
        return [
          { pos: [0, 1.04, 4.5], look: [0, 0.98, 0], fov: 30, drift: 0.012 },
          { pos: [-0.22, 1.06, 4.42], look: [0.02, 0.98, 0], fov: 30, drift: 0.012 },
          { pos: [0.2, 1.02, 4.34], look: [0.03, 0.98, 0], fov: 30, drift: 0.012 }
        ][Math.min(2, n)];
      }
    });
  }

  beat({ id: 'how', clips: ['harp-0', 'harp-1', 'harp-2'], transitionIn: 'morph' });
  beat({ id: 'more', clips: ['live-1', 'live-2', 'live-3', 'live-4'] });
})();
