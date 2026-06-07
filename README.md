# OneX F&B POS Order Seeder + PnL Validator

## Run Modes

- `npm run seed-orders`
- `npm run validate-pnl`
- `npm run full-audit`
- `npm run setup-erp`

## Inputs

Default config:

- [config/config.json](C:/Users/Admin/OneDrive/Desktop/Fnb/config/config.json)

Default data file:

- [data/orders.xlsx](C:/Users/Admin/OneDrive/Desktop/Fnb/data/orders.xlsx)

You can override both at runtime:

```bash
cross-env CONFIG_FILE="C:\\path\\to\\config.json" DATA_FILE="C:\\path\\to\\20 đơn.xlsx" npm run full-audit
```

## Supported Excel Formats

### 1. Normalized format

Sheets:

- `Orders`
- `Items`
- `Expected`

### 2. Direct business workbook format

Sheets like:

- `Chi tiết Order (...)`
- `BOM cost`
- `BOM product`

The framework can now read order lines directly from the business workbook and also extract BOM summary data for setup/validation planning.

## Outputs

- `reports/latest-run.json`
- `reports/validation-results.json`
- `reports/bom-workbook-summary.json`
- `reports/PnL-Validation-Report.html`
- `reports/PnL-Validation-Report.xlsx`
- `reports/evidence/<OrderCode>/`

## Current Scope

Implemented:

- workbook-driven ERP master-data dataset build
- reusable ERP setup runner for categories, supplier, products, and BOM activation
- login
- create POS order
- apply bill discount
- process kitchen
- payment
- capture cart/payment/receipt/summary evidence
- validate subtotal/VAT/grand total
- parse BOM workbook structure for import planning

Not yet generalized in the framework:

- supplier pricing, PO, goods receipt, and manufacturing roll-up
- ERP BOM export/round-trip comparison
- ERP P&L module validation beyond POS order totals
