import { describe, expect, it } from 'vitest';
import { exportFileName, formatAmount, formatDate, languageLabel, typeLabel } from './format';

// Intl output uses non-breaking spaces; normalise them so expectations stay readable.
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');

describe('format', () => {
  it('formats ISO dates as Polish calendar days', () => {
    expect(formatDate('2026-10-01')).toBe('1 października 2026');
  });

  it('formats amounts with the Polish locale and currency', () => {
    expect(plain(formatAmount(12500, 'PLN'))).toBe('12 500,00 zł');
    expect(plain(formatAmount(99.5, null))).toBe('99,50');
    expect(plain(formatAmount(10, 'XYZ'))).toContain('10');
  });

  it('labels types and languages in Polish', () => {
    expect(typeLabel('inne')).toBe('Inny dokument');
    expect(languageLabel('pl')).toBe('polski');
    expect(languageLabel(null)).toBeNull();
  });

  it('builds the export file name from the original', () => {
    expect(exportFileName('Umowa 14.PDF')).toBe('Umowa 14.insight.json');
    expect(exportFileName('.pdf')).toBe('dokument.insight.json');
  });
});
