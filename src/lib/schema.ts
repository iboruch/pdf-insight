import { z } from 'zod';

// Output contract from the brief (section 04). Fields may be added, never removed.
// Validation is strict; tolerable model quirks are fixed beforehand by normalizeAnalysis().

export const DOCUMENT_TYPES = ['faktura', 'umowa', 'oferta', 'raport', 'inne'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const MAX_KEY_POINTS = 7;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a real calendar day in YYYY-MM-DD form (rejects 2026-02-30). */
export function isIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

const isoDate = z.string().refine(isIsoDate, 'Data musi mieć format RRRR-MM-DD');
const text = z.string().trim().min(1);

export const analysisResultSchema = z.object({
  document: z.object({
    fileName: text,
    pages: z.number().int().min(1),
    language: z
      .string()
      .regex(/^[a-z]{2}$/)
      .nullable(),
    type: z.enum(DOCUMENT_TYPES),
    title: text.nullable(),
    date: isoDate.nullable(),
  }),
  summary: text,
  // Deliberately lenient on count: the prompt asks for 3-7, normalization trims to 7,
  // and a 2-item answer is better shown than discarded for a retry. Zero still fails.
  keyPoints: z.array(text).min(1).max(10),
  entities: z.object({
    organizations: z.array(text),
    people: z.array(text),
  }),
  amounts: z.array(
    z.object({
      value: z.number(), // Zod 4 rejects Infinity and NaN by default
      currency: z
        .string()
        .regex(/^[A-Z]{3}$/)
        .nullable(),
      context: z.string(),
    }),
  ),
  dates: z.array(z.object({ date: isoDate, context: z.string() })),
  keywords: z.array(text),
});

export type AnalysisResult = z.infer<typeof analysisResultSchema>;

// ---------------------------------------------------------------------------
// Normalization: repairs formatting quirks LLMs commonly produce, so a usable
// answer is not thrown away (and a paid retry spent) over "PLN " vs "PLN".
// It never invents data: anything it cannot repair becomes null, is dropped
// (single list items), or is left as-is for the strict schema to reject.
// ---------------------------------------------------------------------------

type Rec = Record<string, unknown>;

const isRecord = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

function cleanString(v: unknown): unknown {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : v;
}

/** Trimmed string, or null when empty / not a string. */
function optionalString(v: unknown): string | null {
  const s = cleanString(v);
  return typeof s === 'string' && s !== '' ? s : null;
}

/** Trims, drops empties and case-insensitive duplicates. Missing/null -> []. */
function cleanStringList(v: unknown): unknown {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) return v;
  const seen = new Set<string>();
  const out: unknown[] = [];
  for (const item of v) {
    const s = cleanString(item);
    if (typeof s === 'string') {
      if (s === '' || seen.has(s.toLowerCase())) continue;
      seen.add(s.toLowerCase());
    }
    out.push(s);
  }
  return out;
}

// Currency words/symbols that may sit next to a number; anything else alphabetic
// (e.g. "mln", "%", "netto") means the value is not a plain amount.
const CURRENCY_TOKENS =
  /(?:z\u0142(?:otych|ote|oty)?|zl|pln|euro?|usd|us\$|gbp|chf|\u20ac|\$|\u00a3)/giu;

/**
 * Parses numbers written the way documents write them: "12 500,00 zł", "12,500.00",
 * "12.500,00", "1,5". Returns null unless the string is exactly one plain amount,
 * so "1,5 mln zł" or "5%" are dropped instead of being misread as 1.5 or 5.
 */
export function parseAmount(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let s = v.replace(CURRENCY_TOKENS, '').trim();
  if (/[^\d\s\u00a0\u202f'.,-]/.test(s)) return null;
  // Spaces (incl. non-breaking) and apostrophes only ever separate thousands.
  s = s.replace(/[\s\u00a0\u202f']/g, '');
  if (!/^-?[\d.,]*\d[\d.,]*$/.test(s)) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma !== -1 && lastDot !== -1) {
    // Both present: whichever comes last is the decimal separator.
    const [thousands, decimal] = lastComma > lastDot ? ['.', ','] : [',', '.'];
    s = s.split(thousands).join('');
    if (decimal === ',') s = s.replace(',', '.');
  } else if (lastComma !== -1) {
    // "1,500" and "1,000,000" are thousands; "12500,50" and "1,5" are decimals.
    s = /^-?\d{1,3}(,\d{3})+$/.test(s) ? s.split(',').join('') : s.replace(',', '.');
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) {
    // Polish documents group thousands with dots: "12.500" and "1.000.000".
    s = s.split('.').join('');
  }
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Repairs common date spellings to YYYY-MM-DD; null when it is not a real calendar day. */
export function normalizeDate(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  let y: string | undefined;
  let m: string | undefined;
  let d: string | undefined;
  let match = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[T\s].*)?$/.exec(s);
  if (match) [, y, m, d] = match;
  else if ((match = /^(\d{1,2})[-./](\d{1,2})[-./](\d{4})$/.exec(s))) [, d, m, y] = match; // Polish D.M.YYYY
  if (!y || !m || !d) return null;
  const iso = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  return isIsoDate(iso) ? iso : null;
}

const CURRENCY_ALIASES: Record<string, string> = {
  ZŁ: 'PLN',
  ZL: 'PLN',
  ZŁOTY: 'PLN',
  ZŁOTYCH: 'PLN',
  '€': 'EUR',
  EURO: 'EUR',
  $: 'USD',
  US$: 'USD',
  '£': 'GBP',
};

export function normalizeCurrency(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toUpperCase().replace(/\.$/, '');
  if (/^[A-Z]{3}$/.test(s)) return s;
  return CURRENCY_ALIASES[s] ?? null;
}

// Word stems checked against the model's type label, e.g. "faktura VAT", "umowa ramowa", "Invoice".
const TYPE_STEMS: [RegExp, DocumentType][] = [
  [/faktur|invoice/, 'faktura'],
  [/umow|contract|agreement/, 'umowa'],
  [/ofert|offer|quot/, 'oferta'],
  [/raport|report/, 'raport'],
];

function normalizeType(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  const s = v.trim().toLowerCase();
  if ((DOCUMENT_TYPES as readonly string[]).includes(s)) return s;
  return TYPE_STEMS.find(([stem]) => stem.test(s))?.[1] ?? 'inne';
}

function normalizeLanguage(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  // "pl-PL" / "PL" -> "pl"; anything else (e.g. "polski") is unknown rather than guessed.
  const m = /^([a-z]{2})(?:[-_][a-z0-9]+)?$/i.exec(v.trim());
  return m?.[1] ? m[1].toLowerCase() : null;
}

function normalizeAmounts(v: unknown): unknown {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) return v;
  const seen = new Set<string>();
  const out: AnalysisResult['amounts'] = [];
  for (const item of v) {
    if (!isRecord(item)) continue;
    const value = parseAmount(item['value']);
    if (value === null) continue; // one unreadable amount must not sink the whole analysis
    const currency = normalizeCurrency(item['currency']);
    const context = optionalString(item['context']) ?? '';
    const key = `${value}|${currency}|${context.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ value, currency, context });
  }
  return out;
}

function normalizeDates(v: unknown): unknown {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) return v;
  const seen = new Set<string>();
  const out: AnalysisResult['dates'] = [];
  for (const item of v) {
    if (!isRecord(item)) continue;
    const date = normalizeDate(item['date']);
    if (date === null) continue;
    const context = optionalString(item['context']) ?? '';
    const key = `${date}|${context.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ date, context });
  }
  return out;
}

/**
 * Best-effort repair of a raw model response. Returns a new value; the input is not mutated.
 * Structural problems (missing objects, wrong kinds) are left for the schema to reject.
 */
export function normalizeAnalysis(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const out: Rec = { ...raw };

  if (isRecord(raw['document'])) {
    const doc = raw['document'];
    out['document'] = {
      ...doc,
      fileName: cleanString(doc['fileName']),
      language: normalizeLanguage(doc['language']),
      type: normalizeType(doc['type']),
      title: optionalString(doc['title']),
      date: normalizeDate(doc['date']),
    };
  }

  out['summary'] = cleanString(raw['summary']);

  const keyPoints = cleanStringList(raw['keyPoints']);
  out['keyPoints'] = Array.isArray(keyPoints) ? keyPoints.slice(0, MAX_KEY_POINTS) : keyPoints;

  // The brief says missing info is [] - an absent list is read as "none found".
  // A missing summary or document is not repairable and still fails (-> retry).
  const entities = raw['entities'] ?? {};
  if (isRecord(entities)) {
    out['entities'] = {
      ...entities,
      organizations: cleanStringList(entities['organizations']),
      people: cleanStringList(entities['people']),
    };
  }

  out['amounts'] = normalizeAmounts(raw['amounts']);
  out['dates'] = normalizeDates(raw['dates']);
  out['keywords'] = cleanStringList(raw['keywords']);
  return out;
}

/** Normalizes, then strictly validates. Use this on every model response. */
export function parseAnalysis(raw: unknown) {
  return analysisResultSchema.safeParse(normalizeAnalysis(raw));
}
