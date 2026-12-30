import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** Opens the database and creates anything missing. Photos live beside it as files. */
export function openDb(dir) {
  mkdirSync(join(dir, 'files'), { recursive: true });
  const db = new DatabaseSync(join(dir, 'papped.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY, phone TEXT UNIQUE NOT NULL, name TEXT NOT NULL, joined INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES people ON DELETE CASCADE, made INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS codes (
      phone TEXT PRIMARY KEY, code TEXT NOT NULL, until INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS friends (
      a TEXT NOT NULL REFERENCES people ON DELETE CASCADE, b TEXT NOT NULL REFERENCES people ON DELETE CASCADE,
      PRIMARY KEY (a, b)
    );
    CREATE TABLE IF NOT EXISTS invites (
      code TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES people ON DELETE CASCADE, until INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS blocks (
      a TEXT NOT NULL REFERENCES people ON DELETE CASCADE, b TEXT NOT NULL REFERENCES people ON DELETE CASCADE,
      PRIMARY KEY (a, b)
    );
    CREATE TABLE IF NOT EXISTS letters (
      id TEXT PRIMARY KEY, sender TEXT NOT NULL REFERENCES people ON DELETE CASCADE,
      receiver TEXT NOT NULL REFERENCES people ON DELETE CASCADE, sent INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, place TEXT NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL,
      radius REAL NOT NULL, starts INTEGER NOT NULL, ends INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS photos (
      id TEXT PRIMARY KEY, event TEXT NOT NULL REFERENCES events ON DELETE CASCADE,
      person TEXT NOT NULL REFERENCES people ON DELETE CASCADE, taken INTEGER NOT NULL, state TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY, person TEXT, about TEXT NOT NULL, reason TEXT NOT NULL, made INTEGER NOT NULL,
      closed INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS letters_receiver ON letters (receiver);
    CREATE INDEX IF NOT EXISTS photos_event ON photos (event, taken);
  `);
  return db;
}
