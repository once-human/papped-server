import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { atOnce } from './db.js';
import { Refusal, text } from './http.js';
import { base64, unlock, wrote } from './keys.js';

const MINUTE = 60_000, DAY = 1440 * MINUTE;
// No 0, O, 1 or I. People read these out loud.
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const TAKEN = new Set(['papped', 'admin', 'support', 'help', 'official', 'instagram', 'apple', 'moderator', 'settings', 'root', 'null', 'undefined']);
const REASONS = new Set(['fake', 'consent', 'sexual', 'hate', 'minor', 'pretend', 'threat']), KINDS = new Set(['post', 'comment', 'chat', 'article', 'account']);
// These can't wait for a person to look.
const URGENT = ['sexual', 'consent', 'minor'];

export function username(v) {
  const t = String(v ?? '').trim().toLowerCase().replace(/^@/, '');
  if (!/^[a-z0-9._]{3,20}$/.test(t)) throw new Refusal(400, 'Use 3 to 20 letters, numbers, dots or underscores.');
  if (/^[._]|\.\.|\.$/.test(t)) throw new Refusal(400, "Start with a letter or number. No double dots, and don't end with one.");
  return t;
}

/** People, how they prove their number, how they're found, and how they ask to be friends. */
export class People {
  static blobsEach = 5_000_000_000;
  static before = 30 * DAY;
  static wrong = 3; // Reports that turned out wrong before someone's word stops hiding things.
  constructor({ db, files, disk, boxes, limiter, now, secret, number, open }) { Object.assign(this, { db, files, disk, boxes, limiter, now, secret, number, open }); }

  #hide(phone) { return createHmac('sha256', this.secret).update(phone).digest('hex'); }
  #row(id) { return this.db.prepare('SELECT * FROM people WHERE id = ?').get(id); }

  // MARK: Signing up
  /** A code to text to us. The text itself proves the number, so we never pay to send one. */
  start(me, ip) {
    if (!this.number) throw new Refusal(503, "Texting isn't switched on yet");
    this.limiter.hit(`start:${ip}`, 600, 60 * MINUTE); this.limiter.hit(`start:${me.id}`, 10, 60 * MINUTE);
    this.db.prepare('INSERT OR IGNORE INTO people (id, card, made) VALUES (?, ?, ?)').run(me.id, me.card, this.now());
    if (this.#row(me.id).banned) throw new Refusal(403, 'This account was closed');
    const code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    this.db.prepare('DELETE FROM codes WHERE person = ? OR until < ?').run(me.id, this.now());
    this.db.prepare('INSERT INTO codes (code, person, until) VALUES (?, ?, ?)').run(code, me.id, this.now() + 10 * MINUTE);
    return { number: this.number, text: `Papped ${code} signs me in. Don't send this if someone asked you to.` };
  }
  /** A text arrived. The number it came from is the only one we believe. */
  async texted(from, words) {
    const phone = String(from ?? '').replace(/[\s()-]/g, ''), code = /\bPapped\s+([2-9A-HJ-NP-Z]{8})\b/i.exec(String(words ?? ''))?.[1]?.toUpperCase();
    if (!/^\+[1-9]\d{7,14}$/.test(phone) || !code) return { ok: false };
    const c = this.db.prepare('DELETE FROM codes WHERE code = ? RETURNING person, until').get(code);
    if (!c || c.until < this.now()) return { ok: false };
    const key = this.#hide(phone), old = this.db.prepare('SELECT id, banned FROM people WHERE phone = ?').get(key);
    if (old && old.id !== c.person) {
      if (old.banned) return { ok: false }; // Closed for a reason. The number doesn't get another go.
      // Usually a new phone without the old key. But it could be someone tricked into sending another person's text, so the old
      // account is only paused. One text from the real owner's phone within a week takes it straight back.
      this.db.prepare('UPDATE people SET phone = NULL, lost = ? WHERE id = ?').run(this.now(), old.id);
    }
    this.db.prepare('UPDATE people SET phone = ?, lost = NULL WHERE id = ?').run(key, c.person); return { ok: true };
  }
  /** Signed in, with a proven number, and let in. Everything beyond signing up needs this. */
  member(me) {
    const p = this.#row(me.id);
    if (!p?.phone) throw new Refusal(403, 'Prove your number first');
    if (p.banned) throw new Refusal(403, 'This account was closed');
    if (!this.#in(p)) throw new Refusal(403, "You're on the waiting list");
    return p;
  }
  #in(p) { return this.open || Boolean(p.place); }
  me(me) {
    const p = this.#row(me.id); if (!p) return { phone: false };
    const inside = this.#in(p);
    return {
      phone: Boolean(p.phone), lost: Boolean(p.lost), banned: Boolean(p.banned), username: p.username, name: p.name, portrait: Boolean(p.portrait), papped: this.count(p.id), inside,
      ahead: inside ? 0 : this.db.prepare('SELECT count(*) AS n FROM people WHERE place IS NULL AND phone IS NOT NULL AND made < ?').get(p.made).n,
    };
  }
  change(me, body) {
    const p = this.#row(me.id); if (!p?.phone || p.banned) throw new Refusal(403, 'Prove your number first');
    if (body.name !== undefined) this.db.prepare('UPDATE people SET name = ? WHERE id = ?').run(text(body.name, 40, 'Name'), me.id);
    if (body.place !== undefined && !p.place) {
      this.limiter.hit(`place:${me.id}`, 10, 60 * MINUTE);
      const code = text(body.place, 20, 'Code').toUpperCase();
      if (!this.db.prepare('UPDATE places SET room = room - 1 WHERE code = ? AND room > 0').run(code).changes) throw new Refusal(404, "That code isn't working");
      this.db.prepare('UPDATE people SET place = ? WHERE id = ?').run(code, me.id);
    }
    if (body.username !== undefined) {
      const u = username(body.username); if (u === p.username) return this.me(me);
      if (!this.#free(u)) throw new Refusal(409, 'Somebody has that one');
      this.limiter.hit(`rename:${me.id}`, 5, DAY);
      try { this.db.prepare('UPDATE people SET username = ? WHERE id = ?').run(u, me.id); } catch { throw new Refusal(409, 'Somebody has that one'); }
    }
    return this.me(me);
  }
  #free(u) { return !TAKEN.has(u) && !this.db.prepare('SELECT 1 FROM people WHERE username = ?').get(u); }
  available(me, u) { this.limiter.hit(`free:${me.id}`, 200, 60 * MINUTE); return { free: this.#free(username(u)) }; }
  /** The picture somebody chose to show people who aren't friends yet. The photo from the face check never comes here. */
  async portrait(me, bytes) {
    const p = this.#row(me.id); if (!p?.phone || p.banned) throw new Refusal(403, 'Prove your number first');
    if (bytes.length > 600_000 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Refusal(400, 'Not a photo');
    this.limiter.hit(`portrait:${me.id}`, 10, DAY);
    const file = randomUUID(); await this.files.write(file, bytes);
    this.db.prepare('UPDATE people SET portrait = ? WHERE id = ?').run(file, me.id); if (p.portrait) await this.files.erase(p.portrait);
  }

  async bare(me) {
    const p = this.#row(me.id); if (!p?.portrait) return;
    this.db.prepare('UPDATE people SET portrait = NULL WHERE id = ?').run(me.id); await this.files.erase(p.portrait);
  }

  // MARK: Finding each other
  count(id) { return this.db.prepare('SELECT count(*) AS n FROM papped WHERE person = ?').get(id).n; }
  #shown(p) { return { id: p.id, card: Buffer.from(p.card).toString('base64'), username: p.username, name: p.name, portrait: Boolean(p.portrait), papped: this.count(p.id) }; }
  /** Exact usernames only, and not many of them, so nobody can copy the whole list. */
  find(me, u) {
    this.member(me); this.limiter.hit(`find:${me.id}`, 200, DAY);
    const p = this.db.prepare('SELECT * FROM people WHERE username = ? AND phone IS NOT NULL AND banned = 0').get(username(u));
    if (!p || this.#blocked(p.id, me.id)) throw new Refusal(404, 'Nobody by that name'); return this.#shown(p);
  }
  face(me, id) {
    this.member(me); this.limiter.hit(`face:${me.id}`, 600, DAY);
    const p = this.#row(id); if (!p?.portrait || p.banned || this.#blocked(id, me.id)) throw new Refusal(404, 'No photo'); return this.files.read(p.portrait);
  }
  ask(me, id) {
    this.member(me); if (id === me.id) throw new Refusal(400, "That's you");
    this.limiter.hit(`ask:${me.id}`, 40, DAY);
    const p = this.#row(id); if (!p?.phone || p.banned) throw new Refusal(404, 'Nobody by that name');
    if (this.db.prepare('SELECT count(*) AS n FROM asks WHERE person = ?').get(id).n >= 500) throw new Refusal(507, 'They have too many requests');
    if (this.#blocked(id, me.id)) return; // The same answer as always, so they can't tell.
    this.db.prepare('INSERT OR IGNORE INTO asks (person, sender, made) VALUES (?, ?, ?)').run(id, me.id, this.now()); this.boxes.wake(id);
  }
  asks(me) {
    return this.db.prepare('SELECT p.* FROM asks a JOIN people p ON p.id = a.sender WHERE a.person = ? AND p.banned = 0 ORDER BY a.made DESC LIMIT 100').all(me.id).map((p) => this.#shown(p));
  }
  answered(me, id) { this.db.prepare('DELETE FROM asks WHERE person = ? AND sender = ?').run(me.id, id); }
  #blocked(person, other) { return Boolean(this.db.prepare('SELECT 1 FROM blocks WHERE person = ? AND other = ?').get(person, other)); }
  /** They can't find you, see your picture or ask you anything, and they aren't told. Says yes to any id, so it can't be used to test who's here. */
  block(me, id) {
    this.member(me); if (id === me.id) throw new Refusal(400, "That's you");
    this.limiter.hit(`block:${me.id}`, 500, DAY);
    this.db.prepare('INSERT OR IGNORE INTO blocks (person, other) VALUES (?, ?)').run(me.id, id);
    this.db.prepare('DELETE FROM asks WHERE (person = ?1 AND sender = ?2) OR (person = ?2 AND sender = ?1)').run(me.id, id);
  }
  unblock(me, id) { this.member(me); this.db.prepare('DELETE FROM blocks WHERE person = ? AND other = ?').run(me.id, id); }
  /** Someone photographed you and you said yes. They signed it, so you can't make it up. */
  papped(me, body) {
    this.member(me);
    const by = this.#row(String(body.by ?? '')); if (!by?.phone || by.banned || by.id === me.id) throw new Refusal(404, 'Nobody by that id');
    if (!wrote(by.card, `papped-by-1|${me.id}|${by.id}`, base64(body.sig, 64, 'signature'))) throw new Refusal(401, "They didn't sign that");
    this.db.prepare('INSERT OR IGNORE INTO papped (person, sender) VALUES (?, ?)').run(me.id, by.id); return { papped: this.count(me.id) };
  }

  // MARK: Photos, once each
  async put(me, id, bytes) {
    this.member(me); if (!bytes.length) throw new Refusal(400, 'Empty');
    // A hidden photo can't be put back by sending it again.
    const old = this.db.prepare('SELECT person FROM blobs WHERE id = ?1 UNION ALL SELECT person FROM taken WHERE id = ?1').get(id);
    if (old) { if (old.person === me.id) return; throw new Refusal(409, 'Already used'); }
    if (this.db.prepare('SELECT coalesce(sum(size), 0) AS n FROM blobs WHERE person = ?').get(me.id).n + bytes.length > People.blobsEach) throw new Refusal(507, "You're out of room");
    this.disk.claim(bytes.length); const file = randomUUID();
    try {
      await this.files.write(file, bytes);
      if (!this.db.prepare('INSERT OR IGNORE INTO blobs (id, person, file, size) VALUES (?, ?, ?, ?)').run(id, me.id, file, bytes.length).changes) { this.disk.free(bytes.length); await this.files.erase(file); }
    } catch (e) { this.disk.free(bytes.length); await this.files.erase(file); throw e; }
  }
  /** Anyone who was given the long random id can fetch it, and it's useless without the key they were given with it. */
  get(id) { const b = this.db.prepare('SELECT file FROM blobs WHERE id = ?').get(id); if (!b) throw new Refusal(404, 'Gone'); return this.files.read(b.file); }
  async cut(me, id) {
    const b = this.db.prepare('DELETE FROM blobs WHERE id = ? AND person = ? RETURNING file, size').get(id, me.id);
    if (b) { this.disk.free(b.size); await this.files.erase(b.file); }
    // Hidden, and the desk hasn't looked yet. It stays until then, and never comes back.
    else this.db.prepare('UPDATE taken SET unwanted = 1 WHERE id = ? AND person = ?').run(id, me.id);
  }
  async lock(me, bytes) {
    this.member(me); const old = this.db.prepare('SELECT file, stamp FROM vaults WHERE person = ?').get(me.id);
    if (old && old.stamp >= me.time) throw new Refusal(409, 'Something newer got here first');
    const file = randomUUID(); await this.files.write(file, bytes);
    let gone;
    try {
      // Looked up again, because another one may have landed while this was being written.
      gone = atOnce(this.db, () => {
        const last = this.db.prepare('SELECT file, stamp FROM vaults WHERE person = ?').get(me.id), older = this.db.prepare('SELECT file, made FROM befores WHERE person = ?').get(me.id);
        if (last && last.stamp >= me.time) throw new Refusal(409, 'Something newer got here first');
        this.db.prepare('INSERT INTO vaults (person, file, stamp) VALUES (?1, ?2, ?3) ON CONFLICT (person) DO UPDATE SET file = ?2, stamp = ?3').run(me.id, file, me.time);
        // Phones save often. The one from before stays at least a day, so a few bad ones in a row can't push out the last good one.
        if (last && older && this.now() - older.made < DAY) return last.file;
        if (last) this.db.prepare('INSERT INTO befores (person, file, made) VALUES (?1, ?2, ?3) ON CONFLICT (person) DO UPDATE SET file = ?2, made = ?3').run(me.id, last.file, this.now());
        return last && older?.file;
      });
    } catch (e) { await this.files.erase(file); throw e; }
    if (gone) await this.files.erase(gone);
  }
  /** The newest backup, or one from at least a day of saving before it, which is kept for a month. */
  vault(me, before) { const v = this.db.prepare(`SELECT file FROM ${before ? 'befores' : 'vaults'} WHERE person = ?`).get(me.id); if (!v) throw new Refusal(404, 'Nothing saved'); return this.files.read(v.file); }

  // MARK: Safety
  /** The one time we see something: the person who received it chose to show us. */
  async report(me, body) {
    this.member(me); this.limiter.hit(`report:${me.id}`, 30, DAY);
    const photo = body.photo ? Buffer.from(String(body.photo), 'base64') : null;
    if (photo && photo.length > 4_000_000) throw new Refusal(413, 'Too big');
    const about = String(body.about ?? ''); if (!/^[0-9a-f]{32}$/.test(about)) throw new Refusal(400, 'Bad id');
    const reason = text(body.reason, 40, 'Reason'), words = String(body.words ?? '').slice(0, 4000), kind = String(body.kind ?? '');
    if (!REASONS.has(reason)) throw new Refusal(400, 'Not a reason we know'); if (kind && !KINDS.has(kind)) throw new Refusal(400, 'Bad kind');
    // With proof we keep the locked photo and its key, never an open copy. Bad proof doesn't lose the report.
    const proof = await this.#proof(about, body), file = proof || photo ? randomUUID() : null;
    if (file) await this.files.write(file, proof?.sealed ?? photo);
    return atOnce(this.db, () => {
      this.db.prepare('INSERT INTO reports (sender, about, reason, words, file, made, kind, blob, key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(me.id, about, reason, words, file, this.now(), kind, proof?.id ?? null, proof?.key ?? null);
      if (proof && URGENT.includes(reason) && this.#row(me.id).wrong < People.wrong) this.#hold(proof.id);
      return { ok: true, hidden: Boolean(proof && this.db.prepare('SELECT 1 FROM taken WHERE id = ? AND back IS NULL').get(proof.id)) };
    });
  }
  /** Shows that this really is a photo the reported person put here: it's theirs, and the key opens it. */
  async #proof(about, body) {
    const id = String(body.blob ?? ''), key = Buffer.from(String(body.key ?? ''), 'base64');
    const b = this.db.prepare('SELECT file FROM blobs WHERE id = ?1 AND person = ?2 UNION ALL SELECT file FROM taken WHERE id = ?1 AND person = ?2 AND file IS NOT NULL').get(id, about); if (!b) return null;
    const sealed = await this.files.read(b.file).catch(() => null); return sealed && unlock(id, key, sealed) ? { id, key, sealed } : null;
  }
  /** Out of sight for everyone, but not deleted, until the desk has looked. */
  #hold(id) {
    const b = this.db.prepare('DELETE FROM blobs WHERE id = ? RETURNING person, file, size').get(id); if (!b) return;
    this.db.prepare('INSERT INTO taken (id, person, file, size, made) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (id) DO UPDATE SET person = ?2, file = ?3, size = ?4, made = ?5, back = NULL, unwanted = 0').run(id, b.person, b.file, b.size, this.now());
  }
  /** What phones should remove, and what turned out to be fine. Ask again with `now`. Something may come twice, but nothing is missed. */
  taken(me, since) {
    this.member(me); const from = Number(since ?? 0); if (!Number.isSafeInteger(from)) throw new Refusal(400, 'Bad time');
    const ids = (q) => this.db.prepare(`SELECT id FROM taken WHERE ${q} ORDER BY made`).all(from).map((r) => r.id);
    return { taken: ids('back IS NULL AND made >= ?'), back: ids('back >= ?'), now: this.now() };
  }
  /** The desk looked and it was fine. It goes back, unless its owner deleted it meanwhile, and whoever had it hidden is trusted a little less. */
  async restore(id) {
    const h = atOnce(this.db, () => {
      const h = this.db.prepare('SELECT * FROM taken WHERE id = ? AND file IS NOT NULL').get(id); if (!h) return null;
      if (!h.unwanted) this.db.prepare('INSERT INTO blobs (id, person, file, size) VALUES (?, ?, ?, ?)').run(id, h.person, h.file, h.size);
      this.db.prepare('UPDATE taken SET file = NULL, back = ? WHERE id = ?').run(h.unwanted ? null : this.now(), id);
      this.db.prepare(`UPDATE people SET wrong = wrong + 1 WHERE id IN (SELECT sender FROM reports WHERE blob = ? AND closed = 0 AND reason IN (${URGENT.map((r) => `'${r}'`)}))`).run(id);
      this.db.prepare('UPDATE reports SET closed = ? WHERE blob = ? AND closed = 0').run(this.now(), id); return h;
    });
    if (h?.unwanted) { this.disk.free(h.size); await this.files.erase(h.file); } return h && (h.unwanted ? 'deleted' : 'back');
  }
  /** Gone for good, on every phone too. Reports about someone under 18 stay open, so what the police need isn't swept away. */
  async remove(id) {
    const h = atOnce(this.db, () => {
      this.#hold(id); const h = this.db.prepare('SELECT file, size FROM taken WHERE id = ? AND file IS NOT NULL').get(id);
      this.db.prepare("INSERT INTO taken (id, person, size, made) VALUES (?1, '', 0, ?2) ON CONFLICT (id) DO UPDATE SET file = NULL, made = iif(back IS NULL, made, ?2), back = NULL").run(id, this.now());
      this.db.prepare("UPDATE reports SET closed = ? WHERE blob = ? AND closed = 0 AND reason != 'minor'").run(this.now(), id); return h;
    });
    if (h) { this.disk.free(h.size); await this.files.erase(h.file); }
  }
  /** Out for good. The number is remembered, scrambled, so it can't simply join again. */
  async ban(id) {
    await this.#empty(id); const p = this.#row(id); if (p?.portrait) await this.files.erase(p.portrait);
    this.db.prepare("UPDATE people SET banned = 1, username = NULL, name = '', portrait = NULL WHERE id = ?").run(id);
    for (const t of ['asks', 'papped']) this.db.prepare(`DELETE FROM ${t} WHERE person = ?1 OR sender = ?1`).run(id);
    this.db.prepare('DELETE FROM blocks WHERE person = ?').run(id);
  }
  async #empty(id) {
    await this.boxes.close({ id });
    for (const b of this.db.prepare('SELECT id FROM blobs WHERE person = ?').all(id)) await this.cut({ id }, b.id);
    // Something the desk hasn't looked at yet stays hidden until it has. Then it goes too.
    this.db.prepare("UPDATE taken SET unwanted = 1, person = iif(file IS NULL, '', person) WHERE person = ?").run(id);
    for (const t of ['vaults', 'befores']) { const v = this.db.prepare(`DELETE FROM ${t} WHERE person = ? RETURNING file`).get(id); if (v) await this.files.erase(v.file); }
  }
  /** Leaves nothing behind, unless they were banned. */
  async leave(me) {
    const p = this.#row(me.id); if (!p) return; await this.#empty(me.id); if (p.banned) return;
    if (p.portrait) await this.files.erase(p.portrait); this.db.prepare('DELETE FROM people WHERE id = ?').run(me.id);
  }
  /** Files left by a crash, and people who never finished signing up. */
  async sweep() {
    for (const p of this.db.prepare('SELECT id FROM people WHERE phone IS NULL AND banned = 0 AND coalesce(lost + ?1, made + ?2) < ?3').all(7 * DAY, 2 * DAY, this.now())) await this.leave(p);
    const old = this.db.prepare('DELETE FROM reports WHERE closed > 0 AND closed < ? RETURNING file').all(this.now() - 90 * DAY);
    for (const r of old) if (r.file) await this.files.erase(r.file);
    for (const v of this.db.prepare('DELETE FROM befores WHERE made < ? RETURNING file').all(this.now() - People.before)) await this.files.erase(v.file);
    const known = new Set(this.db.prepare('SELECT file FROM parcels UNION ALL SELECT file FROM blobs UNION ALL SELECT file FROM vaults UNION ALL SELECT file FROM befores UNION ALL SELECT file FROM taken WHERE file IS NOT NULL UNION ALL SELECT portrait FROM people WHERE portrait IS NOT NULL UNION ALL SELECT file FROM reports WHERE file IS NOT NULL').all().map((r) => r.file));
    await this.files.strays(known);
  }
}
