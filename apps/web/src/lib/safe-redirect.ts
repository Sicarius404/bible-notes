/**
 * Sanitise a post-login redirect target.
 *
 * Only same-origin absolute paths are allowed. Protocol-relative
 * (`//evil.com`) and absolute (`https://evil.com`) targets, backslash tricks
 * (`/\evil.com`) and control characters fall back to `fallback`.
 */
export function safeRedirectPath(
  raw: string | null | undefined,
  fallback = '/'
): string {
  if (!raw) return fallback
  if (!raw.startsWith('/')) return fallback
  if (raw.startsWith('//')) return fallback
  if (raw.includes('\\')) return fallback
  if (/[\u0000-\u001f\u007f]/.test(raw)) return fallback
  return raw
}
