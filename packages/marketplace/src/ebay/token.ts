// OAuth client-credentials ("application") token for eBay Buy APIs.
// Credentials stay server-side; the token is cached until shortly before expiry.
import { type ResilientHttpClient, type Result, fail, ok } from '@platform/retail';

export const EBAY_BASE_SCOPE = 'https://api.ebay.com/oauth/api_scope';
export const EBAY_INSIGHTS_SCOPE = 'https://api.ebay.com/oauth/api_scope/buy.marketplace.insights';

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  token_type?: string;
}

export class EbayAppToken {
  private cached: { token: string; expiresAt: number; scopes: string } | null = null;

  constructor(
    private readonly http: ResilientHttpClient,
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly now: () => number = Date.now,
  ) {}

  async get(scopes: string[] = [EBAY_BASE_SCOPE]): Promise<Result<string>> {
    const key = scopes.join(' ');
    if (this.cached && this.cached.scopes === key && this.cached.expiresAt > this.now()) return ok(this.cached.token);
    const basic = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64');
    const r = await this.http.postForm<TokenResponse>(
      '/identity/v1/oauth2/token',
      { grant_type: 'client_credentials', scope: key },
      { operation: 'oauth.app_token', headers: { authorization: `Basic ${basic}` } },
    );
    if (!r.ok) return r;
    const { access_token, expires_in } = r.value;
    if (!access_token || !expires_in) return fail('parse_error', 'eBay token response was missing fields');
    // Refresh one minute early.
    this.cached = { token: access_token, expiresAt: this.now() + (expires_in - 60) * 1000, scopes: key };
    return ok(access_token);
  }
}
