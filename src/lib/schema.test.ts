import { describe, expect, it } from 'vitest';
import {
  analysisResultSchema,
  isIsoDate,
  normalizeAnalysis,
  normalizeCurrency,
  normalizeDate,
  parseAmount,
  parseAnalysis,
} from './schema';

// The example from brief section 04, verbatim (comments removed).
const briefExample = {
  document: {
    fileName: 'umowa.pdf',
    pages: 4,
    language: 'pl',
    type: 'umowa',
    title: 'Umowa serwisowa',
    date: '2026-09-01',
  },
  summary: 'Umowa określa zasady...',
  keyPoints: ['Okres umowy 12 mies.'],
  entities: { organizations: ['Przykład sp. z o.o.'], people: [] },
  amounts: [{ value: 12500.0, currency: 'PLN', context: 'wynagrodzenie' }],
  dates: [{ date: '2026-10-01', context: 'termin płatności' }],
  keywords: ['serwis', 'SLA'],
};

type Example = typeof briefExample;
const clone = (): Example => structuredClone(briefExample);
const withDoc = (patch: Record<string, unknown>) => {
  const v = clone();
  return { ...v, document: { ...v.document, ...patch } };
};

describe('analysisResultSchema', () => {
  it('accepts the brief section 04 example exactly', () => {
    const r = analysisResultSchema.safeParse(briefExample);
    expect(r.success).toBe(true);
    expect(r.data).toEqual(briefExample);
  });

  it('accepts null and [] for unknown values', () => {
    const v = {
      ...withDoc({ language: null, title: null, date: null }),
      entities: { organizations: [], people: [] },
      amounts: [],
      dates: [],
      keywords: [],
    };
    expect(analysisResultSchema.safeParse(v).success).toBe(true);
    expect(
      analysisResultSchema.safeParse({ ...v, amounts: [{ value: 5, currency: null, context: '' }] })
        .success,
    ).toBe(true);
  });

  it('rejects a document type outside the enum', () => {
    expect(analysisResultSchema.safeParse(withDoc({ type: 'invoice' })).success).toBe(false);
  });

  it.each(['2026-13-01', '2026-02-30', '01.09.2026', '2026-9-1', ''])(
    'rejects the bad date %j',
    (date) => {
      expect(analysisResultSchema.safeParse(withDoc({ date })).success).toBe(false);
      const v = clone();
      v.dates[0]!.date = date;
      expect(analysisResultSchema.safeParse(v).success).toBe(false);
    },
  );

  it.each(['pln', 'zł', 'PLNX', ''])('rejects the bad currency %j', (currency) => {
    const v = clone();
    v.amounts[0]!.currency = currency;
    expect(analysisResultSchema.safeParse(v).success).toBe(false);
  });

  it.each(['pol', 'PL', 'pl-PL'])('rejects the non ISO 639-1 language %j', (language) => {
    expect(analysisResultSchema.safeParse(withDoc({ language })).success).toBe(false);
  });

  it.each([
    'document',
    'summary',
    'keyPoints',
    'entities',
    'amounts',
    'dates',
    'keywords',
  ] as const)('rejects a result without %s', (key) => {
    const v: Partial<Example> = clone();
    delete v[key];
    expect(analysisResultSchema.safeParse(v).success).toBe(false);
  });

  it('rejects missing nested fields, empty summary and empty keyPoints', () => {
    const noType: Partial<Example['document']> = clone().document;
    delete noType.type;
    expect(analysisResultSchema.safeParse({ ...clone(), document: noType }).success).toBe(false);
    expect(analysisResultSchema.safeParse({ ...clone(), summary: '  ' }).success).toBe(false);
    expect(analysisResultSchema.safeParse({ ...clone(), keyPoints: [] }).success).toBe(false);
    expect(
      analysisResultSchema.safeParse({ ...clone(), entities: { organizations: [] } }).success,
    ).toBe(false);
  });

  it('rejects non-numeric and non-finite amounts', () => {
    for (const value of ['12500', Infinity, NaN]) {
      const v = { ...clone(), amounts: [{ value, currency: 'PLN', context: 'x' }] };
      expect(analysisResultSchema.safeParse(v).success).toBe(false);
    }
  });
});

describe('isIsoDate', () => {
  it('knows leap years', () => {
    expect(isIsoDate('2028-02-29')).toBe(true);
    expect(isIsoDate('2026-02-29')).toBe(false);
  });
});

describe('parseAmount', () => {
  it.each([
    [12500, 12500],
    ['12 500,00', 12500],
    ['12\u00a0500,00 zł', 12500],
    ['12,500.00', 12500],
    ['12.500,00', 12500],
    ['1,5', 1.5],
    ['1,500', 1500],
    ['1.000.000', 1000000],
    ['PLN 3 690,50', 3690.5],
    ['-200', -200],
    ['12.500 zł', 12500],
    ['PLN 1.234', 1234],
    ['1 234 567,89 PLN', 1234567.89],
    ['€ 99.90', 99.9],
    ['1,000,000', 1000000],
  ])('parses %j as %d', (input, expected) => {
    expect(parseAmount(input)).toBe(expected);
  });

  it.each(['', 'brak', '2026-01-01', '1,5 mln zł', '5%', '100 netto', null, Infinity, {}])(
    'returns null for %j',
    (input) => {
      expect(parseAmount(input)).toBeNull();
    },
  );
});

describe('normalizeDate', () => {
  it.each([
    ['2026-09-01', '2026-09-01'],
    ['2026-09-01T00:00:00Z', '2026-09-01'],
    ['1.09.2026', '2026-09-01'],
    ['01/09/2026', '2026-09-01'],
    ['2026/9/1', '2026-09-01'],
  ])('normalizes %j to %j', (input, expected) => {
    expect(normalizeDate(input)).toBe(expected);
  });

  it.each(['wrzesień 2026', '2026-02-30', '2026-09', null])('returns null for %j', (input) => {
    expect(normalizeDate(input)).toBeNull();
  });
});

describe('normalizeCurrency', () => {
  it.each([
    [' pln ', 'PLN'],
    ['zł', 'PLN'],
    ['zł.', 'PLN'],
    ['€', 'EUR'],
    ['usd', 'USD'],
    ['złote polskie', null],
    [null, null],
  ])('maps %j to %j', (input, expected) => {
    expect(normalizeCurrency(input)).toBe(expected);
  });
});

describe('normalizeAnalysis + parseAnalysis', () => {
  it('repairs typical model quirks and then validates', () => {
    const raw = {
      document: {
        fileName: 'umowa.pdf',
        pages: 4,
        language: 'PL-pl',
        type: ' Umowa ',
        title: '  ',
        date: '01.09.2026',
      },
      summary: '  Umowa   określa zasady.  ',
      keyPoints: ['a', ' a ', '', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
      entities: { organizations: ['Acme', 'ACME', ' Beta '], people: null },
      amounts: [
        { value: '12 500,00', currency: 'zł', context: ' wynagrodzenie ' },
        { value: 12500, currency: 'PLN', context: 'wynagrodzenie' },
        { value: 'do ustalenia', currency: 'PLN', context: 'premia' },
        { value: 100, currency: 'złotówki', context: 'kara' },
        'garbage',
      ],
      dates: [
        { date: '2026-10-01', context: 'termin' },
        { date: 'październik', context: 'start' },
        { date: '1.10.2026', context: 'termin' },
      ],
      keywords: ['SLA', 'sla', 'serwis'],
      extra: 'ignored',
    };

    const r = parseAnalysis(raw);
    expect(r.success).toBe(true);
    expect(r.data).toEqual({
      document: {
        fileName: 'umowa.pdf',
        pages: 4,
        language: 'pl',
        type: 'umowa',
        title: null,
        date: '2026-09-01',
      },
      summary: 'Umowa określa zasady.',
      keyPoints: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
      entities: { organizations: ['Acme', 'Beta'], people: [] },
      amounts: [
        { value: 12500, currency: 'PLN', context: 'wynagrodzenie' },
        { value: 100, currency: null, context: 'kara' },
      ],
      dates: [{ date: '2026-10-01', context: 'termin' }],
      keywords: ['SLA', 'serwis'],
    });
  });

  it('maps English type names and unknown types to the enum', () => {
    const ok = (type: string) =>
      (normalizeAnalysis(withDoc({ type })) as { document: { type: string } }).document.type;
    expect(ok('Invoice')).toBe('faktura');
    expect(ok('agreement')).toBe('umowa');
    expect(ok('memo')).toBe('inne');
    expect(ok('Faktura VAT')).toBe('faktura');
    expect(ok('umowa ramowa')).toBe('umowa');
    expect(ok('Oferta handlowa')).toBe('oferta');
    expect(ok('Quotation')).toBe('oferta');
    expect(ok('annual report')).toBe('raport');
  });

  it('leaves structural failures for the schema to reject', () => {
    expect(parseAnalysis({ ...clone(), summary: undefined }).success).toBe(false);
    expect(parseAnalysis({ ...clone(), amounts: 'none' }).success).toBe(false);
    expect(parseAnalysis({ ...clone(), keyPoints: [] }).success).toBe(false);
    expect(parseAnalysis('not json').success).toBe(false);
    expect(parseAnalysis(null).success).toBe(false);
  });

  it('reads missing or null lists as empty, but still requires a summary', () => {
    const v: Record<string, unknown> = { ...clone(), entities: null, keywords: null };
    delete v['amounts'];
    delete v['dates'];
    const r = parseAnalysis(v);
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({
      entities: { organizations: [], people: [] },
      amounts: [],
      dates: [],
      keywords: [],
    });
    expect(
      parseAnalysis({ ...clone(), entities: { people: ['Jan Kowalski'] } }).data?.entities,
    ).toEqual({ organizations: [], people: ['Jan Kowalski'] });
    expect(parseAnalysis({ ...clone(), entities: undefined }).success).toBe(true);
    // keyPoints default to [] and then fail min(1), like a missing summary: both trigger the retry.
    expect(parseAnalysis({ ...clone(), keyPoints: undefined }).success).toBe(false);
    expect(parseAnalysis({ ...clone(), summary: null }).success).toBe(false);
  });

  it('drops amounts that are not a single plain number', () => {
    const r = parseAnalysis({
      ...clone(),
      amounts: [
        { value: '1,5 mln zł', currency: 'PLN', context: 'budżet' },
        { value: '5%', currency: null, context: 'kara' },
        { value: '12.500 zł', currency: 'zł', context: 'wynagrodzenie' },
      ],
    });
    expect(r.data?.amounts).toEqual([{ value: 12500, currency: 'PLN', context: 'wynagrodzenie' }]);
  });

  it('does not mutate its input', () => {
    const raw = clone();
    raw.keywords = [' x ', 'X'];
    normalizeAnalysis(raw);
    expect(raw.keywords).toEqual([' x ', 'X']);
  });
});
