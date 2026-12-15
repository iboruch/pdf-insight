import type { PDFDocumentProxy, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { TextItem, TextMarkedContent } from 'pdfjs-dist/types/src/display/api';

// Environment-independent half of the extraction: the browser wrapper
// (extractText.ts) and the Node fixture test inject their own pdf.js build.

export type ExtractedText = {
  /** All pages joined, each preceded by a "[Strona N]" marker line. */
  text: string;
  pages: number;
  perPageText: string[];
  /** 1-based numbers of pages with no text layer (e.g. a scanned annex). */
  emptyPages: number[];
};

export type ExtractErrorCode = 'no-text-layer' | 'password' | 'corrupt' | 'unknown';

const MESSAGES: Record<ExtractErrorCode, string> = {
  'no-text-layer': 'Ten PDF nie zawiera warstwy tekstowej (np. skan). OCR nie jest obsługiwany.',
  password: 'Ten PDF jest zabezpieczony hasłem. Usuń hasło i spróbuj ponownie.',
  corrupt: 'Nie udało się odczytać pliku PDF. Plik może być uszkodzony.',
  unknown: 'Wystąpił nieoczekiwany błąd podczas odczytu PDF. Spróbuj ponownie.',
};

export class PdfExtractError extends Error {
  readonly code: ExtractErrorCode;

  constructor(code: ExtractErrorCode, options?: { cause?: unknown }) {
    super(MESSAGES[code], options);
    this.name = 'PdfExtractError';
    this.code = code;
  }
}

// Below this many non-whitespace characters the "text" is at best stray page
// numbers or scanner metadata, which is not enough to analyse.
export const MIN_TEXT_CHARS = 20;

type GetDocument = typeof getDocument;

/**
 * Joins pages with "[Strona N]" markers. A page without text gets an explicit
 * placeholder instead of an empty section, so the model sees that content is
 * missing there and does not fill the gap by guessing.
 */
export function joinPages(perPageText: string[]): string {
  return perPageText
    .map((pageText, i) =>
      pageText === ''
        ? `[Strona ${i + 1}: brak warstwy tekstowej — treść niedostępna]`
        : `[Strona ${i + 1}]\n${pageText}`,
    )
    .join('\n\n');
}

export const findEmptyPages = (perPageText: string[]): number[] =>
  perPageText.flatMap((pageText, i) => (pageText === '' ? [i + 1] : []));

const isTextItem = (item: TextItem | TextMarkedContent): item is TextItem => 'str' in item;

const pageToText = (items: Array<TextItem | TextMarkedContent>): string => {
  let out = '';
  for (const item of items) {
    if (!isTextItem(item)) continue;
    out += item.str;
    // hasEOL marks where pdf.js saw the line end; without it every page
    // collapses into one long line and lists/tables become unreadable.
    if (item.hasEOL) out += '\n';
  }
  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
};

// pdf.js rejects with its own exception classes; matching on `name` avoids
// importing the runtime classes from a specific build.
const toExtractError = (error: unknown): PdfExtractError => {
  const name = error instanceof Error ? error.name : '';
  if (name === 'PasswordException') return new PdfExtractError('password', { cause: error });
  if (name === 'InvalidPDFException' || name === 'FormatError') {
    return new PdfExtractError('corrupt', { cause: error });
  }
  return new PdfExtractError('unknown', { cause: error });
};

/** What a cancelled extraction rejects with; callers ignore it like any stale run. */
const abortError = () => new DOMException('Odczyt PDF został przerwany.', 'AbortError');

export async function extractTextWith(
  getDocumentFn: GetDocument,
  data: Uint8Array,
  signal?: AbortSignal,
): Promise<ExtractedText> {
  if (signal?.aborted) throw abortError();
  const loadingTask = getDocumentFn({ data });
  // Destroying the task stops the pdf.js worker mid-document; the pending
  // load or page read then rejects and is reported as the abort below.
  const onAbort = () => void loadingTask.destroy();
  signal?.addEventListener('abort', onAbort, { once: true });

  let pdf: PDFDocumentProxy;
  try {
    pdf = await loadingTask.promise;
  } catch (error) {
    signal?.removeEventListener('abort', onAbort);
    await loadingTask.destroy();
    throw signal?.aborted ? abortError() : toExtractError(error);
  }

  try {
    const perPageText: string[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      if (signal?.aborted) throw abortError();
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      perPageText.push(pageToText(content.items));
      page.cleanup();
    }

    const meaningfulChars = perPageText.join('').replace(/\s/g, '').length;
    if (meaningfulChars < MIN_TEXT_CHARS) {
      throw new PdfExtractError('no-text-layer');
    }

    return {
      text: joinPages(perPageText),
      pages: pdf.numPages,
      perPageText,
      emptyPages: findEmptyPages(perPageText),
    };
  } catch (error) {
    if (signal?.aborted) throw abortError();
    throw error instanceof PdfExtractError ? error : toExtractError(error);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await loadingTask.destroy();
  }
}
