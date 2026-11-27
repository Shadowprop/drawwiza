// Wiza Draw sound effects, synthesized with the Web Audio API (no audio files).
// Browsers only allow sound after the player has clicked or typed on the page, so the
// audio engine starts on the first interaction and sounds before that are skipped.
window.Sfx = (() => {
  let ctx = null;
  let master = null;
  let muted = false;
  try { muted = localStorage.getItem('wd:muted') === '1'; } catch { /* storage unavailable */ }

  function engine() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.7;
      const comp = ctx.createDynamicsCompressor(); // keeps overlapping sounds from clipping
      master.connect(comp).connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }
  const unlock = () => engine();
  addEventListener('pointerdown', unlock, { capture: true });
  addEventListener('keydown', unlock, { capture: true });

  // One note: frequency (Hz), start offset and length (seconds).
  function tone(freq, at, dur, { type = 'sine', gain = 0.2, slideTo = null } = {}) {
    const t = ctx.currentTime + at;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(gain, t + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(env).connect(master);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }
  const arp = (notes, step, dur, opts) => notes.forEach((f, i) => tone(f, i * step, dur, opts));

  // Notes: C5 523, E5 659, G5 784, C6 1047, A5 880, E6 1319, G4 392, C4 262
  const SOUNDS = {
    correct: () => arp([523, 659, 784, 1047], 0.07, 0.28, { type: 'triangle', gain: 0.26 }), // you got it
    // you got it again: a longer, faster run up with a sparkle on top
    streak: () => {
      arp([523, 659, 784, 1047, 1319], 0.055, 0.24, { type: 'triangle', gain: 0.24 });
      tone(1568, 0.28, 0.35, { gain: 0.12 });
    },
    buy: () => { tone(988, 0, 0.08, { type: 'square', gain: 0.06 }); tone(1319, 0.07, 0.16, { type: 'square', gain: 0.06 }); }, // coin
    sabotage: () => tone(700, 0, 0.45, { type: 'sawtooth', gain: 0.08, slideTo: 140 }), // you got hit
    otherCorrect: () => { tone(880, 0, 0.16, { gain: 0.12 }); tone(1319, 0.07, 0.22, { gain: 0.1 }); },
    close: () => tone(420, 0, 0.14, { type: 'square', gain: 0.05, slideTo: 540 }),
    join: () => tone(620, 0, 0.12, { gain: 0.1, slideTo: 940 }),
    yourTurn: () => arp([392, 523, 659, 784], 0.09, 0.22, { type: 'triangle', gain: 0.22 }),
    drawStart: () => tone(280, 0, 0.3, { gain: 0.12, slideTo: 760 }),
    tick: () => tone(1200, 0, 0.045, { type: 'square', gain: 0.035 }),
    timeUp: () => arp([523, 392, 262], 0.13, 0.32, { type: 'triangle', gain: 0.2 }),
    allGuessed: () => arp([784, 1047, 1319], 0.06, 0.2, { gain: 0.14 }),
    gameOver: () => {
      arp([523, 659, 784], 0.12, 0.2, { type: 'triangle', gain: 0.22 });
      tone(1047, 0.36, 0.6, { type: 'triangle', gain: 0.26 });
      tone(784, 0.36, 0.6, { gain: 0.12 });
    },
  };

  return {
    play(name) {
      if (muted || !SOUNDS[name]) return;
      const c = engine();
      if (!c || c.state !== 'running') return; // not allowed to play yet
      try { SOUNDS[name](); } catch { /* audio unavailable */ }
    },
    get muted() { return muted; },
    toggle() {
      muted = !muted;
      try { localStorage.setItem('wd:muted', muted ? '1' : '0'); } catch { /* storage unavailable */ }
      if (!muted) this.play('join');
      return muted;
    },
  };
})();
