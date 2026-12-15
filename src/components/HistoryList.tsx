import { formatDateTime, typeLabel } from '../lib/format';
import type { HistoryEntry } from '../lib/history';

type HistoryListProps = {
  entries: HistoryEntry[];
  activeId: string | null;
  onOpen: (entry: HistoryEntry) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
};

export function HistoryList({ entries, activeId, onOpen, onRemove, onClear }: HistoryListProps) {
  if (entries.length === 0) return null;
  return (
    <section className="card history" aria-labelledby="history-heading">
      <div className="history__header">
        <h2 id="history-heading" className="card__title">
          Ostatnie analizy
        </h2>
        <button type="button" className="link-button" onClick={onClear}>
          Wyczyść historię
        </button>
      </div>
      <p className="muted history__note">Zapisane tylko w tej przeglądarce.</p>
      <ul className="history__list">
        {entries.map((entry) => (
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
              onClick={() => onRemove(entry.id)}
            >
              Usuń
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
