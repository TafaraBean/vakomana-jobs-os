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

## Roadmap

See `VAKOMANA_JOBS_OS.md` (v4.3) for the full plan: KYC gate, personal corpus, CV tailor, job hunter, anticipatory modeling, and interview prep.
