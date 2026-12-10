const socket = io();
const el = (id) => document.getElementById(id);

// ---------- состояние ----------

let myId = null;
let isHost = false;
let roster = []; // [{id, nick, color, score, progress, finished}]
let cars = new Map(); // id -> {disp, realSpeed, wheel, lane, phase}
let text = '';
let textLen = 0;
let trackLenPx = 0;
let phrases = [];   // фразы гонки (единицы ввода)
let phraseIdx = 0;  // текущая фраза
let buffer = [];    // что напечатано в текущей фразе
let cursor = 0;     // позиция курсора в buffer
let completedChars = 0; // знаки завершённых фраз (+ разделители)
const PAIR_CHARS = new Set([')', ']', '}', '"', "'"]); // можно ставить «вперёд» и возвращаться внутрь
let errors = 0;
let racing = false;      // можно печатать
let raceRunning = false; // от raceStart до raceEnd
let startAt = 0;
let clockOffset = 0;
let duration = 180;
let timerInt = null;
let countdownInt = null;
let hudInt = null;
let lastSentAt = 0;
let lastSentChars = -1;

const PX = 14; // пикселей трассы за символ
const BASE_SPEED = 60; // px/с — машина едет всегда, печать ускоряет
const TYPE_BOOST = 40; // px/с разгона за каждый знак/с печати
const ACCEL = 2.2; // плавность разгона/торможения (больше = резче)
const MAX_TYPE_RATE = 12; // зн/с — потолок разгона от печати
const LANE_SCALE = [0.8, 0.95, 1.12]; // дальняя полоса меньше — эффект глубины

let frameGen = 0; // защита от двух циклов анимации при рестарте

if (!CanvasRenderingContext2D.prototype.roundRect) {
  CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r) {
    this.moveTo(x + r, y);
    this.arcTo(x + w, y, x + w, y + h, r);
    this.arcTo(x + w, y + h, x, y + h, r);
    this.arcTo(x, y + h, x, y, r);
    this.arcTo(x, y, x + w, y, r);
    this.closePath();
    return this;
  };
}

let cam = 0;
let lastFrameT = 0;
let particles = [];
const clouds = Array.from({ length: 7 }, (_, i) => ({
  x: i * 320 + Math.random() * 200,
  y: 24 + Math.random() * 80,
  s: 0.6 + Math.random() * 0.8,
}));

// ---------- экран входа ----------

function nick() {
  return el('nick').value.trim() || 'Гонщик';
}

function showJoinError(msg) {
  el('join-error').textContent = msg;
}

el('btn-create').onclick = () => {
  socket.emit('createRoom', { nick: nick() }, (res) => {
    if (!res.ok) return showJoinError(res.error);
    enterRoom(res);
  });
};

el('btn-join').onclick = () => {
  const code = el('join-code').value.trim().toUpperCase();
  if (!code) return showJoinError('Введи код комнаты.');
  socket.emit('joinRoom', { code, nick: nick() }, (res) => {
    if (!res.ok) return showJoinError(res.error);
    enterRoom(res);
  });
};

function enterRoom(res) {
  myId = res.you;
  el('screen-join').classList.add('hidden');
  el('screen-game').classList.remove('hidden');
  el('room-code').textContent = res.code;
}

// ---------- лобби ----------

socket.on('playerList', ({ players, hostId }) => {
  isHost = hostId === myId;
  mergeRoster(players);
  const ul = el('lobby-players');
  ul.innerHTML = '';
  for (const p of players) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = (p.face || '🏎️') + ' ' + p.nick + (p.id === hostId ? ' 👑' : '') + (p.id === myId ? ' (ты)' : '');
    name.style.color = p.color;
    const score = document.createElement('span');
    score.textContent = p.score + ' очк.';
    li.append(name, score);
    ul.appendChild(li);
  }
  el('btn-start').classList.toggle('hidden', !isHost);
  el('lobby-hint').classList.toggle('hidden', isHost);
  el('btn-next').classList.toggle('hidden', !isHost);
  el('results-hint').classList.toggle('hidden', isHost);
});

function mergeRoster(players) {
  for (const p of players) {
    const old = roster.find((r) => r.id === p.id);
    if (old) Object.assign(old, p);
    else roster.push({ ...p });
  }
  roster = roster.filter((r) => players.some((p) => p.id === r.id));
}

el('btn-start').onclick = () => {
  socket.emit('startRace', {}, (res) => {
    if (res && !res.ok) alert(res.error);
  });
};

el('btn-next').onclick = () => {
  socket.emit('startRace', {}, (res) => {
    if (res && !res.ok) alert(res.error);
  });
};

// ---------- старт гонки ----------

socket.on('raceStart', ({ text: t, phrases: ph, startAt: sa, serverNow, duration: d }) => {
  text = t;
  textLen = t.length;
  trackLenPx = textLen * PX + d * BASE_SPEED;
  phrases = ph || t.split(' ');
  phraseIdx = 0;
  buffer = [];
  cursor = 0;
  completedChars = 0;
  errors = 0;
  racing = false;
  raceRunning = true;
  duration = d;
  clockOffset = serverNow - Date.now();
  startAt = sa;
  cam = -120;
  particles = [];
  lastSentChars = -1;

  // машины: по одной на игрока, полосы по кругу
  cars = new Map();
  roster.forEach((p, i) => {
    cars.set(p.id, {
      disp: 0,
      realSpeed: 0,
      wheel: 0,
      lane: i % 3,
      phase: Math.random() * Math.PI * 2,
    });
    p.progress = 0;
    p.finished = false;
  });

  el('lobby').classList.add('hidden');
  el('screen-results').classList.add('hidden');
  el('race').classList.remove('hidden');
  el('errors').textContent = 'ошибок: 0';
  el('place').textContent = '';
  el('timer').textContent = fmtTime(duration);

  renderPhrase();
  renderInput();

  lastFrameT = performance.now();
  requestAnimationFrame((t) => frame(t, ++frameGen));

  // обратный отсчёт
  clearInterval(countdownInt);
  const cd = el('countdown');
  cd.classList.remove('hidden');
  countdownInt = setInterval(() => {
    const left = startAt - (Date.now() + clockOffset);
    if (left <= 0) {
      clearInterval(countdownInt);
      cd.classList.add('hidden');
      racing = true;
      startTimer();
    } else {
      cd.textContent = Math.ceil(left / 1000);
    }
  }, 100);
});

socket.on('positions', ({ players }) => {
  mergeRoster(players);
  const sorted = [...players].sort((a, b) => b.progress - a.progress);
  const meIdx = sorted.findIndex((p) => p.id === myId);
  if (meIdx >= 0) el('place').textContent = `место: ${meIdx + 1}/${sorted.length}`;
});

// ---------- строка текста (едет влево) ----------

function renderPhrase() {
  el('phrase-counter').textContent = `фраза ${Math.min(phraseIdx + 1, phrases.length)} из ${phrases.length}`;
  el('phrase-current').textContent = phrases[phraseIdx] || '🏁 финиш!';
  el('phrase-next').textContent = phrases[phraseIdx + 1] ? 'далее:  ' + phrases[phraseIdx + 1] : '';
}

function renderInput() {
  const line = el('input-line');
  const target = phrases[phraseIdx] || '';
  line.innerHTML = '';
  for (let k = 0; k <= buffer.length; k++) {
    const isCaret = k === cursor;
    if (k === buffer.length && !isCaret) break;
    let ch = ' ';
    let cls = '';
    if (k < buffer.length) {
      ch = buffer[k];
      cls = buffer[k] === target[k] ? '' : 'jump'; // парный символ «впереди цели»
    }
    const s = document.createElement('span');
    s.textContent = ch === ' ' ? ' ' : ch;
    if (cls) s.className = cls;
    if (isCaret) s.classList.add('cur');
    line.appendChild(s);
  }
}

// прогресс = завершённые фразы + символы текущей, стоящие на своих местах
function currentProgress() {
  const target = phrases[phraseIdx] || '';
  let correct = 0;
  for (let k = 0; k < buffer.length && k < target.length; k++) {
    if (buffer[k] === target[k]) correct++;
  }
  return completedChars + correct;
}

// ---------- печать ----------

document.addEventListener('keydown', (e) => {
  if (!racing) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const target = phrases[phraseIdx];
  if (target == null) return;

  if (e.key === 'ArrowLeft') {
    e.preventDefault();
    cursor = Math.max(0, cursor - 1);
    renderInput();
    return;
  }
  if (e.key === 'ArrowRight') {
    e.preventDefault();
    cursor = Math.min(buffer.length, cursor + 1);
    renderInput();
    return;
  }
  if (e.key === 'Backspace') {
    e.preventDefault();
    if (cursor > 0) {
      buffer.splice(cursor - 1, 1);
      cursor--;
    }
    renderInput();
    sendProgress();
    return;
  }
  if (e.key === 'Delete') {
    e.preventDefault();
    if (cursor < buffer.length) buffer.splice(cursor, 1);
    renderInput();
    sendProgress();
    return;
  }
  if (e.key.length !== 1) return;
  e.preventDefault();
  if (/[а-яё]/i.test(e.key)) return; // русскую раскладку игнорируем

  // принимаем символ, если он совпадает с целью на месте курсора,
  // либо это парный символ () [] {} "" '' который есть в цели дальше
  const ch = e.key;
  let accepted = ch === target[cursor];
  if (!accepted && PAIR_CHARS.has(ch) && target.indexOf(ch, cursor) > cursor) {
    accepted = true;
  }
  if (!accepted) {
    errors++;
    el('errors').textContent = 'ошибок: ' + errors;
    const box = el('input-window');
    box.classList.remove('flash');
    void box.offsetWidth; // перезапуск анимации
    box.classList.add('flash');
    return;
  }
  buffer.splice(cursor, 0, ch);
  cursor++;
  if (buffer.join('') === target) {
    completeWord();
  } else {
    renderInput();
    sendProgress();
  }
});

function completeWord() {
  completedChars += phrases[phraseIdx].length + 1;
  phraseIdx++;
  buffer = [];
  cursor = 0;
  if (phraseIdx >= phrases.length) {
    racing = false;
  }
  renderPhrase();
  renderInput();
  sendProgress();
}

function sendProgress() {
  const now = Date.now();
  const prog = currentProgress();
  if (prog === lastSentChars) return;
  if (now - lastSentAt < 250 && prog < textLen) return;
  lastSentAt = now;
  lastSentChars = prog;
  socket.emit('progress', { chars: prog });
}

// ---------- таймер и скорость ----------

function startTimer() {
  clearInterval(timerInt);
  clearInterval(hudInt);
  const endAt = startAt + duration * 1000;
  timerInt = setInterval(() => {
    const leftMs = endAt - (Date.now() + clockOffset);
    el('timer').textContent = fmtTime(Math.max(0, Math.ceil(leftMs / 1000)));
    if (leftMs <= 0) {
      clearInterval(timerInt);
      clearInterval(hudInt);
      racing = false;
      sendProgress();
    }
  }, 250);
  hudInt = setInterval(() => {
    const elapsedMin = (Date.now() + clockOffset - startAt) / 60000;
    if (elapsedMin > 0.01) el('wpm').textContent = Math.round(currentProgress() / elapsedMin) + ' зн/мин';
  }, 1000);
}

function fmtTime(sec) {
  return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
}

// ---------- анимационный цикл ----------

function frame(t, gen) {
  if (!raceRunning || gen !== frameGen) return;
  const dt = Math.min(0.05, (t - lastFrameT) / 1000 || 0.016);
  lastFrameT = t;

  const cv = el('track-canvas');
  const ctx = fitCanvas(cv);
  const W = cv.clientWidth;
  const H = cv.clientHeight;

  // физика: скорость плавно стремится к целевой (база + разгон от печати)
  const nowSrv = Date.now() + clockOffset;
  const raceEndAt = startAt + duration * 1000;
  const raceOn = nowSrv >= startAt && nowSrv < raceEndAt;
  for (const p of roster) {
    const c = cars.get(p.id);
    if (!c) continue;
    // сглаженная скорость печати игрока, зн/с
    const dProg = p.progress - (c.lastProg ?? p.progress);
    c.lastProg = p.progress;
    const instRate = dt > 0 ? dProg / dt : 0;
    c.typeRate = (c.typeRate || 0) + (instRate - (c.typeRate || 0)) * Math.min(1, dt * 2.5);
    const boost = Math.min(Math.max(c.typeRate, 0), MAX_TYPE_RATE) * TYPE_BOOST;
    const targetSpeed = raceOn ? BASE_SPEED + boost : 0;
    c.speed = (c.speed || 0) + (targetSpeed - (c.speed || 0)) * Math.min(1, dt * ACCEL);
    c.disp += c.speed * dt;
    if (c.disp >= trackLenPx) {
      c.disp = trackLenPx;
      c.speed = 0;
    }
    c.realSpeed = c.speed;
    c.wheel += c.speed * dt * 0.05;
    // выхлоп: чем быстрее, тем гуще
    const rate = Math.abs(c.realSpeed) > 40 ? 18 : 4;
    if (Math.random() < dt * rate) {
      particles.push({
        wx: c.disp - 46 * LANE_SCALE[c.lane],
        y: laneY(c.lane, H) + 2,
        r: 2.5 + Math.random() * 3,
        life: 0.55,
        vx: -(40 + Math.abs(c.realSpeed) * 0.15),
      });
    }
  }
  if (particles.length > 400) particles.splice(0, particles.length - 400);

  // камера следует за моей машиной
  const me = cars.get(myId);
  const myDisp = me ? me.disp : 0;
  const maxCam = Math.max(-120, trackLenPx - W + 280);
  const camTarget = Math.min(Math.max(myDisp - W * 0.32, -120), maxCam);
  cam += (camTarget - cam) * Math.min(1, dt * 4);

  // частицы
  for (const pt of particles) {
    pt.wx += pt.vx * dt;
    pt.life -= dt;
    pt.r += dt * 6;
  }
  particles = particles.filter((pt) => pt.life > 0);

  draw(ctx, W, H, t, dt);
  requestAnimationFrame((tt) => frame(tt, gen));
}

function fitCanvas(cv) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(cv.clientWidth * dpr);
  const h = Math.round(cv.clientHeight * dpr);
  if (cv.width !== w || cv.height !== h) {
    cv.width = w;
    cv.height = h;
  }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function roadTop(H) { return H * 0.47; }
function roadBottom(H) { return H * 0.85; }
function laneY(lane, H) {
  const top = roadTop(H);
  const h = roadBottom(H) - top;
  return top + h * [0.22, 0.52, 0.84][lane];
}

// ---------- отрисовка ----------

function draw(ctx, W, H, t, dt) {
  // небо
  const sky = ctx.createLinearGradient(0, 0, 0, roadTop(H));
  sky.addColorStop(0, '#5aa9e6');
  sky.addColorStop(1, '#a8d8f0');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, roadTop(H));

  // солнце
  ctx.fillStyle = '#fff3b0';
  ctx.beginPath();
  ctx.arc(W - 90, 60, 30, 0, Math.PI * 2);
  ctx.fill();

  // облака (параллакс + постоянный дрейф)
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  for (const cl of clouds) {
    cl.x -= dt * 8;
    let sx = (cl.x - cam * 0.15) % (W + 300);
    if (sx < -150) sx += W + 300;
    drawCloud(ctx, sx, cl.y, cl.s);
  }

  // холмы (параллакс)
  ctx.fillStyle = '#7cb36a';
  for (let i = 0; i < 4; i++) {
    let hx = (i * 450 - cam * 0.35) % (W + 500);
    if (hx < -250) hx += W + 500;
    ctx.beginPath();
    ctx.arc(hx, roadTop(H), 180, Math.PI, 0);
    ctx.fill();
  }

  // трава
  ctx.fillStyle = '#4e9b47';
  ctx.fillRect(0, roadTop(H), W, H - roadTop(H));

  // асфальт
  const rt = roadTop(H);
  const rb = roadBottom(H);
  ctx.fillStyle = '#3a3f47';
  ctx.fillRect(0, rt, W, rb - rt);

  // красно-белые поребрики (привязаны к миру — едут с трассой)
  drawKerbs(ctx, W, rt - 10, 10);
  drawKerbs(ctx, W, rb, 10);

  // разметка полос
  ctx.fillStyle = '#e8ecf4';
  const dashW = 36;
  const gap = 26;
  const period = dashW + gap;
  for (const frac of [0.37, 0.68]) {
    const y = rt + (rb - rt) * frac;
    const startK = Math.floor(cam / period);
    for (let x = startK * period - cam; x < W; x += period) {
      ctx.fillRect(x, y, dashW, 4);
    }
  }

  // старт и финиш
  drawCheckeredLine(ctx, -cam, rt, rb);
  drawCheckeredLine(ctx, trackLenPx - cam, rt, rb);

  // выхлоп
  for (const pt of particles) {
    const x = pt.wx - cam;
    if (x < -20 || x > W + 20) continue;
    ctx.globalAlpha = Math.max(0, pt.life / 0.55) * 0.5;
    ctx.fillStyle = '#cfd6e0';
    ctx.beginPath();
    ctx.arc(x, pt.y, pt.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // машины: дальние полосы рисуем первыми
  const places = placeMap();
  const ordered = [...roster].sort((a, b) => {
    const ca = cars.get(a.id);
    const cb = cars.get(b.id);
    return (ca ? ca.lane : 0) - (cb ? cb.lane : 0);
  });
  for (const p of ordered) {
    const c = cars.get(p.id);
    if (!c) continue;
    const x = c.disp - cam;
    if (x < -140 || x > W + 140) continue;
    const y = laneY(c.lane, H);
    const s = LANE_SCALE[c.lane];
    drawSpeedLines(ctx, x, y, s, c);
    drawCar(ctx, x, y, s, p.color, c, t);
    drawCarLabel(ctx, x, y, s, p, places.get(p.id), t);
  }
}

function drawCloud(ctx, x, y, s) {
  ctx.beginPath();
  ctx.arc(x, y, 18 * s, 0, Math.PI * 2);
  ctx.arc(x + 20 * s, y - 8 * s, 22 * s, 0, Math.PI * 2);
  ctx.arc(x + 44 * s, y, 18 * s, 0, Math.PI * 2);
  ctx.fill();
}

function drawKerbs(ctx, W, y, h) {
  const stripeW = 28;
  const startK = Math.floor(cam / stripeW);
  for (let x = startK * stripeW - cam, k = startK; x < W; x += stripeW, k++) {
    ctx.fillStyle = k % 2 === 0 ? '#e53935' : '#f5f5f5';
    ctx.fillRect(x, y, stripeW, h);
  }
}

function drawCheckeredLine(ctx, x, rt, rb) {
  if (x < -20 || x > ctx.canvas.clientWidth + 20) return;
  const sq = 8;
  for (let row = 0; rt + row * sq < rb; row++) {
    for (let col = 0; col < 2; col++) {
      ctx.fillStyle = (row + col) % 2 === 0 ? '#111' : '#fff';
      ctx.fillRect(x + col * sq, rt + row * sq, sq, sq);
    }
  }
}

function drawSpeedLines(ctx, x, y, s, c) {
  const v = Math.abs(c.realSpeed);
  if (v < 250) return;
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.lineWidth = 2;
  const n = Math.min(5, Math.floor(v / 150));
  for (let i = 0; i < n; i++) {
    const ly = y - 20 * s + Math.random() * 24 * s;
    const lx = x - 60 * s - Math.random() * 60;
    ctx.beginPath();
    ctx.moveTo(lx, ly);
    ctx.lineTo(lx - 26 - v * 0.05, ly);
    ctx.stroke();
  }
}

function drawCar(ctx, x, y, s, color, c, t) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  const speedRatio = Math.min(1, Math.abs(c.realSpeed) / 400);
  const bob = Math.sin(t * 0.012 + c.phase) * 0.9 + Math.sin(t * 0.07 + c.phase) * 1.8 * speedRatio;
  ctx.translate(0, bob);

  // тень
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.beginPath();
  ctx.ellipse(0, 12, 48, 7, 0, 0, Math.PI * 2);
  ctx.fill();

  // заднее антикрыло
  ctx.fillStyle = shade(color, -40);
  ctx.fillRect(-46, -30, 5, 18);
  ctx.fillRect(-54, -34, 20, 6);

  // корпус
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(-40, -20, 64, 18, 7);
  ctx.fill();
  // нос
  ctx.beginPath();
  ctx.moveTo(20, -16);
  ctx.lineTo(48, -10);
  ctx.lineTo(48, -4);
  ctx.lineTo(20, -3);
  ctx.closePath();
  ctx.fill();
  // переднее крыло
  ctx.fillStyle = shade(color, -40);
  ctx.fillRect(42, -5, 12, 5);

  // кокпит и шлем гонщика
  ctx.fillStyle = shade(color, -60);
  ctx.beginPath();
  ctx.arc(-4, -20, 9, Math.PI, 0);
  ctx.fill();
  ctx.fillStyle = '#ffd54a';
  ctx.beginPath();
  ctx.arc(-4, -22, 5.5, 0, Math.PI * 2);
  ctx.fill();

  // колёса со спицами
  drawWheel(ctx, -26, 0, 11, c.wheel);
  drawWheel(ctx, 22, 0, 11, c.wheel);

  ctx.restore();
}

function drawWheel(ctx, x, y, r, angle) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = '#14171c';
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.rotate(angle);
  ctx.strokeStyle = '#8a93a5';
  ctx.lineWidth = 2;
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.moveTo(-r + 3, 0);
    ctx.lineTo(r - 3, 0);
    ctx.stroke();
    ctx.rotate(Math.PI / 3);
  }
  ctx.fillStyle = '#c8cfdb';
  ctx.beginPath();
  ctx.arc(0, 0, 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawCarLabel(ctx, x, y, s, p, place, t) {
  const labelY = y - 46 * s;
  ctx.font = '600 13px "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  const isMe = p.id === myId;
  // плашка с местом и ником
  const label = `${place}. ${p.nick}${p.finished ? ' 🏁' : ''}`;
  const w = ctx.measureText(label).width + 16;
  ctx.fillStyle = isMe ? 'rgba(255,213,74,0.92)' : 'rgba(15,20,32,0.75)';
  ctx.beginPath();
  ctx.roundRect(x - w / 2, labelY - 14, w, 20, 6);
  ctx.fill();
  ctx.fillStyle = isMe ? '#111' : '#e8ecf4';
  ctx.fillText(label, x, labelY);
  // стрелка над своей машиной
  if (isMe) {
    const dy = Math.sin(t * 0.008) * 3;
    ctx.fillStyle = '#ffd54a';
    ctx.beginPath();
    ctx.moveTo(x, labelY - 26 + dy);
    ctx.lineTo(x - 8, labelY - 38 + dy);
    ctx.lineTo(x + 8, labelY - 38 + dy);
    ctx.closePath();
    ctx.fill();
  }
}

function placeMap() {
  const sorted = [...roster].sort((a, b) => b.progress - a.progress);
  const m = new Map();
  sorted.forEach((p, i) => m.set(p.id, i + 1));
  return m;
}

function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.min(255, Math.max(0, (n >> 16) + amt));
  const g = Math.min(255, Math.max(0, ((n >> 8) & 0xff) + amt));
  const b = Math.min(255, Math.max(0, (n & 0xff) + amt));
  return `rgb(${r},${g},${b})`;
}

// ---------- результаты ----------

socket.on('raceEnd', ({ results }) => {
  racing = false;
  raceRunning = false;
  clearInterval(timerInt);
  clearInterval(hudInt);
  clearInterval(countdownInt);
  el('countdown').classList.add('hidden');

  const tbody = el('results-table').querySelector('tbody');
  tbody.innerHTML = '';
  for (const r of results) {
    const tr = document.createElement('tr');
    if (r.id === myId) tr.className = 'me';
    const medal = r.place === 1 ? '🥇' : r.place === 2 ? '🥈' : r.place === 3 ? '🥉' : r.place;
    tr.innerHTML = `<td>${medal}</td><td>${escapeHtml(r.nick)}</td><td>${r.wpm} зн/мин</td><td>+${r.points}</td><td>${r.total}</td>`;
    tbody.appendChild(tr);
  }
  el('screen-results').classList.remove('hidden');
});

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
