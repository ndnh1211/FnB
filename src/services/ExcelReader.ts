import XLSX from "xlsx";
import type { BomSourceLine, BomWorkbookData, ExpectedRow, ItemRow, OrderInput, OrderRow } from "../types.js";

function toNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    return Number(value.toString().replace(/[^\d.-]/g, "")) || 0;
  }
  return 0;
}

function normalizeHeader(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function detectSheetName(sheetNames: string[], candidates: RegExp[]): string | undefined {
  return sheetNames.find((name) => candidates.some((pattern) => pattern.test(name)));
}

function readCatalogProducts(workbook: XLSX.WorkBook, sheetName?: string) {
  if (!sheetName) return [];
  const rows = XLSX.utils.sheet_to_json<(string | number)[]>(workbook.Sheets[sheetName], {
    header: 1,
    defval: "",
  });

  const products = [];
  const seen = new Set<string>();
  for (const row of rows.slice(3)) {
    const code = String(row[15] ?? "").replace(/\s+/g, "").trim().toUpperCase();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    products.push({
      code,
      name: String(row[16] ?? "").trim(),
      categoryName: String(row[17] ?? "").trim(),
      mappingCode: String(row[18] ?? "").trim() || undefined,
      sellingPrice: toNumber(row[19]) || undefined,
      vatRate: toNumber(row[20]) || undefined,
      targetCost: toNumber(row[21]) || undefined,
    });
  }
  return products;
}

function readClassicOrderFormat(workbook: XLSX.WorkBook): OrderInput[] {
  const orders = XLSX.utils.sheet_to_json<OrderRow>(workbook.Sheets["Orders"], { defval: "" });
  const items = XLSX.utils.sheet_to_json<ItemRow>(workbook.Sheets["Items"], { defval: "" });
  const expected = XLSX.utils.sheet_to_json<ExpectedRow>(workbook.Sheets["Expected"], { defval: "" });

  const itemsByOrder = new Map<string, ItemRow[]>();
  for (const row of items) {
    const bucket = itemsByOrder.get(row.OrderCode) ?? [];
    bucket.push(row);
    itemsByOrder.set(row.OrderCode, bucket);
  }

  const expectedByOrder = new Map(expected.map((row) => [row.OrderCode, row]));

  return orders.map((row) => {
    const orderItems = itemsByOrder.get(row.OrderCode) ?? [];
    const expect = expectedByOrder.get(row.OrderCode);
    if (!expect) {
      throw new Error(`Missing Expected row for ${row.OrderCode}`);
    }

    return {
      orderCode: row.OrderCode,
      discount: toNumber(row.Discount),
      customer: row.Customer || undefined,
      notes: row.Notes || undefined,
      items: orderItems.map((item) => ({
        sku: item.SKU,
        qty: toNumber(item.Qty),
        unitPrice: undefined,
      })),
      expectedSubtotal: toNumber(expect.ExpectedSubtotal),
      expectedVAT: toNumber(expect.ExpectedVAT),
      expectedGrandTotal: toNumber(expect.ExpectedGrandTotal),
    };
  });
}

function readDirectOrderWorkbook(workbook: XLSX.WorkBook, sheetName: string): OrderInput[] {
  const sheet = workbook.Sheets[sheetName];
  const range = XLSX.utils.decode_range(sheet["!ref"] || "A1:A1");
  const cell = (col: string, row: number): string | number | undefined => sheet[`${col}${row}`]?.v;
  const nameToSku = new Map<string, string>();
  for (let row = 4; row <= range.e.r + 1; row += 1) {
    const sku = String(cell("P", row) ?? "").replace(/\s+/g, "").trim().toUpperCase();
    const name = String(cell("Q", row) ?? "").trim();
    if (sku && name && !nameToSku.has(name.toLowerCase())) {
      nameToSku.set(name.toLowerCase(), sku);
    }
  }

  const grouped = new Map<string, OrderInput>();
  for (let row = 4; row <= range.e.r + 1; row += 1) {
    const orderCode = String(cell("A", row) ?? "").trim();
    if (!orderCode.startsWith("MO-")) continue;

    const itemName = String(cell("B", row) ?? "").trim();
    const qty = toNumber(cell("C", row));
    if (!itemName || qty <= 0 || /^\d+(?:[.,]\d+)?$/.test(itemName)) continue;

    const discount = toNumber(cell("G", row));
    const inlineSku = String(cell("P", row) ?? "").replace(/\s+/g, "").trim().toUpperCase();
    const inlineCatalogName = String(cell("Q", row) ?? "").trim().toLowerCase();
    const inlineSkuMatchesItem = inlineSku && inlineCatalogName === itemName.toLowerCase();
    const sku = (inlineSkuMatchesItem ? inlineSku : "") || nameToSku.get(itemName.toLowerCase()) || "";
    const unitPrice = toNumber(cell("D", row));
    const grossLine = toNumber(cell("E", row));
    const vatLine = toNumber(cell("L", row));
    const totalLine = toNumber(cell("M", row));

    const existing = grouped.get(orderCode) ?? {
      orderCode,
      discount,
      customer: undefined,
      notes: undefined,
      items: [],
      expectedSubtotal: 0,
      expectedVAT: 0,
      expectedGrandTotal: 0,
    };

    existing.discount = discount;
    existing.expectedSubtotal += grossLine;
    existing.expectedVAT += vatLine;
    existing.expectedGrandTotal += totalLine;
    existing.items.push({ sku, qty, unitPrice });
    grouped.set(orderCode, existing);
  }

  return [...grouped.values()];
}

export class ExcelReader {
  static readOrders(filePath: string): OrderInput[] {
    const workbook = XLSX.readFile(filePath);
    if (workbook.Sheets["Orders"] && workbook.Sheets["Items"] && workbook.Sheets["Expected"]) {
      return readClassicOrderFormat(workbook);
    }

    const directSheet = detectSheetName(workbook.SheetNames, [/^chi tiết order/i, /^chi tiet order/i]);
    if (directSheet) {
      return readDirectOrderWorkbook(workbook, directSheet);
    }

    throw new Error(`Could not find supported order sheets in ${filePath}`);
  }

  static readBomWorkbook(filePath: string): BomWorkbookData {
    const workbook = XLSX.readFile(filePath);
    const bomSheetName =
      detectSheetName(workbook.SheetNames, [/^bom cost$/i, /^bom product$/i, /^bom/i]) ?? workbook.SheetNames[0];

    const rows = XLSX.utils.sheet_to_json<(string | number)[]>(workbook.Sheets[bomSheetName], {
      header: 1,
      defval: "",
    });

    const headerIndex = rows.findIndex((row) => normalizeHeader(row[0]) === "level" || normalizeHeader(row[0]) === "sp code");
    const dataRows = headerIndex >= 0 ? rows.slice(headerIndex + 1) : rows;
    const lines: BomSourceLine[] = [];

    for (const row of dataRows) {
      if (!String(row[0] ?? "").trim() && !String(row[1] ?? "").trim()) continue;
      if (!String(row[1] ?? "").trim().startsWith("SP")) continue;

      const firstCell = normalizeHeader(row[0]);
      if (firstCell === "level") continue;

      const isLevelFormat = String(row[0] ?? "").trim() !== "" && !Number.isNaN(Number(row[0]));

      if (isLevelFormat) {
        lines.push({
          level: toNumber(row[0]),
          spCode: String(row[1] ?? "").trim(),
          spName: String(row[2] ?? "").trim(),
          btpCode: String(row[3] ?? "").trim(),
          btpName: String(row[4] ?? "").trim(),
          qty: toNumber(row[5]),
          unit: String(row[6] ?? "").trim(),
          componentType: String(row[7] ?? "").trim(),
          componentCode: String(row[8] ?? "").trim(),
          componentName: String(row[9] ?? "").trim(),
          purchasePrice: toNumber(row[10]),
          purchaseUnit: String(row[11] ?? "").trim(),
          conversionRate: toNumber(row[12]),
          unitPrice: toNumber(row[13]),
          usageQty: toNumber(row[14]),
          wasteRate: String(row[15] ?? "").trim(),
        });
      } else {
        lines.push({
          level: 0,
          spCode: String(row[0] ?? "").trim(),
          spName: String(row[1] ?? "").trim(),
          btpCode: String(row[2] ?? "").trim(),
          btpName: String(row[3] ?? "").trim(),
          qty: toNumber(row[4]),
          unit: String(row[5] ?? "").trim(),
          componentType: "NL/BTP",
          componentCode: String(row[6] ?? "").trim(),
          componentName: String(row[7] ?? "").trim(),
          purchasePrice: toNumber(row[13]),
          purchaseUnit: "",
          conversionRate: 0,
          unitPrice: 0,
          usageQty: toNumber(row[8]),
          wasteRate: String(row[10] ?? "").trim(),
        });
      }
    }

    const orderSheetName = detectSheetName(workbook.SheetNames, [/^chi tiết order/i, /^chi tiet order/i]);
    const catalogProducts = readCatalogProducts(workbook, orderSheetName);
    return {
      sourceFile: filePath,
      bomSheetName,
      orderSheetName,
      lines,
      catalogProducts,
    };
  }
}
