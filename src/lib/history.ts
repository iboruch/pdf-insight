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
 * quota is exceeded. Returns what was stored, or null when nothing could be
 * written (the caller then keeps its list in memory for this session).
 */
function save(entries: HistoryEntry[], store: Store | null): HistoryEntry[] | null {
  if (!store) return null;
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
  // (they still fit).
  return null;
}

// Ids of entries shown this session that no write managed to store. Only
// these are merged back from the on-screen list: any other entry missing from
// storage was deleted (possibly in another tab) and must stay deleted.
const memoryOnly = new Set<string>();

const newestFirst = (a: HistoryEntry, b: HistoryEntry) =>
  a.analyzedAt < b.analyzedAt ? 1 : a.analyzedAt > b.analyzedAt ? -1 : 0;

/** Stored entries plus the memory-only ones on screen, newest first. */
function withSessionEntries(
  stored: HistoryEntry[] | null,
  current: HistoryEntry[],
): HistoryEntry[] {
  if (!stored) return current;
  const ids = new Set(stored.map((e) => e.id));
  const extra = current.filter((e) => memoryOnly.has(e.id) && !ids.has(e.id));
  return [...stored, ...extra].sort(newestFirst);
}

/** Saves `list`; if nothing could be written, remembers what is only in memory. */
function persist(
  list: HistoryEntry[],
  stored: HistoryEntry[] | null,
  store: Store | null,
): HistoryEntry[] {
  const saved = save(list, store);
  if (saved) {
    memoryOnly.clear();
    return saved;
  }
  // The write failed, so storage still holds `stored`.
  const storedIds = new Set((stored ?? []).map((e) => e.id));
  for (const e of list) if (!storedIds.has(e.id)) memoryOnly.add(e.id);
  return list;
}

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * Adds an entry at the top (newest first) and keeps at most MAX_HISTORY.
 * `current` is the list on screen; it is the base when storage is unavailable,
 * and its memory-only entries are kept when writes fail, so the session still
 * builds up a history.
 */
export function addToHistory(
  entry: NewHistoryEntry,
  current: HistoryEntry[] = [],
  store: Store | null = defaultStore(),
): HistoryEntry[] {
  const { analyzedAt = new Date(), ...rest } = entry;
  const created: HistoryEntry = { ...rest, id: newId(), analyzedAt: analyzedAt.toISOString() };
  const stored = readStored(store);
  // Stable sort: with equal timestamps the new entry stays on top.
  const list = [created, ...withSessionEntries(stored, current)]
    .sort(newestFirst)
    .slice(0, MAX_HISTORY);
  return persist(list, stored, store);
}

export function removeFromHistory(
  id: string,
  current: HistoryEntry[] = [],
  store: Store | null = defaultStore(),
): HistoryEntry[] {
  const stored = readStored(store);
  const list = withSessionEntries(stored, current).filter((e) => e.id !== id);
  return persist(list, stored, store);
}

export function clearHistory(store: Store | null = defaultStore()): HistoryEntry[] {
  memoryOnly.clear();
  try {
    store?.removeItem(HISTORY_KEY);
  } catch {
    // See save(): ignored on purpose.
  }
  return [];
}
