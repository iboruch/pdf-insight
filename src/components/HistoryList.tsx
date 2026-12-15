import { useEffect, useRef } from 'react';
import { formatDateTime, typeLabel } from '../lib/format';
import type { HistoryEntry } from '../lib/history';

type HistoryListProps = {
  entries: HistoryEntry[];
  activeId: string | null;
  onOpen: (entry: HistoryEntry) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  /** Called after the last entry is removed or the list is cleared, to place focus elsewhere. */
  onEmptied: () => void;
};

export function HistoryList({
  entries,
  activeId,
  onOpen,
  onRemove,
  onClear,
  onEmptied,
}: HistoryListProps) {
  const listRef = useRef<HTMLUListElement>(null);
  // Row index to focus once the list re-renders without the removed entry;
  // otherwise focus would fall back to <body> with the removed button.
  const pendingFocus = useRef<number | null>(null);

  useEffect(() => {
    const index = pendingFocus.current;
    if (index === null) return;
    pendingFocus.current = null;
    const rows = listRef.current?.querySelectorAll<HTMLButtonElement>('.history__open') ?? [];
    const next = rows[Math.min(index, rows.length - 1)];
    if (next) next.focus();
    else onEmptied();
  }, [entries, onEmptied]);

  if (entries.length === 0) return null;
  return (
    <section className="card history" aria-labelledby="history-heading">
      <div className="history__header">
        <h2 id="history-heading" className="card__title">
          Ostatnie analizy
        </h2>
        <button
          type="button"
          className="link-button"
          onClick={() => {
            pendingFocus.current = 0;
            onClear();
          }}
        >
          Wyczyść historię
        </button>
      </div>
      <p className="muted history__note">Zapisane tylko w tej przeglądarce.</p>
      <ul className="history__list" ref={listRef}>
        {entries.map((entry, index) => (
          <li key={entry.id} className="history__item">
            <button
              type="button"
              className="history__open"
              aria-current={entry.id === activeId ? 'true' : undefined}
              onClick={() => onOpen(entry)}
            >
              <span className="history__name">{entry.result.document.title ?? entry.fileName}</span>
              <span className="history__meta">
                {entry.fileName} · {typeLabel(entry.result.document.type)} ·{' '}
                {formatDateTime(entry.analyzedAt)}
              </span>
            </button>
            <button
              type="button"
              className="link-button history__remove"
              aria-label={`Usuń z historii: ${entry.fileName}`}
              onClick={() => {
                pendingFocus.current = index;
                onRemove(entry.id);
              }}
            >
              Usuń
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
