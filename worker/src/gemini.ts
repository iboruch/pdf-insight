import { HttpError } from './http';
import { RESPONSE_JSON_SCHEMA } from './responseSchema';

export const DEFAULT_MODEL = 'gemini-3.1-flash-lite';
// The client gives up after 90 s. One attempt gets at most 40 s and the whole call (schema retry +
// fallback included) at most 80 s, so the Worker always answers before the browser aborts.
export const ATTEMPT_TIMEOUT_MS = 40_000;
export const TOTAL_BUDGET_MS = 80_000;
// Not worth starting another attempt with less time than this: a 20k-char document needs ~10 s.
const MIN_ATTEMPT_MS = 5_000;

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
}

export interface GeminiCall {
  apiKey: string;
  model: string;
  /** Tried once when the primary model is unavailable (5xx or 404). */
  fallbackModel?: string | undefined;
  /** Send responseJsonSchema; dropped for one retry if the API rejects the request with 400. */
  useSchema?: boolean;
  systemInstruction: string;
  prompt: string;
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
// 429 (our quota) and 400 (our request) would fail the same way on the fallback, so they do not count.
function isUnavailable(status: number): boolean {
  return status === 404 || status >= 500;
}

const TIMEOUT_ERROR = (): HttpError =>
  new HttpError(
    504,
    'timeout',
    'Analiza trwała zbyt długo. Spróbuj ponownie lub użyj krótszego dokumentu.',
  );

function parseModelJson(payload: GeminiResponse): Record<string, unknown> {
  const text = (payload.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
  if (text.trim() === '') throw new HttpError(502, 'bad_model_output', BAD_OUTPUT);

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(502, 'bad_model_output', BAD_OUTPUT);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(502, 'bad_model_output', BAD_OUTPUT);
  }
  return parsed as Record<string, unknown>;
}

// Returns the model's JSON object. Retries only transport-level problems (schema rejected, model
// unavailable); invalid model output is not retried here because the frontend owns that single retry.
export async function generateJson(call: GeminiCall): Promise<GeminiResult> {
  const deadline = Date.now() + TOTAL_BUDGET_MS;
  const perAttempt = call.attemptTimeoutMs ?? ATTEMPT_TIMEOUT_MS;
  const fallback = call.fallbackModel?.trim() || undefined;

  let model = call.model;
  let useSchema = call.useSchema ?? true;
  let schemaDropped = false;
  let fellBack = false;

  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining < MIN_ATTEMPT_MS) throw new HttpError(502, 'upstream_error', UPSTREAM);

    const result = await attempt(call, model, useSchema, Math.min(perAttempt, remaining));

    if (result.kind === 'ok')
      return { json: parseModelJson(result.payload), model, schema: useSchema };
    // A timed-out primary means the 90 s client budget is half gone; a fallback would not fit.
    if (result.kind === 'timeout') throw TIMEOUT_ERROR();
    if (result.kind === 'network') throw new HttpError(502, 'upstream_error', UPSTREAM);

    const { status } = result;
    if (status === 429) {
      throw new HttpError(
        429,
        'rate_limited',
        'Limit zapytań do usługi AI został wyczerpany. Spróbuj ponownie za minutę.',
      );
    }
    // The schema is the newest, least battle-tested part of the request; if the API refuses it,
    // the prompt alone still describes the shape and the frontend validates the result anyway.
    if (status === 400 && useSchema && !schemaDropped) {
      useSchema = false;
      schemaDropped = true;
      continue;
    }
    if (isUnavailable(status) && fallback && !fellBack && fallback !== model) {
      model = fallback;
      fellBack = true;
      continue;
    }
    throw new HttpError(502, 'upstream_error', UPSTREAM);
  }
}
