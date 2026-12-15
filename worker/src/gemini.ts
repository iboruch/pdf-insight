import { HttpError } from './http';

export const DEFAULT_MODEL = 'gemini-2.5-flash';
export const GEMINI_TIMEOUT_MS = 45_000;

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
}

export interface GeminiCall {
  apiKey: string;
  model: string;
  systemInstruction: string;
  prompt: string;
  timeoutMs?: number;
}

const UPSTREAM = 'Usługa AI jest chwilowo niedostępna. Spróbuj ponownie za chwilę.';
const BAD_OUTPUT = 'Model AI zwrócił niepoprawną odpowiedź. Spróbuj ponownie.';

function generationConfig(model: string): Record<string, unknown> {
  const config: Record<string, unknown> = {
    responseMimeType: 'application/json',
    temperature: 0.1,
  };
  // Extraction does not benefit from thinking; disabling it on 2.5 Flash keeps latency well under 30 s.
  // Other models (e.g. Pro) reject a zero budget, so only Flash gets it.
  if (/^gemini-2\.5-flash/.test(model)) config['thinkingConfig'] = { thinkingBudget: 0 };
  return config;
}

function upstreamFailure(signal: AbortSignal): HttpError {
  if (signal.aborted) {
    return new HttpError(
      504,
      'timeout',
      'Analiza trwała zbyt długo. Spróbuj ponownie lub użyj krótszego dokumentu.',
    );
  }
  return new HttpError(502, 'upstream_error', UPSTREAM);
}

// Returns the model's JSON object. Never retries: the frontend owns validation and the single retry.
export async function generateJson(call: GeminiCall): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), call.timeoutMs ?? GEMINI_TIMEOUT_MS);

  // The timer stays armed until the body is fully read: a stalled body must time out too.
  let payload: GeminiResponse;
  try {
    let res: Response;
    try {
      res = await fetch(`${API_BASE}/${encodeURIComponent(call.model)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': call.apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: call.systemInstruction }] },
          contents: [{ role: 'user', parts: [{ text: call.prompt }] }],
          generationConfig: generationConfig(call.model),
        }),
        signal: controller.signal,
      });
    } catch {
      throw upstreamFailure(controller.signal);
    }

    if (res.status === 429) {
      throw new HttpError(
        429,
        'rate_limited',
        'Limit zapytań do usługi AI został wyczerpany. Spróbuj ponownie za minutę.',
      );
    }
    if (!res.ok) throw new HttpError(502, 'upstream_error', UPSTREAM);

    try {
      payload = await res.json<GeminiResponse>();
    } catch {
      throw upstreamFailure(controller.signal);
    }
  } finally {
    clearTimeout(timer);
  }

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
