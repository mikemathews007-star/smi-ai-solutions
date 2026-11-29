import type { Metadata } from 'next';
import { MarketsForm } from '@/components/forms/settings-forms';
import { Card, CardHeader } from '@/components/ui/card';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { format, getMessages } from '@/lib/i18n';
import { buildOptions } from '@/lib/options';
import { getReferenceData } from '@/lib/reference';
import { updateMarkets } from '../actions';

export const metadata: Metadata = { title: 'Markets' };

export default async function MarketsSettingsPage() {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const options = buildOptions(await getReferenceData(), ctx.locale, m);
  const id = ctx.active.businessId;
  const { sourcing, marketplaces } = await withUser(ctx.user, async (sql) => ({
    sourcing: (await sql.query<{ c: string }>('select country_code as c from business_sourcing_countries where business_id = $1', [id])).map((r) => r.c),
    marketplaces: (await sql.query<{ id: string }>('select marketplace_id as id from business_marketplaces where business_id = $1', [id])).map((r) => r.id),
  }));
  return (
    <Card>
      <CardHeader title={m.settings.marketsTitle} description={format(m.settings.marketsSubtitle, { business: ctx.active.name })} />
      <MarketsForm
        key={id}
        action={updateMarkets}
        m={m}
        options={options}
        businessId={id}
        sourcing={sourcing}
        marketplaces={marketplaces}
        readOnly={!can(ctx, 'business.update')}
      />
    </Card>
  );
}
