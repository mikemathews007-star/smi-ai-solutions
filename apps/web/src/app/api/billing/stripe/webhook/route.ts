import { HANDLED_EVENTS, type Stripe, StripeBilling, createStripeClient, mapInvoice, mapSubscription } from '@platform/billing/stripe';
import type pg from 'pg';
import { billingMode, withBillingWriter } from '@/lib/billing';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Stripe webhook endpoint. Billing state changes ONLY through here (signed by
 * Stripe), never through client input. Each event id is processed once; older
 * events than the last one applied to a subscription are ignored.
 */
export async function POST(req: Request): Promise<Response> {
  const { mode } = billingMode();
  if (mode !== 'stripe_test' && mode !== 'stripe_live') return new Response('billing not enabled', { status: 404 });
  const secret = process.env.STRIPE_WEBHOOK_SECRET!;
  const signature = req.headers.get('stripe-signature');
  if (!signature) return new Response('missing signature', { status: 400 });
  const payload = await req.text();
  let event: Stripe.Event;
  try {
    event = new StripeBilling(createStripeClient(process.env.STRIPE_SECRET_KEY!)).verify(payload, signature, secret);
  } catch {
    return new Response('invalid signature', { status: 400 });
  }
  // A test-mode deployment never accepts live events and vice versa.
  if (event.livemode !== (mode === 'stripe_live')) return new Response('wrong mode', { status: 400 });
  if (!(HANDLED_EVENTS as readonly string[]).includes(event.type)) return Response.json({ received: true, ignored: true });

  try {
    await withBillingWriter(async (c) => {
      const fresh = await c.query("insert into stripe_events (id, type) values ($1, $2) on conflict (id) do nothing returning id", [event.id, event.type]);
      if (!fresh.rowCount) return; // already processed
      await apply(c, event);
      await c.query('update stripe_events set processed_at = now() where id = $1', [event.id]);
    });
  } catch (err) {
    console.error('stripe webhook failed', event.type, event.id, err);
    return new Response('processing failed', { status: 500 }); // Stripe retries
  }
  return Response.json({ received: true });
}

async function businessForCustomer(c: pg.PoolClient, customer: string | null): Promise<string | null> {
  if (!customer) return null;
  const { rows } = await c.query<{ id: string }>('select business_id as id from billing_accounts where stripe_customer_id = $1', [customer]);
  return rows[0]?.id ?? null;
}

async function apply(c: pg.PoolClient, event: Stripe.Event): Promise<void> {
  const at = new Date(event.created * 1000);
  if (event.type === 'checkout.session.completed') {
    const s = event.data.object as Stripe.Checkout.Session;
    const businessId = s.client_reference_id ?? s.metadata?.business_id;
    const customer = typeof s.customer === 'string' ? s.customer : s.customer?.id;
    if (!businessId || !customer) return;
    const exists = await c.query('select 1 from businesses where id = $1', [businessId]);
    if (!exists.rowCount) return;
    await c.query(
      `insert into billing_accounts (business_id, stripe_customer_id, billing_email) values ($1, $2, $3)
       on conflict (business_id) do update set stripe_customer_id = excluded.stripe_customer_id, billing_email = excluded.billing_email`,
      [businessId, customer, s.customer_details?.email ?? null],
    );
    return;
  }
  if (event.type.startsWith('customer.subscription.')) {
    const row = mapSubscription(event.data.object as Stripe.Subscription);
    const businessId = row.businessId ?? (await businessForCustomer(c, row.stripeCustomerId));
    if (!businessId) throw new Error(`no business for subscription ${row.stripeSubscriptionId}`);
    const { rows: [price] } = await c.query<{ id: string; plan: string }>('select id, plan_code as plan from plan_prices where stripe_price_id = $1', [row.stripePriceId]);
    if (!price) throw new Error(`unknown Stripe price ${row.stripePriceId}`);
    const { rows: [existing] } = await c.query<{ id: string; last: Date | null; pendingPrice: string | null }>(
      'select id, last_stripe_event_at as last, pending_plan_price_id as "pendingPrice" from subscriptions where stripe_subscription_id = $1',
      [row.stripeSubscriptionId],
    );
    if (existing?.last && existing.last > at) return; // out of order
    const pendingDone = existing?.pendingPrice === price.id;
    const vals = [
      businessId, price.plan, price.id, row.status, row.currency, row.trialEndsAt, row.currentPeriodStart, row.currentPeriodEnd,
      row.cancelAtPeriodEnd, row.canceledAt, row.stripeSubscriptionId, row.scheduleId, row.livemode, event.id, at,
    ];
    if (existing) {
      await c.query(
        `update subscriptions set plan_code = $2, plan_price_id = $3, status = $4, currency_code = $5, trial_ends_at = $6,
           current_period_start = $7, current_period_end = $8, cancel_at_period_end = $9, canceled_at = $10,
           stripe_schedule_id = $12, livemode = $13, last_stripe_event_id = $14, last_stripe_event_at = $15
           ${pendingDone || !row.scheduleId ? ', pending_plan_code = null, pending_plan_price_id = null, pending_change_at = null' : ''}
         where id = $16`,
        [...vals, existing.id],
      );
    } else {
      await c.query(
        `insert into subscriptions (business_id, plan_code, plan_price_id, status, currency_code, trial_ends_at, current_period_start,
           current_period_end, cancel_at_period_end, canceled_at, stripe_subscription_id, stripe_schedule_id, livemode,
           last_stripe_event_id, last_stripe_event_at, provider)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'stripe')`,
        vals,
      );
    }
    await c.query(
      `insert into billing_accounts (business_id, stripe_customer_id) values ($1, $2)
       on conflict (business_id) do update set stripe_customer_id = excluded.stripe_customer_id`,
      [businessId, row.stripeCustomerId],
    );
    return;
  }
  if (event.type.startsWith('invoice.')) {
    const inv = mapInvoice(event.data.object as Stripe.Invoice);
    const businessId = await businessForCustomer(c, inv.stripeCustomerId);
    if (!businessId) throw new Error(`no business for invoice ${inv.providerInvoiceId}`);
    const { rows: [sub] } = await c.query<{ id: string }>('select id from subscriptions where stripe_subscription_id = $1', [inv.stripeSubscriptionId]);
    await c.query(
      `insert into billing_invoices (business_id, subscription_id, provider, provider_invoice_id, number, status, currency_code,
         amount_due_minor, amount_paid_minor, tax_minor, period_start, period_end, hosted_invoice_url, invoice_pdf_url, livemode, issued_at, paid_at)
       values ($1, $2, 'stripe', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       on conflict (provider, provider_invoice_id) do update set status = excluded.status, number = excluded.number,
         amount_due_minor = excluded.amount_due_minor, amount_paid_minor = excluded.amount_paid_minor, tax_minor = excluded.tax_minor,
         hosted_invoice_url = excluded.hosted_invoice_url, invoice_pdf_url = excluded.invoice_pdf_url, paid_at = excluded.paid_at`,
      [
        businessId, sub?.id ?? null, inv.providerInvoiceId, inv.number, inv.status, inv.currency, inv.amountDueMinor.toString(),
        inv.amountPaidMinor.toString(), inv.taxMinor?.toString() ?? null, inv.periodStart, inv.periodEnd, inv.hostedInvoiceUrl,
        inv.invoicePdfUrl, inv.livemode, inv.issuedAt, inv.paidAt,
      ],
    );
  }
}
