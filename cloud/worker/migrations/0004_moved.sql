-- When a person's vault went to their own Cloudflare. The owner sees who has moved.
ALTER TABLE users ADD COLUMN moved INTEGER;
