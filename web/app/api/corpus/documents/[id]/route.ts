import { env } from "cloudflare:workers";
import { deleteDocument, indexDocument } from "../../../../lib/indexing";
import { getSessionEmail } from "../../../../lib/session";

const NO_STORE = { "Cache-Control": "no-store" };

interface DocumentRow {
  id: number;
  filename: string;
  r2_key: string;
  mime_type: string;
}

/** Parse the `[id]` segment — vinext may hand us a promise or a plain object. */
async function readDocumentId(context: {
  params: Promise<{ id: string }> | { id: string };
}): Promise<number> {
  const params = await context.params;
  const id = Number(params?.id);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

/**
 * Re-index one document from its stored original (the "retry" action for a
 * document stuck in `error`, and the way to rebuild the entity graph for a
 * document indexed before Phase 1b). Lives on the collection item rather than
 * `/retry` because this vinext build does not dispatch POST to nested
 * dynamic-then-static routes.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> | { id: string } },
) {
  const email = await getSessionEmail(request);
  if (!email) {
    return Response.json(
      { error: "Whitelisted beta session required. Sign in at /gate first." },
      { status: 401 },
    );
  }

  const documentId = await readDocumentId(context);
  if (!documentId) return Response.json({ error: "Invalid document id" }, { status: 400 });

  const document = await env.DB.prepare(
    `SELECT id, filename, r2_key, mime_type FROM corpus_documents WHERE id = ? AND email = ?`,
  )
    .bind(documentId, email)
    .first<DocumentRow>();
  if (!document) return Response.json({ error: "Document not found" }, { status: 404 });

  const object = await env.CORPUS.get(document.r2_key);
  if (!object) {
    const message = "Original file is missing from storage — re-upload it at /corpus";
    await env.DB.prepare(`UPDATE corpus_documents SET status = 'error', error = ? WHERE id = ?`)
      .bind(message, documentId)
      .run();
    return Response.json({ error: message }, { status: 409, headers: NO_STORE });
  }

  const bytes = new Uint8Array(await object.arrayBuffer());

  try {
    const result = await indexDocument({
      email,
      documentId,
      filename: document.filename,
      bytes,
      mimeType: document.mime_type || object.httpMetadata?.contentType || "",
    });
    return Response.json(
      {
        ok: true,
        document: {
          id: documentId,
          filename: document.filename,
          status: "indexed",
          chars: result.chars,
          chunks: result.chunks,
          entities: result.graph.entities,
          relations: result.graph.relations,
          graphError: result.graphError,
          ocrUsed: result.ocrUsed,
          ocrError: result.ocrError,
        },
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Re-indexing failed";
    await env.DB.prepare(`UPDATE corpus_documents SET status = 'error', error = ? WHERE id = ?`)
      .bind(message, documentId)
      .run();
    return Response.json(
      {
        error: message,
        document: { id: documentId, filename: document.filename, status: "error" },
      },
      { status: 500, headers: NO_STORE },
    );
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> | { id: string } },
) {
  const email = await getSessionEmail(request);
  if (!email) {
    return Response.json(
      { error: "Whitelisted beta session required. Sign in at /gate first." },
      { status: 401 },
    );
  }

  const documentId = await readDocumentId(context);
  if (!documentId) return Response.json({ error: "Invalid document id" }, { status: 400 });

  const document = await env.DB.prepare(
    `SELECT id, filename, r2_key FROM corpus_documents WHERE id = ? AND email = ?`,
  )
    .bind(documentId, email)
    .first<DocumentRow>();
  if (!document) return Response.json({ error: "Document not found" }, { status: 404 });

  await deleteDocument(email, documentId, document.r2_key);

  return Response.json(
    { ok: true, deleted: { id: documentId, filename: document.filename } },
    { headers: NO_STORE },
  );
}
