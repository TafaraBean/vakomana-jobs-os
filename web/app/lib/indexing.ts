import { env } from "cloudflare:workers";
import { chunkText, emailPrefix, embedTexts, extractText, vectorId } from "./corpus";
import { deleteDocumentGraph, extractGraph, storeGraph, type GraphStoreResult } from "./graph";
import { OCR_MIN_CHARS, isOcrCandidate, ocrDocument } from "./ocr";

// Shared indexing pipeline for the personal corpus:
// text extraction -> chunking -> embeddings -> Vectorize -> D1 chunks -> entity
// graph. Upload and retry both call this so the two paths behave identically
// and re-indexing is idempotent (everything a document owns is purged first).

const UPSERT_BATCH = 100; // vectors per Vectorize upsert call
const CHUNK_INSERT_BATCH = 50; // statements per D1 batch
const VECTOR_DELETE_BATCH = 100;

export interface IndexDocumentInput {
  email: string;
  documentId: number;
  filename: string;
  bytes: Uint8Array;
  mimeType: string;
}

export interface IndexResult {
  chars: number;
  chunks: number;
  graph: GraphStoreResult;
  graphError: string | null;
  ocrUsed: boolean;
  ocrError: string | null;
}

export async function indexDocument(input: IndexDocumentInput): Promise<IndexResult> {
  const { email, documentId, filename, bytes, mimeType } = input;

  await purgeDocumentIndex(email, documentId);

  let text = (await extractText(filename, bytes, mimeType)).trim();
  let ocrUsed = false;
  let ocrError: string | null = null;

  // Image-only scans have no text layer, so toMarkdown comes back nearly
  // empty. Hand the original bytes to DeepSeek OCR when that happens.
  if (text.length < OCR_MIN_CHARS && isOcrCandidate(filename, mimeType)) {
    try {
      const ocr = await ocrDocument(filename, bytes, mimeType);
      if (ocr.text.length > text.length) {
        text = ocr.text;
        ocrUsed = true;
      } else if (ocr.text.length < OCR_MIN_CHARS) {
        // The API answered but recognised nothing usable (a watermark, empty
        // pages). Keep the text layer, but say so instead of reporting a
        // clean index: the caller can retry.
        ocrError = `OCR returned no usable text (${ocr.text.length} chars)`;
      }
    } catch (error) {
      ocrError = error instanceof Error ? error.message : "OCR failed";
      // With no text at all there is nothing to index, so surface the failure
      // (the document is marked `error` and can be retried).
      if (!text) throw new Error(`No text could be extracted and OCR failed: ${ocrError}`);
    }
  }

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

  const { results } = await env.DB.prepare(
    `SELECT id, chunk_index FROM corpus_chunks
      WHERE document_id = ? AND email = ?
      ORDER BY chunk_index ASC`,
  )
    .bind(documentId, email)
    .all<{ id: number; chunk_index: number }>();
  const chunkIdsByIndex = new Map(
    results.map((row) => [Number(row.chunk_index), Number(row.id)] as const),
  );

  // The graph pass is best-effort: a bad extraction must not fail the upload.
  let graph: GraphStoreResult = { entities: 0, relations: 0, skipped: 0 };
  let graphError: string | null = null;
  try {
    const extraction = await extractGraph(
      chunks.map((content, index) => ({ chunkIndex: index, content })),
    );
    if (extraction && extraction.relations.length > 0) {
      graph = await storeGraph(email, documentId, extraction, chunkIdsByIndex);
    }
  } catch (error) {
    graphError = error instanceof Error ? error.message : "Graph extraction failed";
  }

  await env.DB.prepare(
    `UPDATE corpus_documents
        SET status = 'indexed', char_count = ?, chunk_count = ?, error = NULL
      WHERE id = ? AND email = ?`,
  )
    .bind(text.length, chunks.length, documentId, email)
    .run();

  return { chars: text.length, chunks: chunks.length, graph, graphError, ocrUsed, ocrError };
}

async function deleteVectors(ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += VECTOR_DELETE_BATCH) {
    await env.VECTORS.deleteByIds(ids.slice(i, i + VECTOR_DELETE_BATCH));
  }
}

/** Remove every derived artefact of one document (vectors, chunks, graph rows). */
export async function purgeDocumentIndex(email: string, documentId: number): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT vector_id FROM corpus_chunks WHERE document_id = ? AND email = ?`,
  )
    .bind(documentId, email)
    .all<{ vector_id: string }>();

  await deleteVectors(results.map((row) => row.vector_id));
  await deleteDocumentGraph(email, documentId);
  await env.DB.prepare(`DELETE FROM corpus_chunks WHERE document_id = ? AND email = ?`)
    .bind(documentId, email)
    .run();
}

/** Full delete: R2 original + vectors + chunks + graph rows + the document row. */
export async function deleteDocument(
  email: string,
  documentId: number,
  r2Key: string,
): Promise<void> {
  await purgeDocumentIndex(email, documentId);
  if (r2Key) await env.CORPUS.delete(r2Key);
  await env.DB.prepare(`DELETE FROM corpus_documents WHERE id = ? AND email = ?`)
    .bind(documentId, email)
    .run();
}
