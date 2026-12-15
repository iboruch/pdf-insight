import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';
import { generationConfig, thinkingConfig } from '../src/gemini';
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

function status(code: number): Response {
  return new Response(JSON.stringify({ error: { code, message: 'upstream detail' } }), {
    status: code,
  });
}

// Answers each call with the next scripted response; 'hang' never resolves until aborted.
function script(...steps: (Response | 'hang')[]): ReturnType<typeof vi.fn> {
  const queue = [...steps];
  const mock = vi.fn((_url: string, init: RequestInit) => {
    const step = queue.shift();
    if (step === undefined) return Promise.reject(new Error('unexpected extra call'));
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

describe('fallback model', () => {
  it.each([503, 500, 404])('falls back once when the primary answers %i', async (code) => {
    const mock = script(status(code), ok());
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(200);
    expect(sent(mock).map((c) => c.model)).toEqual([PRIMARY, FALLBACK]);
    expect(res.headers.get('X-Gemini-Model')).toBe(FALLBACK);
    expect(JSON.stringify(await res.json())).not.toContain('upstream detail');
  });

  it('gives the fallback its own thinking config', async () => {
    const mock = script(status(503), ok());
    await worker.fetch(post(), env({ GEMINI_MODEL: 'gemini-2.5-flash' }));
    const calls = sent(mock);
    expect(calls[0]?.generationConfig['thinkingConfig']).toEqual({ thinkingBudget: 0 });
    expect(calls[1]?.generationConfig['thinkingConfig']).toEqual({ thinkingLevel: 'minimal' });
  });

  it('returns 502 when the fallback is unavailable too, without a third call', async () => {
    const mock = script(status(503), status(503));
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(502);
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('does not fall back on 429', async () => {
    const mock = script(status(429));
    expect((await worker.fetch(post(), env())).status).toBe(429);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('does not fall back without a configured fallback model', async () => {
    const mock = script(status(503));
    expect((await worker.fetch(post(), env({ GEMINI_FALLBACK_MODEL: '' }))).status).toBe(502);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('drops the schema and still falls back when both problems occur', async () => {
    const mock = script(status(400), status(503), ok());
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(200);
    const calls = sent(mock);
    expect(calls.map((c) => c.model)).toEqual([PRIMARY, PRIMARY, FALLBACK]);
    expect(calls[2]?.generationConfig).not.toHaveProperty('responseJsonSchema');
  });

  it('returns 504 and does not fall back when the primary times out after 40 s', async () => {
    vi.useFakeTimers();
    const mock = script('hang', ok());
    const pending = worker.fetch(post(), env());
    await vi.advanceTimersByTimeAsync(39_000);
    expect(mock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    const res = await pending;
    expect(res.status).toBe(504);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('caps the fallback attempt so the whole call ends within 80 s', async () => {
    vi.useFakeTimers();
    // 400 after 30 s, 503 after another 30 s: the fallback has only 20 s of budget left.
    const delayed = (res: Response, ms: number) => (_url: string, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const t = setTimeout(() => resolve(res), ms);
        init.signal?.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new Error('aborted'));
        });
      });
    const steps = [
      delayed(status(400), 30_000),
      delayed(status(503), 30_000),
      delayed(ok(), 60_000),
    ];
    const mock = vi.fn((url: string, init: RequestInit) => {
      const step = steps.shift();
      return step ? step(url, init) : Promise.reject(new Error('unexpected extra call'));
    });
    vi.stubGlobal('fetch', mock);

    let res: Response | undefined;
    void worker.fetch(post(), env()).then((r) => (res = r));
    await vi.advanceTimersByTimeAsync(79_900);
    expect(res).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(res?.status).toBe(504);
    expect(mock).toHaveBeenCalledTimes(3);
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
