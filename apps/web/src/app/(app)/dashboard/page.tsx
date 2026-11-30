import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { cn } from '@/components/ui/cn';
import { BoxIcon, CheckCircleIcon, CircleIcon, EyeIcon, SearchIcon, TagIcon } from '@/components/ui/icons';
import { DetailList, PageHeader, StatCard } from '@/components/ui/misc';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { displayName, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';
import { resolveNotice } from '@/lib/notices';
import { getReferenceData } from '@/lib/reference';

export const metadata: Metadata = { title: 'Dashboard' };

interface Stats {
  inventoryUnits: number;
  openOpportunities: number;
  watched: number;
  salesCount: number;
  salesNet: string;
}

export default async function DashboardPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const d = m.dashboard;
  const biz = ctx.active;
  const notice = resolveNotice((await searchParams).notice, m);

  // Real figures only, read under RLS. A new account shows zeros, never samples.
  const { stats, sourcing, marketplaces, priced, invitations } = await withUser(ctx.user, async (sql) => ({
    stats: (await sql.one<Stats>(
      `select
         (select coalesce(sum(quantity_on_hand), 0)::int from inventory_items where business_id = $1 and not is_archived) as "inventoryUnits",
         (select count(*)::int from sourcing_opportunities where business_id = $1 and status in ('new', 'watching')) as "openOpportunities",
         (select count(*)::int from watchlist_items where business_id = $1) as "watched",
         (select count(*)::int from sales where business_id = $1 and sold_at > now() - interval '30 days') as "salesCount",
         (select coalesce(sum(net_proceeds_base_minor), 0)::text from sales
           where business_id = $1 and sold_at > now() - interval '30 days' and base_currency = $2) as "salesNet"`,
      [biz.businessId, biz.baseCurrency],
    ))!,
    sourcing: (await sql.query<{ code: string }>('select country_code as code from business_sourcing_countries where business_id = $1', [biz.businessId])).map((r) => r.code),
    invitations: (await sql.one<{ n: number }>('select count(*)::int as n from public.my_invitations()'))!.n,
    priced: (await sql.one<{ n: number }>('select count(*)::int as n from product_prices where business_id = $1', [biz.businessId]))!.n,
    marketplaces: await sql.query<{ name: string }>(
      `select mp.name from business_marketplaces bm join marketplaces mp on mp.id = bm.marketplace_id
       where bm.business_id = $1 order by bm.is_primary desc, mp.name`,
      [biz.businessId],
    ),
  }));

  const ref = await getReferenceData();
  const minorUnit = ref.currencies.find((c) => c.code === biz.baseCurrency)?.minorUnit ?? 2;
  const num = (n: number) => formatNumber(n, ctx.locale);
  const region = (code: string) => displayName(ctx.locale, 'region', code);
  const roleLabel = m.settings[`role${biz.role[0]!.toUpperCase()}${biz.role.slice(1)}` as 'roleOwner'];

  const steps: Array<{ label: string; state: 'done' | 'todo' | 'soon'; href?: string }> = [
    { label: d.stepProfile, state: 'done', href: '/settings/profile' },
    { label: d.stepBusiness, state: 'done', href: '/settings/business' },
    { label: d.stepMarkets, state: sourcing.length && marketplaces.length ? 'done' : 'todo', href: '/settings/markets' },
    { label: d.stepConnectEbay, state: 'soon' },
    { label: d.stepFirstProduct, state: priced > 0 ? 'done' : 'todo', href: '/sourcing/record' },
  ];

  return (
    <>
      {notice ? <Alert tone={notice.tone} className="mb-6">{notice.text}</Alert> : null}
      {invitations ? (
        <Alert tone="info" className="mb-6">
          {format(m.team.dashboardInvites, { count: invitations })} <Link href="/businesses">{m.team.viewInvites}</Link>
        </Alert>
      ) : null}
      <PageHeader
        title={ctx.profile.displayName ? format(d.greeting, { name: ctx.profile.displayName }) : d.greetingNoName}
        description={format(d.subtitle, { business: biz.name })}
      />

      <section aria-labelledby="stats-title" className="mb-6">
        <h2 id="stats-title" className="sr-only">{d.statsTitle}</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
          <StatCard label={d.statInventory} value={num(stats.inventoryUnits)} hint={stats.inventoryUnits ? undefined : d.noDataYet} icon={<BoxIcon />} />
          <StatCard label={d.statOpportunities} value={num(stats.openOpportunities)} hint={stats.openOpportunities ? undefined : d.noDataYet} icon={<SearchIcon />} />
          <StatCard
            label={d.statSales30}
            value={num(stats.salesCount)}
            hint={stats.salesCount ? format(d.netProceeds, { amount: formatMoney(stats.salesNet, biz.baseCurrency, minorUnit, ctx.locale) }) : d.noDataYet}
            icon={<TagIcon />}
          />
          <StatCard label={d.statWatchlist} value={num(stats.watched)} hint={stats.watched ? undefined : d.noDataYet} icon={<EyeIcon />} />
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader title={d.setupTitle} description={d.setupSubtitle} />
          <CardBody flush>
            <ol className="divide-y divide-border">
              {steps.map((s) => {
                const content: ReactNode = (
                  <>
                    {s.state === 'done' ? (
                      <CheckCircleIcon className="size-5 shrink-0 text-success" title="Done" />
                    ) : (
                      <CircleIcon className={cn('size-5 shrink-0', s.state === 'soon' ? 'text-border' : 'text-muted')} />
                    )}
                    <span className={cn('flex-1 text-[15px]', s.state === 'soon' ? 'text-muted' : 'text-foreground')}>{s.label}</span>
                    {s.state === 'soon' ? <Badge>{m.common.comingSoon}</Badge> : null}
                  </>
                );
                return (
                  <li key={s.label}>
                    {s.href && s.state !== 'soon' ? (
                      <Link href={s.href} className="flex min-h-14 items-center gap-3 px-4 no-underline hover:bg-surface-muted hover:no-underline sm:px-6">
                        {content}
                      </Link>
                    ) : (
                      <div className="flex min-h-14 items-center gap-3 px-4 sm:px-6">{content}</div>
                    )}
                  </li>
                );
              })}
            </ol>
          </CardBody>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader
            title={d.businessTitle}
            actions={can(ctx, 'business.update') ? <Link href="/settings/business" className="text-sm font-medium">{d.edit}</Link> : undefined}
          />
          <CardBody>
            <DetailList
              items={[
                { term: d.role, detail: roleLabel },
                { term: d.country, detail: region(biz.homeCountry) },
                { term: d.reportingCurrency, detail: `${displayName(ctx.locale, 'currency', biz.baseCurrency)} (${biz.baseCurrency})` },
                { term: d.localTime, detail: `${formatDateTime(new Date(), ctx.locale, biz.timezone)} · ${biz.timezone.replace(/_/g, ' ')}` },
                { term: d.sourcingIn, detail: sourcing.length ? sourcing.map(region).join(', ') : d.notSet },
                { term: d.sellingOn, detail: marketplaces.length ? marketplaces.map((x) => x.name).join(', ') : d.notSet },
              ]}
            />
          </CardBody>
        </Card>
      </div>
    </>
  );
}
