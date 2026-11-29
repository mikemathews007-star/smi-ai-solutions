import type { Metadata } from 'next';
import { BusinessForm } from '@/components/forms/settings-forms';
import { Card, CardHeader } from '@/components/ui/card';
import { can, requireOnboarded } from '@/lib/context';
import { format, getMessages } from '@/lib/i18n';
import { buildOptions } from '@/lib/options';
import { getReferenceData } from '@/lib/reference';
import { updateBusiness } from '../actions';

export const metadata: Metadata = { title: 'Business settings' };

export default async function BusinessSettingsPage() {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const options = buildOptions(await getReferenceData(), ctx.locale, m);
  const b = ctx.active;
  return (
    <Card>
      <CardHeader title={m.settings.businessTitle} description={format(m.settings.businessSubtitle, { business: b.name })} />
      <BusinessForm
        key={b.businessId}
        action={updateBusiness}
        m={m}
        options={options}
        businessId={b.businessId}
        readOnly={!can(ctx, 'business.update')}
        initial={{
          businessName: b.name,
          kind: b.kind,
          businessCountry: b.homeCountry,
          baseCurrency: b.baseCurrency,
          businessTimezone: b.timezone,
        }}
      />
    </Card>
  );
}
