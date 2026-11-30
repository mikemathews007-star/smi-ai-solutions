import type { Metadata } from 'next';
import { AssumptionsForm } from '@/components/forms/intel-forms';
import { FeeProfileForm } from '@/components/forms/market-forms';
import { Alert } from '@/components/ui/alert';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { getMessages } from '@/lib/i18n';
import { buildOptions } from '@/lib/options';
import { getReferenceData } from '@/lib/reference';
import { saveAssumptions } from '../../sourcing/intel-actions';
import { saveFeeProfile } from '../../sourcing/market-actions';

export const metadata: Metadata = { title: 'Marketplace fees' };

const pct = (bps: number | null | undefined) => (bps === null || bps === undefined ? '' : (bps / 100).toFixed(2));

export default async function FeesSettingsPage() {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const k = m.market;
  const rows = await withUser(ctx.user, (sql) =>
    sql.query<{
      id: string; name: string; currency: string; minor: number; fvf: number | null; perOrder: string | null; promoted: number | null;
      other: number | null; ship: boolean | null; note: string | null;
    }>(
      `select m.id, m.name, m.currency_code as currency, c.minor_unit as minor, f.final_value_fee_bps as fvf,
              f.per_order_fee_minor::text as "perOrder", f.promoted_listing_bps as promoted, f.other_fee_bps as other,
              f.fee_applies_to_shipping as ship, f.source_note as note
       from business_marketplaces bm
       join marketplaces m on m.id = bm.marketplace_id
       join currencies c on c.code = m.currency_code
       left join business_fee_profiles f on f.business_id = bm.business_id and f.marketplace_id = m.id
       where bm.business_id = $1 order by bm.is_primary desc, m.name`,
      [ctx.active.businessId],
    ),
  );
  const readOnly = !can(ctx, 'business.update');
  const options = buildOptions(await getReferenceData(), ctx.locale, m);
  const defaults = await withUser(ctx.user, (sql) =>
    sql.one<{ currency: string; minor: number; shipping: string; packaging: string; tax: number; maxAge: number }>(
      `select d.currency_code as currency, c.minor_unit as minor, d.shipping_cost_minor::text as shipping,
              d.packaging_minor::text as packaging, d.sales_tax_bps as tax, d.max_age_days as "maxAge"
       from business_sourcing_defaults d join currencies c on c.code = d.currency_code where d.business_id = $1`,
      [ctx.active.businessId],
    ),
  );
  const major = (minor: string | null, unit: number) => (minor === null ? '' : (Number(minor) / 10 ** unit).toFixed(unit));
  return (
    <>
      <Card id="assumptions">
        <CardHeader title={m.intel.assumptionsTitle} description={m.intel.assumptionsSubtitle} />
        <AssumptionsForm
          action={saveAssumptions}
          m={m}
          businessId={ctx.active.businessId}
          currencies={options.currencies}
          readOnly={readOnly}
          initial={{
            currency: defaults?.currency ?? ctx.active.baseCurrency,
            shipping: defaults ? major(defaults.shipping, defaults.minor) : '',
            packaging: defaults ? major(defaults.packaging, defaults.minor) : '',
            tax: defaults ? pct(defaults.tax) : '',
            maxAge: String(defaults?.maxAge ?? 7),
          }}
        />
      </Card>
      <Card>
        <CardHeader title={k.feeSettingsTitle} description={k.feeSettingsSubtitle} />
        <CardBody className="space-y-2 text-sm">
          <p>
            <a href="https://www.ebay.com/help/selling/fees-credits-invoices/selling-fees?id=4822" target="_blank" rel="noopener noreferrer">
              {k.feeSettingsLink}
            </a>
          </p>
          {readOnly ? <Alert tone="info">{m.settings.readOnlyNotice}</Alert> : null}
          {rows.length ? null : <Alert tone="info">{k.noMarketplaces}</Alert>}
        </CardBody>
      </Card>
      {rows.map((r) => (
        <Card key={r.id}>
          <CardHeader title={r.name} description={r.currency} />
          <FeeProfileForm
            action={saveFeeProfile}
            m={m}
            businessId={ctx.active.businessId}
            marketplaceId={r.id}
            currency={r.currency}
            readOnly={readOnly}
            initial={{
              fvfRate: pct(r.fvf),
              perOrder: major(r.perOrder, r.minor),
              promotedRate: pct(r.promoted),
              otherRate: pct(r.other),
              appliesToShipping: r.ship ?? true,
              sourceNote: r.note ?? '',
            }}
          />
        </Card>
      ))}
    </>
  );
}
