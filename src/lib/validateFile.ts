export const MAX_FILE_SIZE = 10 * 1024 * 1024;

export type FileValidationErrorCode = 'empty' | 'too-large' | 'not-pdf';

export type FileValidationResult =
  { ok: true } | { ok: false; code: FileValidationErrorCode; message: string };

// Every PDF starts with this header; the MIME type and extension alone are
// set by the user's OS and are trivial to fake or get wrong.
const PDF_MAGIC = '%PDF-';

const fail = (code: FileValidationErrorCode, message: string): FileValidationResult => ({
  ok: false,
  code,
  message,
});

const looksLikePdfByMetadata = (file: File): boolean =>
  file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

const readHeader = async (file: File): Promise<string> => {
  const bytes = new Uint8Array(await file.slice(0, PDF_MAGIC.length).arrayBuffer());
  return String.fromCharCode(...bytes);
};

export async function validateFile(file: File): Promise<FileValidationResult> {
  if (file.size === 0) {
    return fail('empty', 'Plik jest pusty. Wybierz inny plik PDF.');
  }
  if (file.size > MAX_FILE_SIZE) {
    return fail('too-large', 'Plik jest za duży. Maksymalny rozmiar to 10 MB.');
  }
  if (!looksLikePdfByMetadata(file)) {
    return fail('not-pdf', 'Obsługiwane są tylko pliki PDF.');
  }
  if ((await readHeader(file)) !== PDF_MAGIC) {
    return fail('not-pdf', 'Ten plik nie jest prawidłowym dokumentem PDF.');
  }
  return { ok: true };
}
