# Vakomana Jobs OS — end-to-end implementation plan

Canonical build plan (v5, 2026-12-28). `docs/STATUS.md` records what is live today and
`VAKOMANA_JOBS_OS.md` (v4.3) is the original product spec; this document is the build
order plus the technical decisions that go with it.

Live: <https://vakomana-web.kanyembat25.workers.dev> — Worker `vakomana-web`, D1
`vakomana-db` (`d74276a3-ba64-4a2e-97e5-27c6cf7b8473`), R2 `vakomana-corpus`,
Vectorize `vakomana-vectors` (`@cf/baai/bge-base-en-v1.5`, 768-d cosine), Workers AI.

## 0. Step 0 — repo hygiene

- Commit the day-2 work (personal corpus RAG + beta gate + docs) and push `origin/main`.
- `web/.dev.vars` stays gitignored; never commit `SESSION_SECRET`.
- This file is the single source of truth for the build order.

## 1. Cost model (Cloudflare free tier)

| Resource | Free allowance | How we stay inside it |
| --- | --- | --- |
| Workers AI | 10,000 neurons/day; $0.011 / 1k over | 8B fp8-fast for routing/extraction/scoring; 70B only for final polished output |
| `llama-3.1-8b-instruct-fp8-fast` | — | ~4.1k neurons / 1M input tokens, ~34.9k / 1M output tokens |
| `llama-3.3-70b-instruct-fp8-fast` | — | ~26.7k / 1M in, ~204.8k / 1M out — reserve for CV/cover polish |
| `bge-base-en-v1.5` embeddings | — | effectively free at our volume |
| `bge-reranker-base` | — | ~283 neurons / 1M tokens — rerank top-N only |
| Workers | 100k requests/day | one Worker app |
| D1 | 5M reads/day, 100k writes/day, 5 GB | graph traversal is indexed SQL, free |
| R2 | 10 GB storage, class A/B ops | originals + generated docs |
| Vectorize | free tier covers our stored/queried dims | per-user prefixes, topK 50 capped |
| Cron Triggers | free | Hunter cron |
| Scraper runtime | GitHub Actions (free) | Python run, not a Worker |

**Hard rule:** set the Workers AI / account spending limit to **$0** so nothing can
accidentally bill. Verify allowances in the Cloudflare dashboard before scaling beta.

## 2. Multi-agent architecture

Seven specialists inside the one Worker, routed by an 8B function-calling supervisor and
sharing D1 / R2 / Vectorize / Workers AI:

- **Router** (8B) — classifies the user request and calls one specialist.
- **Profiler** — KYC + corpus → structured profile, with per-field source + confidence.
- **Matcher** — JD ↔ profile eligibility, gap, rationale.
- **Tailor** — ATS CV + cover letter (70B), reuses `lib/retrieve.ts`.
- **Forecaster** — historical COUNT+MONTH → month-probability + narrative.
- **Interview** — prep sheet, Q&A generation, answer scoring.
- **Upskilling** — gap → catalog course plan + scheduled nudges.

Tier 1 = plain TypeScript modules invoked behind `/api/*`. Tier 2 (only where durability
or scheduling is genuinely needed — Upskilling lead agent) = Cloudflare Workflows +
Agents SDK Durable Objects. Scraper is a GitHub-Actions cron that POSTs into
`POST /api/ingest/jobs` behind a shared-token secret.

## 3. Entity / predicate ontology (GraphRAG-lite)

Inspired by `Graphify-Labs/graphify` (knowledge-graph over a corpus, with `EXTRACTED` /
`INFERRED` provenance tags) but implemented natively on Workers AI + D1 — no Claude /
Python / Neo4j dependency. Closed vocabularies so 8B JSON-mode extraction validates.

### Entity types (node labels)

| Type | Meaning | Example | Key attribute |
| --- | --- | --- | --- |
| `PERSON` | signed-in user (reserved id `self`) | — | — |
| `SKILL` | hard/soft skill, tool, tech | Python, SQL, IFRS, Excel | `category` (hard/soft/tool) |
| `QUALIFICATION` | academic award | BSc Honours in Statistics | `nqf_level` (0–10) |
| `CERTIFICATION` | professional credential | CIMA, SAICA, CFA L1 | — |
| `INSTITUTION` | university / college / provider | University of Zimbabwe | — |
| `EMPLOYER` | organisation worked at | Deloitte | — |
| `ROLE` | job title held | Audit Associate | `seniority` |
| `DOMAIN` | industry / function | audit, data analytics | — |
| `PROJECT` | named piece of work | "Payroll migration" | — |
| `ACHIEVEMENT` | quantified outcome | "cut close time 20%" | `metric` |
| `LANGUAGE` | natural language | English, Shona | — |
| `LOCATION` | city / province / country | Johannesburg, Harare | — |

`SKILL` and `ROLE` are the bridge types: `ROLE` feeds the forecast (company/role),
`SKILL` feeds gap analysis + upskilling. "God nodes" (centrality) computed on those two.

### Predicates (edge labels)

| Predicate | Subject → Object | Notes |
| --- | --- | --- |
| `EARNED` | PERSON → QUALIFICATION | `year`, `nqf_level` |
| `FROM` | QUALIFICATION/CERTIFICATION → INSTITUTION | — |
| `HAS_CERTIFICATION` | PERSON → CERTIFICATION | `year` |
| `HAS_SKILL` | PERSON → SKILL | `proficiency`, `years` |
| `USED` | ROLE → SKILL | skill used in a role (time-bounded) |
| `WORKED_AT` | PERSON → EMPLOYER | `start_date`, `end_date` |
| `HELD_ROLE` | PERSON → ROLE | `start_date`, `end_date` |
| `ROLE_AT` | ROLE → EMPLOYER | role ↔ company |
| `ACHIEVED` | PERSON/ROLE → ACHIEVEMENT | `metric` |
| `INVOLVED_IN` | PERSON/ROLE → PROJECT | — |
| `IN_DOMAIN` | ROLE/SKILL → DOMAIN | bridges skills ↔ roles |
| `SPEAKS` | PERSON → LANGUAGE | `fluency` |
| `LOCATED_IN` | PERSON → LOCATION | `current` (bool) |
| `SEEKING` | PERSON → LOCATION | preferred location (from profile) |

### Provenance on every edge (honesty tags)

Every relation row carries `confidence` (0–1), `status` ∈ `EXTRACTED` (stated verbatim) |
`INFERRED` (model deduced), `evidence_chunk_id`, and `evidence` (exact snippet). This is
the machine-readable basis of the transparent-intent bar ("NQF 7 — CV.pdf, corroborated by
transcript, 92%").

### Extraction schema (8B JSON-mode)

```json
{
  "entities": [
    { "id": "e1", "type": "QUALIFICATION", "name": "BSc Honours in Statistics",
      "attributes": { "nqf_level": 8 } }
  ],
  "relations": [
    { "subject": "self", "predicate": "EARNED", "object": "e1",
      "attributes": { "year": "2021" },
      "confidence": 0.98, "status": "EXTRACTED",
      "evidence": "BSc Honours in Statistics, University of Zimbabwe" }
  ]
}
```

> Implemented (1b) with a flat `facts` wire format —
> `{"facts":[{subject, subject_type, predicate, object, object_type, confidence, status, evidence, chunk}]}` —
> because the nested entities/relations shape made `llama-3.1-8b` loop over entity ids
> until it exhausted its output tokens. `web/app/lib/graph.ts` derives the nodes from each
> fact's `(type, name)` pair and stores the same `corpus_entities` / `corpus_relations` rows.

### Worked example (sample CV)

```
self -[EARNED]→     "BSc Honours in Statistics"   {nqf_level:8, EXTRACTED, .98}
self -[FROM]→       "University of Zimbabwe"       {EXTRACTED, .97}
self -[HAS_SKILL]→  "Statistics"                   {advanced, EXTRACTED, .90}
self -[HAS_SKILL]→  "SQL"                          {INFERRED, .70}
self -[SPEAKS]→     "English"                      {fluent, .95}
self -[LOCATED_IN]→ "Harare"                       {current, EXTRACTED, .90}
```

## 4. Phase 1 — Perfect KYC + personal corpus

### 1a. Profile (migration `0004`)

`candidate_profile` table: `email` PK, salary expectation, current CTC, perm/contract
preference, notice period, preferred locations, work model, skills JSON, plus per-field
`source` + `confidence` + `updated_at`. KYC `PUT` upserts; the **Profiler** agent
(`POST /api/profile/extract`) fills remaining fields from the corpus with provenance.

### 1b. Entity graph (migration `0005`)

- `corpus_entities(id, email, document_id, type, name, normalised_name, attributes JSON)`
  unique on `(email, type, normalised_name)` so the same skill merges across documents.
- `corpus_relations(id, email, subject_id, predicate, object_id, attributes JSON,
  confidence, status, evidence_chunk_id, evidence, created_at)`.
- After chunking + embedding, `web/app/lib/indexing.ts` runs one batched **8B JSON-mode
  extraction pass** per document (`web/app/lib/graph.ts`) against the §3 vocabularies and
  inserts entities + relations pinned to `evidence_chunk_id`. Re-extraction is idempotent
  (purge + reinsert per document).
- Corpus lifecycle: `DELETE /api/corpus/documents/:id` removes R2 object + vectors + graph
  rows; `POST /api/corpus/documents/:id` re-indexes one document (the `/retry` sub-route
  is not dispatched by this vinext build — see `docs/STATUS.md`).

### 1c. Retrieval v2 — hybrid graph retrieval

Extract the retriever out of `api/corpus/query/route.ts` into `web/app/lib/retrieve.ts`
(shared by Tailor, Advisor, Interview):

1. Embed question (`bge-base-en-v1.5`), Vectorize `topK: 50`, filter to user prefix.
2. Join top matched vector IDs → `corpus_chunks` → seed chunks (top ~5).
3. Seed entities: rows in `corpus_relations` whose `evidence_chunk_id` is in the seed set.
4. **Graph expand 1 hop** through `corpus_relations` (e.g. `self → HELD_ROLE → ROLE →
   USED → SKILL`, `SKILL → IN_DOMAIN → DOMAIN`) to pull related chunks.
5. Rerank candidate chunks with `@cf/baai/bge-reranker-base`.
6. Build context: top 6 chunks + a compact "graph facts" triple list (with confidence +
   status) → answer (8B for factual Q&A, 70B when quality-critical).
7. UI renders per-claim **confidence + source** tags (transparent-intent bar).

**Acceptance:** save KYC → run Profiler → profile complete with per-field
confidence/source; a multi-hop question ("which of my roles used SQL?") answers correctly
with citations; deleting a document removes its vectors + graph rows.

## 5. Phase 2 — Scraper + Matcher

- Migration `0006`: `jobs` (source, external_id, url, title, company, location, posted_at,
  first/last_seen, description, dedupe hash, tier tags; UNIQUE on dedupe hash),
  `job_history` (company, role, month, count), `matches` (email, job_id, eligibility,
  rationale, gap JSON, confidence, created_at).
- Scraper: `scrape_pnet.py` + company career pages (skip LinkedIn/Indeed — ToS).
  `.github/workflows/scraper.yml` cron 06:00 SAST → `POST /api/ingest/jobs` (shared-token
  `INGEST_TOKEN` secret).
- Matcher: SQL hard filters (tier, location, NQF floor) → embed similarity → rerank →
  8B rationale `{eligible, why, gap, confidence}`.

**Acceptance:** a new listing triggers a match; `/hunter` shows "You qualify because X;
gap = Y".

## 6. Phase 3 — Dashboard

Shared nav shell + `/dashboard`: profile completeness %, latest matches, forecast snippet,
tailored-CV count, upskilling progress, interview status — one widget per module
endpoint.

**Acceptance:** a single page surfaces every module's state.

## 7. Phase 4 — Prediction model (the moat)

- Backfill 50+ listings into `job_history`; COUNT+MONTH per `(company, role)` in SQL.
- Forecaster (8B) narrative: "KPMG Audit Associate opens early Sept, 78% last 4yrs; you
  need SQL+IFRS+Excel — finish X by Aug 15" + auto-curriculum (gaps → upskilling).
- `/forecast` board with month-probability per matching role.

**Acceptance:** month-probability + curriculum for candidate-matching roles.

## 8. Phase 5 — Interview prep

- Migration `0007`: `interview_preps` (email, job_id, questions JSON, answers JSON, score).
- Trigger "interview granted" on a match; Interview agent generates 30+ STAR / technical /
  company questions from the JD + corpus (no LinkedIn scrape).
- 8B text scoring now; Vapi voice deferred to v2.
- Prep sheet with salary bands, thank-you note, debrief; transparent-intent bar per answer.

**Acceptance:** grant an interview → prep sheet + scored mock answers.

## 9. Phase 6 — Upskilling lead agent

- Migration `0007`: `catalog` (provider, course, url, skills JSON) + `upskilling` (email,
  provider, course, url, status, started_at, progress).
- Agent maps gaps → catalog courses + YouTube fallback; progress tracking.
- "Lead agent" = Agents SDK Durable Object + scheduler (daily reminder, weekly re-prompt);
  in-app nudges first, email optional later.

**Acceptance:** gaps auto-produce a course plan with tracking + scheduled nudges.

## 10. Migration map

| Migration | Contents |
| --- | --- |
| `0004` | `candidate_profile` (1a) |
| `0005` | `corpus_entities`, `corpus_relations` (1b) |
| `0006` | `jobs`, `job_history`, `matches` (Phase 2) |
| `0007` | `tailored_documents`, `interview_preps`, `upskilling`, `catalog`, `events` |

## 11. Cross-cutting

- **Observability:** `events` table + `POST /api/events` for Day-7 funnel metrics.
- **Security:** `Secure` cookie, rate-limit `/gate`, `INGEST_TOKEN` secret, per-user
  isolation on every route; `web/.dev.vars` never committed.
- **Retrieval reuse:** `web/app/lib/retrieve.ts` shared by corpus chat, Tailor, Advisor,
  Interview, Upskilling.

## 12. Risks & decisions

1. **Scraper ToS.** LinkedIn/Indeed/CareerJunction prohibit scraping → start with PNet
   public pages + company career pages.
2. **Payments deferred.** Add quota/entitlement columns when Tailor lands so the free tier
   (3 tailored CVs) is enforceable later.
3. **Custom domain blocked** — account has 0 zones; site stays on `*.workers.dev`.
4. **Auth stands in for Cloudflare Access** (custom `vk_session` cookie + `beta_allowlist`).
5. **Beta cohort:** Day 7 wants 5 testers → add 4 more emails to `beta_allowlist` + event
   logging.
6. **Spending limit** kept at $0 on the Cloudflare account.

## 13. Definition of done (sequence)

1. Committed + pushed + `docs/PLAN.md` present. ✅ (Step 0)
2. KYC upsert + full profile with provenance (1a). ✅
3. Corpus delete/retry + entity graph + retrieval v2 with confidence tags (1b/1c). ✅
4. Scraper ingests real listings → eligible matches with rationale (Phase 2).
5. `/dashboard` live with all widgets (Phase 3).
6. Forecast board with month-probability + curriculum (Phase 4).
7. Interview prep sheet + scored answers (Phase 5).
8. Upskilling plan + scheduled nudges (Phase 6).
9. $0 spend confirmed in the Workers dashboard.

