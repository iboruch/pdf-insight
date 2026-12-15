import { chunkText } from '../lib/chunk';
import { parseAnalysis, type AnalysisResult } from '../lib/schema';
import { API_URL, isApiConfigured } from './config';

export type AnalysisErrorCode =
  | 'not_configured'
  | 'empty_text'
  | 'invalid_request'
  | 'forbidden'
  | 'too_large'
  | 'rate_limited'
  | 'bad_response'
  | 'upstream'
  | 'timeout'
  | 'network'
  | 'aborted';

/** Every failure of analyzeDocument; `message` is Polish and safe to show in the UI. */
export class AnalysisError extends Error {
  override readonly name = 'AnalysisError';

  constructor(
    readonly code: AnalysisErrorCode,
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

const MESSAGES: Record<AnalysisErrorCode, string> = {
  not_configured: 'Usługa analizy nie jest skonfigurowana (brak adresu API).',
  empty_text: 'Dokument nie zawiera tekstu do analizy.',
  invalid_request: 'Nie udało się przygotować zapytania do analizy. Spróbuj ponownie.',
  forbidden: 'Ta strona nie ma dostępu do usługi analizy.',
  too_large: 'Dokument jest zbyt duży do analizy.',
  rate_limited: 'Zbyt wiele zapytań — spróbuj za minutę',
  bad_response: 'Model AI zwrócił niepoprawną odpowiedź. Spróbuj ponownie.',
  upstream: 'Usługa AI jest chwilowo niedostępna. Spróbuj ponownie za chwilę.',
  timeout: 'Analiza trwała zbyt długo. Spróbuj ponownie lub użyj krótszego dokumentu.',
  network: 'Brak połączenia z usługą analizy. Sprawdź internet i spróbuj ponownie.',
  aborted: 'Analiza została przerwana.',
};

const fail = (code: AnalysisErrorCode, status?: number) =>
  new AnalysisError(code, MESSAGES[code], status);

// Statuses the Worker returns for requests that would fail again unchanged.
const NO_RETRY: Partial<Record<number, AnalysisErrorCode>> = {
  400: 'invalid_request',
  403: 'forbidden',
  413: 'too_large',
  429: 'rate_limited',
  504: 'timeout',
};

// The Worker gives Gemini 45 s; this covers that plus network overhead.
export const REQUEST_TIMEOUT_MS = 60_000;

export interface AnalyzeOptions {
  /** Extracted document text; long text is chunked and merged automatically. */
  text: string;
  fileName: string;
  pages: number;
  signal?: AbortSignal;
  /** Called before each model call: step is 1-based; total includes the merge call. */
  onProgress?: (step: number, total: number) => void;
  /** Per-request timeout; mainly for tests. */
  timeoutMs?: number;
}

type RequestBody =
  | { mode: 'analyze'; fileName: string; pages: number; text: string }
  | { mode: 'merge'; fileName: string; pages: number; partials: AnalysisResult[] };

/** A failure worth one more attempt: the model answered, just not usably. */
class RetryableFailure {
  constructor(readonly error: AnalysisError) {}
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

async function post(
  body: RequestBody,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<Response> {
  if (signal?.aborted) throw fail('aborted');
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort);
  try {
    return await fetch(`${API_URL}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    if (signal?.aborted) throw fail('aborted');
    throw fail(timedOut ? 'timeout' : 'network');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

/** One HTTP round trip. Returns a validated result, a RetryableFailure, or throws. */
async function attempt(
  body: RequestBody,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<AnalysisResult | RetryableFailure> {
  const res = await post(body, signal, timeoutMs);
  const payload = await readJson(res);

  if (res.ok) {
    const raw = isRecord(payload) ? payload['result'] : undefined;
    // fileName and pages are facts we know; never depend on the model copying them.
    if (isRecord(raw) && isRecord(raw['document'])) {
      raw['document'] = { ...raw['document'], fileName: body.fileName, pages: body.pages };
    }
    const parsed = parseAnalysis(raw);
    return parsed.success ? parsed.data : new RetryableFailure(fail('bad_response', res.status));
  }

  const terminal = NO_RETRY[res.status];
  if (terminal) throw fail(terminal, res.status);
  if (res.status === 502) {
    const code =
      isRecord(payload) && isRecord(payload['error']) ? payload['error']['code'] : undefined;
    return new RetryableFailure(
      fail(code === 'bad_model_output' ? 'bad_response' : 'upstream', res.status),
    );
  }
  throw fail('upstream', res.status);
}

/** Brief section 04: a bad AI response gets exactly one retry, then an error. */
async function callWithRetry(
  body: RequestBody,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<AnalysisResult> {
  let outcome = await attempt(body, signal, timeoutMs);
  if (outcome instanceof RetryableFailure) outcome = await attempt(body, signal, timeoutMs);
  if (outcome instanceof RetryableFailure) throw outcome.error;
  return outcome;
}

/**
 * Sends extracted text to the Worker and returns a schema-valid analysis.
 * Text longer than one chunk is analyzed chunk by chunk (sequentially, to respect
 * the rate limit) and the partial results are merged by one more model call.
 * Text beyond the chunk cap is not analyzed; call chunkText(text).truncated to tell the user.
 * @throws AnalysisError with a Polish, user-facing message.
 */
export async function analyzeDocument(options: AnalyzeOptions): Promise<AnalysisResult> {
  const { text, fileName, pages, signal, onProgress } = options;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  if (!isApiConfigured()) throw fail('not_configured');

  const { chunks } = chunkText(text);
  if (chunks.length === 0) throw fail('empty_text');
  const total = chunks.length === 1 ? 1 : chunks.length + 1;

  const partials: AnalysisResult[] = [];
  for (const [i, chunk] of chunks.entries()) {
    onProgress?.(i + 1, total);
    partials.push(
      await callWithRetry({ mode: 'analyze', fileName, pages, text: chunk }, signal, timeoutMs),
    );
  }

  let result = partials[0];
  if (partials.length > 1) {
    onProgress?.(total, total);
    result = await callWithRetry({ mode: 'merge', fileName, pages, partials }, signal, timeoutMs);
  }
  if (!result) throw fail('empty_text'); // unreachable: chunks is non-empty
  return { ...result, document: { ...result.document, fileName, pages } };
}
