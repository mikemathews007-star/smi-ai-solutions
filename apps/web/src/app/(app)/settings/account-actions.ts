'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ACTIVE_BUSINESS_COOKIE, getAppContext } from '@/lib/context';
import { classifyDbError, dbErrorKey, withUser } from '@/lib/db';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import type { FormState } from '@/lib/validation';

/** Deletes (anonymises) the signed-in account — see migration 0017. */
export async function deleteAccount(_prev: FormState, form: FormData): Promise<FormState> {
  const ctx = await getAppContext();
  const email = String(form.get('confirmEmail') ?? '').trim();
  const values = { confirmEmail: email };
  if (form.get('understand') !== 'on') return { status: 'error', fieldErrors: { understand: ['account.errors.understand'] }, values };
  try {
    await withUser(ctx.user, (sql) => sql.query('select public.delete_my_account($1)', [email]));
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code === 'PLN22') return { status: 'error', fieldErrors: { confirmEmail: ['account.errors.email'] }, values };
    if (code === 'PLN20') return { status: 'error', message: 'account.errors.transfer', values };
    if (code === 'PLN21') return { status: 'error', message: 'account.errors.cancel', values };
    const kind = classifyDbError(err);
    if (kind === 'unknown') console.error('delete account failed', err);
    return { status: 'error', message: dbErrorKey(kind), values };
  }
  // The login no longer exists; clear the session cookies regardless of the auth server's answer.
  try {
    await (await createSupabaseServerClient()).auth.signOut({ scope: 'local' });
  } catch {
    /* already gone */
  }
  const jar = await cookies();
  jar.delete(ACTIVE_BUSINESS_COOKIE);
  for (const c of jar.getAll()) if (c.name.startsWith('sb-')) jar.delete(c.name);
  redirect('/login?notice=account-deleted');
}
