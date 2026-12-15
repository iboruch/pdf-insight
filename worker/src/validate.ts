import { z } from 'zod';
import { HttpError } from './http';

export const MAX_TEXT_CHARS = 300_000;
export const MAX_PARTIALS_CHARS = 200_000;

const base = {
  fileName: z.string().trim().min(1).max(255),
  pages: z.number().int().min(1).max(2000),
};

const analyzeSchema = z.strictObject({
  mode: z.literal('analyze'),
  ...base,
  // Whitespace-only text (e.g. a scan without a text layer) would only burn model quota.
  text: z
    .string()
    .max(MAX_TEXT_CHARS)
    .refine((t) => t.trim().length > 0),
});

const mergeSchema = z.strictObject({
  mode: z.literal('merge'),
  ...base,
  partials: z
    .array(z.record(z.string(), z.unknown()))
    .min(2)
    .max(20)
    .refine((p) => JSON.stringify(p).length <= MAX_PARTIALS_CHARS),
});

const requestSchema = z.discriminatedUnion('mode', [analyzeSchema, mergeSchema]);

export type AnalyzeRequest = z.infer<typeof analyzeSchema>;
export type MergeRequest = z.infer<typeof mergeSchema>;
export type ApiRequest = z.infer<typeof requestSchema>;

export function parseApiRequest(raw: string): ApiRequest {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new HttpError(
      400,
      'invalid_request',
      'Nieprawidłowe żądanie: treść nie jest poprawnym JSON.',
    );
  }
  const parsed = requestSchema.safeParse(data);
  if (!parsed.success) {
    throw new HttpError(
      400,
      'invalid_request',
      'Nieprawidłowe żądanie: brakujące lub błędne pola.',
    );
  }
  return parsed.data;
}
