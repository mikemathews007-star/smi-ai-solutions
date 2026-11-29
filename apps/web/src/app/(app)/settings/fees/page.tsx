import type { Metadata } from 'next';
import { FeeProfileForm } from '@/components/forms/market-forms';
import { Alert } from '@/components/ui/alert';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { getMessages } from '@/lib/i18n';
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
  const major = (minor: string | null, unit: number) => (minor === null ? '' : (Number(minor) / 10 ** unit).toFixed(unit));
  return (
    <>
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
