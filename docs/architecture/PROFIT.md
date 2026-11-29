# International Profit Calculator

Status: **implemented and tested.**
- `packages/profit`: 17 tests; its four international scenarios were checked against an independent Python implementation.
- Migration `0012`: 2 DB tests.
- Calculator UI: 12 E2E tests across phone, small phone and desktop.

## 1. Estimates vs actual results
| | Projected (estimate) | Actual |
|---|---|---|
| Source | Inputs typed into the calculator, or prefilled from a product | Recorded sales (and, later, purchases and inventory) |
| Where shown | "Projected — estimate" badge on every result, sensitivity table and saved calculation | "Actual results" panel on a saved calculation; Market page "Your actual sales" |
| Stored in | `profit_calculations` (`kind` is constrained to `'estimate'`; rows are immutable) | `sales`, `sale_lines` |

A saved calculation never changes. A correction is a new calculation.

## 2. Inputs
Every amount keeps **its own currency**:
- **Purchase:** purchase price, plus retail sales tax (a percentage of the price or a fixed amount) and import duties (none, a percentage of the price, or a fixed amount in any currency).
- **Sale:** marketplace selling price and shipping charged to the buyer, both in the selling currency.
- **Selling fees:**
  - marketplace fee: % plus a fixed fee per order, optionally also applied to shipping charged;
  - payment processing: % plus a fixed fee. Leave at 0 when the marketplace fee includes payment processing, as eBay's does.
- **Fulfilment costs:** shipping cost and packaging, each in any currency.
- **Currency conversion costs:**
  - purchase side: e.g. a card's foreign-transaction %, applied to price plus tax when the purchase currency differs from the reporting currency;
  - payout side: a %, applied to the marketplace payout when the selling currency differs from the reporting currency.
- **Other expenses:** up to 10 labelled amounts, each in any currency.
- **Targets:** ROI (default 30 %) and an optional minimum margin, used for the maximum purchase price.
- **Reporting currency:** defaults to the business's reporting currency.

## 3. Formulas (per unit, in the reporting currency)
```
revenue          = selling price + shipping charged
cost of goods    = purchase price + sales tax + import duty + purchase conversion
selling expenses = marketplace fees + payment processing + shipping cost + packaging
                   + payout conversion + other expenses            (= "estimated total selling expenses")
gross profit     = revenue − cost of goods
net profit       = gross profit − selling expenses                  (= "net projected profit")
margin           = net profit ÷ revenue
ROI              = net profit ÷ cost of goods
break-even price = lowest selling price (selling currency) with net profit ≥ 0
max purchase     = highest purchase price (purchase currency) with net ≥ 0, ROI ≥ target and margin ≥ target
```

**Exactness:**
- **Rounding:** all money is integer minor units. Percentages are basis points, rounded half away from zero per line.
- **Conversion:** each line is converted once with an exact decimal rate, respecting each currency's decimals (JPY 0, USD 2, …).
- **Solvers:** break-even and maximum purchase price use **binary search over exact recalculations**. The answer is exact to the smallest currency unit, including every rounding step. Tests check that one unit less (or more) fails.

**Simplifications (shown to users through the labels):**
- Duty percentage is applied to the price paid, i.e. customs value equals price.
- Sales tax is treated as a cost; enter 0 when buying tax-exempt for resale.

## 4. Currencies and exchange-rate snapshots
- **Where rates come from:** each currency other than the reporting currency needs a rate into it.
  - **Stored rates** come from `fx_rates` via `app.fx_lookup`: direct, inverse or cross rates, at most 7 days old. Each shows its date and provider.
  - With **no stored rate**, the calculator **asks for one** and labels it "Entered by you". It never assumes a rate.
- **Saving:** on save, the server recalculates everything with the same engine. A rate claimed to be from the database is re-checked against it; if it differs it is stored as user-entered.
- **What a snapshot keeps:**
  - `inputs`: every amount as typed, with its original currency;
  - `fx_snapshot`: each rate, its date and source;
  - `outputs`: every figure, the line breakdown (original amount, rate, converted amount) and the sensitivity grid;
  - the calculator version.
- **Rate feed not running here:** automatic rate ingestion (e.g. ECB daily reference rates) is not running because the ECB hosts are blocked by this environment's network policy. Until a rate feed is connected, users enter rates.

## 5. Sensitivity analysis
- **The grid:** selling price −20 % … +20 % (columns) × shipping cost −50 % … +50 % (rows). Each cell is a full exact recalculation of net projected profit in the reporting currency.
- **Extra column:** the break-even selling price for each shipping cost.
- **Mobile:** on phones the table scrolls inside its own panel.
- **Tested properties:** the centre cell equals the main result; profit rises with price and falls with shipping cost; break-even rises with shipping.

## 6. Tested international scenarios (`packages/profit/tests`)
Rates and fees in these scenarios are illustrative test inputs.

| Scenario | Currencies | Checks |
|---|---|---|
| A. Domestic US | USD | net $27.39, margin 24.90 %, ROI 50.60 %, break-even $68.42, max purchase $57.93 (30 % ROI) |
| B. US seller on a UK marketplace | buy USD, sell GBP, report USD | payout conversion on the payout; fees kept in GBP with the rate; break-even £54.16; max purchase $35.69 |
| C. Canadian importer | buy USD (tax, duty, card conversion, broker fee in USD), sell CAD, report CAD | thin margin; break-even C$169.20 |
| D. Three currencies | buy JPY (0 decimals), sell USD, report EUR | ¥ and $ conversions; break-even $142.55; max purchase ¥10,412 |

**Edge cases also tested:** missing rate → error naming the currency pair; negative or unknown inputs; fees ≥ 100 % → "no break-even"; a margin target; and a free item.

## 7. Integration with the rest of the app
- **Prefill:** *Open in profit calculator* on a product's Market page prefills the purchase price (latest recorded price), the selling price (the labelled resale estimate) and the fee settings for that marketplace.
- **Actual vs projected:** a saved calculation linked to a product shows **actual net proceeds per unit** from recorded sales next to the projected net proceeds per unit.
- **Coming later:** actual *profit* needs purchase costs (inventory, a later phase).

## 8. Limitations
- **Rates:** no automatic FX feed in this environment; stored rates appear once `fx_rates` is populated by an ingestion job.
- **Single unit:** calculations are per unit; quantity breaks and lot purchases come with inventory.
- **English-only messages:** engine error and warning texts are English; field validation messages are translated keys.
