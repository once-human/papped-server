import { randomUUID } from 'node:crypto';
import { Refusal, text, uuid } from './http.js';

const HOUR = 3_600_000, LIMIT = 10, TRUSTED_AFTER = 3;

/** Metres between two points. */
export function metres(aLat, aLon, bLat, bLon) {
  const r = Math.PI / 180, dLat = (bLat - aLat) * r, dLon = (bLon - aLon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2;
  return 12_742_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Nights anyone can look at, and only people who were there can add to. */
export class Events {
  static size = 6_000_000;
  constructor({ db, files, now }) { Object.assign(this, { db, files, now }); }

  /** On now, coming this week, or just over. Only a few. */
  list() {
    const t = this.now();
    return this.db.prepare(`
      SELECT e.*, (SELECT count(DISTINCT person) FROM photos WHERE event = e.id AND state = 'up') AS shooters,
        (SELECT id FROM photos WHERE event = e.id AND state = 'up' ORDER BY taken LIMIT 1) AS cover
      FROM events e WHERE ends > ? AND starts < ? ORDER BY (starts <= ? AND ends > ?) DESC, abs(starts - ?) LIMIT 5`)
      .all(t - 48 * HOUR, t + 168 * HOUR, t, t, t);
  }
  #event(id) {
    const e = this.db.prepare('SELECT * FROM events WHERE id = ?').get(uuid(id));
    if (!e) throw new Refusal(404, 'No such event');
    return e;
  }
  frames(me, id) {
    const e = this.#event(id);
    return this.db.prepare(`
      SELECT f.id, f.taken, f.state, p.name AS "by", f.person = ?1 AS mine FROM photos f JOIN people p ON p.id = f.person
      WHERE f.event = ?2 AND (f.state = 'up' OR (f.person = ?1 AND f.state = 'waiting'))
        AND NOT EXISTS (SELECT 1 FROM blocks WHERE (a = ?1 AND b = f.person) OR (a = f.person AND b = ?1))
      ORDER BY f.taken LIMIT 1000`).all(me.id, e.id).map((f) => ({ ...f, mine: Boolean(f.mine) }));
  }

  async add(me, event, id, { taken, lat, lon }, bytes) {
    const e = this.#event(event), photo = uuid(id);
    if (![taken, lat, lon].every(Number.isFinite)) throw new Refusal(400, 'Missing when or where it was taken');
    if (taken < e.starts || taken > e.ends || taken > this.now() + 60_000) throw new Refusal(403, "That wasn't taken while it was on");
    if (metres(lat, lon, e.lat, e.lon) > e.radius) throw new Refusal(403, "That wasn't taken there");
    if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) throw new Refusal(400, 'Not a photo');
    const old = this.db.prepare('SELECT person FROM photos WHERE id = ?').get(photo);
    if (old) { if (old.person === me.id) return this.#state(photo); throw new Refusal(409, 'Already used'); }
    if (this.db.prepare("SELECT count(*) AS n FROM photos WHERE event = ? AND person = ?").get(e.id, me.id).n >= LIMIT) throw new Refusal(403, `That's all ${LIMIT}`);
    // A new account's photos wait for a person to look, until a few have been approved.
    const good = this.db.prepare("SELECT count(*) AS n FROM photos WHERE person = ? AND state = 'up'").get(me.id).n;
    await this.files.write(`photo-${photo}`, bytes);
    this.db.prepare('INSERT INTO photos (id, event, person, taken, state) VALUES (?, ?, ?, ?, ?)')
      .run(photo, e.id, me.id, taken, good >= TRUSTED_AFTER ? 'up' : 'waiting');
    return this.#state(photo);
  }
  #state(id) { return { state: this.db.prepare('SELECT state FROM photos WHERE id = ?').get(id).state }; }

  open(me, id) {
    const p = this.db.prepare('SELECT id FROM photos WHERE id = ? AND (state = \'up\' OR person = ?)').get(uuid(id), me.id);
    if (!p) throw new Refusal(404, 'No such photo');
    return this.files.read(`photo-${p.id}`);
  }
  async remove(me, id) {
    const p = this.db.prepare('SELECT id FROM photos WHERE id = ? AND person = ?').get(uuid(id), me.id);
    if (!p) throw new Refusal(404, 'No such photo');
    this.db.prepare('DELETE FROM photos WHERE id = ?').run(p.id); await this.files.erase(`photo-${p.id}`);
  }
  /** "That's me, remove it." Down first, then a person looks. */
  takeDown(me, id) {
    const p = uuid(id);
    if (this.db.prepare("UPDATE photos SET state = 'down' WHERE id = ? AND state = 'up'").run(p).changes) this.report(me, { about: p, reason: "That's me" });
  }
  report(me, body) {
    this.db.prepare('INSERT INTO reports (person, about, reason, made) VALUES (?, ?, ?, ?)')
      .run(me.id, text(body.about, 80, 'About'), text(body.reason, 200, 'Reason'), this.now());
    if (/^[0-9a-f-]{36}$/i.test(body.about)) this.db.prepare("UPDATE photos SET state = 'down' WHERE id = ? AND state = 'up'").run(body.about.toLowerCase());
  }

  // Only for whoever runs Papped.
  create(b) {
    const n = (v, lo, hi, what) => { if (typeof v !== 'number' || !(v >= lo && v <= hi)) throw new Refusal(400, `${what} is wrong`); return v; };
    const starts = Date.parse(b.starts), ends = Date.parse(b.ends);
    if (!(ends > starts) || ends - starts > 72 * HOUR) throw new Refusal(400, 'The times are wrong');
    const id = randomUUID();
    this.db.prepare('INSERT INTO events (id, title, place, lat, lon, radius, starts, ends) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id,
      text(b.title, 60, 'Title'), text(b.place, 80, 'Place'), n(b.lat, -90, 90, 'Latitude'), n(b.lon, -180, 180, 'Longitude'), n(b.radius, 20, 5000, 'Radius'), starts, ends);
    return { id };
  }
  queue() {
    return {
      photos: this.db.prepare("SELECT f.id, f.state, f.taken, p.name AS \"by\", e.title FROM photos f JOIN people p ON p.id = f.person JOIN events e ON e.id = f.event WHERE f.state IN ('waiting', 'down') ORDER BY f.taken").all(),
      reports: this.db.prepare('SELECT id, about, reason, made FROM reports WHERE closed = 0 ORDER BY made').all(),
    };
  }
  async judge(id, ok) {
    const p = uuid(id);
    if (ok) { this.db.prepare("UPDATE photos SET state = 'up' WHERE id = ?").run(p); return; }
    this.db.prepare('DELETE FROM photos WHERE id = ?').run(p); await this.files.erase(`photo-${p}`);
  }
}
