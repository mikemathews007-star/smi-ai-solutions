import type { ReactNode } from 'react';
import { AppShell } from '@/components/app/app-shell';
import { requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const ctx = await requireOnboarded();
  const unread = await withUser(ctx.user, (sql) =>
    sql.one<{ n: number }>('select count(*)::int as n from notifications where read_at is null'),
  );
  return <AppShell ctx={ctx} unread={unread?.n ?? 0}>{children}</AppShell>;
}
