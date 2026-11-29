// eBay condition IDs → platform condition groups. eBay's numeric IDs are
// stable; the human labels vary by category, so the original id and label are
// always kept alongside the mapped group.
import type { ItemCondition } from './types';

const EBAY_CONDITION_GROUPS: Record<string, ItemCondition> = {
  '1000': 'new',          // New
  '1500': 'open_box',     // New other / open box
  '1750': 'open_box',     // New with defects
  '2000': 'refurbished',  // Certified refurbished
  '2010': 'refurbished',  // Excellent - refurbished
  '2020': 'refurbished',  // Very good - refurbished
  '2030': 'refurbished',  // Good - refurbished
  '2500': 'refurbished',  // Seller refurbished
  '2750': 'used',         // Like new
  '3000': 'used',         // Used / pre-owned
  '4000': 'used',         // Very good
  '5000': 'used',         // Good
  '6000': 'used',         // Acceptable
  '7000': 'for_parts',    // For parts or not working
};

export function ebayConditionGroup(conditionId: string | null | undefined): ItemCondition {
  return (conditionId && EBAY_CONDITION_GROUPS[conditionId]) || 'unknown';
}
