# Fnb20 Excel Audit

Workbook: C:\Users\Admin\Downloads\20 đơn.xlsx
Sheet: Chi tiết Order (20 Đơn)
Range: A1:W964

## Root Cause
The sheet contains order detail on columns A:M and a separate product catalog on columns P:W. The current parser reads SKU and POS product name from columns P/Q on the same physical row as the order line, which causes cross-row mismatches whenever the catalog row is unrelated to the ordered item.

## Header Mapping
| Column | Header |
| --- | --- |
| A | MO-001 |
| B | Má heo nướng Nam Chim Cheo |
| C | 2 |
| D | 199000 |
| E | 398000 |
| F | 0.08 |
| G | 0 |
| H | 503000 |
| I | 0.7912524851 |
| J | 0 |
| K | 398000 |
| L | 31840 |
| M | 429840 |
| N |  |
| O |  |
| P | SP01001 |
| Q | Má heo nướng Nam Chim Cheo |
| R | Món ăn |
| S | BTP00015 |
| T | 199 |
| U | 0.08 |
| V | 139.811 |
| W | 59.189 |

## Mismatch Summary
Total order lines audited: 67
Mismatch count: 66

## Sample Mismatches
| Row | Order | Actual Product | Resolved SKU | Parser Product | Parser SKU | Status |
| --- | --- | --- | --- | --- | --- | --- |
| 4 | MO-001 | Tiger bạc | AL001 | Chả giò Hải sản - Sầu riêng | SP02001 | MISMATCH |
| 5 | MO-002 | Chả giò Hải sản - Sầu riêng | SP02001 | Chả Cá Chiên | SP02003 | MISMATCH |
| 6 | MO-002 | Heineken | AL002 | Hủ Tiếu Hải Sản (Pad Thái Hải Sản) | SP08004 | MISMATCH |
| 7 | MO-002 | Lẩu Tomyum Hải Sản | SP11001 | Cơm Chiên Mắm Ruốc | SP09006 | MISMATCH |
| 8 | MO-003 | Chả Cá Chiên | SP02003 | Lẩu Tomyum Hải Sản | SP11001 | MISMATCH |
| 9 | MO-003 | Soju Jinro | AL004 | Tiger bạc | AL001 | MISMATCH |
| 10 | MO-004 | Cơm Chiên Mắm Ruốc | SP09006 | Heineken | AL002 | MISMATCH |
| 11 | MO-004 | Strongbow | AL003 | Strongbow | AL003 | MATCH |
| 12 | MO-005 | Hủ Tiếu Hải Sản (Pad Thái Hải Sản) | SP08004 | Soju Jinro | AL004 | MISMATCH |
| 13 | MO-005 | Tiger bạc | AL001 |  |  | MISMATCH |