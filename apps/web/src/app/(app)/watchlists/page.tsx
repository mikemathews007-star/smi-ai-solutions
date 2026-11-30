import type { Metadata } from 'next';
import Link from 'next/link';
import { WatchlistCreateForm } from '@/components/forms/intel-forms';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { EyeIcon } from '@/components/ui/icons';
import { EmptyState, PageHeader } from '@/components/ui/misc';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { formatDateTime, formatMoney } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';
import { resolveNotice } from '@/lib/notices';
import { createWatchlist, deleteWatchlist, removeWatch } from './actions';

export const metadata: Metadata = { title: 'Watchlists' };

export default async function WatchlistsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const k = m.watch;
  const notice = resolveNotice((await searchParams).notice, m);
  const biz = ctx.active;

  const data = await withUser(ctx.user, async (sql) => {
    const lists = await sql.query<{ id: string; name: string }>(
      'select id, name from watchlists where business_id = $1 order by created_at',
      [biz.businessId],
    );
    const items = await sql.query<{
      id: string; watchlistId: string; productId: string; title: string | null; target: string | null; currency: string | null;
      unit: number | null; community: boolean; latest: string | null; latestCurrency: string | null; latestUnit: number | null; latestAt: Date | null;
    }>(
      `select i.id, i.watchlist_id as "watchlistId", i.product_id as "productId", p.title, i.target_buy_price_minor::text as target,
              i.target_currency as currency, tc.minor_unit as unit, i.include_community as community,
              lp.price_minor::text as latest, lp.currency_code as "latestCurrency", lc.minor_unit as "latestUnit", lp.observed_at as "latestAt"
       from watchlist_items i join products p on p.id = i.product_id
       left join currencies tc on tc.code = i.target_currency
       left join lateral (
         select price_minor, currency_code, observed_at from product_prices pp
         where pp.product_id = i.product_id and (pp.business_id = i.business_id or pp.business_id is null)
         order by observed_at desc limit 1) lp on true
       left join currencies lc on lc.code = lp.currency_code
       where i.business_id = $1 order by i.created_at desc`,
      [biz.businessId],
    );
    const alerts = await sql.query<{
      id: string; kind: 'price_drop' | 'below_target' | 'community_discovery'; productId: string; title: string | null; currency: string; unit: number;
      price: string; previous: string | null; observedAt: Date; discoveryId: string | null;
    }>(
      `select a.id, a.kind, a.product_id as "productId", p.title, a.currency_code as currency, c.minor_unit as unit,
              a.price_minor::text as price, a.previous_price_minor::text as previous, a.observed_at as "observedAt", a.discovery_id as "discoveryId"
       from price_alerts a join products p on p.id = a.product_id join currencies c on c.code = a.currency_code
       where a.business_id = $1 order by a.created_at desc limit 30`,
      [biz.businessId],
    );
    return { lists, items, alerts };
  });
  const writable = can(ctx, 'watchlists.write');
  const money = (v: string, cur: string, unit: number | null) => formatMoney(v, cur, unit ?? 2, ctx.locale);
  const when = (d: Date) => formatDateTime(d, ctx.locale, biz.timezone);

  return (
    <>
      {notice ? <Alert tone={notice.tone} className="mb-6">{notice.text}</Alert> : null}
      <PageHeader title={k.title} description={k.subtitle} />

      {writable ? (
        <Card className="mb-6">
          <CardHeader title={k.newList} />
          <WatchlistCreateForm action={createWatchlist} m={m} businessId={biz.businessId} />
        </Card>
      ) : null}

      {data.lists.length ? (
        <div className="space-y-6">
          {data.lists.map((l) => {
            const items = data.items.filter((i) => i.watchlistId === l.id);
            return (
              <Card key={l.id} aria-label={l.name}>
                <CardHeader
                  title={l.name}
                  description={format(k.items, { count: items.length })}
                  actions={
                    writable ? (
                      <form action={deleteWatchlist}>
                        <input type="hidden" name="businessId" value={biz.businessId} />
                        <input type="hidden" name="watchlistId" value={l.id} />
                        <Button type="submit" variant="ghost" size="sm">{k.deleteList}</Button>
                      </form>
                    ) : undefined
                  }
                />
                {items.length ? (
                  <ul className="divide-y divide-border">
                    {items.map((i) => (
                      <li key={i.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
                        <div className="min-w-0 flex-1">
                          <Link href={`/sourcing/products/${i.productId}`} className="block truncate font-medium">{i.title ?? m.sourcing.untitled}</Link>
                          <p className="text-xs text-muted">
                            {[
                              i.target && i.currency ? format(k.targetLabel, { price: money(i.target, i.currency, i.unit) }) : k.noTarget,
                              i.community ? k.community : null,
                              i.latest && i.latestCurrency && i.latestAt ? `${money(i.latest, i.latestCurrency, i.latestUnit)} · ${when(i.latestAt)}` : null,
                            ].filter(Boolean).join(' · ')}
                          </p>
                        </div>
                        {writable ? (
                          <form action={removeWatch}>
                            <input type="hidden" name="businessId" value={biz.businessId} />
                            <input type="hidden" name="itemId" value={i.id} />
                            <Button type="submit" variant="ghost" size="sm" aria-label={`${k.remove}: ${i.title ?? m.sourcing.untitled}`}>{k.remove}</Button>
                          </form>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <CardBody><p className="text-sm text-muted">{k.noItems}</p></CardBody>
                )}
              </Card>
            );
          })}
        </div>
      ) : (
        <Card>
          <CardBody>
            <EmptyState icon={<EyeIcon />} title={k.empty} description={k.emptyBody} />
          </CardBody>
        </Card>
      )}

      <Card className="mt-6" aria-labelledby="alerts-title">
        <CardHeader title={<span id="alerts-title">{k.alertsTitle}</span>} />
        {data.alerts.length ? (
          <ul className="divide-y divide-border">
            {data.alerts.map((a) => (
              <li key={a.id} className="px-4 py-3 sm:px-6">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={a.kind === 'below_target' ? 'success' : a.kind === 'price_drop' ? 'primary' : 'neutral'}>{k.kinds[a.kind]}</Badge>
                  <Link href={a.discoveryId ? `/sourcing/discoveries/${a.discoveryId}` : `/sourcing/products/${a.productId}`} className="font-medium">
                    {a.title ?? m.sourcing.untitled}
                  </Link>
                </div>
                <p className="mt-1 text-sm tabular-nums">
                  {a.previous ? format(k.alertLine, { price: money(a.price, a.currency, a.unit), previous: money(a.previous, a.currency, a.unit) }) : money(a.price, a.currency, a.unit)}
                  <span className="text-xs text-muted">{` · ${when(a.observedAt)}`}</span>
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <CardBody><p className="text-sm text-muted">{k.alertsEmpty}</p></CardBody>
        )}
      </Card>
    </>
  );
}
