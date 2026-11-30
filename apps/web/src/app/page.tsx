import { getBrand } from '@platform/brand';
import { redirect } from 'next/navigation';
import { ButtonLink } from '@/components/ui/button';
import { Monogram } from '@/components/ui/misc';
import { getAuthUser } from '@/lib/auth';
import { requestLocale } from '@/lib/request-locale';
import { getMessages } from '@/lib/i18n';

export default async function Home() {
  if (await getAuthUser()) redirect('/dashboard');
  const brand = getBrand();
  const m = getMessages(await requestLocale());
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-12">
      <Monogram text={brand.monogram} className="size-12 text-base" />
      <h1 className="mt-6 text-3xl font-semibold tracking-tight">{brand.productName}</h1>
      <p className="mt-2 text-lg text-muted">{brand.tagline}</p>
      <div className="mt-8 flex flex-col gap-3 sm:flex-row">
        <ButtonLink href="/signup" size="lg">
          {m.auth.signUp}
        </ButtonLink>
        <ButtonLink href="/login" size="lg" variant="secondary">
          {m.auth.signIn}
        </ButtonLink>
      </div>
    </main>
  );
}
