/* Shared helpers for the games: sound, element helpers, overlays and the parental gate. */
(function () {
  'use strict';
  var AC = null;
  function tone(f, d, type, v) {
    d = d || 0.15; type = type || 'sine'; v = v || 0.15;
    if (window.PP && window.PP.muted) return;
    try {
      AC = AC || new (window.AudioContext || window.webkitAudioContext)();
      if (AC.state === 'suspended') AC.resume();
      var o = AC.createOscillator(), g = AC.createGain();
      o.type = type; o.frequency.value = f;
      g.gain.setValueAtTime(v, AC.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, AC.currentTime + d);
      o.connect(g).connect(AC.destination); o.start(); o.stop(AC.currentTime + d);
    } catch (e) {}
  }
  function yay() { [523, 659, 784, 1046].forEach(function (f, i) { setTimeout(function () { tone(f, 0.18, 'triangle'); }, i * 90); }); }
  function el(parent, tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    parent.appendChild(e);
    return e;
  }
  function overlay(parent, html) { return el(parent, 'div', 'over on', html); }

  /*
   * Parental gate (Apple guideline 1.3 / Google Families): an adult must answer a
   * multiplication written in words before any purchase or restore screen opens.
   */
  var WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  function gate(parent, what, onPass) {
    var a = 3 + Math.floor(Math.random() * 6), b = 4 + Math.floor(Math.random() * 5);
    var o = overlay(parent,
      '<h3>Grown-ups only</h3><p>' + what + '<br>To continue, type the answer: <b>' + WORDS[a] + ' times ' + WORDS[b] + '</b></p>' +
      '<div class="gate"><input inputmode="numeric" aria-label="Answer" autocomplete="off"></div>' +
      '<button class="big">Continue</button><button class="big alt">Back to playing</button>');
    var btns = o.querySelectorAll('button'), inp = o.querySelector('input');
    btns[0].onclick = function () {
      if (+inp.value === a * b) { o.remove(); onPass(); }
      else { inp.value = ''; inp.classList.add('shake'); setTimeout(function () { inp.classList.remove('shake'); }, 400); }
    };
    btns[1].onclick = function () { o.remove(); };
    return o;
  }

  /*
   * The lock screen shown when the free part ends. Purchase and restore both sit
   * behind the parental gate. onUnlock runs once the full game is owned.
   */
  function lockScreen(parent, title, pitch, onUnlock, onRestart) {
    var PPx = window.PP;
    if (!PPx.iap.available && PPx.config.fullVersionText) {
      // Web demo (e.g. itch.io): no purchases and no links, just say where the full game is.
      var d = overlay(parent, '<h3>' + title + '</h3><p>' + PPx.config.fullVersionText + '</p>' +
        '<button class="big" data-a="again">Play again</button>');
      d.onclick = function (ev) { if (ev.target.dataset && ev.target.dataset.a === 'again') { d.remove(); onRestart(); } };
      return d;
    }
    var price = window.PP.iap.price();
    var o = overlay(parent,
      '<h3>' + title + '</h3><p>' + pitch + '</p>' +
      '<button class="big" data-a="buy">Ask a grown-up' + (price ? ' (' + price + ', one time)' : '') + '</button>' +
      '<button class="big alt" data-a="again">Play the free part again</button>' +
      '<button class="link" data-a="restore">Grown-ups: restore purchase</button>');
    o.onclick = function (ev) {
      var a = ev.target.dataset && ev.target.dataset.a;
      if (a === 'again') { o.remove(); onRestart(); }
      if (a === 'buy') gate(parent, 'Unlock the full game with a one-time purchase. No ads, no subscription.', function () {
        window.PP.iap.buy().then(function (ok) { if (ok) { o.remove(); onUnlock(); } });
      });
      if (a === 'restore') gate(parent, 'Restore a purchase made on this account.', function () {
        window.PP.iap.restore().then(function (ok) { if (ok) { o.remove(); onUnlock(); } });
      });
    };
    return o;
  }

  window.Kit = { tone: tone, yay: yay, el: el, overlay: overlay, gate: gate, lockScreen: lockScreen };
})();
