// Smoke-тест: два игрока, две гонки, проверка очков и накопления.
// Запуск: сначала сервер с короткой гонкой:
//   PORT=3100 RACE_SECONDS=2 node server.js
// затем: node test/smoke.js
const { io } = require('socket.io-client');

const URL = process.env.SMOKE_URL || 'http://localhost:3100';

function connect(name) {
  const socket = io(URL, { transports: ['websocket'] });
  socket.name = name;
  return socket;
}

function emitAck(socket, event, data) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${event}: таймаут ack`)), 5000);
    socket.emit(event, data, (res) => {
      clearTimeout(t);
      resolve(res);
    });
  });
}

function waitFor(socket, event, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${socket.name}: таймаут ожидания ${event}`)), timeout);
    socket.once(event, (data) => {
      clearTimeout(t);
      resolve(data);
    });
  });
}

function assert(cond, msg) {
  if (!cond) throw new Error('ПРОВАЛ: ' + msg);
  console.log('  ok —', msg);
}

async function main() {
  const a = connect('A(хост)');
  const b = connect('B');

  await Promise.all([waitFor(a, 'connect'), waitFor(b, 'connect')]);

  // 1. создание комнаты и вход по коду
  const created = await emitAck(a, 'createRoom', { nick: 'Алиса' });
  assert(created.ok && created.code.length === 5, `комната создана, код ${created.code}`);

  const joined = await emitAck(b, 'joinRoom', { code: created.code, nick: 'Борис' });
  assert(joined.ok, 'второй игрок вошёл по коду');

  // несуществующий код отдельным сокетом
  const c = connect('C');
  await waitFor(c, 'connect');
  const ghost = await emitAck(c, 'joinRoom', { code: 'ZZZZZ', nick: 'Призрак' });
  assert(!ghost.ok, 'несуществующий код отклонён');
  c.disconnect();

  // 2. старт гонки (только хост)
  const notHost = await emitAck(b, 'startRace', {});
  assert(!notHost.ok, 'не-хост не может стартовать гонку');

  const raceA = waitFor(a, 'raceStart');
  const raceB = waitFor(b, 'raceStart');
  await emitAck(a, 'startRace', {});
  const [ra, rb] = await Promise.all([raceA, raceB]);
  assert(ra.text === rb.text, 'оба игрока получили одинаковый текст');
  assert(Array.isArray(ra.phrases) && ra.phrases.join(' ') === ra.text, `фразы соответствуют тексту (${ra.phrases.length} шт.)`);
  assert(ra.duration === 2, `длительность гонки из конфига: ${ra.duration}с`);

  // 3. прогресс: B печатает больше, чем A
  await new Promise((r) => setTimeout(r, 3200)); // ждём конца отсчёта 3-2-1
  a.emit('progress', { chars: 10 });
  b.emit('progress', { chars: 40 });

  const [endA, endB] = await Promise.all([waitFor(a, 'raceEnd'), waitFor(b, 'raceEnd')]);
  const res = endA.results;
  assert(res.length === 2, 'в результатах два игрока');
  assert(res[0].nick === 'Борис' && res[0].place === 1, `победил Борис (прогресс ${res[0].progress} зн.)`);
  assert(res[0].points === 2 && res[1].points === 1, 'очки за места: 2 и 1');
  assert(res[0].total === 2 && res[1].total === 1, 'сумма после 1-й гонки');
  assert(endB.results[0].nick === 'Борис', 'оба клиента получили одинаковые результаты');

  // 4. вторая гонка по той же ссылке — очки суммируются
  const race2 = Promise.all([waitFor(a, 'raceStart'), waitFor(b, 'raceStart')]);
  await emitAck(a, 'startRace', {});
  await race2;
  await new Promise((r) => setTimeout(r, 3200));
  a.emit('progress', { chars: 60 });
  b.emit('progress', { chars: 5 });
  const [end2] = await Promise.all([waitFor(a, 'raceEnd'), waitFor(b, 'raceEnd')]);
  const r2 = end2.results;
  assert(r2[0].nick === 'Алиса', 'во второй гонке победила Алиса');
  assert(r2[0].total === 3 && r2[1].total === 3, `очки суммируются между гонками (${r2[0].total} и ${r2[1].total})`);

  a.disconnect();
  b.disconnect();
  console.log('\nВсе проверки прошли ✅');
  process.exit(0);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
