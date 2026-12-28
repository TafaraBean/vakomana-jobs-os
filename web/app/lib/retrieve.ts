import { env } from "cloudflare:workers";
import { emailPrefix, embedTexts } from "./corpus";

// Phase 1c: retrieval v2 — hybrid vector + graph retrieval over the personal
// corpus. Shared by corpus chat, Tailor, Advisor, Interview and Upskilling so
// every agent sees the same evidence with the same honesty tags.
//
// 1. embed question -> Vectorize topK 50 -> filter to this user's prefix
// 2. join the matched vectors to corpus_chunks -> seed chunks (top 5)
// 3. seed relations = corpus_relations whose evidence_chunk_id is a seed chunk
// 4. graph expand 1 hop through corpus_relations -> related chunks
// 5. rerank the candidate chunks with bge-reranker-base -> top 6

export const RERANK_MODEL = "@cf/baai/bge-reranker-base";

const VECTOR_TOP_K = 50;
const SEED_CHUNKS = 5;
const MAX_CHUNKS = 6;
const MAX_GRAPH_CHUNKS = 5;
const MAX_FACTS = 12;
const SEED_RELATIONS = 40;
const EXPAND_ENTITIES = 25;

export interface RetrievedChunk {
  chunkId: number;
  documentId: number;
  filename: string;
  chunkIndex: number;
  content: string;
  vectorScore: number;
  rerankScore: number | null;
  viaGraph: boolean;
}

export interface GraphFact {
  subject: string;
  subjectType: string;
  predicate: string;
  object: string;
  objectType: string;
  confidence: number;
  status: string;
  evidence: string | null;
  evidenceChunkId: number | null;
  documentId: number;
  hop: 0 | 1;
}

export interface RetrievalResult {
  chunks: RetrievedChunk[];
  facts: GraphFact[];
  vectorMatches: number;
  seedChunkIds: number[];
  graphChunkIds: number[];
  reranked: boolean;
}

interface ChunkRow {
  id: number;
  vector_id: string;
  document_id: number;
  chunk_index: number;
  content: string;
  filename: string;
}

interface ChunkNoVectorRow {
  id: number;
  document_id: number;
  chunk_index: number;
  content: string;
  filename: string;
}

interface RelationRow {
  id: number;
  subject_id: number;
  object_id: number;
  predicate: string;
  confidence: number;
  status: string;
  evidence: string | null;
  evidence_chunk_id: number | null;
  document_id: number;
  subject: string;
  subject_type: string;
  object: string;
  object_type: string;
}

const RELATION_SELECT = `SELECT r.id, r.subject_id, r.object_id, r.predicate, r.confidence, r.status,
       r.evidence, r.evidence_chunk_id, r.document_id,
       s.name AS subject, s.type AS subject_type,
       o.name AS object, o.type AS object_type
  FROM corpus_relations r
  JOIN corpus_entities s ON s.id = r.subject_id
  JOIN corpus_entities o ON o.id = r.object_id`;

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function toFact(row: RelationRow, hop: 0 | 1): GraphFact {
  return {
    subject: row.subject,
    subjectType: row.subject_type,
    predicate: row.predicate,
    object: row.object,
    objectType: row.object_type,
    confidence: Number(row.confidence) || 0,
    status: row.status,
    evidence: row.evidence ?? null,
    evidenceChunkId: row.evidence_chunk_id == null ? null : Number(row.evidence_chunk_id),
    documentId: Number(row.document_id),
    hop,
  };
}

function factKey(fact: GraphFact): string {
  return `${fact.subject}|${fact.predicate}|${fact.object}`;
}

/** Seed relations from the matched chunks, then one hop out along the graph. */
async function graphFacts(
  email: string,
  seedChunkIds: number[],
): Promise<{ facts: GraphFact[]; graphChunkIds: number[] }> {
  if (seedChunkIds.length === 0) return { facts: [], graphChunkIds: [] };

  const seedRows = (
    await env.DB.prepare(
      `${RELATION_SELECT}
        WHERE r.email = ? AND r.evidence_chunk_id IN (${placeholders(seedChunkIds.length)})
        ORDER BY r.confidence DESC, r.id DESC
        LIMIT ?`,
    )
      .bind(email, ...seedChunkIds, SEED_RELATIONS)
      .all<RelationRow>()
  ).results;

  const entityIds = Array.from(
    new Set(seedRows.flatMap((row) => [Number(row.subject_id), Number(row.object_id)])),
  ).slice(0, EXPAND_ENTITIES);

  let expanded: RelationRow[] = [];
  if (entityIds.length > 0) {
    const seedIds = seedRows.map((row) => Number(row.id));
    const exclude = seedIds.length > 0 ? `AND r.id NOT IN (${placeholders(seedIds.length)})` : "";
    const entityMarks = placeholders(entityIds.length);
    expanded = (
      await env.DB.prepare(
        `${RELATION_SELECT}
          WHERE r.email = ?
            AND (r.subject_id IN (${entityMarks}) OR r.object_id IN (${entityMarks}))
            ${exclude}
          ORDER BY r.confidence DESC, r.id DESC
          LIMIT ?`,
      )
        .bind(email, ...entityIds, ...entityIds, ...seedIds, MAX_FACTS)
        .all<RelationRow>()
    ).results;
  }

  const byKey = new Map<string, GraphFact>();
  for (const row of seedRows) {
    const fact = toFact(row, 0);
    const key = factKey(fact);
    const existing = byKey.get(key);
    if (!existing || existing.confidence < fact.confidence) byKey.set(key, fact);
  }
  for (const row of expanded) {
    const fact = toFact(row, 1);
    const key = factKey(fact);
    if (!byKey.has(key)) byKey.set(key, fact);
  }

  const facts = Array.from(byKey.values())
    .sort((a, b) => a.hop - b.hop || b.confidence - a.confidence)
    .slice(0, MAX_FACTS);

  const graphChunkIds = Array.from(
    new Set(
      facts
        .map((fact) => fact.evidenceChunkId)
        .filter((id): id is number => id != null && !seedChunkIds.includes(id)),
    ),
  ).slice(0, MAX_GRAPH_CHUNKS);

  return { facts, graphChunkIds };
}

interface RerankInput {
  query: string;
  top_k: number;
  contexts: { text: string }[];
}

interface RerankOutput {
  response?: { id?: number; score?: number }[];
}

async function rerankChunks(
  question: string,
  candidates: RetrievedChunk[],
): Promise<{ chunks: RetrievedChunk[]; reranked: boolean }> {
  if (candidates.length <= 1) {
    return { chunks: candidates.slice(0, MAX_CHUNKS), reranked: false };
  }

  const input: RerankInput = {
    query: question,
    top_k: Math.min(MAX_CHUNKS, candidates.length),
    contexts: candidates.map((chunk) => ({ text: chunk.content })),
  };

  try {
    // The generated binding type for this model omits `query`, so assert the shape.
    const result = (await env.AI.run(
      RERANK_MODEL,
      input as unknown as Ai_Cf_Baai_Bge_Reranker_Base_Input,
    )) as unknown as RerankOutput;

    const byIndex = new Map<number, number>();
    for (const entry of result?.response ?? []) {
      if (typeof entry.id === "number" && typeof entry.score === "number") {
        byIndex.set(entry.id, entry.score);
      }
    }
    if (byIndex.size === 0) throw new Error("Reranker returned no usable scores");

    const scored = candidates.map((chunk, position) => ({
      chunk: { ...chunk, rerankScore: byIndex.get(position) ?? null },
      position,
    }));
    scored.sort((a, b) => {
      if (a.chunk.rerankScore == null && b.chunk.rerankScore == null) return a.position - b.position;
      if (a.chunk.rerankScore == null) return 1;
      if (b.chunk.rerankScore == null) return -1;
      return b.chunk.rerankScore - a.chunk.rerankScore;
    });

    return { chunks: scored.slice(0, MAX_CHUNKS).map((entry) => entry.chunk), reranked: true };
  } catch {
    // Reranking is an optimisation; fall back to vector order when it fails.
    return { chunks: candidates.slice(0, MAX_CHUNKS), reranked: false };
  }
}

/** Hybrid retrieval over one user's corpus: vector seeds + 1-hop graph + rerank. */
export async function retrieve(email: string, question: string): Promise<RetrievalResult> {
  const empty: RetrievalResult = {
    chunks: [],
    facts: [],
    vectorMatches: 0,
    seedChunkIds: [],
    graphChunkIds: [],
    reranked: false,
  };

  const prefix = await emailPrefix(email);
  const [embedding] = await embedTexts([question]);
  const index = await env.VECTORS.query(embedding, { topK: VECTOR_TOP_K, returnMetadata: "none" });
  // Vectors are namespaced per user, so anything without this user's prefix belongs to someone else.
  const matches = index.matches.filter((match) => match.id.startsWith(`${prefix}-`));
  if (matches.length === 0) return empty;

  const { results } = await env.DB.prepare(
    `SELECT c.id, c.vector_id, c.document_id, c.chunk_index, c.content, d.filename
       FROM corpus_chunks c
       JOIN corpus_documents d ON d.id = c.document_id
      WHERE c.vector_id IN (${placeholders(matches.length)}) AND c.email = ?`,
  )
    .bind(...matches.map((match) => match.id), email)
    .all<ChunkRow>();

  const rowsById = new Map(results.map((row) => [row.vector_id, row]));
  // Join before truncating so stale vectors without stored text cannot crowd out real chunks.
  const ordered = matches.flatMap((match) => {
    const row = rowsById.get(match.id);
    return row ? [{ row, score: match.score }] : [];
  });
  if (ordered.length === 0) return { ...empty, vectorMatches: matches.length };

  const seed = ordered.slice(0, SEED_CHUNKS);
  const seedChunkIds = seed.map((entry) => Number(entry.row.id));

  const { facts, graphChunkIds } = await graphFacts(email, seedChunkIds);

  const candidates: RetrievedChunk[] = seed.map((entry) => ({
    chunkId: Number(entry.row.id),
    documentId: Number(entry.row.document_id),
    filename: entry.row.filename,
    chunkIndex: Number(entry.row.chunk_index),
    content: entry.row.content,
    vectorScore: Number(entry.score) || 0,
    rerankScore: null,
    viaGraph: false,
  }));

  const known = new Set(candidates.map((chunk) => chunk.chunkId));
  const extraIds = graphChunkIds.filter((id) => !known.has(id));
  if (extraIds.length > 0) {
    const rows = await env.DB.prepare(
      `SELECT c.id, c.document_id, c.chunk_index, c.content, d.filename
         FROM corpus_chunks c
         JOIN corpus_documents d ON d.id = c.document_id
        WHERE c.email = ? AND c.id IN (${placeholders(extraIds.length)})
        ORDER BY c.chunk_index ASC`,
    )
      .bind(email, ...extraIds)
      .all<ChunkNoVectorRow>();

    for (const row of rows.results) {
      candidates.push({
        chunkId: Number(row.id),
        documentId: Number(row.document_id),
        filename: row.filename,
        chunkIndex: Number(row.chunk_index),
        content: row.content,
        vectorScore: 0,
        rerankScore: null,
        viaGraph: true,
      });
    }
  }

  const { chunks, reranked } = await rerankChunks(question, candidates);

  return {
    chunks,
    facts,
    vectorMatches: matches.length,
    seedChunkIds,
    graphChunkIds,
    reranked,
  };
}
