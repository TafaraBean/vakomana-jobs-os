# Vakomana Jobs OS

Predictive end-to-end employment engine for South Africa (and the Zimbabwean diaspora).

- **web/** — Next.js (vinext) app on Cloudflare Workers: UI, API routes, and D1 / R2 / Vectorize bindings.
- **scraper/** — Python pipeline (own `venv`) for job-listing scraping and forecasting (COUNT+MONTH frequency tables now; Prophet/ARIMA later).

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

Bindings are declared in `web/cloudflare.config.ts` as `DB` (D1), `CORPUS` (R2) and `VECTORS` (Vectorize), and read in server code via `import { env } from "cloudflare:workers"`.

### D1 migrations

```powershell
cd web
cf d1 migrations apply d74276a3-ba64-4a2e-97e5-27c6cf7b8473 --local   # local dev D1 (.cloudflare/state)
cf d1 migrations apply d74276a3-ba64-4a2e-97e5-27c6cf7b8473           # remote D1
```

> `cf` needs its own auth: run `cf auth login`, or set `CLOUDFLARE_API_TOKEN`.

## Day 1 — KYC gate

- Form: `/kyc` (client component) → `POST /api/kyc` → D1 table `kyc_profiles`.
- Fields: full name, email, location, KYC tier 1-4, ID/work-rights document, NQF level, years of experience, languages, driver license.
- `GET /api/kyc` lists the latest 50 profiles.

## Roadmap

See `VAKOMANA_JOBS_OS.md` (v4.3) for the full plan: KYC gate, personal corpus, CV tailor, job hunter, anticipatory modeling, and interview prep.
