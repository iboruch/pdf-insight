import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { App } from './App';
import { AnalysisError, analyzeDocument, type AnalyzeOptions } from './api/analyze';
import { extractText, type ExtractedText } from './lib/extractText';
import { addToHistory } from './lib/history';
import { sampleResult } from './test/sampleResult';

vi.mock('./lib/extractText', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/extractText')>()),
  extractText: vi.fn(),
}));
vi.mock('./api/analyze', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api/analyze')>()),
  analyzeDocument: vi.fn(),
}));

const extractMock = vi.mocked(extractText);
const analyzeMock = vi.mocked(analyzeDocument);

const extracted = (emptyPages: number[] = []): ExtractedText => ({
  text: '[Strona 1]\nUmowa ramowa nr 14/2026',
  pages: 12,
  perPageText: ['Umowa ramowa nr 14/2026'],
  emptyPages,
});

// jsdom's Blob has no arrayBuffer(), which validateFile uses to read the PDF header.
const readBlob = (blob: Blob, as: 'buffer' | 'text') =>
  new Promise<ArrayBuffer | string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer | string);
    reader.onerror = () => reject(reader.error);
    if (as === 'buffer') reader.readAsArrayBuffer(blob);
    else reader.readAsText(blob);
  });

beforeAll(() => {
  if (!('arrayBuffer' in Blob.prototype)) {
    Object.defineProperty(Blob.prototype, 'arrayBuffer', {
      configurable: true,
      value(this: Blob) {
        return readBlob(this, 'buffer');
      },
    });
  }
});

const pdf = () => new File(['%PDF-1.7 treść'], 'umowa.pdf', { type: 'application/pdf' });
const upload = (file: File = pdf()) =>
  fireEvent.change(screen.getByTestId('file-input'), { target: { files: [file] } });

const SUMMARY = sampleResult().summary;

beforeEach(() => {
  localStorage.clear();
  extractMock.mockReset();
  analyzeMock.mockReset();
});
afterEach(cleanup);

describe('App', () => {
  it('shows the empty state: heading, explanation, dropzone and privacy notice', () => {
    render(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'PDF Insight' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Wybierz plik' })).toBeDefined();
    expect(screen.getByText(/tekst wyodrębniony z PDF jest przesyłany do zewnętrznego API AI/));
    expect(screen.queryByText('Ostatnie analizy')).toBeNull();
  });

  it('shows a Polish validation error for a non-PDF file', async () => {
    render(<App />);
    upload(new File(['hello'], 'notatka.txt', { type: 'text/plain' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Obsługiwane są tylko pliki PDF.');
    expect(extractMock).not.toHaveBeenCalled();
  });

  it('does not stay busy when the file cannot be read', async () => {
    render(<App />);
    const file = pdf();
    file.slice = () => {
      throw new DOMException('Plik został usunięty', 'NotReadableError');
    };
    upload(file);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Wystąpił nieoczekiwany błąd. Spróbuj ponownie.',
    );
    expect(screen.getByRole('button', { name: 'Wybierz plik' }).getAttribute('aria-disabled')).toBe(
      null,
    );
  });

  it('analyses a PDF and shows the summary, download button and history entry', async () => {
    extractMock.mockResolvedValue(extracted());
    analyzeMock.mockResolvedValue(sampleResult());
    render(<App />);
    upload();

    expect(await screen.findByText(SUMMARY)).toBeDefined();
    expect(screen.getByRole('button', { name: 'Pobierz JSON' })).toBeDefined();
    expect(screen.getByText('1 października 2026')).toBeDefined();
    expect(screen.getByText('Ostatnie analizy')).toBeDefined();
    expect(analyzeMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: extracted().text, fileName: 'umowa.pdf', pages: 12 }),
    );
    // Focus moves to the results so keyboard users are not left on a removed element.
    expect(document.activeElement?.textContent).toBe('Wyniki analizy');
  });

  it('shows the error with a retry that re-runs analysis without re-reading the file', async () => {
    extractMock.mockResolvedValue(extracted());
    let finishRetry: (result: ReturnType<typeof sampleResult>) => void = () => undefined;
    analyzeMock
      .mockRejectedValueOnce(
        new AnalysisError('upstream', 'Usługa AI jest chwilowo niedostępna. Spróbuj ponownie.'),
      )
      .mockImplementationOnce(() => new Promise((resolve) => (finishRetry = resolve)));
    render(<App />);
    upload();

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Usługa AI jest chwilowo niedostępna. Spróbuj ponownie.',
    );
    expect(screen.getByRole('button', { name: 'Wybierz inny plik' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Spróbuj ponownie' }));
    // The retry button disappears; focus lands on the picker that stays mounted.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement?.textContent).toBe('Wybierz plik');

    finishRetry(sampleResult());
    expect(await screen.findByText(SUMMARY)).toBeDefined();
    expect(extractMock).toHaveBeenCalledTimes(1);
    expect(analyzeMock).toHaveBeenCalledTimes(2);
  });

  it('offers no retry for an error that would repeat', async () => {
    extractMock.mockResolvedValue(extracted());
    analyzeMock.mockRejectedValue(new AnalysisError('forbidden', 'Brak dostępu.'));
    render(<App />);
    upload();
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: 'Spróbuj ponownie' })).toBeNull();
  });

  it('warns about pages without a text layer', async () => {
    extractMock.mockResolvedValue(extracted([11]));
    analyzeMock.mockResolvedValue(sampleResult());
    render(<App />);
    upload();
    expect(
      await screen.findByText(
        'Strony bez warstwy tekstowej (np. skany) nie zostały przeanalizowane: 11',
      ),
    ).toBeDefined();
  });

  it('reports chunk progress, and cancel returns to the start without an error', async () => {
    extractMock.mockResolvedValue(extracted());
    let signal: AbortSignal | undefined;
    // Like the real analyzeDocument: rejects with "aborted" once the signal fires.
    analyzeMock.mockImplementation((options: AnalyzeOptions) => {
      signal = options.signal;
      options.onProgress?.(2, 4);
      return new Promise((_, reject) => {
        options.signal?.addEventListener('abort', () =>
          reject(new AnalysisError('aborted', 'Analiza została przerwana.')),
        );
      });
    });
    render(<App />);
    upload();

    expect(await screen.findAllByText('Analizuję część 2 z 3…')).not.toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Anuluj' }));
    expect(signal?.aborted).toBe(true);
    // Let the rejection propagate: the cancelled run must not surface as an error.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Analizuję część 2 z 3…')).toBeNull();
    expect(screen.getByRole('button', { name: 'Wybierz plik' }).getAttribute('aria-disabled')).toBe(
      null,
    );
  });

  it('ignores a result that arrives after cancel', async () => {
    extractMock.mockResolvedValue(extracted());
    let finish: (result: ReturnType<typeof sampleResult>) => void = () => undefined;
    analyzeMock.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    render(<App />);
    upload();

    // Extraction has its own "Anuluj" now; wait for the analysis one, or the
    // click could land on the extraction button just as it is replaced.
    await vi.waitFor(() => expect(analyzeMock).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Anuluj' }));
    finish(sampleResult());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(SUMMARY)).toBeNull();
    expect(screen.queryByRole('region', { name: 'Ostatnie analizy' })).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('cancels during extraction: stops pdf.js and returns to the picker', async () => {
    let signal: AbortSignal | undefined;
    // Like the real extractText: rejects once the signal fires.
    extractMock.mockImplementation((_file: File, abortSignal?: AbortSignal) => {
      signal = abortSignal;
      return new Promise((_, reject) => {
        abortSignal?.addEventListener('abort', () =>
          reject(new DOMException('przerwano', 'AbortError')),
        );
      });
    });
    render(<App />);
    upload();

    // The header check runs first; cancel once pdf.js is actually working.
    await vi.waitFor(() => expect(extractMock).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Anuluj' }));
    expect(signal?.aborted).toBe(true);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Anuluj' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Wybierz plik' }).getAttribute('aria-disabled')).toBe(
      null,
    );
    expect(document.activeElement?.textContent).toBe('Wybierz plik');
    expect(analyzeMock).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it('ignores an extraction that finishes after cancel', async () => {
    let finish: (value: ExtractedText) => void = () => undefined;
    extractMock.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    analyzeMock.mockResolvedValue(sampleResult());
    render(<App />);
    upload();

    await vi.waitFor(() => expect(extractMock).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Anuluj' }));
    finish(extracted());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(SUMMARY)).toBeNull();
    expect(screen.queryByRole('region', { name: 'Ostatnie analizy' })).toBeNull();
    expect(analyzeMock).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it('downloads exactly the validated result as <name>.insight.json', async () => {
    extractMock.mockResolvedValue(extracted());
    analyzeMock.mockResolvedValue(sampleResult());
    let blob: Blob | undefined;
    const createObjectURL = vi.fn((b: Blob) => {
      blob = b;
      return 'blob:test';
    });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    render(<App />);
    upload();

    fireEvent.click(await screen.findByRole('button', { name: 'Pobierz JSON' }));
    expect(anchorClick).toHaveBeenCalledTimes(1);
    expect((anchorClick.mock.contexts[0] as HTMLAnchorElement).download).toBe('umowa.insight.json');
    expect(blob).toBeDefined();
    expect(JSON.parse(String(await readBlob(blob as Blob, 'text')))).toEqual(sampleResult());
    anchorClick.mockRestore();
    vi.unstubAllGlobals();
  });

  it('opens, removes and clears saved history entries', () => {
    addToHistory({
      fileName: 'stara.pdf',
      result: sampleResult({ summary: 'Zapisane streszczenie.' }),
      emptyPages: [],
      truncated: false,
    });
    addToHistory({
      fileName: 'nowa.pdf',
      result: sampleResult(),
      emptyPages: [],
      truncated: false,
    });
    render(<App />);
    const history = within(screen.getByRole('region', { name: 'Ostatnie analizy' }));
    expect(history.getAllByRole('listitem')).toHaveLength(2);

    fireEvent.click(history.getByText(/stara\.pdf/));
    expect(screen.getByText('Zapisane streszczenie.')).toBeDefined();

    fireEvent.click(history.getByRole('button', { name: 'Usuń z historii: stara.pdf' }));
    expect(history.getAllByRole('listitem')).toHaveLength(1);
    // Focus moves to the row that took the removed one's place.
    expect(document.activeElement?.textContent).toContain('nowa.pdf');

    fireEvent.click(history.getByRole('button', { name: 'Wyczyść historię' }));
    expect(screen.queryByRole('region', { name: 'Ostatnie analizy' })).toBeNull();
    // A result is still shown, so focus goes to its heading.
    expect(document.activeElement?.textContent).toBe('Wyniki analizy');
    expect(localStorage.length).toBe(0);
  });

  it('moves focus to the picker when history is cleared from the start screen', () => {
    addToHistory({ fileName: 'a.pdf', result: sampleResult(), emptyPages: [], truncated: false });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Wyczyść historię' }));
    expect(document.activeElement?.textContent).toBe('Wybierz plik');
  });
});
