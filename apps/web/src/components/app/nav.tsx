'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/components/ui/cn';
import { BoxIcon, BuildingIcon, CalculatorIcon, ChartIcon, EyeIcon, HomeIcon, SearchIcon, SettingsIcon, TagIcon } from '@/components/ui/icons';

const ICONS = { chart: ChartIcon, calculator: CalculatorIcon, home: HomeIcon, search: SearchIcon, box: BoxIcon, tag: TagIcon, eye: EyeIcon, settings: SettingsIcon, building: BuildingIcon };
export type IconName = keyof typeof ICONS;

export interface NavItem {
  label: string;
  icon: IconName;
  /** Omitted for features that are not built yet (rendered as "Soon"). */
  href?: string;
  /** Prefix that marks the item active (defaults to href). */
  match?: string;
}

export function NavLinks({ items, soonLabel, onNavigate }: { items: NavItem[]; soonLabel: string; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <ul className="space-y-0.5">
      {items.map((item) => {
        const Icon = ICONS[item.icon];
        const match = item.match ?? item.href;
        const active = Boolean(match && (pathname === match || pathname.startsWith(`${match}/`)));
        const inner = (
          <>
            <Icon className={cn('size-5 shrink-0', active ? 'text-primary' : 'text-muted')} />
            <span className="flex-1 truncate">{item.label}</span>
            {!item.href ? (
              <span className="rounded-full bg-surface-muted px-2 py-0.5 text-[11px] font-medium text-muted">{soonLabel}</span>
            ) : null}
          </>
        );
        const cls = 'flex min-h-11 items-center gap-3 rounded-lg px-3 text-[15px] font-medium no-underline hover:no-underline';
        return (
          <li key={item.label}>
            {item.href ? (
              <Link
                href={item.href}
                onClick={onNavigate}
                aria-current={active ? 'page' : undefined}
                className={cn(cls, active ? 'bg-primary-subtle text-primary' : 'text-foreground hover:bg-surface-muted')}
              >
                {inner}
              </Link>
            ) : (
              <span className={cn(cls, 'cursor-default text-muted')} aria-disabled="true">
                {inner}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
