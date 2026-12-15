import { forwardRef } from 'react';
import type { AnalysisResult } from '../lib/schema';
import { DocumentCard } from './DocumentCard';
import { JsonExport } from './JsonExport';
import { Amounts, Dates, Entities, KeyPoints, Keywords } from './ResultDetails';
import { Section } from './Section';

type ResultsViewProps = {
  result: AnalysisResult;
  /** Pages that had no text layer and were therefore not analysed. */
  emptyPages: number[];
  /** True when the document was too long and only its beginning was analysed. */
  truncated: boolean;
  onAnalyzeAnother: () => void;
};

export function Warnings({ emptyPages, truncated }: { emptyPages: number[]; truncated: boolean }) {
  if (emptyPages.length === 0 && !truncated) return null;
  return (
    <div className="notice notice--warning">
      <ul>
        {emptyPages.length > 0 ? (
          <li>
            Strony bez warstwy tekstowej (np. skany) nie zostały przeanalizowane:{' '}
            {emptyPages.join(', ')}
          </li>
        ) : null}
        {truncated ? (
          <li>
            Dokument jest bardzo długi — przeanalizowano tylko jego początkową część. Wyniki mogą
            nie obejmować dalszych stron.
          </li>
        ) : null}
      </ul>
    </div>
  );
}

/** The heading is focusable so the app can move focus here when results arrive. */
export const ResultsView = forwardRef<HTMLHeadingElement, ResultsViewProps>(function ResultsView(
  { result, emptyPages, truncated, onAnalyzeAnother },
  headingRef,
) {
  return (
    <section className="results" aria-labelledby="results-heading">
      <div className="results__header">
        <h2 id="results-heading" ref={headingRef} tabIndex={-1}>
          Wyniki analizy
        </h2>
        <button type="button" className="button button--secondary" onClick={onAnalyzeAnother}>
          Analizuj inny plik
        </button>
      </div>
      <Warnings emptyPages={emptyPages} truncated={truncated} />
      <div className="results__grid">
        <DocumentCard document={result.document} />
        <Section title="Streszczenie" className="card--summary">
          <p className="summary">{result.summary}</p>
        </Section>
        <KeyPoints items={result.keyPoints} />
        <Entities entities={result.entities} />
        <Amounts amounts={result.amounts} />
        <Dates dates={result.dates} />
        <Keywords keywords={result.keywords} />
        <JsonExport result={result} />
      </div>
    </section>
  );
});
