import { useState } from 'react';
import { FileDropzone } from './components/FileDropzone';
import { PdfExtractError, extractText } from './lib/extractText';
import { validateFile } from './lib/validateFile';

// Temporary result view until the analysis UI (PDFI-5) replaces it.
type ExtractSummary = { fileName: string; pages: number; chars: number };

type State =
  | { status: 'idle' }
  | { status: 'busy' }
  | { status: 'error'; message: string }
  | { status: 'done'; result: ExtractSummary };

const GENERIC_ERROR = 'Nie udało się odczytać pliku. Spróbuj ponownie.';

export function App() {
  const [state, setState] = useState<State>({ status: 'idle' });

  const handleFile = async (file: File) => {
    setState({ status: 'busy' });
    const validation = await validateFile(file);
    if (!validation.ok) {
      setState({ status: 'error', message: validation.message });
      return;
    }
    try {
      const { pages, text } = await extractText(file);
      setState({ status: 'done', result: { fileName: file.name, pages, chars: text.length } });
    } catch (error) {
      setState({
        status: 'error',
        message: error instanceof PdfExtractError ? error.message : GENERIC_ERROR,
      });
    }
  };

  const busy = state.status === 'busy';

  return (
    <main className="app">
      <h1>PDF Insight</h1>
      <p>Wgraj plik PDF, aby otrzymać krótkie streszczenie i dane strukturalne w formacie JSON.</p>

      <FileDropzone
        onFileSelected={(file) => void handleFile(file)}
        disabled={busy}
        error={state.status === 'error' ? state.message : null}
      />

      <div aria-live="polite" className="app__status">
        {busy ? <p>Odczytywanie pliku…</p> : null}
        {state.status === 'done' ? (
          <dl className="app__result">
            <dt>Plik</dt>
            <dd>{state.result.fileName}</dd>
            <dt>Liczba stron</dt>
            <dd>{state.result.pages}</dd>
            <dt>Liczba znaków</dt>
            <dd>{state.result.chars.toLocaleString('pl-PL')}</dd>
          </dl>
        ) : null}
      </div>
    </main>
  );
}
