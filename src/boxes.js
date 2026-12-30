import { randomUUID } from 'node:crypto';
import { Refusal, uuid } from './http.js';
import { base64, sha } from './keys.js';

const DAY = 86_400_000;

/** Sealed parcels waiting for the one person who can open them. */
export class Boxes {
  static biggest = 12_200_000; // The app's own limit, plus its wrapping.
  static perDoor = 200;        // One friend can't fill a box for everybody else.
  static perBox = 300_000_000;
  static keep = 30 * DAY;
  static idle = 365 * DAY;
  #waiting = new Map();

  constructor({ db, files, now, room }) {
    Object.assign(this, { db, files, now, room });
    this.used = db.prepare('SELECT coalesce(sum(size), 0) AS n FROM parcels').get().n;
  }

  /** Opens a box, or changes who can leave things in it. An older request never undoes a newer one. */
  open(me, body) {
    if (!Array.isArray(body.doors) || body.doors.length > 2000) throw new Refusal(400, 'Bad doors');
    const doors = body.doors.map((d) => base64(d, 32, 'door'));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const old = this.db.prepare('SELECT stamp FROM boxes WHERE id = ?').get(me.id);
      if (old && old.stamp >= me.time) throw new Refusal(409, 'Something newer got here first');
      this.db.prepare('INSERT INTO boxes (id, stamp, seen) VALUES (?1, ?2, ?3) ON CONFLICT (id) DO UPDATE SET stamp = ?2, seen = ?3').run(me.id, me.time, this.now());
      this.db.prepare('DELETE FROM doors WHERE box = ?').run(me.id);
      const add = this.db.prepare('INSERT OR IGNORE INTO doors (box, door) VALUES (?, ?)');
      for (const d of doors) add.run(me.id, d);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  /** Checked before the photo is read. A wrong door and a missing box get the same answer, so nobody can test who's here. */
  knock(box, key) {
    const door = sha(base64(key, 32, 'door'));
    if (!this.db.prepare('SELECT 1 FROM doors WHERE box = ? AND door = ?').get(box, door)) throw new Refusal(403, 'That door is shut');
    return door;
  }
  async leave(box, id, door, bytes) {
    const letter = uuid(id);
    const there = () => this.db.prepare('SELECT 1 FROM parcels WHERE box = ? AND letter = ?').get(box, letter);
    if (there()) return;
    if (!bytes.length) throw new Refusal(400, 'Empty');
    if (this.used + bytes.length > this.room) throw new Refusal(507, 'No room left');
    this.used += bytes.length; // Claimed before the slow part, so many at once can't all squeeze in.
    const file = randomUUID();
    try {
      await this.files.write(file, bytes);
      const full = this.db.prepare('SELECT coalesce(sum(size), 0) AS size, coalesce(sum(door = ?2), 0) AS mine FROM parcels WHERE box = ?1').get(box, door);
      if (full.size + bytes.length > Boxes.perBox || full.mine >= Boxes.perDoor) throw new Refusal(507, 'Their box is full');
      if (!this.db.prepare('SELECT 1 FROM doors WHERE box = ? AND door = ?').get(box, door)) throw new Refusal(403, 'That door is shut');
      const put = this.db.prepare('INSERT OR IGNORE INTO parcels (box, letter, file, door, size, left) VALUES (?, ?, ?, ?, ?, ?)')
        .run(box, letter, file, door, bytes.length, this.now());
      if (!put.changes) { this.used -= bytes.length; await this.files.erase(file); return; }
    } catch (e) { this.used -= bytes.length; await this.files.erase(file); throw e; }
    for (const wake of [...(this.#waiting.get(box) ?? [])]) wake();
  }

  #list(me) { return this.db.prepare('SELECT letter, size FROM parcels WHERE box = ? ORDER BY left, letter LIMIT 100').all(me.id); }
  /** What's waiting. With `wait`, holds the line until something arrives, so photos land the moment they're sent. */
  async look(me, seconds, gone) {
    this.db.prepare('UPDATE boxes SET seen = ? WHERE id = ?').run(this.now(), me.id);
    const now = this.#list(me);
    if (now.length || !(seconds > 0) || gone.aborted) return now;
    const all = this.#waiting.get(me.id) ?? new Set(); this.#waiting.set(me.id, all);
    if (all.size >= 4) throw new Refusal(429, 'Too many phones waiting');
    await new Promise((done) => {
      const end = () => { clearTimeout(t); all.delete(end); gone.removeEventListener('abort', end); if (!all.size) this.#waiting.delete(me.id); done(); };
      const t = setTimeout(end, Math.min(seconds, 50) * 1000);
      all.add(end); gone.addEventListener('abort', end);
    });
    return gone.aborted ? [] : this.#list(me);
  }
  #mine(me, id) {
    const p = this.db.prepare('SELECT letter, file, size FROM parcels WHERE box = ? AND letter = ?').get(me.id, uuid(id));
    if (!p) throw new Refusal(404, 'Nothing by that id');
    return p;
  }
  take(me, id) { return this.files.read(this.#mine(me, id).file); }
  /** Collected. The parcel goes, and the signed receipt waits for whoever sent it. */
  async done(me, id, body) {
    const p = this.#mine(me, id), sig = body.receipt === undefined ? null : base64(body.receipt, 64, 'receipt');
    if (sig) this.db.prepare('INSERT OR IGNORE INTO receipts (letter, sig, made) VALUES (?, ?, ?)').run(p.letter, sig, this.now());
    await this.#drop([{ ...p, box: me.id }]);
  }
  /** The sender asks by letter, and only the sender and receiver know its id. Unsigned, so we aren't told who sent it. */
  receipts(body) {
    if (!Array.isArray(body.letters) || body.letters.length > 200) throw new Refusal(400, 'Bad letters');
    const get = this.db.prepare('SELECT letter, sig FROM receipts WHERE letter = ?');
    return body.letters.map((l) => get.get(uuid(l))).filter(Boolean).map((r) => ({ letter: r.letter, sig: Buffer.from(r.sig).toString('base64') }));
  }
  async #drop(list) {
    const cut = this.db.prepare('DELETE FROM parcels WHERE box = ? AND letter = ?');
    for (const p of list) if (cut.run(p.box, p.letter).changes) { this.used -= p.size; await this.files.erase(p.file); }
  }
  /** Leaves nothing behind. */
  async close(me) {
    await this.#drop(this.db.prepare('SELECT box, letter, file, size FROM parcels WHERE box = ?').all(me.id));
    // Anything that slipped in while the files were going.
    const late = this.db.prepare('SELECT box, letter, file, size FROM parcels WHERE box = ?').all(me.id);
    this.db.prepare('DELETE FROM doors WHERE box = ?').run(me.id); await this.#drop(late);
    this.db.prepare('DELETE FROM boxes WHERE id = ?').run(me.id);
  }
  /** Old parcels and receipts, boxes nobody has opened in a year, and files left by a crash. */
  async sweep() {
    const old = this.now() - Boxes.keep;
    await this.#drop(this.db.prepare('SELECT box, letter, file, size FROM parcels WHERE left < ?').all(old));
    this.db.prepare('DELETE FROM receipts WHERE made < ?').run(old - Boxes.keep);
    for (const b of this.db.prepare('SELECT id FROM boxes WHERE seen < ?').all(this.now() - Boxes.idle)) await this.close(b);
    const known = new Set(this.db.prepare('SELECT file FROM parcels').all().map((p) => p.file));
    await this.files.strays(known);
  }
}
