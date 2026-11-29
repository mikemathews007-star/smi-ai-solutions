import type { Metadata } from 'next';
import Link from 'next/link';
import { AuthCard } from '@/components/auth/auth-card';
import { SignupForm } from '@/components/auth/forms';
import { getMessages } from '@/lib/i18n';
import { signUp } from '../actions';

export const metadata: Metadata = { title: 'Create account' };

export default function SignupPage() {
  const m = getMessages('en-US');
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
    </AuthCard>
  );
}
