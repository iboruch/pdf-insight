import { useEffect, useState } from 'react';
import { exportFileName } from '../lib/format';
import type { AnalysisResult } from '../lib/schema';

type CopyState = 'idle' | 'copied' | 'failed';

function download(json: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  // Revoking synchronously can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** JSON preview plus download / copy of exactly the validated result (brief section 04). */
export function JsonExport({ result }: { result: AnalysisResult }) {
  const json = JSON.stringify(result, null, 2);
  const [copy, setCopy] = useState<CopyState>('idle');

  useEffect(() => {
    if (copy === 'idle') return;
    const timer = setTimeout(() => setCopy('idle'), 2500);
    return () => clearTimeout(timer);
  }, [copy]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(json);
      setCopy('copied');
    } catch {
      // No clipboard permission or an insecure context.
      setCopy('failed');
    }
  };

  return (
    <section className="card card--json">
      <h3 className="card__title">Dane JSON</h3>
      <div className="actions">
        <button
          type="button"
          className="button"
          onClick={() => download(json, exportFileName(result.document.fileName))}
        >
          Pobierz JSON
        </button>
        <button
          type="button"
          className="button button--secondary"
          onClick={() => void handleCopy()}
        >
          Kopiuj JSON
        </button>
        <span className="actions__feedback" role="status">
          {copy === 'copied' ? 'Skopiowano do schowka.' : null}
          {copy === 'failed' ? 'Nie udało się skopiować. Zaznacz tekst ręcznie.' : null}
        </span>
      </div>
      <details className="json-preview">
        <summary>Podgląd JSON</summary>
        <pre tabIndex={0}>
          <code>{json}</code>
        </pre>
      </details>
    </section>
  );
}
