// Long documents are analyzed chunk by chunk and merged (brief F-08).
// The Worker accepts up to 300 000 chars per call; 120 000 keeps each model call
// fast and leaves headroom under its 1 MB body cap even for multi-byte text.
export const MAX_CHUNK_CHARS = 120_000;
// Every chunk is a sequential model call (plus one merge); 8 keeps the total
// under the Worker's 10 requests/min rate limit.
export const MAX_CHUNKS = 8;

export interface ChunkOptions {
  maxChunkChars?: number;
  maxChunks?: number;
}

export interface ChunkResult {
  chunks: string[];
  /** True when the text did not fit into maxChunks chunks and its tail was dropped. */
  truncated: boolean;
}

// Preferred cut points, strongest first: page break (form feed), paragraph, line, sentence, word.
const BOUNDARIES = ['\f', '\n\n', '\n', '. ', ' '] as const;

// A boundary in the first half of the window would produce a needlessly small chunk.
const MIN_FILL = 0.5;

/** Index (exclusive) where the next chunk should end, at most `max` chars into `text`. */
export function findCut(text: string, max: number): number {
  if (text.length <= max) return text.length;
  const window = text.slice(0, max);
  for (const boundary of BOUNDARIES) {
    const at = window.lastIndexOf(boundary);
    if (at >= max * MIN_FILL) return at + boundary.length;
  }
  return max; // one enormous "word": hard cut
}

/** Splits text into chunks at page or paragraph boundaries. Pure. */
export function chunkText(text: string, options: ChunkOptions = {}): ChunkResult {
  const max = Math.max(1, options.maxChunkChars ?? MAX_CHUNK_CHARS);
  const maxChunks = Math.max(1, options.maxChunks ?? MAX_CHUNKS);
  const chunks: string[] = [];
  let rest = text.trim();

  while (rest.length > 0 && chunks.length < maxChunks) {
    const cut = findCut(rest, max);
    const chunk = rest.slice(0, cut).trim();
    if (chunk !== '') chunks.push(chunk);
    rest = rest.slice(cut).trimStart();
  }

  return { chunks, truncated: rest.length > 0 };
}
