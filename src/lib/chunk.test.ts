import { describe, expect, it } from 'vitest';
import { MAX_CHUNKS, MAX_CHUNK_CHARS, chunkText, findCut } from './chunk';
import { joinPages } from './pdfText';

describe('chunkText', () => {
  it('returns one chunk when the text fits', () => {
    expect(chunkText('  Krótki dokument.  ')).toEqual({
      chunks: ['Krótki dokument.'],
      truncated: false,
    });
    const exact = 'a'.repeat(MAX_CHUNK_CHARS);
    expect(chunkText(exact)).toEqual({ chunks: [exact], truncated: false });
  });

  it('returns no chunks for blank text', () => {
    expect(chunkText(' \n\f ')).toEqual({ chunks: [], truncated: false });
  });

  it('prefers page breaks over paragraph breaks', () => {
    const text = joinPages(['Akapit 1.\n\nAkapit 2.', 'Akapit 3.']);
    const { chunks } = chunkText(text, { maxChunkChars: 40 });
    expect(chunks).toEqual(['[Strona 1]\nAkapit 1.\n\nAkapit 2.', '[Strona 2]\nAkapit 3.']);
  });

  it('starts every chunk at a page marker of the extracted text', () => {
    // Each page has a paragraph break later than the next page's marker could
    // be, so only the page-marker preference explains the cuts.
    const pages = Array.from(
      { length: 6 },
      (_, i) => `${String(i).repeat(40)}\n\n${String(i).repeat(40)}`,
    );
    const text = joinPages(pages);
    const { chunks, truncated } = chunkText(text, { maxChunkChars: 150, maxChunks: 100 });
    expect(truncated).toBe(false);
    expect(chunks).toHaveLength(pages.length);
    chunks.forEach((chunk, i) => expect(chunk.startsWith(`[Strona ${i + 1}]\n`)).toBe(true));
    expect(chunks.join('\n\n')).toBe(text);
  });

  it('splits at paragraph boundaries when there are no page breaks', () => {
    const p = 'x'.repeat(40);
    const { chunks, truncated } = chunkText(`${p}\n\n${p}\n\n${p}`, { maxChunkChars: 100 });
    expect(chunks).toEqual([`${p}\n\n${p}`, p]);
    expect(truncated).toBe(false);
  });

  it('never exceeds the chunk size and loses no content', () => {
    const words = Array.from({ length: 5000 }, (_, i) => `słowo${i}`);
    const text = words.join(' ');
    const { chunks, truncated } = chunkText(text, { maxChunkChars: 1000, maxChunks: 100 });
    expect(truncated).toBe(false);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(1000);
    expect(chunks.join(' ')).toBe(text);
  });

  it('hard-cuts a text without any boundary', () => {
    const { chunks } = chunkText('a'.repeat(250), { maxChunkChars: 100 });
    expect(chunks.map((c) => c.length)).toEqual([100, 100, 50]);
  });

  it('caps the number of chunks and reports truncation', () => {
    const page = 'p'.repeat(80);
    const text = joinPages(Array.from({ length: 12 }, () => page));
    const { chunks, truncated } = chunkText(text, { maxChunkChars: 100, maxChunks: 3 });
    expect(chunks).toEqual([1, 2, 3].map((n) => `[Strona ${n}]\n${page}`));
    expect(truncated).toBe(true);
  });

  it('uses the production limits by default', () => {
    const page = 'a'.repeat(MAX_CHUNK_CHARS - 20);
    const text = joinPages(Array.from({ length: MAX_CHUNKS + 1 }, () => page));
    const { chunks, truncated } = chunkText(text);
    expect(chunks).toHaveLength(MAX_CHUNKS);
    expect(truncated).toBe(true);
  });
});

describe('findCut', () => {
  it('ignores boundaries that would leave a tiny chunk', () => {
    // The only page marker sits at 13% of the window, so the sentence boundary wins.
    const text = joinPages(['ab', `${'c'.repeat(60)}. ${'d'.repeat(60)}`]);
    expect(findCut(text, 100)).toBe(text.indexOf('. ') + 2);
  });
});
