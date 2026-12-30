/** An answer that isn't "yes". Throw it anywhere in a route. */
export class Refusal extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function readBody(req, limit) {
  const parts = []; let size = 0;
  for await (const p of req) {
    size += p.length;
    if (size > limit) throw new Refusal(413, 'Too big');
    parts.push(p);
  }
  return Buffer.concat(parts);
}

export async function readJson(req) {
  const b = await readBody(req, 16_384);
  let v;
  try { v = b.length ? JSON.parse(b) : {}; } catch { throw new Refusal(400, 'Not JSON'); }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Refusal(400, 'Not an object');
  return v;
}

export function text(v, max, what) {
  const t = typeof v === 'string' ? v.trim() : '';
  if (!t || t.length > max) throw new Refusal(400, `${what} is missing or too long`);
  return t;
}

/** Only ids shaped like ours ever reach the database or the disk. */
export function uuid(v) {
  const t = String(v ?? '').toLowerCase();
  if (!/^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(t)) throw new Refusal(400, 'Bad id');
  return t;
}

/** A count that forgets after a while. Kept in memory: a restart is a fair amnesty. */
export class Limiter {
  #seen = new Map();
  constructor(now) { this.now = now; }
  hit(key, max, ms) {
    const t = this.now();
    if (this.#seen.size > 50_000) for (const [k, v] of this.#seen) if (v.until < t) this.#seen.delete(k);
    let v = this.#seen.get(key);
    if (!v || v.until < t) this.#seen.set(key, (v = { n: 0, until: t + ms }));
    if (++v.n > max) throw new Refusal(429, 'Slow down and try again later');
  }
}
