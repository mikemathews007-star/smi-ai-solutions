import {
  EbayPublicKeyCache, challengeResponse, notificationKeyFetcher, parseAccountDeletion, sellerRef, verifyNotification,
} from '@platform/marketplace';
import { getEnv } from '@/lib/env';
import { withServerClient } from '@/lib/db';
import { ebay } from '@/lib/marketplace';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * eBay Marketplace Account Deletion endpoint (see packages/marketplace/src/ebay/account-deletion.ts).
 * Disabled (404) until EBAY_VERIFICATION_TOKEN and EBAY_DELETION_ENDPOINT_URL are set.
 */
function config() {
  const env = getEnv();
  if (!env.EBAY_VERIFICATION_TOKEN || !env.EBAY_DELETION_ENDPOINT_URL) return null;
  return { token: env.EBAY_VERIFICATION_TOKEN, endpoint: env.EBAY_DELETION_ENDPOINT_URL, hashKey: env.MARKETPLACE_HASH_KEY };
}

let keys: EbayPublicKeyCache | undefined;
function keyCache() {
  const adapter = ebay();
  keys ??= new EbayPublicKeyCache(notificationKeyFetcher({ baseUrl: adapter.apiBaseUrl, token: () => adapter.appToken() }));
  return keys;
}

export async function GET(req: Request): Promise<Response> {
  const c = config();
  if (!c) return new Response('not configured', { status: 404 });
  const code = new URL(req.url).searchParams.get('challenge_code');
  if (!code || code.length > 200) return new Response('missing challenge_code', { status: 400 });
  return Response.json({ challengeResponse: challengeResponse(code, c.token, c.endpoint) });
}

export async function POST(req: Request): Promise<Response> {
  const c = config();
  if (!c || !c.hashKey) return new Response('not configured', { status: 404 });
  const raw = await req.text();
  if (raw.length > 64_000) return new Response('payload too large', { status: 413 });
  if (!(await verifyNotification(raw, req.headers.get('x-ebay-signature'), (kid) => keyCache().get(kid)))) {
    return new Response('invalid signature', { status: 412 });
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response('invalid json', { status: 400 });
  }
  const deletion = parseAccountDeletion(body);
  if (!deletion) return new Response('unsupported notification', { status: 400 });
  const hash = sellerRef(deletion.username, c.hashKey)!;
  try {
    await withServerClient(async (client) => {
      await client.query('begin');
      try {
        await client.query('set local role marketplace_writer');
        const fresh = await client.query(
          'insert into ebay_account_deletions (notification_id, seller_ref_hash) values ($1, $2) on conflict (notification_id) do nothing returning notification_id',
          [deletion.notificationId, hash],
        );
        if (fresh.rowCount) {
          const { rows: [r] } = await client.query<{ listings_removed: number; connections_removed: number }>(
            'select * from app.ebay_forget_user($1, $2)',
            [hash, [deletion.userId, deletion.username]],
          );
          await client.query(
            'update ebay_account_deletions set listings_removed = $2, connections_removed = $3, processed_at = now() where notification_id = $1',
            [deletion.notificationId, r?.listings_removed ?? 0, r?.connections_removed ?? 0],
          );
        }
        await client.query('commit');
      } catch (err) {
        await client.query('rollback').catch(() => {});
        throw err;
      }
    });
  } catch (err) {
    console.error('eBay account deletion failed', deletion.notificationId, err);
    return new Response('processing failed', { status: 500 }); // eBay retries
  }
  return new Response(null, { status: 204 });
}
