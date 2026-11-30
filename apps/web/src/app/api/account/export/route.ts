import { buildAccountExport } from '@/lib/account-export';
import { getAuthUser } from '@/lib/auth';
import { allowAction } from '@/lib/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Download of the signed-in user's data (JSON). */
export async function GET(): Promise<Response> {
  const user = await getAuthUser();
  if (!user) return new Response('authentication required', { status: 401 });
  if (!(await allowAction(user, 'account.export'))) return new Response('too many requests', { status: 429, headers: { 'retry-after': '3600' } });
  const data = await buildAccountExport(user);
  const body = JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2);
  return new Response(body, {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="account-export-${new Date().toISOString().slice(0, 10)}.json"`,
      'cache-control': 'no-store',
    },
  });
}
