// Mapping the seller's OWN eBay orders (Sell Fulfillment API) and fees (Sell
// Finances API) to platform sales. Requires the seller's OAuth consent; field
// names follow eBay's published specifications (sell_fulfillment_v1,
// sell_finances_v1). Used by the planned account sync.
import { decimalToMinor } from '@platform/retail';

type Amount = { value?: string; currency?: string } | undefined;

export interface FulfillmentOrder {
  orderId?: string;
  creationDate?: string;
  pricingSummary?: { priceSubtotal?: Amount; deliveryCost?: Amount; tax?: Amount; total?: Amount };
  totalMarketplaceFee?: Amount;
  lineItems?: Array<{ lineItemId?: string; legacyItemId?: string; sku?: string; title?: string; quantity?: number; lineItemCost?: Amount }>;
}

export interface FinancesTransaction {
  orderId?: string;
  transactionType?: string;
  totalFeeAmount?: Amount;
  orderLineItems?: Array<{ lineItemId?: string; marketplaceFees?: Array<{ feeType?: string; amount?: Amount }> }>;
}

export interface ActualSale {
  kind: 'user_actual_sale';
  externalOrderId: string;
  soldAt: Date;
  currency: string;
  itemSubtotalMinor: bigint;
  shippingChargedMinor: bigint;
  taxCollectedMinor: bigint;
  marketplaceFeesMinor: bigint;
  /** true when fees come from Finances (what eBay actually charged). */
  feesAreActual: boolean;
  lines: Array<{ externalLineId: string | null; sku: string | null; title: string | null; quantity: number; unitPriceMinor: bigint }>;
}

const m = (a: Amount, currency: string): bigint => {
  if (!a?.value) return 0n;
  if (a.currency && a.currency !== currency) throw new Error(`mixed currencies in order (${a.currency} vs ${currency})`);
  const v = decimalToMinor(a.value.replace(/^-/, ''), 2);
  if (v === null) throw new Error(`invalid amount ${a.value}`);
  return v;
};

/**
 * Builds an actual sale from an order and (optionally) its Finances
 * transactions. Finances fees, when present, replace the order's fee summary
 * and mark the fees as actual.
 */
export function mapEbayOrder(order: FulfillmentOrder, finances: FinancesTransaction[] = []): ActualSale {
  if (!order.orderId || !order.creationDate) throw new Error('order is missing id or creation date');
  const currency = order.pricingSummary?.total?.currency ?? order.pricingSummary?.priceSubtotal?.currency;
  if (!currency) throw new Error('order has no currency');
  const sales = finances.filter((t) => t.orderId === order.orderId && t.transactionType === 'SALE');
  const financeFees = sales.reduce((acc, t) => acc + m(t.totalFeeAmount, currency), 0n);
  return {
    kind: 'user_actual_sale',
    externalOrderId: order.orderId,
    soldAt: new Date(order.creationDate),
    currency,
    itemSubtotalMinor: m(order.pricingSummary?.priceSubtotal, currency),
    shippingChargedMinor: m(order.pricingSummary?.deliveryCost, currency),
    taxCollectedMinor: m(order.pricingSummary?.tax, currency),
    marketplaceFeesMinor: sales.length ? financeFees : m(order.totalMarketplaceFee, currency),
    feesAreActual: sales.length > 0,
    lines: (order.lineItems ?? []).map((li) => {
      const qty = li.quantity ?? 1;
      const cost = m(li.lineItemCost, currency);
      return { externalLineId: li.lineItemId ?? null, sku: li.sku ?? null, title: li.title ?? null, quantity: qty, unitPriceMinor: qty > 0 ? cost / BigInt(qty) : cost };
    }),
  };
}
