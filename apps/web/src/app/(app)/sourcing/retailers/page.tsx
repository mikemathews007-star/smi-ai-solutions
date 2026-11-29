import { PLANNED_RETAILERS } from '@platform/retail';
import type { Metadata } from 'next';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/misc';
import { requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { displayName } from '@/lib/format';
import { getMessages } from '@/lib/i18n';
import { authorizationState, supportedMarkets } from '@/lib/retail';

export const metadata: Metadata = { title: 'Retailer data' };

export default async function RetailersPage() {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const s = m.sourcing;

  const markets = await withUser(ctx.user, async (sql) => {
    const list = await supportedMarkets(sql);
    return Promise.all(list.map(async (mk) => ({ ...mk, auth: await authorizationState(sql, mk.retailerId) })));
  });

  const accessTone = { official_api_available: 'success', affiliate_access: 'primary', manual_only: 'neutral', not_researched: 'neutral' } as const;

  return (
    <>
      <PageHeader title={s.retailersTitle} description={s.retailersSubtitle} />
      {markets.map((mk) => (
        <Card key={`${mk.slug}:${mk.country}`} className="mb-6">
          <CardHeader title={`${mk.name} — ${displayName(ctx.locale, 'region', mk.country)}`} description={`${mk.currency}`} />
          <ul className="divide-y divide-border">
            {mk.adapter.capabilities(mk.auth).map((c) => (
              <li key={c.capability} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:gap-4 sm:px-6" data-capability={c.capability}>
                <div className="sm:w-60 sm:shrink-0">
                  <p className="text-sm font-medium">{s.capabilities[c.capability]}</p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    <Badge tone={c.available ? 'success' : 'warning'}>{c.available ? s.available : s.notAvailable}</Badge>
                    {c.sources.filter((src) => src !== 'none').map((src) => (
                      <Badge key={src}>{s.sourceNames[src]}</Badge>
                    ))}
                  </div>
                </div>
                <p className="text-sm text-muted">{c.note}</p>
              </li>
            ))}
          </ul>
        </Card>
      ))}

      <Card>
        <CardHeader title={s.plannedTitle} description={s.plannedSubtitle} />
        <ul className="divide-y divide-border">
          {PLANNED_RETAILERS.map((r) => (
            <li key={r.name} className="px-4 py-3 sm:px-6">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium">{r.name}</p>
                <Badge tone={accessTone[r.access]}>{s.access[r.access]}</Badge>
                <span className="text-xs text-muted">{r.countries.join(', ')}</span>
              </div>
              <p className="mt-1 text-sm text-muted">{r.note}</p>
              {r.sources.length ? (
                <p className="mt-1 flex flex-wrap gap-x-3 text-xs">
                  {r.sources.map((src) => (
                    <a key={src} href={src} target="_blank" rel="noopener noreferrer">{new URL(src).hostname}</a>
                  ))}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
