/**
 * Returns a safe in-app path for post-login redirects. Rejects absolute URLs,
 * protocol-relative URLs ("//evil.test"), backslash tricks and anything that
 * does not start with a single "/", to prevent open redirects.
 */
export function safeNextPath(next: unknown, fallback = '/dashboard'): string {
  if (typeof next !== 'string' || next.length === 0 || next.length > 512) return fallback;
  if (!next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return fallback;
  if (/[\u0000-\u001f]/.test(next)) return fallback;
  try {
    const u = new URL(next, 'http://local.invalid');
    if (u.origin !== 'http://local.invalid') return fallback;
    return u.pathname + u.search + u.hash;
  } catch {
    return fallback;
  }
}

/** Route classification used by the middleware. */
export const PROTECTED_PREFIXES = ['/dashboard', '/settings', '/businesses', '/sourcing', '/calculator', '/watchlists', '/notifications', '/inventory', '/sales', '/reports', '/onboarding', '/reset-password'];
export const GUEST_ONLY_PATHS = ['/login', '/signup', '/forgot-password'];

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export function isGuestOnlyPath(pathname: string): boolean {
  return GUEST_ONLY_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
