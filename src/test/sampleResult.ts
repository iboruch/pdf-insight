import type { AnalysisResult } from '../lib/schema';

/** A schema-valid result shaped like the test contract; shared by UI and storage tests. */
export const sampleResult = (overrides: Partial<AnalysisResult> = {}): AnalysisResult => ({
  document: {
    fileName: 'umowa.pdf',
    pages: 12,
    language: 'pl',
    type: 'umowa',
    title: 'Umowa ramowa nr 14/2026',
    date: '2026-09-01',
  },
  summary:
    'Umowa ramowa określa zasady wdrożenia systemu CRM. Wykonawca zapewnia wsparcie przez 12 miesięcy.',
  keyPoints: ['Okres umowy 12 mies.', 'Wdrożenie w trzech etapach'],
  entities: { organizations: ['Nordwave Logistics sp. z o.o.'], people: ['Anna Kowalska'] },
  amounts: [{ value: 12500, currency: 'PLN', context: 'wynagrodzenie miesięczne' }],
  dates: [{ date: '2026-10-01', context: 'termin płatności' }],
  keywords: ['CRM', 'SLA'],
  ...overrides,
});
