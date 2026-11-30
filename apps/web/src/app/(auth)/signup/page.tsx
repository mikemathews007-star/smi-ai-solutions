import type { Metadata } from 'next';
import Link from 'next/link';
import { AuthCard } from '@/components/auth/auth-card';
import { SignupForm } from '@/components/auth/forms';
import { requestLocale } from '@/lib/request-locale';
import { getMessages } from '@/lib/i18n';
import { signUp } from '../actions';

export const metadata: Metadata = { title: 'Create account' };

export default async function SignupPage() {
  const m = getMessages(await requestLocale());
  return (
    <AuthCard
      title={m.auth.signupTitle}
      subtitle={m.auth.signupSubtitle}
      footer={
        <>
          {m.auth.haveAccount} <Link href="/login">{m.auth.signIn}</Link>
        </>
      }
    >
      <SignupForm action={signUp} m={m} />
      <p className="mt-4 text-xs text-muted">
        {m.legal.agree.split(/(\{terms\}|\{privacy\})/).map((part, i) =>
          part === '{terms}' ? <Link key={i} href="/legal/terms">{m.legal.terms}</Link>
          : part === '{privacy}' ? <Link key={i} href="/legal/privacy">{m.legal.privacy}</Link>
          : part,
        )}
      </p>
    </AuthCard>
  );
}
