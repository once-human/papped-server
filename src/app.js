import { createServer } from 'node:http';
import { openDb } from './db.js';
import { Boxes } from './boxes.js';
import { Files } from './files.js';
import { Limiter, Refusal, json, readBody } from './http.js';
import { signer } from './keys.js';

const SMALL = 200_000;

/** Everything wired together. Tests pass their own folder and clock. */
export function papped({ dir, now = Date.now, room = 5_000_000_000, proxied = false }) {
  const db = openDb(dir), limiter = new Limiter(now), files = new Files(dir), boxes = new Boxes({ db, files, now, room });

  // Behind a proxy, only the address the proxy itself added can be believed: the last one.
  const address = (req) => (proxied && String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1).trim()) || req.socket.remoteAddress || '';

  async function answer(req, gone) {
    const url = new URL(req.url, 'http://x'), path = url.pathname, ip = address(req), is = (m, p) => req.method === m && path === p;
    if (is('GET', '/health')) { db.prepare('SELECT 1').get(); return { ok: true }; }
    // Generous, because a whole college can share one address.
    limiter.hit(`all:${ip}`, 6000, 60_000);

    // Leaving something. Not signed: the door says "a friend", and that's all we need to know.
    const drop = /^\/v1\/box\/([0-9a-f]{32})\/([0-9a-fA-F-]{36})$/.exec(path);
    if (drop && req.method === 'POST') {
      const door = boxes.knock(drop[1], req.headers['x-door']);
      return boxes.leave(drop[1], drop[2], door, await readBody(req, Boxes.biggest));
    }
    if (is('POST', '/v1/receipts')) return boxes.receipts(json(await readBody(req, SMALL)));

    // Everything else is about your own box.
    const mine = /^\/v1\/box\/([0-9a-fA-F-]{36})$/.exec(path);
    if (path !== '/v1/box' && !mine) throw new Refusal(404, 'Nothing here');
    const body = await readBody(req, SMALL), me = signer(req, body, now());
    limiter.hit(`me:${me.id}`, 600, 60_000);
    if (mine && req.method === 'GET') return boxes.take(me, mine[1]);
    if (mine && req.method === 'DELETE') return boxes.done(me, mine[1], json(body));
    if (is('GET', '/v1/box')) return boxes.look(me, Number(url.searchParams.get('wait')), gone);
    if (is('PUT', '/v1/box')) { limiter.hit(`open:${ip}`, 1000, 3_600_000); return boxes.open(me, json(body)); }
    if (is('DELETE', '/v1/box')) return boxes.close(me);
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
      const known = e instanceof Refusal;
      // The path holds ids, so only the kind of error is written down.
      if (!known && !gone.signal.aborted) console.error(req.method, e?.code ?? '', e?.stack ?? e);
      if (!res.headersSent && !res.destroyed) {
        if (!req.complete) res.setHeader('connection', 'close');
        send(known ? e.status : 500, 'application/json', JSON.stringify({ error: known ? e.message : 'Something broke on our side' }));
      }
    }
  });
  server.requestTimeout = 180_000;
  const sweep = () => boxes.sweep().catch((e) => console.error('sweep', e));
  sweep(); const timer = setInterval(sweep, 3_600_000); timer.unref();
  return { server, db, boxes, close: () => new Promise((r) => { clearInterval(timer); server.close(() => { db.close(); r(); }); server.closeAllConnections(); }) };
}
