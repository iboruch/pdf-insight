import { HttpError } from './http';
import { RESPONSE_JSON_SCHEMA } from './responseSchema';

export const DEFAULT_MODEL = 'gemini-3.1-flash-lite';
// The client gives up after 90 s, so the whole call (schema retry and fallback included) gets at
// most 75 s. The 12-page test contract (~21k chars) answers in 7-16 s, so 25 s is the floor of the
// per-attempt timeout; longer prompts get more (see attemptTimeoutFor), up to 50 s.
export const ATTEMPT_TIMEOUT_MS = 25_000;
export const MAX_ATTEMPT_TIMEOUT_MS = 50_000;
// Extra time per 100 000 prompt chars: a full 120k-char chunk gets ~49 s.
const TIMEOUT_MS_PER_100K_CHARS = 20_000;
export const TOTAL_BUDGET_MS = 75_000;
// Every upstream call counts, the schema retry included: primary, primary again, fallback.
export const MAX_UPSTREAM_CALLS = 3;
// Not worth starting another attempt with less time than this: a 20k-char document needs ~10 s.
export const MIN_ATTEMPT_MS = 5_000;

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
}

export interface GeminiCall {
  apiKey: string;
  model: string;
  /**
   * Gets the third and last call when the primary failed twice with 5xx, 404, a timeout or a
   * network error, unless the second call was the schema retry (that one stays on its model).
   */
  fallbackModel?: string | undefined;
  /** Send responseJsonSchema; dropped for one retry if the API rejects the request with 400. */
  useSchema?: boolean;
  systemInstruction: string;
  prompt: string;
  /** Overrides the size-based per-attempt timeout; mainly for tests. */
  attemptTimeoutMs?: number;
}

export interface GeminiResult {
  json: Record<string, unknown>;
  /** Model that produced the answer (the fallback when it was used). */
  model: string;
  schema: boolean;
}

const UPSTREAM = 'Usługa AI jest chwilowo niedostępna. Spróbuj ponownie za chwilę.';
const BAD_OUTPUT = 'Model AI zwrócił niepoprawną odpowiedź. Spróbuj ponownie.';

// Extraction does not benefit from thinking, and thinking is what pushed latency past 30 s.
// 2.5 Flash takes a zero budget (Pro rejects it, so only Flash gets it); Gemini 3 replaced budgets
// with levels and "minimal" is its lowest. Unknown families get no thinking config at all.
export function thinkingConfig(model: string): Record<string, unknown> | undefined {
  if (/^gemini-2\.5-flash/.test(model)) return { thinkingBudget: 0 };
  if (/^gemini-3/.test(model)) return { thinkingLevel: 'minimal' };
  return undefined;
}

export function generationConfig(model: string, useSchema: boolean): Record<string, unknown> {
  const config: Record<string, unknown> = {
    responseMimeType: 'application/json',
    temperature: 0.1,
  };
  if (useSchema) config['responseJsonSchema'] = RESPONSE_JSON_SCHEMA;
  const thinking = thinkingConfig(model);
  if (thinking) config['thinkingConfig'] = thinking;
  return config;
}

type Attempt =
  | { kind: 'ok'; payload: GeminiResponse }
  | { kind: 'status'; status: number }
  | { kind: 'timeout' }
  | { kind: 'network' };

async function attempt(
  call: GeminiCall,
  model: string,
  useSchema: boolean,
  timeoutMs: number,
): Promise<Attempt> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const failed = (): Attempt =>
    controller.signal.aborted ? { kind: 'timeout' } : { kind: 'network' };

  // The timer stays armed until the body is fully read: a stalled body must time out too.
  try {
    let res: Response;
    try {
      res = await fetch(`${API_BASE}/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': call.apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: call.systemInstruction }] },
          contents: [{ role: 'user', parts: [{ text: call.prompt }] }],
          generationConfig: generationConfig(model, useSchema),
        }),
        signal: controller.signal,
      });
    } catch {
      return failed();
    }

    if (!res.ok) {
      // Drain the error body so the connection is released; its content is never shown to users.
      await res.body?.cancel().catch(() => undefined);
      return { kind: 'status', status: res.status };
    }

    try {
      return { kind: 'ok', payload: await res.json<GeminiResponse>() };
    } catch {
      return failed();
    }
  } finally {
    clearTimeout(timer);
  }
}

// 404 covers a model retired for new users (as happened to 2.5 Flash); 5xx covers "high demand".
// 429 (our quota) and 400 (our request) would fail the same way on a retry, so they do not count.
function isUnavailable(status: number): boolean {
  return status === 404 || status >= 500;
}

const TIMEOUT_ERROR = (): HttpError =>
  new HttpError(
    504,
    'timeout',
    'Analiza trwała zbyt długo. Spróbuj ponownie lub użyj krótszego dokumentu.',
  );
const UPSTREAM_ERROR = (): HttpError => new HttpError(502, 'upstream_error', UPSTREAM);
const BAD_OUTPUT_ERROR = (): HttpError => new HttpError(502, 'bad_model_output', BAD_OUTPUT);

function parseModelJson(payload: GeminiResponse): Record<string, unknown> {
  const text = (payload.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
  if (text.trim() === '') throw BAD_OUTPUT_ERROR();

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw BAD_OUTPUT_ERROR();
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw BAD_OUTPUT_ERROR();
  }
  return parsed as Record<string, unknown>;
}

// Output grows with the input (amounts and dates have no item cap), so a long chunk or merge needs
// more than the 12-page contract. Clamped so a timed-out first call still leaves budget for one more.
export function attemptTimeoutFor(promptChars: number): number {
  const scaled = ATTEMPT_TIMEOUT_MS + (TIMEOUT_MS_PER_100K_CHARS * promptChars) / 100_000;
  return Math.round(Math.min(MAX_ATTEMPT_TIMEOUT_MS, Math.max(ATTEMPT_TIMEOUT_MS, scaled)));
}

// Returns the model's JSON object. Plan: primary, primary again, then the fallback with whatever
// budget is left. A live measurement (11 runs on the free tier) showed ~80% first-try success and
// failures that were transient (a 500/503 or a hang that the next call does not repeat), so the
// primary gets a second chance before the fallback, which itself often answers 503 under load.
// Only an unavailable service is retried here. A bad answer (unparseable JSON) is returned at once:
// the brief allows one retry for that, and the frontend owns it.
export async function generateJson(call: GeminiCall): Promise<GeminiResult> {
  const deadline = Date.now() + TOTAL_BUDGET_MS;
  const perAttempt = call.attemptTimeoutMs ?? attemptTimeoutFor(call.prompt.length);
  const fallback = call.fallbackModel?.trim() || undefined;

  let model = call.model;
  let useSchema = call.useSchema ?? true;
  let schemaDropped = false;
  let calls = 0;
  let lastError: HttpError | undefined;

  while (calls < MAX_UPSTREAM_CALLS) {
    const remaining = deadline - Date.now();
    if (remaining < MIN_ATTEMPT_MS) break;

    // The last call allowed gets all the budget that is left: there is nothing to save it for.
    const isLast = calls === MAX_UPSTREAM_CALLS - 1;
    const timeoutMs = isLast ? remaining : Math.min(perAttempt, remaining);
    calls++;
    const result = await attempt(call, model, useSchema, timeoutMs);

    // parseModelJson throws bad_model_output straight to the caller: no Worker retry for that.
    if (result.kind === 'ok')
      return { json: parseModelJson(result.payload), model, schema: useSchema };

    if (result.kind === 'timeout') {
      lastError = TIMEOUT_ERROR();
    } else if (result.kind === 'network') {
      lastError = UPSTREAM_ERROR();
    } else if (result.status === 429) {
      throw new HttpError(
        429,
        'rate_limited',
        'Limit zapytań do usługi AI został wyczerpany. Spróbuj ponownie za minutę.',
      );
    } else if (result.status === 400 && useSchema && !schemaDropped) {
      // The schema is the newest, least battle-tested part of the request; if the API refuses it,
      // the prompt alone still describes the shape and the frontend validates the result anyway.
      useSchema = false;
      schemaDropped = true;
      lastError = UPSTREAM_ERROR();
      // Deliberately stays on the same model: a schema the API refused is our request's fault, not
      // the model's, so even a third call after 503 + 400 goes to the primary without the schema.
      continue;
    } else if (isUnavailable(result.status)) {
      lastError = UPSTREAM_ERROR();
    } else {
      throw UPSTREAM_ERROR();
    }

    // A transient failure: the primary gets the second call, the fallback (if any) the third.
    model = calls >= MAX_UPSTREAM_CALLS - 1 && fallback ? fallback : call.model;
  }

  throw lastError ?? UPSTREAM_ERROR();
}
