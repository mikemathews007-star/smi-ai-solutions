import type { Metadata } from 'next';
import Link from 'next/link';
import { AuthCard } from '@/components/auth/auth-card';
import { EmailForm } from '@/components/auth/forms';
import { Alert } from '@/components/ui/alert';
import { requestLocale } from '@/lib/request-locale';
import { getMessages } from '@/lib/i18n';
import { requestPasswordReset } from '../actions';

export const metadata: Metadata = { title: 'Reset password' };

export default async function ForgotPasswordPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { expired } = await searchParams;
  const m = getMessages(await requestLocale());
  return (
    <AuthCard title={m.auth.forgotTitle} subtitle={m.auth.forgotSubtitle} footer={<Link href="/login">{m.common.back}</Link>}>
      {expired ? <Alert tone="warning" className="mb-4">{m.auth.resetLinkExpired}</Alert> : null}
      <EmailForm action={requestPasswordReset} m={m} submitLabel={m.auth.sendResetLink} />
    </AuthCard>
  );
}
