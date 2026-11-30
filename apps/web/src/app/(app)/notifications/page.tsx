import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody } from '@/components/ui/card';
import { MailIcon } from '@/components/ui/icons';
import { EmptyState, PageHeader } from '@/components/ui/misc';
import { requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { formatDateTime, formatMoney } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';
import { markRead } from './actions';

export const metadata: Metadata = { title: 'Notifications' };

interface Data {
  productId?: string;
  kind?: 'price_drop' | 'below_target' | 'community_discovery';
  currency?: string;
  price?: number | string;
  previous?: number | string | null;
  discoveryId?: string | null;
}

export default async function NotificationsPage() {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const k = m.notifications;
  const rows = await withUser(ctx.user, async (sql) => {
    const list = await sql.query<{ id: string; type: string; title: string; data: Data; readAt: Date | null; createdAt: Date; business: string | null }>(
      `select n.id, n.type, n.title, n.data, n.read_at as "readAt", n.created_at as "createdAt", b.name as business
       from notifications n left join businesses b on b.id = n.business_id
       order by n.created_at desc limit 100`,
    );
    const minors = await sql.query<{ code: string; minor: number }>('select code, minor_unit as minor from currencies');
    return { list, minor: Object.fromEntries(minors.map((x) => [x.code, x.minor])) as Record<string, number> };
  });
  const unread = rows.list.filter((n) => !n.readAt).length;
  const money = (v: number | string, cur: string) => formatMoney(String(v), cur, rows.minor[cur] ?? 2, ctx.locale);

  return (
    <>
      <PageHeader
        title={k.title}
        description={unread ? format(k.unread, { count: unread }) : k.subtitle}
        actions={
          unread ? (
            <form action={markRead}>
              <input type="hidden" name="all" value="1" />
              <Button type="submit" variant="secondary" size="sm">{k.markAllRead}</Button>
            </form>
          ) : undefined
        }
      />
      <Card>
        {rows.list.length ? (
          <ul className="divide-y divide-border">
            {rows.list.map((n) => {
              const d = n.data ?? {};
              const href = d.discoveryId ? `/sourcing/discoveries/${d.discoveryId}` : d.productId ? `/sourcing/products/${d.productId}` : null;
              return (
                <li key={n.id} className={`flex flex-wrap items-start gap-3 px-4 py-3 sm:px-6 ${n.readAt ? '' : 'bg-primary-subtle/40'}`} data-unread={n.readAt ? undefined : 'true'}>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {d.kind ? <Badge tone={d.kind === 'below_target' ? 'success' : 'primary'}>{m.watch.kinds[d.kind]}</Badge> : null}
                      {href ? <Link href={href} className="font-medium">{n.title}</Link> : <span className="font-medium">{n.title}</span>}
                    </div>
                    {d.currency && d.price !== undefined ? (
                      <p className="mt-1 text-sm tabular-nums">
                        {d.previous !== null && d.previous !== undefined
                          ? format(m.watch.alertLine, { price: money(d.price, d.currency), previous: money(d.previous, d.currency) })
                          : money(d.price, d.currency)}
                      </p>
                    ) : null}
                    <p className="text-xs text-muted">{[n.business, formatDateTime(n.createdAt, ctx.locale, ctx.active.timezone)].filter(Boolean).join(' · ')}</p>
                  </div>
                  {n.readAt ? null : (
                    <form action={markRead}>
                      <input type="hidden" name="id" value={n.id} />
                      <Button type="submit" variant="ghost" size="sm">{k.markRead}</Button>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <CardBody>
            <EmptyState icon={<MailIcon />} title={k.empty} description={k.emptyBody} />
          </CardBody>
        )}
      </Card>
    </>
  );
}
