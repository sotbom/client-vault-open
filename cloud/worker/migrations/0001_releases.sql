-- One row per published file: which platform it is for, its version and where it sits in R2.
CREATE TABLE IF NOT EXISTS releases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,          -- 'windows-x86_64' or 'android-aarch64'
  version TEXT NOT NULL,           -- e.g. '0.1.12'
  build INTEGER NOT NULL,          -- GitHub Actions run number, always increasing
  notes TEXT NOT NULL DEFAULT '',
  pub_date TEXT NOT NULL,          -- RFC 3339
  file_key TEXT NOT NULL,          -- key of the file in the R2 bucket
  signature TEXT NOT NULL DEFAULT '', -- Tauri updater signature (Windows); empty for Android
  commit_sha TEXT NOT NULL DEFAULT '',
  UNIQUE (platform, build)
);
CREATE INDEX IF NOT EXISTS releases_latest ON releases (platform, build DESC);
