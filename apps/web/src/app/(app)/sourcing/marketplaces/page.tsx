import { PLANNED_MARKETPLACES } from '@platform/marketplace';
import type { Metadata } from 'next';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/misc';
import { requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { getMessages } from '@/lib/i18n';
import { ebay } from '@/lib/marketplace';

export const metadata: Metadata = { title: 'Marketplace data' };

export default async function MarketplacesPage() {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const k = m.market;
  const adapter = ebay();
  const approved = await withUser(ctx.user, (sql) =>
    sql.query<{ capability: string }>("select capability from integration_authorizations where provider = 'ebay' and status = 'approved'"),
  );
  const caps = adapter.capabilities({ credentialsConfigured: adapter.configured, approved: approved.map((a) => a.capability) });
  return (
    <>
      <PageHeader title={k.sourcesTitle} description={k.sourcesSubtitle} />
      <Card className="mb-6">
        <CardHeader
          title="eBay"
          description={adapter.descriptor.sites.map((s) => s.id).join(' · ')}
          actions={<Badge tone={adapter.configured ? 'success' : 'warning'}>{adapter.configured ? k.connected : k.notConnected}</Badge>}
        />
        <ul className="divide-y divide-border">
          {caps.map((c) => (
            <li key={c.capability} data-capability={c.capability} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:gap-4 sm:px-6">
              <div className="sm:w-60 sm:shrink-0">
                <p className="text-sm font-medium">{k.capabilities[c.capability]}</p>
                <div className="mt-1 flex flex-wrap gap-1">
                  <Badge tone={c.available ? 'success' : 'warning'}>{c.available ? m.sourcing.available : m.sourcing.notAvailable}</Badge>
                  <Badge>{c.source}</Badge>
                </div>
              </div>
              <p className="text-sm text-muted">{c.note}</p>
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <CardHeader title={k.plannedTitle} description={k.plannedSubtitle} />
        <ul className="divide-y divide-border">
          {PLANNED_MARKETPLACES.map((p) => (
            <li key={p.name} className="px-4 py-3 sm:px-6">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium">{p.name}</p>
                <Badge tone={p.access === 'seller_api' ? 'primary' : 'neutral'}>{k.access[p.access]}</Badge>
                <span className="text-xs text-muted">{p.countries.join(', ')}</span>
              </div>
              <p className="mt-1 text-sm text-muted">{p.note}</p>
              {p.sources.map((src) => (
                <a key={src} href={src} target="_blank" rel="noopener noreferrer" className="text-xs">{new URL(src).hostname}</a>
              ))}
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
