import { env } from "cloudflare:workers";
import { FAST_MODEL, aiText } from "../../../lib/corpus";
import { retrieve } from "../../../lib/retrieve";
import { getSessionEmail } from "../../../lib/session";

const MAX_QUESTION_CHARS = 500;

// 8B for factual corpus Q&A (cheap on the neuron budget); 70B stays reserved for
// quality-critical output (Tailor CV/cover polish, Interview prep).
const ANSWER_MODEL = FAST_MODEL;

const SYSTEM_PROMPT = [
  "You are Vakomana Jobs OS, a private assistant for one job seeker.",
  "Answer the question using ONLY the numbered excerpts and the graph facts, which come from the user's own documents.",
  "Cite excerpts like [1] and graph facts like [fact 1].",
  "Each graph fact is tagged EXTRACTED (stated verbatim in a document) or INFERRED (deduced); mention the tag when it affects the answer.",
  "If the context does not contain the answer, say so plainly. Be concise and never invent facts.",
].join(" ");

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

  const retrieval = await retrieve(email, question);

  if (retrieval.chunks.length === 0) {
    return Response.json({
      question,
      answer: null,
      sources: [],
      facts: [],
      message:
        retrieval.vectorMatches === 0
          ? "No matching chunks yet. New uploads take up to a minute to become searchable — try again shortly, or upload a document at /corpus first."
          : "Vector matches had no stored text. Re-upload the document at /corpus.",
    });
  }

  const excerptBlock = retrieval.chunks
    .map(
      (chunk, index) =>
        `[${index + 1}] (${chunk.filename} #${chunk.chunkIndex}${chunk.viaGraph ? ", graph-linked" : ""})\n${chunk.content}`,
    )
    .join("\n\n");

  const factBlock = retrieval.facts
    .map(
      (fact, index) =>
        `[fact ${index + 1}] ${fact.subject} -[${fact.predicate}]-> ${fact.object} ` +
        `(${fact.confidence.toFixed(2)}, ${fact.status}, ${
          fact.hop === 0 ? "stated in a matching excerpt" : "1-hop graph link"
        })${fact.evidence ? ` evidence: "${fact.evidence}"` : ""}`,
    )
    .join("\n");

  let answer: string | null = null;
  let answerError: string | null = null;
  try {
    const result = await env.AI.run(ANSWER_MODEL, {
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content:
            `Excerpts:\n${excerptBlock}\n\n` +
            `Graph facts:\n${factBlock || "(none)"}\n\n` +
            `Question: ${question}`,
        },
      ],
      max_tokens: 512,
      temperature: 0.2,
    });
    answer = aiText(result).trim() || null;
  } catch (error) {
    answerError = error instanceof Error ? error.message : "Answer generation failed";
  }

  return Response.json({
    question,
    answer,
    answerError,
    sources: retrieval.chunks.map((chunk, index) => ({
      index: index + 1,
      documentId: chunk.documentId,
      filename: chunk.filename,
      chunkIndex: chunk.chunkIndex,
      vectorScore: chunk.vectorScore,
      rerankScore: chunk.rerankScore,
      viaGraph: chunk.viaGraph,
      preview: chunk.content.slice(0, 400),
    })),
    facts: retrieval.facts.map((fact, index) => ({ index: index + 1, ...fact })),
    retrieval: {
      vectorMatches: retrieval.vectorMatches,
      reranked: retrieval.reranked,
      graphChunks: retrieval.graphChunkIds.length,
    },
  });
}
