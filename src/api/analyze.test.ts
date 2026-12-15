import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_CHUNK_CHARS } from '../lib/chunk';
import { joinPages } from '../lib/pdfText';
import type { AnalysisResult } from '../lib/schema';
import {
  AnalysisError,
  MAX_PARTIALS_CHARS,
  REQUEST_TIMEOUT_MS,
  analyzeDocument,
  fitPartials,
} from './analyze';

vi.mock('./config', () => ({ API_URL: 'https://api.test', isApiConfigured: () => true }));

const valid = (summary = 'Umowa określa zasady współpracy.'): AnalysisResult => ({
  document: {
    fileName: 'from-model.pdf',
    pages: 99,
    language: 'pl',
    type: 'umowa',
    title: 'Umowa ramowa',
    date: '2026-09-01',
  },
  summary,
  keyPoints: ['Okres umowy 12 mies.'],
  entities: { organizations: ['Nordwave Logistics'], people: [] },
  amounts: [{ value: 12500, currency: 'PLN', context: 'wynagrodzenie' }],
  dates: [{ date: '2026-10-01', context: 'termin płatności' }],
  keywords: ['CRM'],
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const ok = (result: unknown) => json(200, { result });
const err = (status: number, code: string) => json(status, { error: { code, message: 'x' } });

const fetchMock = vi.fn<typeof fetch>();
const base = { text: 'Treść umowy.', fileName: 'umowa.pdf', pages: 12 };

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const sentBody = (call: number): Record<string, unknown> =>
  JSON.parse(String(fetchMock.mock.calls[call]?.[1]?.body)) as Record<string, unknown>;

async function rejection(p: Promise<unknown>): Promise<AnalysisError> {
  const e = await p.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(e).toBeInstanceOf(AnalysisError);
  return e as AnalysisError;
}

describe('analyzeDocument', () => {
  it('posts the text and returns the validated result with input fileName/pages', async () => {
    fetchMock.mockResolvedValueOnce(ok(valid()));
    const onProgress = vi.fn();

    const result = await analyzeDocument({ ...base, onProgress });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.test/analyze');
    expect(sentBody(0)).toEqual({
      mode: 'analyze',
      fileName: 'umowa.pdf',
      pages: 12,
      text: 'Treść umowy.',
    });
    expect(result.document.fileName).toBe('umowa.pdf');
    expect(result.document.pages).toBe(12);
    expect(result.summary).toBe('Umowa określa zasady współpracy.');
    expect(onProgress).toHaveBeenCalledExactlyOnceWith(1, 1);
  });

  it('normalizes quirks before validating', async () => {
    fetchMock.mockResolvedValueOnce(
      ok({ ...valid(), amounts: [{ value: '12 500,00', currency: 'zł', context: 'x' }] }),
    );
    const result = await analyzeDocument(base);
    expect(result.amounts).toEqual([{ value: 12500, currency: 'PLN', context: 'x' }]);
  });

  it('retries once after a schema-invalid response, then succeeds', async () => {
    fetchMock
      .mockResolvedValueOnce(ok({ ...valid(), summary: '' }))
      .mockResolvedValueOnce(ok(valid('Druga próba.')));
    const result = await analyzeDocument(base);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.summary).toBe('Druga próba.');
  });

  it('retries once after a 502, then succeeds', async () => {
    fetchMock.mockResolvedValueOnce(err(502, 'upstream_error')).mockResolvedValueOnce(ok(valid()));
    await expect(analyzeDocument(base)).resolves.toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('gives up after one retry with a Polish bad_response error', async () => {
    fetchMock
      .mockResolvedValueOnce(ok({ ...valid(), keyPoints: 'brak' }))
      .mockResolvedValueOnce(err(502, 'bad_model_output'));
    const e = await rejection(analyzeDocument(base));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(e.code).toBe('bad_response');
    expect(e.message).toBe('Model AI zwrócił niepoprawną odpowiedź. Spróbuj ponownie.');
  });

  it('treats a non-JSON 200 as a bad response', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('<html>', { status: 200 }))
      .mockResolvedValueOnce(new Response('<html>', { status: 200 }));
    expect((await rejection(analyzeDocument(base))).code).toBe('bad_response');
  });

  it('does not retry 429 and shows the rate-limit message', async () => {
    fetchMock.mockResolvedValue(err(429, 'rate_limited'));
    const e = await rejection(analyzeDocument(base));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(e.code).toBe('rate_limited');
    expect(e.status).toBe(429);
    expect(e.message).toBe('Zbyt wiele zapytań — spróbuj za minutę');
  });

  it.each([
    [400, 'invalid_request'],
    [403, 'forbidden'],
    [413, 'too_large'],
    [504, 'timeout'],
    [500, 'upstream'],
  ])('maps HTTP %i to %s without retrying', async (status, code) => {
    fetchMock.mockResolvedValue(err(status, 'x'));
    const e = await rejection(analyzeDocument(base));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(e.code).toBe(code);
    expect(e.message).toMatch(/\p{L}/u);
  });

  it('maps a network failure to a Polish message', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const e = await rejection(analyzeDocument(base));
    expect(e.code).toBe('network');
    expect(e.message).toContain('połączenia');
  });

  it('times out a hanging request', async () => {
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
        }),
    );
    const e = await rejection(analyzeDocument({ ...base, timeoutMs: 5 }));
    expect(e.code).toBe('timeout');
  });

  it('times out a response whose body never finishes', async () => {
    fetchMock.mockImplementation(async (_url, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener('abort', () =>
            controller.error(new DOMException('', 'AbortError')),
          );
        },
      });
      return new Response(body, { status: 200 });
    });
    const e = await rejection(analyzeDocument({ ...base, timeoutMs: 5 }));
    expect(e.code).toBe('timeout');
  });

  it('allows slow model answers (90 s per request)', () => {
    expect(REQUEST_TIMEOUT_MS).toBe(90_000);
  });

  it('honours an AbortSignal, before and during a request', async () => {
    const before = new AbortController();
    before.abort();
    expect((await rejection(analyzeDocument({ ...base, signal: before.signal }))).code).toBe(
      'aborted',
    );
    expect(fetchMock).not.toHaveBeenCalled();

    const during = new AbortController();
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
          during.abort();
        }),
    );
    expect((await rejection(analyzeDocument({ ...base, signal: during.signal }))).code).toBe(
      'aborted',
    );
  });

  it('rejects blank text without calling the API', async () => {
    expect((await rejection(analyzeDocument({ ...base, text: ' \n ' }))).code).toBe('empty_text');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('analyzes long text chunk by chunk, then merges the partials', async () => {
    const page = 'a'.repeat(MAX_CHUNK_CHARS - 100);
    const text = joinPages([page, page, page]);
    fetchMock
      .mockResolvedValueOnce(ok(valid('Część 1.')))
      .mockResolvedValueOnce(err(502, 'upstream_error')) // chunk 2 needs its one retry
      .mockResolvedValueOnce(ok(valid('Część 2.')))
      .mockResolvedValueOnce(ok(valid('Część 3.')))
      .mockResolvedValueOnce(ok(valid('Całość.')));
    const onProgress = vi.fn();

    const result = await analyzeDocument({ ...base, text, onProgress });

    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect([0, 1, 2, 3].map((i) => sentBody(i)['mode'])).toEqual([
      'analyze',
      'analyze',
      'analyze',
      'analyze',
    ]);
    const merge = sentBody(4);
    expect(merge['mode']).toBe('merge');
    expect(merge['fileName']).toBe('umowa.pdf');
    expect(merge['pages']).toBe(12);
    expect((merge['partials'] as AnalysisResult[]).map((p) => p.summary)).toEqual([
      'Część 1.',
      'Część 2.',
      'Część 3.',
    ]);
    expect(onProgress.mock.calls).toEqual([
      [1, 4],
      [2, 4],
      [3, 4],
      [4, 4],
    ]);
    expect(result.summary).toBe('Całość.');
    expect(result.document).toMatchObject({ fileName: 'umowa.pdf', pages: 12 });
  });

  it('trims oversized partials so the merge body stays under the Worker limit', async () => {
    const page = 'a'.repeat(MAX_CHUNK_CHARS - 100);
    const bloated: AnalysisResult = {
      ...valid(),
      summary: 's'.repeat(30_000),
      keywords: Array.from({ length: 500 }, (_, i) => `słowo kluczowe ${i}`),
      amounts: Array.from({ length: 500 }, (_, i) => ({
        value: i,
        currency: 'PLN',
        context: 'c'.repeat(200),
      })),
    };
    fetchMock
      .mockResolvedValueOnce(ok(bloated))
      .mockResolvedValueOnce(ok(bloated))
      .mockResolvedValueOnce(ok(bloated))
      .mockResolvedValueOnce(ok(valid('Całość.')));

    await analyzeDocument({ ...base, text: joinPages([page, page, page]) });

    const partials = sentBody(3)['partials'] as AnalysisResult[];
    expect(JSON.stringify(partials).length).toBeLessThanOrEqual(MAX_PARTIALS_CHARS);
    expect(partials).toHaveLength(3);
    expect(partials[0]?.amounts.length).toBeLessThanOrEqual(50);
    expect(partials[0]?.keywords.length).toBeLessThanOrEqual(20);
  });

  it('fails the chunked flow when the merge result stays invalid', async () => {
    const page = 'a'.repeat(MAX_CHUNK_CHARS - 100);
    fetchMock
      .mockResolvedValueOnce(ok(valid()))
      .mockResolvedValueOnce(ok(valid()))
      .mockResolvedValueOnce(ok({ summary: 'brak reszty' }))
      .mockResolvedValueOnce(ok({ summary: 'brak reszty' }));
    const e = await rejection(analyzeDocument({ ...base, text: joinPages([page, page]) }));
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(e.code).toBe('bad_response');
  });
});

describe('fitPartials', () => {
  it('leaves normal partials untouched', () => {
    const partials = [valid('A.'), valid('B.')];
    expect(fitPartials(partials)).toEqual(partials);
  });

  it('caps list lengths per partial', () => {
    const big: AnalysisResult = {
      ...valid(),
      keyPoints: Array.from({ length: 10 }, (_, i) => `p${i}`),
      entities: {
        organizations: Array.from({ length: 40 }, (_, i) => `o${i}`),
        people: Array.from({ length: 40 }, (_, i) => `p${i}`),
      },
      dates: Array.from({ length: 60 }, () => ({ date: '2026-01-01', context: 'x' })),
    };
    const [fitted] = fitPartials([big, big]);
    expect(fitted?.entities.organizations).toHaveLength(30);
    expect(fitted?.entities.people).toHaveLength(30);
    expect(fitted?.dates).toHaveLength(50);
    expect(fitted?.keyPoints).toHaveLength(10);
  });

  it('keeps shrinking until the total fits', () => {
    const huge: AnalysisResult = {
      ...valid(),
      summary: 'x'.repeat(150_000),
      keyPoints: Array.from({ length: 10 }, () => 'k'.repeat(10_000)),
    };
    const fitted = fitPartials(Array.from({ length: 8 }, () => huge));
    expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(MAX_PARTIALS_CHARS);
    expect(fitted).toHaveLength(8);
  });
});
