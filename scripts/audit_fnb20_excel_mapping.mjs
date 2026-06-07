import fs from "node:fs/promises";
import path from "node:path";
import XLSX from "xlsx";

const WORKDIR = process.cwd();
const OUTPUT_DIR = path.join(WORKDIR, "artifacts", "fnb20-excel-audit");

function normalizeText(value) {
  return String(value ?? "").trim();
}

function normalizeName(value) {
  return normalizeText(value).toLowerCase().replace(/\s+/g, " ");
}

function toNumber(value) {
  if (typeof value === "number") return value;
  const cleaned = String(value ?? "").replace(/[^\d.-]/g, "");
  return cleaned ? Number(cleaned) : 0;
}

async function resolveWorkbookPath() {
  const downloadDir = path.join("C:", "Users", "Admin", "Downloads");
  const names = await fs.readdir(downloadDir);
  const fileName = names.find((name) => name.startsWith("20 ") && name.endsWith(".xlsx"));
  if (!fileName) throw new Error("20-order workbook not found in Downloads.");
  return path.join(downloadDir, fileName);
}

function toCsv(rows) {
  if (!rows.length) return "";
  const headers = Object.keys(rows[0]);
  const escape = (value) => {
    const text = String(value ?? "");
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [headers.join(","), ...rows.map((row) => headers.map((key) => escape(row[key])).join(","))].join("\n");
}

async function main() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  const workbookPath = await resolveWorkbookPath();
  const workbook = XLSX.readFile(workbookPath);
  const sheetName = workbook.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], {
    header: 1,
    defval: "",
    raw: true,
    blankrows: false,
  });

  const header = rows[2] || [];
  const dataRows = rows.slice(3).filter((row) => normalizeText(row[0]).startsWith("MO-"));

  const catalogRows = rows.slice(3).filter((row) => normalizeText(row[15]));
  const catalogByName = new Map();
  for (const row of catalogRows) {
    const name = normalizeName(row[16]);
    if (!name || catalogByName.has(name)) continue;
    catalogByName.set(name, {
      sku: normalizeText(row[15]),
      productName: normalizeText(row[16]),
      category: normalizeText(row[17]),
      sellingPrice: toNumber(row[19]),
      vatRate: Number(row[20] || 0),
      cost: Number(row[21] || 0),
    });
  }

  const actualOrderLines = dataRows.map((row, index) => {
    const orderNo = normalizeText(row[0]);
    const productName = normalizeText(row[1]);
    const qty = Number(row[2] || 0);
    const unitPrice = Number(row[3] || 0);
    const vatRate = Number(row[5] || 0);
    const vatAmount = Number(row[11] || 0);
    const lineTotal = Number(row[12] || 0);
    const catalogMatch = catalogByName.get(normalizeName(productName)) || null;
    return {
      rowNo: index + 4,
      orderNo,
      productName,
      resolvedSku: catalogMatch?.sku || "",
      qty,
      unitPrice,
      vatRate,
      vatAmount,
      lineTotal,
      resolvedPosName: catalogMatch?.productName || "",
      resolvedCategory: catalogMatch?.category || "",
      resolvedSellingPrice: catalogMatch?.sellingPrice ?? "",
      resolvedCatalogVatRate: catalogMatch?.vatRate ?? "",
      resolvedCost: catalogMatch?.cost ?? "",
    };
  });

  const parserRows = dataRows.map((row, index) => ({
    rowNo: index + 4,
    orderNo: normalizeText(row[0]),
    sourceProductName: normalizeText(row[1]),
    parsedSkuCurrentScript: normalizeText(row[15]),
    parsedProductNameCurrentScript: normalizeText(row[16]),
    parsedQtyCurrentScript: Number(row[2] || 0),
    parsedUnitPriceCurrentScript: Number(row[3] || 0),
    parsedVatAmountCurrentScript: Number(row[11] || 0),
    parsedLineTotalCurrentScript: Number(row[12] || 0),
  }));

  const mismatchRows = actualOrderLines.map((actual) => {
    const parsed = parserRows.find((row) => row.rowNo === actual.rowNo);
    const nameMismatch = normalizeName(actual.productName) !== normalizeName(parsed?.parsedProductNameCurrentScript || "");
    const skuMissing = !actual.resolvedSku;
    const wrongMappedSku = actual.resolvedSku && actual.resolvedSku !== parsed?.parsedSkuCurrentScript;
    return {
      rowNo: actual.rowNo,
      orderNo: actual.orderNo,
      actualProductName: actual.productName,
      resolvedSku: actual.resolvedSku,
      parserProductName: parsed?.parsedProductNameCurrentScript || "",
      parserSku: parsed?.parsedSkuCurrentScript || "",
      qty: actual.qty,
      unitPrice: actual.unitPrice,
      vatRate: actual.vatRate,
      lineTotal: actual.lineTotal,
      status: skuMissing || wrongMappedSku || nameMismatch ? "MISMATCH" : "MATCH",
      reason: skuMissing
        ? "No catalog match by POS name"
        : wrongMappedSku
          ? "Current parser reads SKU from catalog columns on the same row, not from order item name"
          : nameMismatch
            ? "Current parser reads POS product name from unrelated catalog row"
            : "Matched",
    };
  });

  const mismatchCount = mismatchRows.filter((row) => row.status === "MISMATCH").length;
  const sampleRows = mismatchRows.slice(0, 10);

  const rootCause = {
    workbook: workbookPath,
    sheet: sheetName,
    sheetRange: workbook.Sheets[sheetName]["!ref"],
    actualOrderArea: "A:M",
    catalogArea: "P:W",
    currentParserMapping: {
      orderNo: "A",
      qty: "C",
      unitPrice: "D",
      grossLine: "E",
      vatAmount: "L",
      lineTotal: "M",
      sku: "P",
      productName: "Q",
    },
    finding:
      "The sheet contains order detail on columns A:M and a separate product catalog on columns P:W. The current parser reads SKU and POS product name from columns P/Q on the same physical row as the order line, which causes cross-row mismatches whenever the catalog row is unrelated to the ordered item.",
    examples: sampleRows,
  };

  const headerAudit = header.map((value, index) => ({
    columnIndex: index,
    excelColumn: XLSX.utils.encode_col(index),
    header: value,
  }));

  await fs.writeFile(path.join(OUTPUT_DIR, "excel-header-audit.json"), JSON.stringify(headerAudit, null, 2), "utf8");
  await fs.writeFile(path.join(OUTPUT_DIR, "actual-order-lines.json"), JSON.stringify(actualOrderLines, null, 2), "utf8");
  await fs.writeFile(path.join(OUTPUT_DIR, "actual-order-lines.csv"), toCsv(actualOrderLines), "utf8");
  await fs.writeFile(path.join(OUTPUT_DIR, "current-parser-lines.json"), JSON.stringify(parserRows, null, 2), "utf8");
  await fs.writeFile(path.join(OUTPUT_DIR, "current-parser-lines.csv"), toCsv(parserRows), "utf8");
  await fs.writeFile(path.join(OUTPUT_DIR, "mismatch-report.json"), JSON.stringify(mismatchRows, null, 2), "utf8");
  await fs.writeFile(path.join(OUTPUT_DIR, "root-cause-report.json"), JSON.stringify(rootCause, null, 2), "utf8");

  const markdown = [
    "# Fnb20 Excel Audit",
    "",
    `Workbook: ${workbookPath}`,
    `Sheet: ${sheetName}`,
    `Range: ${workbook.Sheets[sheetName]["!ref"]}`,
    "",
    "## Root Cause",
    rootCause.finding,
    "",
    "## Header Mapping",
    "| Column | Header |",
    "| --- | --- |",
    ...headerAudit.map((row) => `| ${row.excelColumn} | ${row.header} |`),
    "",
    "## Mismatch Summary",
    `Total order lines audited: ${actualOrderLines.length}`,
    `Mismatch count: ${mismatchCount}`,
    "",
    "## Sample Mismatches",
    "| Row | Order | Actual Product | Resolved SKU | Parser Product | Parser SKU | Status |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...sampleRows.map(
      (row) =>
        `| ${row.rowNo} | ${row.orderNo} | ${row.actualProductName} | ${row.resolvedSku} | ${row.parserProductName} | ${row.parserSku} | ${row.status} |`,
    ),
  ];
  await fs.writeFile(path.join(OUTPUT_DIR, "root-cause-report.md"), markdown.join("\n"), "utf8");

  console.log(JSON.stringify({
    workbook: workbookPath,
    sheet: sheetName,
    totalOrderLines: actualOrderLines.length,
    mismatchCount,
    sampleRows,
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
