import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** Opens the database and creates anything missing. The sealed parcels live beside it as files. */
export function openDb(dir) {
  mkdirSync(join(dir, 'files'), { recursive: true });
  const db = new DatabaseSync(join(dir, 'boxes.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    -- One person, one phone number, one secret key. The number is only ever stored scrambled.
    CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY, card BLOB NOT NULL, phone TEXT UNIQUE, username TEXT UNIQUE, name TEXT NOT NULL DEFAULT '',
      portrait TEXT, place TEXT, made INTEGER NOT NULL, banned INTEGER NOT NULL DEFAULT 0, lost INTEGER
    );
    CREATE TABLE IF NOT EXISTS codes (code TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES people ON DELETE CASCADE, until INTEGER NOT NULL);
    -- Colleges, let in one at a time.
    CREATE TABLE IF NOT EXISTS places (code TEXT PRIMARY KEY, name TEXT NOT NULL, room INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS asks (
      person TEXT NOT NULL REFERENCES people ON DELETE CASCADE, sender TEXT NOT NULL REFERENCES people ON DELETE CASCADE,
      made INTEGER NOT NULL, PRIMARY KEY (person, sender)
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
    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY, sender TEXT NOT NULL, about TEXT NOT NULL, reason TEXT NOT NULL, words TEXT NOT NULL, file TEXT,
      made INTEGER NOT NULL, closed INTEGER NOT NULL DEFAULT 0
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
  return db;
}
