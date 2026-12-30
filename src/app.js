import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { openDb } from './db.js';
import { Accounts } from './accounts.js';
import { Friends } from './friends.js';
import { Files } from './files.js';
import { Letters } from './letters.js';
import { Events } from './events.js';
import { Limiter, Refusal, readBody, readJson } from './http.js';

const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** Everything wired together. Tests pass their own folder and clock. */
export function papped({ dir, secret, admin, sms = null, dev = false, now = Date.now }) {
  const db = openDb(dir), limiter = new Limiter(now), files = new Files(dir);
  const accounts = new Accounts({ db, secret, sms, dev, now, limiter });
  const friends = new Friends({ db, now, limiter });
  const letters = new Letters({ db, files, friends, now });
  const events = new Events({ db, files, now });

  /** Deleting an account takes its photos and unsent letters off the disk too. */
  async function leave(me) {
    const gone = [
      ...db.prepare('SELECT id FROM photos WHERE person = ?').all(me.id).map((p) => `photo-${p.id}`),
      ...db.prepare('SELECT id FROM letters WHERE sender = ?1 OR receiver = ?1').all(me.id).map((l) => `letter-${l.id}`),
    ];
    db.prepare('DELETE FROM people WHERE id = ?').run(me.id);
    await Promise.all(gone.map((f) => files.erase(f)));
  }

  // [method, path, handler]. A handler gets who is asking, the path's parts, and the request.
  const open = [
    ['GET', '/health', () => ({ ok: true })],
    ['POST', '/v1/auth/start', async (_, __, req, ip) => accounts.start(await readJson(req), ip)],
    ['POST', '/v1/auth/verify', async (_, __, req, ip) => accounts.verify(await readJson(req), ip)],
  ];
  const signedIn = [
    ['GET', '/v1/me', (me) => ({ id: me.id, name: me.name })],
    ['PUT', '/v1/me', async (me, _, req) => accounts.rename(me, await readJson(req))],
    ['DELETE', '/v1/me', (me) => leave(me)],
    ['DELETE', '/v1/session', (_, __, req) => accounts.signOut(req)],
    ['GET', '/v1/friends', (me) => friends.list(me)],
    ['POST', '/v1/friends/invite', (me) => friends.invite(me)],
    ['POST', '/v1/friends/join', async (me, _, req) => friends.join(me, await readJson(req))],
    ['PUT', '/v1/friends/:id', (me, [id]) => friends.add(me, id)],
    ['DELETE', '/v1/friends/:id', (me, [id]) => friends.remove(me, id)],
    ['PUT', '/v1/blocks/:id', (me, [id]) => friends.block(me, id)],
    ['DELETE', '/v1/blocks/:id', (me, [id]) => friends.unblock(me, id)],
    ['GET', '/v1/letters', (me) => letters.waiting(me)],
    ['PUT', '/v1/letters/:id/to/:id', async (me, [id, to], req) => letters.post(me, id, to, await readBody(req, Letters.size))],
    ['GET', '/v1/letters/:id', (me, [id]) => letters.open(me, id)],
    ['DELETE', '/v1/letters/:id', (me, [id]) => letters.collected(me, id)],
    ['GET', '/v1/events', () => events.list()],
    ['GET', '/v1/events/:id', (me, [id]) => events.frames(me, id)],
    ['PUT', '/v1/events/:id/photos/:id', async (me, [e, id], req) => {
      const h = (k) => (req.headers[k] === undefined ? NaN : Number(req.headers[k]));
      return events.add(me, e, id, { taken: h('x-taken'), lat: h('x-lat'), lon: h('x-lon') }, await readBody(req, Events.size));
    }],
    ['GET', '/v1/photos/:id', (me, [id]) => events.open(me, id)],
    ['DELETE', '/v1/photos/:id', (me, [id]) => events.remove(me, id)],
    ['POST', '/v1/photos/:id/takedown', (me, [id]) => { limiter.hit(`down:${me.id}`, 20, 86_400_000); events.takeDown(me, id); }],
    ['POST', '/v1/reports', async (me, _, req) => { limiter.hit(`report:${me.id}`, 20, 86_400_000); events.report(me, await readJson(req)); }],
  ];
  const running = [
    ['POST', '/admin/events', async (_, __, req) => events.create(await readJson(req))],
    ['GET', '/admin/queue', () => events.queue()],
    ['GET', '/admin/photos/:id', (_, [id]) => files.read(`photo-${id}`)],
    ['POST', '/admin/photos/:id/keep', (_, [id]) => events.judge(id, true)],
    ['POST', '/admin/photos/:id/drop', (_, [id]) => events.judge(id, false)],
    ['POST', '/admin/reports/:n/close', (_, [n]) => { db.prepare('UPDATE reports SET closed = 1 WHERE id = ?').run(Number(n)); }],
  ];
  const build = (list) => list.map(([m, p, f]) => [m, new RegExp(`^${p.replace(/:id/g, '([0-9a-fA-F-]{36})').replace(':n', '(\\d{1,9})')}$`), f]);
  const routes = { open: build(open), signedIn: build(signedIn), running: build(running) };
  const find = (list, req, path) => {
    for (const [m, r, f] of list) { const x = m === req.method && r.exec(path); if (x) return [f, x.slice(1)]; }
  };

  async function answer(req) {
    const path = new URL(req.url, 'http://x').pathname, ip = req.socket.remoteAddress ?? '';
    let hit = find(routes.open, req, path);
    if (hit) return hit[0](null, hit[1], req, ip);
    if ((hit = find(routes.running, req, path))) {
      limiter.hit(`admin:${ip}`, 600, 60_000);
      if (!admin || !same(req.headers['x-admin'] ?? '', admin)) throw new Refusal(401, 'Not yours');
      return hit[0](null, hit[1], req, ip);
    }
    const me = accounts.who(req);
    limiter.hit(`all:${me.id}`, 600, 60_000);
    if ((hit = find(routes.signedIn, req, path))) return hit[0](me, hit[1], req, ip);
    throw new Refusal(404, 'Nothing here');
  }

  const server = createServer(async (req, res) => {
    const headers = { 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' };
    const send = (status, type, body) => { res.writeHead(status, { ...headers, 'content-type': type }); res.end(body); };
    try {
      if (req.method === 'GET' && req.url === '/admin') {
        headers['content-security-policy'] = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src blob:";
        return send(200, 'text/html; charset=utf-8', await readFile(new URL('./admin.html', import.meta.url)));
      }
      const out = await answer(req);
      if (Buffer.isBuffer(out)) return send(200, req.url.includes('/photos/') ? 'image/jpeg' : 'application/octet-stream', out);
      send(200, 'application/json', JSON.stringify(out ?? { ok: true }));
    } catch (e) {
      const known = e instanceof Refusal;
      if (!known) console.error(req.method, req.url, e);
      if (!res.headersSent) send(known ? e.status : 500, 'application/json', JSON.stringify({ error: known ? e.message : 'Something broke on our side' }));
      if (!req.complete) req.destroy();
    }
  });
  server.requestTimeout = 120_000;
  return { server, db, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => { db.close(); r(); }); }) };
}
