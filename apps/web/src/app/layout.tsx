import { brandCss, getBrand } from '@platform/brand';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { getAuthUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { requestLocale } from '@/lib/request-locale';
import './globals.css';

const brand = getBrand();

export const metadata: Metadata = {
  title: { default: brand.productName, template: `%s · ${brand.productName}` },
  description: brand.tagline,
  applicationName: brand.productName,
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: brand.colors.light.background },
    { media: '(prefers-color-scheme: dark)', color: brand.colors.dark.background },
  ],
};

/** The signed-in user's language drives <html lang>; signed-out pages follow the browser (Accept-Language). */
async function documentLocale(): Promise<{ lang: string; dir: 'ltr' | 'rtl' }> {
  const user = await getAuthUser();
  if (!user) return { lang: await requestLocale(), dir: 'ltr' };
  const row = await withUser(user, (sql) =>
    sql.one<{ locale: string; dir: 'ltr' | 'rtl' }>(
      `select u.locale, l.text_direction as dir from users u join locales l on l.tag = u.locale where u.id = $1`,
      [user.id],
    ),
  );
  return { lang: row?.locale ?? 'en-US', dir: row?.dir ?? 'ltr' };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const { lang, dir } = await documentLocale();
  return (
    <html lang={lang} dir={dir}>
      <head>
        {/* Brand tokens. Inline styles are allowed by the CSP (style-src 'unsafe-inline');
            scripts are nonce-restricted by the middleware and Next.js. */}
        <style dangerouslySetInnerHTML={{ __html: brandCss(brand) }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
