import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual, createHash } from 'node:crypto';
import { Refusal, text } from './http.js';

const MINUTE = 60_000;
const digest = (t) => createHash('sha256').update(t).digest('hex');

/** One number, one person. Numbers are only ever stored scrambled. */
export class Accounts {
  constructor({ db, secret, sms, dev, now, limiter }) { Object.assign(this, { db, secret, sms, dev, now, limiter }); }

  #hide(v) { return createHmac('sha256', this.secret).update(v).digest('hex'); }
  #phone(v) {
    const p = String(v ?? '').replace(/[^\d+]/g, '');
    if (!/^\+[1-9]\d{7,14}$/.test(p)) throw new Refusal(400, "That number doesn't look right");
    return p;
  }

  async start(body, ip) {
    const phone = this.#phone(body.phone), key = this.#hide(phone);
    this.limiter.hit(`start:${key}`, 5, 60 * MINUTE); this.limiter.hit(`start:${ip}`, 300, 60 * MINUTE);
    if (!this.sms && !this.dev) throw new Refusal(503, "Codes can't be sent yet");
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    this.db.prepare('INSERT OR REPLACE INTO codes (phone, code, until, tries) VALUES (?, ?, ?, 0)')
      .run(key, this.#hide(key + code), this.now() + 10 * MINUTE);
    if (this.sms) { await this.sms(phone, code); return { sent: true }; }
    return { sent: false, code };
  }

  verify(body, ip) {
    const key = this.#hide(this.#phone(body.phone));
    this.limiter.hit(`verify:${ip}`, 600, 60 * MINUTE);
    const row = this.db.prepare('SELECT * FROM codes WHERE phone = ?').get(key);
    if (!row || row.until < this.now() || row.tries >= 5) throw new Refusal(401, 'That code has expired. Ask for a new one.');
    const right = timingSafeEqual(Buffer.from(row.code), Buffer.from(this.#hide(key + String(body.code ?? ''))));
    if (!right) {
      this.db.prepare('UPDATE codes SET tries = tries + 1 WHERE phone = ?').run(key);
      throw new Refusal(401, "That isn't the code");
    }
    this.db.prepare('DELETE FROM codes WHERE phone = ?').run(key);
    let me = this.db.prepare('SELECT id, name FROM people WHERE phone = ?').get(key);
    const known = Boolean(me);
    if (!me) {
      me = { id: randomUUID(), name: 'Someone' };
      this.db.prepare('INSERT INTO people (id, phone, name, joined) VALUES (?, ?, ?, ?)').run(me.id, key, me.name, this.now());
    }
    const token = randomBytes(32).toString('base64url');
    this.db.prepare('INSERT INTO sessions (token, person, made) VALUES (?, ?, ?)').run(digest(token), me.id, this.now());
    return { token, id: me.id, name: me.name, known };
  }

  who(req) {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const p = token && this.db.prepare(
      'SELECT people.id, people.name, people.joined FROM sessions JOIN people ON people.id = sessions.person WHERE token = ?').get(digest(token));
    if (!p) throw new Refusal(401, 'Sign in again');
    return p;
  }
  signOut(req) {
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(digest((req.headers.authorization ?? '').slice(7)));
  }
  rename(me, body) { this.db.prepare('UPDATE people SET name = ? WHERE id = ?').run(text(body.name, 24, 'Name'), me.id); }
}
