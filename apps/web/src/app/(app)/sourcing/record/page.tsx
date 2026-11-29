import type { Metadata } from 'next';
import { type MarketOption, ReadOnlyNotice, RecordPriceForm } from '@/components/forms/sourcing-forms';
import { PageHeader } from '@/components/ui/misc';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { displayName } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';
import { supportedMarkets } from '@/lib/retail';
import { utcToZonedLocal } from '@/lib/time';
import { recordPrice } from '../actions';

export const metadata: Metadata = { title: 'Record a price' };

export default async function RecordPricePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const s = m.sourcing;
  const sp = await searchParams;
  const biz = ctx.active;

  const { markets, stores, code } = await withUser(ctx.user, async (sql) => {
    const markets = await supportedMarkets(sql);
    const stores = await sql.query<{ id: string; name: string; number: string | null; retailer: string }>(
      `select l.id, l.name, l.external_store_id as number, r.name as retailer
       from retail_locations l join retailers r on r.id = l.retailer_id
       where l.is_active order by l.name`,
    );
    // Prefill from ?product=<id>: its primary retailer number or barcode.
    let code = (sp.code ?? '').slice(0, 500);
    if (!code && sp.product && /^[0-9a-f-]{36}$/.test(sp.product)) {
      const id = await sql.one<{ value: string }>(
        `select value from product_identifiers where product_id = $1
         order by (id_type = 'RETAILER_SKU') desc, is_primary desc limit 1`,
        [sp.product],
      );
      code = id?.value ?? '';
    }
    return { markets, stores, code };
  });

  const marketOptions: MarketOption[] = markets.map((mk) => ({
    value: `${mk.slug}:${mk.country}`,
    label: `${mk.name} (${displayName(ctx.locale, 'region', mk.country)})`,
    currency: mk.currency,
    schemes: mk.adapter.descriptor.identifierSchemes.map((sc) => ({ value: sc.scheme, label: sc.label })),
  }));

  return (
    <>
      <PageHeader title={s.recordTitle} description={format(s.recordSubtitle, { business: biz.name })} />
      {can(ctx, 'sourcing.write') ? (
        <RecordPriceForm
          action={recordPrice}
          m={m}
          businessId={biz.businessId}
          markets={marketOptions}
          stores={stores.map((st) => ({ value: st.id, label: `${st.retailer} · ${st.name}${st.number ? ` (#${st.number})` : ''}` }))}
          defaults={{ market: marketOptions[0]?.value ?? '', code, observedAt: utcToZonedLocal(new Date(), biz.timezone) }}
          timezone={biz.timezone}
        />
      ) : (
        <ReadOnlyNotice m={m} />
      )}
    </>
  );
}
