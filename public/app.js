// Wiza Draw client
const $ = (sel) => document.querySelector(sel);
const W = 800, H = 600;
const COLORS = [
  '#000000', '#4B4B4B', '#9A9A9A', '#FFFFFF', '#6C47FF', '#3B1FB5', '#2D7FF9', '#18B4C9',
  '#1FB57A', '#7ED957', '#FFC94A', '#FF8A3D', '#FF4D4D', '#E83E8C', '#A0522D', '#F2C6A0',
];
const SIZES = [4, 10, 20, 36];
const ICONS = {
  eraser: '<svg viewBox="0 0 24 24"><path d="M16 3l5 5-10 10H6l-3-3z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M9 10l5 5M6 18h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  undo: '<svg viewBox="0 0 24 24"><path d="M9 14L4 9l5-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 9h10a6 6 0 010 12h-3" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
  hand: '<svg viewBox="0 0 24 24"><path d="M9 11V5a1.5 1.5 0 013 0v5m0-1V4a1.5 1.5 0 013 0v6m0-2a1.5 1.5 0 013 0v6a7 7 0 01-7 7h-1a6 6 0 01-4.6-2.2L3.6 15a1.6 1.6 0 012.4-2L9 15v-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  soundOn: '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor"/><path d="M16 8.5a5 5 0 010 7M18.5 6a8.5 8.5 0 010 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  soundOff: '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor"/><path d="M16 9l5 6M21 9l-5 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  arrow: '<svg viewBox="0 0 24 24"><path d="M5 19L19 5M10 5h9v9" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

const S = {
  room: null, pid: null, name: '', state: null, es: null,
  endsAt: 0, overlayKey: '', settings: { rounds: 3, drawTime: 80 },
  tool: { color: '#000000', size: 10, eraser: false, arrow: false },
  arrow: null, kicked: false,
  thumbs: {}, galleryKey: null, galleryOpenedFor: null,
  strokeId: 0, pending: [], flushing: false, drawing: false, last: null,
};

const store = {
  get(area, k) { try { return window[area].getItem(k); } catch { return null; } },
  set(area, k, v) { try { window[area].setItem(k, v); } catch { /* storage unavailable */ } },
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2500);
}

async function post(path, body) {
  const r = await fetch('/api/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Something went wrong');
  return j;
}
const api = (path, body = {}) => post(path, { room: S.room, pid: S.pid, ...body });

/* ---------------- landing / joining ---------------- */
const params = new URLSearchParams(location.search);
const urlRoom = (params.get('room') || '').toUpperCase();
$('#nameInput').value = store.get('localStorage', 'wd:name') || '';
if (urlRoom) {
  $('#codeInput').value = urlRoom;
  $('#joinBtn').classList.add('primary');
  $('#createBtn').classList.remove('primary');
}

async function enter(code) {
  const name = $('#nameInput').value.trim();
  $('#landingError').textContent = '';
  if (!name) {
    $('#landingError').textContent = 'Pick a name first';
    $('#nameInput').focus();
    return;
  }
  store.set('localStorage', 'wd:name', name);
  try {
    const pid = code ? store.get('sessionStorage', 'wd:pid:' + code) : null;
    const res = await post('join', { room: code, name, pid });
    S.room = res.room; S.pid = res.pid; S.name = name;
    store.set('sessionStorage', 'wd:pid:' + S.room, S.pid);
    history.replaceState(null, '', '?room=' + S.room);
    $('#landing').classList.add('hidden');
    $('#game').classList.remove('hidden');
    connect();
  } catch (err) {
    showLanding(err.message);
  }
}

function showLanding(error) {
  S.es?.close();
  $('#game').classList.add('hidden');
  $('#landing').classList.remove('hidden');
  $('#landingError').textContent = error || '';
}

$('#createBtn').onclick = () => enter('');
$('#joinBtn').onclick = () => enter($('#codeInput').value.trim().toUpperCase());
$('#codeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#joinBtn').click(); });
$('#nameInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') (urlRoom ? $('#joinBtn') : $('#createBtn')).click();
});

// Refreshing the page puts you straight back in your room.
if (urlRoom && store.get('sessionStorage', 'wd:pid:' + urlRoom) && $('#nameInput').value) enter(urlRoom);
else $('#nameInput').focus();

let retries = 0;
function connect() {
  S.es?.close();
  const es = (S.es = new EventSource(`/events?room=${encodeURIComponent(S.room)}&pid=${encodeURIComponent(S.pid)}`));
  es.onopen = () => { retries = 0; };
  es.onmessage = (e) => handle(JSON.parse(e.data));
  es.onerror = async () => {
    if (S.kicked || S.es !== es) return;
    if (es.readyState !== EventSource.CLOSED) return; // browser is retrying by itself
    if (++retries > 5) return showLanding('Lost connection to the room.');
    toast('Reconnecting…');
    await sleep(1000 * retries);
    try {
      const res = await post('join', { room: S.room, name: S.name, pid: S.pid });
      S.pid = res.pid;
      store.set('sessionStorage', 'wd:pid:' + S.room, S.pid);
      connect();
    } catch (err) {
      showLanding(err.message);
    }
  };
}

/* ---------------- incoming events ---------------- */
function handle(m) {
  switch (m.type) {
    case 'state':
      playStateSounds(S.state, m);
      // Keep a picture of each finished drawing for the end-of-game gallery.
      if (m.phase === 'turn_end' && S.state?.phase === 'drawing' && !S.thumbs[m.turnId]) {
        S.thumbs[m.turnId] = thumbFromCanvas(canvas);
      }
      S.state = m;
      S.endsAt = m.endsIn != null ? performance.now() + m.endsIn : 0;
      render();
      break;
    case 'chat': addChat(m); break;
    case 'draw': m.ops.forEach(drawOp); break;
    case 'strokes': resetCanvas(); m.ops.forEach(drawOp); break;
    case 'clear': resetCanvas(); break;
    case 'effect': applyEffect(m); break;
    case 'kicked': {
      S.kicked = true;
      S.es?.close();
      try { sessionStorage.removeItem('wd:pid:' + S.room); } catch { /* storage unavailable */ }
      history.replaceState(null, '', location.pathname);
      showLanding('The host removed you from that game.');
      break;
    }
  }
}

/* ---------------- sound effects ---------------- */
// Sounds for moments in the game, worked out from how the state changed.
function playStateSounds(prev, next) {
  if (!prev) return;
  const changed = prev.phase !== next.phase || prev.drawer !== next.drawer;
  if (!changed) return;
  if (next.phase === 'choosing' && next.drawer === S.pid) Sfx.play('yourTurn');
  else if (next.phase === 'drawing' && prev.phase !== 'drawing' && next.drawer !== S.pid) Sfx.play('drawStart');
  else if (next.phase === 'turn_end' && prev.phase === 'drawing') {
    Sfx.play(/^Time/.test(next.reason || '') ? 'timeUp' : 'allGuessed');
  } else if (next.phase === 'game_over' && prev.phase !== 'game_over') Sfx.play('gameOver');
}
function chatSound(m) {
  if (m.kind === 'correct') Sfx.play(m.pid !== S.pid ? 'otherCorrect' : m.streak >= 2 ? 'streak' : 'correct');
  else if (m.kind === 'close') Sfx.play('close');
  else if (m.kind === 'join') Sfx.play('join');
}
function syncMute() {
  const b = $('#muteBtn');
  b.innerHTML = Sfx.muted ? ICONS.soundOff : ICONS.soundOn;
  b.setAttribute('aria-label', Sfx.muted ? 'Turn sounds on' : 'Mute sounds');
  b.title = Sfx.muted ? 'Turn sounds on' : 'Mute sounds';
}
$('#muteBtn').onclick = () => { Sfx.toggle(); syncMute(); };
syncMute();

/* ---------------- canvas ---------------- */
const canvas = $('#board');
const ctx = canvas.getContext('2d');
function resetCanvas() { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); }
function drawOpOn(c, [, x0, y0, x1, y1, color, width]) {
  c.strokeStyle = color; c.lineWidth = width; c.lineCap = 'round'; c.lineJoin = 'round';
  c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
}
const drawOp = (op) => drawOpOn(ctx, op);

// Gallery pictures: a small JPEG of a drawing, from a canvas or from its strokes.
function thumbFromCanvas(src) {
  const t = document.createElement('canvas');
  t.width = 480; t.height = 360;
  t.getContext('2d').drawImage(src, 0, 0, 480, 360);
  return t.toDataURL('image/jpeg', 0.82);
}
function thumbFromOps(ops) {
  const big = document.createElement('canvas');
  big.width = W; big.height = H;
  const c = big.getContext('2d');
  c.fillStyle = '#fff'; c.fillRect(0, 0, W, H);
  ops.forEach((o) => drawOpOn(c, o));
  return thumbFromCanvas(big);
}
resetCanvas();

const canDraw = () => S.state?.phase === 'drawing' && S.state.drawer === S.pid;
function pos(e) {
  const r = canvas.getBoundingClientRect();
  return [(e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height].map((v) => Math.round(v * 10) / 10);
}
function addSeg(a, b) {
  const op = [S.strokeId, a[0], a[1], b[0], b[1], S.tool.eraser ? '#FFFFFF' : S.tool.color, S.tool.size];
  drawOp(op);
  S.pending.push(op);
}
// Input: mouse, trackpad, pen and touchscreens. Pointer events cover all of them;
// raw touch events are a fallback for browsers without pointer events.
// Arrow tool: drag from tail to tip; a preview follows until you let go.
const preview = $('#preview');
const pctx = preview.getContext('2d');
function arrowSegs(a, b, width) {
  const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const head = Math.max(18, width * 3);
  const wing = (d) => [Math.round(b[0] - head * Math.cos(ang + d)), Math.round(b[1] - head * Math.sin(ang + d))];
  return [[a, b], [b, wing(0.5)], [b, wing(-0.5)]];
}
function drawArrowPreview() {
  pctx.clearRect(0, 0, W, H);
  if (!S.arrow) return;
  pctx.strokeStyle = S.tool.color; pctx.lineWidth = S.tool.size; pctx.lineCap = 'round';
  for (const [a, b] of arrowSegs(S.arrow.a, S.arrow.b, S.tool.size)) {
    pctx.beginPath(); pctx.moveTo(a[0], a[1]); pctx.lineTo(b[0], b[1]); pctx.stroke();
  }
}

function startStroke(pt) {
  if (!canDraw()) return false;
  S.drawing = true; S.strokeId++;
  const p = pos(pt); S.last = p;
  if (S.tool.arrow) { S.arrow = { a: p, b: p }; drawArrowPreview(); } else addSeg(p, p);
  return true;
}
function moveStroke(pts) {
  if (!S.drawing) return;
  for (const pt of pts) {
    const p = pos(pt);
    if (S.arrow) S.arrow.b = p; else addSeg(S.last, p);
    S.last = p;
  }
  if (S.arrow) drawArrowPreview();
}
const stop = () => {
  if (S.arrow) {
    const { a, b } = S.arrow;
    S.arrow = null; drawArrowPreview();
    if (canDraw() && Math.hypot(b[0] - a[0], b[1] - a[1]) >= 6) {
      for (const [x, y] of arrowSegs(a, b, S.tool.size)) addSeg(x, y);
    }
  }
  S.drawing = false; S.pointerId = null;
};

if (window.PointerEvent) {
  canvas.addEventListener('pointerdown', (e) => {
    if (S.drawing || (e.pointerType === 'mouse' && e.button !== 0)) return; // one finger at a time
    if (!startStroke(e)) return;
    e.preventDefault();
    S.pointerId = e.pointerId;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* not supported */ }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== S.pointerId) return;
    e.preventDefault();
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    moveStroke(evs.length ? evs : [e]);
  });
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    canvas.addEventListener(t, (e) => { if (e.pointerId === S.pointerId) stop(); });
  }
}

// Stop the page from scrolling, zooming or showing callouts while drawing with a finger.
const touchOpts = { passive: false };
canvas.addEventListener('touchstart', (e) => {
  if (!canDraw()) return;
  e.preventDefault();
  if (!window.PointerEvent && !S.drawing) startStroke(e.changedTouches[0]);
}, touchOpts);
canvas.addEventListener('touchmove', (e) => {
  if (!canDraw()) return;
  e.preventDefault();
  if (!window.PointerEvent) moveStroke([...e.changedTouches]);
}, touchOpts);
canvas.addEventListener('touchend', () => { if (!window.PointerEvent) stop(); });
canvas.addEventListener('touchcancel', () => { if (!window.PointerEvent) stop(); });
canvas.addEventListener('contextmenu', (e) => { if (canDraw()) e.preventDefault(); });
// Touch mode: for touchscreens the browser only reports as scroll gestures.
S.touchMode = store.get('localStorage', 'wd:touchMode') === '1';
window.ScrollDraw(canvas, {
  active: () => S.touchMode && canDraw() && S.pointerId == null,
  start: (x, y) => startStroke({ clientX: x, clientY: y }),
  move: (x, y) => moveStroke([{ clientX: x, clientY: y }]),
  end: stop,
});

// Trackpad-style pan / pinch gestures over the canvas shouldn't move or zoom the page.
canvas.addEventListener('wheel', (e) => { if (canDraw() || e.ctrlKey) e.preventDefault(); }, touchOpts);
for (const t of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(t, (e) => e.preventDefault(), touchOpts); // Safari pinch-zoom
}

// Send strokes in small batches, one request at a time so they arrive in order.
async function flush() {
  if (S.flushing || !S.pending.length) return;
  S.flushing = true;
  const ops = S.pending; S.pending = [];
  try { await api('draw', { ops }); } catch { /* turn may have ended */ }
  S.flushing = false;
}
setInterval(flush, 50);
async function settle() { while (S.flushing) await sleep(15); await flush(); }

async function undo() { await settle(); api('undo').catch(() => {}); }
async function clearBoard() { S.pending = []; await settle(); resetCanvas(); api('clear').catch(() => {}); }
document.addEventListener('keydown', (e) => {
  if (canDraw() && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
});

function buildToolbar() {
  const tb = $('#toolbar');
  tb.innerHTML = `
    <div class="swatches">${COLORS.map((c) => `<button class="swatch" data-color="${c}" style="background:${c}" aria-label="Color ${c}"></button>`).join('')}</div>
    <div class="sizes">${SIZES.map((s) => `<button class="tool" data-size="${s}" aria-label="Brush size ${s}"><span class="dot" style="width:${Math.min(s, 26)}px;height:${Math.min(s, 26)}px"></span></button>`).join('')}</div>
    <div class="tools">
      <button class="tool touch-toggle" data-act="touch" title="Touch mode: draw with your finger on the touchscreen">${ICONS.hand}<span>Touch</span></button>
      <button class="tool" data-act="arrow" title="Arrow: drag from tail to tip" aria-label="Arrow">${ICONS.arrow}</button>
      <button class="tool" data-act="eraser" title="Eraser">${ICONS.eraser}</button>
      <button class="tool" data-act="undo" title="Undo (Ctrl/⌘+Z)">${ICONS.undo}</button>
      <button class="tool danger" data-act="clear" title="Clear canvas">${ICONS.trash}</button>
    </div>`;
  tb.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.color) { S.tool.color = b.dataset.color; S.tool.eraser = false; }
    if (b.dataset.size) S.tool.size = +b.dataset.size;
    if (b.dataset.act === 'eraser') { S.tool.eraser = !S.tool.eraser; if (S.tool.eraser) S.tool.arrow = false; }
    if (b.dataset.act === 'arrow') { S.tool.arrow = !S.tool.arrow; if (S.tool.arrow) S.tool.eraser = false; }
    if (b.dataset.act === 'touch') {
      S.touchMode = !S.touchMode;
      store.set('localStorage', 'wd:touchMode', S.touchMode ? '1' : '0');
      toast(S.touchMode ? 'Touch mode on: drag your finger on the canvas to draw' : 'Touch mode off');
    }
    if (b.dataset.act === 'undo') undo();
    if (b.dataset.act === 'clear') clearBoard();
    syncToolbar();
  };
  syncToolbar();
}
function syncToolbar() {
  document.querySelectorAll('.swatch').forEach((b) => b.classList.toggle('active', !S.tool.eraser && b.dataset.color === S.tool.color));
  document.querySelectorAll('[data-size]').forEach((b) => b.classList.toggle('active', +b.dataset.size === S.tool.size));
  document.querySelector('[data-act="eraser"]').classList.toggle('active', S.tool.eraser);
  document.querySelector('[data-act="arrow"]').classList.toggle('active', S.tool.arrow);
  document.querySelector('[data-act="touch"]').classList.toggle('active', !!S.touchMode);
}
buildToolbar();

/* ---------------- rendering ---------------- */
const LEVEL_NAMES = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };
// 🔥 badge for 2+ correct guesses in a row; matches the server's streak bonus table.
const STREAK_BONUS = [1, 1, 1.2, 1.5, 1.75, 2];
const streakBadge = (n) => (n >= 2
  ? ` <span class="streak" title="${n} correct in a row. Next correct guess: ${STREAK_BONUS[Math.min(n + 1, 5)]}× points">🔥${n}</span>`
  : '');
const levelLabel = (level, mult) => `${esc(LEVEL_NAMES[level] || level)} · ${Number(mult) || 1}× points`;
const playerName = (id) => S.state.players.find((p) => p.id === id)?.name || 'Someone';

function render() {
  const st = S.state;
  const me = st.players.find((p) => p.id === S.pid) || {};
  const isDrawer = st.drawer === S.pid;
  const playing = !['lobby', 'game_over'].includes(st.phase);

  $('#roundInfo').textContent = playing ? `Round ${st.round} of ${st.rounds}` : st.phase === 'lobby' ? 'Lobby' : 'Game over';

  // Word / hint
  const hint = $('#wordHint');
  if (st.phase === 'drawing') {
    if (st.word) hint.innerHTML = `<span class="label">${isDrawer ? 'Draw this:' : 'You got it:'}</span>${esc(st.word.toUpperCase())}`;
    else hint.innerHTML = `${esc(st.hint.split('').join(' '))}<small>${st.hint.replace(/[^_A-Za-z0-9]/g, '').length} letters</small>`;
  } else if (st.phase === 'choosing') {
    hint.innerHTML = `<span class="label">${isDrawer ? 'Pick a word to draw' : `${esc(playerName(st.drawer))} is choosing a word…`}</span>`;
  } else if (st.phase === 'turn_end' && st.word) {
    hint.innerHTML = `<span class="label">The word was</span>${esc(st.word.toUpperCase())}`;
  } else hint.innerHTML = '';

  // Players
  const ranked = [...st.players].sort((a, b) => b.score - a.score);
  const rankOf = new Map(ranked.map((p, i) => [p.id, i + 1]));
  const iAmHost = st.host === S.pid;
  const teamBoard = st.teams?.length
    ? `<div class="team-board">${[...st.teams].sort((a, b) => b.score - a.score).map((t) => `
        <div class="team-chip" style="--team:${esc(t.color)}">${t.emoji} ${esc(t.name)} <b>${t.score}</b></div>`).join('')}</div>`
    : '';
  $('#players').innerHTML = teamBoard + st.players.map((p) => `
    <div class="player ${p.id === S.pid ? 'me' : ''} ${p.guessed ? 'guessed' : ''} ${p.connected ? '' : 'away'} ${p.id === st.drawer && playing ? 'drawing' : ''} ${teamOf(st, p) ? 'on-team' : ''}"
      ${teamOf(st, p) ? `style="--team:${esc(teamOf(st, p).color)}" title="Team ${esc(teamOf(st, p).name)}"` : ''}>
      <span class="rank">#${rankOf.get(p.id)}</span>
      <span class="avatar" style="background:${p.color}">${esc(p.name[0]?.toUpperCase())}
        ${p.id === st.drawer && playing ? '<span class="badge" title="Drawing">✏️</span>' : p.id === st.host ? '<span class="badge" title="Host">👑</span>' : ''}
      </span>
      <span class="info">
        <div class="name">${teamOf(st, p) ? teamOf(st, p).emoji + ' ' : ''}${esc(p.name)} ${p.id === S.pid ? '<em>(you)</em>' : ''}</div>
        <div class="score">${p.id === st.drawer && playing ? 'Drawing · ' : ''}${p.score} pts${streakBadge(p.streak)}</div>
      </span>
      ${iAmHost && p.id !== S.pid ? `<button class="kick" data-kick="${esc(p.id)}" data-name="${esc(p.name)}" title="Remove ${esc(p.name)} from the game" aria-label="Remove ${esc(p.name)} from the game">✕</button>` : ''}
    </div>`).join('');

  // Who's drawing, shown on the canvas itself
  const tag = $('#drawerTag');
  tag.classList.toggle('hidden', st.phase !== 'drawing');
  if (st.phase === 'drawing') {
    const lvl = st.level ? ` <span class="lvl lvl-${esc(st.level)}">${levelLabel(st.level, st.mult)}</span>` : '';
    const blindChip = st.blind ? ' <span class="lvl lvl-hard">🙈 Blind</span>' : '';
    tag.innerHTML = (isDrawer ? '✏️ <b>You’re</b> drawing' : `✏️ <b>${esc(playerName(st.drawer))}</b> is drawing`) + lvl + blindChip;
  }
  // Blind mode: the drawer's own canvas is hidden (drawing still works and everyone else sees it).
  $('.canvas-wrap').classList.toggle('blind', !!(st.blind && isDrawer && st.phase === 'drawing'));

  renderShop(st, me, isDrawer);

  // Toolbar + canvas cursor
  $('#toolbar').classList.toggle('hidden', !(isDrawer && st.phase === 'drawing'));
  canvas.classList.toggle('can-draw', canDraw());

  // Chat input hint
  const input = $('#chatInput');
  S.frozenUntil = st.frozenMs > 0 ? performance.now() + st.frozenMs : 0;
  input.placeholder = st.phase === 'drawing'
    ? (isDrawer ? 'Chat with players who guessed it…' : me.guessed ? 'You got it! Chat with the others who did…' : 'Type your guess here…')
    : 'Say hi to the team…';
  updateFrozen();

  renderOverlay(st, isDrawer);
  renderGallery(st);
}

/* ---------------- end-of-game gallery ---------------- */
const VOTES = { best: { icon: '🏆', label: 'Best drawing' }, wtf: { icon: '🤔', label: 'What even is that?' } };
const openGallery = () => { $('#gallery').classList.remove('hidden'); $('#galleryClose').focus(); };
const closeGallery = () => $('#gallery').classList.add('hidden');
$('#galleryClose').onclick = closeGallery;

function renderGallery(st) {
  const box = $('#gallery');
  if (st.phase !== 'game_over' || !Array.isArray(st.gallery)) { box.classList.add('hidden'); return; }
  const items = st.gallery;
  const key = items.map((d) => d.id).join(',');
  // Open it once, automatically, when a game ends.
  if (S.galleryOpenedFor !== key) { S.galleryOpenedFor = key; if (items.length) openGallery(); }

  const grid = $('#galleryGrid');
  if (grid.dataset.key !== key) {
    grid.dataset.key = key;
    grid.innerHTML = items.length ? '' : '<p class="gallery-empty">No drawings this game.</p>';
    items.forEach((d) => grid.append(galleryCard(d)));
  }
  // Live vote counts, your own votes, and who's leading.
  const lead = {};
  for (const cat of Object.keys(VOTES)) {
    const top = Math.max(0, ...items.map((d) => d[cat]));
    lead[cat] = top > 0 ? items.filter((d) => d[cat] === top) : [];
  }
  for (const d of items) {
    const card = grid.querySelector(`[data-id="${d.id}"]`);
    if (!card) continue;
    for (const cat of Object.keys(VOTES)) {
      const b = card.querySelector(`[data-vote="${cat}"]`);
      if (b) { b.querySelector('span').textContent = d[cat]; b.classList.toggle('mine', st.myVotes?.[cat] === d.id); }
      card.classList.toggle('lead-' + cat, lead[cat].includes(d));
    }
    card.querySelector('.g-badges').innerHTML = Object.keys(VOTES)
      .filter((cat) => lead[cat].includes(d)).map((cat) => `<span>${VOTES[cat].icon} Leading</span>`).join('');
  }
  $('#awards').innerHTML = Object.entries(VOTES).map(([cat, v]) => {
    const winners = lead[cat];
    const who = winners.length
      ? winners.map((d) => `<b>“${esc(d.word)}”</b> by ${esc(d.drawerName)}`).join(' &amp; ') +
        ` · ${winners[0][cat]} vote${winners[0][cat] === 1 ? '' : 's'}`
      : 'No votes yet';
    return `<div class="award"><span class="award-title">${v.icon} ${v.label}</span>${who}</div>`;
  }).join('');
}

function galleryCard(d) {
  const fig = document.createElement('figure');
  fig.className = 'g-card';
  fig.dataset.id = d.id;
  const mine = d.drawer === S.pid;
  fig.innerHTML = `
    <div class="g-badges"></div>
    <img alt="${esc(d.word)}, drawn by ${esc(d.drawerName)}">
    <figcaption><b>${esc(d.word)}</b><span class="by">by ${esc(d.drawerName)}</span>
      ${d.level ? `<span class="lvl lvl-${esc(d.level)}">${esc(LEVEL_NAMES[d.level] || d.level)}</span>` : ''}</figcaption>
    ${mine ? '<div class="g-own">Your drawing</div>' : `
    <div class="g-votes">
      ${Object.entries(VOTES).map(([cat, v]) => `<button class="vote" data-vote="${cat}" title="${v.label}" aria-label="Vote ${v.label}">${v.icon} <span>0</span></button>`).join('')}
    </div>`}`;
  const img = fig.querySelector('img');
  if (S.thumbs[d.id]) img.src = S.thumbs[d.id];
  else {
    // You didn't see this one live (joined later), so fetch its strokes.
    fetch(`/api/drawing?room=${encodeURIComponent(S.room)}&pid=${encodeURIComponent(S.pid)}&id=${d.id}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((j) => { S.thumbs[d.id] = thumbFromOps(j.ops || []); img.src = S.thumbs[d.id]; })
      .catch(() => { img.alt = 'This drawing couldn’t be loaded'; });
  }
  img.onclick = () => {
    $('#lightboxImg').src = img.src;
    $('#lightboxImg').alt = img.alt;
    $('#lightboxCaption').textContent = `“${d.word}” by ${d.drawerName}`;
    $('#lightbox').classList.remove('hidden');
  };
  return fig;
}
$('#galleryGrid').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-vote]');
  if (!b) return;
  const id = Number(b.closest('.g-card').dataset.id);
  try { await api('vote', { category: b.dataset.vote, id }); } catch (err) { toast(err.message); }
});
$('#lightbox').onclick = () => $('#lightbox').classList.add('hidden');
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('#lightbox').classList.contains('hidden')) $('#lightbox').classList.add('hidden');
  else if (!$('#gallery').classList.contains('hidden')) closeGallery();
});

/* ---------------- sabotage shop ---------------- */
const SHOP_ITEMS = {
  hint: { icon: '🔍', name: 'Hint', needsTarget: false },
  fog: { icon: '🌫️', name: 'Fog', needsTarget: true },
  freeze: { icon: '🧊', name: 'Freeze', needsTarget: true },
};
function shopTargets(st, item) {
  const me = st.players.find((p) => p.id === S.pid);
  return st.players.filter((p) => p.id !== S.pid && !p.guessed
    && !(st.teamsCount && me && p.team === me.team)
    && !(item === 'freeze' && p.id === st.drawer));
}
function renderShop(st, me, isDrawer) {
  const shop = $('#shop');
  const open = st.phase === 'drawing';
  shop.classList.toggle('hidden', !open);
  if (!open) { closeShopPicker(); return; }
  shop.querySelectorAll('[data-item]').forEach((b) => {
    const item = b.dataset.item;
    const cost = st.shop?.[item] ?? 0;
    b.querySelector('b').textContent = cost;
    let why = '';
    if (st.boughtThisTurn) why = 'One shop item per turn';
    else if ((me.score || 0) < cost) why = `You need ${cost} points`;
    else if (item === 'hint' && (isDrawer || me.guessed)) why = 'You already know the word';
    else if (SHOP_ITEMS[item].needsTarget && !shopTargets(st, item).length) why = 'Nobody to target';
    b.disabled = !!why;
    b.title = why || b.dataset.desc;
  });
}
function closeShopPicker() { $('#shopTargets').classList.add('hidden'); S.shopItem = null; }
async function buy(item, target) {
  closeShopPicker();
  try { await api('buy', { item, target }); Sfx.play('buy'); } catch (err) { toast(err.message); }
}
$('#shop').addEventListener('click', (e) => {
  const t = e.target.closest('[data-target]');
  if (t) return buy(S.shopItem, t.dataset.target);
  const b = e.target.closest('[data-item]');
  if (!b || b.disabled) return;
  const item = b.dataset.item;
  if (!SHOP_ITEMS[item].needsTarget) return buy(item);
  if (S.shopItem === item) return closeShopPicker();
  S.shopItem = item;
  const picker = $('#shopTargets');
  const meta = SHOP_ITEMS[item];
  picker.innerHTML = `<p>${meta.icon} ${meta.name} who?</p>` + shopTargets(S.state, item)
    .map((p) => `<button class="btn small" data-target="${esc(p.id)}">${esc(p.name)}</button>`).join('');
  picker.classList.remove('hidden');
});
document.addEventListener('click', (e) => { if (S.shopItem && !e.target.closest('#shop')) closeShopPicker(); });

// Effects of other players' sabotage on you.
let fogTimer;
function applyEffect(m) {
  if (m.kind === 'fog') {
    const wrap = $('.canvas-wrap');
    $('#fogNote').textContent = `🌫️ ${m.by} fogged your screen!`;
    wrap.classList.add('fogged');
    clearTimeout(fogTimer);
    fogTimer = setTimeout(() => wrap.classList.remove('fogged'), Math.min(Number(m.ms) || 6000, 15000));
  } else if (m.kind === 'hit') {
    Sfx.play('sabotage');
    if (m.item === 'freeze') toast(`🧊 ${m.by} froze you! You can't guess for a few seconds.`);
  }
}
function updateFrozen() {
  const input = $('#chatInput');
  const left = S.frozenUntil ? Math.ceil((S.frozenUntil - performance.now()) / 1000) : 0;
  if (left > 0) {
    input.disabled = true;
    input.placeholder = `🧊 Frozen for ${left}s…`;
    $('#chatForm').classList.add('frozen');
  } else if (input.disabled) {
    S.frozenUntil = 0;
    input.disabled = false;
    $('#chatForm').classList.remove('frozen');
    if (S.state) render();
  }
}

/* ---------------- teams ---------------- */
const teamOf = (st, p) => (st.teams || []).find((t) => t.index === p.team);
function teamColumns(st, myTeam, isHost) {
  if (!st.teamsCount) return '';
  return `<div class="team-cols">${st.teams.map((t) => {
    const members = st.players.filter((p) => p.team === t.index);
    return `<div class="team-col" style="--team:${esc(t.color)}">
      <div class="team-name">${t.emoji} ${esc(t.name)}</div>
      <ul>${members.map((p) => `<li>${esc(p.name)}${p.id === S.pid ? ' <em>(you)</em>' : ''}</li>`).join('') || '<li class="empty">Nobody yet</li>'}</ul>
      ${myTeam === t.index ? '<span class="team-here">Your team</span>' : `<button class="btn small" data-team="${t.index}">Join</button>`}
    </div>`;
  }).join('')}</div>
  ${isHost ? '<p><button class="btn small ghost" data-act="shuffle">🔀 Shuffle teams</button></p>' : ''}`;
}

function inviteLink() {
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname);
  return `${local ? S.state.lanUrl : location.origin}/?room=${S.state.room}`;
}
async function copyInvite() {
  const link = inviteLink();
  try { await navigator.clipboard.writeText(link); toast('Invite link copied!'); } catch { prompt('Copy this invite link:', link); }
}
$('#inviteBtn').onclick = copyInvite;

function renderOverlay(st, isDrawer) {
  const ov = $('#overlay');
  const isHost = st.host === S.pid;
  const myTeam = st.players.find((p) => p.id === S.pid)?.team;
  const key = [st.phase, st.host, isHost, st.players.length, st.drawer, st.round, (st.choices || []).map((c) => c.word).join(), st.word,
    st.teamsCount, st.players.map((p) => p.id + ':' + p.team).join(), (st.teams || []).map((t) => t.score).join()].join('|');
  if (key === S.overlayKey) return;
  S.overlayKey = key;

  if (st.phase === 'drawing') { ov.classList.add('hidden'); return; }
  ov.classList.remove('hidden');
  let html = '';

  if (st.phase === 'lobby') {
    const enough = st.players.length >= 2;
    const opt = (vals, cur, fmt) => vals.map((v) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${fmt(v)}</option>`).join('');
    html = `
      <div class="panel">
        <h2>Room <span class="code">${esc(st.room)}</span></h2>
        <p>Invite your teammates with this link:</p>
        <div class="invite"><input readonly value="${esc(inviteLink())}"><button class="btn gold" data-act="copy">Copy</button></div>
        ${isHost ? `
          <div class="settings">
            <label>Rounds<select id="setRounds">${opt([1, 2, 3, 4, 5, 6], S.settings.rounds, (v) => v)}</select></label>
            <label>Draw time<select id="setTime">${opt([45, 60, 80, 100, 120, 150], S.settings.drawTime, (v) => v + ' seconds')}</select></label>
            <label>Teams<select id="setTeams">${opt([0, 2, 3, 4], st.teamsCount, (v) => (v ? `${v} teams` : 'Everyone for themselves'))}</select></label>
          </div>
          ${teamColumns(st, myTeam, isHost)}
          <button class="btn primary" data-act="start" ${enough ? '' : 'disabled'}>Start game</button>
          <p style="margin-top:12px">${enough ? `${st.players.length} players ready` : 'Waiting for at least one more player…'}</p>`
        : `${teamColumns(st, myTeam, isHost)}<p>Waiting for ${esc(playerName(st.host))} to start the game…</p>`}
      </div>`;
  } else if (st.phase === 'choosing') {
    html = isDrawer
      ? `<div class="panel"><h2>Your turn to draw!</h2><p>Pick a word. Harder words score more for you and the guessers.</p>
           <div class="choices">${st.choices.map((c) => `
             <button class="btn choice lvl-${esc(c.level)}" data-word="${esc(c.word)}">
               <span class="choice-word">${esc(c.word)}</span>
               <span class="lvl">${levelLabel(c.level, c.mult)}</span>
             </button>`).join('')}</div>
           <label class="blind-pick" for="blindPick"><input type="checkbox" id="blindPick">
             <span>🙈 <b>Draw blind.</b> Your canvas is hidden while you draw. You get ×3 drawer points, but lose 100 if nobody gets it.</span></label></div>`
      : `<div class="panel"><h2>${esc(playerName(st.drawer))} is choosing a word…</h2><p>Get your guessing fingers ready. 🪄</p></div>`;
  } else if (st.phase === 'turn_end') {
    const rows = [...st.players].sort((a, b) => b.turnPoints - a.turnPoints)
      .map((p) => `<li><span>${esc(p.name)}${p.guessed ? streakBadge(p.streak) : ''}</span><span class="${p.turnPoints ? 'plus' : 'zero'}">+${p.turnPoints}</span></li>`).join('');
    html = `<div class="panel"><p>${esc(st.reason)}</p><h2>The word was <span class="big-word">${esc(st.word || '…')}</span></h2>
            ${st.level ? `<p><span class="lvl lvl-${esc(st.level)}">${levelLabel(st.level, st.mult)}</span></p>` : ''}
            <ul class="results">${rows}</ul></div>`;
  } else if (st.phase === 'game_over') {
    const ranked = [...st.players].sort((a, b) => b.score - a.score);
    const medal = ['🥇', '🥈', '🥉'];
    const podiumOrder = [1, 0, 2].filter((i) => ranked[i]);
    html = `
      <div class="panel">
        <h2>Game over!</h2>
        ${st.teams?.length ? `<div class="team-results">${[...st.teams].sort((a, b) => b.score - a.score).map((t, i) => `
          <div class="team-result ${i === 0 ? 'win' : ''}" style="--team:${esc(t.color)}">${i === 0 ? '🏆 ' : ''}${t.emoji} ${esc(t.name)} <b>${t.score}</b></div>`).join('')}</div>` : ''}
        <div class="podium">${podiumOrder.map((i) => `<div class="p${i + 1}"><span>${medal[i]}</span>${esc(ranked[i].name)}<small>${ranked[i].score} pts</small></div>`).join('')}</div>
        ${st.gallery?.length ? `<p><button class="btn primary" data-act="gallery">🖼️ See the gallery &amp; vote</button></p>` : ''}
        ${isHost ? `<button class="btn gold" data-act="start" ${st.players.length >= 2 ? '' : 'disabled'}>Play again</button>`
        : `<p>Waiting for ${esc(playerName(st.host))} to start another game…</p>`}
      </div>`;
  }
  ov.innerHTML = html;
}

$('#overlay').addEventListener('change', (e) => {
  if (e.target.id === 'setRounds') S.settings.rounds = +e.target.value;
  if (e.target.id === 'setTime') S.settings.drawTime = +e.target.value;
  if (e.target.id === 'setTeams') api('teams', { count: +e.target.value }).catch((err) => toast(err.message));
});
$('#overlay').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  try {
    if (b.dataset.act === 'copy') return copyInvite();
    if (b.dataset.act === 'gallery') return openGallery();
    if (b.dataset.act === 'shuffle') return await api('teams', { count: S.state.teamsCount });
    if (b.dataset.team) return await api('jointeam', { team: +b.dataset.team });
    if (b.dataset.act === 'start') { b.disabled = true; await api('start', S.settings); }
    if (b.dataset.word) {
      const blind = !!$('#blindPick')?.checked;
      document.querySelectorAll('[data-word]').forEach((x) => (x.disabled = true));
      await api('choose', { word: b.dataset.word, blind });
    }
  } catch (err) { toast(err.message); b.disabled = false; }
});

$('#players').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-kick]');
  if (!b) return;
  if (!confirm(`Remove ${b.dataset.name} from the game?`)) return;
  try { await api('kick', { target: b.dataset.kick }); } catch (err) { toast(err.message); }
});

/* ---------------- chat ---------------- */
function addChat(m) {
  const log = $('#chatLog');
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  const div = document.createElement('div');
  div.className = 'msg ' + m.kind;
  if (m.name) {
    const b = document.createElement('b');
    b.textContent = m.name + ': ';
    if (m.color && m.kind === 'msg') b.style.color = m.color;
    div.append(b);
  }
  div.append(document.createTextNode(m.text));
  log.append(div);
  chatSound(m);
  while (log.children.length > 200) log.firstChild.remove();
  if (nearBottom) log.scrollTop = log.scrollHeight;
}
$('#chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#chatInput');
  const text = input.value.trim();
  input.value = '';
  if (text) api('chat', { text }).catch((err) => toast(err.message));
});

/* ---------------- timer ---------------- */
setInterval(() => {
  const st = S.state;
  const secs = S.endsAt ? Math.max(0, Math.ceil((S.endsAt - performance.now()) / 1000)) : null;
  $('#timerText').textContent = secs ?? '–';
  $('#timer').classList.toggle('urgent', st?.phase === 'drawing' && secs !== null && secs <= 10);
  // Tick each of the last 5 seconds of a drawing turn.
  if (st?.phase === 'drawing' && secs !== null && secs >= 1 && secs <= 5 && secs !== lastTick) Sfx.play('tick');
  lastTick = secs;
  if (S.frozenUntil) updateFrozen();
}, 200);
let lastTick = null;
