import type { Metadata } from 'next';
import Link from 'next/link';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { ButtonLink } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { PlusIcon, TagIcon } from '@/components/ui/icons';
import { EmptyState, PageHeader } from '@/components/ui/misc';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { formatDateTime, formatMoney } from '@/lib/format';
import { getMessages } from '@/lib/i18n';
import { resolveNotice } from '@/lib/notices';

export const metadata: Metadata = { title: 'Sales' };

export default async function SalesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const k = m.salesMod;
  const notice = resolveNotice((await searchParams).notice, m);
  const biz = ctx.active;
  const data = await withUser(ctx.user, async (sql) => ({
    rows: await sql.query<{
      id: string; at: Date; channel: keyof typeof k.channels; marketplace: string | null; title: string | null; units: number; currency: string; minor: number;
      gross: string; profit: string | null; incomplete: boolean;
    }>(
      `select s.id, s.sold_at as at, s.channel, mk.name as marketplace,
              (select string_agg(coalesce(p.title, '—'), ', ') from sale_lines l join products p on p.id = l.product_id where l.sale_id = s.id) as title,
              (select coalesce(sum(quantity), 0)::int from sale_lines l where l.sale_id = s.id) as units,
              s.currency_code as currency, c.minor_unit as minor, (s.item_subtotal_minor + s.shipping_charged_minor)::text as gross,
              sp.profit_base_minor::text as profit, sp.cogs_incomplete as incomplete
       from sales s join currencies c on c.code = s.currency_code join sale_profit sp on sp.sale_id = s.id
       left join marketplaces mk on mk.id = s.marketplace_id
       where s.business_id = $1 order by s.sold_at desc limit 200`,
      [biz.businessId],
    ),
    baseMinor: (await sql.one<{ m: number }>('select minor_unit as m from currencies where code = $1', [biz.baseCurrency]))?.m ?? 2,
  }));
  const money = (v: string, cur: string, unit: number) => formatMoney(v, cur, unit, ctx.locale);
  const writable = can(ctx, 'sales.write');
  return (
    <>
      {notice ? <Alert tone={notice.tone} className="mb-6">{notice.text}</Alert> : null}
      <PageHeader title={k.title} description={k.subtitle} actions={writable ? <ButtonLink href="/sales/new"><PlusIcon className="size-4" />{k.record}</ButtonLink> : undefined} />
      <Card>
        <CardHeader title={k.title} description={k.actualNote} />
        {data.rows.length ? (
          <ul className="divide-y divide-border" data-testid="sales">
            {data.rows.map((r) => (
              <li key={r.id}>
                <Link href={`/sales/${r.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 text-foreground no-underline hover:bg-surface-muted hover:no-underline sm:px-6">
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="truncate font-medium">{r.title ?? m.sourcing.untitled}</p>
                    <p className="truncate text-xs text-muted">{[formatDateTime(r.at, ctx.locale, biz.timezone), r.marketplace ?? k.channels[r.channel], `× ${r.units}`].join(' · ')}</p>
                  </div>
                  <dl className="grid grid-cols-2 gap-4 text-right text-sm tabular-nums">
                    <div><dt className="text-xs text-muted">{k.revenue}</dt><dd>{money(r.gross, r.currency, r.minor)}</dd></div>
                    <div>
                      <dt className="text-xs text-muted">{k.realized}</dt>
                      <dd className="font-semibold">
                        {r.incomplete || r.profit === null ? <Badge tone="warning">{k.incomplete}</Badge> : money(r.profit, biz.baseCurrency, data.baseMinor)}
                      </dd>
                    </div>
                  </dl>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <CardBody>
            <EmptyState icon={<TagIcon />} title={k.empty} description={k.emptyBody} action={writable ? <ButtonLink href="/sales/new">{k.record}</ButtonLink> : undefined} />
          </CardBody>
        )}
      </Card>
    </>
  );
}
