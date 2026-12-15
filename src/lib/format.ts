import type { DocumentType } from './schema';

// Display formatting only; the exported JSON keeps the raw ISO / numeric values.

const TYPE_LABELS: Record<DocumentType, string> = {
  faktura: 'Faktura',
  umowa: 'Umowa',
  oferta: 'Oferta',
  raport: 'Raport',
  inne: 'Inny dokument',
};

export const typeLabel = (type: DocumentType): string => TYPE_LABELS[type];

const dateFormat = new Intl.DateTimeFormat('pl-PL', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  // Dates are calendar days; formatting in UTC stops a local offset shifting them by one.
  timeZone: 'UTC',
});

/** "2026-10-01" -> "1 października 2026". */
export const formatDate = (iso: string): string => dateFormat.format(new Date(`${iso}T00:00:00Z`));

const dateTimeFormat = new Intl.DateTimeFormat('pl-PL', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export const formatDateTime = (iso: string): string => dateTimeFormat.format(new Date(iso));

const plainNumber = new Intl.NumberFormat('pl-PL', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** "12 500,00 zł"; an unknown or missing currency falls back to the number plus the code. */
export function formatAmount(value: number, currency: string | null): string {
  if (currency) {
    try {
      return new Intl.NumberFormat('pl-PL', { style: 'currency', currency }).format(value);
    } catch {
      return `${plainNumber.format(value)} ${currency}`;
    }
  }
  return plainNumber.format(value);
}

let languageNames: Intl.DisplayNames | null = null;

/** "pl" -> "polski"; unknown codes are shown as-is. */
export function languageLabel(code: string | null): string | null {
  if (!code) return null;
  try {
    languageNames ??= new Intl.DisplayNames(['pl'], { type: 'language' });
    return languageNames.of(code) ?? code;
  } catch {
    return code;
  }
}

/** "Umowa 14.pdf" -> "Umowa 14.insight.json". */
export const exportFileName = (fileName: string): string =>
  `${fileName.replace(/\.pdf$/i, '') || 'dokument'}.insight.json`;
