import { env } from "cloudflare:workers";
import { guessMimeType, safeFilename } from "../../../lib/corpus";
import { indexDocument } from "../../../lib/indexing";
import { getSessionEmail } from "../../../lib/session";

const MAX_BYTES = 15 * 1024 * 1024; // 15 MB per document

export async function POST(request: Request) {
  const email = await getSessionEmail(request);
  if (!email) {
    return Response.json(
      { error: "Whitelisted beta session required. Sign in at /gate first." },
      { status: 401 },
    );
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "Expected multipart/form-data with a file field" }, { status: 400 });
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return Response.json({ error: "Missing file field" }, { status: 400 });
  }
  if (file.size === 0) {
    return Response.json({ error: "File is empty" }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return Response.json({ error: "File is larger than 15MB" }, { status: 413 });
  }

  const filename = file.name || "document";
  const mimeType = file.type || guessMimeType(filename);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const r2Key = `corpus/${email}/${Date.now()}-${safeFilename(filename)}`;

  await env.CORPUS.put(r2Key, bytes, { httpMetadata: { contentType: mimeType } });

  const inserted = await env.DB.prepare(
    `INSERT INTO corpus_documents (email, filename, r2_key, mime_type, size_bytes, status)
     VALUES (?, ?, ?, ?, ?, 'stored')`,
  )
    .bind(email, filename, r2Key, mimeType, bytes.byteLength)
    .run();
  const documentId = Number(inserted.meta.last_row_id);

  try {
    const result = await indexDocument({ email, documentId, filename, bytes, mimeType });
    return Response.json(
      {
        ok: true,
        document: {
          id: documentId,
          filename,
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
      { status: 201 },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Indexing failed";
    await env.DB.prepare(`UPDATE corpus_documents SET status = 'error', error = ? WHERE id = ?`)
      .bind(message, documentId)
      .run();
    return Response.json(
      { error: message, document: { id: documentId, filename, status: "error" } },
      { status: 500 },
    );
  }
}
