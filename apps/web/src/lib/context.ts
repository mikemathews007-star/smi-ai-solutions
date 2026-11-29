import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { type DbUser, withUser } from '@/lib/db';
import { requireAuthUser } from '@/lib/auth';

export const ACTIVE_BUSINESS_COOKIE = 'active_business';

export interface Profile {
  id: string;
  email: string;
  displayName: string | null;
  locale: string;
  timezone: string;
  preferredCurrency: string | null;
  homeCountry: string | null;
  onboardingCompletedAt: Date | null;
}

export type Role = 'owner' | 'admin' | 'manager' | 'member' | 'viewer';

export interface Membership {
  businessId: string;
  name: string;
  kind: 'individual' | 'business';
  role: Role;
  baseCurrency: string;
  homeCountry: string;
  timezone: string;
  defaultLocale: string;
}

export interface AppContext {
  user: DbUser;
  profile: Profile | null;
  memberships: Membership[];
  active: Membership | null;
  permissions: ReadonlySet<string>;
  locale: string;
}

/** Everything a signed-in page needs, loaded once per request under RLS. */
export const getAppContext = cache(async (): Promise<AppContext> => {
  const user = await requireAuthUser();
  const wanted = (await cookies()).get(ACTIVE_BUSINESS_COOKIE)?.value;

  return withUser(user, async (sql) => {
    const profile = await sql.one<Profile>(
      `select id, email::text, display_name as "displayName", locale, timezone,
              preferred_currency as "preferredCurrency", home_country as "homeCountry",
              onboarding_completed_at as "onboardingCompletedAt"
       from users where id = $1`,
      [user.id],
    );
    const memberships = await sql.query<Membership>(
      `select b.id as "businessId", b.name, b.kind, m.role, b.base_currency as "baseCurrency",
              b.home_country as "homeCountry", b.timezone, b.default_locale as "defaultLocale"
       from business_memberships m
       join businesses b on b.id = m.business_id
       where m.user_id = $1 and m.status = 'active' and b.deleted_at is null
       order by b.created_at`,
      [user.id],
    );
    // The cookie is only a preference: it is honoured only if RLS shows the user
    // is an active member of that business.
    const active = memberships.find((m) => m.businessId === wanted) ?? memberships[0] ?? null;
    const permissions = active
      ? new Set(
          (await sql.query<{ permission: string }>('select permission from role_permissions where role = $1', [active.role])).map(
            (r) => r.permission,
          ),
        )
      : new Set<string>();
    return { user, profile: profile ?? null, memberships, active, permissions, locale: profile?.locale ?? 'en-US' };
  });
});

export type OnboardedContext = AppContext & { profile: Profile; active: Membership };

/** For pages inside the app shell: signed in AND onboarded, else redirect. */
export async function requireOnboarded(): Promise<OnboardedContext> {
  const ctx = await getAppContext();
  if (!ctx.profile?.onboardingCompletedAt || !ctx.active) redirect('/onboarding');
  return ctx as OnboardedContext;
}

export function can(ctx: AppContext, permission: string): boolean {
  return ctx.permissions.has(permission);
}
