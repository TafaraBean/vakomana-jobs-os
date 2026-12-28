import { env } from "cloudflare:workers";

// Candidate profile helpers (Phase 1a). One row per user; every field carries
// provenance (source + confidence + evidence) so the UI can show the
// transparent-intent bar.

export const CONTRACT_PREFERENCES = ["", "permanent", "contract", "either"] as const;
export const WORK_MODELS = ["", "onsite", "hybrid", "remote", "either"] as const;

export interface ProvenanceEntry {
  source: string;
  confidence: number;
  evidence?: string;
}
export type Provenance = Record<string, ProvenanceEntry>;

export interface CandidateProfile {
  email: string;
  full_name: string;
  location: string;
  salary_expectation: number;
  current_ctc: number;
  contract_preference: string;
  notice_period_days: number;
  preferred_locations: string;
  work_model: string;
  skills: string[];
  provenance: Provenance;
  updated_at: string;
}

export interface CandidateProfileRow {
  email: string;
  full_name: string;
  location: string;
  salary_expectation: number;
  current_ctc: number;
  contract_preference: string;
  notice_period_days: number;
  preferred_locations: string;
  work_model: string;
  skills: string;
  provenance: string;
  updated_at: string;
}

export function emptyProfile(email: string): CandidateProfile {
  return {
    email,
    full_name: "",
    location: "",
    salary_expectation: 0,
    current_ctc: 0,
    contract_preference: "",
    notice_period_days: 0,
    preferred_locations: "",
    work_model: "",
    skills: [],
    provenance: {},
    updated_at: "",
  };
}

export function parseSkills(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function parseProvenance(raw: string | null | undefined): Provenance {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Provenance = {};
    for (const [field, value] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = value as Partial<ProvenanceEntry> | null;
      if (!entry || typeof entry !== "object") continue;
      out[field] = {
        source: typeof entry.source === "string" ? entry.source : "unknown",
        confidence: typeof entry.confidence === "number" ? entry.confidence : 0,
        evidence: typeof entry.evidence === "string" ? entry.evidence : undefined,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function rowToProfile(row: CandidateProfileRow): CandidateProfile {
  return {
    email: row.email,
    full_name: row.full_name ?? "",
    location: row.location ?? "",
    salary_expectation: Number(row.salary_expectation) || 0,
    current_ctc: Number(row.current_ctc) || 0,
    contract_preference: row.contract_preference ?? "",
    notice_period_days: Number(row.notice_period_days) || 0,
    preferred_locations: row.preferred_locations ?? "",
    work_model: row.work_model ?? "",
    skills: parseSkills(row.skills),
    provenance: parseProvenance(row.provenance),
    updated_at: row.updated_at ?? "",
  };
}
export async function getProfileRow(email: string): Promise<CandidateProfileRow | null> {
  const row = await env.DB.prepare(
    `SELECT email, full_name, location, salary_expectation, current_ctc,
            contract_preference, notice_period_days, preferred_locations,
            work_model, skills, provenance, updated_at
       FROM candidate_profile WHERE email = ?`,
  )
    .bind(email)
    .first<CandidateProfileRow>();
  return row ?? null;
}

export async function upsertProfile(profile: CandidateProfile): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO candidate_profile
       (email, full_name, location, salary_expectation, current_ctc,
        contract_preference, notice_period_days, preferred_locations,
        work_model, skills, provenance, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     ON CONFLICT(email) DO UPDATE SET
       full_name = excluded.full_name,
       location = excluded.location,
       salary_expectation = excluded.salary_expectation,
       current_ctc = excluded.current_ctc,
       contract_preference = excluded.contract_preference,
       notice_period_days = excluded.notice_period_days,
       preferred_locations = excluded.preferred_locations,
       work_model = excluded.work_model,
       skills = excluded.skills,
       provenance = excluded.provenance,
       updated_at = excluded.updated_at`,
  )
    .bind(
      profile.email,
      profile.full_name,
      profile.location,
      profile.salary_expectation,
      profile.current_ctc,
      profile.contract_preference,
      profile.notice_period_days,
      profile.preferred_locations,
      profile.work_model,
      JSON.stringify(profile.skills),
      JSON.stringify(profile.provenance),
    )
    .run();
}

/** Pull the first JSON object out of a model reply (tolerates ```json fences). */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  if (!text) return null;
  const fenced = text.replace(/```(?:json)?/gi, "").trim();
  const start = fenced.indexOf("{");
  const end = fenced.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(fenced.slice(start, end + 1)) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function clampConfidence(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/** Accept either an array of strings or a comma-separated string. */
export function asStringList(raw: unknown): string[] | null {
  if (Array.isArray(raw)) {
    return raw
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.trim())
      .filter(Boolean);
  }
  if (typeof raw === "string") {
    return raw
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return null;
}

