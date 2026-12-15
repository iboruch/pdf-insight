import type { ReactNode } from 'react';

type SectionProps = {
  title: string;
  /** When true the body is replaced by the shared "no data" note. */
  empty?: boolean;
  className?: string;
  children?: ReactNode;
};

export function NoData() {
  return <p className="muted">Brak danych</p>;
}

/** One titled card in the results view. */
export function Section({ title, empty = false, className, children }: SectionProps) {
  return (
    <section className={['card', className].filter(Boolean).join(' ')}>
      <h3 className="card__title">{title}</h3>
      {empty ? <NoData /> : children}
    </section>
  );
}
