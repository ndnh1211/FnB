# FnB_test Bad Order Cleanup

## Identified Bad Orders

| Order Number | Order Id | Created Time (UTC) | Status Found | Payment Status | Total | Evidence |
| --- | --- | --- | --- | --- | ---: | --- |
| SOO00000001 | 47a15b6a-35bb-4e96-a896-5cd993f1cfdb | 2026-06-06T18:59:19.568361+00:00 | CANCELLED | UNPAID | 945000 | [receipt.png](/C:/Users/Admin/OneDrive/Desktop/Fnb/reports/evidence/MO-001/receipt.png) |
| SOO00000002 | 712a4370-aea7-4489-8717-941a2152dd18 | 2026-06-07T04:13:14.315028+00:00 | DRAFT | UNPAID | 945000 | [cart.png](/C:/Users/Admin/OneDrive/Desktop/Fnb/reports/fnb20-fnb-test/evidence/MO-001/cart.png) |

Both orders had the same wrong parser payload:

- `SP01001 x2`
- `SP02001 x3`
- `Subtotal = 875000`
- `VAT = 70000`
- `Total = 945000`

## Cleanup Action

| Order Number | Action | Result |
| --- | --- | --- |
| SOO00000002 | API `DELETE /order/orders/{id}` | Deleted successfully during API endpoint verification |
| SOO00000001 | Already cancelled before cleanup; API `DELETE` attempted | Rejected with `ORDER_DELETE_NOT_DRAFT`, so final state remains `CANCELLED` |

## Current Tenant State

- Active orders remaining: `0`
- Draft orders remaining: `0`
- Paid bad orders remaining: `0`
- Remaining order records: `1` cancelled record only (`SOO00000001`)

## Supporting Files

- [before-cleanup.json](/C:/Users/Admin/OneDrive/Desktop/Fnb/artifacts/fnb20-cleanup/before-cleanup.json)
- [after-cleanup.json](/C:/Users/Admin/OneDrive/Desktop/Fnb/artifacts/fnb20-cleanup/after-cleanup.json)
- [cleanup-report.json](/C:/Users/Admin/OneDrive/Desktop/Fnb/artifacts/fnb20-cleanup/cleanup-report.json)
