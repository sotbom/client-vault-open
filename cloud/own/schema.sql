CREATE TABLE IF NOT EXISTS vault (one INTEGER PRIMARY KEY CHECK (one = 1), uid TEXT NOT NULL, rec_hash TEXT NOT NULL, rec_wrap TEXT NOT NULL, created INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, notes INTEGER NOT NULL DEFAULT 0, day TEXT NOT NULL DEFAULT '', day_n INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, device TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL, revoked TEXT);
CREATE TABLE IF NOT EXISTS changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, body TEXT NOT NULL, size INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS blobs (bid TEXT NOT NULL, i INTEGER NOT NULL, n INTEGER NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (bid, i));
-- Codes that let in another device. hash is a fingerprint of the code, box the
-- vault key locked with it.
CREATE TABLE IF NOT EXISTS invites (
  hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  box TEXT NOT NULL,
  uses INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
-- What the person chose for this storage: 'limit' is where files stop (worker.js).
CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
