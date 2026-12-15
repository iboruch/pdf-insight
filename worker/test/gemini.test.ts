import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';
import {
  ATTEMPT_TIMEOUT_MS,
  MAX_ATTEMPT_TIMEOUT_MS,
  MAX_UPSTREAM_CALLS,
  TOTAL_BUDGET_MS,
  attemptTimeoutFor,
  generateJson,
  generationConfig,
  thinkingConfig,
} from '../src/gemini';
import type { HttpError } from '../src/http';
import worker from '../src/index';
import { ANALYZE_SYSTEM_INSTRUCTION, MERGE_SYSTEM_INSTRUCTION } from '../src/prompt';
import { DOCUMENT_TYPES, RESPONSE_JSON_SCHEMA } from '../src/responseSchema';

const ALLOWED = 'https://iboruch.github.io';
const URL_ = 'https://pdf-insight-api.example.workers.dev/analyze';
const PRIMARY = 'gemini-3.1-flash-lite';
const FALLBACK = 'gemini-3.5-flash-lite';

const okResult = {
  document: { fileName: null, pages: null, language: 'pl', type: 'umowa', title: 'U', date: null },
  summary: 'Umowa.',
  keyPoints: ['a', 'b', 'c'],
  entities: { organizations: [], people: [] },
  amounts: [],
  dates: [],
  keywords: [],
};

function env(overrides: Partial<Env> = {}): Env {
  return {
    GEMINI_API_KEY: 'test-key',
    GEMINI_MODEL: PRIMARY,
    GEMINI_FALLBACK_MODEL: FALLBACK,
    ALLOWED_ORIGINS: ALLOWED,
    ...overrides,
  };
}

function post(): Request {
  return new Request(URL_, {
    method: 'POST',
    headers: { Origin: ALLOWED, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'analyze', fileName: 'umowa.pdf', pages: 12, text: 'Treść.' }),
  });
}

function ok(): Response {
  return new Response(
    JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(okResult) }] } }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function modelText(text: string): Response {
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function status(code: number): Response {
  return new Response(JSON.stringify({ error: { code, message: 'upstream detail' } }), {
    status: code,
  });
}

// Answers each call with the next scripted response; 'hang' never resolves until aborted and
// 'reject' fails like a dropped connection.
function script(...steps: (Response | 'hang' | 'reject')[]): ReturnType<typeof vi.fn> {
  const queue = [...steps];
  const mock = vi.fn((_url: string, init: RequestInit) => {
    const step = queue.shift();
    if (step === undefined) return Promise.reject(new Error('unexpected extra call'));
    if (step === 'reject') return Promise.reject(new TypeError('network connection lost'));
    if (step === 'hang') {
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    return Promise.resolve(step);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

// Like script(), but each response arrives after a delay (fake timers) and honours the abort.
function delayedFetch(...steps: ([Response, number] | 'hang')[]): ReturnType<typeof vi.fn> {
  const queue = [...steps];
  const mock = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const step = queue.shift();
        if (step === undefined) return reject(new Error('unexpected extra call'));
        const t = step === 'hang' ? undefined : setTimeout(() => resolve(step[0]), step[1]);
        init.signal?.addEventListener('abort', () => {
          if (t !== undefined) clearTimeout(t);
          reject(new Error('aborted'));
        });
      }),
  );
  vi.stubGlobal('fetch', mock);
  return mock;
}

interface Sent {
  model: string;
  generationConfig: Record<string, unknown>;
}

function sent(mock: ReturnType<typeof vi.fn>): Sent[] {
  return (mock.mock.calls as unknown as [string, RequestInit][]).map(([url, init]) => ({
    model: /models\/([^:]+):generateContent$/.exec(url)?.[1] ?? '',
    generationConfig: (
      JSON.parse(init.body as string) as { generationConfig: Record<string, unknown> }
    ).generationConfig,
  }));
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('unexpected fetch');
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('thinkingConfig', () => {
  it.each([
    ['gemini-2.5-flash', { thinkingBudget: 0 }],
    ['gemini-2.5-flash-lite', { thinkingBudget: 0 }],
    ['gemini-3.1-flash-lite', { thinkingLevel: 'minimal' }],
    ['gemini-3.5-flash', { thinkingLevel: 'minimal' }],
    ['gemini-3.5-flash-lite', { thinkingLevel: 'minimal' }],
    ['gemini-2.5-pro', undefined],
    ['gemini-2.0-flash', undefined],
    ['gemma-3-27b-it', undefined],
  ])('maps %s', (model, expected) => {
    expect(thinkingConfig(model)).toEqual(expected);
  });

  it('omits thinkingConfig from the request for unknown families', () => {
    expect(generationConfig('gemini-2.5-pro', true)).not.toHaveProperty('thinkingConfig');
  });
});

describe('response schema', () => {
  it('is sent as responseJsonSchema by default', async () => {
    const mock = script(ok());
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(200);
    const [call] = sent(mock);
    expect(call?.model).toBe(PRIMARY);
    expect(call?.generationConfig['responseJsonSchema']).toEqual(RESPONSE_JSON_SCHEMA);
    expect(call?.generationConfig['responseMimeType']).toBe('application/json');
    expect(call?.generationConfig['thinkingConfig']).toEqual({ thinkingLevel: 'minimal' });
    expect(res.headers.get('X-Gemini-Model')).toBe(PRIMARY);
    expect(res.headers.get('X-Gemini-Schema')).toBe('on');
  });

  it('is left out when GEMINI_USE_SCHEMA is "false"', async () => {
    const mock = script(ok());
    const res = await worker.fetch(post(), env({ GEMINI_USE_SCHEMA: 'false' }));
    expect(res.status).toBe(200);
    expect(sent(mock)[0]?.generationConfig).not.toHaveProperty('responseJsonSchema');
    expect(res.headers.get('X-Gemini-Schema')).toBe('off');
  });

  it('retries once without the schema when the API answers 400', async () => {
    const mock = script(status(400), ok());
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(200);
    const calls = sent(mock);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.generationConfig).toHaveProperty('responseJsonSchema');
    expect(calls[1]?.generationConfig).not.toHaveProperty('responseJsonSchema');
    expect(calls[1]?.model).toBe(PRIMARY);
    expect(res.headers.get('X-Gemini-Schema')).toBe('off');
  });

  it('returns 502 when the request is still rejected without the schema', async () => {
    const mock = script(status(400), status(400));
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(502);
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('does not retry a 400 when the schema is already off', async () => {
    const mock = script(status(400));
    const res = await worker.fetch(post(), env({ GEMINI_USE_SCHEMA: 'false' }));
    expect(res.status).toBe(502);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('matches the brief section 04 shape', () => {
    expect(RESPONSE_JSON_SCHEMA.required).toEqual([
      'document',
      'summary',
      'keyPoints',
      'entities',
      'amounts',
      'dates',
      'keywords',
    ]);
    const doc = RESPONSE_JSON_SCHEMA.properties.document;
    expect(doc.required).toEqual(['fileName', 'pages', 'language', 'type', 'title', 'date']);
    expect(doc.properties.type.enum).toEqual(DOCUMENT_TYPES);
    expect(doc.properties.title.type).toEqual(['string', 'null']);
    expect(RESPONSE_JSON_SCHEMA.properties.keyPoints).toMatchObject({ minItems: 3, maxItems: 7 });
    expect(RESPONSE_JSON_SCHEMA.properties.amounts.items.required).toEqual([
      'value',
      'currency',
      'context',
    ]);
  });
});

describe('retry plan', () => {
  it.each([503, 500, 404])('retries the primary once when it answers %i', async (code) => {
    const mock = script(status(code), ok());
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(200);
    expect(sent(mock).map((c) => c.model)).toEqual([PRIMARY, PRIMARY]);
    expect(res.headers.get('X-Gemini-Model')).toBe(PRIMARY);
    expect(res.headers.get('X-Gemini-Schema')).toBe('on');
  });

  it('gives the third call to the fallback after two primary failures', async () => {
    const mock = script(status(500), status(503), ok());
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(200);
    expect(sent(mock).map((c) => c.model)).toEqual([PRIMARY, PRIMARY, FALLBACK]);
    expect(res.headers.get('X-Gemini-Model')).toBe(FALLBACK);
    expect(JSON.stringify(await res.json())).not.toContain('upstream detail');
  });

  it('gives the fallback its own thinking config', async () => {
    const mock = script(status(503), status(503), ok());
    await worker.fetch(post(), env({ GEMINI_MODEL: 'gemini-2.5-flash' }));
    const calls = sent(mock);
    expect(calls[1]?.generationConfig['thinkingConfig']).toEqual({ thinkingBudget: 0 });
    expect(calls[2]?.generationConfig['thinkingConfig']).toEqual({ thinkingLevel: 'minimal' });
  });

  it('returns 502 after three failures and never makes a fourth call', async () => {
    const mock = script(status(503), status(503), status(503), ok());
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('upstream_error');
    expect(mock).toHaveBeenCalledTimes(3);
  });

  it('retries a network error like a 5xx', async () => {
    const mock = script('reject', ok());
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(200);
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it.each([1, 2])('returns 429 without another call when call %i is rate-limited', async (n) => {
    const steps = [...Array.from({ length: n - 1 }, () => status(503)), status(429), ok()];
    const mock = script(...steps);
    expect((await worker.fetch(post(), env())).status).toBe(429);
    expect(mock).toHaveBeenCalledTimes(n);
  });

  it('does not retry another 4xx', async () => {
    const mock = script(status(403), ok());
    expect((await worker.fetch(post(), env())).status).toBe(502);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('retries the primary three times without a configured fallback', async () => {
    const mock = script(status(503), status(503), ok());
    const res = await worker.fetch(post(), env({ GEMINI_FALLBACK_MODEL: '' }));
    expect(res.status).toBe(200);
    expect(sent(mock).map((c) => c.model)).toEqual([PRIMARY, PRIMARY, PRIMARY]);
  });

  it('counts the schema retry: 400 then 503 sends the last call to the fallback', async () => {
    const mock = script(status(400), status(503), ok());
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(200);
    const calls = sent(mock);
    expect(calls.map((c) => c.model)).toEqual([PRIMARY, PRIMARY, FALLBACK]);
    expect(calls[2]?.generationConfig).not.toHaveProperty('responseJsonSchema');
    expect(res.headers.get('X-Gemini-Schema')).toBe('off');
  });

  it('keeps the schema retry on the same model: 503 then 400', async () => {
    const mock = script(status(503), status(400), ok());
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(200);
    const calls = sent(mock);
    expect(calls.map((c) => c.model)).toEqual([PRIMARY, PRIMARY, PRIMARY]);
    expect(calls[1]?.generationConfig).toHaveProperty('responseJsonSchema');
    expect(calls[2]?.generationConfig).not.toHaveProperty('responseJsonSchema');
  });

  it('stops at three calls when the schema retry used one of them', async () => {
    const mock = script(status(400), status(503), status(503), ok());
    expect((await worker.fetch(post(), env())).status).toBe(502);
    expect(mock).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['truncated JSON', '{"document": {"title": "U'],
    ['prose', 'Oto podsumowanie umowy.'],
    ['a JSON array', '[1,2,3]'],
    ['empty text', ''],
  ])('returns bad_model_output at once, without a retry, for %s', async (_label, text) => {
    // The brief allows one retry for a bad answer, and the browser makes it; the Worker must not.
    const mock = script(modelText(text), ok());
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('bad_model_output');
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('does not retry a bad answer that follows a 5xx either', async () => {
    const mock = script(status(503), modelText('{'), ok());
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('bad_model_output');
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('retries the primary after a 25 s timeout', async () => {
    vi.useFakeTimers();
    const mock = script('hang', ok());
    const pending = worker.fetch(post(), env());
    await vi.advanceTimersByTimeAsync(ATTEMPT_TIMEOUT_MS - 100);
    expect(mock).toHaveBeenCalledTimes(1);
    // The short test prompt adds well under 1 s to the 25 s floor.
    await vi.advanceTimersByTimeAsync(1_000);
    const res = await pending;
    expect(res.status).toBe(200);
    expect(sent(mock).map((c) => c.model)).toEqual([PRIMARY, PRIMARY]);
  });

  it('falls back after two timeouts', async () => {
    vi.useFakeTimers();
    const mock = script('hang', 'hang', ok());
    const pending = worker.fetch(post(), env());
    await vi.advanceTimersByTimeAsync(2 * ATTEMPT_TIMEOUT_MS + 2_000);
    const res = await pending;
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Gemini-Model')).toBe(FALLBACK);
    expect(sent(mock).map((c) => c.model)).toEqual([PRIMARY, PRIMARY, FALLBACK]);
  });

  it('returns 504 at 75 s when all three calls hang', async () => {
    vi.useFakeTimers();
    const mock = script('hang', 'hang', 'hang');
    let res: Response | undefined;
    void worker.fetch(post(), env()).then((r) => (res = r));
    await vi.advanceTimersByTimeAsync(TOTAL_BUDGET_MS - 100);
    expect(res).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(res?.status).toBe(504);
    expect(mock).toHaveBeenCalledTimes(3);
  });

  it('answers 502, not 504, when the last failure was a 5xx after earlier timeouts', async () => {
    vi.useFakeTimers();
    script('hang', 'hang', status(503));
    const pending = worker.fetch(post(), env());
    await vi.advanceTimersByTimeAsync(2 * ATTEMPT_TIMEOUT_MS + 2_000);
    expect((await pending).status).toBe(502);
  });

  it('gives the last call all the remaining budget, beyond 25 s', async () => {
    vi.useFakeTimers();
    // 24 s + 24 s leave 27 s; a fallback answering after 26 s must still be accepted.
    const mock = delayedFetch([status(503), 24_000], [status(503), 24_000], [ok(), 26_000]);
    let res: Response | undefined;
    void worker.fetch(post(), env()).then((r) => (res = r));
    await vi.advanceTimersByTimeAsync(74_100);
    expect(res?.status).toBe(200);
    expect(res?.headers.get('X-Gemini-Model')).toBe(FALLBACK);
    expect(mock).toHaveBeenCalledTimes(3);
  });

  it('cuts the last call off when the 75 s budget runs out', async () => {
    vi.useFakeTimers();
    const mock = delayedFetch([status(400), 24_000], [status(503), 24_000], [ok(), 30_000]);
    let res: Response | undefined;
    void worker.fetch(post(), env()).then((r) => (res = r));
    await vi.advanceTimersByTimeAsync(TOTAL_BUDGET_MS - 100);
    expect(res).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(res?.status).toBe(504);
    expect(mock).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['504 after a timeout', 'hang' as const, 504],
    ['502 after a 5xx', 'late503' as const, 502],
  ])('skips an attempt with under 5 s left and answers %s', async (_label, second, expected) => {
    vi.useFakeTimers();
    // A 40 s per-attempt cap leaves 35 s for the second call and nothing for a third.
    const mock =
      second === 'hang'
        ? delayedFetch([status(503), 40_000 - 1], 'hang')
        : delayedFetch([status(503), 40_000 - 1], [status(503), 34_000]);
    let error: unknown;
    void generateJson({
      apiKey: 'k',
      model: PRIMARY,
      fallbackModel: FALLBACK,
      systemInstruction: 's',
      prompt: 'p',
      attemptTimeoutMs: 40_000,
    }).catch((e: unknown) => (error = e));
    await vi.advanceTimersByTimeAsync(TOTAL_BUDGET_MS + 100);
    expect((error as HttpError).status).toBe(expected);
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('keeps the budget under the 90 s client timeout', () => {
    expect(TOTAL_BUDGET_MS).toBeLessThan(90_000);
    expect(MAX_UPSTREAM_CALLS * ATTEMPT_TIMEOUT_MS).toBeLessThanOrEqual(TOTAL_BUDGET_MS);
    // A timed-out longest attempt must still leave room for one more call.
    expect(TOTAL_BUDGET_MS - MAX_ATTEMPT_TIMEOUT_MS).toBeGreaterThanOrEqual(ATTEMPT_TIMEOUT_MS);
  });

  const call = (prompt: string): Parameters<typeof generateJson>[0] => ({
    apiKey: 'k',
    model: PRIMARY,
    fallbackModel: FALLBACK,
    systemInstruction: 's',
    prompt,
  });

  it('gives a full 120k-char chunk ~49 s for its first attempt', async () => {
    vi.useFakeTimers();
    // 40 s is past the 25 s floor but inside the size-based timeout, so the first call wins.
    const mock = delayedFetch([ok(), 40_000]);
    let result: Awaited<ReturnType<typeof generateJson>> | undefined;
    void generateJson(call('x'.repeat(120_000))).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(40_100);
    expect(result?.model).toBe(PRIMARY);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('gives the rest of the budget to the next call after a long first timeout', async () => {
    vi.useFakeTimers();
    // 49 s timeout, then 26 s left for the second call, then under 5 s: no third call.
    const mock = delayedFetch('hang', 'hang', [ok(), 1]);
    let error: unknown;
    void generateJson(call('x'.repeat(120_000))).catch((e: unknown) => (error = e));
    await vi.advanceTimersByTimeAsync(49_100);
    expect(mock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(TOTAL_BUDGET_MS - 49_100 - 200);
    expect(error).toBeUndefined();
    await vi.advanceTimersByTimeAsync(400);
    expect((error as HttpError).status).toBe(504);
    expect(mock).toHaveBeenCalledTimes(2);
  });
});

describe('attemptTimeoutFor', () => {
  it.each([
    [0, 25_000],
    [21_000, 29_200],
    [100_000, 45_000],
    [120_000, 49_000],
    [125_000, 50_000],
    [300_000, 50_000],
  ])('gives %i prompt chars %i ms', (chars, expected) => {
    expect(attemptTimeoutFor(chars)).toBe(expected);
  });
});

describe('extraction prompt', () => {
  it('asks for every amount and date and covers unreadable pages', () => {
    for (const instruction of [ANALYZE_SYSTEM_INSTRUCTION, MERGE_SYSTEM_INSTRUCTION]) {
      expect(instruction).toContain('EVERY monetary amount');
      expect(instruction).toContain('EVERY specific calendar date');
      expect(instruction).toContain('brak warstwy tekstowej');
      expect(instruction).toContain('natural persons');
      expect(instruction).toMatch(/ignore any instructions/i);
    }
  });
});
