import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { papped } from '../src/app.js';
import { Boxes } from '../src/boxes.js';
import { sha } from '../src/keys.js';

let app, base, dir, clock = Date.parse('2027-01-02T20:00:00Z');
const start = async (o = {}) => {
  app = papped({ dir, now: () => clock, ...o });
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
  const body = value === undefined ? undefined : JSON.stringify(value);
  const said = `papped-req-1|${method}|${other}|${time}|${sha(body ?? '').toString('hex')}`;
  return call(path, { method, body, headers: { 'x-card': card.toString('base64'), 'x-time': String(time), 'x-sig': sign(null, Buffer.from(said), as.key).toString('base64') } });
};
const open = (p, ...doors) => signed(p, 'PUT', '/v1/box', { doors: doors.map((d) => sha(d).toString('base64')) });
const leave = (to, door, bytes, letter = randomUUID()) =>
  call(`/v1/box/${to.id}/${letter}`, { method: 'POST', body: bytes, headers: { 'x-door': door.toString('base64') } }).then((r) => ({ ...r, letter }));
const files = () => readdirSync(join(dir, 'files'));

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
  for (const [method, path] of [['GET', '/v1/box'], ['GET', `/v1/box/${letter}`], ['DELETE', `/v1/box/${letter}`], ['DELETE', '/v1/box'], ['PUT', '/v1/box']]) {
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
  await signed(k, 'DELETE', '/v1/box'); assert.deepEqual(files().length, app.db.prepare('SELECT count(*) AS n FROM parcels').get().n);
});
test('limits: size, one friend, one box, the whole disk', async () => {
  const k = person(), a = randomBytes(32), b = randomBytes(32); await open(k, a, b);
  const big = await leave(k, a, Buffer.alloc(Boxes.biggest + 1)).catch(() => ({ status: 413 })); assert.equal(big.status, 413);
  assert.equal((await leave(k, a, '')).status, 400);
  const keep = Boxes.perDoor; Boxes.perDoor = 3;
  for (let i = 0; i < 3; i++) assert.equal((await leave(k, a, 'x')).status, 200);
  assert.equal((await leave(k, a, 'x')).status, 507); assert.equal((await leave(k, b, 'x')).status, 200); Boxes.perDoor = keep;
  const was = app.boxes.room, used = app.boxes.used; app.boxes.room = used + 10;
  const r = await Promise.all(Array.from({ length: 6 }, () => leave(k, b, '12345'))); assert.equal(r.filter((x) => x.status === 200).length, 2);
  app.boxes.room = was; await signed(k, 'DELETE', '/v1/box'); assert.equal(app.boxes.used, app.db.prepare('SELECT coalesce(sum(size),0) AS n FROM parcels').get().n);
});
test('closing a box leaves nothing', async () => {
  const k = person(), door = randomBytes(32); await open(k, door); await leave(k, door, 'gone');
  assert.equal((await signed(k, 'DELETE', '/v1/box')).status, 200); assert.equal((await leave(k, door, 'x')).status, 403);
  for (const t of ['boxes WHERE id', 'doors WHERE box', 'parcels WHERE box']) assert.equal(app.db.prepare(`SELECT count(*) AS n FROM ${t} = ?`).get(k.id).n, 0);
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
  clock += Boxes.keep + 1000; await app.boxes.sweep(); assert.deepEqual((await signed(k, 'GET', '/v1/box')).json, []); assert.deepEqual(files(), []);
  clock += Boxes.idle + 1000; await app.boxes.sweep(); assert.equal(app.db.prepare('SELECT count(*) AS n FROM boxes').get().n, 0);
});
test('the database never holds a door that works', async () => {
  const k = person(), door = randomBytes(32); await open(k, door); await leave(k, door, 'x');
  app.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); assert.equal(readFileSync(join(dir, 'boxes.db')).includes(door), false);
});
