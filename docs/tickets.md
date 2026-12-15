# Tickets

Mirror of the Jira project **PDFI**. Each ticket was implemented by the builder agent on its own branch, reviewed by an independent reviewer agent (verdict posted as a PR comment), and merged into `main` only after a MERGE verdict.

| Ticket | Title | PR | Status |
| --- | --- | --- | --- |
| PDFI-1 | Frontend scaffold + CI | [#2](https://github.com/iboruch/pdf-insight/pull/2) | Done |
| PDFI-2 | Backend: Cloudflare Worker proxy for Gemini | [#1](https://github.com/iboruch/pdf-insight/pull/1), [#5](https://github.com/iboruch/pdf-insight/pull/5) | Done |
| PDFI-3 | Upload, validation and PDF text extraction | [#3](https://github.com/iboruch/pdf-insight/pull/3) | Done |
| PDFI-4 | AI analysis client, Zod schema, chunking | [#4](https://github.com/iboruch/pdf-insight/pull/4) | Done |
| PDFI-5 | Results UI, JSON export, history | [#6](https://github.com/iboruch/pdf-insight/pull/6), [#7](https://github.com/iboruch/pdf-insight/pull/7) | Done |
| PDFI-6 | Documentation: README, AI_LOG, tickets | [#8](https://github.com/iboruch/pdf-insight/pull/8) | Done |
| PDFI-7 | Polish before submission | [#9](https://github.com/iboruch/pdf-insight/pull/9) | Done |
| PDFI-8 | Worker resilience: retry the primary before the fallback | [#10](https://github.com/iboruch/pdf-insight/pull/10) | Done |

## PDFI-1: Frontend scaffold + CI

- Vite 7 + React 18 + TypeScript strict (`strict`, `noUncheckedIndexedAccess`), `base: '/pdf-insight/'` for GitHub Pages.
- Structure `src/components/`, `src/lib/`, `src/api/`; `VITE_API_URL` read in `src/api/config.ts`; `.env.example`.
- ESLint 9 (`no-console`, `no-explicit-any` as errors), Prettier 3, Vitest (jsdom).
- GitHub Actions: lint → format check → typecheck → test → build → deploy to Pages; PRs run checks only.

PR [#2](https://github.com/iboruch/pdf-insight/pull/2). Review: MERGE (low findings only).

## PDFI-2: Backend: Cloudflare Worker proxy

- `POST /analyze` with modes `analyze` and `merge`; Polish error messages with stable codes.
- Gemini key only as a Worker secret, sent in a header; no logging.
- CORS: exact allowlist, production = `https://iboruch.github.io`.
- Limits: 1 MB body (header and stream), 300 000-char text, strict Zod input; rate limits 10/min per IP and 60/min global.
- Prompt on the server; document text inside a per-request nonce fence; file name never sent to the model.
- Worker lint, format, typecheck and tests in `.github/workflows/worker.yml`.

PR [#1](https://github.com/iboruch/pdf-insight/pull/1). Review: FIX (file name outside the fence, injection guard untested, Worker not linted, localhost in production CORS, plus lows), then MERGE after a delta re-review.

Follow-up PR [#5](https://github.com/iboruch/pdf-insight/pull/5) after the first live test: `gemini-2.5-flash` returned 404 for new keys, so the default became `gemini-3.1-flash-lite` with fallback `gemini-3.5-flash-lite`, `responseJsonSchema`, thinking config per model family, a 40 s per-attempt / 80 s total time budget (25-50 s by prompt size / 75 s since PDFI-8), and a richer extraction prompt. Review: MERGE.

## PDFI-3: Upload, validation and PDF text extraction

- Drag & drop + accessible file picker; PDF only (MIME/extension and `%PDF-` header), max 10 MB, Polish messages.
- pdf.js legacy build (older Safari), worker emitted under the Pages base path, lazy-loaded.
- Page markers, line breaks from `hasEOL`; typed errors for no text layer, password, corrupt file.
- `fixtures/` gitignored so the test contract is never committed.

PR [#3](https://github.com/iboruch/pdf-insight/pull/3). Review: MERGE; two low-medium items (validation outside `try`, focus loss while busy) carried into PDFI-5 and fixed there.

## PDFI-4: AI analysis client, schema and chunking

- Zod schema for brief §04 with strict validation; normalization of model quirks that never invents values.
- `analyzeDocument()`: calls the Worker, validates every response, exactly one retry on a bad answer, no retry on 400/403/413/429/504, timeouts and abort.
- Chunking ≤120 000 chars, preferring paragraph boundaries (pages are separated by blank lines), up to 8 chunks, merge call; partials trimmed to fit the Worker's merge limit.
- Vitest tests for schema validation, normalization, chunking and the client.

PR [#4](https://github.com/iboruch/pdf-insight/pull/4). Review: FIX (amount parser turned `"1,5 mln zł"` into 1.5 and `"12.500 zł"` into 12.5; merge payload could exceed the Worker limit; plus lows), then MERGE after a delta re-review.

## PDFI-5: Results UI, export and history

- One state machine (idle → extracting → analyzing → done | error) with Cancel and stale-run protection.
- Result cards, amounts and dates tables (pl-PL), JSON preview, download and copy.
- Loading / error with retry / empty states; scanned-page and truncation warnings; privacy notice.
- Last 10 results in localStorage, re-validated on read.
- Responsive from 360 px, keyboard focus management, AA contrast, `aria-live` progress.

PR [#6](https://github.com/iboruch/pdf-insight/pull/6). Review: MERGE; one test gap (the cancel test could not fail) and a few low items, addressed in follow-up PR [#7](https://github.com/iboruch/pdf-insight/pull/7).

## PDFI-6: Documentation

- README: demo link, screenshot, features vs brief, architecture diagram, decisions, security, local run, env vars, structure, testing, known limitations.
- AI_LOG.md: tools, key prompts, where the AI was wrong and how it was fixed, verification.
- This file.

Chunking (F-08) and history (F-09), originally planned here, were delivered in PDFI-4 and PDFI-5.

## PDFI-7: Polish before submission

- Cancel during text extraction too: aborts the pdf.js loading task; the run-id guard drops anything that still arrives.
- Chunking prefers the start of a page (`[Strona N]` marker) over paragraph breaks; the old form-feed boundary never matched.
- History keeps results added this session when storage is readable but every write fails (quota), newest first, without reviving entries deleted in another tab.
- Worker: 404 for the allowed origin carries CORS headers, so the app can read the JSON error; a foreign origin gets 403 on any path.
- GitHub Actions moved to the Node 24 majors (checkout v7, setup-node v7, upload-pages-artifact v5, deploy-pages v5).

## PDFI-8: Worker resilience

- A repeated live measurement (11 runs, 12-page contract) gave ~80% first-try success: one 502 (primary 5xx, then the fallback failed too) and one 504 (the primary hung until the 40 s timeout, with no fallback after a timeout).
- New plan in `generateJson`: primary, primary again on a 5xx, 404, timeout or network error, then the fallback with the remaining budget. At most 3 upstream calls (the schema retry included) and 75 s in total, below the client's 90 s.
- Per-attempt timeout scales with the prompt: 25 s + 20 s per 100 000 chars, capped at 50 s (~49 s for a full 120k-char chunk).
- Unreadable model JSON is returned at once as `bad_model_output`; the brief's single bad-answer retry stays in the browser.
- 429 is still returned at once; a 400 with the schema on is still retried once without it on the same model (so after 503 + 400 the third call stays on the primary).
- Worker tests for the plan, the 3-call cap, the budget cap, the size-based timeout, 429 without retry and bad JSON without retry.

PR [#10](https://github.com/iboruch/pdf-insight/pull/10). Review: FIX (one-retry rule, size-aware timeout, call-count docs) → fixed → MERGE after a delta re-review. Live after deploy: 11/12 contract runs answered on the first Worker response; a 118k-char chunk took 6-20 s, a merge call 6-9 s.
