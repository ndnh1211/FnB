import json
import re
import sys
from collections import defaultdict
from pathlib import Path

from openpyxl import load_workbook


def normalize_text(value):
    if value is None:
        return ""
    return re.sub(r"\s+", " ", str(value).strip())


def normalize_code(value):
    return normalize_text(value).upper()


def to_number(value):
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = normalize_text(value).replace(",", "")
    if not text:
        return None
    return float(text)


def detect_role(code):
    if code.startswith("SP"):
        return "food"
    if code.startswith("AL"):
        return "alcohol"
    return "other"


def main():
    if len(sys.argv) != 3:
        raise SystemExit("Usage: extract_fnb_workbook.py <input.xlsx> <output.json>")

    input_path = Path(sys.argv[1])
    output_path = Path(sys.argv[2])

    wb = load_workbook(input_path, data_only=True)
    sheet1 = wb[wb.sheetnames[0]]
    sheet2 = wb[wb.sheetnames[1]]
    order_sheet = wb[wb.sheetnames[3]] if len(wb.sheetnames) > 3 else None
    if order_sheet is None:
        raise SystemExit("Order sheet not found")

    products = {}
    for row in sheet1.iter_rows(values_only=True):
        code = normalize_code(row[0] if len(row) > 0 else None)
        if not code or not re.match(r"^(SP|AL)\d+", code):
            continue
        name = normalize_text(row[1] if len(row) > 1 else None)
        btp_code = normalize_code(row[2] if len(row) > 2 else None)
        selling_price = to_number(row[3] if len(row) > 3 else None)
        vat_rate = to_number(row[4] if len(row) > 4 else None)
        target_cost = to_number(row[5] if len(row) > 5 else None)
        products[code] = {
            "code": code,
            "name": name,
            "btp_code": btp_code,
            "selling_price": round(selling_price * 1000, 3) if selling_price is not None and selling_price < 1000 else selling_price,
            "vat_rate": vat_rate,
            "target_cost": round(target_cost * 1000, 3) if target_cost is not None and target_cost < 1000 else target_cost,
            "kind": detect_role(code),
        }

    nl_items = {}
    btp_items = {}
    boms = defaultdict(list)
    product_bom_components = defaultdict(dict)

    for row in sheet2.iter_rows(values_only=True):
        sp_code = normalize_code(row[0] if len(row) > 0 else None)
        sp_name = normalize_text(row[1] if len(row) > 1 else None)
        btp_code = normalize_code(row[2] if len(row) > 2 else None)
        btp_name = normalize_text(row[3] if len(row) > 3 else None)
        nl_code = normalize_code(row[5] if len(row) > 5 else None)
        nl_name = normalize_text(row[6] if len(row) > 6 else None)

        if sp_code in {"SP CODE", ""} or btp_code in {"BTP CODE", ""} or nl_code in {"NL CODE", ""}:
            continue
        if not btp_code or not nl_code:
            continue

        btp_qty = to_number(row[4] if len(row) > 4 else None)
        nl_qty = to_number(row[7] if len(row) > 7 else None)
        nl_cost = to_number(row[8] if len(row) > 8 else None)
        btp_or_sp_cost = to_number(row[9] if len(row) > 9 else None)
        purchase_cost = to_number(row[10] if len(row) > 10 else None)

        if sp_code and sp_code not in products:
            products[sp_code] = {
                "code": sp_code,
                "name": sp_name,
                "btp_code": btp_code,
                "selling_price": None,
                "vat_rate": None,
                "target_cost": round(btp_or_sp_cost * 1000, 3) if btp_or_sp_cost is not None and btp_or_sp_cost < 1000 else btp_or_sp_cost,
                "kind": detect_role(sp_code),
            }

        if btp_code not in btp_items:
            btp_items[btp_code] = {
                "code": btp_code,
                "name": btp_name or btp_code,
                "uom": "Gram",
                "yield_qty": btp_qty,
                "target_cost": round(btp_or_sp_cost * 1000, 3) if btp_or_sp_cost is not None and btp_or_sp_cost < 1000 else btp_or_sp_cost,
                "sp_codes": [],
            }
        if sp_code and sp_code not in btp_items[btp_code]["sp_codes"]:
            btp_items[btp_code]["sp_codes"].append(sp_code)

        if sp_code and btp_code and btp_qty is not None:
            product_bom_components[sp_code][btp_code] = {
                "component_code": btp_code,
                "component_name": btp_items[btp_code]["name"],
                "quantity": btp_qty,
                "uom": "Gram",
            }

        component_type = "nl" if nl_code.startswith("NL") else "btp"
        if component_type == "nl" and nl_code not in nl_items:
            nl_items[nl_code] = {
                "code": nl_code,
                "name": nl_name or nl_code,
                "uom": "Gram",
                "purchase_cost": round(purchase_cost * 1000, 3) if purchase_cost is not None and purchase_cost < 1000 else purchase_cost,
                "component_cost": round(nl_cost * 1000, 3) if nl_cost is not None and nl_cost < 1000 else nl_cost,
            }
        if component_type == "btp" and nl_code not in btp_items:
            btp_items[nl_code] = {
                "code": nl_code,
                "name": nl_name or nl_code,
                "uom": "Gram",
                "yield_qty": None,
                "target_cost": round(nl_cost * 1000, 3) if nl_cost is not None and nl_cost < 1000 else nl_cost,
                "sp_codes": [],
            }

        boms[btp_code].append(
            {
                "component_code": nl_code,
                "component_name": nl_name or nl_code,
                "quantity": nl_qty,
                "uom": "Gram",
                "component_type": component_type,
                "component_cost": round(nl_cost * 1000, 3) if nl_cost is not None and nl_cost < 1000 else nl_cost,
            }
        )

    product_boms = {
        code: list(components.values())
        for code, components in sorted(product_bom_components.items())
    }

    orders = defaultdict(list)
    for row in order_sheet.iter_rows(values_only=True):
        order_code = normalize_code(row[0] if len(row) > 0 else None)
        if not order_code.startswith("MO-"):
            continue
        product_name = normalize_text(row[1] if len(row) > 1 else None)
        if not product_name or not isinstance(row[1], str):
            continue
        unit_price = to_number(row[2] if len(row) > 2 else None)
        vat_rate = to_number(row[3] if len(row) > 3 else None)
        bill_discount = to_number(row[4] if len(row) > 4 else None)
        gross_order_total = to_number(row[5] if len(row) > 5 else None)
        discount_ratio = to_number(row[6] if len(row) > 6 else None)
        alloc_discount = to_number(row[7] if len(row) > 7 else None)
        net_before_vat = to_number(row[8] if len(row) > 8 else None)
        vat_amount = to_number(row[9] if len(row) > 9 else None)
        total = to_number(row[10] if len(row) > 10 else None)

        code_match = None
        for product_code, product in products.items():
            if normalize_text(product["name"]).lower() == product_name.lower():
                code_match = product_code
                break

        orders[order_code].append(
            {
                "order_code": order_code,
                "product_code": code_match,
                "product_name": product_name,
                "quantity": 1.0,
                "unit_price": unit_price,
                "vat_rate": vat_rate,
                "bill_discount": bill_discount,
                "gross_order_total": gross_order_total,
                "discount_ratio": discount_ratio,
                "allocated_discount": alloc_discount,
                "net_before_vat": net_before_vat,
                "vat_amount": vat_amount,
                "total": total,
            }
        )

    output = {
        "workbook": str(input_path),
        "sheet_names": wb.sheetnames,
        "products": sorted(products.values(), key=lambda item: item["code"]),
        "nl_items": sorted(nl_items.values(), key=lambda item: item["code"]),
        "btp_items": sorted(btp_items.values(), key=lambda item: item["code"]),
        "btp_boms": {code: lines for code, lines in sorted(boms.items())},
        "product_boms": {code: lines for code, lines in sorted(product_boms.items())},
        "orders": {code: lines for code, lines in sorted(orders.items())},
    }

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(output, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
