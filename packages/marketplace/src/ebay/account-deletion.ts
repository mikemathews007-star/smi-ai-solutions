/**
 * eBay Marketplace Account Deletion notifications — required before eBay issues
 * production API keys (https://developer.ebay.com/marketplace-account-deletion).
 *
 *  - GET  ?challenge_code=…  → { challengeResponse: hex(SHA-256(challengeCode + verificationToken + endpointUrl)) }
 *    (official docs: hash of the three values; order per eBay's sample code).
 *  - POST notification       → verify the `x-ebay-signature` header, then erase what we hold
 *    about that eBay user. The header is base64 JSON {alg, kid, signature, digest}; the
 *    public key is fetched by kid from the Notification API (GET /commerce/notification/v1/public_key/{kid}).
 *    Signature format per third-party guides and the Notification API schema — confirm in
 *    eBay's sandbox before production (see MARKETPLACES.md).
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';

export function challengeResponse(challengeCode: string, verificationToken: string, endpointUrl: string): string {
  return createHash('sha256').update(challengeCode).update(verificationToken).update(endpointUrl).digest('hex');
}

/** eBay: 32–80 characters, alphanumeric, underscore and hyphen. */
export function validVerificationToken(token: string | undefined): token is string {
  return Boolean(token && /^[A-Za-z0-9_-]{32,80}$/.test(token));
}

const signatureHeaderSchema = z.object({
  alg: z.string(),
  kid: z.string().min(1).max(200),
  signature: z.string().min(1),
  digest: z.string(),
});
export type SignatureHeader = z.infer<typeof signatureHeaderSchema>;

export function parseSignatureHeader(header: string | null | undefined): SignatureHeader | null {
  if (!header) return null;
  try {
    const parsed = signatureHeaderSchema.safeParse(JSON.parse(Buffer.from(header, 'base64').toString('utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export interface EbayPublicKey {
  algorithm: string; // e.g. "ECDSA"
  digest: string; // e.g. "SHA1"
  key: string; // PEM, possibly without line breaks
}

/** Normalises eBay's PEM (sometimes delivered on one line) for node:crypto. */
export function normalizePem(key: string): string {
  const body = key.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, '').replace(/\s+/g, '');
  return `-----BEGIN PUBLIC KEY-----\n${body.match(/.{1,64}/g)!.join('\n')}\n-----END PUBLIC KEY-----\n`;
}

const DIGESTS: Record<string, string> = { SHA1: 'sha1', SHA256: 'sha256', 'SHA-256': 'sha256', SHA384: 'sha384', SHA512: 'sha512' };

/** True only for a well-formed header whose ECDSA signature over the raw body verifies. */
export async function verifyNotification(
  rawBody: string | Buffer,
  header: string | null | undefined,
  getPublicKey: (kid: string) => Promise<EbayPublicKey | null>,
): Promise<boolean> {
  const sig = parseSignatureHeader(header);
  if (!sig || sig.alg.toUpperCase() !== 'ECDSA') return false;
  const key = await getPublicKey(sig.kid);
  if (!key || key.algorithm.toUpperCase() !== 'ECDSA') return false;
  const digest = DIGESTS[(key.digest || sig.digest).toUpperCase()];
  if (!digest) return false;
  try {
    return verify(digest, Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody), createPublicKey(normalizePem(key.key)), Buffer.from(sig.signature, 'base64'));
  } catch {
    return false;
  }
}

/** Caches public keys by kid (eBay recommends caching; keys rotate rarely). */
export class EbayPublicKeyCache {
  private cache = new Map<string, { key: EbayPublicKey; until: number }>();
  constructor(
    private readonly fetchKey: (kid: string) => Promise<EbayPublicKey | null>,
    private readonly ttlMs = 60 * 60 * 1000,
    private readonly now = () => Date.now(),
  ) {}

  async get(kid: string): Promise<EbayPublicKey | null> {
    const hit = this.cache.get(kid);
    if (hit && hit.until > this.now()) return hit.key;
    const key = await this.fetchKey(kid);
    if (key) this.cache.set(kid, { key, until: this.now() + this.ttlMs });
    return key;
  }
}

const payloadSchema = z.object({
  metadata: z.object({ topic: z.literal('MARKETPLACE_ACCOUNT_DELETION') }).passthrough(),
  notification: z.object({
    notificationId: z.string().min(1).max(200),
    eventDate: z.string().optional(),
    data: z.object({
      username: z.string().min(1).max(200),
      userId: z.string().min(1).max(200),
      eiasToken: z.string().max(500).optional(),
    }),
  }).passthrough(),
});
export type AccountDeletion = { notificationId: string; username: string; userId: string; eiasToken?: string };

export function parseAccountDeletion(body: unknown): AccountDeletion | null {
  const p = payloadSchema.safeParse(body);
  if (!p.success) return null;
  return { notificationId: p.data.notification.notificationId, ...p.data.notification.data };
}

/** Fetches a public key from the Notification API with an application token. */
export function notificationKeyFetcher(o: { baseUrl: string; token: () => Promise<string | null>; fetchImpl?: typeof fetch }) {
  const f = o.fetchImpl ?? fetch;
  return async (kid: string): Promise<EbayPublicKey | null> => {
    const token = await o.token();
    if (!token) return null;
    const res = await f(`${o.baseUrl.replace(/\/$/, '')}/commerce/notification/v1/public_key/${encodeURIComponent(kid)}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    });
    if (!res.ok) return null;
    const j = (await res.json()) as Partial<EbayPublicKey>;
    return j.key && j.algorithm ? { algorithm: j.algorithm, digest: j.digest ?? 'SHA1', key: j.key } : null;
  };
}
