import 'server-only';
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { getEnv } from '@/lib/env';

/**
 * Supabase client bound to the request's auth cookies. Used only on the server
 * (server components, server actions, route handlers); the browser never talks
 * to the auth server directly and receives no Supabase keys.
 */
export async function createSupabaseServerClient() {
  const cookieStore = await cookies();
  const env = getEnv();
  return createServerClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    // QA-04: the browser never uses Supabase directly, so session cookies are HttpOnly (+ Secure in production).
    cookieOptions: { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/' },
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (toSet) => {
        try {
          for (const { name, value, options } of toSet) cookieStore.set(name, value, options);
        } catch {
          // Called from a server component, where cookies are read-only. The
          // middleware refreshes the session cookie on every request instead.
        }
      },
    },
  });
}
