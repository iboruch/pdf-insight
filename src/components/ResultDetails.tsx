import { formatAmount, formatDate } from '../lib/format';
import type { AnalysisResult } from '../lib/schema';
import { NoData, Section } from './Section';

function Chips({ items, label }: { items: string[]; label: string }) {
  return (
    <ul className="chips" aria-label={label}>
      {items.map((item) => (
        <li key={item} className="chip">
          {item}
        </li>
      ))}
    </ul>
  );
}

export function KeyPoints({ items }: { items: string[] }) {
  return (
    <Section title="Najważniejsze punkty" empty={items.length === 0}>
      <ul className="key-points">
        {items.map((point, i) => (
          // Points may repeat in wording; position keeps keys unique and the list is static.
          <li key={i}>{point}</li>
        ))}
      </ul>
    </Section>
  );
}

export function Entities({ entities }: { entities: AnalysisResult['entities'] }) {
  return (
    <Section title="Podmioty i osoby">
      <h4 className="card__subtitle">Organizacje</h4>
      {entities.organizations.length > 0 ? (
        <Chips items={entities.organizations} label="Organizacje" />
      ) : (
        <NoData />
      )}
      <h4 className="card__subtitle">Osoby</h4>
      {entities.people.length > 0 ? <Chips items={entities.people} label="Osoby" /> : <NoData />}
    </Section>
  );
}

/** Two-column table that scrolls inside its own box instead of widening the page. */
function DataTable({
  caption,
  headers,
  rows,
}: {
  caption: string;
  headers: [string, string];
  rows: Array<{ key: string; value: string; context: string }>;
}) {
  return (
    // Focusable so keyboard users can scroll it when it overflows on small screens.
    <div className="table-wrap" role="region" aria-label={caption} tabIndex={0}>
      <table className="data-table">
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{headers[0]}</th>
            <th scope="col">{headers[1]}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <td className="data-table__value">{row.value}</td>
              <td>{row.context || <span className="muted">—</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Amounts({ amounts }: { amounts: AnalysisResult['amounts'] }) {
  return (
    <Section title="Kwoty" empty={amounts.length === 0}>
      <DataTable
        caption="Kwoty z dokumentu"
        headers={['Kwota', 'Kontekst']}
        rows={amounts.map((a, i) => ({
          key: `${i}-${a.value}`,
          value: formatAmount(a.value, a.currency),
          context: a.context,
        }))}
      />
    </Section>
  );
}

export function Dates({ dates }: { dates: AnalysisResult['dates'] }) {
  return (
    <Section title="Daty" empty={dates.length === 0}>
      <DataTable
        caption="Daty z dokumentu"
        headers={['Data', 'Kontekst']}
        rows={dates.map((d, i) => ({
          key: `${i}-${d.date}`,
          value: formatDate(d.date),
          context: d.context,
        }))}
      />
    </Section>
  );
}

export function Keywords({ keywords }: { keywords: string[] }) {
  return (
    <Section title="Słowa kluczowe" empty={keywords.length === 0} className="card--keywords">
      <Chips items={keywords} label="Słowa kluczowe" />
    </Section>
  );
}
