import 'server-only';
import { z } from 'zod';

const schema = z.object({
  APP_URL: z.url(),
  SUPABASE_URL: z.url(),
  SUPABASE_ANON_KEY: z.string().min(20),
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//),
  BRAND_ID: z.string().optional(),
  // eBay (optional — without credentials the app reports eBay as not connected)
  EBAY_CLIENT_ID: z.string().min(1).optional(),
  EBAY_CLIENT_SECRET: z.string().min(1).optional(),
  EBAY_ENVIRONMENT: z.enum(['production', 'sandbox']).default('production'),
  /** Test-only override of the eBay API host. */
  EBAY_API_BASE_URL: z.url().optional(),
  EBAY_DAILY_CALLS_PER_BUSINESS: z.coerce.number().int().positive().default(200),
  EBAY_REFRESH_MIN_AGE_MINUTES: z.coerce.number().int().nonnegative().default(360),
  /** eBay Marketplace Account Deletion: token and the exact endpoint URL registered with eBay. */
  EBAY_VERIFICATION_TOKEN: z.string().regex(/^[A-Za-z0-9_-]{32,80}$/).optional(),
  EBAY_DELETION_ENDPOINT_URL: z.url().optional(),
  /** Key for hashing marketplace seller ids (required when eBay is configured). */
  MARKETPLACE_HASH_KEY: z.string().min(16).optional(),
});

export type Env = z.infer<typeof schema>;
let cached: Env | undefined;

/** Validated server environment. Parsed lazily so `next build` does not need secrets. */
export function getEnv(): Env {
  if (!cached) {
    const parsed = schema.safeParse(process.env);
    if (!parsed.success) {
      const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
      throw new Error(`Invalid or missing environment variables: ${fields}. See apps/web/.env.example.`);
    }
    cached = parsed.data;
  }
  return cached;
}
