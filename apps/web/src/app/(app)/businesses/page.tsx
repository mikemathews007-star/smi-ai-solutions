import type { Metadata } from 'next';
import { switchBusiness } from '../actions';
import { BusinessForm } from '@/components/forms/settings-forms';
import { Badge } from '@/components/ui/badge';
import { buttonClasses } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { BuildingIcon } from '@/components/ui/icons';
import { PageHeader } from '@/components/ui/misc';
import { requireOnboarded } from '@/lib/context';
import { displayName } from '@/lib/format';
import { getMessages } from '@/lib/i18n';
import { buildOptions } from '@/lib/options';
import { getReferenceData } from '@/lib/reference';
import { createBusiness } from './actions';

export const metadata: Metadata = { title: 'Businesses' };

export default async function BusinessesPage() {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const b = m.businesses;
  const options = buildOptions(await getReferenceData(), ctx.locale, m);
  const role = (r: string) => m.settings[`role${r[0]!.toUpperCase()}${r.slice(1)}` as 'roleOwner'];
  const home = ctx.profile.homeCountry ?? ctx.active.homeCountry;
  const homeCurrency = options.countries.find((c) => c.value === home)?.defaultCurrency ?? ctx.active.baseCurrency;

  return (
    <>
      <PageHeader title={b.title} description={b.subtitle} />
      <Card className="mb-6">
        <ul className="divide-y divide-border">
          {ctx.memberships.map((mb) => {
            const current = mb.businessId === ctx.active.businessId;
            return (
              <li key={mb.businessId} className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:px-6">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <span className="rounded-lg bg-surface-muted p-2 text-muted">
                    <BuildingIcon />
                  </span>
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                      <span className="truncate">{mb.name}</span>
                      {current ? <Badge tone="primary">{b.current}</Badge> : null}
                    </p>
                    <p className="text-sm text-muted">
                      {role(mb.role)} · {mb.kind === 'business' ? b.kindBusiness : b.kindIndividual} · {displayName(ctx.locale, 'region', mb.homeCountry)} · {mb.baseCurrency}
                    </p>
                  </div>
                </div>
                {current ? null : (
                  <form action={switchBusiness}>
                    <input type="hidden" name="businessId" value={mb.businessId} />
                    <button type="submit" className={buttonClasses({ variant: 'secondary', size: 'md', className: 'w-full sm:w-auto' })} aria-label={`${b.switchTo}: ${mb.name}`}>
                      {m.nav.switch}
                    </button>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      </Card>

      <Card>
        <CardHeader title={b.createTitle} description={b.createSubtitle} />
        <BusinessForm
          action={createBusiness}
          m={m}
          options={options}
          submitLabel={b.create}
          initial={{ businessName: '', kind: 'business', businessCountry: home, baseCurrency: homeCurrency, businessTimezone: ctx.profile.timezone }}
          withMarkets={{
            sourcing: [home],
            marketplaces: options.marketplaces.filter((mp) => mp.active && mp.countryCode === home).map((mp) => mp.id),
          }}
        />
      </Card>
    </>
  );
}
