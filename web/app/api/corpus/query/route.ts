import { env } from "cloudflare:workers";
import { CHAT_MODEL, emailPrefix, embedTexts } from "../../../lib/corpus";
import { getSessionEmail } from "../../../lib/session";

const TOP_K = 50; // candidates fetched from Vectorize (max 100 without metadata)
const MAX_CHUNKS = 5; // chunks handed to the model
const MAX_QUESTION_CHARS = 500;

const SYSTEM_PROMPT =
  "You are Vakomana Jobs OS, a private assistant for one job seeker. " +
  "Answer the question using ONLY the numbered context excerpts from the user's own documents. " +
  "Cite the excerpts you used like [1]. If the context does not contain the answer, say so plainly. " +
  "Be concise and never invent facts.";

interface ChunkRow {
  vector_id: string;
  document_id: number;
  chunk_index: number;
  content: string;
  filename: string;
}

export async function POST(request: Request) {
  const email = await getSessionEmail(request);
  if (!email) {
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

  const rawQuestion = (body as { question?: unknown } | null)?.question;
  const question = typeof rawQuestion === "string" ? rawQuestion.trim() : "";
  if (!question) {
    return Response.json({ error: "A question is required" }, { status: 400 });
  }
  if (question.length > MAX_QUESTION_CHARS) {
    return Response.json({ error: "Question is too long (max 500 characters)" }, { status: 400 });
  }

  const prefix = await emailPrefix(email);
  const [embedding] = await embedTexts([question]);
  const index = await env.VECTORS.query(embedding, { topK: TOP_K, returnMetadata: "none" });
  // Vectors are namespaced per user, so anything without this user's prefix belongs to someone else.
  const matches = index.matches.filter((match) => match.id.startsWith(`${prefix}-`));

  if (matches.length === 0) {
    return Response.json({
      question,
      answer: null,
      sources: [],
      message:
        "No matching chunks yet. New uploads take up to a minute to become searchable — try again shortly, or upload a document at /corpus first.",
    });
  }

  const placeholders = matches.map(() => "?").join(", ");
  const { results } = await env.DB.prepare(
    `SELECT c.vector_id, c.document_id, c.chunk_index, c.content, d.filename
       FROM corpus_chunks c
       JOIN corpus_documents d ON d.id = c.document_id
      WHERE c.vector_id IN (${placeholders}) AND c.email = ?`,
  )
    .bind(...matches.map((match) => match.id), email)
    .all<ChunkRow>();

  const rowsById = new Map(results.map((row) => [row.vector_id, row]));
  // Join before truncating so stale vectors without stored text cannot crowd out real chunks.
  const sources = matches
    .flatMap((match) => {
      const row = rowsById.get(match.id);
      return row ? [{ ...row, score: match.score }] : [];
    })
    .slice(0, MAX_CHUNKS);

  if (sources.length === 0) {
    return Response.json({
      question,
      answer: null,
      sources: [],
      message: "Vector matches had no stored text. Re-upload the document at /corpus.",
    });
  }

  const context = sources
    .map((source, index) => `[${index + 1}] (${source.filename})\n${source.content}`)
    .join("\n\n");

  let answer: string | null = null;
  let answerError: string | null = null;
  try {
    const result = await env.AI.run(CHAT_MODEL, {
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: `Context excerpts:\n${context}\n\nQuestion: ${question}` },
      ],
      max_tokens: 512,
      temperature: 0.2,
    });
    const text = typeof result === "string" ? result : "response" in result ? result.response : "";
    answer = text.trim() || null;
  } catch (error) {
    answerError = error instanceof Error ? error.message : "Answer generation failed";
  }

  return Response.json({
    question,
    answer,
    answerError,
    sources: sources.map((source) => ({
      documentId: source.document_id,
      filename: source.filename,
      chunkIndex: source.chunk_index,
      score: source.score,
      preview: source.content.slice(0, 400),
    })),
  });
}
