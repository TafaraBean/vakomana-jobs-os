import { env } from "cloudflare:workers";
import {
  chunkText,
  emailPrefix,
  embedTexts,
  extractText,
  guessMimeType,
  safeFilename,
  vectorId,
} from "../../../lib/corpus";
import { getSessionEmail } from "../../../lib/session";

const MAX_BYTES = 15 * 1024 * 1024; // 15 MB per document
const UPSERT_BATCH = 100; // vectors per Vectorize upsert call
const CHUNK_INSERT_BATCH = 50; // statements per D1 batch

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
    const text = (await extractText(filename, bytes, mimeType)).trim();
    if (!text) throw new Error("No text could be extracted from this file");

    const chunks = chunkText(text);
    if (chunks.length === 0) throw new Error("No chunks produced from extracted text");

    const prefix = await emailPrefix(email);
    const vectors = await embedTexts(chunks);

    for (let i = 0; i < chunks.length; i += UPSERT_BATCH) {
      await env.VECTORS.upsert(
        chunks.slice(i, i + UPSERT_BATCH).map((_, offset) => {
          const index = i + offset;
          return {
            id: vectorId(prefix, documentId, index),
            values: vectors[index],
            metadata: { email, document_id: documentId, chunk_index: index, filename },
          };
        }),
      );
    }

    const statements = chunks.map((content, index) =>
      env.DB.prepare(
        `INSERT INTO corpus_chunks (document_id, email, chunk_index, vector_id, content)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(documentId, email, index, vectorId(prefix, documentId, index), content),
    );
    for (let i = 0; i < statements.length; i += CHUNK_INSERT_BATCH) {
      await env.DB.batch(statements.slice(i, i + CHUNK_INSERT_BATCH));
    }

    await env.DB.prepare(
      `UPDATE corpus_documents SET status = 'indexed', char_count = ?, chunk_count = ?, error = NULL
       WHERE id = ?`,
    )
      .bind(text.length, chunks.length, documentId)
      .run();

    return Response.json(
      {
        ok: true,
        document: {
          id: documentId,
          filename,
          status: "indexed",
          chars: text.length,
          chunks: chunks.length,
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
