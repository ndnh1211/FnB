# FnB 50 Final Report

## A. Source Summary

- Total SP: 6
- Total BTP: 10
- Total NL: 42
- Total SKU: 58

## B. ERP Summary

- SP created: 6
- BTP created: 10
- NL created: 42
- Total created: 58
- Purchase Order: `POO00000003`
- PO status: `COMPLETED`
- PO line count: 42

## C. Reconciliation

- SKU thiếu: 0
- SKU dư: 0
- SKU lỗi: 0
- Demo/Test SKU còn lại: 0
- ERP SKU Count = Source SKU Count: PASS
- ERP SKU Set = Source SKU Set: PASS

## D. POS Validation

- POS URL reached: `https://fnb-pos.onexeos.com/pos`
- Visible SP:
  - `SP01001` - Má heo nướng Nam Chim Cheo
  - `SP02001` - Chả giò Hải sản - Sầu riêng
  - `SP02003` - Chả Cá Chiên
  - `SP08004` - Hủ Tiếu Hải Sản (Pad Thái Hải Sản)
  - `SP09006` - Cơm Chiên Mắm Ruốc
  - `SP11001` - Lẩu Tomyum Hải Sản

## Conflict Report

The following NL SKUs had multiple purchase prices in the workbook. The first price appearing in the workbook was used for supplier price mapping and PO creation:

- `NL010070`
- `NL010094`
- `NL080025`
- `NL080035`
- `NL080038`
- `NL080046`
- `NL080053`

## Result

PASS
