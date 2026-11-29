import Link from 'next/link';
import { ChevronDownIcon } from '@/components/ui/icons';
import { Avatar } from '@/components/ui/misc';
import { SignOutButton } from './sign-out-button';

/** Account dropdown built on <details>, so it works without JavaScript. */
export function UserMenu({
  name,
  email,
  initials,
  labels,
}: {
  name: string | null;
  email: string;
  initials: string;
  labels: { menu: string; profile: string; businesses: string; signOut: string };
}) {
  return (
    <details className="group relative">
      <summary
        aria-label={labels.menu}
        className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg px-2 hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden"
      >
        <Avatar initials={initials} size="sm" />
        <span className="hidden max-w-40 truncate text-sm font-medium lg:inline">{name ?? email}</span>
        <ChevronDownIcon className="size-4 text-muted transition-transform group-open:rotate-180" />
      </summary>
      <div className="absolute right-0 z-40 mt-2 w-64 rounded-xl border border-border bg-surface p-1.5 shadow-lg">
        <div className="border-b border-border px-3 pt-1.5 pb-2.5">
          <p className="truncate text-sm font-medium">{name ?? email}</p>
          <p className="truncate text-xs text-muted">{email}</p>
        </div>
        <div className="py-1">
          <Link href="/settings/profile" className="flex min-h-11 items-center rounded-lg px-3 text-sm text-foreground no-underline hover:bg-surface-muted hover:no-underline">
            {labels.profile}
          </Link>
          <Link href="/businesses" className="flex min-h-11 items-center rounded-lg px-3 text-sm text-foreground no-underline hover:bg-surface-muted hover:no-underline">
            {labels.businesses}
          </Link>
        </div>
        <div className="border-t border-border pt-1">
          <SignOutButton label={labels.signOut} className="w-full" />
        </div>
      </div>
    </details>
  );
}
