// Some touchscreen setups (e.g. browsers that don't detect the Mac touchscreen) report a
// finger drag only as scroll ("wheel") events: a fixed position where the finger landed
// plus movement deltas. ScrollDraw turns those deltas back into a pen path.
//
// Deltas follow macOS "natural scrolling" (finger right => deltaX negative), so the pen
// moves by -delta. If strokes go the wrong way, set localStorage 'wd:scrollFlip' = '1'.
//
// Flicks: after the finger lifts, macOS keeps sending "momentum" scroll events that glide
// and slow down. The browser doesn't say which events are momentum, so we tell them apart:
//   - an empty (0,0) event marks the finger lifting or stopping;
//   - momentum slows down smoothly in one direction and never speeds back up.
// While a slowdown looks like momentum, points are held back instead of drawn. If the speed
// rises again it was a real finger and the held points are drawn; otherwise they're dropped.
window.ScrollDraw = function attach(el, { active, start, move, end, gapMs = 140, debug = () => {} }) {
  const LAG = 3;          // points held back normally (~25ms), so a flick's start can be trimmed
  const FLICK_MIN = 5;    // px per event; slower movement is never treated as a flick
  let touch = null;       // current finger: { origin, pen, lifted, lastSpeed }
  let drawing = false;
  let susp = false;       // current slowdown looks like momentum
  let held = [];
  let recent = [];
  let timer = null;
  let forceNew = false;

  const flipped = () => { try { return localStorage.getItem('wd:scrollFlip') === '1'; } catch { return false; } };
  const clampTo = (p) => {
    const r = el.getBoundingClientRect();
    return { x: Math.min(r.right, Math.max(r.left, p.x)), y: Math.min(r.bottom, Math.max(r.top, p.y)) };
  };
  const emit = (n) => { while (held.length > n) { const p = held.shift(); move(p.x, p.y); } };

  function endStroke() {
    if (!drawing) return;
    if (susp && held.length) {
      move(held[0].x, held[0].y);           // keep the first point of the slowdown, drop the glide
      touch.pen = held[0];
      held = [];
    } else emit(0);
    drawing = false; susp = false; recent = [];
    end();
  }

  function looksLikeFlick() {
    if (recent.length < 4) return false;
    const r = recent.slice(-4);
    if (r[0].speed < FLICK_MIN) return false;
    for (let i = 1; i < r.length; i++) {
      if (r[i].speed > r[i - 1].speed + 0.01) return false;                 // sped up: a finger
      if (r[i].ux * r[0].ux + r[i].uy * r[0].uy < 0.95) return false;       // turned: a finger
    }
    return r[3].speed < r[0].speed * 0.9;
  }

  el.addEventListener('pointerdown', () => { forceNew = true; }); // a touchscreen tap = new finger

  el.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.deltaMode !== 0 || !active()) return; // pinch-zoom or line-based mouse wheels
    e.preventDefault();
    clearTimeout(timer);
    timer = setTimeout(() => { if (drawing) { endStroke(); debug('pause'); } }, gapMs);

    const at = { x: e.clientX, y: e.clientY };
    const sign = flipped() ? 1 : -1;
    const dx = sign * e.deltaX, dy = sign * e.deltaY, speed = Math.hypot(dx, dy);

    // The reported position is where the finger landed; if it changes, it's a new touch.
    if (forceNew || !touch || Math.hypot(at.x - touch.origin.x, at.y - touch.origin.y) > 2) {
      endStroke();
      forceNew = false;
      touch = { origin: at, pen: at, lifted: false, lastSpeed: 0 };
      debug('touch');
    }

    if (touch.lifted) {
      // Ignore the momentum glide. A clear speed-up means the finger was still down (it had
      // only paused), so carry on drawing from where the pen stopped.
      const resumed = speed > touch.lastSpeed * 1.3 && speed > touch.lastSpeed + 1.5;
      touch.lastSpeed = speed;
      if (!resumed) return;
      touch.lifted = false;
      debug('resume');
    }

    if (speed === 0) {
      if (drawing) {
        touch.lastSpeed = recent.length ? recent[recent.length - 1].speed : 0;
        endStroke();
        touch.lifted = true;
        debug('lift');
      }
      return;
    }

    if (!drawing) {
      start(touch.pen.x, touch.pen.y);
      drawing = true; susp = false; held = []; recent = [];
    }
    const next = clampTo({ x: touch.pen.x + dx, y: touch.pen.y + dy });
    held.push(next);
    touch.pen = next;
    recent.push({ speed, ux: dx / speed, uy: dy / speed });
    if (recent.length > 8) recent.shift();

    const prev = recent[recent.length - 2];
    if (susp && prev && speed > prev.speed * 1.2 + 0.5) { susp = false; debug('not-a-flick'); }
    if (!susp && looksLikeFlick()) {
      susp = true;
      emit(4);   // older points are real finger movement: draw them now
      debug('flick?');
    }
    if (!susp) emit(LAG);
    else if (held.length > 40) {   // a long smooth glide: definitely momentum
      const last = speed;
      endStroke();
      touch.lifted = true;
      touch.lastSpeed = last;
      debug('flick');
    }
  }, { passive: false });

  return { cancel: endStroke };
};
