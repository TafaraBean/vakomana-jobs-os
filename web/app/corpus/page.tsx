"use client";

import { useCallback, useEffect, useState } from "react";

interface CorpusDocument {
  id: number;
  filename: string;
  mime_type: string;
  size_bytes: number;
  char_count: number;
  chunk_count: number;
  status: string;
  error: string | null;
  created_at: string;
}

interface ReindexResult {
  chars?: number;
  chunks?: number;
  entities?: number;
  relations?: number;
  graphError?: string | null;
  ocrUsed?: boolean;
  ocrError?: string | null;
}

interface Source {
  index: number;
  documentId: number;
  filename: string;
  chunkIndex: number;
  vectorScore: number;
  rerankScore: number | null;
  viaGraph: boolean;
  preview: string;
}

interface GraphFact {
  index: number;
  subject: string;
  subjectType: string;
  predicate: string;
  object: string;
  objectType: string;
  confidence: number;
  status: string;
  evidence: string | null;
  hop: 0 | 1;
}

interface GraphStats {
  entities: number;
  relations: number;
  inferred: number;
}

interface QueryResponse {
  question: string;
  answer: string | null;
  answerError?: string | null;
  message?: string;
  sources: Source[];
  facts?: GraphFact[];
  retrieval?: { vectorMatches: number; reranked: boolean; graphChunks: number };
  error?: string;
}

const inputClass =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-200";
const labelClass = "flex flex-col gap-1 text-sm font-medium text-slate-800";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Trim a warning so one long graph/OCR message cannot flood the summary line. */
function shorten(text: string, max = 120): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** One-line summary of a re-index response (shared by the single and batch paths). */
function describeReindex(result: ReindexResult | undefined): string {
  return (
    `${result?.chunks ?? 0} chunks, ${result?.entities ?? 0} entities, ` +
    `${result?.relations ?? 0} relations` +
    `${result?.ocrUsed ? ", via OCR" : ""}` +
    `${result?.ocrError ? ` — ocr: ${result.ocrError}` : ""}`
  );
}

export default function CorpusPage() {
  const [sessionEmail, setSessionEmail] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [documents, setDocuments] = useState<CorpusDocument[]>([]);
  const [graphStats, setGraphStats] = useState<GraphStats | null>(null);
  const [busyDocumentId, setBusyDocumentId] = useState<number | null>(null);
  const [reindexingAll, setReindexingAll] = useState(false);
  const [documentMessage, setDocumentMessage] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadMessage, setUploadMessage] = useState("");
  const [uploadFailed, setUploadFailed] = useState(false);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [result, setResult] = useState<QueryResponse | null>(null);
  const [askError, setAskError] = useState("");

  const loadDocuments = useCallback(async () => {
    const response = await fetch("/api/corpus/documents");
    if (!response.ok) return;
    const json = (await response.json()) as {
      documents: CorpusDocument[];
      graph?: GraphStats;
    };
    setDocuments(json.documents ?? []);
    setGraphStats(json.graph ?? null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/session");
        const json = (await response.json()) as { email: string | null };
        if (cancelled) return;
        setSessionEmail(json.email ?? null);
        if (json.email) await loadDocuments();
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadDocuments]);

  async function handleUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0) return;

    setUploading(true);
    setUploadFailed(false);
    const notes: string[] = [];

    for (const file of files) {
      setUploadMessage(`Uploading ${file.name}…`);
      const body = new FormData();
      body.append("file", file);
      try {
        const response = await fetch("/api/corpus/upload", { method: "POST", body });
        const json = (await response.json()) as {
          ok?: boolean;
          error?: string;
          document?: {
            chunks?: number;
            chars?: number;
            entities?: number;
            relations?: number;
            graphError?: string | null;
            ocrUsed?: boolean;
            ocrError?: string | null;
          };
        };
        if (!response.ok || !json.ok) throw new Error(json.error ?? "Upload failed");
        notes.push(
          `${file.name}: indexed (${json.document?.chunks ?? 0} chunks, ${json.document?.chars ?? 0} chars, ` +
            `${json.document?.entities ?? 0} entities, ${json.document?.relations ?? 0} relations)` +
            `${json.document?.ocrUsed ? " · via OCR" : ""}` +
            `${json.document?.graphError ? ` — graph: ${json.document.graphError}` : ""}` +
            `${json.document?.ocrError ? ` — ocr: ${json.document.ocrError}` : ""}` +
            " — searchable in about a minute",
        );
      } catch (error) {
        setUploadFailed(true);
        notes.push(`${file.name}: ${error instanceof Error ? error.message : "upload failed"}`);
      }
    }

    await loadDocuments();
    setUploading(false);
    setUploadMessage(notes.join(" · "));
  }

  async function handleDelete(document: CorpusDocument) {
    const confirmed = window.confirm(
      `Delete "${document.filename}"? Its stored file, chunks, vectors and graph rows are removed too.`,
    );
    if (!confirmed) return;

    setBusyDocumentId(document.id);
    setDocumentMessage("");
    try {
      const response = await fetch(`/api/corpus/documents/${document.id}`, { method: "DELETE" });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(json.error ?? "Delete failed");
      setDocumentMessage(`Deleted ${document.filename}.`);
      await loadDocuments();
    } catch (error) {
      setDocumentMessage(error instanceof Error ? error.message : "Delete failed");
    } finally {
      setBusyDocumentId(null);
    }
  }

  /** Re-run one document from its stored original; throws with the API message on failure. */
  async function postReindex(documentId: number): Promise<ReindexResult | undefined> {
    const response = await fetch(`/api/corpus/documents/${documentId}`, { method: "POST" });
    const json = (await response.json()) as { error?: string; document?: ReindexResult };
    if (!response.ok) throw new Error(json.error ?? "Re-index failed");
    return json.document;
  }

  async function handleRetry(document: CorpusDocument) {
    setBusyDocumentId(document.id);
    setDocumentMessage(`Re-indexing ${document.filename}…`);
    try {
      const result = await postReindex(document.id);
      setDocumentMessage(`${document.filename}: re-indexed (${describeReindex(result)})`);
      await loadDocuments();
    } catch (error) {
      setDocumentMessage(error instanceof Error ? error.message : "Re-index failed");
    } finally {
      setBusyDocumentId(null);
    }
  }

  /**
   * Re-index every document in list order, one request per document. Driving the
   * per-document endpoint from here (rather than one request for the whole
   * corpus) keeps each request inside the Worker time limit and lets a single
   * failure be reported without stopping the rest.
   */
  async function handleRetryAll() {
    if (reindexingAll || documents.length === 0) return;
    const targets = documents;
    const confirmed = window.confirm(
      `Re-index all ${targets.length} documents? Each one is re-extracted (OCR when needed), ` +
        "re-embedded and rebuilt in the knowledge graph — this can take a few minutes.",
    );
    if (!confirmed) return;

    const failures: string[] = [];
    const warnings: string[] = [];
    setReindexingAll(true);
    setDocumentMessage(`Re-indexing ${targets.length} documents…`);
    try {
      for (let position = 0; position < targets.length; position += 1) {
        const document = targets[position];
        setBusyDocumentId(document.id);
        setDocumentMessage(`Re-indexing ${position + 1}/${targets.length}: ${document.filename}…`);
        try {
          const result = await postReindex(document.id);
          // A document can finish "indexed" with a degraded concern (OCR tried
          // and failed, OCR found nothing, graph pass failed) — surface those
          // instead of reporting a clean sweep.
          const concerns = [
            result?.ocrError ? `ocr: ${shorten(result.ocrError)}` : "",
            result?.graphError ? `graph: ${shorten(result.graphError)}` : "",
          ].filter(Boolean);
          if (concerns.length > 0) warnings.push(`${document.filename} — ${concerns.join("; ")}`);
        } catch (error) {
          failures.push(
            `${document.filename}: ${error instanceof Error ? error.message : "re-index failed"}`,
          );
        }
      }
    } finally {
      await loadDocuments();
      setBusyDocumentId(null);
      setReindexingAll(false);
    }

    setDocumentMessage(
      `Re-indexed ${targets.length - failures.length}/${targets.length} documents.` +
        `${failures.length > 0 ? ` Failed: ${failures.join(" · ")}` : ""}` +
        `${warnings.length > 0 ? ` Warnings: ${warnings.join(" · ")}` : ""}`,
    );
  }

  async function handleAsk(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAsking(true);
    setAskError("");
    setResult(null);

    try {
      const response = await fetch("/api/corpus/query", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question }),
      });
      const json = (await response.json()) as QueryResponse;
      if (!response.ok) throw new Error(json.error ?? "Could not answer that");
      setResult(json);
    } catch (error) {
      setAskError(error instanceof Error ? error.message : "Could not answer that");
    } finally {
      setAsking(false);
    }
  }

  if (loading) {
    return (
      <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
        <div className="mx-auto max-w-3xl text-sm text-slate-600">Loading your corpus…</div>
      </main>
    );
  }

  if (!sessionEmail) {
    return (
      <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
        <div className="mx-auto flex max-w-2xl flex-col gap-4">
          <h1 className="text-3xl font-semibold">Private beta gate</h1>
          <p className="text-sm leading-6 text-slate-600">
            Your personal corpus is locked. Sign in with a whitelisted email first.
          </p>
          <a
            className="w-fit rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700"
            href="/gate"
          >
            Unlock the beta
          </a>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
      <div className="mx-auto flex max-w-3xl flex-col gap-8">
        <header className="flex flex-col gap-1">
          <p className="text-sm font-semibold uppercase tracking-wide text-orange-600">
            Vakomana Jobs OS
          </p>
          <h1 className="text-3xl font-semibold">Personal corpus</h1>
          <p className="text-sm leading-6 text-slate-600">
            Upload your documents (PDF, DOCX, TXT, MD, HTML, CSV). Each file is stored, chunked,
            embedded and can be queried — signed in as{" "}
            <span className="font-semibold text-slate-900">{sessionEmail}</span>.
          </p>
        </header>

        <section className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-6">
          <h2 className="text-lg font-semibold">Upload documents</h2>
          <label className={labelClass}>
            Choose file(s)
            <input
              accept=".pdf,.docx,.doc,.xlsx,.csv,.html,.htm,.md,.txt,application/pdf"
              className={inputClass}
              disabled={uploading}
              multiple
              onChange={handleUpload}
              type="file"
            />
          </label>
          {uploading && <p className="text-sm text-slate-600">{uploadMessage}</p>}
          {!uploading && uploadMessage && (
            <p
              className={
                uploadFailed
                  ? "rounded-md bg-red-50 px-3 py-2 text-sm text-red-700"
                  : "rounded-md bg-green-50 px-3 py-2 text-sm text-green-700"
              }
            >
              {uploadMessage}
            </p>
          )}
        </section>

        <section className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Your documents ({documents.length})</h2>
            {documents.length > 0 && (
              <button
                className="rounded border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                disabled={reindexingAll || busyDocumentId !== null || uploading}
                onClick={handleRetryAll}
                type="button"
              >
                {reindexingAll ? "Re-indexing all…" : "Re-index all"}
              </button>
            )}
          </div>
          {graphStats && (
            <p className="text-xs text-slate-600">
              Knowledge graph: {graphStats.entities} entities · {graphStats.relations} relations
              {graphStats.inferred > 0 ? ` · ${graphStats.inferred} inferred` : ""}
            </p>
          )}
          {documentMessage && (
            <p className="rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-700">
              {documentMessage}
            </p>
          )}
          {documents.length === 0 ? (
            <p className="text-sm text-slate-600">
              No documents yet. Upload your CV or ID to begin.
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {documents.map((document) => (
                <li
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm"
                  key={document.id}
                >
                  <span className="font-medium text-slate-900">{document.filename}</span>
                  <span className="flex flex-wrap items-center gap-2 text-slate-600">
                    <span>
                      {document.status === "indexed"
                        ? `${document.chunk_count} chunks · ${formatBytes(document.size_bytes)}`
                        : document.status === "error"
                          ? `error: ${document.error ?? "unknown"}`
                          : `${document.status} · ${formatBytes(document.size_bytes)}`}
                    </span>
                    <button
                      className="rounded border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                      disabled={busyDocumentId === document.id || reindexingAll}
                      onClick={() => handleRetry(document)}
                      type="button"
                    >
                      {document.status === "error" ? "Retry" : "Re-index"}
                    </button>
                    <button
                      className="rounded border border-red-300 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                      disabled={busyDocumentId === document.id || reindexingAll}
                      onClick={() => handleDelete(document)}
                      type="button"
                    >
                      Delete
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-6">
          <h2 className="text-lg font-semibold">Ask your corpus</h2>
          <form className="flex flex-col gap-3" onSubmit={handleAsk}>
            <label className={labelClass}>
              Question
              <input
                className={inputClass}
                maxLength={500}
                onChange={(event) => setQuestion(event.target.value)}
                placeholder="What is my highest qualification and when did I complete it?"
                required
                type="text"
                value={question}
              />
            </label>
            <button
              className="w-fit rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-60"
              disabled={asking || documents.length === 0}
              type="submit"
            >
              {asking ? "Searching…" : "Ask"}
            </button>
          </form>

          {askError && (
            <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{askError}</p>
          )}

          {result && (
            <div className="flex flex-col gap-3 rounded-md bg-slate-50 p-4">
              {result.answer ? (
                <p className="whitespace-pre-wrap text-sm leading-6 text-slate-900">
                  {result.answer}
                </p>
              ) : (
                <p className="text-sm text-slate-700">
                  {result.message ?? result.answerError ?? "No answer generated."}
                </p>
              )}
              {result.sources.length > 0 && (
                <div className="flex flex-col gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Sources
                  </h3>
                  {result.sources.map((source) => (
                    <p
                      className="rounded border border-slate-200 bg-white px-3 py-2 text-xs leading-5 text-slate-700"
                      key={`${source.documentId}-${source.chunkIndex}`}
                    >
                      <span className="font-semibold text-slate-900">
                        [{source.index}] {source.filename} (#{source.chunkIndex})
                      </span>{" "}
                      <span className="text-slate-500">
                        {source.rerankScore != null
                          ? `rerank ${source.rerankScore.toFixed(3)} · `
                          : ""}
                        vector {source.vectorScore.toFixed(3)}
                        {source.viaGraph ? " · via graph" : ""}
                      </span>
                      <br />
                      {source.preview}
                    </p>
                  ))}
                </div>
              )}
              {(result.facts ?? []).length > 0 && (
                <div className="flex flex-col gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Graph facts
                  </h3>
                  {(result.facts ?? []).map((fact) => (
                    <p
                      className="rounded border border-slate-200 bg-white px-3 py-2 text-xs leading-5 text-slate-700"
                      key={`${fact.hop}-${fact.subject}-${fact.predicate}-${fact.object}`}
                    >
                      <span className="font-semibold text-slate-900">
                        [fact {fact.index}] {fact.subject}
                      </span>{" "}
                      -[{fact.predicate}]→{" "}
                      <span className="font-semibold text-slate-900">{fact.object}</span>{" "}
                      <span
                        className={
                          fact.status === "INFERRED"
                            ? "rounded bg-amber-100 px-1 py-0.5 text-amber-800"
                            : "rounded bg-slate-100 px-1 py-0.5 text-slate-700"
                        }
                      >
                        {fact.status} · {Math.round(fact.confidence * 100)}%
                      </span>
                      {fact.hop === 1 && <span className="text-slate-500"> · 1-hop</span>}
                      {fact.evidence && (
                        <>
                          <br />
                          <span className="italic text-slate-600">“{fact.evidence}”</span>
                        </>
                      )}
                    </p>
                  ))}
                </div>
              )}
              {result.retrieval && (
                <p className="text-xs text-slate-500">
                  {result.retrieval.vectorMatches} vector matches ·{" "}
                  {result.retrieval.graphChunks} graph-linked chunks · reranker{" "}
                  {result.retrieval.reranked ? "applied" : "skipped"}
                </p>
              )}
            </div>
          )}
        </section>

        <div className="flex gap-4">
          <a className="text-sm font-medium text-orange-700 underline" href="/kyc">
            KYC profile
          </a>
          <a className="text-sm font-medium text-orange-700 underline" href="/gate">
            Beta gate
          </a>
          <a className="text-sm font-medium text-orange-700 underline" href="/">
            ← Back to home
          </a>
        </div>
      </div>
    </main>
  );
}
