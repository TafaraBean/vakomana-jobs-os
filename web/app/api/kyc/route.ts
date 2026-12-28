import { env } from "cloudflare:workers";
import { getSessionEmail, normaliseEmail } from "../../lib/session";

interface KycInput {
  full_name: string;
  email: string;
  location: string;
  kyc_tier: number;
  id_type: string;
  nqf_level: number;
  years_experience: number;
  languages: string;
  driver_license: "yes" | "no";
}

const ID_TYPES = new Set(["sa_id", "zim_passport", "asylum_permit", "other"]);

function parseKycInput(body: unknown): { value?: KycInput; error?: string } {
  if (typeof body !== "object" || body === null) {
    return { error: "Invalid JSON body" };
  }
  const raw = body as Record<string, unknown>;

  const full_name = typeof raw.full_name === "string" ? raw.full_name.trim() : "";
  const email = typeof raw.email === "string" ? raw.email.trim() : "";
  const location = typeof raw.location === "string" ? raw.location.trim() : "";
  const id_type = typeof raw.id_type === "string" ? raw.id_type : "";
  const languages = typeof raw.languages === "string" ? raw.languages.trim() : "";
  const kyc_tier = Number(raw.kyc_tier);
  const nqf_level = Number(raw.nqf_level ?? 0);
  const years_experience = Number(raw.years_experience ?? 0);
  const driver_license: "yes" | "no" = raw.driver_license === "yes" ? "yes" : "no";

  if (!full_name) return { error: "full_name is required" };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return { error: "a valid email is required" };
  }
  if (!location) return { error: "location is required" };
  if (![1, 2, 3, 4].includes(kyc_tier)) {
    return { error: "kyc_tier must be 1-4" };
  }
  if (!ID_TYPES.has(id_type)) {
    return { error: "id_type must be one of sa_id, zim_passport, asylum_permit, other" };
  }
  if (!Number.isInteger(nqf_level) || nqf_level < 0 || nqf_level > 10) {
    return { error: "nqf_level must be 0-10" };
  }
  if (!Number.isInteger(years_experience) || years_experience < 0 || years_experience > 60) {
    return { error: "years_experience must be 0-60" };
  }

  return {
    value: {
      full_name,
      email,
      location,
      kyc_tier,
      id_type,
      nqf_level,
      years_experience,
      languages,
      driver_license,
    },
  };
}

export async function GET(request: Request) {
  const sessionEmail = await getSessionEmail(request);
  if (!sessionEmail) {
    return Response.json(
      { error: "Whitelisted beta session required. Sign in at /gate first." },
      { status: 401 },
    );
  }

  const { results } = await env.DB.prepare(
    `SELECT id, full_name, email, location, kyc_tier, id_type, nqf_level,
            years_experience, languages, driver_license, created_at
     FROM kyc_profiles
     WHERE email = ?
     ORDER BY created_at DESC, id DESC
     LIMIT 50`,
  )
    .bind(sessionEmail)
    .all();

  return Response.json({ profiles: results }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const sessionEmail = await getSessionEmail(request);
  if (!sessionEmail) {
    return Response.json(
      { error: "Whitelisted beta session required. Sign in at /gate first." },
      { status: 401 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = parseKycInput(body);
  if (parsed.error || !parsed.value) {
    return Response.json({ error: parsed.error ?? "Invalid input" }, { status: 400 });
  }

  // A profile always belongs to the signed-in beta account, never to an
  // arbitrary email typed into the form.
  const v = { ...parsed.value, email: sessionEmail };
  const submittedEmail = normaliseEmail((body as { email?: unknown }).email);
  if (submittedEmail && submittedEmail !== sessionEmail) {
    return Response.json(
      { error: `Email must match the signed-in beta account (${sessionEmail}).` },
      { status: 400 },
    );
  }
  const result = await env.DB.prepare(
    `INSERT INTO kyc_profiles
       (full_name, email, location, kyc_tier, id_type, nqf_level, years_experience, languages, driver_license)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      v.full_name,
      v.email,
      v.location,
      v.kyc_tier,
      v.id_type,
      v.nqf_level,
      v.years_experience,
      v.languages,
      v.driver_license,
    )
    .run();

  return Response.json({ ok: true, id: result.meta.last_row_id }, { status: 201 });
}

// Phase 1a: PUT upserts the latest KYC profile for the signed-in account
// instead of appending a new history row.
export async function PUT(request: Request) {
  const sessionEmail = await getSessionEmail(request);
  if (!sessionEmail) {
    return Response.json(
      { error: "Whitelisted beta session required. Sign in at /gate first." },
      { status: 401 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = parseKycInput(body);
  if (parsed.error || !parsed.value) {
    return Response.json({ error: parsed.error ?? "Invalid input" }, { status: 400 });
  }

  const v = { ...parsed.value, email: sessionEmail };
  const submittedEmail = normaliseEmail((body as { email?: unknown }).email);
  if (submittedEmail && submittedEmail !== sessionEmail) {
    return Response.json(
      { error: `Email must match the signed-in beta account (${sessionEmail}).` },
      { status: 400 },
    );
  }

  const existing = await env.DB.prepare(
    `SELECT id FROM kyc_profiles WHERE email = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
  )
    .bind(sessionEmail)
    .first<{ id: number }>();

  if (existing) {
    await env.DB.prepare(
      `UPDATE kyc_profiles
          SET full_name = ?, location = ?, kyc_tier = ?, id_type = ?, nqf_level = ?,
              years_experience = ?, languages = ?, driver_license = ?
        WHERE id = ?`,
    )
      .bind(
        v.full_name,
        v.location,
        v.kyc_tier,
        v.id_type,
        v.nqf_level,
        v.years_experience,
        v.languages,
        v.driver_license,
        existing.id,
      )
      .run();
    return Response.json({ ok: true, id: existing.id, updated: true });
  }

  const result = await env.DB.prepare(
    `INSERT INTO kyc_profiles
       (full_name, email, location, kyc_tier, id_type, nqf_level, years_experience, languages, driver_license)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      v.full_name,
      v.email,
      v.location,
      v.kyc_tier,
      v.id_type,
      v.nqf_level,
      v.years_experience,
      v.languages,
      v.driver_license,
    )
    .run();

  return Response.json({ ok: true, id: result.meta.last_row_id, updated: false }, { status: 201 });
}
