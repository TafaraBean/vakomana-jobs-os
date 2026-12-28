import { env } from "cloudflare:workers";

// Personal corpus helpers: extract text (PDF/DOCX/HTML/... -> markdown),
// chunk it, and embed the chunks with Workers AI (bge-base-en-v1.5, 768 dims).

export const EMBED_MODEL = "@cf/baai/bge-base-en-v1.5";
export const CHAT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
// Workhorse for routing / extraction / scoring (cheap on the Workers AI neuron budget).
export const FAST_MODEL = "@cf/meta/llama-3.1-8b-instruct-fp8-fast";

const TARGET_CHUNK_CHARS = 1200;
const CHUNK_OVERLAP_CHARS = 150;
const EMBED_BATCH_SIZE = 20; // stay well inside the model's per-call batch limit

/**
 * Short, vector-safe prefix for a user's vectors. Vector IDs only allow a
 * restricted character set, so the email (with "@" and ".") is hashed instead
 * of embedded directly.
 */
export async function emailPrefix(email: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email.toLowerCase()));
  return Array.from(new Uint8Array(digest).slice(0, 8))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function vectorId(prefix: string, documentId: number, chunkIndex: number): string {
  return `${prefix}-${documentId}-${chunkIndex}`;
}

export function safeFilename(filename: string): string {
  return filename.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").slice(-120) || "document";
}

export function guessMimeType(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".docx")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (lower.endsWith(".doc")) return "application/msword";
  if (lower.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
  if (lower.endsWith(".md")) return "text/markdown";
  if (lower.endsWith(".txt")) return "text/plain";
  return "application/octet-stream";
}

/** Convert an uploaded document to plain text (markdown) via Workers AI toMarkdown. */
export async function extractText(name: string, bytes: Uint8Array, mimeType: string): Promise<string> {
  const lower = name.toLowerCase();
  if (
    lower.endsWith(".txt") ||
    lower.endsWith(".md") ||
    mimeType === "text/plain" ||
    mimeType === "text/markdown"
  ) {
    return new TextDecoder().decode(bytes);
  }

  // Copy into a plain ArrayBuffer so the bytes satisfy BlobPart (no SharedArrayBuffer).
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);

  const results = await env.AI.toMarkdown([
    { name, blob: new Blob([buffer], { type: mimeType || "application/octet-stream" }) },
  ]);
  const first = results[0];
  if (!first) throw new Error("Document conversion returned no result");
  if (first.format === "error") throw new Error(first.error || "Document conversion failed");
  return stripMarkdownPreamble(first.data ?? "");
}

/**
 * toMarkdown prefixes PDFs with `# <filename>` and a `## Metadata` block of
 * PDF internals. Drop it so it does not waste a chunk (and a vector) of the
 * user's corpus.
 */
export function stripMarkdownPreamble(markdown: string): string {
  const preamble = /^\s*#[^\n]*\n+##\s*Metadata\s*\n/i.exec(markdown);
  if (!preamble) return markdown;
  const rest = markdown.slice(preamble[0].length);
  const nextSection = /^#{1,2}\s+\S/m.exec(rest);
  return nextSection ? rest.slice(nextSection.index) : rest;
}

/** Split extracted text into overlapping chunks sized for bge-base-en-v1.5 (512 token max). */
export function chunkText(
  text: string,
  targetSize: number = TARGET_CHUNK_CHARS,
  overlap: number = CHUNK_OVERLAP_CHARS,
): string[] {
  const normalised = text
    .replace(/\r\n/g, "\n")
    .replace(/\u0000/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
  if (!normalised) return [];

  // 1. Break on paragraph boundaries, then window any paragraph that is too long.
  const pieces: string[] = [];
  for (const paragraph of normalised.split(/\n{2,}/)) {
    const trimmed = paragraph.trim();
    if (!trimmed) continue;
    if (trimmed.length <= targetSize) {
      pieces.push(trimmed);
      continue;
    }
    let start = 0;
    while (start < trimmed.length) {
      const end = Math.min(start + targetSize, trimmed.length);
      pieces.push(trimmed.slice(start, end).trim());
      if (end === trimmed.length) break;
      start = end - overlap;
    }
  }

  // 2. Pack pieces into chunks no larger than targetSize.
  const chunks: string[] = [];
  let current = "";
  for (const piece of pieces) {
    if (!piece) continue;
    if (current && current.length + piece.length + 2 > targetSize) {
      chunks.push(current);
      current = piece;
    } else {
      current = current ? `${current}\n\n${piece}` : piece;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * Normalise a Workers AI text-generation reply into a string. With
 * `response_format: { type: "json_object" }` the model already returns a parsed
 * object in `response`, so stringify it instead of losing it to String().
 */
export function aiText(result: unknown): string {
  if (typeof result === "string") return result;
  if (!result || typeof result !== "object") return "";
  const response = (result as { response?: unknown }).response;
  if (typeof response === "string") return response;
  if (response == null) return "";
  if (typeof response === "object") return JSON.stringify(response);
  return String(response);
}

/** Embed texts with bge-base-en-v1.5. Returns one 768-dim vector per input. */
export async function embedTexts(texts: string[]): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBED_BATCH_SIZE);
    const result = await env.AI.run(EMBED_MODEL, { text: batch });
    const data = "data" in result ? result.data : undefined;
    if (!data || data.length !== batch.length) {
      throw new Error("Embedding response shape mismatch");
    }
    vectors.push(...data);
  }
  return vectors;
}
