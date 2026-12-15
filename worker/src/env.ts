export interface Env {
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  ALLOWED_ORIGINS?: string;
  RATE_LIMITER?: RateLimit;
  GLOBAL_RATE_LIMITER?: RateLimit;
}
