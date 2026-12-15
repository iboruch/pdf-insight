// Node's File implements Blob.arrayBuffer(); the jsdom one does not.
// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { MAX_FILE_SIZE, validateFile } from './validateFile';

const PDF_BYTES = '%PDF-1.7\n%test\n';

const makeFile = (content: BlobPart[], name: string, type = ''): File =>
  new File(content, name, { type });

describe('validateFile', () => {
  it('accepts a PDF with the right MIME type and header', async () => {
    const result = await validateFile(makeFile([PDF_BYTES], 'umowa.pdf', 'application/pdf'));
    expect(result).toEqual({ ok: true });
  });

  it('accepts a .pdf name when the browser reports no MIME type', async () => {
    const result = await validateFile(makeFile([PDF_BYTES], 'UMOWA.PDF'));
    expect(result.ok).toBe(true);
  });

  it('accepts application/pdf without a .pdf extension', async () => {
    const result = await validateFile(makeFile([PDF_BYTES], 'umowa', 'application/pdf'));
    expect(result.ok).toBe(true);
  });

  it('rejects an empty file', async () => {
    const result = await validateFile(makeFile([], 'pusty.pdf', 'application/pdf'));
    expect(result).toMatchObject({ ok: false, code: 'empty' });
  });

  it('rejects a file over 10 MB', async () => {
    const big = new Uint8Array(MAX_FILE_SIZE + 1);
    big.set(new TextEncoder().encode(PDF_BYTES));
    const result = await validateFile(makeFile([big], 'duzy.pdf', 'application/pdf'));
    expect(result).toMatchObject({ ok: false, code: 'too-large' });
    if (!result.ok) expect(result.message).toContain('10 MB');
  });

  it('accepts a file of exactly 10 MB', async () => {
    const exact = new Uint8Array(MAX_FILE_SIZE);
    exact.set(new TextEncoder().encode(PDF_BYTES));
    const result = await validateFile(makeFile([exact], 'limit.pdf', 'application/pdf'));
    expect(result.ok).toBe(true);
  });

  it('rejects a non-PDF type and extension', async () => {
    const result = await validateFile(makeFile(['hello'], 'notatka.txt', 'text/plain'));
    expect(result).toMatchObject({ ok: false, code: 'not-pdf' });
  });

  it('rejects a renamed file without the %PDF- header', async () => {
    const result = await validateFile(makeFile(['<html></html>'], 'fake.pdf', 'application/pdf'));
    expect(result).toMatchObject({ ok: false, code: 'not-pdf' });
  });
});
