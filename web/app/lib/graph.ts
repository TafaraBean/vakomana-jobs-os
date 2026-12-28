import { env } from "cloudflare:workers";
import { FAST_MODEL, aiText } from "./corpus";
import { clampConfidence } from "./profile";

// Phase 1b: GraphRAG-lite entity graph over the personal corpus. One 8B
// JSON-mode extraction pass per document against closed vocabularies (so the
// output validates), and every edge pinned to the chunk it came from with an
// honesty tag: confidence (0-1), status EXTRACTED | INFERRED, evidence quote.
//
// Wire format: the 8B returns a flat `facts` array (one triple per line). The
// nested entities/relations shape from PLAN §3 made the small model loop over
// entity ids until it ran out of output tokens, so the nodes are derived here
// from the (type, name) pairs each fact carries — the stored graph is still
// corpus_entities + corpus_relations.

export const ENTITY_TYPES = [
  "PERSON",
  "SKILL",
  "QUALIFICATION",
  "CERTIFICATION",
  "INSTITUTION",
  "EMPLOYER",
  "ROLE",
  "DOMAIN",
  "PROJECT",
  "ACHIEVEMENT",
  "LANGUAGE",
  "LOCATION",
] as const;

export const PREDICATES = [
  "EARNED",
  "FROM",
  "HAS_CERTIFICATION",
  "HAS_SKILL",
  "USED",
  "WORKED_AT",
  "HELD_ROLE",
  "ROLE_AT",
  "ACHIEVED",
  "INVOLVED_IN",
  "IN_DOMAIN",
  "SPEAKS",
  "LOCATED_IN",
  "SEEKING",
] as const;

export const SELF_ID = "self";

// Validation ceilings. What we actually ask the 8B for is smaller, so the reply
// fits inside the output-token budget.
const MAX_ENTITIES = 30;
const MAX_RELATIONS = 36;
const ASK_FACTS = 16;
const MAX_CHUNKS = 24;
const MAX_CONTEXT_CHARS = 9000;
const MAX_NAME_CHARS = 120;
const MAX_EVIDENCE_CHARS = 300;
const MAX_ATTRIBUTE_KEYS = 6;
const MAX_ATTRIBUTE_CHARS = 120;
const INSERT_BATCH = 50;

type Attributes = Record<string, string | number | boolean>;

const SYSTEM_PROMPT = [
  "You extract knowledge-graph facts from excerpts of ONE document belonging to a job seeker.",
  "Return ONLY a JSON object of this exact shape:",
  '{"facts":[{"subject":"self","subject_type":"PERSON","predicate":"HAS_SKILL","object":"SQL",' +
    '"object_type":"SKILL","confidence":0.9,"status":"EXTRACTED","evidence":"verbatim quote","chunk":0}]}',
  `Allowed object_type values: ${ENTITY_TYPES.join(", ")}.`,
  `Allowed predicates: ${PREDICATES.join(", ")}.`,
  "Use \"self\" as the subject for facts about the document owner — never the owner's name.",
  "Use another subject when a role, qualification or project is the subject, for example a qualification -FROM-> the institution that awarded it, or a role -USED-> a skill its description mentions.",
  "confidence is 0-1. status is EXTRACTED when the excerpt states it verbatim, INFERRED when you deduced it.",
  "evidence is a short verbatim quote (at most 15 words) and chunk is the excerpt number it came from.",
  `Return at most ${ASK_FACTS} facts. Never repeat a fact. Output nothing except the JSON object.`,
].join(" ");

export interface GraphChunkInput {
  chunkIndex: number;
  content: string;
}

export interface ExtractedEntity {
  id: string;
  type: string;
  name: string;
  normalisedName: string;
  attributes: Attributes;
}

export interface ExtractedRelation {
  subject: string;
  predicate: string;
  object: string;
  attributes: Attributes;
  confidence: number;
  status: "EXTRACTED" | "INFERRED";
  evidence: string;
  chunkIndex: number | null;
}

export interface GraphExtraction {
  entities: ExtractedEntity[];
  relations: ExtractedRelation[];
}

export interface GraphStoreResult {
  entities: number;
  relations: number;
  skipped: number;
}

/** Lowercase, punctuation-stripped key so "SQL" and "sql " merge into one node. */
export function normaliseEntityName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9+#./ -]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanAttributes(value: unknown): Attributes {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Attributes = {};
  for (const [rawKey, rawValue] of Object.entries(value as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_ATTRIBUTE_KEYS) break;
    const key = rawKey.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").slice(0, 40);
    if (!key) continue;
    if (typeof rawValue === "boolean") {
      out[key] = rawValue;
    } else if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
      out[key] = rawValue;
    } else if (typeof rawValue === "string" && rawValue.trim()) {
      out[key] = rawValue.trim().slice(0, MAX_ATTRIBUTE_CHARS);
    }
  }
  return out;
}

/**
 * Collect every complete object inside `"<key>": [ … ]`, tolerating a reply
 * that was truncated (or fenced) by parsing items one at a time.
 */
export function parseJsonArrayItems(raw: string, key: string): Record<string, unknown>[] {
  const items: Record<string, unknown>[] = [];
  if (!raw) return items;

  const keyIndex = raw.indexOf(`"${key}"`);
  if (keyIndex === -1) return items;
  const start = raw.indexOf("[", keyIndex);
  if (start === -1) return items;

  let cursor = start + 1;
  while (cursor < raw.length) {
    while (cursor < raw.length && raw[cursor] !== "{" && raw[cursor] !== "]") cursor += 1;
    if (cursor >= raw.length || raw[cursor] === "]") break;

    const objectStart = cursor;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;

    for (let i = objectStart; i < raw.length; i += 1) {
      const ch = raw[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end === -1) break; // truncated mid-object

    try {
      const parsed = JSON.parse(raw.slice(objectStart, end + 1)) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        items.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Skip a malformed item and keep scanning.
    }
    cursor = end + 1;
  }

  return items;
}

/**
 * Pick the excerpt a relation came from: trust the model's `chunk` when it names
 * a chunk we sent, otherwise fall back to the excerpt with the strongest word
 * overlap with the evidence quote.
 */
function pickChunkIndex(value: unknown, evidence: string, chunks: GraphChunkInput[]): number | null {
  if (chunks.length === 0) return null;
  const claimed = typeof value === "number" ? value : Number(value);
  if (Number.isInteger(claimed) && chunks.some((chunk) => chunk.chunkIndex === claimed)) {
    return claimed;
  }

  const words = new Set(evidence.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
  let best = chunks[0];
  let bestScore = -1;
  for (const chunk of chunks) {
    const haystack = chunk.content.toLowerCase();
    let score = 0;
    for (const word of words) {
      if (haystack.includes(word)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = chunk;
    }
  }
  return best.chunkIndex;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Validate the flat `facts` reply and derive the nodes it refers to. */
export function parseExtraction(rawText: string, chunks: GraphChunkInput[]): GraphExtraction | null {
  const facts = parseJsonArrayItems(rawText, "facts");
  if (facts.length === 0) return null;

  const entities = new Map<string, ExtractedEntity>();
  const relations: ExtractedRelation[] = [];
  const seen = new Set<string>();

  const addEntity = (type: string, name: string): string | null => {
    const label = name.slice(0, MAX_NAME_CHARS);
    if (!label) return null;
    if (label.toLowerCase() === SELF_ID) {
      if (!entities.has(SELF_ID)) {
        entities.set(SELF_ID, {
          id: SELF_ID,
          type: "PERSON",
          name: SELF_ID,
          normalisedName: SELF_ID,
          attributes: {},
        });
      }
      return SELF_ID;
    }
    if (!(ENTITY_TYPES as readonly string[]).includes(type)) return null;
    const normalisedName = normaliseEntityName(label);
    if (!normalisedName) return null;
    const id = `${type.toLowerCase()}:${normalisedName}`;
    if (!entities.has(id)) {
      entities.set(id, { id, type, name: label, normalisedName, attributes: {} });
    }
    return id;
  };

  for (const fact of facts.slice(0, MAX_RELATIONS * 3)) {
    const predicate = text(fact.predicate).toUpperCase();
    if (!(PREDICATES as readonly string[]).includes(predicate)) continue;

    const subjectName = text(fact.subject) || SELF_ID;
    const rawSubjectType = text(fact.subject_type).toUpperCase();
    const subjectIsSelf = subjectName.toLowerCase() === SELF_ID;
    const subjectType = subjectIsSelf
      ? "PERSON"
      : (ENTITY_TYPES as readonly string[]).includes(rawSubjectType)
        ? rawSubjectType
        : "ROLE";

    const objectType = text(fact.object_type).toUpperCase();
    const objectName = text(fact.object);
    // The corpus belongs to one person: `self` is the only PERSON node, so an
    // edge pointing at another PERSON is the model misreading the transcript.
    if (objectType === "PERSON" && objectName.toLowerCase() !== SELF_ID) continue;

    const subjectId = addEntity(subjectType, subjectName);
    const objectId = addEntity(objectType, objectName);
    if (!subjectId || !objectId) continue;

    const key = `${subjectId}|${predicate}|${objectId}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const status = text(fact.status).toUpperCase() === "INFERRED" ? "INFERRED" : "EXTRACTED";
    const claimed = clampConfidence(fact.confidence);
    const evidence = text(fact.evidence);
    relations.push({
      subject: subjectId,
      predicate,
      object: objectId,
      attributes: cleanAttributes(fact.attributes),
      confidence: claimed > 0 ? claimed : status === "INFERRED" ? 0.6 : 0.8,
      status,
      evidence: evidence.slice(0, MAX_EVIDENCE_CHARS),
      chunkIndex: pickChunkIndex(fact.chunk, evidence, chunks),
    });
    if (relations.length >= MAX_RELATIONS) break;
  }

  if (relations.length === 0) return null;
  return { entities: Array.from(entities.values()).slice(0, MAX_ENTITIES), relations };
}

/**
 * One batched 8B JSON-mode extraction pass over a document's chunks. Returns
 * null when there is nothing to send; throws with the raw reply excerpt when
 * the model produces nothing usable, so the caller can surface the reason.
 */
export async function extractGraph(chunks: GraphChunkInput[]): Promise<GraphExtraction | null> {
  if (chunks.length === 0) return null;

  const used: GraphChunkInput[] = [];
  let context = "";
  for (const chunk of chunks.slice(0, MAX_CHUNKS)) {
    const block = `[chunk ${chunk.chunkIndex}]\n${chunk.content}\n\n`;
    if (context.length + block.length > MAX_CONTEXT_CHARS) break;
    context += block;
    used.push(chunk);
  }
  if (used.length === 0) return null;

  const result = await env.AI.run(FAST_MODEL, {
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: `Document excerpts:\n${context}\nReturn the JSON facts now.` },
    ],
    response_format: { type: "json_object" },
    max_tokens: 1280,
    temperature: 0,
  });

  const raw = aiText(result);
  if (!raw) throw new Error("Graph extractor returned an empty reply");

  const extraction = parseExtraction(raw, used);
  if (extraction) return extraction;

  // A valid but empty `facts` array means the document simply holds no graph
  // material (an ID scan, a blank form) — that is not an extraction failure.
  if (/"facts"\s*:\s*\[\s*\]/.test(raw)) return { entities: [], relations: [] };

  throw new Error(
    `Graph extractor produced no usable facts (${raw.length} chars): ${raw.slice(0, 200)}`,
  );
}

/** Insert-or-merge one node and return its row id (0 when the write failed). */
async function upsertEntity(
  email: string,
  documentId: number,
  type: string,
  name: string,
  normalisedName: string,
  attributes: Attributes,
): Promise<number> {
  await env.DB.prepare(
    `INSERT INTO corpus_entities (email, document_id, type, name, normalised_name, attributes)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(email, type, normalised_name) DO UPDATE SET
       attributes = CASE
         WHEN excluded.attributes <> '{}' THEN excluded.attributes
         ELSE corpus_entities.attributes
       END`,
  )
    .bind(email, documentId, type, name, normalisedName, JSON.stringify(attributes))
    .run();

  const row = await env.DB.prepare(
    `SELECT id FROM corpus_entities WHERE email = ? AND type = ? AND normalised_name = ?`,
  )
    .bind(email, type, normalisedName)
    .first<{ id: number }>();
  return Number(row?.id ?? 0);
}

/** Persist an extraction for one document. Re-running it is idempotent. */
export async function storeGraph(
  email: string,
  documentId: number,
  extraction: GraphExtraction,
  chunkIdsByIndex: Map<number, number>,
): Promise<GraphStoreResult> {
  const entityIds = new Map<string, number>();
  const selfId = await upsertEntity(email, documentId, "PERSON", SELF_ID, SELF_ID, {});
  if (selfId > 0) entityIds.set(SELF_ID, selfId);

  for (const entity of extraction.entities) {
    const id = await upsertEntity(
      email,
      documentId,
      entity.type,
      entity.name,
      entity.normalisedName,
      entity.attributes,
    );
    if (id > 0) entityIds.set(entity.id, id);
  }

  const statements: D1PreparedStatement[] = [];
  let skipped = 0;
  for (const relation of extraction.relations) {
    const subjectId = entityIds.get(relation.subject);
    const objectId = entityIds.get(relation.object);
    if (!subjectId || !objectId) {
      skipped += 1;
      continue;
    }
    const chunkId =
      relation.chunkIndex == null ? null : (chunkIdsByIndex.get(relation.chunkIndex) ?? null);
    statements.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO corpus_relations
           (email, document_id, subject_id, predicate, object_id, attributes,
            confidence, status, evidence_chunk_id, evidence)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        email,
        documentId,
        subjectId,
        relation.predicate,
        objectId,
        JSON.stringify(relation.attributes),
        relation.confidence,
        relation.status,
        chunkId,
        relation.evidence || null,
      ),
    );
  }

  let relations = 0;
  for (let i = 0; i < statements.length; i += INSERT_BATCH) {
    const results = await env.DB.batch(statements.slice(i, i + INSERT_BATCH));
    for (const result of results) {
      relations += Number(result.meta?.changes ?? 0);
    }
  }

  return { entities: entityIds.size, relations, skipped };
}

/** Drop a document's edges, then any node no remaining edge points at. */
export async function deleteDocumentGraph(email: string, documentId: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM corpus_relations WHERE email = ? AND document_id = ?`).bind(
      email,
      documentId,
    ),
    env.DB.prepare(
      `DELETE FROM corpus_entities
        WHERE email = ? AND document_id = ?
          AND id NOT IN (
            SELECT subject_id FROM corpus_relations
            UNION
            SELECT object_id FROM corpus_relations
          )`,
    ).bind(email, documentId),
  ]);
}

export async function graphStats(
  email: string,
): Promise<{ entities: number; relations: number; inferred: number }> {
  const row = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM corpus_entities WHERE email = ?) AS entities,
       (SELECT COUNT(*) FROM corpus_relations WHERE email = ?) AS relations,
       (SELECT COUNT(*) FROM corpus_relations WHERE email = ? AND status = 'INFERRED') AS inferred`,
  )
    .bind(email, email, email)
    .first<{ entities: number; relations: number; inferred: number }>();
  return {
    entities: Number(row?.entities ?? 0),
    relations: Number(row?.relations ?? 0),
    inferred: Number(row?.inferred ?? 0),
  };
}
