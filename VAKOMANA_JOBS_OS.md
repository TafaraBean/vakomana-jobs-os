# Vakomana Jobs OS v4.3 - Predictive End-to-End Employment Engine (SA First)

## 1. What We're Building
AI-native platform that predicts when SA jobs will open, builds personal corpus from forms, tailors CVs, auto-applies, and coaches until offer. Target: SA + Zim diaspora, especially currently unemployed.

## 2. Core Problem
Reactive job boards, no forecast, generic CV spam, no interview prep, upfront fees kill jobless market.

## 3. Market & KYC Gate (Day 1)
KYC = Know Your Customer onboarding. Fields: ID/work rights, NQF level, experience, location, language, driver license.

Tiers:
- Tier1 SA citizen matric: retail, call centre, learnerships
- Tier2 SA citizen diploma/degree: grad programs, corporate PNet
- Tier3 Zim permit/asylum: scarce skills, SME, tech, freelance
- Tier4 No permit: side hustle + upskilling until docs ready

## 4. Personal Corpus + Transparent Intent
Repo ingest: CVs, certs, transcripts via R2. Vector store: Cloudflare Vectorize. Corpus Builder: Every Playwright form fill that asks salary expectation, current CTC, perm/contract/in-between, notice period, preferred location/model gets extracted and saved to D1 personal profile. Transparent Intent Agent: Always states "I think you want X because Y from corpus, confidence Z%, source: form date" User can correct.

## 5. Economics For Jobless
Free = repo + 3 tailored CVs + hunter feed + 90-day forecast. R99 = Interview Prep Pack at interview granted moment. R199/mo = auto-apply 50 + upskilling tracker (first month free). R799 = success fee on offer. Affiliate from ALX, Coursera, Udemy, SETA. YouTube curated playlists as free fallback when broke, track progress not just certs.

## 6. Core Modules
- Advisor: gap analysis repo vs JD
- CV Tailor: RAG JD + repo + corpus, ATS CV + cover PDF/DOCX
- Hunter: daily Worker cron scrape PNet, LinkedIn, Indeed, CareerJunction, company career pages only, deduplicate, filter by KYC tier
- Upskilling: ALX, Coursera, Google, Udemy, SETA + YouTube fallback
- Anticipatory Modeling [MOAT - JOB LISTINGS ONLY]: Scrape only job opening listings, keep old listings as history. Track per company/role/month/frequency. Start with COUNT+MONTH frequency table, upgrade to Prophet/ARIMA later. Output: "KPMG Audit Associate opens early Sept 78% last 4yrs, staff stack SQL+IFRS+Excel, finish X by Aug 15" + auto curriculum
- Interview Prep + Mock Tech Assessment [EDGE]: Triggers on Interview Granted. Company/interviewer LinkedIn scrape, 30+ STAR+technical+company Qs, voice mock via Vapi later, for now text scoring, mock tests Excel/SQL/coding, prep sheet with salary bands, thank-you email + debrief

## 7. Zero-Cost Prototype Implementation Plan
Stack: Cloudflare Pages + Workers + D1 + R2 + Vectorize + Cloudflare Access login portal whitelisting only 3 dev emails. No Supabase, no Pinecone, no VPS.
Day1 Shell: http://Next.js on Pages, Access gate, KYC form saves to D1 starts corpus
Day2 Repo: R2 upload, Vectorize embeddings, simple RAG chat over docs
Day3 Hunter: Worker cron 6am scrape PNet public pages, dump to D1, filtered feed UI
Day4 Tailor: Prompt + RAG, PDF gen client side
Day5 Anticipatory Mock: Manual scrape 50 historical listings with dates, frequency table per company/role in D1, forecast board
Day6 Interview Agent: Trigger button, generates prep sheet + 20 Qs, shows transparent intent bar
Day7 Test: 5 beta users via Access invite, log corpus auto-fill success
Costs: R0. Keep Vapi + Prophet for v2 post validation.

## 8. End Goal Metrics
One dashboard: forecast + daily matches + tailored CVs + 1-click apply + course tracker + interview prep. North Star: 2x interview rate in 30 days, 70% offer post-prep.
