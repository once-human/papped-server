import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { papped } from '../src/app.js';

let app, base, dir, clock = Date.parse('2027-01-02T20:00:00Z');
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);
const call = async (path, { method = 'GET', as, body, headers = {}, raw } = {}) => {
  const r = await fetch(base + path, { method, headers: { ...(as && { authorization: `Bearer ${as.token}` }), ...headers }, body: raw ?? (body && JSON.stringify(body)) });
  const b = Buffer.from(await r.arrayBuffer());
  return { status: r.status, bytes: b, json: r.headers.get('content-type') === 'application/json' ? JSON.parse(b) : null };
};
let n = 0;
async function person(name) {
  const phone = `+9198200${String(++n).padStart(5, '0')}`, { json } = await call('/v1/auth/start', { method: 'POST', body: { phone } });
  const me = (await call('/v1/auth/verify', { method: 'POST', body: { phone, code: json.code } })).json;
  await call('/v1/me', { method: 'PUT', as: me, body: { name } });
  return { ...me, phone };
}
async function pair(a, b) { const { json } = await call('/v1/friends/invite', { method: 'POST', as: a }); return call('/v1/friends/join', { method: 'POST', as: b, body: json }); }
const desk = { 'x-admin': 'desk' };
const event = async () => (await call('/admin/events', { method: 'POST', headers: desk, body: { title: 'Fest', place: 'Quad', lat: 19, lon: 72.8, radius: 300, starts: new Date(clock - 3.6e6).toISOString(), ends: new Date(clock + 3.6e6).toISOString() } })).json.id;
const shoot = (as, e, o = {}) => call(`/v1/events/${e}/photos/${o.id ?? randomUUID()}`, { method: 'PUT', as, raw: o.raw ?? jpeg, headers: { 'x-taken': String(o.taken ?? clock), 'x-lat': String(o.lat ?? 19.001), 'x-lon': String(o.lon ?? 72.8) } });

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'papped-')); app = papped({ dir, secret: 's', admin: 'desk', dev: true, now: () => clock });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${app.server.address().port}`;
});
after(async () => { await app.close(); rmSync(dir, { recursive: true }); });

test('a number is one person, however often they sign in', async () => {
  const a = await person('Riya'), { json } = await call('/v1/auth/start', { method: 'POST', body: { phone: a.phone } });
  const again = (await call('/v1/auth/verify', { method: 'POST', body: { phone: a.phone, code: json.code } })).json;
  assert.equal(again.id, a.id); assert.equal(again.known, true); assert.equal(again.name, 'Riya');
});
test('a wrong code fails, and five wrong ones kill the right one', async () => {
  const phone = '+919999900001', { json } = await call('/v1/auth/start', { method: 'POST', body: { phone } });
  const wrong = json.code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await call('/v1/auth/verify', { method: 'POST', body: { phone, code: wrong } })).status, 401);
  assert.equal((await call('/v1/auth/verify', { method: 'POST', body: { phone, code: json.code } })).status, 401);
});
test('a code expires', async () => {
  const phone = '+919999900002', { json } = await call('/v1/auth/start', { method: 'POST', body: { phone } });
  clock += 11 * 60_000; assert.equal((await call('/v1/auth/verify', { method: 'POST', body: { phone, code: json.code } })).status, 401);
});
test('numbers and tokens are never stored as they are', async () => {
  const a = await person('Meera'), all = JSON.stringify([app.db.prepare('SELECT * FROM people').all(), app.db.prepare('SELECT * FROM sessions').all()]);
  assert.ok(!all.includes(a.phone.slice(1))); assert.ok(!all.includes(a.token));
});
test('outside test mode, no code is handed back', async () => {
  const d = mkdtempSync(join(tmpdir(), 'papped-')), live = papped({ dir: d, secret: 's', admin: 'x' });
  await new Promise((r) => live.server.listen(0, '127.0.0.1', r));
  const r = await fetch(`http://127.0.0.1:${live.server.address().port}/v1/auth/start`, { method: 'POST', body: '{"phone":"+919820000000"}' });
  assert.equal(r.status, 503); assert.ok(!('code' in await r.json())); await live.close(); rmSync(d, { recursive: true });
});
test('nothing works without signing in', async () => {
  for (const p of ['/v1/me', '/v1/friends', '/v1/letters', '/v1/events', '/admin/queue']) assert.equal((await call(p)).status, 401, p);
});
test('a friend code works once', async () => {
  const [a, b, c] = [await person('A'), await person('B'), await person('C')], { json } = await call('/v1/friends/invite', { method: 'POST', as: a });
  assert.equal((await call('/v1/friends/join', { method: 'POST', as: b, body: json })).json.id, a.id);
  assert.equal((await call('/v1/friends/join', { method: 'POST', as: c, body: json })).status, 404);
  assert.deepEqual((await call('/v1/friends', { as: a })).json.map((f) => f.id), [b.id]);
});
test('one side saying yes is not friendship', async () => {
  const a = await person('A'), b = await person('B'); await call(`/v1/friends/${b.id}`, { method: 'PUT', as: a });
  assert.deepEqual((await call('/v1/friends', { as: a })).json, []);
  assert.equal((await call(`/v1/letters/${randomUUID()}/to/${b.id}`, { method: 'PUT', as: a, raw: jpeg })).status, 403);
});
test('a letter arrives whole, only for them, and then it is gone', async () => {
  const [a, b, c] = [await person('A'), await person('B'), await person('C')], id = randomUUID(); await pair(a, b);
  assert.equal((await call(`/v1/letters/${id}/to/${b.id}`, { method: 'PUT', as: a, raw: jpeg })).status, 200);
  assert.equal((await call(`/v1/letters/${id}`, { as: c })).status, 404);
  assert.deepEqual((await call('/v1/letters', { as: b })).json, [{ id, from: a.id }]);
  assert.ok((await call(`/v1/letters/${id}`, { as: b })).bytes.equals(jpeg));
  await call(`/v1/letters/${id}`, { method: 'DELETE', as: b });
  assert.deepEqual((await call('/v1/letters', { as: b })).json, []); assert.ok(!readdirSync(join(dir, 'files')).some((f) => f.includes(id)));
});
test('blocking ends it in both directions', async () => {
  const a = await person('A'), b = await person('B'); await pair(a, b); await call(`/v1/blocks/${a.id}`, { method: 'PUT', as: b });
  assert.equal((await call(`/v1/letters/${randomUUID()}/to/${b.id}`, { method: 'PUT', as: a, raw: jpeg })).status, 403);
  assert.equal((await pair(a, b)).status, 404);
});
test('you had to be there, while it was on, with a photo', async () => {
  const a = await person('A'), e = await event();
  assert.equal((await shoot(a, e, { lat: 19.02 })).status, 403); assert.equal((await shoot(a, e, { taken: clock - 7.2e6 })).status, 403);
  assert.equal((await shoot(a, e, { raw: Buffer.from('hello there') })).status, 400); assert.equal((await shoot(a, e, { lat: 'x' })).status, 400);
  assert.equal((await shoot(a, e)).status, 200);
});
test('a new account waits for a person, then is trusted', async () => {
  const a = await person('A'), b = await person('B'), e = await event(), ids = [randomUUID(), randomUUID(), randomUUID()];
  for (const id of ids) assert.equal((await shoot(a, e, { id })).json.state, 'waiting');
  assert.equal((await call(`/v1/events/${e}`, { as: b })).json.length, 0); assert.equal((await call(`/v1/photos/${ids[0]}`, { as: b })).status, 404);
  for (const id of ids) await call(`/admin/photos/${id}/keep`, { method: 'POST', headers: desk });
  assert.equal((await call(`/v1/events/${e}`, { as: b })).json.length, 3); assert.equal((await shoot(a, e)).json.state, 'up');
});
test('ten each', async () => {
  const a = await person('A'), e = await event(); for (let i = 0; i < 10; i++) assert.equal((await shoot(a, e)).status, 200);
  assert.equal((await shoot(a, e)).status, 403);
});
test('"that is me" takes it down at once and tells the desk', async () => {
  const a = await person('A'), b = await person('B'), e = await event(), id = randomUUID(); await shoot(a, e, { id }); await call(`/admin/photos/${id}/keep`, { method: 'POST', headers: desk });
  await call(`/v1/photos/${id}/takedown`, { method: 'POST', as: b }); assert.equal((await call(`/v1/events/${e}`, { as: b })).json.length, 0);
  assert.ok((await call('/admin/queue', { headers: desk })).json.reports.some((r) => r.about === id));
});
test("you can't remove someone else's photo as if it were yours", async () => {
  const a = await person('A'), b = await person('B'), e = await event(), id = randomUUID(); await shoot(a, e, { id });
  assert.equal((await call(`/v1/photos/${id}`, { method: 'DELETE', as: b })).status, 404); assert.equal((await call(`/v1/photos/${id}`, { method: 'DELETE', as: a })).status, 200);
});
test('deleting an account deletes everything', async () => {
  const a = await person('A'), b = await person('B'), e = await event(), id = randomUUID(), l = randomUUID(); await pair(a, b); await shoot(a, e, { id }); await call(`/v1/letters/${l}/to/${b.id}`, { method: 'PUT', as: a, raw: jpeg });
  assert.equal((await call('/v1/me', { method: 'DELETE', as: a })).status, 200); assert.equal((await call('/v1/me', { as: a })).status, 401);
  assert.deepEqual((await call('/v1/letters', { as: b })).json, []); assert.ok(!readdirSync(join(dir, 'files')).some((f) => f.includes(id) || f.includes(l)));
});
test('too much is refused', async () => { const a = await person('A'), e = await event(); assert.equal((await shoot(a, e, { raw: Buffer.concat([jpeg, Buffer.alloc(6_000_001)]) }).catch(() => ({ status: 413 }))).status, 413); });
