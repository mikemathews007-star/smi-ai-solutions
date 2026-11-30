import type { ReactNode } from 'react';
import { SettingsTabs } from '@/components/app/settings-tabs';
import { can, getAppContext } from '@/lib/context';
import { getMessages } from '@/lib/i18n';

export default async function SourcingLayout({ children }: { children: ReactNode }) {
  const ctx = await getAppContext();
  const m = getMessages(ctx.locale);
  return (
    <>
      <SettingsTabs
        label={m.sourcing.title}
        tabs={[
          { href: '/sourcing', label: m.sourcing.title },
          { href: '/sourcing/opportunities', label: m.intel.tab },
          ...(can(ctx, 'sourcing.write') ? [{ href: '/sourcing/record', label: m.sourcing.recordPrice }] : []),
          { href: '/sourcing/stores', label: m.sourcing.stores },
          { href: '/sourcing/retailers', label: m.sourcing.retailerData },
          { href: '/sourcing/marketplaces', label: m.market.sourcesTitle },
        ]}
      />
      {children}
    </>
  );
}
