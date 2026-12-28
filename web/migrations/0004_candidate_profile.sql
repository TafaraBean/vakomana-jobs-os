-- Migration number: 0004 	 2026-12-28T13:00:00.000Z

-- Phase 1a: candidate_profile — the structured personal profile that the
-- Profiler agent fills from KYC + the personal corpus. Every field carries its
-- origin (source + confidence + evidence) in `provenance` so the UI can render
-- the transparent-intent bar ("salary 84% confident · from CV p.1").

CREATE TABLE IF NOT EXISTS candidate_profile (
  email TEXT PRIMARY KEY,
  full_name TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  salary_expectation INTEGER NOT NULL DEFAULT 0, -- ZAR per annum, 0 = unknown
  current_ctc INTEGER NOT NULL DEFAULT 0,        -- current cost to company, ZAR p.a.
  contract_preference TEXT NOT NULL DEFAULT ''
    CHECK (contract_preference IN ('', 'permanent', 'contract', 'either')),
  notice_period_days INTEGER NOT NULL DEFAULT 0,
  preferred_locations TEXT NOT NULL DEFAULT '',  -- comma separated cities/provinces
  work_model TEXT NOT NULL DEFAULT ''
    CHECK (work_model IN ('', 'onsite', 'hybrid', 'remote', 'either')),
  skills TEXT NOT NULL DEFAULT '[]',             -- JSON array of skill strings
  provenance TEXT NOT NULL DEFAULT '{}',         -- JSON: field -> { source, confidence, evidence }
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
