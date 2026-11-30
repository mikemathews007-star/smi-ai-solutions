import { createServerClient } from '@supabase/ssr';
import { type NextRequest, NextResponse } from 'next/server';
import { isGuestOnlyPath, isProtectedPath } from '@/lib/redirects';

// Runs on every page request:
//  1. refreshes the Supabase session cookie (rotating refresh tokens),
//  2. redirects signed-out users away from protected pages and signed-in users
//     away from login/signup,
//  3. sets a per-request nonce-based Content-Security-Policy.
export const config = {
  runtime: 'nodejs',
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|manifest.webmanifest).*)'],
};

function contentSecurityPolicy(nonce: string): string {
  const dev = process.env.NODE_ENV !== 'production';
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${dev ? ' ws:' : ''}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    // Stripe-hosted Checkout and Customer Portal are reached by redirect after a form post (QA-03).
    "form-action 'self' https://checkout.stripe.com https://billing.stripe.com",
    "object-src 'none'",
    ...(dev ? [] : ['upgrade-insecure-requests']),
  ].join('; ');
}

export async function middleware(request: NextRequest) {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64');
  const csp = contentSecurityPolicy(nonce);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('content-security-policy', csp);

  let response = NextResponse.next({ request: { headers: requestHeaders } });

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  let signedIn = false;
  if (url && key) {
    const supabase = createServerClient(url, key, {
    // QA-04: the browser never uses Supabase directly, so session cookies are HttpOnly (+ Secure in production).
    cookieOptions: { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/' },
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (toSet) => {
          for (const { name, value } of toSet) request.cookies.set(name, value);
          response = NextResponse.next({ request: { headers: requestHeaders } });
          for (const { name, value, options } of toSet) response.cookies.set(name, value, options);
        },
      },
    });
    // getUser() validates the session with the auth server (not just the cookie).
    const { data } = await supabase.auth.getUser();
    signedIn = Boolean(data.user);
  }

  const { pathname, search } = request.nextUrl;
  let redirectTo: URL | null = null;
  if (!signedIn && isProtectedPath(pathname)) {
    redirectTo = new URL(pathname === '/reset-password' ? '/forgot-password?expired=1' : '/login', request.url);
    if (pathname !== '/reset-password') redirectTo.searchParams.set('next', pathname + search);
  } else if (signedIn && isGuestOnlyPath(pathname)) {
    redirectTo = new URL('/dashboard', request.url);
  }

  if (redirectTo) {
    const redirect = NextResponse.redirect(redirectTo);
    for (const c of response.cookies.getAll()) redirect.cookies.set(c);
    redirect.headers.set('content-security-policy', csp);
    return redirect;
  }

  response.headers.set('content-security-policy', csp);
  return response;
}
