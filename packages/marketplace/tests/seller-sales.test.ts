import { describe, expect, it } from 'vitest';
import { mapEbayOrder } from '../src/ebay/seller-sales';

// SYNTHETIC orders shaped per eBay Sell Fulfillment / Finances specifications.
const order = {
  orderId: '01-00000-00001',
  creationDate: '2026-11-20T15:00:00.000Z',
  pricingSummary: {
    priceSubtotal: { value: '120.00', currency: 'USD' },
    deliveryCost: { value: '9.99', currency: 'USD' },
    tax: { value: '9.90', currency: 'USD' },
    total: { value: '139.89', currency: 'USD' },
  },
  totalMarketplaceFee: { value: '17.11', currency: 'USD' },
  lineItems: [{ lineItemId: 'L1', sku: 'SKU-1', title: 'SYNTHETIC ITEM', quantity: 2, lineItemCost: { value: '120.00', currency: 'USD' } }],
};

describe('mapEbayOrder (user actual sales)', () => {
  it('uses the order fee summary when Finances data is absent', () => {
    expect(mapEbayOrder(order)).toMatchObject({
      kind: 'user_actual_sale', externalOrderId: '01-00000-00001', itemSubtotalMinor: 12000n, shippingChargedMinor: 999n,
      taxCollectedMinor: 990n, marketplaceFeesMinor: 1711n, feesAreActual: false,
      lines: [{ quantity: 2, unitPriceMinor: 6000n, sku: 'SKU-1' }],
    });
  });

  it('prefers actual fees from Finances transactions', () => {
    const s = mapEbayOrder(order, [
      { orderId: '01-00000-00001', transactionType: 'SALE', totalFeeAmount: { value: '17.40', currency: 'USD' } },
      { orderId: 'other', transactionType: 'SALE', totalFeeAmount: { value: '99.00', currency: 'USD' } },
    ]);
    expect(s).toMatchObject({ marketplaceFeesMinor: 1740n, feesAreActual: true });
  });

  it('rejects incomplete or mixed-currency orders', () => {
    expect(() => mapEbayOrder({ ...order, orderId: undefined })).toThrow(/missing id/);
    expect(() => mapEbayOrder({ ...order, totalMarketplaceFee: { value: '1.00', currency: 'EUR' } })).toThrow(/mixed currencies/);
  });
});
