import { randomInt } from 'node:crypto';
import { Refusal, uuid } from './http.js';

// No 0, O, 1 or I. People read these out loud.
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export class Friends {
  constructor({ db, now, limiter }) { Object.assign(this, { db, now, limiter }); }

  /** Friends means both of you said yes. */
  are(a, b) {
    return this.db.prepare('SELECT count(*) AS n FROM friends WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)').get(a, b, b, a).n === 2;
  }
  blocked(a, b) {
    return this.db.prepare('SELECT count(*) AS n FROM blocks WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)').get(a, b, b, a).n > 0;
  }
  list(me) {
    return this.db.prepare(`
      SELECT p.id, p.name FROM friends f JOIN friends g ON g.a = f.b AND g.b = f.a JOIN people p ON p.id = f.b
      WHERE f.a = ? ORDER BY p.name`).all(me.id);
  }
  add(me, id) {
    const them = uuid(id);
    if (them === me.id) throw new Refusal(400, "That's you");
    if (!this.db.prepare('SELECT 1 FROM people WHERE id = ?').get(them) || this.blocked(me.id, them)) throw new Refusal(404, 'Nobody here by that id');
    this.db.prepare('INSERT OR IGNORE INTO friends (a, b) VALUES (?, ?)').run(me.id, them);
  }
  remove(me, id) {
    const t = uuid(id);
    this.db.prepare('DELETE FROM friends WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)').run(me.id, t, t, me.id);
  }
  /** A code to read to one friend. It works once, for ten minutes. */
  invite(me) {
    this.limiter.hit(`invite:${me.id}`, 30, 3_600_000);
    const code = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    this.db.prepare('DELETE FROM invites WHERE person = ? OR until < ?').run(me.id, this.now());
    this.db.prepare('INSERT INTO invites (code, person, until) VALUES (?, ?, ?)').run(code, me.id, this.now() + 600_000);
    return { code };
  }
  join(me, body) {
    this.limiter.hit(`join:${me.id}`, 10, 600_000);
    const code = String(body.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const row = this.db.prepare(`
      SELECT p.id, p.name FROM invites i JOIN people p ON p.id = i.person WHERE i.code = ? AND i.until >= ?`).get(code, this.now());
    if (!row || row.id === me.id || this.blocked(me.id, row.id)) throw new Refusal(404, "That code isn't working. Ask for a new one.");
    this.db.prepare('DELETE FROM invites WHERE code = ?').run(code);
    const put = this.db.prepare('INSERT OR IGNORE INTO friends (a, b) VALUES (?, ?)');
    put.run(me.id, row.id); put.run(row.id, me.id);
    return row;
  }
  block(me, id) {
    const them = uuid(id);
    if (!this.db.prepare('SELECT 1 FROM people WHERE id = ?').get(them)) return;
    this.remove(me, them); this.db.prepare('INSERT OR IGNORE INTO blocks (a, b) VALUES (?, ?)').run(me.id, them);
  }
  unblock(me, id) { this.db.prepare('DELETE FROM blocks WHERE a = ? AND b = ?').run(me.id, uuid(id)); }
}
