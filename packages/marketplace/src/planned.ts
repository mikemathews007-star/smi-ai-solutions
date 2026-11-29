// Marketplaces planned after eBay, with what is known about authorized access.
// Statements are limited to what was researched; everything else is "to verify".

export interface PlannedMarketplace {
  name: string;
  countries: string[];
  access: 'seller_api' | 'not_researched';
  note: string;
  sources: string[];
}

export const PLANNED_MARKETPLACES: PlannedMarketplace[] = [
  {
    name: 'Amazon',
    countries: ['US', 'CA', 'GB', 'DE', 'FR', 'IT', 'ES', 'AU'],
    access: 'seller_api',
    note: 'Amazon Selling Partner API (SP-API) is for registered developers acting for sellers who authorize them. Catalog, pricing and fee-estimate capabilities, eligibility and terms must be verified before design.',
    sources: [],
  },
  {
    name: 'Walmart Marketplace',
    countries: ['US'],
    access: 'seller_api',
    note: 'Walmart Marketplace APIs serve approved sellers and solution providers (items, orders, catalog search). Approval steps and data-use terms must be verified.',
    sources: ['https://developer.walmart.com/us-marketplace/docs'],
  },
  {
    name: 'Other international marketplaces',
    countries: [],
    access: 'not_researched',
    note: 'Added per country only with an authorized API or licensed data, following the adapter contract.',
    sources: [],
  },
];
