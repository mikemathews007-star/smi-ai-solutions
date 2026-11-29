import type { ReactNode } from 'react';
import { AppShell } from '@/components/app/app-shell';
import { requireOnboarded } from '@/lib/context';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const ctx = await requireOnboarded();
  return <AppShell ctx={ctx}>{children}</AppShell>;
}
