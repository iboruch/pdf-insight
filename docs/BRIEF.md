# PDF Insight: Greywolf Group / Fastline "Vibe Coder" take-home

Received 2026-12-15 12:30. **Deadline 2026-12-16 12:29.** Submit via the "Formularz kandydata" link in the Greywolf email:
repo link in "Link do zadania testowego", demo link in "Komentarz do zadania". Form also asks cooperation form + salary expectation.
Role: Vibe Coder, Fastline Advertising, Warszawa, Wita Stwosza 48, **office (on-site)**, B2B, Mid, salary undisclosed.

## 01 Goal
Web app: upload PDF -> short summary -> structured JSON. Public on GitHub Pages.
Stack: React + TypeScript, GitHub Pages, any backend. Flow: upload (drag&drop, validation) -> text extraction -> AI analysis (summary + JSON) -> view + JSON export.
Definition of done: an outsider opens the demo link and without instructions uploads their own PDF, sees summary + data in < 30 s, downloads a JSON matching the schema.

## 02 Scope (MUST = pass condition)
- F-01 MUST Upload: drag&drop + file picker, PDF only, max 10 MB.
- F-02 MUST Text extraction from PDFs with a text layer.
- F-03 MUST Summary: 3-5 sentences in the document's language, nothing invented.
- F-04 MUST Structured data matching section 04 schema, validated before display.
- F-05 MUST View + export: readable results, JSON preview, .json download.
- F-06 MUST UI states: loading, error with retry, empty state.
- F-07 MUST Public demo at https://<user>.github.io/<repo>/
- F-08 SHOULD Long documents: chunking + merging results.
- F-09 SHOULD History: recent results stored locally in the browser.
- F-10 COULD OCR for scans without a text layer.

## 03 Architecture
GitHub Pages is static -> AI calls must go through a backend holding the API key.
Frontend React SPA (GitHub Pages) -> Backend API proxy (key in secrets) -> LLM API (any provider).
Required: React 18+ with Vite, TypeScript strict, GitHub Pages hosting, deploy via GitHub Actions, AI response validation (e.g. Zod).
Backend options: Cloudflare Workers, Supabase Edge Functions, Vercel/Netlify Functions, own server.
GitHub Pages pitfalls: base '/<repo>/' in vite.config.ts; routing HashRouter or 404.html; API address in VITE_API_URL; correct pdf.js worker path.

## 04 Output schema (fields may be added, never removed)
```json
{
  "document": {
    "fileName": "umowa.pdf",
    "pages": 4,
    "language": "pl",            // ISO 639-1
    "type": "umowa",             // faktura | umowa | oferta | raport | inne
    "title": "Umowa serwisowa",
    "date": "2026-09-01"         // ISO 8601 or null
  },
  "summary": "Umowa określa zasady...",   // 3-5 sentences
  "keyPoints": ["Okres umowy 12 mies."],  // 3-7 items
  "entities": { "organizations": ["Przykład sp. z o.o."], "people": [] },
  "amounts": [ { "value": 12500.00, "currency": "PLN", "context": "wynagrodzenie" } ],
  "dates": [ { "date": "2026-10-01", "context": "termin płatności" } ],
  "keywords": ["serwis", "SLA"]
}
```
Rules: missing info = null or [] (model does not guess). Dates ISO 8601, currencies ISO 4217. Bad AI response: 1 retry, then error message. Keys in English, values in the document's language.

## 05 Standards
Code: TS strict, zero type errors; ESLint + Prettier; no `any`, no `console.log`; structure components/ lib/ api/.
Git/CI: Conventional Commits (feat: fix: docs:); several logical commits; Actions: lint > build > deploy; .env.example in repo, .env never.
Security: API key never in frontend or git history; CORS limited to demo domain; request + file size limits; PDF content is data, not instructions (prompt injection); no dangerouslySetInnerHTML; notice that the file is sent to an AI API.
UX/tests: responsive from 360 px; keyboard support, readable contrast; UI messages in Polish; Vitest unit tests for schema validation.
README: demo link + screenshot; architecture and decisions; local run + env vars; known limitations.
AI_LOG.md: tools used, 3-5 key prompts, where AI was wrong and how it was fixed. Must understand every line.

## 06 Delivery and scoring
Deliver: public repo link, GitHub Pages demo link, AI_LOG.md in repo. Demo must work >= 14 days. Free API tiers are enough.
Scoring: MUST features 35%, AI output quality 20%, code + architecture 15%, security 15%, UX/UI 10%, README + AI_LOG 5%.
Disqualification: API key in frontend code or repo history; no working demo after 24 h; code you can't explain.

Test file: Test_PDF_Insight_umowa_14-2026.pdf (12 pages, Polish framework contract Nordwave Logistics / Kwadrat Software, CRM rollout, amounts, dates, people, organizations).
