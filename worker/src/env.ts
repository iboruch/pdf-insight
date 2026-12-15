export interface Env {
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  GEMINI_FALLBACK_MODEL?: string;
  /** "false" turns off responseJsonSchema without a code change; anything else keeps it on. */
  GEMINI_USE_SCHEMA?: string;
  ALLOWED_ORIGINS?: string;
  RATE_LIMITER?: RateLimit;
  GLOBAL_RATE_LIMITER?: RateLimit;
}
