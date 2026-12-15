export type Progress =
  | { phase: 'extracting' }
  | { phase: 'analyzing'; step: number; total: number }
  | { phase: 'starting' };

/** Polish status line; `total` from analyzeDocument includes the final merge call. */
export function progressMessage(progress: Progress): string {
  if (progress.phase === 'extracting') return 'Wyodrębniam tekst…';
  if (progress.phase === 'starting') return 'Analizuję dokument…';
  const { step, total } = progress;
  if (total <= 1) return 'Analizuję dokument…';
  if (step >= total) return 'Łączę wyniki…';
  return `Analizuję część ${step} z ${total - 1}…`;
}
