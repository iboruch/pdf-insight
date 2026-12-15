export type ErrorCode =
  | 'not_found'
  | 'method_not_allowed'
  | 'forbidden_origin'
  | 'payload_too_large'
  | 'invalid_request'
  | 'rate_limited'
  | 'upstream_error'
  | 'bad_model_output'
  | 'timeout';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export function jsonResponse(status: number, body: unknown, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}

export function errorResponse(err: HttpError, headers: HeadersInit = {}): Response {
  return jsonResponse(err.status, { error: { code: err.code, message: err.message } }, headers);
}
