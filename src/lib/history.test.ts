import { beforeEach, describe, expect, it } from 'vitest';
import { sampleResult } from '../test/sampleResult';
import {
  HISTORY_KEY,
  MAX_HISTORY,
  addToHistory,
  clearHistory,
  loadHistory,
  removeFromHistory,
  type NewHistoryEntry,
} from './history';

/** In-memory Storage stand-in; `quota` makes setItem throw above that many characters. */
function memoryStore(initial: Record<string, string> = {}, quota = Infinity) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (v.length > quota) throw new DOMException('full', 'QuotaExceededError');
      data.set(k, v);
    },
    removeItem: (k: string) => void data.delete(k),
  };
}

const entry = (fileName = 'umowa.pdf'): NewHistoryEntry => ({
  fileName,
  result: sampleResult(),
  emptyPages: [11],
  truncated: false,
  analyzedAt: new Date('2026-12-15T10:00:00Z'),
});

describe('history', () => {
  // The memory-only id set is module state; start each test without it.
  beforeEach(() => void clearHistory(null));

  it('returns an empty list when nothing is stored or storage is unavailable', () => {
    expect(loadHistory(memoryStore())).toEqual([]);
    expect(loadHistory(null)).toEqual([]);
  });

  it('adds entries newest first and reads them back', () => {
    const store = memoryStore();
    addToHistory(entry('a.pdf'), [], store);
    addToHistory(entry('b.pdf'), [], store);
    const list = loadHistory(store);
    expect(list.map((e) => e.fileName)).toEqual(['b.pdf', 'a.pdf']);
    expect(list[0]?.analyzedAt).toBe('2026-12-15T10:00:00.000Z');
    expect(list[0]?.result).toEqual(sampleResult());
    expect(list[0]?.emptyPages).toEqual([11]);
    expect(list[0]?.id).not.toBe(list[1]?.id);
  });

  it(`keeps only the last ${MAX_HISTORY} results`, () => {
    const store = memoryStore();
    for (let i = 1; i <= MAX_HISTORY + 2; i++) addToHistory(entry(`${i}.pdf`), [], store);
    const list = loadHistory(store);
    expect(list).toHaveLength(MAX_HISTORY);
    expect(list[0]?.fileName).toBe(`${MAX_HISTORY + 2}.pdf`);
    expect(list.at(-1)?.fileName).toBe('3.pdf');
  });

  it('drops entries that are not valid instead of failing', () => {
    const good = addToHistory(entry('ok.pdf'), [], memoryStore())[0];
    const store = memoryStore({
      [HISTORY_KEY]: JSON.stringify([
        good,
        { ...good, id: 'x1', result: { summary: 'brak reszty pól' } },
        { ...good, id: 'x2', analyzedAt: 'wczoraj' },
        'śmieci',
        null,
      ]),
    });
    expect(loadHistory(store).map((e) => e.fileName)).toEqual(['ok.pdf']);
  });

  it('treats corrupt JSON or a non-array as empty history', () => {
    expect(loadHistory(memoryStore({ [HISTORY_KEY]: '{nie json' }))).toEqual([]);
    expect(loadHistory(memoryStore({ [HISTORY_KEY]: '{"a":1}' }))).toEqual([]);
  });

  it('removes one entry and clears all', () => {
    const store = memoryStore();
    addToHistory(entry('a.pdf'), [], store);
    const [b] = addToHistory(entry('b.pdf'), [], store);
    expect(removeFromHistory(b?.id ?? '', [], store).map((e) => e.fileName)).toEqual(['a.pdf']);
    expect(loadHistory(store)).toHaveLength(1);
    expect(clearHistory(store)).toEqual([]);
    expect(store.data.has(HISTORY_KEY)).toBe(false);
  });

  it('drops the oldest entries when the storage quota is exceeded', () => {
    const one = JSON.stringify(addToHistory(entry(), [], memoryStore())).length;
    // Room for roughly two entries.
    const store = memoryStore({}, one * 2 + 10);
    addToHistory(entry('1.pdf'), [], store);
    addToHistory(entry('2.pdf'), [], store);
    const saved = addToHistory(entry('3.pdf'), [], store);
    expect(saved.map((e) => e.fileName)).toEqual(['3.pdf', '2.pdf']);
    expect(loadHistory(store).map((e) => e.fileName)).toEqual(['3.pdf', '2.pdf']);
  });

  it('keeps a session list in memory when storage is unavailable', () => {
    let list = addToHistory(entry('a.pdf'), [], null);
    list = addToHistory(entry('b.pdf'), list, null);
    expect(list.map((e) => e.fileName)).toEqual(['b.pdf', 'a.pdf']);
    list = removeFromHistory(list[0]?.id ?? '', list, null);
    expect(list.map((e) => e.fileName)).toEqual(['a.pdf']);
  });

  it('keeps older stored entries when not even the newest one fits', () => {
    const store = memoryStore();
    addToHistory(entry('stary.pdf'), [], store);
    const stored = store.data.get(HISTORY_KEY);
    const big = { ...entry('duzy.pdf'), result: sampleResult({ summary: 'x'.repeat(5000) }) };
    const tight = {
      ...store,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    };
    const shown = addToHistory(big, [], tight);
    expect(shown.map((e) => e.fileName)).toEqual(['duzy.pdf', 'stary.pdf']);
    expect(store.data.get(HISTORY_KEY)).toBe(stored);
  });

  it('keeps the session list when storage is readable but every write fails', () => {
    const full = {
      ...memoryStore(),
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    };
    let list = addToHistory(entry('a.pdf'), [], full);
    list = addToHistory(entry('b.pdf'), list, full);
    expect(list.map((e) => e.fileName)).toEqual(['b.pdf', 'a.pdf']);
    list = removeFromHistory(list[0]?.id ?? '', list, full);
    expect(list.map((e) => e.fileName)).toEqual(['a.pdf']);
  });

  it('merges memory-only entries with stored ones newest first', () => {
    const store = memoryStore();
    addToHistory({ ...entry('old.pdf'), analyzedAt: new Date('2026-12-14T10:00:00Z') }, [], store);
    const full = {
      ...store,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    };
    let list = loadHistory(store);
    list = addToHistory(
      { ...entry('a.pdf'), analyzedAt: new Date('2026-12-15T10:00:00Z') },
      list,
      full,
    );
    list = addToHistory(
      { ...entry('b.pdf'), analyzedAt: new Date('2026-12-15T11:00:00Z') },
      list,
      full,
    );
    expect(list.map((e) => e.fileName)).toEqual(['b.pdf', 'a.pdf', 'old.pdf']);
  });

  it('does not bring back entries another tab deleted', () => {
    const store = memoryStore();
    for (const name of ['x.pdf', 'y.pdf', 'z.pdf']) addToHistory(entry(name), [], store);
    const shownInB = loadHistory(store);
    clearHistory(store); // tab A
    const z = shownInB.find((e) => e.fileName === 'z.pdf');
    expect(removeFromHistory(z?.id ?? '', shownInB, store)).toEqual([]);
    expect(loadHistory(store)).toEqual([]);
  });

  it('never throws when storage itself fails', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    expect(loadHistory(broken)).toEqual([]);
    expect(addToHistory(entry(), [], broken)).toHaveLength(1);
    expect(clearHistory(broken)).toEqual([]);
  });
});
