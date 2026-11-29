import 'server-only';

/** Cookie options for the active-business preference (not a secret; validated on every read). */
export function activeBusinessCookie() {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
  };
}
