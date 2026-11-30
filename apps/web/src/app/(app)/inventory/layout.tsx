import type { ReactNode } from 'react';
import { SettingsTabs } from '@/components/app/settings-tabs';
import { can, getAppContext } from '@/lib/context';
import { getMessages } from '@/lib/i18n';

export default async function InventoryLayout({ children }: { children: ReactNode }) {
  const ctx = await getAppContext();
  const m = getMessages(ctx.locale);
  return (
    <>
      <SettingsTabs
        label={m.inv.title}
        tabs={[
          { href: '/inventory', label: m.inv.tabStock },
          ...(can(ctx, 'purchases.read') ? [{ href: '/inventory/purchases', label: m.inv.tabPurchases }] : []),
        ]}
      />
      {children}
    </>
  );
}
