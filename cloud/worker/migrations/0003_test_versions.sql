-- Who a build is for: 'release' goes to everyone, 'test' only to devices whose
-- owner switched on "Get test versions". Every build so far was a release.
ALTER TABLE releases ADD COLUMN channel TEXT NOT NULL DEFAULT 'release';
CREATE INDEX IF NOT EXISTS releases_channel ON releases (platform, channel, build DESC);
