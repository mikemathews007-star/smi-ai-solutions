// Retailers the platform is designed to support next, with what is currently
// known about AUTHORIZED data access. "Not yet researched" means exactly that;
// nothing here claims an API or feed exists unless a source is cited.

export type AccessStatus =
  | 'official_api_available'   // retailer publishes an API; key/terms needed
  | 'affiliate_access'         // affiliate program with product data; approval + terms needed
  | 'manual_only'              // no authorized source identified; manual entry only
  | 'not_researched';

export interface PlannedRetailer {
  name: string;
  /** Countries the platform intends to support for this banner. */
  countries: string[];
  access: AccessStatus;
  note: string;
  sources: string[];
}

export const PLANNED_RETAILERS: PlannedRetailer[] = [
  {
    name: 'Best Buy',
    countries: ['US'],
    access: 'official_api_available',
    note: 'Official Developer API (products, stores, in-store availability). Needs an API key; commercial-use terms must be confirmed before use.',
    sources: ['https://developer.bestbuy.com/apis', 'https://developer.bestbuy.com/documentation/products-api'],
  },
  {
    name: 'Walmart',
    countries: ['US'],
    access: 'affiliate_access',
    note: 'Affiliate API via walmart.io requires registering an affiliate account; approval criteria and terms to be confirmed.',
    sources: ['https://affiliates.walmart.com/apidocs'],
  },
  { name: "Lowe's", countries: ['US'], access: 'not_researched', note: 'Data access not yet researched.', sources: [] },
  { name: 'Target', countries: ['US'], access: 'not_researched', note: 'Data access not yet researched.', sources: [] },
  {
    name: 'TJ Maxx',
    countries: ['US'],
    access: 'not_researched',
    note: 'Off-price inventory varies by store; data access not yet researched. The same company trades under different banners in other countries (verify per market).',
    sources: [],
  },
  { name: 'Marshalls', countries: ['US'], access: 'not_researched', note: 'Data access not yet researched.', sources: [] },
  { name: 'Ross', countries: ['US'], access: 'not_researched', note: 'Data access not yet researched.', sources: [] },
  { name: "Kohl's", countries: ['US'], access: 'not_researched', note: 'Data access not yet researched.', sources: [] },
  { name: 'Michaels', countries: ['US'], access: 'not_researched', note: 'Data access not yet researched.', sources: [] },
  { name: 'Staples', countries: ['US'], access: 'not_researched', note: 'Data access not yet researched.', sources: [] },
  { name: 'Office Depot', countries: ['US'], access: 'not_researched', note: 'Data access not yet researched.', sources: [] },
  {
    name: 'International retailers',
    countries: ['CA', 'GB', 'AU', 'DE', 'FR', 'IT', 'ES', 'NL', 'IE'],
    access: 'not_researched',
    note: 'Each country needs its own retailer list, banners, currencies and data-access research. The framework supports any country via retailer markets.',
    sources: [],
  },
];
