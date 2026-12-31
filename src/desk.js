import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Boxes } from './boxes.js';
import { openDb } from './db.js';
import { Disk, Files } from './files.js';
import { unlock } from './keys.js';
import { People } from './people.js';

/** The desk, for whoever runs Papped. Works on the machine itself, so there's no admin page to break into. */
const dir = process.env.PAPPED_DATA ?? fileURLToPath(new URL('../data', import.meta.url)), [what, a, b, ...rest] = process.argv.slice(2);
if (!existsSync(join(dir, 'boxes.db'))) { console.log(`No Papped in ${dir}`); process.exit(1); }
const db = openDb(dir);
const files = new Files(dir), disk = new Disk(Infinity, 0), boxes = new Boxes({ db, files, now: Date.now, disk }), people = new People({ db, files, disk, boxes, now: Date.now });
const day = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');
const report = () => db.prepare('SELECT * FROM reports WHERE id = ?').get(Number(a));
const hidden = (r) => Boolean(r?.blob && db.prepare('SELECT 1 FROM taken WHERE id = ? AND file IS NOT NULL').get(r.blob));
// One person saying so is enough, whatever the other reports about the same photo say.
const child = (r) => r.reason === 'minor' || Boolean(r.blob && db.prepare("SELECT 1 FROM reports WHERE blob = ? AND reason = 'minor'").get(r.blob));
const plain = (s) => s.replace(/[\x00-\x1f\x7f-\x9f]+/g, ' '); // Their words can't play tricks on this window.
const jobs = {
  numbers() {
    const n = (q) => db.prepare(`SELECT count(*) AS n FROM ${q}`).get().n;
    console.log(`${n('people WHERE phone IS NOT NULL AND banned = 0')} people, ${n('people WHERE phone IS NOT NULL AND place IS NULL')} without a college code, ${n('reports WHERE closed = 0')} open reports`);
  },
  reports() { for (const r of db.prepare('SELECT * FROM reports WHERE closed = 0 ORDER BY made').all()) console.log(`#${r.id}  ${day(r.made)}  ${r.reason}  about ${r.about}${r.kind ? `  ${r.kind}` : ''}${r.file ? '  (photo)' : ''}${hidden(r) ? '  hidden' : ''}\n    ${plain(r.words)}`); },
  photo() {
    const r = report(); if (!r?.file) return console.log('No photo with that one');
    if (child(r)) return console.log("No. This may show a child, so it isn't opened or copied here. Go to the police or a lawyer first, and leave the report open: that keeps what was sent.");
    const kept = readFileSync(join(dir, 'files', r.file)), photo = r.key ? unlock(r.blob, r.key, kept) : kept; if (!photo) return console.log("That one won't open");
    const to = resolve(b ?? `report-${r.id}.jpg`); writeFileSync(to, photo, { mode: 0o600 }); console.log(to);
  },
  async restore() {
    const r = report(); if (!hidden(r)) return console.log('Nothing hidden with that one');
    console.log(await people.restore(r.blob) === 'back' ? 'Back where it was, and its reports are closed' : 'Its owner deleted it meanwhile, so it stays gone. Its reports are closed');
  },
  async remove() {
    const r = report(); if (!r?.blob) return console.log('No proven photo with that one');
    await people.remove(r.blob); console.log(`Gone for good, and phones are told${child(r) ? ". The report about a child stays open: go to the police or a lawyer, then close it" : ''}`);
  },
  close() {
    if (hidden(report())) return console.log('Its photo is still hidden. Use restore or remove');
    console.log(db.prepare('UPDATE reports SET closed = ? WHERE id = ?').run(Date.now(), Number(a)).changes ? 'Closed' : 'No such report');
  },
  async ban() { if (!db.prepare('SELECT 1 FROM people WHERE id = ?').get(a ?? '')) return console.log('Nobody by that id'); await people.ban(a); console.log('Closed, and their number can\'t join again'); },
  college() {
    const room = Number(b); if (!/^[A-Z0-9]{4,20}$/.test(a ?? '') || !(room > 0)) return console.log('college CODE 500 Name of the college');
    db.prepare('INSERT INTO places (code, name, room) VALUES (?1, ?2, ?3) ON CONFLICT (code) DO UPDATE SET room = ?3').run(a, rest.join(' ') || a, room); console.log(`${a} lets in ${room} more`);
  },
};
if (jobs[what]) await jobs[what](); else console.log('numbers | reports | photo ID [FILE] | restore ID | remove ID | close ID | ban PERSON | college CODE PLACES NAME');
