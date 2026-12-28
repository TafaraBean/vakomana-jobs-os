import { env } from "cloudflare:workers";
import { FAST_MODEL } from "../../../lib/corpus";
import { getSessionEmail } from "../../../lib/session";
import {
  CONTRACT_PREFERENCES,
  WORK_MODELS,
  asStringList,
  clampConfidence,
  emptyProfile,
  extractJsonObject,
  getProfileRow,
  rowToProfile,
  upsertProfile,
  type CandidateProfile,
} from "../../../lib/profile";

const MAX_CONTEXT_CHARS = 9000;
const MAX_CHUNKS = 60;

const SYSTEM_PROMPT = [
  "You extract a candidate profile from excerpts of a job seeker's own documents (CV, certificates, transcripts).",
  "Return ONLY a JSON object with this exact shape:",
  '{"full_name": string, "location": string, "salary_expectation": number, "current_ctc": number,',
  '"contract_preference": "permanent"|"contract"|"either"|"", "notice_period_days": number,',
  '"preferred_locations": string[], "work_model": "onsite"|"hybrid"|"remote"|"either"|"",',
  '"skills": string[], "confidence": {field: number}, "evidence": {field: string}}',
  "Rules: use 0, \"\" or [] for anything the excerpts do not state. Never invent a value.",
  "salary_expectation and current_ctc are ZAR per year. notice_period_days is in days.",
  "confidence is 0-1 per field. evidence is a short verbatim quote supporting the value.",
].join(" ");

interface ChunkRow {
  document_id: number;
  chunk_index: number;
  content: string;
  filename: string;
}

function positiveInt(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

export async function POST(request: Request) {
  const email = await getSessionEmail(request);
  if (!email) {
    return Response.json(
      { error: "Whitelisted beta session required. Sign in at /gate first." },
      { status: 401 },
    );
  }

  const { results } = await env.DB.prepare(
    `SELECT c.document_id, c.chunk_index, c.content, d.filename
       FROM corpus_chunks c
       JOIN corpus_documents d ON d.id = c.document_id
      WHERE c.email = ? AND d.status = 'indexed'
      ORDER BY c.document_id DESC, c.chunk_index ASC
      LIMIT ?`,
  )
    .bind(email, MAX_CHUNKS)
    .all<ChunkRow>();

  if (results.length === 0) {
    return Response.json(
      { error: "No indexed documents yet. Upload your CV or certificates at /corpus first." },
      { status: 400 },
    );
  }

  let context = "";
  for (let i = 0; i < results.length; i += 1) {
    const row = results[i];
    const block = `[${i + 1}] (${row.filename} #${row.chunk_index})\n${row.content}\n\n`;
    if (context.length + block.length > MAX_CONTEXT_CHARS) break;
    context += block;
  }

  let rawText = "";
  try {
    const result = await env.AI.run(FAST_MODEL, {
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: `Document excerpts:\n${context}\n\nReturn the JSON profile now.` },
      ],
      response_format: { type: "json_object" },
      max_tokens: 900,
      temperature: 0,
    });
    const text = typeof result === "string" ? result : "response" in result ? result.response : "";
    rawText = typeof text === "string" ? text : text == null ? "" : String(text);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Profiler failed" },
      { status: 502 },
    );
  }

  const extracted = extractJsonObject(rawText);
  if (!extracted) {
    return Response.json(
      { error: "The profiler could not produce a valid JSON profile.", raw: rawText.slice(0, 400) },
      { status: 502 },
    );
  }

  const existing = await getProfileRow(email);
  const profile: CandidateProfile = existing ? rowToProfile(existing) : emptyProfile(email);
  const confidence = (extracted.confidence ?? {}) as Record<string, unknown>;
  const evidence = (extracted.evidence ?? {}) as Record<string, unknown>;
  const filled: string[] = [];

  const record = (field: string) => {
    const quote =
      typeof evidence[field] === "string" ? (evidence[field] as string).slice(0, 300) : undefined;
    const score = clampConfidence(confidence[field]);
    profile.provenance[field] = {
      source: "corpus",
      confidence: score > 0 ? score : 0.6,
      evidence: quote,
    };
    filled.push(field);
  };

  if (!profile.full_name && typeof extracted.full_name === "string" && extracted.full_name.trim()) {
    profile.full_name = extracted.full_name.trim();
    record("full_name");
  }
  if (!profile.location && typeof extracted.location === "string" && extracted.location.trim()) {
    profile.location = extracted.location.trim();
    record("location");
  }
  if (profile.salary_expectation === 0 && positiveInt(extracted.salary_expectation) > 0) {
    profile.salary_expectation = positiveInt(extracted.salary_expectation);
    record("salary_expectation");
  }
  if (profile.current_ctc === 0 && positiveInt(extracted.current_ctc) > 0) {
    profile.current_ctc = positiveInt(extracted.current_ctc);
    record("current_ctc");
  }
  if (profile.notice_period_days === 0) {
    const days = positiveInt(extracted.notice_period_days);
    if (days > 0 && days <= 365) {
      profile.notice_period_days = days;
      record("notice_period_days");
    }
  }
  if (!profile.contract_preference && typeof extracted.contract_preference === "string") {
    const value = extracted.contract_preference.toLowerCase().trim();
    if (value && (CONTRACT_PREFERENCES as readonly string[]).includes(value)) {
      profile.contract_preference = value;
      record("contract_preference");
    }
  }
  if (!profile.work_model && typeof extracted.work_model === "string") {
    const value = extracted.work_model.toLowerCase().trim();
    if (value && (WORK_MODELS as readonly string[]).includes(value)) {
      profile.work_model = value;
      record("work_model");
    }
  }
  if (!profile.preferred_locations) {
    const list = asStringList(extracted.preferred_locations);
    if (list && list.length > 0) {
      profile.preferred_locations = list.join(", ");
      record("preferred_locations");
    }
  }
  if (profile.skills.length === 0) {
    const list = asStringList(extracted.skills);
    if (list && list.length > 0) {
      profile.skills = Array.from(new Set(list));
      record("skills");
    }
  }

  await upsertProfile(profile);
  const saved = await getProfileRow(email);

  return Response.json({
    ok: true,
    filled,
    profile: saved ? rowToProfile(saved) : profile,
    message: filled.length
      ? `Profiler filled ${filled.length} field(s) from your corpus.`
      : "Nothing new to fill — every field the profiler found already has a value.",
  });
}

