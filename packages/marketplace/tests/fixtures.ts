// SYNTHETIC test responses shaped per eBay's published OpenAPI specifications
// (buy_browse_v1 ItemSummary/SearchPagedCollection, buy_marketplace_insights
// ItemSales). Values are invented for tests and never shipped or displayed.

export const searchResponse = {
  total: 37,
  limit: 50,
  offset: 0,
  itemSummaries: [
    {
      itemId: 'v1|100000000001|0', title: 'SYNTHETIC TEST LISTING A', conditionId: '1000', condition: 'New',
      price: { value: '129.99', currency: 'USD' }, buyingOptions: ['FIXED_PRICE'], epid: '999001',
      seller: { username: 'synthetic_seller_1', feedbackScore: 15000, feedbackPercentage: '99.8', sellerAccountType: 'BUSINESS' },
      shippingOptions: [{ shippingCostType: 'FIXED', shippingCost: { value: '0.00', currency: 'USD' } }],
      itemLocation: { country: 'US' }, itemWebUrl: 'https://www.ebay.com/itm/100000000001', watchCount: 12,
      categories: [{ categoryId: '20000' }],
    },
    {
      itemId: 'v1|100000000002|0', title: 'SYNTHETIC TEST LISTING B', conditionId: '1000', condition: 'New',
      price: { value: '139.00', currency: 'USD' }, buyingOptions: ['FIXED_PRICE', 'BEST_OFFER'],
      seller: { username: 'synthetic_seller_2', feedbackScore: 250, feedbackPercentage: '100.0', sellerAccountType: 'INDIVIDUAL' },
      shippingOptions: [{ shippingCostType: 'FIXED', shippingCost: { value: '12.50', currency: 'USD' } }],
      itemLocation: { country: 'US' }, categories: [{ categoryId: '20000' }],
    },
    {
      itemId: 'v1|100000000003|0', title: 'SYNTHETIC TEST LISTING C', conditionId: '3000', condition: 'Used',
      price: { value: '95.00', currency: 'USD' }, buyingOptions: ['AUCTION'], bidCount: 4,
      seller: { username: 'synthetic_seller_1', feedbackScore: 15000, feedbackPercentage: '99.8', sellerAccountType: 'BUSINESS' },
      shippingOptions: [{ shippingCostType: 'CALCULATED' }],
      itemLocation: { country: 'CN' }, categories: [{ categoryId: '20000' }],
    },
    {
      // Converted price (different currency) — must be skipped, not mixed in.
      itemId: 'v1|100000000004|0', title: 'SYNTHETIC TEST LISTING D', conditionId: '1000',
      price: { value: '99.00', currency: 'GBP' }, buyingOptions: ['FIXED_PRICE'],
    },
  ],
};

export const salesResponse = {
  total: 2,
  itemSales: [
    { itemId: 'v1|200000000001|0', title: 'SYNTHETIC SOLD A', conditionId: '1000', lastSoldPrice: { value: '118.00', currency: 'USD' }, lastSoldDate: '2026-11-20T18:00:00.000Z', totalSoldQuantity: 6 },
    { itemId: 'v1|200000000002|0', title: 'SYNTHETIC SOLD B', conditionId: '1000', lastSoldPrice: { value: '124.50', currency: 'USD' }, lastSoldDate: '2026-11-25T18:00:00.000Z', totalSoldQuantity: 2 },
  ],
};
