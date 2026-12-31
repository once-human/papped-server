import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** All of it or none of it, even if we crash halfway or the desk is open. */
export function atOnce(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try { const out = work(); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/** Opens the database and creates anything missing. The sealed parcels live beside it as files. */
export function openDb(dir) {
  mkdirSync(join(dir, 'files'), { recursive: true });
  const db = new DatabaseSync(join(dir, 'boxes.db'));
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    -- One person, one phone number, one secret key. The number is only ever stored scrambled.
    CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY, card BLOB NOT NULL, phone TEXT UNIQUE, username TEXT UNIQUE, name TEXT NOT NULL DEFAULT '',
      portrait TEXT, place TEXT, made INTEGER NOT NULL, banned INTEGER NOT NULL DEFAULT 0, lost INTEGER,
      wrong INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS codes (code TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES people ON DELETE CASCADE, until INTEGER NOT NULL);
    -- Colleges, let in one at a time.
    CREATE TABLE IF NOT EXISTS places (code TEXT PRIMARY KEY, name TEXT NOT NULL, room INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS asks (
      person TEXT NOT NULL REFERENCES people ON DELETE CASCADE, sender TEXT NOT NULL REFERENCES people ON DELETE CASCADE,
      made INTEGER NOT NULL, PRIMARY KEY (person, sender)
    ) WITHOUT ROWID;
    -- Who doesn't want to be found by whom. The other one isn't tied to an account, so leaving and coming back doesn't undo it.
    CREATE TABLE IF NOT EXISTS blocks (
      person TEXT NOT NULL REFERENCES people ON DELETE CASCADE, other TEXT NOT NULL, PRIMARY KEY (person, other)
    ) WITHOUT ROWID;
    -- Who has photographed whom, each one approved and signed. This is the only thing "Papped by" counts.
    CREATE TABLE IF NOT EXISTS papped (
      person TEXT NOT NULL REFERENCES people ON DELETE CASCADE, sender TEXT NOT NULL REFERENCES people ON DELETE CASCADE,
      PRIMARY KEY (person, sender)
    ) WITHOUT ROWID;
    -- Locked photos, once each however many friends see them. The keys travel in the parcels, never here.
    CREATE TABLE IF NOT EXISTS blobs (
      id TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES people ON DELETE CASCADE, file TEXT NOT NULL, size INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vaults (person TEXT PRIMARY KEY REFERENCES people ON DELETE CASCADE, file TEXT NOT NULL, stamp INTEGER NOT NULL);
    -- The backup before the newest one, in case the newest is a mistake.
    CREATE TABLE IF NOT EXISTS befores (person TEXT PRIMARY KEY REFERENCES people ON DELETE CASCADE, file TEXT NOT NULL, made INTEGER NOT NULL);
    -- Photos hidden after a report. With a file, it's waiting for the desk. Without one, it was put back, or it's gone for good.
    CREATE TABLE IF NOT EXISTS taken (
      id TEXT PRIMARY KEY, person TEXT NOT NULL, file TEXT, size INTEGER NOT NULL, made INTEGER NOT NULL, back INTEGER, unwanted INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY, sender TEXT NOT NULL, about TEXT NOT NULL, reason TEXT NOT NULL, words TEXT NOT NULL, file TEXT,
      made INTEGER NOT NULL, closed INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL DEFAULT '', blob TEXT, key BLOB
    );
    -- A box belongs to whoever holds the secret key its id was made from.
    CREATE TABLE IF NOT EXISTS boxes (id TEXT PRIMARY KEY, stamp INTEGER NOT NULL, seen INTEGER NOT NULL);
    -- One door per friend, kept scrambled. Knowing the door is what lets a friend leave something.
    CREATE TABLE IF NOT EXISTS doors (
      box TEXT NOT NULL REFERENCES boxes ON DELETE CASCADE, door BLOB NOT NULL, PRIMARY KEY (box, door)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS parcels (
      box TEXT NOT NULL REFERENCES boxes ON DELETE CASCADE, letter TEXT NOT NULL, file TEXT NOT NULL, door BLOB NOT NULL,
      size INTEGER NOT NULL, left INTEGER NOT NULL, taken INTEGER, PRIMARY KEY (box, letter)
    );
    CREATE TABLE IF NOT EXISTS receipts (letter TEXT PRIMARY KEY, sig BLOB NOT NULL, made INTEGER NOT NULL) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS blobs_person ON blobs (person);
    CREATE INDEX IF NOT EXISTS parcels_left ON parcels (left);
    CREATE INDEX IF NOT EXISTS receipts_made ON receipts (made);
  `);
  // Columns that came later, for a database made before them.
  for (const [t, c, is] of [['people', 'wrong', 'INTEGER NOT NULL DEFAULT 0'], ['reports', 'kind', "TEXT NOT NULL DEFAULT ''"], ['reports', 'blob', 'TEXT'], ['reports', 'key', 'BLOB']])
    if (!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(t, c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${is}`);
  return db;
}
