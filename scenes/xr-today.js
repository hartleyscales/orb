/* Beat 1 · "today": how asking an AI to make something is experienced now, in general. A laptop in the
 * black room with an AI builder on its screen. The same three things he later asks Orb for are asked
 * here the usual way: typed, built inside a window, and corrected with more typing.
 * (Rebuilt 2026-12-04. The first version compared learning how a plant grows by chat, by video and in a
 * 3D tool. Hartley: that framed it in a context that is mostly a non-issue on flat screens.)
 *   0  three requests, three results, all inside the preview pane
 *   1  the follow-ups it takes to adjust one of them
 * (Shortened 2026-12-08 for the final: his professor found the deck too long.) */
(function () {
  var THREE = ORB.THREE, U = ORB.util, T = ORB.text, X = ORB.xr;
  var FONT = '-apple-system, "SF Pro Display", "Inter", "Helvetica Neue", sans-serif';
  var W = 1280, H = 800;

  function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
  function mine(c, text, y) {          // his message: right-aligned in the chat column, sketch blue
    c.font = '500 25px ' + FONT; var w = c.measureText(text).width + 44, x = 500 - w;
    c.fillStyle = '#7cc4ff'; rr(c, x, y, w, 52, 26); c.fill();
    c.fillStyle = '#0b0b0d'; c.textBaseline = 'middle'; c.fillText(text, x + 22, y + 27);
  }
  function its(c, text, y) { c.fillStyle = '#86868b'; c.font = '400 22px ' + FONT; c.textBaseline = 'middle'; c.fillText(text, 36, y + 14); }
  function dots(c, y) { c.fillStyle = '#48484a'; for (var i = 0; i < 3; i++) { c.beginPath(); c.arc(44 + i * 18, y + 14, 5, 0, Math.PI * 2); c.fill(); } }

  function card(c, x, y, w, h, title, hot) {
    c.fillStyle = '#1a1a1d'; rr(c, x, y, w, h, 14); c.fill();
    if (hot) { c.strokeStyle = '#7cc4ff'; c.lineWidth = 2; rr(c, x, y, w, h, 14); c.stroke(); }
    c.fillStyle = '#d2d2d7'; c.font = '500 20px ' + FONT; c.textBaseline = 'middle'; c.fillText(title, x + 18, y + 26);
  }
  function previews(c, hot) {
    var x = 568, w = 664;
    // a plant, as a page
    card(c, x, 108, w, 196, 'How a plant grows');
    c.fillStyle = '#2a2622'; c.fillRect(x + 18, 108 + 150, 190, 28);
    c.strokeStyle = '#8aa17a'; c.lineWidth = 6; c.lineCap = 'round';
    c.beginPath(); c.moveTo(x + 112, 258); c.bezierCurveTo(x + 108, 220, x + 122, 200, x + 114, 170); c.stroke();
    c.fillStyle = '#8aa17a'; c.beginPath(); c.ellipse(x + 90, 172, 28, 11, -0.5, 0, Math.PI * 2); c.fill(); c.beginPath(); c.ellipse(x + 140, 164, 28, 11, 0.45, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#2c2c2e'; for (var i = 0; i < 5; i++) { rr(c, x + 240, 108 + 58 + i * 26, [380, 340, 396, 300, 360][i], 12, 6); c.fill(); }
    // an instrument, as strings to click
    card(c, x, 322, w, 196, 'Harp', hot);
    for (var k = 0; k < 14; k++) { c.fillStyle = k % 7 === 0 ? '#b8402f' : k % 7 === 3 ? '#5a6a9a' : '#cfc3a4'; c.fillRect(x + 40 + k * 42, 322 + 50 + k * 4, 3, 126 - k * 7); }
    // the news, as a list
    card(c, x, 536, w, 196, 'Top stories');
    for (var r = 0; r < 3; r++) { c.fillStyle = '#242427'; rr(c, x + 18, 536 + 50 + r * 46, w - 36, 36, 9); c.fill(); c.fillStyle = '#3a3a3d'; rr(c, x + 34, 536 + 62 + r * 46, [420, 330, 380][r], 12, 6); c.fill(); }
  }
  function frame(c) {
    c.fillStyle = '#0b0b0d'; c.fillRect(0, 0, W, H);
    c.fillStyle = '#161618'; c.fillRect(0, 0, W, 60);
    c.fillStyle = '#86868b'; c.font = '500 22px ' + FONT; c.textBaseline = 'middle'; c.fillText('Assistant', 36, 31);
    c.fillStyle = '#121214'; rr(c, 548, 84, 704, 672, 18); c.fill();
    c.fillStyle = '#1d1d20'; rr(c, 28, H - 84, 492, 52, 26); c.fill();
    c.fillStyle = '#5a5a5f'; c.font = '400 22px ' + FONT; c.fillText('Message', 56, H - 57);
  }
  function screen(stage) {
    return U.canvasTexture(W * 2, H * 2, function (c) {
      c.scale(2, 2); frame(c);
      if (stage === 0) {
        mine(c, 'I want something I can play.', 100); dots(c, 172);
        c.fillStyle = '#48484a'; c.font = '400 24px ' + FONT; c.textAlign = 'center'; c.fillText('Nothing built yet', 900, 420); c.textAlign = 'left';
      } else if (stage === 1) {
        mine(c, 'Show me how a plant grows.', 100); its(c, 'Built. It’s in the preview.', 164);
        mine(c, 'I want something I can play.', 220); its(c, 'Built. It’s in the preview.', 284);
        mine(c, 'Show me my top stories.', 340); its(c, 'Built. It’s in the preview.', 404);
        previews(c, false);
      } else {
        mine(c, 'I want something I can play.', 100); its(c, 'Built. It’s in the preview.', 164);
        mine(c, 'Make the harp smaller.', 220); its(c, 'Done.', 284);
        mine(c, 'A little more.', 330); its(c, 'Done.', 394);
        mine(c, 'Now move it to the left.', 440); its(c, 'Done.', 504);
        mine(c, 'No, my left.', 550); dots(c, 620);
        previews(c, true);
      }
    });
  }

  ORB.registerBeat({
    id: 'today',
    steps: 2,
    transitionIn: 'morph',
    build: function (ctx) {
      var s = ctx.state, G = ctx.group, i;
      G.add(U.floor(1.4));
      s.tex = [screen(1), screen(2)];
      s.laptop = ORB.models.laptop({ screen: s.tex[0], finish: 'silver' });
      s.laptop.rotation.y = -0.2; U.shadows(s.laptop); G.add(s.laptop);
      G.add(U.contactShadow(0.42, 0.3, { opacity: 0.5 }));
      s.title = T.el(X.word(ctx, 0, 0), { x: 128, y: 104, size: 'mid' });
      s.lines = [];
      for (i = 0; i < 2; i++) s.lines.push(T.el(X.word(ctx, i, i === 0 ? 1 : 0), { x: 134, y: 268 + i * 70, size: 46 }));
    },
    enter: function (ctx) { ctx.state.shown = -1; },
    step: function (ctx, n) {
      var s = ctx.state, want = Math.max(0, Math.min(1, n));     // the screen keeps pace with the line beside it
      T.show(s.title, true);
      s.lines.forEach(function (l, i) { T.show(l, n >= i, { delay: i === 0 ? 0.35 : 0 }); });
      if (want !== s.shown) { s.shown = want; s.laptop.userData.setScreen(s.tex[want]); }
    },
    camera: function (n) {
      return [
        { pos: [0.03, 0.35, 0.77], look: [-0.16, 0.1, -0.05], fov: 30, drift: 0.006 },
        { pos: [0.07, 0.34, 0.75], look: [-0.15, 0.095, -0.05], fov: 30, drift: 0.006 }
      ][n];
    }
  });
})();
