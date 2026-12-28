import { env } from "cloudflare:workers";

// OCR fallback for image-only documents (scanned PDFs, photos of documents).
// Workers AI's toMarkdown returns almost nothing when a PDF has no text layer,
// so the original bytes are handed to DeepSeek's OCR API, which accepts PDFs
// and images directly and returns page-by-page text.
//
// API: POST https://api.deepseek.com/v1/tools/ocr (multipart/form-data)
//   file    — PDF, DOC/DOCX, PPT/PPTX, PNG/JPEG/WebP/GIF/BMP/TIFF
//   purpose — "text_recognition"
// Billing: $0.225 per 1,000 pages. Key: DEEPSEEK_API_KEY Worker secret.

const OCR_ENDPOINT = "https://api.deepseek.com/v1/tools/ocr";
const OCR_PURPOSE = "text_recognition";

/**
 * DeepSeek's OCR is occasionally flaky: a scan that recognised fine a minute
 * ago can come back with HTTP 200 and zero pages of text. Retry those replies
 * (plus rate limits, 5xx and network errors) so a batch run does not leave a
 * document indexed on its 22-char text layer. Observed 2026-12-28: NSC.pdf and
 * BSC undergrad.pdf each hit an empty reply on one batch run and succeeded on
 * the next single re-index.
 */
const OCR_MAX_ATTEMPTS = 3;
const OCR_RETRY_DELAY_MS = 750;

/**
 * Below this many characters a PDF/image is treated as a scan with no real
 * text layer: the image-only PDFs in this corpus come back at 22–142 chars,
 * while real text documents start around ~1,700.
 */
export const OCR_MIN_CHARS = 200;

/** Types DeepSeek's OCR API accepts: PDF, Word, PowerPoint and common images. */
export function isOcrCandidate(filename: string, mimeType: string): boolean {
  const lower = filename.toLowerCase();
  const mime = (mimeType || "").toLowerCase();
  if (mime === "application/pdf" || lower.endsWith(".pdf")) return true;
  if (mime.startsWith("image/")) return true;
  if (lower.endsWith(".doc") || lower.endsWith(".docx")) return true;
  if (lower.endsWith(".ppt") || lower.endsWith(".pptx")) return true;
  return /\.(png|jpe?g|webp|gif|bmp|tiff?)$/.test(lower);
}

/**
 * DeepSeek page-by-page OCR returns layout tokens around recognised text, e.g.
 * `<｜ref｜>Title<｜/ref｜><｜box｜>[[52, 40, 948, 96]]<｜/box｜>`. Strip them so the
 * chunker sees clean prose (and does not embed coordinates).
 */
export function cleanOcrText(text: string): string {
  return text
    .replace(/<｜\/?(?:ref|box)｜>/g, "")
    .replace(/\[\[\s*\d+(?:\s*,\s*\d+){3}\s*\]\]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

interface OcrPage {
  index?: number;
  text?: string;
  finish_reason?: string;
}

interface OcrPayload {
  id?: string;
  page_count?: number;
  pages?: OcrPage[];
  error?: { message?: string; type?: string; code?: string };
}

export interface OcrResult {
  text: string;
  pages: number;
  id: string | null;
  truncated: boolean;
}

function directErrorMessage(payload: OcrPayload | null, status: number): string {
  const message = payload?.error?.message;
  if (typeof message === "string" && message.trim()) return message.trim();
  return `DeepSeek OCR failed (HTTP ${status})`;
}

/**
 * One OCR request. Throws for errors that retrying cannot fix (bad key,
 * unsupported file) and returns an empty `text` when the API answered but
 * recognised nothing.
 */
async function requestOcr(
  apiKey: string,
  buffer: ArrayBuffer,
  filename: string,
  mimeType: string,
): Promise<OcrResult> {
  const form = new FormData();
  form.set("purpose", OCR_PURPOSE);
  form.set("file", new File([buffer], filename, { type: mimeType || "application/octet-stream" }));

  const response = await fetch(OCR_ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });

  // DeepSeek streams newlines while recognising, then one JSON object; error
  // bodies that arrive after recognition starts are still HTTP 200.
  const raw = await response.text();
  let payload: OcrPayload | null = null;
  try {
    payload = raw.trim() ? (JSON.parse(raw) as OcrPayload) : null;
  } catch {
    payload = null;
  }

  if (!response.ok || payload?.error) {
    const message = directErrorMessage(payload, response.status);
    const retryable = response.status === 429 || response.status >= 500;
    throw Object.assign(new Error(message), { retryable });
  }

  const pages = payload?.pages ?? [];
  const text = pages
    .map((page) => cleanOcrText(typeof page.text === "string" ? page.text : ""))
    .filter(Boolean)
    .join("\n\n");

  return {
    text,
    pages: pages.length,
    id: payload?.id ?? null,
    truncated: pages.some((page) => page.finish_reason === "length"),
  };
}

/**
 * Run DeepSeek OCR on an original document. Throws on any API error so the
 * caller can decide whether to fall back to the (near-empty) text layer.
 * Rate limits, 5xx, network errors and empty replies are retried up to
 * `OCR_MAX_ATTEMPTS` times before the last error is thrown.
 */
export async function ocrDocument(
  filename: string,
  bytes: Uint8Array,
  mimeType: string,
): Promise<OcrResult> {
  const apiKey = env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    throw new Error(
      "DEEPSEEK_API_KEY is not configured (add it to web/.dev.vars locally and as a Worker secret in production)",
    );
  }

  // Copy into a plain ArrayBuffer so the File part has no SharedArrayBuffer view.
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);

  let lastError: Error = new Error("DeepSeek OCR failed");
  for (let attempt = 1; attempt <= OCR_MAX_ATTEMPTS; attempt += 1) {
    if (attempt > 1) {
      await new Promise((resolve) => setTimeout(resolve, OCR_RETRY_DELAY_MS));
    }
    try {
      const result = await requestOcr(apiKey, buffer, filename, mimeType);
      if (result.text.length > 0) return result;
      // A 200 with no recognised text is the flaky case: try again, and if the
      // last attempt is still empty let the caller fall back to the text layer.
      lastError = new Error(
        `DeepSeek OCR returned no text (${result.pages} page${result.pages === 1 ? "" : "s"})`,
      );
    } catch (error) {
      lastError = error instanceof Error ? error : new Error("DeepSeek OCR request failed");
      const retryable = (error as { retryable?: boolean }).retryable !== false;
      if (!retryable) throw lastError;
    }
  }
  throw lastError;
}
