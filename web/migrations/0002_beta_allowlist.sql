-- Migration number: 0002 	 2026-12-28T12:30:00.000Z

-- Day 2: beta whitelist. Stand-in for the Cloudflare Access gate until the first
-- deploy + Zero Trust hostname exist. Only whitelisted emails can mint a session
-- at /gate and then use the profile + corpus endpoints.

CREATE TABLE IF NOT EXISTS beta_allowlist (
  email TEXT PRIMARY KEY,               -- stored lower-cased
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT OR IGNORE INTO beta_allowlist (email, note)
VALUES ('kanyembat25@gmail.com', 'owner / first beta tester');
