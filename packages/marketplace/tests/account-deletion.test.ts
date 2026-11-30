import { createSign, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  EbayPublicKeyCache, challengeResponse, normalizePem, notificationKeyFetcher, parseAccountDeletion, parseSignatureHeader,
  validVerificationToken, verifyNotification,
} from '../src/ebay/account-deletion';

describe('eBay account-deletion challenge', () => {
  it('hashes challengeCode + verificationToken + endpoint (SHA-256, hex)', () => {
    // Expected value computed independently (Python hashlib) for these sample inputs.
    expect(challengeResponse('a8628072-3d33-45ee-9004-bee86830a22d', '71745723-d031-455c-bfa5-f90d11b4f20a', 'https://www.testendpoint.com/webhook'))
      .toBe('a1d8c12dc8f31594e78e3f2c7032c34746144c28ffbdee1cd9cbd4fd2fc618c6');
  });

  it('validates the verification token format', () => {
    expect(validVerificationToken('short')).toBe(false);
    expect(validVerificationToken('a'.repeat(32))).toBe(true);
    expect(validVerificationToken('has space ' + 'a'.repeat(30))).toBe(false);
  });
});

describe('eBay notification signatures', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  // eBay delivers PEM sometimes on a single line — exercise normalisation.
  const pemOneLine = publicKey.export({ type: 'spki', format: 'pem' }).toString().replace(/\n/g, '');
  const body = JSON.stringify({
    metadata: { topic: 'MARKETPLACE_ACCOUNT_DELETION', schemaVersion: '1.0', deprecated: false },
    notification: { notificationId: 'n-1', eventDate: '2026-11-30T00:00:00Z', data: { username: 'Some_Seller', userId: 'u123', eiasToken: 'tok' } },
  });
  const sign = (payload: string) => createSign('sha1').update(payload).sign(privateKey).toString('base64');
  const header = (sig: string, kid = 'kid-1') => Buffer.from(JSON.stringify({ alg: 'ECDSA', kid, signature: sig, digest: 'SHA1' })).toString('base64');
  const keys = async (kid: string) => (kid === 'kid-1' ? { algorithm: 'ECDSA', digest: 'SHA1', key: pemOneLine } : null);

  it('accepts a valid signature and rejects tampering, unknown keys and malformed headers', async () => {
    expect(normalizePem(pemOneLine)).toContain('\n');
    expect(await verifyNotification(body, header(sign(body)), keys)).toBe(true);
    expect(await verifyNotification(body.replace('u123', 'u999'), header(sign(body)), keys)).toBe(false);
    expect(await verifyNotification(body, header(sign(body), 'kid-unknown'), keys)).toBe(false);
    expect(await verifyNotification(body, 'not-base64-json', keys)).toBe(false);
    expect(await verifyNotification(body, null, keys)).toBe(false);
    expect(parseSignatureHeader(header('x'))).toMatchObject({ alg: 'ECDSA', kid: 'kid-1' });
  });

  it('parses the deletion payload', () => {
    expect(parseAccountDeletion(JSON.parse(body))).toEqual({ notificationId: 'n-1', username: 'Some_Seller', userId: 'u123', eiasToken: 'tok' });
    expect(parseAccountDeletion({ metadata: { topic: 'OTHER' }, notification: {} })).toBeNull();
  });

  it('fetches public keys with an app token and caches them', async () => {
    let calls = 0;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls++;
      expect(url).toBe('https://api.example.test/commerce/notification/v1/public_key/kid-1');
      expect((init.headers as Record<string, string>).authorization).toBe('Bearer T');
      return new Response(JSON.stringify({ algorithm: 'ECDSA', digest: 'SHA1', key: pemOneLine }), { status: 200 });
    }) as unknown as typeof fetch;
    const cache = new EbayPublicKeyCache(notificationKeyFetcher({ baseUrl: 'https://api.example.test/', token: async () => 'T', fetchImpl }));
    expect((await cache.get('kid-1'))?.algorithm).toBe('ECDSA');
    await cache.get('kid-1');
    expect(calls).toBe(1);
  });
});
