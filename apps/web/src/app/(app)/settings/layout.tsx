import type { ReactNode } from 'react';
import { SettingsTabs } from '@/components/app/settings-tabs';
import { PageHeader } from '@/components/ui/misc';
import { getAppContext } from '@/lib/context';
import { getMessages } from '@/lib/i18n';

export default async function SettingsLayout({ children }: { children: ReactNode }) {
  const ctx = await getAppContext();
  const m = getMessages(ctx.locale);
  return (
    <>
      <PageHeader title={m.settings.title} description={m.settings.subtitle} />
      <SettingsTabs
        label={m.settings.title}
        tabs={[
          { href: '/settings/profile', label: m.settings.tabProfile },
          { href: '/settings/business', label: m.settings.tabBusiness },
          { href: '/settings/markets', label: m.settings.tabMarkets },
          { href: '/settings/members', label: m.settings.tabMembers },
          { href: '/settings/fees', label: m.settings.tabFees },
          { href: '/settings/billing', label: m.billing.tab },
        ]}
      />
      <div className="space-y-6">{children}</div>
    </>
  );
}
