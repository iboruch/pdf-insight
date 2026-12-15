import { formatDate, languageLabel, typeLabel } from '../lib/format';
import type { AnalysisResult } from '../lib/schema';
import { Section } from './Section';

const NO_DATA = 'Brak danych';

export function DocumentCard({ document: doc }: { document: AnalysisResult['document'] }) {
  const rows: Array<[string, string]> = [
    ['Typ', typeLabel(doc.type)],
    ['Język', languageLabel(doc.language) ?? NO_DATA],
    ['Data dokumentu', doc.date ? formatDate(doc.date) : NO_DATA],
    ['Liczba stron', String(doc.pages)],
    ['Plik', doc.fileName],
  ];

  return (
    <Section title="Dokument" className="card--document">
      <p className="document__title">{doc.title ?? 'Dokument bez tytułu'}</p>
      <dl className="facts">
        {rows.map(([label, value]) => (
          <div key={label} className="facts__row">
            <dt>{label}</dt>
            <dd className={value === NO_DATA ? 'muted' : undefined}>{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}
