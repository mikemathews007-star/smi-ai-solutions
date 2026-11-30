# Inventory and Reseller Business Management

Status: **implemented and tested.**
- Migration `0014`: 8 DB tests.
- Web unit tests: 4.
- E2E: 3 scenarios × 3 screen sizes (phone, small phone, desktop). The full E2E suite passes.

## 1. What it covers
| Requirement | Where / how |
|---|---|
| Inventory tracking | **Inventory → Stock**: lots with quantity on hand. Filter by status (in stock, sold out, archived), listing status, storage location, or search. |
| Purchase records, quantities, dates, unit acquisition costs | **Inventory → Purchases**. One purchase holds many items. Each line has a quantity and unit cost; the purchase has a date and time, tax, shipping, discount, retailer, country and receipt number. |
| Storage locations, product condition | Per lot, set at purchase and editable later |
| Listing status | Per lot: draft / listed / ended / sold out. Becomes **sold out automatically** when the lot reaches zero. |
| Sales records, selling platform, actual sale price, actual fees, shipping expenses | **Sales → Record a sale** from a lot: channel and marketplace, sale price, shipping charged, marketplace and payment fees, postage paid, other costs |
| Net realized profit | Per sale and in reports: net proceeds − cost of goods |
| Unsold inventory reporting | Reports: unsold value and units, ageing buckets (0–30, 31–90, 91–180, 180+ days), oldest stock |
| Inventory valuation | At **landed cost**, in the reporting currency |
| Multiple businesses | Business switcher; every query is scoped to the active business by row-level security |
| Multiple users and permissions | **Settings → Members**: invite by email with a role, change roles, remove members, revoke invitations. Invitees accept on **Businesses**. |
| Dashboards | **Reports**: inventory value, money invested, sales revenue, realized profit, unsold inventory, best-performing products, ROI. Period: 30 days, 90 days, 12 months or all time. |
| International currencies | Purchases and sales in any active currency, converted with a stored rate or the rate the user actually paid |

## 2. Cost model
- **Landed cost.** A purchase's tax, shipping and discounts are allocated to its lines in proportion to line value, using the largest-remainder method so the shares add up exactly. When every line is free, they are allocated by quantity. Each lot's unit cost is the landed line total ÷ quantity, rounded half up to the minor unit: at most half a minor unit per unit. `public.receive_purchase()` does this in the database.
  - Worked example: 3 × $10.00 + 1 × $10.01 with $3.30 tax gives $10.82 and $10.84.
- **Currency.** The purchase's exchange rate is copied to its lots, so cost of goods uses the rate paid.
- **Cost of goods.** It is snapshotted on each sale line (lot unit cost in the reporting currency × quantity) and never changes afterwards.
- **Stock ledger.** Stock moves only through the immutable movement ledger: received, sold, written off, count correction, customer return. Selling more than is on hand is rejected. Deleting a sale puts its units back with a recorded reversal.

## 3. Actual vs projected
| | Actual (realized) | Projected (estimate) |
|---|---|---|
| Source | Purchases and sales you recorded | Your active listing prices, the profit calculator, sourcing opportunities |
| Shown | Reports → "Actual" section; sale pages ("Actual" badge) | Reports → dashed "Projected (not realized)" section; calculator; opportunities |
| Formula | Realized profit = (sale price + shipping charged − marketplace fees − payment fees − postage − other costs − refunds) − cost of goods | Asking value of active listings and cost of the listed units, **before fees and shipping** |

**Excluded, never guessed.** These sales are left out of realized profit and ROI and counted on the page:
- sales without a cost basis, for example recorded on the Market page without an inventory lot;
- sales without an exchange rate.

Before 0014 the `sale_profit` view treated a line without a lot as zero cost, which would have shown the whole payout as profit. Migration 0014 corrects this.

**ROI** = realized profit ÷ cost of goods of those same sales.

**Best-performing products:** a multi-line sale's net proceeds are shared between its lines by line value.

**Business expenses** (the `expenses` table) are not yet deducted. The reports say "Net proceeds − cost of goods".

## 4. Currencies
- **Recording an amount in another currency.** Recording a purchase or sale in a currency other than the reporting currency needs a rate:
  - The **rate you enter** (for example from your card statement) is used and labelled "entered by you".
  - Without one, a **stored rate** from `fx_rates` is used, at most 7 days old.
  - With **neither**, the form asks for one. Nothing is assumed.
- **Rounding.** Amounts keep their original currency and minor units (JPY 0 decimals, and so on). Conversions round half away from zero.
- **Missing rates.** Report totals are in the business's reporting currency. Records without a rate are excluded and counted.

## 5. Permissions (from `role_permissions`)
| | Owner | Admin | Manager | Member | Viewer |
|---|---|---|---|---|---|
| See stock and sales | ✓ | ✓ | ✓ | ✓ | ✓ |
| See purchase records and money invested | ✓ | ✓ | ✓ | ✓ | – |
| Record purchases and adjust stock | ✓ | ✓ | ✓ | ✓ | – |
| Record and delete sales | ✓ | ✓ | ✓ | – | – |
| Invite, change roles, remove | ✓ | ✓ | – | – | – |
| Grant or remove the owner role | ✓ | – | – | – | – |

- **Enforcement.** Rules are enforced by row-level security and database triggers, including that a business must keep at least one active owner. The UI only hides what the role cannot do.
- **Invitations.** `public.my_invitations()` and `public.respond_to_invitation()` match the **signed-in, email-confirmed** address against the invitation and accept only open, unexpired invitations.
- **Not yet built:** an emailed invitation link. A token hash is stored for it; sending needs an email provider for the app, which is a cost decision.

## 6. Private products
Items without a barcode (thrift finds, lots, handmade) become **private products** (`products.owner_business_id`). Only that business can see them, and they cannot be shared as community discoveries. Shared catalogue products are unchanged.

## 7. Limitations / next steps
- **Imports:** eBay order and fee sync (Sell Fulfillment and Finances APIs) needs your eBay keys and the seller's consent; manual entry until then. CSV import of purchases and sales is not built yet.
- **Costing method:** each lot keeps its own cost (specific identification). FIFO or average-cost reporting across lots is not offered.
- **Valuation:** at cost only. Lower-of-cost-or-market write-downs are a manual "written off" adjustment.
- **Expenses:** an expenses UI and expense deduction in reports are not built yet; the schema exists.
