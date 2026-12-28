-- Migration number: 0001 	 2026-12-28T10:04:05.398Z

-- Day 1: KYC onboarding profile. This is the "know your customer" gate that
-- starts the personal corpus (see VAKOMANA_JOBS_OS.md sections 3, 4 and 7).

CREATE TABLE IF NOT EXISTS kyc_profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL,
  location TEXT NOT NULL,
  -- KYC tier 1-4 (v4.3):
  --   1 = SA citizen, matric
  --   2 = SA citizen, diploma/degree
  --   3 = Zim permit / asylum (scarce skills, SME, tech, freelance)
  --   4 = No permit yet (side hustle + upskilling until docs ready)
  kyc_tier INTEGER NOT NULL CHECK (kyc_tier BETWEEN 1 AND 4),
  id_type TEXT NOT NULL,                -- sa_id | zim_passport | asylum_permit | other
  nqf_level INTEGER NOT NULL DEFAULT 0, -- 0 = none, 4 = matric, 6 = diploma, 7 = degree ...
  years_experience INTEGER NOT NULL DEFAULT 0,
  languages TEXT NOT NULL DEFAULT '',   -- comma separated, e.g. "English, Shona"
  driver_license TEXT NOT NULL DEFAULT 'no' CHECK (driver_license IN ('yes', 'no')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_kyc_profiles_email ON kyc_profiles (email);
CREATE INDEX IF NOT EXISTS idx_kyc_profiles_tier ON kyc_profiles (kyc_tier);

