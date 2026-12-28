import { env } from "cloudflare:workers";
import { getSessionEmail } from "../../lib/session";
import {
  CONTRACT_PREFERENCES,
  WORK_MODELS,
  asStringList,
  emptyProfile,
  getProfileRow,
  rowToProfile,
  upsertProfile,
  type CandidateProfile,
  type Provenance,
} from "../../lib/profile";

const UNAUTH = "Whitelisted beta session required. Sign in at /gate first.";
const MAX_MONEY = 10_000_000;

function toNonNegativeInt(raw: unknown, max: number): number | null {
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  if (rounded < 0 || rounded > max) return null;
  return rounded;
}

export async function GET(request: Request) {
  const email = await getSessionEmail(request);
  if (!email) return Response.json({ error: UNAUTH }, { status: 401 });

  const row = await getProfileRow(email);
  const kyc = await env.DB.prepare(
    `SELECT full_name, location, kyc_tier, id_type, nqf_level, years_experience,
            languages, driver_license, created_at
       FROM kyc_profiles
      WHERE email = ?
      ORDER BY created_at DESC, id DESC
      LIMIT 1`,
  )
    .bind(email)
    .first();

  return Response.json(
    { email, profile: row ? rowToProfile(row) : null, kyc: kyc ?? null },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function PUT(request: Request) {
  const email = await getSessionEmail(request);
  if (!email) return Response.json({ error: UNAUTH }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (typeof body !== "object" || body === null) {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const raw = body as Record<string, unknown>;

  const existing = await getProfileRow(email);
  const profile: CandidateProfile = existing ? rowToProfile(existing) : emptyProfile(email);
  const provenance: Provenance = { ...profile.provenance };
  const updated: string[] = [];
  const touch = (field: string) => {
    provenance[field] = { source: "manual", confidence: 1 };
    updated.push(field);
  };

  if (typeof raw.full_name === "string") {
    profile.full_name = raw.full_name.trim();
    touch("full_name");
  }
  if (typeof raw.location === "string") {
    profile.location = raw.location.trim();
    touch("location");
  }
  for (const [field, max] of [
    ["salary_expectation", MAX_MONEY],
    ["current_ctc", MAX_MONEY],
    ["notice_period_days", 365],
  ] as const) {
    if (raw[field] === undefined) continue;
    const value = toNonNegativeInt(raw[field], max);
    if (value === null) {
      return Response.json(
        { error: `${field} must be a whole number between 0 and ${max}` },
        { status: 400 },
      );
    }
    profile[field] = value;
    touch(field);
  }
  if (raw.contract_preference !== undefined) {
    const value = String(raw.contract_preference).toLowerCase().trim();
    if (!(CONTRACT_PREFERENCES as readonly string[]).includes(value)) {
      return Response.json(
        { error: "contract_preference must be one of '', permanent, contract, either" },
        { status: 400 },
      );
    }
    profile.contract_preference = value;
    touch("contract_preference");
  }
  if (raw.work_model !== undefined) {
    const value = String(raw.work_model).toLowerCase().trim();
    if (!(WORK_MODELS as readonly string[]).includes(value)) {
      return Response.json(
        { error: "work_model must be one of '', onsite, hybrid, remote, either" },
        { status: 400 },
      );
    }
    profile.work_model = value;
    touch("work_model");
  }
  if (raw.preferred_locations !== undefined) {
    const list = asStringList(raw.preferred_locations);
    if (list === null) {
      return Response.json({ error: "preferred_locations must be a string or string[]" }, { status: 400 });
    }
    profile.preferred_locations = list.join(", ");
    touch("preferred_locations");
  }
  if (raw.skills !== undefined) {
    const list = asStringList(raw.skills);
    if (list === null) {
      return Response.json({ error: "skills must be a string or string[]" }, { status: 400 });
    }
    profile.skills = Array.from(new Set(list));
    touch("skills");
  }

  profile.provenance = provenance;
  await upsertProfile(profile);
  const saved = await getProfileRow(email);

  return Response.json({ ok: true, updated, profile: saved ? rowToProfile(saved) : profile });
}
