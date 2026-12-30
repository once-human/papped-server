import { DatabaseSync } from 'node:sqlite';
import { copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Boxes } from './boxes.js';
import { Disk, Files } from './files.js';
import { People } from './people.js';

/** The desk, for whoever runs Papped. Works on the machine itself, so there's no admin page to break into. */
const dir = process.env.PAPPED_DATA ?? fileURLToPath(new URL('../data', import.meta.url)), [what, a, b, ...rest] = process.argv.slice(2);
const db = new DatabaseSync(join(dir, 'boxes.db')); db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
const files = new Files(dir), disk = new Disk(Infinity, 0), boxes = new Boxes({ db, files, now: Date.now, disk }), people = new People({ db, files, disk, boxes, now: Date.now });
const day = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');
const jobs = {
  numbers() {
    const n = (q) => db.prepare(`SELECT count(*) AS n FROM ${q}`).get().n;
    console.log(`${n('people WHERE phone IS NOT NULL AND banned = 0')} people, ${n('people WHERE phone IS NOT NULL AND place IS NULL')} without a college code, ${n('reports WHERE closed = 0')} open reports`);
  },
  reports() { for (const r of db.prepare('SELECT * FROM reports WHERE closed = 0 ORDER BY made').all()) console.log(`#${r.id}  ${day(r.made)}  ${r.reason}  about ${r.about}${r.file ? '  (photo)' : ''}\n    ${r.words}`); },
  photo() {
    const r = db.prepare('SELECT file FROM reports WHERE id = ?').get(Number(a)); if (!r?.file) return console.log('No photo with that one');
    const to = resolve(b ?? `report-${Number(a)}.jpg`); copyFileSync(join(dir, 'files', r.file), to); console.log(to);
  },
  close() { console.log(db.prepare('UPDATE reports SET closed = ? WHERE id = ?').run(Date.now(), Number(a)).changes ? 'Closed' : 'No such report'); },
  async ban() { if (!db.prepare('SELECT 1 FROM people WHERE id = ?').get(a ?? '')) return console.log('Nobody by that id'); await people.ban(a); console.log('Closed, and their number can\'t join again'); },
  college() {
    const room = Number(b); if (!/^[A-Z0-9]{4,20}$/.test(a ?? '') || !(room > 0)) return console.log('college CODE 500 Name of the college');
    db.prepare('INSERT INTO places (code, name, room) VALUES (?1, ?2, ?3) ON CONFLICT (code) DO UPDATE SET room = ?3').run(a, rest.join(' ') || a, room); console.log(`${a} lets in ${room} more`);
  },
};
if (jobs[what]) await jobs[what](); else console.log('numbers | reports | photo ID [FILE] | close ID | ban PERSON | college CODE PLACES NAME');
