-- Migration number: 0003 	 2026-12-28T12:30:00.000Z

-- Day 2: personal corpus. Uploaded documents live in R2 (CORPUS), their extracted
-- text is chunked into D1 (corpus_chunks) and embedded into Vectorize (VECTORS).

CREATE TABLE IF NOT EXISTS corpus_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  filename TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT '',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  char_count INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'stored', -- stored | indexed | error
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_corpus_documents_email ON corpus_documents (email);

CREATE TABLE IF NOT EXISTS corpus_chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL,
  email TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  vector_id TEXT NOT NULL UNIQUE,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_corpus_chunks_document ON corpus_chunks (document_id);
CREATE INDEX IF NOT EXISTS idx_corpus_chunks_email ON corpus_chunks (email);
