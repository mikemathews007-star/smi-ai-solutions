import 'server-only';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import type { DbUser } from '@/lib/db';
import { createSupabaseServerClient } from '@/lib/supabase/server';

/**
 * The signed-in user, verified with the auth server (getUser validates the
 * access token server-side; the cookie alone is never trusted). Cached per request.
 */
export const getAuthUser = cache(async (): Promise<DbUser | null> => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user?.email || !data.user.email_confirmed_at) return null;
  return { id: data.user.id, email: data.user.email.toLowerCase() };
});

export async function requireAuthUser(): Promise<DbUser> {
  const user = await getAuthUser();
  if (!user) redirect('/login');
  return user;
}
