# Vakomana Jobs OS

Predictive end-to-end employment engine for South Africa (and the Zimbabwean diaspora).

- **web/** — Next.js (vinext) app on Cloudflare Workers: UI, API routes, and D1 / R2 / Vectorize bindings.
- **scraper/** — Python pipeline (own `venv`) for job-listing scraping and forecasting (COUNT+MONTH frequency tables now; Prophet/ARIMA later).

**Live site:** <https://vakomana-web.kanyembat25.workers.dev> (the account has no custom domain attached yet).

## Getting started

### web/ (Node.js)

```powershell
cd web
npm install
npm run dev      # vinext dev server
npm run build    # Worker-ready production build
npm run deploy   # deploy to Cloudflare Workers
```

### scraper/ (Python)

```powershell
cd scraper
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

## Cloudflare resources (created)

| Resource  | Name              | Notes |
| --------- | ----------------- | ----- |
| Worker    | `vakomana-web`    | defined in `web/cloudflare.config.ts` (vinext on Workers) |
| D1        | `vakomana-db`     | id `d74276a3-ba64-4a2e-97e5-27c6cf7b8473` |
| R2        | `vakomana-corpus` | personal corpus: CVs, certs, transcripts |
| Vectorize | `vakomana-vectors`| 768-dim, cosine, `@cf/baai/bge-base-en-v1.5` |

Bindings are declared in `web/cloudflare.config.ts` as `DB` (D1), `CORPUS` (R2), `VECTORS` (Vectorize), `AI` (Workers AI) and `SESSION_SECRET`, and read in server code via `import { env } from "cloudflare:workers"`.

`VECTORS` and `AI` are declared with `dev: { remote: true }` because they have no local simulator, and `web/vite.config.ts` sets `remoteBindings: true` on the Cloudflare plugin so `npm run dev` talks to the real resources. D1, R2 and `SESSION_SECRET` stay local in dev.

`SESSION_SECRET` is a real Worker secret (`bindings.secret()`): the Worker refuses to deploy without it. In dev it is read from `web/.dev.vars` (gitignored, `SESSION_SECRET=<random>`); on Cloudflare it is set once and kept across deploys.

### Deploying

```powershell
cd web
npm run deploy    # builds to .cloudflare/output/v1/workers/default, then deploys
```

That publishes <https://vakomana-web.kanyembat25.workers.dev>. `npm run build` alone writes the same output (`.cloudflare/output/v1/workers/default`) without uploading it.

The **first** deploy of a Worker that declares a required secret cannot use `npm run deploy` (the Worker does not exist yet, so the secret cannot be set in advance). Build first, then upload the build output together with the secret:

```powershell
npm run build
cf deploy --prebuilt --secrets-file .dev.vars -m production
```

After that, plain `npm run deploy` keeps the existing secret and only ships code + assets.

> Auth: `cf` (the Cloudflare CLI) reads the same login as `wrangler`/`vite`, but on Windows it can report `Invalid access token` after the OAuth token has been refreshed. Passing the token explicitly works around it:
> `$env:CLOUDFLARE_API_TOKEN = (Select-String -Path "$env:APPDATA\xdg.config\.wrangler\config\default.toml" -Pattern 'oauth_token\s*=\s*"([^"]+)"').Matches[0].Groups[1].Value`

### D1 migrations

```powershell
cd web
cf d1 migrations apply d74276a3-ba64-4a2e-97e5-27c6cf7b8473 --local   # local dev D1 (.cloudflare/state)
cf d1 migrations apply d74276a3-ba64-4a2e-97e5-27c6cf7b8473           # remote D1
```

| Migration | Tables |
| --------- | ------ |
| `0001_init_kyc_profiles.sql` | `kyc_profiles` |
| `0002_beta_allowlist.sql` | `beta_allowlist` (seeded with `kanyembat25@gmail.com`) |
| `0003_corpus_documents.sql` | `corpus_documents`, `corpus_chunks` |
| `0004_candidate_profile.sql` | `candidate_profile` (Phase 1a: profile fields + `provenance` JSON) |

> `cf` needs its own auth: run `cf auth login`, or set `CLOUDFLARE_API_TOKEN`.

## Pages

| Route | What it does |
| ----- | ------------ |
| `/` | Session-aware home page: shows "Unlock the beta" when signed out, or the signed-in email with links to `/corpus`, `/kyc` and sign-out. |
| `/gate` | Whitelist-only beta gate (see below). |
| `/kyc` | KYC onboarding form (see below). |
| `/corpus` | Personal corpus upload + RAG chat (see below). |
| `/profile` | Candidate profile with per-field provenance + Profiler agent (see below). |

## Private beta gate (whitelist only)

- Page: `/gate` — enter an invited email → `POST /api/gate` checks `beta_allowlist` and sets an HMAC-SHA256 signed `vk_session` cookie (30-day TTL, signed with `SESSION_SECRET` by `web/app/lib/session.ts`). `DELETE /api/gate` signs out.
- `GET /api/session` returns the signed-in email (or `null`).
- Every `/api/kyc`, `/api/corpus/*` and `/api/profile*` route requires the session; requests without it get `401`, and KYC/corpus/profile rows are always scoped to the session email (no account enumeration).
- Add testers on the remote database with `cf d1 query d74276a3-ba64-4a2e-97e5-27c6cf7b8473 --sql "INSERT INTO beta_allowlist (email, note) VALUES ('someone@example.com', 'beta tester')"`. In dev the gate checks the local D1 copy seeded by `0002_beta_allowlist.sql` (add emails there with the dev server's local explorer, `e`).

## Day 1 — KYC gate

- Form: `/kyc` (client component) → `PUT /api/kyc` → D1 table `kyc_profiles`. The email field is prefilled from the session and must match it. `PUT` updates the signed-in user's latest row (no duplicate history rows); `POST /api/kyc` still inserts a new row.
- Fields: full name, email, location, KYC tier 1-4, ID/work-rights document, NQF level, years of experience, languages, driver license.
- `GET /api/kyc` returns the signed-in user's latest profile.

## Personal corpus (RAG over your own documents)

- Page: `/corpus` — upload documents, see them listed, and ask questions with citations.
- `POST /api/corpus/upload` (multipart `file`, 15 MB cap, per-user via `CORPUS` R2 key `corpus/<email>/...`):
  1. store the original in R2 (`CORPUS`),
  2. convert to markdown with Workers AI `env.AI.toMarkdown` (PDF/DOCX/HTML/…; `.txt`/`.md` are read directly) and drop the PDF `## Metadata` preamble,
  3. chunk to ~1200 chars with 150-char overlap (`web/app/lib/corpus.ts`),
  4. embed with `@cf/baai/bge-base-en-v1.5` (768 dims) and upsert into `VECTORS` as `"<emailPrefix>-<documentId>-<chunkIndex>"`,
  5. save the chunk text in D1 (`corpus_chunks`) and mark the document `indexed`.
- `GET /api/corpus/documents` lists the signed-in user's documents with status, chunk count and size.
- `POST /api/corpus/query` `{ question }` → embeds the question, queries `VECTORS` (`topK: 50`), keeps only this user's vectors (hashed email prefix), joins the top 5 chunks from D1, and answers with `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (`max_tokens: 512`, `temperature: 0.2`) citing excerpts like `[1]`.
- Vectorize is eventually consistent: a freshly uploaded document becomes searchable after roughly a minute. Until then the query endpoint replies with a "try again shortly" message instead of an empty answer.
- Dev shares the **remote** `vakomana-vectors` index and Workers AI with production, but uses a local D1. Vectors written while testing locally therefore have no matching `corpus_chunks` rows in production D1; if they are left behind they can crowd out the real chunks in `topK: 50` and every query answers "Vector matches had no stored text". After wiping local dev data, clear them too:

  ```powershell
  cf vectorize vectors list --index-name vakomana-vectors --result-count 100
  cf vectorize vectors bulk-delete --index-name vakomana-vectors --ids <id> [<id> ...]
  ```

## Candidate profile — Profiler + transparent intent (Phase 1a)

- Table: `candidate_profile` (`web/migrations/0004_candidate_profile.sql`) — one row per email holding `full_name`, `location`, `salary_expectation`, `current_ctc`, `contract_preference` (`permanent` / `contract` / `either`), `notice_period_days`, `preferred_locations`, `work_model` (`onsite` / `hybrid` / `remote` / `either`), `skills` (JSON array) and `provenance` (JSON: per field `{ source, confidence, evidence }`).
- Page: `/profile` — lists every field with its source, confidence % and quoted evidence, then an edit form. Saving calls `PUT /api/profile`.
- `POST /api/profile/extract` — the **Profiler agent**: reads up to 60 indexed `corpus_chunks` (9 000 chars of context, labelled with `filename #chunk_index`), asks `@cf/meta/llama-3.1-8b-instruct-fp8-fast` (`FAST_MODEL`) for strict JSON (`response_format: json_object`, `temperature: 0`), and fills **only empty** fields — a value you typed is never overwritten. Every filled field is stored with `source: "corpus"`, the model's confidence (0–1, floored at 0.6) and a verbatim `evidence` quote. Fields the documents do not state come back as `0` / `""` / `[]` and are left alone.
- `GET /api/profile` → `{ email, profile, kyc }` for the session; `PUT /api/profile` validates (money 0–10 000 000, notice 0–365 days, enum options, `skills` as string or string[]) and upserts. Manual edits are recorded as `source: "manual"`, `confidence: 1`.
- Helpers live in `web/app/lib/profile.ts` (`rowToProfile`, `upsertProfile`, `extractJsonObject`, `clampConfidence`, `asStringList`, `CONTRACT_PREFERENCES`, `WORK_MODELS`) so Tailor / Interview can read the same profile later.
- Not built yet: the Playwright form-filler that would populate this profile from job-portal applications (the fields and buttons exist; a manual form stands in until then).

## Roadmap

See `VAKOMANA_JOBS_OS.md` (v4.3) for the full plan: KYC gate, personal corpus, CV tailor, job hunter, anticipatory modeling, and interview prep.

`docs/STATUS.md` cross-references that plan against what is live today: Day 1 (KYC gate) and Day 2 (personal corpus) are shipped, and the Phase 1a candidate profile (fields + provenance + Profiler agent, `0004_candidate_profile.sql`) is in the tree; Days 3–6 (hunter, tailor, forecast board, interview prep) and the upskilling/economics modules are still to be built, together with the schema and scraper runtime they need. The step-by-step plan for that work is `docs/PLAN.md`.
