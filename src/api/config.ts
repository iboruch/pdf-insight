// The Worker URL is injected at build time (repo variable in CI, .env locally).
// Trailing slashes are stripped so callers can always append "/path".
export const API_URL: string = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');

export const isApiConfigured = (): boolean => API_URL.length > 0;
