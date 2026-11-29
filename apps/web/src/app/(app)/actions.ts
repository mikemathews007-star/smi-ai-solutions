'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { activeBusinessCookie } from '@/lib/cookies';
import { ACTIVE_BUSINESS_COOKIE, getAppContext } from '@/lib/context';

/** Switches the active business — only to one the user is an active member of. */
export async function switchBusiness(form: FormData): Promise<void> {
  const ctx = await getAppContext();
  const id = String(form.get('businessId') ?? '');
  if (ctx.memberships.some((m) => m.businessId === id)) {
    (await cookies()).set(ACTIVE_BUSINESS_COOKIE, id, activeBusinessCookie());
  }
  redirect('/dashboard');
}
