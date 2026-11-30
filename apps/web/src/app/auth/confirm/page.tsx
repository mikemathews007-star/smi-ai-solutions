import { getBrand } from '@platform/brand';
import type { Metadata } from 'next';
import { AuthCard } from '@/components/auth/auth-card';
import { Monogram } from '@/components/ui/misc';
import { SubmitButton } from '@/components/ui/submit-button';
import { requestLocale } from '@/lib/request-locale';
import { getMessages } from '@/lib/i18n';
import { verifyEmailLink } from '../../(auth)/actions';

export const metadata: Metadata = { title: 'Confirm' };

// Landing page for emailed links. Verification happens on button press (POST).
export default async function ConfirmPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { token_hash: tokenHash = '', type = '' } = await searchParams;
  const m = getMessages(await requestLocale());
  const brand = getBrand();
  const recovery = type === 'recovery';
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-4 py-10">
      <Monogram text={brand.monogram} className="mb-6" />
      <AuthCard
        title={recovery ? m.auth.resetTitle : m.auth.confirmEmailTitle}
        subtitle={recovery ? m.auth.confirmResetBody : m.auth.confirmEmailBody}
      >
        <form action={verifyEmailLink}>
          <input type="hidden" name="token_hash" value={tokenHash} />
          <input type="hidden" name="type" value={type} />
          <SubmitButton block size="lg" pendingLabel={m.common.loading}>
            {recovery ? m.auth.confirmResetAction : m.auth.confirmEmailAction}
          </SubmitButton>
        </form>
      </AuthCard>
    </main>
  );
}
