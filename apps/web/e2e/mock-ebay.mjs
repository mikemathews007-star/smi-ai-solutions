// TEST-ONLY stand-in for the eBay API, used by Playwright (see playwright.config.ts).
// Responses follow eBay's published OpenAPI field names; every value is synthetic.
import http from 'node:http';

const PORT = Number(process.env.MOCK_EBAY_PORT ?? 3199);
const listing = (seed, n, price, ship, seller, extra = {}) => ({
  itemId: `v1|${seed}${n}|0`,
  title: `SYNTHETIC E2E LISTING ${n}`,
  conditionId: '1000',
  condition: 'New',
  price: { value: price, currency: 'USD' },
  buyingOptions: ['FIXED_PRICE'],
  seller: { username: `synthetic_seller_${seller}`, feedbackScore: 100 * n, feedbackPercentage: '99.5', sellerAccountType: n % 2 ? 'BUSINESS' : 'INDIVIDUAL' },
  shippingOptions: ship === null ? [{ shippingCostType: 'CALCULATED' }] : [{ shippingCostType: 'FIXED', shippingCost: { value: ship, currency: 'USD' } }],
  itemWebUrl: `https://www.ebay.com/itm/${seed}${n}`,
  categories: [{ categoryId: '99999' }],
  watchCount: n,
  ...extra,
});
// Listing ids depend on the searched barcode, as real listings belong to one product.
const search = (gtin) => {
  const seed = (gtin ?? '0').replace(/\D/g, '').slice(-9);
  return {
    total: 42,
    itemSummaries: [
      listing(seed, 1, '100.00', '0.00', 'a'),
      listing(seed, 2, '105.00', '5.00', 'a'),
      listing(seed, 3, '110.00', '0.00', 'b'),
      listing(seed, 4, '120.00', '10.00', 'c'),
      listing(seed, 5, '125.00', '0.00', 'd'),
      listing(seed, 6, '90.00', null, 'b', { buyingOptions: ['AUCTION'], bidCount: 3, conditionId: '3000', condition: 'Used' }),
    ],
  };
};

http
  .createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const path = url.pathname;
    res.setHeader('content-type', 'application/json');
    if (path === '/health') return res.end('{"ok":true}');
    if (path === '/identity/v1/oauth2/token' && req.method === 'POST') {
      return res.end(JSON.stringify({ access_token: 'E2E-TOKEN', expires_in: 7200, token_type: 'Application Access Token' }));
    }
    if (req.headers.authorization !== 'Bearer E2E-TOKEN') {
      res.statusCode = 401;
      return res.end('{}');
    }
    if (path === '/buy/browse/v1/item_summary/search') return res.end(JSON.stringify(search(url.searchParams.get('gtin'))));
    res.statusCode = 403; // e.g. Marketplace Insights: not approved
    res.end('{}');
  })
  .listen(PORT, '127.0.0.1', () => console.log(`mock eBay on ${PORT}`));
