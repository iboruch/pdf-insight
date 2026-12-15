// @vitest-environment node
/// <reference types="node" />
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PdfExtractError, extractTextWith, joinPages } from './pdfText';

// The real 12-page test contract is not committed (it is the recruiter's
// file), so this suite only runs where it has been dropped into fixtures/.
const FIXTURE = fileURLToPath(
  new URL('../../fixtures/Test_PDF_Insight_umowa_14-2026.pdf', import.meta.url),
);

// Minimal one-page PDF. pdf.js rebuilds the xref table when offsets are wrong,
// so it does not need to be byte-exact.
const makePdf = (pageStream: string): Uint8Array =>
  new TextEncoder().encode(
    [
      '%PDF-1.4',
      '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
      '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
      '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842]',
      '  /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >> endobj',
      `4 0 obj << /Length ${pageStream.length} >> stream`,
      pageStream,
      'endstream endobj',
      '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
      'trailer << /Root 1 0 R >>',
      '%%EOF',
    ].join('\n'),
  );

const expectExtractError = async (promise: Promise<unknown>, code: string) => {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(PdfExtractError);
  expect((error as PdfExtractError).code).toBe(code);
};

describe('joinPages', () => {
  it('marks pages without text with a placeholder instead of leaving them blank', () => {
    expect(joinPages(['Umowa', '', 'Aneks'])).toBe(
      '[Strona 1]\nUmowa\n\n[Strona 2: brak warstwy tekstowej — treść niedostępna]\n\n[Strona 3]\nAneks',
    );
  });
});

describe('extractTextWith', () => {
  it('keeps line breaks and marks the page', async () => {
    const stream =
      'BT /F1 12 Tf 72 760 Td (Umowa ramowa nr 14/2026) Tj 0 -20 Td (Strony umowy ustalaja warunki) Tj ET';
    const result = await extractTextWith(getDocument, makePdf(stream));
    expect(result.pages).toBe(1);
    expect(result.perPageText[0]).toBe('Umowa ramowa nr 14/2026\nStrony umowy ustalaja warunki');
    expect(result.text.startsWith('[Strona 1]\nUmowa ramowa')).toBe(true);
    expect(result.emptyPages).toEqual([]);
  });

  it('reports a page without text as having no text layer', async () => {
    await expectExtractError(extractTextWith(getDocument, makePdf('')), 'no-text-layer');
  });

  it('reports garbage bytes as a corrupt PDF', async () => {
    const garbage = new TextEncoder().encode('%PDF-1.4\nto nie jest pdf');
    await expectExtractError(extractTextWith(getDocument, garbage), 'corrupt');
  });

  it('maps a pdf.js PasswordException to the password error', async () => {
    const passwordError = Object.assign(new Error('No password given'), {
      name: 'PasswordException',
    });
    const fakeGetDocument = (() => ({
      promise: Promise.reject(passwordError),
      destroy: async () => undefined,
    })) as unknown as typeof getDocument;
    await expectExtractError(extractTextWith(fakeGetDocument, new Uint8Array()), 'password');
  });

  it('destroys the pdf.js loading task when the signal aborts', async () => {
    const destroy = vi.fn(async () => undefined);
    let failLoad: (reason: unknown) => void = () => undefined;
    const fakeGetDocument = (() => ({
      promise: new Promise((_, reject) => (failLoad = reject)),
      destroy: async () => {
        await destroy();
        // Like pdf.js: destroying a task that is still loading rejects its promise.
        failLoad(Object.assign(new Error('Loading aborted'), { name: 'AbortException' }));
      },
    })) as unknown as typeof getDocument;
    const controller = new AbortController();
    const extraction = extractTextWith(fakeGetDocument, new Uint8Array(), controller.signal);
    controller.abort();
    const error: unknown = await extraction.catch((e: unknown) => e);
    expect(destroy).toHaveBeenCalled();
    expect((error as DOMException).name).toBe('AbortError');
  });

  it('does not start pdf.js for an already aborted signal', async () => {
    const fakeGetDocument = vi.fn();
    const error: unknown = await extractTextWith(
      fakeGetDocument as unknown as typeof getDocument,
      new Uint8Array(),
      AbortSignal.abort(),
    ).catch((e: unknown) => e);
    expect((error as DOMException).name).toBe('AbortError');
    expect(fakeGetDocument).not.toHaveBeenCalled();
  });

  it.skipIf(!existsSync(FIXTURE))('extracts the 12-page test contract', async () => {
    const result = await extractTextWith(getDocument, new Uint8Array(readFileSync(FIXTURE)));
    expect(result.pages).toBe(12);
    expect(result.perPageText).toHaveLength(12);
    // Page 11 is an image-only (scanned) annex: the document still has a text
    // layer overall, but that page must come back empty rather than fail.
    expect(result.emptyPages).toEqual([11]);
    expect(result.text).toContain('[Strona 11: brak warstwy tekstowej — treść niedostępna]');
    expect(result.text).toContain('Nordwave');
    expect(result.text).toContain('Kwadrat');
  });
});
