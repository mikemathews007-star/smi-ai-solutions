import { getBrand } from '@platform/brand';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { switchBusiness } from '@/app/(app)/actions';
import { BellIcon } from '@/components/ui/icons';
import { LegalLinks } from './legal-links';
import { Monogram } from '@/components/ui/misc';
import type { OnboardedContext } from '@/lib/context';
import { initials } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';
import { BusinessSwitcher } from './business-switcher';
import { MobileNav } from './mobile-nav';
import { type NavItem, NavLinks } from './nav';
import { SignOutButton } from './sign-out-button';
import { UserMenu } from './user-menu';

export function AppShell({ ctx, unread = 0, children }: { ctx: OnboardedContext; unread?: number; children: ReactNode }) {
  const brand = getBrand();
  const m = getMessages(ctx.locale);
  const items: NavItem[] = [
    { label: m.nav.dashboard, icon: 'home', href: '/dashboard' },
    { label: m.nav.reports, icon: 'chart', href: '/reports' },
    { label: m.nav.sourcing, icon: 'search', href: '/sourcing' },
    { label: m.nav.calculator, icon: 'calculator', href: '/calculator' },
    { label: m.nav.inventory, icon: 'box', href: '/inventory' },
    { label: m.nav.sales, icon: 'tag', href: '/sales' },
    { label: m.nav.watchlists, icon: 'eye', href: '/watchlists' },
    { label: m.nav.settings, icon: 'settings', href: '/settings/profile', match: '/settings' },
    { label: m.nav.businesses, icon: 'building', href: '/businesses' },
  ];
  const businesses = ctx.memberships.map((b) => ({ id: b.businessId, name: b.name }));
  const switcher = (
    <BusinessSwitcher action={switchBusiness} businesses={businesses} activeId={ctx.active.businessId} label={m.nav.switchBusiness} submitLabel={m.nav.switch} />
  );
  const logo = (
    <Link href="/dashboard" className="inline-flex min-w-0 items-center gap-2.5 font-semibold text-foreground no-underline hover:no-underline">
      <Monogram text={brand.monogram} />
      <span className="truncate">{brand.productName}</span>
    </Link>
  );
  const userInitials = initials(ctx.profile.displayName, ctx.user.email);

  return (
    <div className="min-h-dvh">
      <a href="#main" className="sr-only z-50 rounded-lg bg-surface px-4 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2">
        {m.nav.skipToContent}
      </a>

      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 hidden w-64 flex-col border-r border-border bg-surface md:flex">
        <div className="flex h-16 items-center border-b border-border px-5">{logo}</div>
        <div className="px-3 pt-4">{switcher}</div>
        <nav aria-label={m.nav.mainNavigation} className="flex-1 overflow-y-auto px-3 py-4">
          <NavLinks items={items} soonLabel={m.common.comingSoon} />
        </nav>
        <div className="border-t border-border px-5 py-3 text-xs text-muted">
          <p>{format(m.footer.rights, { year: new Date().getFullYear(), entity: brand.legalEntity })}</p>
          <LegalLinks m={m} className="mt-1" />
        </div>
      </aside>

      <div className="flex min-h-dvh flex-col md:pl-64">
        {/* Top bar */}
        <header className="sticky top-0 z-30 border-b border-border bg-surface/95 pt-[env(safe-area-inset-top)] backdrop-blur">
          <div className="flex h-14 items-center gap-3 px-4 sm:px-6 md:h-16 lg:px-8">
            <div className="md:hidden">
              <MobileNav
                items={items}
                labels={{ open: m.nav.openMenu, close: m.nav.closeMenu, nav: m.nav.mainNavigation, soon: m.common.comingSoon }}
                header={logo}
                footer={
                  <div className="space-y-2">
                    {switcher}
                    <SignOutButton label={m.auth.signOut} className="w-full" />
                  </div>
                }
              />
            </div>
            <div className="min-w-0 flex-1 md:hidden">
              <p className="truncate text-sm font-semibold">{ctx.active.name}</p>
            </div>
            <div className="ml-auto flex items-center gap-1">
              <Link
                href="/notifications"
                aria-label={unread ? format(m.notifications.openUnread, { count: unread }) : m.notifications.open}
                className="relative inline-flex size-11 items-center justify-center rounded-full text-muted no-underline hover:bg-surface-muted hover:text-foreground hover:no-underline"
              >
                <BellIcon className="size-5" />
                {unread ? (
                  <span aria-hidden className="absolute top-1.5 right-1.5 flex min-w-[18px] items-center justify-center rounded-full bg-primary px-1 text-[11px] leading-[18px] font-semibold text-white" data-testid="unread-badge">
                    {unread > 99 ? '99+' : unread}
                  </span>
                ) : null}
              </Link>
              <UserMenu
                name={ctx.profile.displayName}
                email={ctx.user.email}
                initials={userInitials}
                labels={{ menu: m.nav.accountMenu, profile: m.nav.profile, businesses: m.nav.businesses, signOut: m.auth.signOut }}
              />
            </div>
          </div>
        </header>

        <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 pb-[max(env(safe-area-inset-bottom),1.5rem)] sm:px-6 lg:px-8 lg:py-8">
          {children}
        </main>
      </div>
    </div>
  );
}
