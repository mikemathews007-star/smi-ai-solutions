import { recognizeGtin } from '@platform/retail';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { ButtonLink, buttonClasses } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { controlClasses } from '@/components/ui/field';
import { PlusIcon, SearchIcon, TagIcon } from '@/components/ui/icons';
import { EmptyState, PageHeader } from '@/components/ui/misc';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { formatDateTime, formatMoney } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';
import { identifierLabel, supportedMarkets } from '@/lib/retail';

export const metadata: Metadata = { title: 'Sourcing' };

interface Row {
  productId: string;
  title: string | null;
  priceMinor: string | null;
  currency: string | null;
  minorUnit: number | null;
  observedAt: Date | null;
  store: string | null;
  observations: number;
}

const ROW_SQL = `
  select p.id as "productId", p.title,
         lp.price_minor::text as "priceMinor", lp.currency_code as currency, c.minor_unit as "minorUnit",
         lp.observed_at as "observedAt", l.name as store,
         (select count(*)::int from product_prices x where x.product_id = p.id) as observations
  from products p
  left join lateral (
    select * from product_prices pp where pp.product_id = p.id order by pp.observed_at desc limit 1
  ) lp on true
  left join currencies c on c.code = lp.currency_code
  left join retail_locations l on l.id = lp.retail_location_id`;

export default async function SourcingPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const s = m.sourcing;
  const q = ((await searchParams).q ?? '').trim().slice(0, 300);
  const biz = ctx.active;

  const data = await withUser(ctx.user, async (sql) => {
    const markets = await supportedMarkets(sql);
    let matches: Array<{ label: string; value: string; via: string }> = [];
    let results: Row[] | null = null;
    if (q) {
      const ids = markets.flatMap((mk) => mk.adapter.identify(q, mk.country).map((match) => ({ mk, match })));
      const gtins = ids.length ? [] : recognizeGtin(q).map((match) => ({ mk: markets[0], match }));
      const all = [...ids, ...gtins];
      matches = all.map(({ mk, match }) => ({
        label: identifierLabel(mk?.adapter, match.type, match.scheme ?? null),
        value: match.value,
        via: match.via,
      }));
      if (all.length) {
        const skus = all.filter((x) => x.match.type === 'RETAILER_SKU');
        const gt = all.map((x) => x.match.gtin14).filter(Boolean) as string[];
        results = await sql.query<Row>(
          `${ROW_SQL}
           where p.id in (
             select product_id from product_identifiers where gtin14 = any($1::text[]) and not is_restricted_circulation
             union
             select pi.product_id from product_identifiers pi
             join unnest($2::text[], $3::text[], $4::text[]) as k(retailer, scheme, value)
               on pi.id_type = 'RETAILER_SKU' and pi.retailer_id::text = k.retailer and coalesce(pi.scheme, '') = k.scheme
              and upper(pi.value) = upper(k.value))
           limit 20`,
          [gt, skus.map((x) => x.mk!.retailerId), skus.map((x) => x.match.scheme ?? ''), skus.map((x) => x.match.value)],
        );
      } else {
        results = await sql.query<Row>(
          `${ROW_SQL} where p.title ilike '%' || $1 || '%' order by extensions.similarity(p.title, $1) desc limit 20`,
          [q.replace(/[%_\\]/g, (c) => `\\${c}`)],
        );
      }
    }
    // One pass over the business's prices: latest per product plus its count (QA-05:
    // a per-row count subquery made this page take ~10 s at 6,000 observations).
    const recent = await sql.query<Row>(
      `with mine as (
         select pp.product_id, pp.price_minor, pp.currency_code, pp.observed_at, pp.retail_location_id,
                count(*) over (partition by pp.product_id) as n,
                row_number() over (partition by pp.product_id order by pp.observed_at desc, pp.created_at desc) as rn
         from product_prices pp where pp.business_id = $1)
       select p.id as "productId", p.title, m.price_minor::text as "priceMinor", m.currency_code as currency,
              c.minor_unit as "minorUnit", m.observed_at as "observedAt", l.name as store, m.n::int as observations
       from mine m join products p on p.id = m.product_id join currencies c on c.code = m.currency_code
       left join retail_locations l on l.id = m.retail_location_id
       where m.rn = 1
       order by m.observed_at desc
       limit 20`,
      [biz.businessId],
    );
    return { matches, results, recent };
  });

  const money = (r: Row) => (r.priceMinor && r.currency ? formatMoney(r.priceMinor, r.currency, r.minorUnit ?? 2, ctx.locale) : '—');
  const when = (d: Date | null) => (d ? formatDateTime(d, ctx.locale, biz.timezone) : '');
  const via = { url: s.viaUrl, check_digit: s.viaCheckDigit, format: s.viaFormat } as Record<string, string>;
  const writable = can(ctx, 'sourcing.write');

  const list = (rows: Row[]) => (
    <ul className="divide-y divide-border">
      {rows.map((r) => (
        <li key={r.productId}>
          <Link href={`/sourcing/products/${r.productId}`} className="flex items-center gap-3 px-4 py-3 text-foreground no-underline hover:bg-surface-muted hover:no-underline sm:px-6">
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] font-medium">{r.title ?? s.untitled}</p>
              <p className="truncate text-xs text-muted">
                {[r.store, when(r.observedAt), format(s.observations, { count: r.observations })].filter(Boolean).join(' · ')}
              </p>
            </div>
            <span className="shrink-0 text-[15px] font-semibold tabular-nums">{money(r)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <PageHeader
        title={s.title}
        description={s.subtitle}
        actions={writable ? <ButtonLink href="/sourcing/record"><PlusIcon className="size-4" />{s.recordPrice}</ButtonLink> : undefined}
      />

      <Card className="mb-6">
        <CardBody>
          <form method="get" role="search" className="flex flex-col gap-2 sm:flex-row">
            <label htmlFor="q" className="sr-only">{s.searchLabel}</label>
            <input id="q" name="q" type="search" defaultValue={q} placeholder={s.searchPlaceholder} autoComplete="off" autoCapitalize="none" spellCheck={false} className={`${controlClasses} h-11 flex-1`} />
            <button type="submit" className={buttonClasses({ variant: 'secondary' })}>
              <SearchIcon className="size-4" />
              {s.search}
            </button>
          </form>
          <p className="mt-2 text-xs text-muted">{s.searchHint}</p>
        </CardBody>
        {q ? (
          <div className="border-t border-border">
            {data.matches.length ? (
              <div className="flex flex-wrap items-center gap-2 px-4 pt-3 text-sm sm:px-6">
                <span className="text-muted">{s.recognisedAs}</span>
                {data.matches.map((mt) => (
                  <Badge key={`${mt.label}${mt.value}`} tone="primary">{`${mt.label} ${mt.value} · ${via[mt.via]}`}</Badge>
                ))}
              </div>
            ) : null}
            {data.results?.length ? (
              list(data.results)
            ) : (
              <div className="space-y-3 px-4 py-4 sm:px-6">
                <p className="text-sm text-muted">{data.matches.length ? s.noMatchesCode : s.noMatches}</p>
                {data.matches.length && writable ? (
                  <ButtonLink href={`/sourcing/record?code=${encodeURIComponent(q)}`} variant="secondary">{s.recordForCode}</ButtonLink>
                ) : null}
              </div>
            )}
            <p className="border-t border-border px-4 py-3 text-xs text-muted sm:px-6">{s.catalogNote}</p>
          </div>
        ) : null}
      </Card>

      {writable ? null : <Alert tone="info" className="mb-6">{s.readOnly}</Alert>}

      <Card>
        <CardHeader title={s.recentTitle} description={s.recentSubtitle} />
        {data.recent.length ? (
          list(data.recent)
        ) : (
          <CardBody>
            <EmptyState icon={<TagIcon />} title={s.recentEmpty} description={s.recentEmptyBody} action={writable ? <ButtonLink href="/sourcing/record">{s.recordPrice}</ButtonLink> : undefined} />
          </CardBody>
        )}
      </Card>
    </>
  );
}
