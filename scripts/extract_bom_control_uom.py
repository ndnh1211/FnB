import json
import sys
from collections import defaultdict
from pathlib import Path

from openpyxl import load_workbook


def normalize_text(value):
    if value is None:
        return ""
    return " ".join(str(value).strip().split())


def normalize_code(value):
    return normalize_text(value).upper()


def main():
    if len(sys.argv) != 3:
        raise SystemExit("Usage: extract_bom_control_uom.py <input.xlsx> <output.json>")

    input_path = Path(sys.argv[1])
    output_path = Path(sys.argv[2])

    wb = load_workbook(input_path, data_only=True)
    ws = wb["BOM KS"]

    parent_uom = {}
    line_uom = defaultdict(dict)
    parent_name = {}
    component_name = {}

    for row in ws.iter_rows(values_only=True):
        code = normalize_code(row[3] if len(row) > 3 else None)
        name = normalize_text(row[4] if len(row) > 4 else None)
        header_uom = normalize_text(row[6] if len(row) > 6 else None)
        component_code = normalize_code(row[7] if len(row) > 7 else None)
        component_label = normalize_text(row[8] if len(row) > 8 else None)
        component_uom = normalize_text(row[9] if len(row) > 9 else None)

        if code in {"", "MÃ MÓN", "MÃ MÓN ĂN"}:
            continue

        if header_uom:
            parent_uom[code] = header_uom
        if name:
            parent_name[code] = name

        if component_code and component_uom:
            line_uom[code][component_code] = component_uom
        if component_code and component_label:
            component_name[component_code] = component_label

    output = {
        "workbook": str(input_path),
        "sheet": "BOM KS",
        "parent_uom": dict(sorted(parent_uom.items())),
        "parent_name": dict(sorted(parent_name.items())),
        "line_uom": {code: dict(sorted(lines.items())) for code, lines in sorted(line_uom.items())},
        "component_name": dict(sorted(component_name.items())),
    }

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(output, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
