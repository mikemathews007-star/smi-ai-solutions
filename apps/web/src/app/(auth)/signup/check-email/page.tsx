import type { Metadata } from 'next';
import Link from 'next/link';
import { AuthCard } from '@/components/auth/auth-card';
import { EmailForm } from '@/components/auth/forms';
import { MailIcon } from '@/components/ui/icons';
import { requestLocale } from '@/lib/request-locale';
import { getMessages } from '@/lib/i18n';
import { resendConfirmation } from '../../actions';

export const metadata: Metadata = { title: 'Check your email' };

export default async function CheckEmailPage() {
  const m = getMessages(await requestLocale());
  return (
    <AuthCard
      title={m.auth.checkEmailTitle}
      footer={<Link href="/login">{m.auth.signIn}</Link>}
    >
      <div className="mb-6 flex gap-3 rounded-lg bg-primary-subtle p-4 text-sm text-primary">
        <MailIcon className="size-5 shrink-0" />
        <p>{m.auth.checkEmailBody}</p>
      </div>
      <h2 className="mb-3 text-sm font-semibold">{m.auth.resendConfirmation}</h2>
      <EmailForm action={resendConfirmation} m={m} submitLabel={m.auth.resendConfirmation} />
    </AuthCard>
  );
}
