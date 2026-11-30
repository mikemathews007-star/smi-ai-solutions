import { getBrand } from '@platform/brand';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { LegalLinks } from '@/components/app/legal-links';
import { Monogram } from '@/components/ui/misc';
import { format, getMessages } from '@/lib/i18n';
import { requestLocale } from '@/lib/request-locale';

export default async function AuthLayout({ children }: { children: ReactNode }) {
  const brand = getBrand();
  const m = getMessages(await requestLocale());
  return (
    <div className="flex min-h-dvh flex-col px-4 pt-[max(env(safe-area-inset-top),1.5rem)] pb-6">
      <header className="mx-auto w-full max-w-md">
        <Link href="/" className="inline-flex items-center gap-2.5 font-semibold text-foreground no-underline hover:no-underline">
          <Monogram text={brand.monogram} />
          <span>{brand.productName}</span>
        </Link>
      </header>
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-8">{children}</main>
      <footer className="mx-auto w-full max-w-md text-center text-xs text-muted">
        {format(m.footer.rights, { year: new Date().getFullYear(), entity: brand.legalEntity })}
        <LegalLinks m={m} className="mt-2 justify-center" />
      </footer>
    </div>
  );
}
