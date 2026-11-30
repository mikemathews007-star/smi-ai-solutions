import type { Metadata } from 'next';
import { AuthCard } from '@/components/auth/auth-card';
import { NewPasswordForm } from '@/components/auth/forms';
import { requireAuthUser } from '@/lib/auth';
import { requestLocale } from '@/lib/request-locale';
import { getMessages } from '@/lib/i18n';
import { updatePassword } from '../actions';

export const metadata: Metadata = { title: 'Choose a new password' };

export default async function ResetPasswordPage() {
  await requireAuthUser();
  const m = getMessages(await requestLocale());
  return (
    <AuthCard title={m.auth.resetTitle} subtitle={m.auth.resetSubtitle}>
      <NewPasswordForm action={updatePassword} m={m} />
    </AuthCard>
  );
}
