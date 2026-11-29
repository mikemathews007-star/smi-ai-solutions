import type { Metadata } from 'next';
import { AddStoreForm, ReadOnlyNotice } from '@/components/forms/sourcing-forms';
import { Alert } from '@/components/ui/alert';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { StoreIcon } from '@/components/ui/icons';
import { EmptyState, PageHeader } from '@/components/ui/misc';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { displayName } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';
import { resolveNotice } from '@/lib/notices';
import { buildOptions } from '@/lib/options';
import { getReferenceData } from '@/lib/reference';
import { supportedMarkets } from '@/lib/retail';
import { addStore } from '../actions';

export const metadata: Metadata = { title: 'Stores' };

export default async function StoresPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const s = m.sourcing;
  const notice = resolveNotice((await searchParams).notice, m);
  const options = buildOptions(await getReferenceData(), ctx.locale, m);

  const { stores, markets } = await withUser(ctx.user, async (sql) => ({
    markets: await supportedMarkets(sql),
    stores: await sql.query<{
      id: string; name: string; number: string | null; retailer: string; line1: string | null; city: string | null;
      region: string | null; postal: string | null; timezone: string; prices: number;
    }>(
      `select l.id, l.name, l.external_store_id as number, r.name as retailer, a.address_line1 as line1, a.locality as city,
              a.administrative_area as region, a.postal_code as postal, l.timezone,
              (select count(*)::int from product_prices p where p.retail_location_id = l.id) as prices
       from retail_locations l join retailers r on r.id = l.retailer_id left join addresses a on a.id = l.address_id
       where l.is_active order by r.name, l.name`,
    ),
  }));

  return (
    <>
      <PageHeader title={s.storesTitle} description={format(s.storesSubtitle, { business: ctx.active.name })} />
      {notice ? <Alert tone={notice.tone} className="mb-6">{notice.text}</Alert> : null}
      <Card className="mb-6">
        {stores.length ? (
          <ul className="divide-y divide-border">
            {stores.map((st) => (
              <li key={st.id} className="flex items-start gap-3 px-4 py-3 sm:px-6">
                <span className="mt-0.5 rounded-lg bg-surface-muted p-2 text-muted"><StoreIcon /></span>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {st.name} {st.number ? <span className="text-muted">#{st.number}</span> : null}
                  </p>
                  <p className="text-sm text-muted">
                    {[st.retailer, [st.line1, st.city, [st.region, st.postal].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}
                  </p>
                  <p className="text-xs text-muted">{st.timezone.replace(/_/g, ' ')} · {format(s.pricesAtStore, { count: st.prices })}</p>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <CardBody>
            <EmptyState icon={<StoreIcon />} title={s.storesEmpty} description={s.storesEmptyBody} />
          </CardBody>
        )}
      </Card>
      <Card>
        <CardHeader title={s.addStore} />
        {can(ctx, 'sourcing.write') ? (
          <AddStoreForm
            action={addStore}
            m={m}
            businessId={ctx.active.businessId}
            markets={markets.map((mk) => ({ value: `${mk.slug}:${mk.country}`, label: `${mk.name} (${displayName(ctx.locale, 'region', mk.country)})` }))}
            timeZones={options.timeZones}
            defaultTimezone={ctx.active.timezone}
          />
        ) : (
          <CardBody><ReadOnlyNotice m={m} /></CardBody>
        )}
      </Card>
    </>
  );
}
