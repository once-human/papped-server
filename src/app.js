import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { openDb } from './db.js';
import { Boxes } from './boxes.js';
import { Disk, Files } from './files.js';
import { Limiter, Refusal, json, readBody } from './http.js';
import { sha, signer } from './keys.js';
import { People } from './people.js';
import { Here } from './here.js';

const SMALL = 200_000, HOUR = 3_600_000;
const same = (a, b) => timingSafeEqual(sha(String(a ?? '')), sha(String(b ?? '')));

/** Everything wired together. Tests pass their own folder and clock. */
export function papped({ dir, secret, now = Date.now, room = 5_000_000_000, proxied = false, number = '', hook = '', open = false }) {
  if (!secret) throw new Error('A secret is needed to scramble phone numbers');
  const db = openDb(dir), limiter = new Limiter(now), files = new Files(dir);
  const used = db.prepare('SELECT (SELECT coalesce(sum(size), 0) FROM parcels) + (SELECT coalesce(sum(size), 0) FROM blobs) + (SELECT coalesce(sum(size), 0) FROM taken WHERE file IS NOT NULL) AS n').get().n;
  const disk = new Disk(room, used), boxes = new Boxes({ db, files, now, disk }), here = new Here({ now });
  const people = new People({ db, files, disk, boxes, limiter, now, secret, number, open });

  // Behind a proxy, only the address the proxy itself added can be believed: the last one.
  const address = (req) => (proxied && String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1).trim()) || req.socket.remoteAddress || '';

  // About you. [method, path, handler, biggest body]. Every one of these is signed.
  const ID = '([0-9a-f]{32})', LETTER = '([0-9a-fA-F-]{36})', BLOB = '([0-9a-f]{64})';
  const signed = [
    ['POST', '/v1/start', (me, _, __, ip) => people.start(me, ip)],
    ['GET', '/v1/me', (me) => people.me(me)],
    ['PUT', '/v1/me', (me, _, b) => people.change(me, json(b))],
    ['DELETE', '/v1/me', (me) => people.leave(me)],
    ['PUT', '/v1/me/portrait', (me, _, b) => people.portrait(me, b), 700_000],
    ['DELETE', '/v1/me/portrait', (me) => people.bare(me)],
    ['GET', '/v1/free/([^/]{1,40})', (me, [u]) => people.available(me, u)],
    ['GET', '/v1/people/([^/]{1,40})', (me, [u]) => people.find(me, u)],
    ['GET', `/v1/face/${ID}`, (me, [id]) => people.face(me, id)],
    ['GET', '/v1/asks', (me) => people.asks(me)],
    ['PUT', `/v1/asks/${ID}`, (me, [id]) => people.ask(me, id)],
    ['DELETE', `/v1/asks/${ID}`, (me, [id]) => people.answered(me, id)],
    ['PUT', `/v1/blocks/${ID}`, (me, [id]) => people.block(me, id)],
    ['DELETE', `/v1/blocks/${ID}`, (me, [id]) => people.unblock(me, id)],
    ['POST', '/v1/papped', (me, _, b) => people.papped(me, json(b))],
    ['PUT', `/v1/blob/${BLOB}`, (me, [id], b) => people.put(me, id, b), Boxes.biggest],
    ['DELETE', `/v1/blob/${BLOB}`, (me, [id]) => people.cut(me, id)],
    ['GET', '/v1/taken', (me, _, __, ___, url) => people.taken(me, url.searchParams.get('since'))],
    ['PUT', '/v1/vault', (me, _, b) => people.lock(me, b), Boxes.biggest],
    ['GET', '/v1/vault', (me, _, __, ___, url) => people.vault(me, url.searchParams.has('before'))],
    ['POST', '/v1/reports', (me, _, b) => people.report(me, json(b)), 6_000_000],
    ['PUT', '/v1/box', (me, _, b) => { people.member(me); return boxes.open(me, json(b)); }],
    ['GET', '/v1/box', (me, _, __, ___, url, gone) => (url.searchParams.has('all') ? boxes.all(me, url.searchParams.get('after')) : boxes.look(me, Number(url.searchParams.get('wait')), gone))],
    ['GET', '/v1/here', (me, _, __, ___, url, gone) => here.look(me, Number(url.searchParams.get('wait')), gone)],
    ['GET', `/v1/box/${LETTER}`, (me, [id]) => boxes.take(me, id)],
    ['DELETE', `/v1/box/${LETTER}`, (me, [id], b) => boxes.done(me, id, json(b))],
  ].map(([m, p, f, most = SMALL]) => [m, new RegExp(`^${p}$`), f, most]);

  async function answer(req, gone) {
    const url = new URL(req.url, 'http://x'), path = url.pathname, ip = address(req), is = (m, p) => req.method === m && path === p;
    if (is('GET', '/health')) { db.prepare('SELECT 1').get(); return { ok: true }; }
    // Generous, because a whole college can share one address.
    limiter.hit(`all:${ip}`, 6000, 60_000);

    // The company that receives our texts passes them on here.
    if (is('POST', '/hooks/sms')) {
      if (!hook || !same(req.headers['x-hook-key'] ?? url.searchParams.get('key'), hook)) throw new Refusal(401, 'Not yours');
      const b = await readBody(req, SMALL), form = b[0] !== 0x7b ? Object.fromEntries(new URLSearchParams(b.toString())) : json(b);
      return people.texted(form.from ?? form.From ?? form.sender, form.text ?? form.Body ?? form.message);
    }
    // Leaving something. Not signed: the door says "a friend", and that's all we need to know.
    const drop = new RegExp(`^/v1/box/${ID}/${LETTER}$`).exec(path);
    if (drop && req.method === 'POST') {
      const door = boxes.knock(drop[1], req.headers['x-door']);
      return boxes.leave(drop[1], drop[2], door, await readBody(req, Boxes.biggest));
    }
    const near = new RegExp(`^/v1/here/${ID}$`).exec(path);
    if (near && req.method === 'POST') { const door = boxes.knock(near[1], req.headers['x-door']); return here.say(near[1], door, await readBody(req, 4000)); }
    if (is('POST', '/v1/receipts')) return boxes.receipts(json(await readBody(req, SMALL)));
    const blob = new RegExp(`^/v1/blob/${BLOB}$`).exec(path);
    if (blob && req.method === 'GET') return people.get(blob[1]);

    for (const [m, r, f, most] of signed) {
      const hit = m === req.method && r.exec(path); if (!hit) continue;
      const body = await readBody(req, most), me = signer(req, body, now());
      limiter.hit(`me:${me.id}`, 900, 60_000);
      return f(me, hit.slice(1).map(decodeURIComponent), body, ip, url, gone);
    }
    throw new Refusal(404, 'Nothing here');
  }

  const server = createServer(async (req, res) => {
    const gone = new AbortController(); res.on('close', () => gone.abort());
    const send = (status, type, body) => {
      res.writeHead(status, { 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'x-now': String(now()), 'content-type': type }); res.end(body);
    };
    try {
      const out = await answer(req, gone.signal);
      if (gone.signal.aborted) return;
      if (Buffer.isBuffer(out)) return send(200, 'application/octet-stream', out);
      send(200, 'application/json', JSON.stringify(out ?? { ok: true }));
    } catch (e) {
      const known = e instanceof Refusal || (e instanceof URIError && Object.assign(e, { status: 400 }));
      // The path holds ids, so only the kind of error is written down.
      if (!known && !gone.signal.aborted) console.error(req.method, e?.code ?? '', e?.stack ?? e);
      if (!res.headersSent && !res.destroyed) {
        if (!req.complete) res.setHeader('connection', 'close');
        send(known ? e.status : 500, 'application/json', JSON.stringify({ error: known ? e.message : 'Something broke on our side' }));
      }
    }
  });
  server.requestTimeout = 180_000;
  const sweep = () => boxes.sweep().then(() => people.sweep()).catch((e) => console.error('sweep', e));
  const first = sweep(), timer = setInterval(sweep, HOUR); timer.unref();
  return { server, db, boxes, people, files, disk, close: async () => { clearInterval(timer); await first; await new Promise((r) => { server.close(() => { db.close(); r(); }); server.closeAllConnections(); }); } };
}
