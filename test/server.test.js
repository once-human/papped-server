import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createCipheriv, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { papped } from '../src/app.js';
import { Boxes } from '../src/boxes.js';
import { People } from '../src/people.js';
import { sha } from '../src/keys.js';

let app, base, dir, clock = Date.parse('2027-01-02T20:00:00Z');
const start = async (o = {}) => {
  app = papped({ dir, secret: 's', number: '+911234567890', hook: 'hook', open: true, now: () => clock, ...o });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${app.server.address().port}`;
};
before(async () => { dir = mkdtempSync(join(tmpdir(), 'papped-')); await start(); });
after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

function person() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const card = Buffer.concat([publicKey.export({ format: 'der', type: 'spki' }).subarray(-32), randomBytes(32)]);
  return { key: privateKey, card, id: sha(card).subarray(0, 16).toString('hex') };
}
const call = async (path, { method = 'GET', headers = {}, body, signal } = {}) => {
  const r = await fetch(base + path, { method, headers, body, signal });
  const b = Buffer.from(await r.arrayBuffer());
  return { status: r.status, bytes: b, json: r.headers.get('content-type') === 'application/json' ? JSON.parse(b) : null };
};
const signed = (as, method, path, value, { time = ++clock, card = as.card, path: other = path } = {}) => {
  const body = value === undefined || Buffer.isBuffer(value) ? value : JSON.stringify(value);
  const said = `papped-req-1|${method}|${other}|${time}|${sha(body ?? '').toString('hex')}`;
  return call(path, { method, body, headers: { 'x-card': card.toString('base64'), 'x-time': String(time), 'x-sig': sign(null, Buffer.from(said), as.key).toString('base64') } });
};
let last = 0;
const text = (from, words, key = 'hook') => call('/hooks/sms', { method: 'POST', headers: { 'x-hook-key': key }, body: JSON.stringify({ from, text: words }) });
/** Signs up the way the app does: ask for a code, text it, done. */
const join_ = async (p, phone = `+9198${String(++last).padStart(8, '0')}`) => {
  const s = await signed(p, 'POST', '/v1/start'); assert.equal(s.status, 200, s.json?.error);
  assert.deepEqual((await text(phone, s.json.text)).json, { ok: true }); p.phone = phone; return p;
};
const member = (name) => join_(person()).then(async (p) => { if (name) assert.equal((await signed(p, 'PUT', '/v1/me', { name, username: name })).status, 200); return p; });
const open = async (p, ...doors) => { if (!p.phone) await join_(p); return put(p, ...doors); };
const put = (p, ...doors) => signed(p, 'PUT', '/v1/box', { doors: doors.map((d) => sha(d).toString('base64')) });
const leave = (to, door, bytes, letter = randomUUID()) =>
  call(`/v1/box/${to.id}/${letter}`, { method: 'POST', body: bytes, headers: { 'x-door': door.toString('base64') } }).then((r) => ({ ...r, letter }));
const files = () => readdirSync(join(dir, 'files'));
const desk = (...x) => execFileSync(process.execPath, ['src/desk.js', ...x], { env: { ...process.env, PAPPED_DATA: dir }, encoding: 'utf8' });
/** Locks and stores a photo the way the app does. */
const lend = async (p, photo) => {
  const id = randomBytes(32).toString('hex'), key = randomBytes(32), nonce = randomBytes(12), c = createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  c.setAAD(Buffer.from(id)); const sealed = Buffer.concat([nonce, c.update(photo), c.final(), c.getAuthTag()]);
  assert.equal((await signed(p, 'PUT', `/v1/blob/${id}`, sealed)).status, 200); return { id, key: key.toString('base64'), sealed };
};
/** Reports a photo with proof, and gives back the answer with the report's number. */
const report = async (by, about, b, reason, more = {}) => {
  const r = await signed(by, 'POST', '/v1/reports', { about: about.id, reason, blob: b.id, key: b.key, ...more });
  return { ...r, number: String(app.db.prepare('SELECT max(id) AS n FROM reports').get().n) };
};
const up = async (b) => (await call(`/v1/blob/${b.id}`)).status;

test('a friend leaves a parcel, it arrives whole, and the receipt comes back', async () => {
  const k = person(), door = randomBytes(32), bytes = randomBytes(700_000);
  assert.equal((await open(k, door)).status, 200);
  const { status, letter } = await leave(k, door, bytes); assert.equal(status, 200);
  assert.deepEqual((await signed(k, 'GET', '/v1/box')).json, [{ letter, size: 700_000 }]);
  assert.ok((await signed(k, 'GET', `/v1/box/${letter}`)).bytes.equals(bytes));
  const receipt = randomBytes(64).toString('base64');
  assert.equal((await signed(k, 'DELETE', `/v1/box/${letter}`, { receipt })).status, 200);
  assert.deepEqual((await call('/v1/receipts', { method: 'POST', body: JSON.stringify({ letters: [letter, randomUUID()] }) })).json, [{ letter, sig: receipt }]);
  assert.deepEqual((await signed(k, 'GET', '/v1/box')).json, []); assert.deepEqual(files(), []);
});
test("being in a chat is passed along, kept nowhere, and closed to strangers", async () => {
  const k = person(), door = randomBytes(32); await open(k, door);
  const say = (d, body = 'here') => call(`/v1/here/${k.id}`, { method: 'POST', body, headers: { 'x-door': d.toString('base64') } });
  assert.equal((await say(randomBytes(32))).status, 403);
  assert.equal((await say(door)).status, 200); assert.deepEqual((await signed(k, 'GET', '/v1/here?wait=0')).json, [], 'nobody was listening');
  const wait = signed(k, 'GET', '/v1/here?wait=5'); await new Promise((r) => setTimeout(r, 60));
  assert.equal((await say(door, 'typing')).status, 200); assert.deepEqual((await wait).json, [Buffer.from('typing').toString('base64')]);
  assert.equal((await say(door, 'x'.repeat(5000))).status, 413);
  assert.deepEqual(files(), []);
});
test('strangers, old friends and unknown boxes all get the same shut door', async () => {
  const k = person(), door = randomBytes(32), no = async (to, d) => { const r = await leave(to, d, 'x'); return [r.status, r.json.error]; };
  await open(k, door); const a = await no(k, randomBytes(32)), b = await no(person(), door);
  assert.deepEqual(a, [403, 'That door is shut']); assert.deepEqual(a, b);
  await open(k); assert.deepEqual(await no(k, door), a);
  assert.equal((await call(`/v1/box/${k.id}/${randomUUID()}`, { method: 'POST', body: 'x' })).status, 400);
});
test("nobody else can look in, take from, empty or close a box", async () => {
  const k = person(), m = person(), door = randomBytes(32); await open(k, door); await open(m);
  const { letter } = await leave(k, door, 'sealed');
  for (const [method, path] of [['GET', '/v1/box'], ['GET', `/v1/box/${letter}`], ['DELETE', `/v1/box/${letter}`], ['PUT', '/v1/box'], ['PUT', '/v1/me'], ['DELETE', '/v1/me'], ['GET', '/v1/vault'], ['POST', '/v1/start']]) {
    assert.equal((await signed(m, method, path, method === 'GET' ? undefined : { doors: [] }, { card: k.card })).status, 401, `${method} with a stolen card`);
    assert.equal((await call(path, { method })).status, 400, `${method} unsigned`);
  }
  assert.equal((await signed(m, 'GET', `/v1/box/${letter}`)).status, 404); assert.equal((await signed(m, 'DELETE', `/v1/box/${letter}`, {})).status, 404);
  assert.equal((await signed(k, 'GET', '/v1/box')).json.length, 1);
  // The other half of the card is part of the id too.
  const half = Buffer.concat([m.card.subarray(0, 32), k.card.subarray(32)]);
  assert.deepEqual((await signed(m, 'GET', '/v1/box', undefined, { card: half })).json, []);
});
test('a signature only works for the request it was made for, and only for a few minutes', async () => {
  const k = person(); await open(k);
  assert.equal((await signed(k, 'GET', '/v1/box', undefined, { path: '/v1/box?wait=1' })).status, 401);
  assert.equal((await signed(k, 'GET', '/v1/box', undefined, { time: clock - 301_000 })).status, 425);
  assert.equal((await signed(k, 'GET', '/v1/box', undefined, { time: clock + 301_000 })).status, 425);
  const same = clock + 5; assert.equal((await signed(k, 'PUT', '/v1/box', { doors: [] }, { time: same })).status, 200);
  assert.equal((await signed(k, 'PUT', '/v1/box', { doors: [sha('old').toString('base64')] }, { time: same })).status, 409); clock = same;
});
test('waiting on the line gets the photo as soon as it lands', async () => {
  const k = person(), door = randomBytes(32); await open(k, door);
  const t = Date.now(), line = signed(k, 'GET', '/v1/box?wait=20'); await new Promise((r) => setTimeout(r, 150));
  const { letter } = await leave(k, door, 'now'); assert.equal((await line).json[0].letter, letter); assert.ok(Date.now() - t < 2000);
  await signed(k, 'DELETE', `/v1/box/${letter}`, {});
  const s = Date.now(); assert.deepEqual((await signed(k, 'GET', '/v1/box?wait=1')).json, []); assert.ok(Date.now() - s >= 950);
});
test('the same letter twice is kept once, and the first one wins', async () => {
  const k = person(), door = randomBytes(32), id = randomUUID(); await open(k, door);
  const all = await Promise.all(Array.from({ length: 8 }, () => leave(k, door, 'first', id))); assert.ok(all.every((r) => r.status === 200));
  assert.equal((await leave(k, door, 'second', id)).status, 200);
  assert.equal((await signed(k, 'GET', '/v1/box')).json.length, 1); assert.equal(String((await signed(k, 'GET', `/v1/box/${id}`)).bytes), 'first');
  await signed(k, 'DELETE', '/v1/me'); assert.equal(files().length, app.db.prepare('SELECT count(*) AS n FROM parcels').get().n);
});
test('limits: size, one friend, one box, the whole disk', async () => {
  const k = person(), a = randomBytes(32), b = randomBytes(32); await open(k, a, b);
  const big = await leave(k, a, Buffer.alloc(Boxes.biggest + 1)).catch(() => ({ status: 413 })); assert.equal(big.status, 413);
  assert.equal((await leave(k, a, '')).status, 400);
  const keep = Boxes.perDoor; Boxes.perDoor = 3;
  for (let i = 0; i < 3; i++) assert.equal((await leave(k, a, 'x')).status, 200);
  assert.equal((await leave(k, a, 'x')).status, 507); assert.equal((await leave(k, b, 'x')).status, 200); Boxes.perDoor = keep;
  const was = app.disk.room, used = app.disk.used; app.disk.room = used + 10;
  const r = await Promise.all(Array.from({ length: 6 }, () => leave(k, b, '12345'))); assert.equal(r.filter((x) => x.status === 200).length, 2);
  app.disk.room = was; await signed(k, 'DELETE', '/v1/me'); assert.equal(app.disk.used, app.db.prepare('SELECT coalesce(sum(size),0) AS n FROM parcels').get().n);
});
test('closing a box leaves nothing', async () => {
  const k = person(), door = randomBytes(32); await open(k, door); await leave(k, door, 'gone');
  assert.equal((await signed(k, 'DELETE', '/v1/me')).status, 200); assert.equal((await leave(k, door, 'x')).status, 403);
  for (const t of ['boxes WHERE id', 'doors WHERE box', 'parcels WHERE box', 'people WHERE id']) assert.equal(app.db.prepare(`SELECT count(*) AS n FROM ${t} = ?`).get(k.id).n, 0);
});
test('nonsense is turned away without breaking anything', async () => {
  const k = person(); await open(k);
  for (const p of ['/', '/v1', '/v1/box/../../etc/passwd', '/v1/box/%00', `/v1/box/${'a'.repeat(5000)}`, '/v1/people']) assert.ok([400, 404].includes((await call(p)).status), p);
  for (const v of [null, [], 'x', { doors: 'x' }, { doors: [1] }, { doors: ['AAAA'] }, { doors: Array(2001).fill('A') }]) assert.equal((await signed(k, 'PUT', '/v1/box', v)).status, 400);
  assert.equal((await call('/v1/receipts', { method: 'POST', body: '{"letters":["x"]}' })).status, 400);
  assert.equal((await call('/v1/receipts', { method: 'POST', body: '{' })).status, 400);
  assert.equal((await call('/health')).json.ok, true);
});
test('it survives a restart, forgets after a month, and cleans up after a crash', async () => {
  const k = person(), door = randomBytes(32); await open(k, door); const { letter } = await leave(k, door, 'still here');
  await app.close(); await start(); assert.equal(String((await signed(k, 'GET', `/v1/box/${letter}`)).bytes), 'still here');
  const stray = join(dir, 'files', 'stray.part'); writeFileSync(stray, 'x'); utimesSync(stray, 1, 1);
  clock += Boxes.keep + 1000; await app.boxes.sweep(); await app.people.sweep(); assert.deepEqual((await signed(k, 'GET', '/v1/box')).json, []); assert.deepEqual(files(), []);
});
test('the database never holds a door that works', async () => {
  const k = person(), door = randomBytes(32); await open(k, door); await leave(k, door, 'x');
  app.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); assert.equal(readFileSync(join(dir, 'boxes.db')).includes(door), false);
});

test('a number belongs to whoever texts from it, once', async () => {
  const k = person(), m = person(), s = (await signed(k, 'POST', '/v1/start')).json;
  assert.match(s.text, /Don't send this/); assert.equal((await signed(k, 'GET', '/v1/me')).json.phone, false);
  assert.equal((await text('+919800000001', s.text, 'wrong')).status, 401); assert.equal((await text('+919800000001', s.text, '')).status, 401);
  for (const [f, w] of [['PAPPED', s.text], ['+919800000001', 'Papped 22222222 signs me in'], ['', ''], [null, null]]) assert.deepEqual((await text(f, w)).json, { ok: false });
  assert.deepEqual((await text('+91 98000-00001', s.text)).json, { ok: true }); assert.deepEqual((await text('+919800000009', s.text)).json, { ok: false });
  assert.equal((await signed(k, 'GET', '/v1/me')).json.phone, true);
  await signed(k, 'PUT', '/v1/me', { name: 'K', username: 'kabir.one' });
  // The same number on another phone pauses the old account. Nobody can use it, and its name is held.
  await join_(m, '+919800000001'); const was = (await signed(k, 'GET', '/v1/me')).json; assert.equal(was.phone, false); assert.equal(was.lost, true);
  assert.equal((await signed(k, 'PUT', '/v1/box', { doors: [] })).status, 403); assert.equal((await signed(m, 'PUT', '/v1/me', { username: 'kabir.one' })).status, 409);
  // If it was a trick, one text from the real phone takes it back, and the other one is out.
  await join_(k, '+919800000001'); assert.equal((await signed(k, 'GET', '/v1/me')).json.username, 'kabir.one'); assert.equal((await signed(m, 'GET', '/v1/me')).json.phone, false);
  // If it wasn't, the old one is gone after a week.
  await join_(m, '+919800000001'); clock += 7 * 86400_000 + 1000; await app.people.sweep(); assert.deepEqual((await signed(k, 'GET', '/v1/me')).json, { phone: false });
  assert.equal((await signed(m, 'PUT', '/v1/me', { name: 'K', username: 'kabir.one' })).status, 200);
  const late = (await signed(person(), 'POST', '/v1/start')).json; clock += 601_000; assert.deepEqual((await text('+919800000002', late.text)).json, { ok: false });
  app.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); assert.equal(readFileSync(join(dir, 'boxes.db')).includes('9800000001'), false);
});
test('a form from the text company works too', async () => {
  const k = person(), s = (await signed(k, 'POST', '/v1/start')).json;
  const r = await call('/hooks/sms?key=hook', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ From: '+919811111111', Body: s.text }).toString() });
  assert.deepEqual(r.json, { ok: true });
});
test('without a proven number you can do nothing', async () => {
  const k = person(), z = 'a'.repeat(64); await signed(k, 'POST', '/v1/start');
  for (const [m, p, b] of [['PUT', '/v1/box', { doors: [] }], ['GET', '/v1/people/someone'], ['PUT', `/v1/blob/${z}`, Buffer.from('x')], ['PUT', '/v1/vault', Buffer.from('x')], ['PUT', '/v1/me', { name: 'x' }], ['PUT', `/v1/asks/${'a'.repeat(32)}`], ['POST', '/v1/reports', {}]])
    assert.equal((await signed(k, m, p, b)).status, 403, p);
});
test('usernames: one each, no pretending to be us', async () => {
  const a = await member('aisha'), b = await member();
  for (const u of ['Aisha', '@AISHA', 'papped', 'support']) assert.equal((await signed(b, 'PUT', '/v1/me', { username: u })).status, 409, u);
  for (const u of ['ab', '.abc', 'abc.', 'a..b', 'a b', 'ai\u0455ha', '<b>', 'x'.repeat(21), '']) assert.equal((await signed(b, 'PUT', '/v1/me', { username: u })).status, 400, u);
  assert.deepEqual((await signed(b, 'GET', '/v1/free/aisha')).json, { free: false }); assert.deepEqual((await signed(b, 'GET', '/v1/free/riya_2')).json, { free: true });
  const f = (await signed(b, 'GET', '/v1/people/aisha')).json; assert.equal(f.id, a.id); assert.equal(f.card, a.card.toString('base64'));
  assert.deepEqual(Object.keys(f).sort(), ['card', 'id', 'name', 'papped', 'portrait', 'username']);
  // Strangers see a picture only for as long as you say so.
  assert.equal(f.portrait, false); assert.equal((await signed(a, 'PUT', '/v1/me/portrait', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]))).status, 200);
  assert.equal((await signed(b, 'GET', '/v1/people/aisha')).json.portrait, true); assert.equal((await signed(b, 'GET', `/v1/face/${a.id}`)).status, 200);
  for (let i = 0; i < 2; i++) assert.equal((await signed(a, 'DELETE', '/v1/me/portrait')).status, 200);
  assert.equal((await signed(b, 'GET', '/v1/people/aisha')).json.portrait, false); assert.equal((await signed(b, 'GET', `/v1/face/${a.id}`)).status, 404);
  assert.equal((await signed(b, 'GET', '/v1/people/nobody')).status, 404); assert.equal((await signed(b, 'GET', '/v1/people/%ZZ')).status, 400);
  const two = await Promise.all([a, b].map((p) => signed(p, 'PUT', '/v1/me', { username: 'same.name' }))); assert.deepEqual(two.map((r) => r.status).sort(), [200, 409]);
});
test('a wrong username says what is wrong with it', async () => {
  const a = await member(), say = async (u) => (await signed(a, 'PUT', '/v1/me', { username: u })).json.error;
  for (const u of ['ab', 'x'.repeat(21), 'a b', 'ai\u0455ha', '']) assert.equal(await say(u), 'Use 3 to 20 letters, numbers, dots or underscores.', u);
  for (const u of ['.abc', '_abc', 'abc.', 'a..b']) assert.equal(await say(u), "Start with a letter or number. No double dots, and don't end with one.", u);
  for (const u of ['abc_', 'a.b', 'a__b', '9ab', 'y'.repeat(20)]) assert.equal((await signed(a, 'GET', `/v1/free/${u}`)).status, 200, u);
});
test('someone you block finds nobody, and nothing tells them why', async () => {
  const a = await member('blocker'), b = await member('blocked'), c = await member('bystander'), block = (m, p = b) => signed(a, m, `/v1/blocks/${p.id}`); await open(a);
  await signed(a, 'PUT', '/v1/me/portrait', Buffer.from([0xff, 0xd8, 1])); const same = (x, y) => assert.deepEqual([x.status, x.json], [y.status, y.json]);
  await signed(b, 'PUT', `/v1/asks/${a.id}`); await signed(a, 'PUT', `/v1/asks/${b.id}`); const fine = await signed(c, 'PUT', `/v1/asks/${a.id}`);
  for (let i = 0; i < 2; i++) assert.equal((await block('PUT')).status, 200);
  const left = (await signed(a, 'GET', '/v1/asks')).json.map((p) => p.id); assert.deepEqual(left, [c.id]); assert.deepEqual((await signed(b, 'GET', '/v1/asks')).json, []);
  same(await signed(b, 'GET', '/v1/people/blocker'), await signed(b, 'GET', '/v1/people/nobody')); same(await signed(b, 'GET', `/v1/face/${a.id}`), await signed(b, 'GET', `/v1/face/${c.id}`));
  same(await signed(b, 'PUT', `/v1/asks/${a.id}`), fine); assert.equal((await signed(a, 'GET', '/v1/asks')).json.length, 1);
  assert.equal((await signed(c, 'GET', '/v1/people/blocker')).status, 200); assert.equal((await signed(c, 'GET', `/v1/face/${a.id}`)).status, 200);
  // Leaving and coming back with the same key doesn't undo it.
  await signed(b, 'DELETE', '/v1/me'); await join_(b, b.phone); assert.equal((await signed(b, 'GET', '/v1/people/blocker')).status, 404);
  assert.equal((await block('DELETE')).status, 200); assert.equal((await signed(b, 'GET', '/v1/people/blocker')).status, 200); assert.equal((await signed(b, 'GET', `/v1/face/${a.id}`)).status, 200);
  assert.equal((await block('PUT', a)).status, 400); same(await block('PUT', person()), await block('PUT')); assert.equal((await signed(person(), 'PUT', `/v1/blocks/${a.id}`)).status, 403);
  await signed(a, 'DELETE', '/v1/me'); assert.equal(app.db.prepare('SELECT count(*) AS n FROM blocks').get().n, 0);
});
test('collected chats never fill a box, and the oldest of them make way', async () => {
  const k = person(), a = randomBytes(32), b = randomBytes(32), was = [Boxes.perBox, Boxes.perDoorSize], all = async () => (await signed(k, 'GET', '/v1/box?all=1')).json.map((p) => p.letter).sort();
  const ten = async (d) => { clock += 10; return leave(k, d, randomBytes(10)); }, got = (l) => signed(k, 'DELETE', `/v1/box/${l.letter}`, { keep: true }); await open(k, a, b);
  try {
    Boxes.perBox = 30; Boxes.perDoorSize = 20;
    const one = await ten(a), two = await ten(a); assert.equal((await ten(a)).status, 507, 'one friend, too much'); const three = await ten(b); assert.equal(three.status, 200);
    assert.equal((await ten(b)).status, 507, 'nothing collected yet, so nothing makes way'); assert.equal((await all()).length, 3);
    await got(two); await got(one); const four = await ten(a); assert.equal(four.status, 200); assert.deepEqual(await all(), [two, three, four].map((l) => l.letter).sort());
    assert.equal((await ten(a)).status, 200); assert.equal((await all()).includes(two.letter), false); assert.equal((await ten(b)).status, 507);
    assert.equal((await signed(k, 'GET', '/v1/box')).json.length, 3); assert.equal(app.db.prepare('SELECT sum(size) AS n FROM parcels WHERE box = ?').get(k.id).n, 30);
  } finally { [Boxes.perBox, Boxes.perDoorSize] = was; }
  const used = app.disk.used, n = files().length; await signed(k, 'DELETE', '/v1/me'); assert.equal(app.disk.used, used - 30); assert.equal(files().length, n - 3);
});
test('asking to be friends wakes the other phone', async () => {
  const a = await member('asker'), b = await member('asked'); await open(b);
  const line = signed(b, 'GET', '/v1/box?wait=10'), t = Date.now(); await new Promise((r) => setTimeout(r, 120));
  assert.equal((await signed(a, 'PUT', `/v1/asks/${b.id}`)).status, 200); await line; assert.ok(Date.now() - t < 2000);
  await signed(a, 'PUT', `/v1/asks/${b.id}`); const l = (await signed(b, 'GET', '/v1/asks')).json; assert.equal(l.length, 1); assert.equal(l[0].username, 'asker');
  await signed(b, 'DELETE', `/v1/asks/${a.id}`); assert.deepEqual((await signed(b, 'GET', '/v1/asks')).json, []);
  assert.equal((await signed(a, 'PUT', `/v1/asks/${a.id}`)).status, 400); assert.equal((await signed(a, 'PUT', `/v1/asks/${'0'.repeat(32)}`)).status, 404);
});
test('"Papped by" only counts real, signed, different people', async () => {
  const a = await member(), b = await member(), c = person();
  const say = (by, about = a, key = by) => ({ by: by.id, sig: sign(null, Buffer.from(`papped-by-1|${about.id}|${by.id}`), key.key).toString('base64') });
  const send = (v) => signed(a, 'POST', '/v1/papped', v);
  assert.deepEqual((await send(say(b))).json, { papped: 1 }); assert.deepEqual((await send(say(b))).json, { papped: 1 });
  assert.equal((await send(say(b, a, a))).status, 401); assert.equal((await send(say(b, b))).status, 401); assert.equal((await send(say(a))).status, 404); assert.equal((await send(say(c))).status, 404);
  assert.equal((await signed(a, 'GET', '/v1/me')).json.papped, 1);
});
test('a photo is stored once, fetched by anyone given its id, and only its owner can remove it', async () => {
  const a = await member(), b = await member(), id = randomBytes(32).toString('hex'), bytes = randomBytes(300_000), n = files().length;
  assert.equal((await signed(a, 'PUT', `/v1/blob/${id}`, bytes)).status, 200); assert.equal((await signed(a, 'PUT', `/v1/blob/${id}`, bytes)).status, 200); assert.equal(files().length, n + 1);
  assert.equal((await signed(b, 'PUT', `/v1/blob/${id}`, Buffer.from('mine now'))).status, 409); assert.ok((await call(`/v1/blob/${id}`)).bytes.equals(bytes));
  await signed(b, 'DELETE', `/v1/blob/${id}`); assert.equal((await call(`/v1/blob/${id}`)).status, 200);
  await signed(a, 'DELETE', `/v1/blob/${id}`); assert.equal((await call(`/v1/blob/${id}`)).status, 404); assert.equal(files().length, n);
});
test('the locked backup keeps the newest', async () => {
  const a = await member(), t = clock + 50; assert.equal((await signed(a, 'GET', '/v1/vault')).status, 404);
  assert.equal((await signed(a, 'PUT', '/v1/vault', Buffer.from('new'), { time: t })).status, 200); assert.equal((await signed(a, 'PUT', '/v1/vault', Buffer.from('old'), { time: t - 10 })).status, 409);
  assert.equal(String((await signed(a, 'GET', '/v1/vault')).bytes), 'new'); clock = t;
});
test('the backup before the newest is kept for a month', async () => {
  const a = await member(), n = files().length, save = (v) => signed(a, 'PUT', '/v1/vault', Buffer.from(v)), before = () => signed(a, 'GET', '/v1/vault?before=1');
  await save('one'); assert.equal((await before()).status, 404); await save('two'); assert.equal(String((await before()).bytes), 'one');
  await save('bad'); assert.equal(String((await before()).bytes), 'one', 'bad ones in a row leave the good one');
  await save('two'); clock += 25 * 3600_000; await save('three'); assert.equal(String((await before()).bytes), 'two'); assert.equal(String((await signed(a, 'GET', '/v1/vault')).bytes), 'three'); assert.equal(files().length, n + 2);
  await Promise.all(['four', 'five', 'six'].map(save)); assert.equal(files().length, n + 2, 'many at once leave nothing lying around');
  clock += People.before - 5000; await app.people.sweep(); assert.equal((await before()).status, 200);
  clock += 10_000; await app.people.sweep(); assert.equal((await before()).status, 404); assert.equal((await signed(a, 'GET', '/v1/vault')).status, 200); assert.equal(files().length, n + 1);
  await save('seven'); await signed(a, 'DELETE', '/v1/me'); assert.equal(files().length, n);
});
test('chats stay a month after they arrive, everything else goes at once', async () => {
  const k = await member(), door = randomBytes(32); await open(k, door); const { letter } = await leave(k, door, 'hi');
  await signed(k, 'DELETE', `/v1/box/${letter}`, { keep: true }); assert.deepEqual((await signed(k, 'GET', '/v1/box')).json, []);
  assert.deepEqual((await signed(k, 'GET', '/v1/box?all=1')).json, [{ letter, size: 2 }]); assert.equal(String((await signed(k, 'GET', `/v1/box/${letter}`)).bytes), 'hi');
  assert.deepEqual((await signed(k, 'GET', `/v1/box?all=1&after=${letter}`)).json, []);
  clock += Boxes.keep - 5000; await app.boxes.sweep(); assert.equal((await signed(k, 'GET', '/v1/box?all=1')).json.length, 1);
  clock += 10_000; await app.boxes.sweep(); assert.deepEqual((await signed(k, 'GET', '/v1/box?all=1')).json, []);
});
test('a reported photo reaches the desk, and a banned number stays out', async () => {
  const a = await member('victim'), m = await member('mallory'), door = randomBytes(32); await open(m, door);
  assert.equal((await signed(a, 'POST', '/v1/reports', { about: m.id, reason: 'fake', words: 'not her', photo: Buffer.from('jpeg').toString('base64') })).status, 200);
  assert.match(desk('reports'), new RegExp(`fake  about ${m.id}  \\(photo\\)`)); const out = join(dir, 'r.jpg'); desk('photo', '1', out); assert.equal(readFileSync(out, 'utf8'), 'jpeg');
  desk('ban', m.id); assert.match(desk('close', '1'), /Closed/); assert.equal((await signed(a, 'GET', '/v1/people/mallory')).status, 404); assert.equal((await leave(m, door, 'x')).status, 403);
  assert.equal((await signed(m, 'POST', '/v1/start')).status, 403); assert.equal((await signed(m, 'PUT', '/v1/box', { doors: [] })).status, 403);
  await signed(m, 'DELETE', '/v1/me'); const n = person(), s = (await signed(n, 'POST', '/v1/start')).json; assert.deepEqual((await text(m.phone, s.text)).json, { ok: false });
});
test('a proven report hides a photo at once, and the desk can put it back', async () => {
  const a = await member(), m = await member(), b = await lend(m, Buffer.from('jpeg')), t0 = (await signed(a, 'GET', '/v1/taken')).json.now, used = app.disk.used;
  const taken = async (since = t0) => { const { taken, back } = (await signed(a, 'GET', `/v1/taken?since=${since}`)).json; return { taken, back }; };
  // Anything that isn't proof is still a report, but hides nothing.
  for (const [who, blob, key, why] of [[a, b.id, b.key, 'somebody else put it there'], [m, b.id, randomBytes(32).toString('base64'), 'wrong key'], [m, b.id, 'x', 'no key'], [m, 'f'.repeat(64), b.key, 'no such photo'], [m, '../secret.key', b.key, 'nonsense']])
    assert.deepEqual((await report(a, who, { id: blob, key }, 'sexual')).json, { ok: true, hidden: false }, why);
  assert.deepEqual((await report(a, m, b, 'hate')).json, { ok: true, hidden: false }); assert.equal(await up(b), 200);
  const r = await report(a, m, b, 'consent', { kind: 'post', words: 'no\u001b[2J\nway', photo: Buffer.from('a lie').toString('base64') }); assert.deepEqual(r.json, { ok: true, hidden: true });
  assert.equal(await up(b), 404); assert.deepEqual(await taken(), { taken: [b.id], back: [] }); assert.deepEqual(await taken(clock + 1e6), { taken: [], back: [] });
  // Sending it again or deleting somebody else's doesn't bring it back.
  await signed(m, 'PUT', `/v1/blob/${b.id}`, b.sealed); assert.equal(await up(b), 404); assert.equal(app.disk.used, used);
  assert.match(desk('reports'), new RegExp(`#${r.number}  .*consent  about ${m.id}  post  \\(photo\\)  hidden\\n    no \\[2J way`)); assert.match(desk('close', r.number), /still hidden/);
  const out = join(dir, 'p.jpg'); desk('photo', r.number, out); assert.equal(readFileSync(out, 'utf8'), 'jpeg', 'the real photo, not what the reporter says it was');
  assert.equal(files().filter((f) => readFileSync(join(dir, 'files', f)).includes('a lie')).length, 0);
  // It survives a restart and the sweep, then goes back.
  await app.close(); await start(); assert.equal(app.disk.used, used); await app.people.sweep(); assert.match(desk('restore', r.number), /Back/); assert.equal(await up(b), 200);
  assert.deepEqual(await taken(0), { taken: [], back: [b.id] }); assert.match(desk('restore', r.number), /Nothing hidden/); assert.ok(!desk('reports').includes(`#${r.number} `));
  // Hidden again and removed for good.
  const s = await report(await member(), m, b, 'sexual'); assert.equal(s.json.hidden, true); assert.match(desk('remove', s.number), /Gone for good/); assert.equal(await up(b), 404);
  assert.deepEqual(await taken(0), { taken: [b.id], back: [] }); assert.match(desk('restore', s.number), /Nothing hidden/);
  for (const v of [{ reason: 'boring' }, { kind: 'poem' }, { reason: '' }]) assert.equal((await signed(a, 'POST', '/v1/reports', { about: m.id, reason: 'fake', ...v })).status, 400);
  for (const reason of ['pretend', 'threat']) assert.equal((await signed(a, 'POST', '/v1/reports', { about: m.id, reason, kind: 'account' })).status, 200);
  assert.equal((await signed(a, 'GET', '/v1/taken?since=x')).status, 400); assert.equal((await call('/v1/taken')).status, 400);
});
test('a hidden photo its owner deletes stays for the desk, then goes', async () => {
  const a = await member(), m = await member(), [x, y, z] = await Promise.all(['x', 'y', 'z'].map((v) => lend(m, Buffer.from(v)))), kept = () => app.db.prepare('SELECT count(*) AS n FROM taken WHERE file IS NOT NULL').get().n;
  const n = kept(), rx = await report(a, m, x, 'sexual'), ry = await report(a, m, y, 'sexual'), rz = await report(a, m, z, 'hate');
  assert.equal((await signed(m, 'DELETE', `/v1/blob/${x.id}`)).status, 200); assert.equal(kept(), n + 2); assert.match(desk('restore', rx.number), /stays gone/); assert.equal(await up(x), 404);
  await signed(m, 'DELETE', '/v1/me'); await app.people.sweep(); assert.equal(kept(), n + 1); desk('photo', ry.number, join(dir, 'y.jpg')); assert.equal(readFileSync(join(dir, 'y.jpg'), 'utf8'), 'y');
  desk('restore', ry.number); assert.equal(await up(y), 404); assert.equal(kept(), n);
  // Already deleted by its owner, but phones still need telling.
  desk('remove', rz.number); const { taken } = (await signed(a, 'GET', '/v1/taken')).json; for (const b of [x, y, z]) assert.ok(taken.includes(b.id));
});
test('a photo that may show a child is never opened at the desk', async () => {
  const a = await member(), c = await member(), m = await member(), b = await lend(m, Buffer.from('child')), out = join(dir, 'never.jpg');
  const first = await report(a, m, b, 'sexual'), r = await report(c, m, b, 'minor'); assert.equal(r.json.hidden, true);
  const bare = await signed(a, 'POST', '/v1/reports', { about: m.id, reason: 'minor', photo: Buffer.from('jpeg').toString('base64') }); assert.equal(bare.status, 200);
  for (const n of [r.number, first.number, String(Number(r.number) + 1)]) { assert.match(desk('photo', n, out), /police or a lawyer/); assert.throws(() => readFileSync(out)); }
  assert.equal(files().filter((f) => readFileSync(join(dir, 'files', f)).includes('child')).length, 0);
  assert.match(desk('remove', r.number), /stays open/); const open = desk('reports'); assert.ok(open.includes(`#${r.number} `)); assert.ok(!open.includes(`#${first.number} `));
  await app.people.sweep(); assert.ok(files().includes(app.db.prepare('SELECT file FROM reports WHERE id = ?').get(Number(r.number)).file)); assert.match(desk('close', r.number), /Closed/);
});
test("three wrong reports and someone's word stops hiding things", async () => {
  const a = await member(), c = await member(), m = await member(), b = await lend(m, Buffer.from('fine'));
  for (let i = 0; i < 3; i++) { const r = await report(a, m, b, 'consent'); assert.equal(r.json.hidden, true, `report ${i}`); desk('restore', r.number); }
  assert.deepEqual((await report(a, m, b, 'consent')).json, { ok: true, hidden: false }); assert.equal(await up(b), 200); assert.equal((await report(c, m, b, 'consent')).json.hidden, true);
});
test('a database from before reports had proof still opens', async () => {
  for (const [t, c] of [['people', 'wrong'], ['reports', 'kind'], ['reports', 'blob'], ['reports', 'key']]) app.db.exec(`ALTER TABLE ${t} DROP COLUMN ${c}`);
  app.db.exec('DROP TABLE blocks; DROP TABLE befores; DROP TABLE taken'); await app.close(); await start();
  const a = await member(), m = await member(), b = await lend(m, Buffer.from('jpeg')); assert.equal((await report(a, m, b, 'sexual')).json.hidden, true);
});
test('one college at a time', async () => {
  await app.close(); await start({ open: false });
  execFileSync(process.execPath, ['src/desk.js', 'college', 'FEST26', '1', 'A', 'college'], { env: { ...process.env, PAPPED_DATA: dir } });
  const a = await join_(person()), b = await join_(person()); assert.equal((await signed(a, 'GET', '/v1/me')).json.inside, false); assert.equal((await signed(a, 'PUT', '/v1/box', { doors: [] })).status, 403);
  assert.equal((await signed(a, 'PUT', '/v1/me', { place: 'WRONG' })).status, 404); assert.equal((await signed(a, 'PUT', '/v1/me', { place: 'fest26' })).json.inside, true);
  assert.equal((await signed(b, 'PUT', '/v1/me', { place: 'FEST26' })).status, 404); assert.equal((await signed(a, 'PUT', '/v1/box', { doors: [] })).status, 200);
});
test('one person asking endlessly is slowed down', async () => {
  const k = person(); let r; for (let i = 0; i < 11; i++) r = await signed(k, 'POST', '/v1/start'); assert.equal(r.status, 429);
});
