import { getBrand } from '@platform/brand';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Monogram } from '@/components/ui/misc';
import { getMessages } from '@/lib/i18n';
import { LEGAL, type LegalDoc } from '@/lib/legal';
import { requestLocale } from '@/lib/request-locale';

const DOCS: LegalDoc[] = ['privacy', 'terms', 'cookies'];

export function generateStaticParams() {
  return DOCS.map((doc) => ({ doc }));
}

export async function generateMetadata({ params }: { params: Promise<{ doc: string }> }): Promise<Metadata> {
  const { doc } = await params;
  return { title: LEGAL[doc as LegalDoc]?.title ?? 'Legal' };
}

export default async function LegalPage({ params }: { params: Promise<{ doc: string }> }) {
  const { doc } = await params;
  if (!DOCS.includes(doc as LegalDoc)) notFound();
  const page = LEGAL[doc as LegalDoc];
  const locale = await requestLocale();
  const m = getMessages(locale);
  const brand = getBrand();
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <Link href="/" className="mb-6 inline-flex items-center gap-2.5 font-semibold text-foreground no-underline hover:no-underline">
        <Monogram text={brand.monogram} />
        <span>{brand.productName}</span>
      </Link>
      <p role="note" className="mb-6 rounded-lg border border-warning/40 bg-warning-subtle px-4 py-3 text-sm font-medium">{m.legal.draftBanner}</p>
      {locale.startsWith('de') ? <p className="mb-6 text-sm text-muted" lang="de">{m.legal.germanPending}</p> : null}
      <article lang="en" className="space-y-6">
        <header>
          <h1 className="text-2xl font-semibold">{page.title}</h1>
          <p className="text-sm text-muted">{`Last updated: ${page.updated}`}</p>
        </header>
        {page.sections.map((s) => (
          <section key={s.heading} className="space-y-2">
            <h2 className="text-lg font-semibold">{s.heading}</h2>
            {s.paragraphs.map((p) => <p key={p} className="text-[15px] leading-relaxed">{p}</p>)}
            {s.items ? <ul className="list-disc space-y-1 pl-5 text-[15px] leading-relaxed">{s.items.map((i) => <li key={i}>{i}</li>)}</ul> : null}
          </section>
        ))}
      </article>
      <nav aria-label="Legal" className="mt-10 flex flex-wrap gap-4 border-t border-border pt-4 text-sm">
        {DOCS.map((d) => <Link key={d} href={`/legal/${d}`} aria-current={d === doc ? 'page' : undefined}>{m.legal[d]}</Link>)}
      </nav>
    </div>
  );
}
