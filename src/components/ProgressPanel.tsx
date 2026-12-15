import { useEffect, useState } from 'react';
import { progressMessage, type Progress } from '../lib/progress';

function useElapsedSeconds(startedAt: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return Math.max(0, Math.floor((now - startedAt) / 1000));
}

type ProgressPanelProps = {
  progress: Progress;
  fileName: string;
  startedAt: number;
  onCancel?: () => void;
};

export function ProgressPanel({ progress, fileName, startedAt, onCancel }: ProgressPanelProps) {
  const seconds = useElapsedSeconds(startedAt);
  const fraction =
    progress.phase === 'analyzing' && progress.total > 1
      ? (progress.step - 1) / progress.total
      : null;

  return (
    <div className="card progress" aria-busy="true">
      <div className="progress__row">
        <span className="spinner" aria-hidden="true" />
        <div className="progress__text">
          {/* Announced by the app's persistent live region, not here: a region that
              mounts together with its text is often not read out. */}
          <p className="progress__message">{progressMessage(progress)}</p>
          <p className="muted progress__meta">
            <span className="progress__file">{fileName}</span>
            <span aria-hidden="true"> · </span>
            <span>{seconds} s</span>
          </p>
        </div>
      </div>
      {fraction !== null ? (
        <div className="progress__bar" aria-hidden="true">
          <span style={{ width: `${Math.round(fraction * 100)}%` }} />
        </div>
      ) : null}
      {onCancel ? (
        <button type="button" className="button button--secondary" onClick={onCancel}>
          Anuluj
        </button>
      ) : null}
    </div>
  );
}
