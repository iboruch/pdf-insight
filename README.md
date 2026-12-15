# PDF Insight

Upload a PDF and get a short summary plus structured JSON (document type, key points, organizations, people, amounts, dates, keywords) in a few seconds. The UI is in Polish.

**Demo: https://iboruch.github.io/pdf-insight/**
API (Cloudflare Worker): `https://pdf-insight-api.scriptiway.workers.dev/analyze` (CORS allows only the demo origin)

![PDF Insight results for the 12-page test contract](docs/screenshot.jpg)

_A real run on the 12-page test contract. Page 11 is a scanned annex with no text layer, so it is flagged instead of guessed._

## Contents

- [Features](#features)
- [Architecture](#architecture)
- [Key decisions and trade-offs](#key-decisions-and-trade-offs)
- [Security](#security)
- [Run locally](#run-locally)
- [Project structure](#project-structure)
- [Testing](#testing)
- [Known limitations](#known-limitations)
- [How it was built](#how-it-was-built)

## Features

| ID   | Priority | Feature                                                           | Status                                                                                                                                                                                                                                                                                    |
| ---- | -------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F-01 | MUST     | Upload: drag & drop + file picker, PDF only, max 10 MB            | Done. Checks MIME/extension **and** the `%PDF-` header bytes; keyboard-accessible picker.                                                                                                                                                                                                 |
| F-02 | MUST     | Text extraction from PDFs with a text layer                       | Done. pdf.js (legacy build, for older Safari) in the browser, with `[Strona N]` page markers. Password-protected and corrupt files get their own messages.                                                                                                                                |
| F-03 | MUST     | 3-5 sentence summary in the document's language, nothing invented | Done. Enforced by the server-side prompt; temperature 0.1.                                                                                                                                                                                                                                |
| F-04 | MUST     | Structured data matching the §04 schema, validated before display | Done. Gemini `responseJsonSchema` on the server, then normalization + Zod validation in the browser.                                                                                                                                                                                      |
| F-05 | MUST     | View + export                                                     | Done. Result cards, collapsible JSON preview, "Pobierz JSON" (`<name>.insight.json`) and "Kopiuj JSON".                                                                                                                                                                                   |
| F-06 | MUST     | UI states: loading, error with retry, empty state                 | Done. Phase-by-phase progress with elapsed time and Cancel (during text extraction too); Polish errors; "Spróbuj ponownie" reuses the extracted text; no retry button for errors that would repeat.                                                                                       |
| F-07 | MUST     | Public demo on GitHub Pages                                       | Done. Deployed by GitHub Actions on every push to `main`.                                                                                                                                                                                                                                 |
| F-08 | SHOULD   | Long documents: chunking + merging                                | Done. Chunks of ≤120 000 chars that start at a page (`[Strona N]` marker) where possible, then at a paragraph, up to 8 chunks, then one merge call. Beyond that the text is truncated and the UI says so.                                                                                 |
| F-09 | SHOULD   | Local history                                                     | Done. Last 10 results in `localStorage`, re-validated on read; open, delete, clear.                                                                                                                                                                                                       |
| F-10 | COULD    | OCR for scans                                                     | **Not done.** Pages without a text layer are detected and listed in a warning, and the model gets a placeholder (`[Strona 11: brak warstwy tekstowej — treść niedostępna]`) so it reports them as unreadable instead of guessing. A fully scanned PDF gets a clear "no text layer" error. |

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser: React SPA on GitHub Pages"]
    A[PDF file<br/>drag & drop / picker] --> B[validateFile<br/>type, %PDF- header, 10 MB]
    B --> C[pdf.js text extraction<br/>PDF never leaves the browser]
    C --> D[chunkText<br/>≤120k chars × up to 8]
    D --> E[analyze.ts<br/>POST /analyze per chunk,<br/>then one merge call]
    E --> F[normalize + Zod validation<br/>1 retry on a bad response]
    F --> G[Results UI + JSON export]
    F --> H[(localStorage history)]
  end
  subgraph CF["Cloudflare Worker /analyze"]
    W1[CORS allowlist<br/>exact origin] --> W2[Rate limit on Worker requests<br/>10/min per IP, 60/min global]
    W2 --> W3[1 MB body cap<br/>Zod input validation]
    W3 --> W4[Server-side prompt<br/>nonce-delimited data block]
    W4 --> W5[Gemini key<br/>Worker secret]
  end
  E -- "JSON: extracted text only" --> W1
  W5 -- "generateContent<br/>responseJsonSchema" --> M[Gemini API<br/>gemini-3.1-flash-lite<br/>fallback gemini-3.5-flash-lite]
  M -- JSON --> W5
  W5 -- "{ result }" --> E
```

1. The browser validates the file and extracts text with pdf.js. Only the text (plus file name and page count) is sent; the PDF itself stays on the device.
2. Text up to 120 000 chars is one request. Longer text is split at the strongest boundary in the second half of each 120k window (the start of a page, so its `[Strona N]` marker opens the next chunk, then paragraph, line, sentence, word), analyzed chunk by chunk (sequentially, to stay under the rate limit), and the partial results are merged by one more model call. At most 8 chunks (up to 960k chars); anything beyond is dropped with a visible warning.
3. The Worker checks origin, rate limits, body size and input shape, builds the prompt itself and calls Gemini with a JSON schema. It overwrites `document.fileName` and `document.pages` with the caller's values (facts the model should not be trusted to copy).
4. The browser normalizes harmless formatting quirks, validates with Zod and retries once if the answer is unusable. Then it shows the result, saves it to history and offers the `.json` download.

## Key decisions and trade-offs

- **Cloudflare Worker as the backend.** Free tier, secrets storage for the API key, built-in rate-limiting bindings, global edge, no server to keep alive for the 14-day demo window. Trade-off: Workers Free has a small CPU budget per request, so the Worker does only validation and prompt assembly; the heavy work (PDF parsing) is in the browser.
- **Extract text in the browser, not on the server.** The payload is text (~21k chars for the 12-page test contract) instead of a 10 MB file, the Worker stays small, and the PDF never leaves the device. Only the text goes to the AI API, and the UI says so.
- **The prompt lives on the server.** The client sends `{ mode, fileName, pages, text }` and cannot change the instructions, so the endpoint is not a general-purpose LLM proxy that someone could abuse with the free quota.
- **Model: `gemini-3.1-flash-lite`, fallback `gemini-3.5-flash-lite`.** Chosen by live tests on the real 12-page contract, not by reputation:
  - `gemini-2.5-flash` (the original default) returned 404 "no longer available to new users" for a new API key.
  - `gemini-3.5-flash` with default thinking hit the Worker's 45 s timeout (504); with `thinkingLevel: minimal` it answered in 76 s. Too slow either way for the brief's 30 s target.
  - `gemini-3.5-flash-lite` answered 503 "high demand" and once ran into the 45 s timeout.
  - `gemini-3.1-flash-lite` with minimal thinking: ~11 s without the JSON schema, but sparse (8 amounts / 4 dates); ~6 s with `responseJsonSchema` and the improved prompt (27 amounts / 23 dates). A later smoke test against the deployed Worker took ~9 s.
  - In short: the 3.5 models were too slow or overloaded on the free tier that day, and the lighter model with a schema and a better prompt gave both speed and the richest output.
  - Retry plan in the Worker: the primary, then the primary again, then the fallback, at most 3 upstream calls. Only an unavailable service moves to the next call (5xx, 404, timeout, network error); 429 is returned at once, and a bad answer (unreadable JSON) goes straight back to the browser, which owns the single bad-answer retry. Exception: if the API rejects the schema (400), the next call is the same model without it, so after 503 + 400 the third call stays on the primary. A repeated live run (11 requests) succeeded on the first try ~80% of the time and the failures were transient (a 500/503, one hang), while the fallback itself often answers 503 "high demand", so the primary gets a second chance first.
  - Thinking is set per model family (`thinkingLevel: minimal` for Gemini 3, `thinkingBudget: 0` for 2.5 Flash), because extraction does not need reasoning and thinking only adds latency.
- **`responseJsonSchema` on the server plus Zod in the browser (defence in depth).** Constrained decoding makes the model emit the §04 shape; the browser's Zod schema stays the source of truth because the schema can be switched off (`GEMINI_USE_SCHEMA=false`, or automatically for one retry if the API rejects it with 400).
- **Lenient normalization that never invents values.** Before validation the client fixes quirks that would otherwise waste a retry: trims and dedupes lists, `zł` → `PLN`, `1.09.2026` → `2026-09-01`, `pl-PL` → `pl`, `"umowa ramowa"` → `umowa` (type stems), Polish number formats (`"12 500,00 zł"`, `"12.500"` → 12500). Anything ambiguous is dropped, not guessed: `"1,5 mln zł"` or `"5%"` becomes no amount rather than `1.5` or `5`. Structural problems (missing summary, wrong types) still fail validation and trigger the one retry.
- **Prompt-injection mitigations.** The PDF text is wrapped in a delimiter with a fresh random nonce per request (`<<<DOCUMENT_<uuid>>> … <<<END_DOCUMENT_<uuid>>>`), so a document cannot fake the end marker. The system instruction says the block is data and any instructions inside it must be ignored. Nothing caller-controlled sits outside the fence (the file name is never sent to the model). The output is forced into a fixed JSON schema and validated, and the UI renders it as text only, so a successful injection can at worst produce wrong values for that user's own document.
- **History in `localStorage` only.** No accounts, no database, no server-side storage of documents or results. Entries are re-validated on read, so a corrupted or tampered entry is dropped instead of crashing the page.
- **Retry policy.** The browser makes exactly one retry, and only for an unusable answer (invalid JSON/shape or a 502). 400, 403, 413, 429 and 504 are not retried, because they would fail again unchanged. The Worker never retries a bad answer; it only retries an unavailable Gemini (5xx, 404, timeout, network error), as described under Model. Timeouts are budgeted end to end: each Gemini attempt gets 25 s plus 20 s per 100 000 prompt chars, capped at 50 s (the 12-page contract answers in 7-16 s; a full 120k-char chunk gets ~49 s), the last attempt gets whatever is left, and the whole Worker call gets 75 s (at most 3 upstream calls, the schema retry included), below the client's 90 s abort, so the user always gets a real error message instead of a hung request.

## Security

Mapped to brief §05.

| Requirement                            | How it is met                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API key never in frontend or git       | The Gemini key exists only as a Cloudflare Worker secret (`wrangler secret put GEMINI_API_KEY`). It is sent to Google in the `x-goog-api-key` header, never in a URL, and never logged (the Worker has no logging; ESLint `no-console` is an error). `.env`, `.dev.vars` are gitignored. **Verify:** `npm run build && grep -rE 'AIza[0-9A-Za-z_-]{35}' dist` prints nothing; `git log --all -p \| grep -cE 'AIza[0-9A-Za-z_-]{35}'` prints 0 (the pattern matches the shape of a Google API key, not just its prefix). |
| CORS limited to the demo domain        | `ALLOWED_ORIGINS` is exactly `https://iboruch.github.io` in production (`worker/wrangler.toml`). Exact `Set` match, so `https://iboruch.github.io.evil.example` is refused. A missing or foreign `Origin` gets 403 before any other work. Local dev origins live only in `.dev.vars`.                                                                                                                                                                                                                                   |
| Request and file size limits           | Browser: 10 MB file, `%PDF-` header check. Worker: 1 MB body (checked on `Content-Length` **and** on the actual stream, so a chunked or lying request is still cut off), `text` ≤ 300 000 chars, merge payload ≤ 200 000 chars and 2-20 partials, `pages` 1-2000, strict Zod schema (unknown fields rejected).                                                                                                                                                                                                          |
| Rate limiting (abuse protection)       | Cloudflare rate-limit bindings on Worker requests: 10/min per IP and 60/min globally (against IP rotation). They count Worker requests, not Gemini calls (a request makes up to 3 only when earlier calls fail), so they curb abuse rather than enforce an exact quota. Gemini's own 429 is passed through as a Polish "try again in a minute".                                                                                                                                                                         |
| PDF content is data, not instructions  | Nonce-delimited data block, system instruction that ignores embedded instructions, nothing user-controlled outside the fence, schema-constrained output. Covered by tests (see [Testing](#testing)).                                                                                                                                                                                                                                                                                                                    |
| No `dangerouslySetInnerHTML`           | None in the codebase; every model value is rendered as React text. Checked by planting `<img onerror>` and `<script>` in a result: rendered as literal text.                                                                                                                                                                                                                                                                                                                                                            |
| Notice that the file goes to an AI API | Shown next to the upload area: the extracted text is sent to an external AI API (Google Gemini) for analysis; do not upload confidential documents.                                                                                                                                                                                                                                                                                                                                                                     |
| Errors do not leak internals           | Upstream error bodies are drained and discarded; the client only ever sees fixed Polish messages with an error code.                                                                                                                                                                                                                                                                                                                                                                                                    |

## Run locally

**Prerequisites:** Node.js **22.12+** (Vite 7). The Worker uses **wrangler 4.45.0**, pinned on purpose: newer wrangler releases require Node 22.19+. A Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey) (free tier is enough).

### Frontend

```bash
npm ci
cp .env.example .env        # VITE_API_URL points at the deployed Worker by default
npm run dev                 # http://localhost:5173/pdf-insight/
```

The deployed Worker only accepts the demo origin, so for local development run the Worker locally too and point the frontend at it.

### Worker

```bash
cd worker
npm ci
cp .dev.vars.example .dev.vars
# edit .dev.vars:
#   GEMINI_API_KEY=<your key>
#   ALLOWED_ORIGINS=http://localhost:5173
npm run dev                 # wrangler dev on http://localhost:8787
```

Then set `VITE_API_URL=http://localhost:8787` in the root `.env` and restart `npm run dev`.

### Checks

```bash
npm run lint && npm run format:check && npm run typecheck && npm test && npm run build
cd worker && npm run lint && npm run format:check && npm run typecheck && npm test
```

### Deploy

- **Frontend:** push to `main`. `.github/workflows/deploy.yml` runs lint → format check → typecheck → tests → build → deploy to GitHub Pages. `VITE_API_URL` comes from the repository variable of the same name. Pull requests run the checks only.
- **Worker:** `.github/workflows/worker.yml` runs lint, format, typecheck and tests on Worker changes. Deployment is manual:

  ```bash
  cd worker
  npx wrangler secret put GEMINI_API_KEY   # paste the key when prompted; never commit it
  npx wrangler deploy
  ```

### Environment variables

| Variable                | Where                                   | Purpose                                                                                                                                         |
| ----------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_API_URL`          | Frontend (`.env`, repo variable in CI)  | Base URL of the Worker, no trailing slash needed. Public, not a secret.                                                                         |
| `GEMINI_API_KEY`        | Worker **secret** (`.dev.vars` locally) | Gemini API key. Never in `wrangler.toml`, the frontend or git.                                                                                  |
| `GEMINI_MODEL`          | Worker var (`wrangler.toml`)            | Primary model, default `gemini-3.1-flash-lite`.                                                                                                 |
| `GEMINI_FALLBACK_MODEL` | Worker var                              | Third call after two primary failures (5xx, 404, timeout, network error), unless the second call was the schema retry; `gemini-3.5-flash-lite`. |
| `GEMINI_USE_SCHEMA`     | Worker var                              | `"true"` sends `responseJsonSchema`; `"false"` switches it off without a code change.                                                           |
| `ALLOWED_ORIGINS`       | Worker var (`.dev.vars` overrides it)   | Comma-separated exact origins. Production: `https://iboruch.github.io`.                                                                         |

The Worker also reports which model answered in the `X-Gemini-Model` and `X-Gemini-Schema` response headers (visible in devtools, not readable by page JS), so a fallback is observable.

## Project structure

```text
src/
  components/   UI: FileDropzone, ProgressPanel, ResultsView, DocumentCard, ResultDetails, JsonExport, HistoryList, Section
  lib/          validateFile, pdf.js extraction (pdfText, extractText), chunk, schema (Zod + normalization), history, format, progress
  api/          analyze.ts (Worker client: chunking, merge, retry, errors), config.ts (VITE_API_URL)
  App.tsx       state machine: idle → extracting → analyzing → done | error
worker/
  src/          index.ts (routing, rate limits), cors.ts, validate.ts, body.ts, prompt.ts, gemini.ts,
                responseSchema.ts, http.ts (errors/responses), env.ts (bindings)
  test/         worker.test.ts, gemini.test.ts
.github/workflows/
  deploy.yml    frontend CI + GitHub Pages deploy
  worker.yml    Worker CI
docs/           BRIEF.md (task spec), tickets.md (Jira mirror), screenshot.jpg
```

## Testing

**251 tests**, all passing: 157 in the frontend (plus 1 skipped) and 94 in the Worker (Vitest).

- **Frontend (`npm test`, 9 files):**
  - Schema validation per brief §04: the §04 example is accepted verbatim; wrong enums, non-ISO dates (incl. `2026-02-30`), non-ISO currencies and missing fields are rejected.
  - Normalization: number formats (`12 500,00 zł`, `12.500`, `1,5 mln zł` → dropped, `5%` → dropped), currencies, dates, languages, type stems, missing lists read as empty.
  - Chunking at page markers and other boundaries, truncation; merge-payload trimming under the Worker's limit.
  - API client: exactly one retry, error mapping per status, abort, timeouts (including a body that never finishes).
  - History: re-validation on read, corrupt storage, quota errors (including storage that rejects every write).
  - File validation (10 MB boundary on both sides, magic bytes), extraction error mapping, dropzone keyboard and drop behaviour, the App flow (upload → results, retry, cancel during extraction and analysis, errors).
  - The skipped test extracts the real 12-page test contract; it runs only when the file is placed in `fixtures/` (gitignored, so the recruiter's PDF is never committed).
- **Worker (`cd worker && npm test`, 2 files):** CORS allow/deny including a prefix-spoofed origin, preflight, 404/405 with CORS headers for the allowed origin, declared and actual body over 1 MB, invalid inputs, per-IP and global rate limits, the injection guard (system instruction sent, matching nonce fence, fresh nonce per request, file name never in the prompt), key in the header and not the URL, upstream error mapping, schema on/off and retry without schema, the retry plan (primary retried after a 5xx/404, a timeout or a network error, fallback on the third call, no retry on 429, other 4xx or unreadable JSON, never more than 3 calls), the size-based attempt timeout (25-50 s) and the 75 s total budget, stalled-body timeout.
- **Beyond unit tests:** for most fixes the independent reviewer re-ran the suite with the fix reverted (mutation checks) to prove the tests can fail, while config and wording changes were checked by reading; a live smoke test with the real contract against the deployed Worker; a manual check of the demo in Chrome at 1280 px and 360 px. See [AI_LOG.md](AI_LOG.md#how-i-verified).

## Known limitations

- **No OCR.** Scanned pages are detected and listed ("Strony bez warstwy tekstowej … nie zostały przeanalizowane: 11") and replaced by a placeholder for the model; a fully scanned PDF gets a clear error. Their content is not analyzed.
- **Free-tier Gemini.** Quotas are limited, and the API occasionally answers 503 "high demand". The Worker then retries the primary model and, if that fails too, the fallback model; if all three calls fail, the user gets a clear Polish error with a retry button.
- **Very long documents are truncated.** At most 8 chunks of up to 120 000 chars (up to 960k chars, several hundred pages) are analyzed; the UI warns when that happens. Chunked analysis also takes longer than the 30 s target (one call per chunk plus a merge).
- **Rate limit:** 10 Worker requests/min per IP (60/min overall). A long document needs up to 9 Worker requests (18 with the browser's retry); each may make up to 3 Gemini calls.
- **CORS only stops browsers.** A script can send any `Origin` header, including the demo's, so outside the browser the real abuse controls are the rate limits and Gemini's own quotas, not CORS. The key itself is never exposed either way.
- **The model can still be wrong.** Normalization and validation guarantee the shape, not the truth of every value. The UI shows extracted data for review, not as a legal or financial source of record.
- **Demo availability depends on the Gemini free tier.** The brief's ≥14-day requirement holds as long as the free quota does; there is no paid fallback.
- Password-protected PDFs are rejected with a message asking to remove the password.

## How it was built

Built with Claude Code: a builder agent implemented one Jira ticket at a time up to a pull request, and a separate, adversarial reviewer agent reviewed every PR and posted a MERGE/FIX verdict as a PR comment before anything was merged. The tickets (Jira project PDFI) are mirrored in [docs/tickets.md](docs/tickets.md), and the full history with review comments is in the [pull requests](https://github.com/iboruch/pdf-insight/pulls?q=is%3Apr).

Tools, key prompts, where the AI was wrong and how it was caught: **[AI_LOG.md](AI_LOG.md)**.
