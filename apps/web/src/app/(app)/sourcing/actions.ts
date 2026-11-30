'use server';

import { allowAction } from '@/lib/rate-limit';
import { decimalToMinor, recognizeGtin } from '@platform/retail';
import { redirect } from 'next/navigation';
import { can, getAppContext } from '@/lib/context';
import { classifyDbError, dbErrorKey, withUser } from '@/lib/db';
import { supportedMarkets } from '@/lib/retail';
import { addStoreSchema, recordPriceSchema, resolveCode } from '@/lib/sourcing';
import { zonedLocalToUtc } from '@/lib/time';
import { type FormState, fieldErrors, formValues } from '@/lib/validation';

class FieldError extends Error {
  constructor(readonly field: string, readonly key: string) {
    super(key);
  }
}

async function sourcingContext(form: FormData) {
  const ctx = await getAppContext();
  if (!ctx.active || String(form.get('businessId')) !== ctx.active.businessId) {
    return { error: { status: 'error', message: 'settings.staleBusiness' } as FormState };
  }
  if (!can(ctx, 'sourcing.write')) return { error: { status: 'error', message: 'common.noPermission' } as FormState };
  return { ctx, active: ctx.active };
}

export async function recordPrice(_prev: FormState, form: FormData): Promise<FormState> {
  const s = await sourcingContext(form);
  if ('error' in s) return s.error!;
  const { ctx, active } = s;
  if (!(await allowAction(ctx.user, 'price.record'))) return { status: 'error', message: 'common.rateLimited' };
  const raw = formValues(form);
  const parsed = recordPriceSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  const d = parsed.data;

  const observedAt = zonedLocalToUtc(d.observedAt, active.timezone);
  if (!observedAt) return { status: 'error', fieldErrors: { observedAt: ['sourcing.errors.observedInvalid'] }, values: raw };
  if (observedAt.getTime() > Date.now() + 5 * 60_000) {
    return { status: 'error', fieldErrors: { observedAt: ['sourcing.errors.observedFuture'] }, values: raw };
  }

  let productId: string;
  try {
    productId = await withUser(ctx.user, async (sql) => {
      const market = (await supportedMarkets(sql)).find((mk) => `${mk.slug}:${mk.country}` === d.market);
      if (!market) throw new FieldError('market', 'common.unknownError');

      const resolved = resolveCode(market.adapter, market.country, d.code, d.codeType);
      if (!resolved.ok) throw new FieldError('code', resolved.error);
      const match = resolved.match;

      const price = decimalToMinor(d.price, market.minorUnit);
      if (price === null) throw new FieldError('price', 'sourcing.errors.priceInvalid');
      const regular = d.regularPrice ? decimalToMinor(d.regularPrice, market.minorUnit) : null;
      if (d.regularPrice && regular === null) throw new FieldError('regularPrice', 'sourcing.errors.priceInvalid');

      let extraUpc: ReturnType<typeof recognizeGtin>[number] | undefined;
      if (d.extraUpc) {
        extraUpc = recognizeGtin(d.extraUpc)[0];
        if (!extraUpc) throw new FieldError('extraUpc', 'sourcing.errors.upcInvalid');
      }

      // Existing product? (A new one needs a name.)
      const existing =
        match.type === 'RETAILER_SKU'
          ? await sql.one<{ id: string }>(
              `select product_id as id from product_identifiers where id_type = 'RETAILER_SKU' and retailer_id = $1
                 and country_code = $2 and coalesce(scheme, '') = $3 and upper(value) = upper($4)`,
              [market.retailerId, market.country, match.scheme ?? '', match.value],
            )
          : await sql.one<{ id: string }>(
              'select product_id as id from product_identifiers where gtin14 = $1 and not is_restricted_circulation',
              [match.gtin14],
            );
      if (!existing && !d.title) throw new FieldError('title', 'sourcing.errors.titleRequired');

      const id = (await sql.one<{ id: string }>(
        `select register_product($1::identifier_type, $2, $3, $4, $5, $6, 'manual', $7) as id`,
        [match.type, match.value, d.title || null, d.brand || null, market.retailerId, market.country, match.scheme ?? null],
      ))!.id;

      if (extraUpc) {
        try {
          await sql.exec('savepoint upc');
          await sql.one('select add_product_identifier($1, $2::identifier_type, $3)', [id, extraUpc.type, extraUpc.value]);
          await sql.exec('release savepoint upc');
        } catch (err) {
          await sql.exec('rollback to savepoint upc');
          if (classifyDbError(err) === 'conflict') throw new FieldError('extraUpc', 'sourcing.errors.upcConflict');
          throw err;
        }
      }

      if (d.storeId) {
        const store = await sql.one('select 1 from retail_locations where id = $1 and retailer_id = $2 and country_code = $3', [
          d.storeId, market.retailerId, market.country,
        ]);
        if (!store) throw new FieldError('storeId', 'sourcing.errors.storeInvalid');
      }

      await sql.exec(
        `insert into product_prices (business_id, product_id, retailer_id, country_code, retail_location_id, currency_code,
           price_minor, regular_price_minor, price_type, stock_status, quantity_seen, source_type, submitted_by,
           observed_at, notes)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'user_submitted', $12, $13, $14)`,
        [
          active.businessId, id, market.retailerId, market.country, d.storeId || null, market.currency,
          price.toString(), regular?.toString() ?? null, d.priceType,
          d.shelfStock === 'not_checked' ? 'unknown' : d.shelfStock,
          d.quantitySeen === '' ? null : Number(d.quantitySeen),
          ctx.user.id, observedAt, d.notes || null,
        ],
      );
      return id;
    });
  } catch (err) {
    if (err instanceof FieldError) return { status: 'error', fieldErrors: { [err.field]: [err.key] }, values: raw };
    const kind = classifyDbError(err);
    if (kind === 'unknown') console.error('record price failed', err);
    return { status: 'error', message: dbErrorKey(kind), values: raw };
  }
  redirect(`/sourcing/products/${productId}?notice=price-recorded`);
}

export async function addStore(_prev: FormState, form: FormData): Promise<FormState> {
  const s = await sourcingContext(form);
  if ('error' in s) return s.error!;
  const { ctx, active } = s;
  if (!(await allowAction(ctx.user, 'store.add'))) return { status: 'error', message: 'common.rateLimited' };
  const raw = formValues(form);
  const parsed = addStoreSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  const d = parsed.data;

  try {
    await withUser(ctx.user, async (sql) => {
      const market = (await supportedMarkets(sql)).find((mk) => `${mk.slug}:${mk.country}` === d.market);
      if (!market) throw new FieldError('market', 'common.unknownError');
      const storeNumber = market.adapter.parseStoreNumber(d.storeNumber);
      if (!storeNumber) throw new FieldError('storeNumber', 'sourcing.storeErrors.numberInvalid');
      const postalOk = (await sql.one<{ ok: boolean }>('select app.is_valid_postal_code($1, $2) as ok', [market.country, d.postalCode]))!.ok;
      if (!postalOk) throw new FieldError('postalCode', 'sourcing.storeErrors.postalInvalid');
      const tzOk = Intl.supportedValuesOf('timeZone').includes(d.storeTimezone) || d.storeTimezone === 'UTC';
      if (!tzOk) throw new FieldError('storeTimezone', 'validation.timezoneRequired');

      const address = (await sql.one<{ id: string }>(
        `insert into addresses (business_id, country_code, address_line1, locality, administrative_area, postal_code, timezone)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [active.businessId, market.country, d.addressLine1, d.city, d.region || null, d.postalCode || null, d.storeTimezone],
      ))!.id;
      try {
        await sql.exec('savepoint store');
        await sql.exec(
          `insert into retail_locations (business_id, retailer_id, country_code, external_store_id, name, address_id, timezone)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [active.businessId, market.retailerId, market.country, storeNumber, d.storeName, address, d.storeTimezone],
        );
      } catch (err) {
        await sql.exec('rollback to savepoint store');
        if (classifyDbError(err) === 'conflict') throw new FieldError('storeNumber', 'sourcing.storeErrors.duplicate');
        throw err;
      }
    });
  } catch (err) {
    if (err instanceof FieldError) return { status: 'error', fieldErrors: { [err.field]: [err.key] }, values: raw };
    const kind = classifyDbError(err);
    if (kind === 'unknown') console.error('add store failed', err);
    return { status: 'error', message: dbErrorKey(kind), values: raw };
  }
  redirect('/sourcing/stores?notice=store-added');
}
