const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const PORT = parseInt(process.env.PORT || '3000', 10);
const RACE_SECONDS = parseInt(process.env.RACE_SECONDS || '180', 10); // гонка = 3 минуты
const COUNTDOWN_MS = 3000;
const MAX_PLAYERS = 15;
const WORDS_IN_TEXT = 150;

const WORDS = [
  // ввод и вывод
  'print()', 'print(a)', 'print(a, b)', 'print(a + b)', 'print("Hello")',
  'input()', 's = input()', 'n = input()', 'int(input())', 'float(input())',
  'a = int(input())', 'print(f"{a}")', 'print(f"{a} {b}")',
  // арифметические операции
  'a + b', 'a - b', 'a * b', 'a / b', 'a // b', 'a % b', 'a ** 2',
  'x += 1', 'x -= 1', 'x *= 2', 'x //= 2', 'x = x + 1', 'i % 2 == 0',
  'abs(x)', 'round(x, 2)', 'max(a, b)', 'min(a, b)',
  // условный оператор
  'if a > b:', 'if x == 0:', 'if i % 2 == 0:', 'if x < 0:', 'elif x == 0:',
  'else:', 'if a > b and b > c:', 'if x == 1 or x == 2:', 'if not a:',
  '==', '!=', '<=', '>=', 'and', 'or', 'not', 'True', 'False',
  // циклы
  'for i in range(5):', 'for i in range(1, 10):', 'for i in range(0, 10, 2):',
  'for i in range(len(a)):', 'for x in a:', 'for c in s:', 'while x > 0:',
  'while True:', 'break', 'continue', 'range(10)', 'range(1, n + 1)',
  // строки
  'len(s)', 's = "python"', 's.upper()', 's.lower()', 's.strip()',
  's.split()', 's.count("a")', 's.find("a")', 's.replace("a", "b")',
  's.isdigit()', 's.isalpha()', '" ".join(a)', 'str(x)', 'int("5")',
  's + "!"', 'c in s',
  // срезы
  's[0]', 's[-1]', 's[1]', 's[1:3]', 's[:4]', 's[2:]', 's[::2]', 's[::-1]',
  'a[0]', 'a[-1]', 'a[1:]', 'a[:3]', 'a[::2]', 'a[::-1]',
  // списки
  'a = []', 'a = [1, 2, 3]', 'a.append(x)', 'a.pop()', 'a.insert(0, x)',
  'a.remove(x)', 'a.sort()', 'a.reverse()', 'sorted(a)', 'sum(a)',
  'max(a)', 'min(a)', 'len(a)', 'a.index(x)', 'a.count(x)',
  'list(range(5))', 'x in a',
  // кортежи
  't = (1, 2, 3)', 't[0]', 't[-1]', 't[1:]', 'len(t)', 'a, b = b, a',
  'tuple(a)',
  // общие функции
  'len()', 'type(x)', 'int()', 'float()', 'str()', 'list()', 'bool(x)',
];

const CAR_COLORS = [
  '#e53935', '#1e88e5', '#fdd835', '#43a047', '#8e24aa',
  '#fb8c00', '#00acc1', '#d81b60', '#7cb342', '#5e35b1',
  '#f4511e', '#3949ab', '#039be5', '#c0ca33', '#6d4c41',
];

const FACES = [
  '😀', '😎', '🤠', '🥸', '🤓', '😺', '🐶', '🦊',
  '🐼', '🐸', '🐵', '🦁', '🐨', '🐷', '🦄',
];

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

const rooms = new Map(); // code -> room

function makeCode() {
  const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from({ length: 5 }, () => abc[Math.floor(Math.random() * abc.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function makeText() {
  const bag = [...WORDS];
  for (let i = bag.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [bag[i], bag[j]] = [bag[j], bag[i]];
  }
  const picked = [];
  while (picked.length < WORDS_IN_TEXT) picked.push(...bag);
  return picked.slice(0, WORDS_IN_TEXT);
}

function shuffled(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function publicPlayers(room) {
  return [...room.players.values()].map((p) => ({
    id: p.id, nick: p.nick, color: p.color, face: p.face, score: p.score,
    progress: p.progress, finished: p.finished,
  }));
}

function emitPlayerList(room) {
  io.to(room.code).emit('playerList', { players: publicPlayers(room), hostId: room.hostId });
}

function startRace(room) {
  room.phrases = makeText();
  room.text = room.phrases.join(' ');
  room.status = 'racing';
  room.startAt = Date.now() + COUNTDOWN_MS;
  for (const p of room.players.values()) {
    p.progress = 0;
    p.finished = false;
    p.finishTime = null;
  }
  io.to(room.code).emit('raceStart', {
    text: room.text,
    phrases: room.phrases,
    startAt: room.startAt,
    serverNow: Date.now(),
    duration: RACE_SECONDS,
  });
  room.timer = setTimeout(() => endRace(room), RACE_SECONDS * 1000 + COUNTDOWN_MS);
}

function endRace(room) {
  if (room.status !== 'racing') return;
  room.status = 'results';
  clearTimeout(room.timer);
  room.timer = null;
  const standings = [...room.players.values()].sort((a, b) => {
    if (b.progress !== a.progress) return b.progress - a.progress;
    return (a.finishTime || Infinity) - (b.finishTime || Infinity);
  });
  const n = standings.length;
  const results = standings.map((p, i) => {
    const points = n - i; // 1-е место = n очков, последнее = 1
    p.score += points;
    const elapsedMs = p.finishTime ? p.finishTime - room.startAt : RACE_SECONDS * 1000;
    const minutes = Math.max(elapsedMs / 60000, 0.01);
    const wpm = Math.round(p.progress / 5 / minutes);
    return {
      id: p.id, nick: p.nick, color: p.color, place: i + 1,
      progress: p.progress, points, total: p.score, wpm,
    };
  });
  io.to(room.code).emit('raceEnd', { results });
  emitPlayerList(room);
}

function removePlayer(socket) {
  const room = socket.data.roomCode && rooms.get(socket.data.roomCode);
  if (!room) return;
  room.players.delete(socket.id);
  if (room.players.size === 0) {
    if (room.timer) clearTimeout(room.timer);
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === socket.id) {
    room.hostId = room.players.keys().next().value;
  }
  emitPlayerList(room);
  if (room.status === 'racing') {
    io.to(room.code).emit('positions', { players: publicPlayers(room) });
    if ([...room.players.values()].every((p) => p.finished)) endRace(room);
  }
}

io.on('connection', (socket) => {
  socket.on('createRoom', ({ nick }, ack) => {
    nick = String(nick || '').trim().slice(0, 16) || 'Гонщик';
    const code = makeCode();
    const room = {
      code,
      hostId: socket.id,
      status: 'lobby',
      players: new Map(),
      faces: shuffled(FACES),
      text: '',
      startAt: 0,
      timer: null,
    };
    room.players.set(socket.id, {
      id: socket.id, nick, color: CAR_COLORS[0], face: room.faces[0], score: 0,
      progress: 0, finished: false, finishTime: null,
    });
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    ack({ ok: true, code, you: socket.id });
    emitPlayerList(room);
  });

  socket.on('joinRoom', ({ code, nick }, ack) => {
    code = String(code || '').trim().toUpperCase();
    nick = String(nick || '').trim().slice(0, 16) || 'Гонщик';
    const room = rooms.get(code);
    if (!room) return ack({ ok: false, error: 'Комната не найдена. Проверь код.' });
    if (room.players.size >= MAX_PLAYERS) return ack({ ok: false, error: 'Комната заполнена (максимум 15).' });
    if (room.status === 'racing') return ack({ ok: false, error: 'Гонка уже идёт, подожди конца.' });
    const color = CAR_COLORS[room.players.size % CAR_COLORS.length];
    const face = room.faces[room.players.size % room.faces.length];
    room.players.set(socket.id, {
      id: socket.id, nick, color, face, score: 0,
      progress: 0, finished: false, finishTime: null,
    });
    socket.join(code);
    socket.data.roomCode = code;
    ack({ ok: true, code, you: socket.id });
    emitPlayerList(room);
  });

  socket.on('startRace', (_data, ack) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    if (socket.id !== room.hostId) return ack && ack({ ok: false, error: 'Стартовать может только создатель комнаты.' });
    if (room.status === 'racing') return;
    startRace(room);
    ack && ack({ ok: true });
  });

  socket.on('progress', ({ chars }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.status !== 'racing') return;
    const p = room.players.get(socket.id);
    if (!p || p.finished) return;
    chars = Math.floor(Number(chars) || 0);
    // античит: нельзя быстрее ~25 зн/с и не больше длины текста
    const elapsed = Math.max(0, Date.now() - room.startAt) / 1000;
    const cap = Math.min(room.text.length, Math.floor(elapsed * 25) + 50);
    p.progress = Math.max(p.progress, Math.min(chars, cap));
    if (p.progress >= room.text.length) {
      p.finished = true;
      p.finishTime = Date.now();
    }
    io.to(room.code).emit('positions', { players: publicPlayers(room) });
    if ([...room.players.values()].every((pl) => pl.finished)) endRace(room);
  });

  socket.on('disconnect', () => removePlayer(socket));
});

server.listen(PORT, () => {
  console.log(`Type Racer запущен: http://localhost:${PORT}`);
});
