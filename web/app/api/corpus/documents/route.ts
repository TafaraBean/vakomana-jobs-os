import { env } from "cloudflare:workers";
import { graphStats } from "../../../lib/graph";
import { getSessionEmail } from "../../../lib/session";

export async function GET(request: Request) {
  const email = await getSessionEmail(request);
  if (!email) {
    return Response.json(
      { error: "Whitelisted beta session required. Sign in at /gate first." },
      { status: 401 },
    );
  }

  const { results } = await env.DB.prepare(
    `SELECT id, filename, mime_type, size_bytes, char_count, chunk_count, status, error, created_at
     FROM corpus_documents
     WHERE email = ?
     ORDER BY created_at DESC, id DESC
     LIMIT 100`,
  )
    .bind(email)
    .all();

  const graph = await graphStats(email);

  return Response.json(
    { email, documents: results, graph },
    { headers: { "Cache-Control": "no-store" } },
  );
}
