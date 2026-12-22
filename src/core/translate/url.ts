/** Normalize and validate OpenAI-compatible endpoint URLs. */

function withScheme(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

function pathHasVersion(path: string): boolean {
  // /v1, /v2, /v1beta ... but not /v1beta2/foo? keep it simple: a whole segment
  return /(^|\/)v\d+[a-z0-9]*(\/|$)/i.test(path);
}

export function isValidHttpUrl(input: string): boolean {
  const candidate = withScheme(input);
  if (!candidate) return false;
  try {
    const u = new URL(candidate);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname !== '';
  } catch {
    return false;
  }
}

/**
 * Turn a user-entered base URL into a chat/completions endpoint.
 * - already ends with /chat/completions → unchanged
 * - path contains a version segment (/v1, /v1beta, /api/v1, …) → append /chat/completions
 * - otherwise → append /v1/chat/completions
 */
export function normalizeChatCompletionsUrl(baseUrl: string): string {
  const clean = trimTrailingSlashes(withScheme(baseUrl));
  if (!clean) return '';
  if (/\/chat\/completions$/i.test(clean)) return clean;
  try {
    const u = new URL(clean);
    const path = trimTrailingSlashes(u.pathname || '/') || '/';
    if (pathHasVersion(path)) return `${clean}/chat/completions`;
    return `${clean}/v1/chat/completions`;
  } catch {
    return `${clean}/v1/chat/completions`;
  }
}

/** Same rules as chat completions, targeting /audio/transcriptions. */
export function normalizeTranscriptionsUrl(baseUrl: string): string {
  const clean = trimTrailingSlashes(withScheme(baseUrl));
  if (!clean) return '';
  if (/\/audio\/transcriptions$/i.test(clean)) return clean;
  try {
    const u = new URL(clean);
    const path = trimTrailingSlashes(u.pathname || '/') || '/';
    if (pathHasVersion(path)) return `${clean}/audio/transcriptions`;
    return `${clean}/v1/audio/transcriptions`;
  } catch {
    return `${clean}/v1/audio/transcriptions`;
  }
}

/**
 * Chrome host-permission match pattern for an API base URL.
 * Match patterns cannot contain ports; "http://localhost/*" covers all ports.
 */
export function apiOriginPattern(baseUrl: string): string | null {
  const candidate = withScheme(baseUrl);
  if (!candidate) return null;
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (!u.hostname) return null;
    return `${u.protocol}//${u.hostname}/*`;
  } catch {
    return null;
  }
}

/** host + path only (no query/hash/credentials) for safe error messages. */
export function describeEndpoint(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`;
  } catch {
    return url.trim().slice(0, 120);
  }
}
