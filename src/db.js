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
    -- A box belongs to whoever holds the secret key its id was made from. No names, no phone numbers.
    CREATE TABLE IF NOT EXISTS boxes (id TEXT PRIMARY KEY, stamp INTEGER NOT NULL, seen INTEGER NOT NULL);
    -- One door per friend, kept scrambled. Knowing the door is what lets a friend leave something.
    CREATE TABLE IF NOT EXISTS doors (
      box TEXT NOT NULL REFERENCES boxes ON DELETE CASCADE, door BLOB NOT NULL, PRIMARY KEY (box, door)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS parcels (
      box TEXT NOT NULL REFERENCES boxes ON DELETE CASCADE, letter TEXT NOT NULL, file TEXT NOT NULL, door BLOB NOT NULL,
      size INTEGER NOT NULL, left INTEGER NOT NULL, PRIMARY KEY (box, letter)
    );
    CREATE TABLE IF NOT EXISTS receipts (letter TEXT PRIMARY KEY, sig BLOB NOT NULL, made INTEGER NOT NULL) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS parcels_left ON parcels (left);
    CREATE INDEX IF NOT EXISTS receipts_made ON receipts (made);
  `);
  return db;
}
