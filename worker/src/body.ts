import { HttpError } from './http';

export const MAX_BODY_BYTES = 1024 * 1024;

const TOO_LARGE = 'Żądanie jest zbyt duże (limit 1 MB).';

// Content-Length can be absent (chunked) or lie, so the stream is capped too.
export async function readBodyCapped(request: Request, maxBytes = MAX_BODY_BYTES): Promise<string> {
  const declared = request.headers.get('Content-Length');
  if (declared !== null && Number(declared) > maxBytes) {
    throw new HttpError(413, 'payload_too_large', TOO_LARGE);
  }
  if (request.body === null) return '';

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new HttpError(413, 'payload_too_large', TOO_LARGE);
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}
