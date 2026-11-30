'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getAppContext } from '@/lib/context';
import { withUser } from '@/lib/db';

// RLS limits both statements to the signed-in user's own notifications.
export async function markRead(form: FormData): Promise<void> {
  const ctx = await getAppContext();
  const id = String(form.get('id') ?? '');
  const all = form.get('all') === '1';
  if ((all || /^[0-9a-f-]{36}$/.test(id))) {
    await withUser(ctx.user, (sql) =>
      all
        ? sql.exec('update notifications set read_at = now() where read_at is null and user_id = $1', [ctx.user.id])
        : sql.exec('update notifications set read_at = now() where id = $1 and read_at is null', [id]),
    );
  }
  revalidatePath('/', 'layout');
  redirect('/notifications');
}
