-- Accounts and encrypted vault sync.
-- The service never receives a password, a vault key or readable content. It
-- keeps hashes to check who is signing in, keys locked by the person's own
-- password or recovery key, and vault data that was encrypted on the device.
CREATE TABLE IF NOT EXISTS config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  uid TEXT PRIMARY KEY,
  login TEXT NOT NULL UNIQUE,      -- email or username, lower case
  salt TEXT NOT NULL,
  kdf TEXT NOT NULL,               -- how the password is stretched (JSON)
  auth_hash TEXT NOT NULL,         -- hash of the sign-in proof, never the proof
  wrap TEXT NOT NULL,              -- vault key, locked by the password
  rec_hash TEXT NOT NULL,
  rec_wrap TEXT NOT NULL,          -- vault key, locked by the recovery key
  owner INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0, -- bytes of files in R2
  notes INTEGER NOT NULL DEFAULT 0 -- bytes of changes in D1
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,             -- shown in the device list
  token_hash TEXT NOT NULL UNIQUE,
  uid TEXT NOT NULL,
  device TEXT NOT NULL,
  created INTEGER NOT NULL,
  seen INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  revoked TEXT                     -- why it stopped working, or NULL
);
CREATE INDEX IF NOT EXISTS sessions_uid ON sessions (uid);
CREATE TABLE IF NOT EXISTS changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL,
  id TEXT NOT NULL,
  body TEXT NOT NULL,              -- encrypted on the device
  size INTEGER NOT NULL,
  UNIQUE (uid, id)
);
CREATE INDEX IF NOT EXISTS changes_uid ON changes (uid, seq);
CREATE TABLE IF NOT EXISTS blobs (
  uid TEXT NOT NULL,
  bid TEXT NOT NULL,               -- keyed hash of the content, not the file name
  i INTEGER NOT NULL,
  n INTEGER NOT NULL,
  size INTEGER NOT NULL,
  PRIMARY KEY (uid, bid, i)
);
CREATE TABLE IF NOT EXISTS attempts (
  k TEXT PRIMARY KEY,
  n INTEGER NOT NULL,
  until INTEGER NOT NULL
);
