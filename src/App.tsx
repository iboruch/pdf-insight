import { useCallback, useEffect, useRef, useState } from 'react';
import { AnalysisError, analyzeDocument, type AnalysisErrorCode } from './api/analyze';
import { FileDropzone, type FileDropzoneHandle } from './components/FileDropzone';
import { HistoryList } from './components/HistoryList';
import { ProgressPanel } from './components/ProgressPanel';
import { ResultsView } from './components/ResultsView';
import { chunkText } from './lib/chunk';
import { PdfExtractError, extractText } from './lib/extractText';
import {
  addToHistory,
  clearHistory,
  loadHistory,
  removeFromHistory,
  type HistoryEntry,
} from './lib/history';
import type { AnalysisResult } from './lib/schema';
import { progressMessage, type Progress } from './lib/progress';
import { validateFile } from './lib/validateFile';

const REPO_URL = 'https://github.com/iboruch/pdf-insight';
const GENERIC_ERROR = 'Wystąpił nieoczekiwany błąd. Spróbuj ponownie.';

/** Extracted text ready for analysis; kept so a retry does not need the file again. */
type Prepared = {
  fileName: string;
  pages: number;
  text: string;
  emptyPages: number[];
  truncated: boolean;
};

type Retry = { kind: 'extract'; file: File } | { kind: 'analyze'; doc: Prepared };

type State =
  | { status: 'idle'; validationError: string | null }
  | { status: 'extracting'; fileName: string; startedAt: number }
  | { status: 'analyzing'; doc: Prepared; progress: Progress; startedAt: number }
  | {
      status: 'done';
      result: AnalysisResult;
      emptyPages: number[];
      truncated: boolean;
      historyId: string | null;
    }
  | { status: 'error'; message: string; retry: Retry | null };

// Errors that would fail the same way again: offering "retry" there only wastes a click.
const FINAL_ANALYSIS_ERRORS: AnalysisErrorCode[] = [
  'not_configured',
  'forbidden',
  'too_large',
  'empty_text',
];

export function App() {
  const [state, setState] = useState<State>({ status: 'idle', validationError: null });
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory());
  // Every run gets an id; results of a cancelled or superseded run are ignored.
  const runRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const dropzoneRef = useRef<FileDropzoneHandle>(null);
  const resultsHeadingRef = useRef<HTMLHeadingElement>(null);
  // Latest list for async code: the analysis finishes long after its closure was created.
  const historyRef = useRef(history);
  useEffect(() => {
    historyRef.current = history;
  }, [history]);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Results replace the dropzone, so focus moves to them instead of being lost.
  useEffect(() => {
    if (state.status === 'done') resultsHeadingRef.current?.focus();
  }, [state]);

  const startRun = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    return ++runRef.current;
  };
  const isCurrent = (run: number) => run === runRef.current;

  const analyze = async (doc: Prepared, run: number, startedAt: number) => {
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ status: 'analyzing', doc, progress: { phase: 'starting' }, startedAt });
    try {
      const result = await analyzeDocument({
        text: doc.text,
        fileName: doc.fileName,
        pages: doc.pages,
        signal: controller.signal,
        onProgress: (step, total) => {
          if (!isCurrent(run)) return;
          setState({
            status: 'analyzing',
            doc,
            progress: { phase: 'analyzing', step, total },
            startedAt,
          });
        },
      });
      if (!isCurrent(run)) return;
      const entries = addToHistory(
        {
          fileName: doc.fileName,
          result,
          emptyPages: doc.emptyPages,
          truncated: doc.truncated,
        },
        historyRef.current,
      );
      setHistory(entries);
      setState({
        status: 'done',
        result,
        emptyPages: doc.emptyPages,
        truncated: doc.truncated,
        historyId: entries[0]?.id ?? null,
      });
    } catch (error) {
      if (!isCurrent(run)) return;
      const final = error instanceof AnalysisError && FINAL_ANALYSIS_ERRORS.includes(error.code);
      setState({
        status: 'error',
        message: error instanceof AnalysisError ? error.message : GENERIC_ERROR,
        retry: final ? null : { kind: 'analyze', doc },
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const handleFile = async (file: File) => {
    const run = startRun();
    const startedAt = Date.now();
    // Cancel (startRun) aborts this, which stops pdf.js; the run-id checks
    // below then drop whatever the extraction still settles with.
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ status: 'extracting', fileName: file.name, startedAt });
    let doc: Prepared;
    try {
      // Inside the try: reading the header can itself fail, and that must not
      // leave the app stuck in the busy state.
      const validation = await validateFile(file);
      if (!isCurrent(run)) return;
      if (!validation.ok) {
        setState({ status: 'idle', validationError: validation.message });
        return;
      }
      const extracted = await extractText(file, controller.signal);
      if (!isCurrent(run)) return;
      doc = {
        fileName: file.name,
        pages: extracted.pages,
        text: extracted.text,
        emptyPages: extracted.emptyPages,
        truncated: chunkText(extracted.text).truncated,
      };
    } catch (error) {
      if (!isCurrent(run)) return;
      // Password, scan-only or corrupt files fail the same way every time.
      const final = error instanceof PdfExtractError && error.code !== 'unknown';
      setState({
        status: 'error',
        message: error instanceof PdfExtractError ? error.message : GENERIC_ERROR,
        retry: final ? null : { kind: 'extract', file },
      });
      return;
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
    await analyze(doc, run, startedAt);
  };

  const handleRetry = (retry: Retry) => {
    if (retry.kind === 'extract') {
      void handleFile(retry.file);
    } else {
      void analyze(retry.doc, startRun(), Date.now());
    }
    // The retry button unmounts with the error panel; the picker stays mounted
    // (disabled but focusable) right above the progress panel.
    requestAnimationFrame(() => dropzoneRef.current?.focus());
  };

  // After the history list disappears: the results heading if a result is
  // shown, otherwise the picker.
  const focusMain = useCallback(() => {
    if (resultsHeadingRef.current) resultsHeadingRef.current.focus();
    else dropzoneRef.current?.focus();
  }, []);

  const backToStart = () => {
    startRun();
    setState({ status: 'idle', validationError: null });
    // The dropzone mounts again on this render; focus it once it exists.
    requestAnimationFrame(() => dropzoneRef.current?.focus());
  };

  const openFromHistory = (entry: HistoryEntry) => {
    startRun();
    setState({
      status: 'done',
      result: entry.result,
      emptyPages: entry.emptyPages,
      truncated: entry.truncated,
      historyId: entry.id,
    });
  };

  const busy = state.status === 'extracting' || state.status === 'analyzing';

  let liveMessage = '';
  if (state.status === 'extracting') liveMessage = progressMessage({ phase: 'extracting' });
  if (state.status === 'analyzing') liveMessage = progressMessage(state.progress);
  if (state.status === 'done') liveMessage = 'Analiza zakończona.';

  return (
    <div className="page">
      <header className="site-header">
        <div className="container">
          <h1 className="site-header__title">PDF Insight</h1>
          <p className="site-header__tagline">
            Krótkie streszczenie i dane strukturalne z dokumentu PDF — w kilka sekund.
          </p>
        </div>
      </header>

      <main className="container main">
        {state.status !== 'done' ? (
          <section className="upload" aria-labelledby="upload-heading">
            <h2 id="upload-heading" className="upload__heading">
              Przeanalizuj dokument
            </h2>
            <p className="upload__intro">
              Wgraj umowę, fakturę, ofertę lub raport w formacie PDF. Aplikacja wyodrębni tekst,
              przygotuje streszczenie w 3–5 zdaniach i wypisze najważniejsze dane: strony, kwoty,
              terminy i słowa kluczowe. Wynik możesz pobrać jako plik JSON.
            </p>
            <FileDropzone
              ref={dropzoneRef}
              onFileSelected={(file) => void handleFile(file)}
              disabled={busy}
              error={state.status === 'idle' ? state.validationError : null}
            />
            <p className="notice notice--privacy">
              Plik nie jest wysyłany na serwer — tekst wyodrębniony z PDF jest przesyłany do
              zewnętrznego API AI (Google Gemini) w celu analizy. Nie przesyłaj dokumentów poufnych.
            </p>
          </section>
        ) : null}

        {state.status === 'extracting' ? (
          <ProgressPanel
            progress={{ phase: 'extracting' }}
            fileName={state.fileName}
            startedAt={state.startedAt}
            onCancel={backToStart}
          />
        ) : null}

        {state.status === 'analyzing' ? (
          <ProgressPanel
            progress={state.progress}
            fileName={state.doc.fileName}
            startedAt={state.startedAt}
            onCancel={backToStart}
          />
        ) : null}

        {state.status === 'error' ? (
          <div className="card error-panel">
            <p role="alert" className="error-panel__message">
              {state.message}
            </p>
            <div className="actions">
              {state.retry ? (
                <button
                  type="button"
                  className="button"
                  onClick={() => state.retry && handleRetry(state.retry)}
                >
                  Spróbuj ponownie
                </button>
              ) : null}
              <button
                type="button"
                className="button button--secondary"
                onClick={() => dropzoneRef.current?.open()}
              >
                Wybierz inny plik
              </button>
            </div>
          </div>
        ) : null}

        {state.status === 'done' ? (
          <ResultsView
            ref={resultsHeadingRef}
            result={state.result}
            emptyPages={state.emptyPages}
            truncated={state.truncated}
            onAnalyzeAnother={backToStart}
          />
        ) : null}

        {!busy ? (
          <HistoryList
            entries={history}
            activeId={state.status === 'done' ? state.historyId : null}
            onOpen={openFromHistory}
            onRemove={(id) => setHistory(removeFromHistory(id, history))}
            onClear={() => setHistory(clearHistory())}
            onEmptied={focusMain}
          />
        ) : null}
      </main>

      <footer className="site-footer">
        <div className="container">
          <p>
            PDF Insight · kod źródłowy na{' '}
            <a href={REPO_URL} target="_blank" rel="noreferrer">
              GitHubie
            </a>
          </p>
        </div>
      </footer>

      <div className="visually-hidden" aria-live="polite">
        {liveMessage}
      </div>
    </div>
  );
}
