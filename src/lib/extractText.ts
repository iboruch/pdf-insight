// The legacy build is transpiled and polyfilled; the modern build relies on
// very recent APIs (e.g. Map.prototype.getOrInsertComputed) that many
// visitors' browsers, notably older Safari, do not have yet.
// `?url` makes Vite emit the worker as a hashed asset under the configured
// base, so the path is correct on GitHub Pages (/pdf-insight/assets/...).
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { extractTextWith, type ExtractedText } from './pdfText';

export { PdfExtractError, type ExtractedText, type ExtractErrorCode } from './pdfText';

// pdf.js is ~1 MB, so it is loaded on first use instead of with the page.
const loadPdfjs = async () => {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  return pdfjs;
};

/** Rejects with an AbortError once `signal` fires; pdf.js work is stopped too. */
export async function extractText(file: File, signal?: AbortSignal): Promise<ExtractedText> {
  const [pdfjs, buffer] = await Promise.all([loadPdfjs(), file.arrayBuffer()]);
  return extractTextWith(pdfjs.getDocument, new Uint8Array(buffer), signal);
}
