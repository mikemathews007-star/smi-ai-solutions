import 'server-only';
import { type DbUser, withUser } from '@/lib/db';

/**
 * Per-user limits for write actions (QA-08): [max requests, window in seconds].
 * Generous for real use; they stop scripted abuse. Enforced in the database
 * (public.hit_rate_limit) so they hold across server instances.
 */
export const RATE_LIMITS = {
  'price.record': [120, 3600],
  'store.add': [30, 3600],
  'purchase.record': [120, 3600],
  'sale.record': [240, 3600],
  'member.invite': [30, 3600],
  'discovery.submit': [30, 3600],
  'discovery.report': [60, 3600],
  'watch.add': [120, 3600],
  'calc.save': [120, 3600],
  'business.create': [10, 86400],
  'billing.change': [20, 3600],
  'account.export': [10, 3600],
} as const satisfies Record<string, readonly [number, number]>;

export type RateBucket = keyof typeof RATE_LIMITS;

/** True if the user may perform the action now (and counts this attempt). */
export async function allowAction(user: DbUser, bucket: RateBucket): Promise<boolean> {
  const [limit, window] = RATE_LIMITS[bucket];
  return withUser(user, async (sql) => Boolean((await sql.one<{ ok: boolean }>('select public.hit_rate_limit($1, $2, $3) as ok', [bucket, limit, window]))?.ok));
}
