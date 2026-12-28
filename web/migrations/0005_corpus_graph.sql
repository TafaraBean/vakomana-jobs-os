-- Migration number: 0005 	 2026-12-28T14:45:00.000Z

-- Phase 1b: GraphRAG-lite entity graph over the personal corpus.
-- corpus_entities merges the same skill / employer / qualification across
-- documents (unique per email + type + normalised name). corpus_relations pins
-- every edge to the chunk it came from and carries the honesty tags:
-- confidence (0-1), status EXTRACTED (stated verbatim) | INFERRED (deduced)
-- and the verbatim evidence snippet.

CREATE TABLE IF NOT EXISTS corpus_entities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  document_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  normalised_name TEXT NOT NULL,
  attributes TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (email, type, normalised_name)
);

CREATE INDEX IF NOT EXISTS idx_corpus_entities_email ON corpus_entities (email);
CREATE INDEX IF NOT EXISTS idx_corpus_entities_document ON corpus_entities (document_id);

CREATE TABLE IF NOT EXISTS corpus_relations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  document_id INTEGER NOT NULL,
  subject_id INTEGER NOT NULL,
  predicate TEXT NOT NULL,
  object_id INTEGER NOT NULL,
  attributes TEXT NOT NULL DEFAULT '{}',
  confidence REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'EXTRACTED' CHECK (status IN ('EXTRACTED', 'INFERRED')),
  evidence_chunk_id INTEGER,
  evidence TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (email, subject_id, predicate, object_id, document_id)
);

CREATE INDEX IF NOT EXISTS idx_corpus_relations_email ON corpus_relations (email);
CREATE INDEX IF NOT EXISTS idx_corpus_relations_subject ON corpus_relations (subject_id);
CREATE INDEX IF NOT EXISTS idx_corpus_relations_object ON corpus_relations (object_id);
CREATE INDEX IF NOT EXISTS idx_corpus_relations_chunk ON corpus_relations (evidence_chunk_id);
CREATE INDEX IF NOT EXISTS idx_corpus_relations_document ON corpus_relations (document_id);
