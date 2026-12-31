import { randomUUID } from 'node:crypto';
import { Refusal, uuid } from './http.js';
import { base64, sha } from './keys.js';

const DAY = 86_400_000;

/** Sealed parcels waiting for the one person who can open them. */
export class Boxes {
  static biggest = 12_200_000; // The app's own limit, plus its wrapping.
  static perDoor = 200;        // One friend can't fill a box for everybody else.
  static perDoorSize = 60_000_000;
  static perBox = 300_000_000;
  static keep = 30 * DAY;
  #waiting = new Map();

  constructor({ db, files, now, disk }) {
    Object.assign(this, { db, files, now, disk });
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
    this.disk.claim(bytes.length);
    const file = randomUUID();
    try {
      await this.files.write(file, bytes);
      // Only what hasn't been collected can fill a box.
      const full = this.db.prepare('SELECT coalesce(sum(size), 0) AS size, coalesce(sum(door = ?2), 0) AS mine, coalesce(sum(size * (door = ?2)), 0) AS mineSize FROM parcels WHERE box = ?1 AND taken IS NULL').get(box, door);
      if (full.size + bytes.length > Boxes.perBox || full.mine >= Boxes.perDoor || full.mineSize + bytes.length > Boxes.perDoorSize) throw new Refusal(507, 'Their box is full');
      if (!this.db.prepare('SELECT 1 FROM doors WHERE box = ? AND door = ?').get(box, door)) throw new Refusal(403, 'That door is shut');
      const put = this.db.prepare('INSERT OR IGNORE INTO parcels (box, letter, file, door, size, left) VALUES (?, ?, ?, ?, ?, ?)')
        .run(box, letter, file, door, bytes.length, this.now());
      if (!put.changes) { this.disk.free(bytes.length); await this.files.erase(file); return; }
    } catch (e) { this.disk.free(bytes.length); await this.files.erase(file); throw e; }
    this.wake(box); await this.#trim(box);
  }
  wake(box) { for (const w of [...(this.#waiting.get(box) ?? [])]) w(); }

  #list(me) { return this.db.prepare('SELECT letter, size FROM parcels WHERE box = ? AND taken IS NULL ORDER BY left, letter LIMIT 100').all(me.id); }
  /** Everything still here, collected or not. For a new phone catching up on a month of chats. */
  all(me, after) {
    return this.db.prepare('SELECT letter, size FROM parcels WHERE box = ? AND letter > ? ORDER BY letter LIMIT 500').all(me.id, after ? uuid(after) : '');
  }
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
  /** Collected, and the signed receipt waits for whoever sent it. */
  async done(me, id, body) {
    const p = this.#mine(me, id), sig = body.receipt === undefined ? null : base64(body.receipt, 64, 'receipt');
    if (sig) this.db.prepare('INSERT OR IGNORE INTO receipts (letter, sig, made) VALUES (?, ?, ?)').run(p.letter, sig, this.now());
    // Chats stay for a month, still locked, in case the phone is lost. Everything else goes now.
    if (body.keep === true) this.db.prepare('UPDATE parcels SET taken = coalesce(taken, ?) WHERE box = ? AND letter = ?').run(this.now(), me.id, p.letter);
    else await this.#drop([{ ...p, box: me.id }]);
  }
  /** The sender asks by letter, and only the sender and receiver know its id. Unsigned, so we aren't told who sent it. */
  receipts(body) {
    if (!Array.isArray(body.letters) || body.letters.length > 200) throw new Refusal(400, 'Bad letters');
    const get = this.db.prepare('SELECT letter, sig FROM receipts WHERE letter = ?');
    return body.letters.map((l) => get.get(uuid(l))).filter(Boolean).map((r) => ({ letter: r.letter, sig: Buffer.from(r.sig).toString('base64') }));
  }
  async #drop(list) {
    const cut = this.db.prepare('DELETE FROM parcels WHERE box = ? AND letter = ?');
    for (const p of list) if (cut.run(p.box, p.letter).changes) { this.disk.free(p.size); await this.files.erase(p.file); }
  }
  /** Too much in one box: the oldest chats already collected make way. */
  async #trim(box) {
    let over = this.db.prepare('SELECT coalesce(sum(size), 0) AS n FROM parcels WHERE box = ?').get(box).n - Boxes.perBox; if (over <= 0) return;
    const go = [];
    for (const p of this.db.prepare('SELECT box, letter, file, size FROM parcels WHERE box = ? AND taken IS NOT NULL ORDER BY left, letter').iterate(box)) { go.push(p); if ((over -= p.size) <= 0) break; }
    await this.#drop(go);
  }
  /** Leaves nothing behind. */
  async close(me) {
    await this.#drop(this.db.prepare('SELECT box, letter, file, size FROM parcels WHERE box = ?').all(me.id));
    // Anything that slipped in while the files were going.
    const late = this.db.prepare('SELECT box, letter, file, size FROM parcels WHERE box = ?').all(me.id);
    this.db.prepare('DELETE FROM doors WHERE box = ?').run(me.id); await this.#drop(late);
    this.db.prepare('DELETE FROM boxes WHERE id = ?').run(me.id);
  }
  /** Old parcels and receipts. */
  async sweep() {
    const old = this.now() - Boxes.keep;
    await this.#drop(this.db.prepare('SELECT box, letter, file, size FROM parcels WHERE coalesce(taken, left) < ?').all(old));
    this.db.prepare('DELETE FROM receipts WHERE made < ?').run(old - Boxes.keep);
  }
}
