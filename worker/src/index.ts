import { readBodyCapped } from './body';
import { corsHeaders, parseAllowedOrigins } from './cors';
import type { Env } from './env';
import { DEFAULT_MODEL, generateJson } from './gemini';
import { HttpError, errorResponse, jsonResponse } from './http';
import {
  ANALYZE_SYSTEM_INSTRUCTION,
  MERGE_SYSTEM_INSTRUCTION,
  buildAnalyzePrompt,
  buildMergePrompt,
} from './prompt';
import { parseApiRequest } from './validate';

interface Analysis {
  result: Record<string, unknown>;
  model: string;
  schema: boolean;
}

async function analyze(request: Request, env: Env): Promise<Analysis> {
  // Missing bindings fail open on purpose: the limiter is quota protection, not access control
  // (CORS + the key staying server-side are), and wrangler always provisions both bindings from
  // wrangler.toml, so they are only absent in unit tests or a hand-edited config.
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (env.RATE_LIMITER && !(await env.RATE_LIMITER.limit({ key: ip })).success) {
    throw new HttpError(
      429,
      'rate_limited',
      'Zbyt wiele zapytań. Odczekaj minutę i spróbuj ponownie.',
    );
  }
  // A global cap too, because rotating IPs (e.g. within an IPv6 /64) gets around the per-IP limit.
  if (
    env.GLOBAL_RATE_LIMITER &&
    !(await env.GLOBAL_RATE_LIMITER.limit({ key: 'global' })).success
  ) {
    throw new HttpError(
      429,
      'rate_limited',
      'Usługa jest chwilowo przeciążona. Spróbuj ponownie za minutę.',
    );
  }

  const contentType = request.headers.get('Content-Type') ?? '';
  if (!contentType.toLowerCase().startsWith('application/json')) {
    throw new HttpError(
      400,
      'invalid_request',
      'Nieprawidłowe żądanie: wymagany Content-Type application/json.',
    );
  }

  const input = parseApiRequest(await readBodyCapped(request));

  if (!env.GEMINI_API_KEY) {
    throw new HttpError(502, 'upstream_error', 'Usługa AI nie jest skonfigurowana.');
  }

  const nonce = crypto.randomUUID();
  const {
    json: result,
    model,
    schema,
  } = await generateJson({
    apiKey: env.GEMINI_API_KEY,
    model: env.GEMINI_MODEL || DEFAULT_MODEL,
    fallbackModel: env.GEMINI_FALLBACK_MODEL,
    useSchema: env.GEMINI_USE_SCHEMA?.trim().toLowerCase() !== 'false',
    systemInstruction:
      input.mode === 'analyze' ? ANALYZE_SYSTEM_INSTRUCTION : MERGE_SYSTEM_INSTRUCTION,
    prompt:
      input.mode === 'analyze' ? buildAnalyzePrompt(input, nonce) : buildMergePrompt(input, nonce),
  });

  // fileName and pages are facts the caller knows exactly; do not trust the model to copy them.
  const doc = result['document'];
  if (typeof doc === 'object' && doc !== null && !Array.isArray(doc)) {
    result['document'] = { ...doc, fileName: input.fileName, pages: input.pages };
  }
  return { result, model, schema };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    const origin = request.headers.get('Origin');
    const allowed = origin !== null && parseAllowedOrigins(env.ALLOWED_ORIGINS).has(origin);
    const forbidden = () =>
      errorResponse(new HttpError(403, 'forbidden_origin', 'Brak dostępu z tej domeny.'));

    // A foreign page gets nothing it could read, whatever the path.
    if (origin !== null && !allowed) return forbidden();
    // Errors for the app's own origin carry CORS headers too; without them the
    // browser hides the JSON body and the app only sees an opaque network error.
    const cors = allowed ? corsHeaders(origin) : {};

    if (pathname !== '/analyze') {
      return errorResponse(new HttpError(404, 'not_found', 'Nie znaleziono.'), cors);
    }
    // No Origin at all (curl, server-to-server) is not a browser the app runs in.
    if (!allowed) return forbidden();

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'POST') {
      return errorResponse(new HttpError(405, 'method_not_allowed', 'Metoda niedozwolona.'), {
        ...cors,
        Allow: 'POST, OPTIONS',
      });
    }

    try {
      const { result, model, schema } = await analyze(request, env);
      // Diagnostic only (visible in devtools/curl, not exposed to page JS): which model answered,
      // and whether the response schema was in force, so a live fallback is observable.
      return jsonResponse(
        200,
        { result },
        { ...cors, 'X-Gemini-Model': model, 'X-Gemini-Schema': schema ? 'on' : 'off' },
      );
    } catch (err) {
      const httpErr =
        err instanceof HttpError
          ? err
          : new HttpError(502, 'upstream_error', 'Wystąpił nieoczekiwany błąd. Spróbuj ponownie.');
      return errorResponse(httpErr, cors);
    }
  },
} satisfies ExportedHandler<Env>;
