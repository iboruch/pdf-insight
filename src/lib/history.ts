import { parseAnalysis, type AnalysisResult } from './schema';

// Recent results kept in the browser only (brief F-09). Everything read back is
// treated as untrusted: another tab, an older app version or the user may have
// changed it, so each entry is re-validated and bad ones are dropped.

export const HISTORY_KEY = 'pdf-insight:history:v1';
export const MAX_HISTORY = 10;

export type HistoryEntry = {
  id: string;
  fileName: string;
  /** ISO 8601 timestamp of when the analysis finished. */
  analyzedAt: string;
  result: AnalysisResult;
  /** Pages without a text layer, kept so the warning survives a reload. */
  emptyPages: number[];
  truncated: boolean;
};

export type NewHistoryEntry = Omit<HistoryEntry, 'id' | 'analyzedAt'> & { analyzedAt?: Date };

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** localStorage, or null where it is disabled (some private modes throw on access). */
function defaultStore(): Store | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function toEntry(raw: unknown): HistoryEntry | null {
  if (!isRecord(raw)) return null;
  const { id, fileName, analyzedAt, emptyPages, truncated } = raw;
  if (typeof id !== 'string' || id === '') return null;
  if (typeof fileName !== 'string' || fileName === '') return null;
  if (typeof analyzedAt !== 'string' || Number.isNaN(Date.parse(analyzedAt))) return null;
  const parsed = parseAnalysis(raw['result']);
  if (!parsed.success) return null;
  return {
    id,
    fileName,
    analyzedAt,
    result: parsed.data,
    // Optional extras: a malformed value only loses the warning, not the entry.
    emptyPages: Array.isArray(emptyPages)
      ? emptyPages.filter((n): n is number => Number.isInteger(n) && n > 0)
      : [],
    truncated: truncated === true,
  };
}

/** Stored entries, or null when storage is missing or cannot be read. */
function readStored(store: Store | null): HistoryEntry[] | null {
  if (!store) return null;
  let text: string | null;
  try {
    text = store.getItem(HISTORY_KEY);
  } catch {
    return null;
  }
  try {
    const raw: unknown = JSON.parse(text ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .map(toEntry)
      .filter((e): e is HistoryEntry => e !== null)
      .slice(0, MAX_HISTORY);
  } catch {
    return []; // corrupt JSON: start over rather than fail
  }
}

export function loadHistory(store: Store | null = defaultStore()): HistoryEntry[] {
  return readStored(store) ?? [];
}

/**
 * Writes the list, dropping the oldest entries while the browser reports the
 * quota is exceeded. Returns the list the UI should show: what was stored, or
 * the full list kept in memory when nothing could be written.
 */
function save(entries: HistoryEntry[], store: Store | null): HistoryEntry[] {
  if (!store) return entries;
  if (entries.length === 0) {
    try {
      store.removeItem(HISTORY_KEY);
    } catch {
      // History is a convenience, never a reason to fail.
    }
    return entries;
  }
  for (let n = entries.length; n > 0; n--) {
    try {
      store.setItem(HISTORY_KEY, JSON.stringify(entries.slice(0, n)));
      return entries.slice(0, n);
    } catch {
      // Most likely QuotaExceededError: retry with one entry fewer.
    }
  }
  // Not even the newest entry fits. The older stored entries are left alone
  // (they still fit) and the new list lives only in memory for this session.
  return entries;
}

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * Adds an entry at the top (newest first) and keeps at most MAX_HISTORY.
 * `current` is the list on screen; it is the base when storage is unavailable,
 * so the session still builds up a history.
 */
export function addToHistory(
  entry: NewHistoryEntry,
  current: HistoryEntry[] = [],
  store: Store | null = defaultStore(),
): HistoryEntry[] {
  const { analyzedAt = new Date(), ...rest } = entry;
  const created: HistoryEntry = { ...rest, id: newId(), analyzedAt: analyzedAt.toISOString() };
  const base = readStored(store) ?? current;
  return save([created, ...base].slice(0, MAX_HISTORY), store);
}

export function removeFromHistory(
  id: string,
  current: HistoryEntry[] = [],
  store: Store | null = defaultStore(),
): HistoryEntry[] {
  const base = readStored(store) ?? current;
  return save(
    base.filter((e) => e.id !== id),
    store,
  );
}

export function clearHistory(store: Store | null = defaultStore()): HistoryEntry[] {
  try {
    store?.removeItem(HISTORY_KEY);
  } catch {
    // See save(): ignored on purpose.
  }
  return [];
}
