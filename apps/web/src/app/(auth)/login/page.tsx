import type { Metadata } from 'next';
import Link from 'next/link';
import { AuthCard } from '@/components/auth/auth-card';
import { LoginForm } from '@/components/auth/forms';
import { Alert } from '@/components/ui/alert';
import { requestLocale } from '@/lib/request-locale';
import { getMessages } from '@/lib/i18n';
import { resolveNotice } from '@/lib/notices';
import { safeNextPath } from '@/lib/redirects';
import { signIn } from '../actions';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const m = getMessages(await requestLocale());
  const notice = resolveNotice(sp.notice, m);
  const next = sp.next ? safeNextPath(sp.next) : undefined;
  return (
    <AuthCard
      title={m.auth.loginTitle}
      subtitle={m.auth.loginSubtitle}
      footer={
        <>
          {m.auth.noAccount} <Link href="/signup">{m.auth.signUp}</Link>
        </>
      }
    >
      {notice ? <Alert tone={notice.tone} className="mb-4">{notice.text}</Alert> : null}
      <LoginForm action={signIn} m={m} next={next} />
    </AuthCard>
  );
}
