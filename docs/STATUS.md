# Plan vs shipped — status

Cross-reference of `VAKOMANA_JOBS_OS.md` (v4.3) against what is actually live at
<https://vakomana-web.kanyembat25.workers.dev> and in the tree (checked 2026-12-28).

## Legend

- **SHIPPED** — live and verified in production.
- **PARTIAL** — some of it is live, the rest is missing.
- **NOT STARTED** — no code, no schema, no route (live route returns 404).

## Section 7 — 7-day prototype plan

| Day | Plan | Status | Evidence / what is missing |
| --- | ---- | ------ | -------------------------- |
| 1 | Shell: Next.js, access gate, KYC form → D1, starts corpus | **PARTIAL** | `/gate` + `beta_allowlist` + `kyc_profiles` are live (`web/app/gate`, `web/app/kyc`, `web/migrations/0001`). Deviations: hosted on **Workers** (vinext), not Pages; the gate is a **custom HMAC cookie** (`vk_session`, `web/app/lib/session.ts`), not Cloudflare Access; the KYC form does not hand off to the corpus. |
| 2 | Repo: R2 upload, Vectorize embeddings, simple RAG chat | **SHIPPED** | `web/app/corpus/page.tsx`, `web/app/api/corpus/*`, `web/app/lib/corpus.ts`, `web/migrations/0003`. PDF → `AI.toMarkdown` → chunk → `bge-base-en-v1.5` → Vectorize → D1 chunks → answer with `[n]` citations. Extended by Phase 1b/1c: the indexing pipeline (`web/app/lib/indexing.ts`) now also builds the entity graph, `/corpus` has Delete / Re-index per document, and `POST /api/corpus/query` goes through the shared hybrid retriever. Image-only scans now go through the DeepSeek OCR fallback (`web/app/lib/ocr.ts`). |
| 3 | Hunter: 6am Worker cron scrapes PNet, dumps to D1, filtered feed UI | **NOT STARTED** | No cron trigger in `web/cloudflare.config.ts`, no jobs migration, no `/hunter` or `/api/hunter` (404), `scraper/` is `requirements.txt` + `fixtures/sample-cv.pdf` only. |
| 4 | Tailor: prompt + RAG → ATS CV + cover PDF/DOCX | **NOT STARTED** | `/tailor` → 404. No JD input, no generation endpoint, no PDF/DOCX output. |
| 5 | Anticipatory mock: 50 historical listings with dates → COUNT+MONTH table per company/role → forecast board | **NOT STARTED** | `/forecast` → 404, no history table, no scraper code, no forecast maths (`pandas` is only declared in `scraper/requirements.txt`). |
| 6 | Interview agent: trigger button, prep sheet + 20 Qs, transparent intent bar | **NOT STARTED** | `/interview` → 404, no intent/provenance table, no UI. |
| 7 | Test: 5 beta users via Access invite, log corpus auto-fill success | **PARTIAL** | `beta_allowlist` exists with **1** row (`kanyembat25@gmail.com`); no invite/admin flow, no event logging or funnel metrics. |

## Sections 3–6 — product spec items outside the 7-day plan

| Spec item | Status | Gap |
| --------- | ------ | --- |
| §3 KYC tiers 1–4 | **PARTIAL** | Tier is captured and validated (`kyc_tier`, `id_type`, NQF, experience, languages, licence) but **nothing consumes it** — no tier-specific feed or filtering yet. |
| §4 Corpus Builder — Playwright form fills → D1 personal profile (salary expectation, current CTC, perm/contract, notice period, preferred location/model) | **PARTIAL** | Phase 1a put the fields in `candidate_profile` (`web/migrations/0004_candidate_profile.sql`) behind `/profile`, `GET|PUT /api/profile` and the Profiler agent (`POST /api/profile/extract`), which fills them from the corpus. Remote migration `0004` is applied and the routes are live (Profiler verified in production: fills `full_name` + `skills` with `source: "corpus"` provenance). Still missing: the Playwright form filler and the automatic write-back from job-portal applications. |
| §4 Entity graph + retrieval v2 (`docs/PLAN.md` 1b/1c) | **SHIPPED** | `web/migrations/0005_corpus_graph.sql` (`corpus_entities`, `corpus_relations`, live remotely), `web/app/lib/graph.ts` (one 8B JSON-mode extraction pass per document, closed vocabularies from §3, every edge tagged `confidence` / `EXTRACTED`-`INFERRED` / `evidence_chunk_id` / `evidence`), `web/app/lib/indexing.ts` (shared upload/re-index pipeline), `web/app/lib/retrieve.ts` (`retrieve()`: vector seeds → seed relations → 1-hop expansion → `bge-reranker-base` → top 6 chunks + graph facts), `/api/corpus/documents/:id` `DELETE` + `POST` (delete / re-index) and `/corpus` tags for confidence + source. Verified live: upload → 12 entities / 13 relations, re-index is idempotent, delete removes chunks + graph rows + R2 object + vectors (Vectorize applies deletes asynchronously, ~1 min), and a multi-hop question answers with `[n]` + `[fact n]` citations. Image-only PDFs now go through the DeepSeek OCR fallback (`web/app/lib/ocr.ts`) so scans contribute text and graph facts (verified live 2026-12-28: 10 scans re-indexed, 22-char extracts became up to 15,441 chars, graph totals 81 entities / 117 relations; `license.pdf` stays unreadable — OCR returns only its CamScanner watermark). Limit: 8B extraction precision on transcripts is coarse. |
| §4 Transparent Intent Agent ("I think you want X because Y from corpus, confidence Z%, source: form date") | **PARTIAL** | Per-field provenance exists: `candidate_profile.provenance` stores `{ source, confidence, evidence }` and `/profile` prints "corpus · 85% confidence · "quote"" under each value. Still missing: the "I think you want X because Y" sentence, a dated source ("form 12 Dec"), and reuse inside the Day 6 interview prep screen. |
| §5 Economics — free tier caps, R99 prep pack, R199/mo auto-apply, R799 success fee, affiliate/YouTube fallback | **NOT STARTED** | No entitlements/quota model, no payment integration. The free tier ("3 tailored CVs") implies quota tracking once Tailor ships. |
| §6 Advisor — gap analysis repo vs JD | **NOT STARTED** | Depends on Tailor's JD ingestion. |
| §6 CV Tailor | **NOT STARTED** | Same as Day 4. |
| §6 Hunter — PNet, LinkedIn, Indeed, CareerJunction, company pages; dedupe; tier filter | **NOT STARTED** | Same as Day 3. Note the legal/ToS risk on LinkedIn/Indeed scraping is not addressed in the plan. |
| §6 Upskilling — ALX, Coursera, Google, Udemy, SETA + YouTube fallback, progress tracking | **NOT STARTED** | No tables, no page. |
| §6 Anticipatory modeling — COUNT+MONTH → Prophet/ARIMA, "KPMG Audit Associate opens early Sept 78% last 4yrs, stack SQL+IFRS+Excel, finish X by Aug 15" | **PARTIAL** | `pandas` declared, `scraper/fixtures/sample-cv.pdf` only. Nothing produces a frequency table or curriculum. |
| §6 Interview Prep + Mock Tech Assessment — 30+ STAR/technical/company Qs, text scoring now (Vapi later), Excel/SQL/coding mocks, prep sheet with salary bands, thank-you + debrief | **NOT STARTED** | None of it exists. |
| §6 Dashboard — forecast + matches + tailored CVs + 1-click apply + course tracker + interview prep | **NOT STARTED** | `/` is a session-aware landing page with 3 feature cards; no module nav or dashboard shell. |
| §7 Cloudflare Access whitelist (3 dev emails) | **PARTIAL** | Custom `vk_session` cookie + `beta_allowlist` stands in for Access (works without Zero Trust / custom hostname). Only 1 email seeded. |

## Live routes today

Deployed: `/`, `/gate`, `/kyc`, `/corpus`, `/profile`, `GET|POST|PUT /api/kyc`,
`POST|DELETE /api/gate`, `GET /api/session`, `POST /api/corpus/upload`,
`GET /api/corpus/documents`, `DELETE|POST /api/corpus/documents/:id` (delete / re-index),
`POST /api/corpus/query`, `GET|PUT /api/profile`, `POST /api/profile/extract`, `/icon.svg`.

Remote D1 has migrations `0001`–`0005` applied; nothing is waiting in the tree.
(`POST /api/corpus/documents/:id/retry` from `docs/PLAN.md` 1b is not routed: this
vinext build does not dispatch `POST` to nested dynamic-then-static paths, so the
re-index action lives on the collection item as `POST /api/corpus/documents/:id`, and
`/corpus` has a **Re-index all** button that calls it for every document one after
another with `n/total` progress, ending with a summary that lists failures plus
OCR/graph warnings for documents that finished `indexed` but degraded.)

Everything else (`/hunter`, `/tailor`, `/forecast`, `/interview`, `/dashboard`,
`/api/{hunter,tailor,forecast,interview}`) returns 404.

## Building blocks already in the tree (reuse these)

- `web/app/lib/corpus.ts` — `extractText`, `stripMarkdownPreamble`, `chunkText`, `embedTexts`, `emailPrefix`, `vectorId`, `safeFilename`, `guessMimeType`, `aiText` (normalises Workers AI replies, including JSON-mode objects), `EMBED_MODEL`, `CHAT_MODEL`, `FAST_MODEL`.
- `web/app/lib/ocr.ts` — `ocrDocument` (DeepSeek OCR `POST https://api.deepseek.com/v1/tools/ocr`, `purpose=text_recognition`), `cleanOcrText` (strips `<｜ref｜>` / `<｜box｜>` / coordinate tokens), `isOcrCandidate`, `OCR_MIN_CHARS` (200): the fallback for image-only scans.
- `web/app/lib/profile.ts` — candidate profile helpers (`getProfileRow`, `upsertProfile`, `rowToProfile`, `extractJsonObject`, `clampConfidence`, `asStringList`, `CONTRACT_PREFERENCES`, `WORK_MODELS`) for Tailor / Interview to read the same profile.
- `web/app/lib/retrieve.ts` — `retrieve(email, question)` → `{ chunks, facts, vectorMatches, seedChunkIds, graphChunkIds, reranked }`. Hybrid vector + 1-hop graph retrieval with `bge-reranker-base`; Tailor, Advisor and Interview should call this instead of re-implementing retrieval.
- `web/app/lib/graph.ts` — entity-graph helpers for the corpus: `ENTITY_TYPES`, `PREDICATES`, `parseJsonArrayItems` (salvages truncated JSON replies), `parseExtraction`, `extractGraph`, `storeGraph`, `deleteDocumentGraph`, `graphStats`.
- `web/app/lib/indexing.ts` — `indexDocument`, `purgeDocumentIndex`, `deleteDocument`: the one pipeline for upload, re-index and delete.
- `web/app/lib/session.ts` — `getSessionEmail`, `normaliseEmail` for auth on any new route.

## Schema that does not exist yet

`candidate_profile` (`web/migrations/0004_candidate_profile.sql`) now covers the
`personal_profile` idea: salary expectation, current CTC, perm/contract preference,
notice period, preferred locations, work model, skills, plus a `provenance` JSON column
(`{ source, confidence, evidence }` per field). `corpus_entities` and `corpus_relations`
(`web/migrations/0005_corpus_graph.sql`) cover the entity graph: nodes unique per
`(email, type, normalised_name)`, edges tagged with `confidence`, `status`
(`EXTRACTED` | `INFERRED`), `evidence_chunk_id` and `evidence`.

| Table (proposed) | For |
| ---------------- | --- |
| `jobs` | scraped listings: source, external id, url, title, company, location, posted date, first/last seen, description, dedupe hash, tier tags |
| `job_history` (`role_frequency`) | company / role / month / count for COUNT+MONTH forecasting |
| `tailored_documents` | email, job, CV + cover in R2, created_at (also the free-tier quota counter) |
| `interview_preps` | email, job, questions JSON, answers, score, created_at |
| `upskilling` | email, provider, course, url, status, started_at, progress |
| `events` | email, event name, payload, created_at — Day 7 metrics ("corpus auto-fill success") |

## Blockers and decisions to make

1. **Scraper runtime.** Cloudflare Workers cannot run Python/Playwright. The scraper needs its own runner (GitHub Actions cron, a local scheduled task, or a Cloudflare container) writing into D1 through an authenticated Worker endpoint (`POST /api/ingest/jobs` guarded by a shared-token secret). Decide before Day 3.
2. **Scrape targets.** LinkedIn/Indeed/CareerJunction prohibit scraping in their ToS; PNet public pages and company career pages are the safer starting set. The plan lists LinkedIn — needs an explicit call.
3. **Cloudflare Access.** Not configured; the allowlist cookie gate is the current equivalent. Revisit once a zone/custom domain exists.
4. **Custom domain.** The account has 0 zones, so the site is only on `*.workers.dev`.
5. **Payments.** R99/R199/R799 tiers have no payment processor and "zero-cost prototype" conflicts with adding one; defer, but add entitlement/quota columns when Tailor lands so the free tier is enforceable later.
6. **Beta cohort.** Day 7 wants 5 testers; 4 more emails must be added to `beta_allowlist` (see README) and event logging must exist to measure them.

## Suggested order of work

1. **Nav/dashboard shell** (`/dashboard` + shared header) so every new module has a home on `/`.
2. **Phase 1 (`docs/PLAN.md` §4)** — **done**: `0004_candidate_profile.sql` (profile fields + provenance + `/profile` + `GET|PUT /api/profile` + `POST /api/profile/extract`) and `0005_corpus_graph.sql` (entity graph, corpus delete/re-index, retrieval v2 with confidence tags). Next: **`0006` — `jobs` / `job_history` / `matches`** (Phase 2), plus the scraper runtime decision below.
3. **Tailor (Day 4)** — pure RAG, no external dependency, reuses `lib/retrieve.ts`; biggest visible value.
4. **Hunter (Day 3)** — scraper in `scraper/` + cron + `POST /api/ingest/jobs` + `/hunter` feed filtered by `kyc_tier`.
5. **Forecast board (Day 5)** — COUNT+MONTH from `job_history`.
6. **Interview prep (Day 6)** + transparent intent bar.
7. **Upskilling, Advisor, economics/quotas, events + Day 7 metrics.**

