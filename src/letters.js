import { Refusal, uuid } from './http.js';

/** Photos, issues and replies on their way to a friend. The server never looks inside, and forgets them once collected. */
export class Letters {
  static size = 30_000_000;
  constructor({ db, files, friends, now }) { Object.assign(this, { db, files, friends, now }); }

  async post(me, id, to, bytes) {
    const letter = uuid(id), them = uuid(to);
    if (!this.friends.are(me.id, them) || this.friends.blocked(me.id, them)) throw new Refusal(403, "You aren't friends");
    const old = this.db.prepare('SELECT sender FROM letters WHERE id = ?').get(letter);
    if (old) { if (old.sender === me.id) return; throw new Refusal(409, 'Already used'); }
    if (this.db.prepare('SELECT count(*) AS n FROM letters WHERE receiver = ? AND sender = ?').get(them, me.id).n >= 100) throw new Refusal(429, 'Their letterbox is full');
    if (!bytes.length) throw new Refusal(400, 'Empty');
    await this.files.write(`letter-${letter}`, bytes);
    this.db.prepare('INSERT INTO letters (id, sender, receiver, sent) VALUES (?, ?, ?, ?)').run(letter, me.id, them, this.now());
  }
  waiting(me) {
    return this.db.prepare('SELECT id, sender AS "from" FROM letters WHERE receiver = ? ORDER BY sent LIMIT 50').all(me.id)
      .filter((l) => !this.friends.blocked(me.id, l.from));
  }
  #mine(me, id) {
    const l = this.db.prepare('SELECT id FROM letters WHERE id = ? AND receiver = ?').get(uuid(id), me.id);
    if (!l) throw new Refusal(404, 'No such letter');
    return l.id;
  }
  open(me, id) { return this.files.read(`letter-${this.#mine(me, id)}`); }
  async collected(me, id) {
    const l = this.#mine(me, id);
    this.db.prepare('DELETE FROM letters WHERE id = ?').run(l); await this.files.erase(`letter-${l}`);
  }
}
