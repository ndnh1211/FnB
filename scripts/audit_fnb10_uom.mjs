import fs from "node:fs/promises";
import path from "node:path";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const DATASET_PATH = path.join(WORKDIR, "artifacts", "fnb10-source", "dataset.json");
const CONTROL_UOM_PATH = path.join(WORKDIR, "artifacts", "fnb10-uom-audit", "bom-control-uom.json");
const OUTPUT_DIR = path.join(WORKDIR, "artifacts", "fnb10-uom-audit");
const REPORT_PATH = path.join(OUTPUT_DIR, "uom-report.json");
const CSV_PATH = path.join(OUTPUT_DIR, "uom-report.csv");

async function apiRequest(method, url, token, body) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  return { ok: response.ok, status: response.status, json, text };
}

async function login() {
  const result = await apiRequest("POST", `${API}/auth/login`, null, {
    username: USERNAME,
    password: PASSWORD,
  });
  if (!result.ok) throw new Error(`Login failed: ${result.status} ${result.text}`);
  return result.json.AccessToken;
}

function withToken(pathname, token) {
  return `${API}${pathname}${pathname.includes("?") ? "&" : "?"}access_token=${token}`;
}

function normalizeCode(code) {
  return String(code || "").trim().toUpperCase();
}

function csvEscape(value) {
  const text = String(value ?? "");
  return `"${text.replaceAll('"', '""')}"`;
}

function expectedProductUom(sku, control) {
  if (control.parent_uom[sku]) return control.parent_uom[sku];
  if (sku.startsWith("AL")) return "Cái";
  if (sku.startsWith("NL")) return "Gr";
  if (sku.startsWith("BTP")) return "Gr";
  if (sku.startsWith("SP")) return "Phần";
  return "";
}

function expectedBomLineUom(parentSku, componentSku, control) {
  return control.line_uom[parentSku]?.[componentSku] || (componentSku.startsWith("NL") || componentSku.startsWith("BTP") ? "Gr" : "");
}

async function main() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  const [dataset, control] = await Promise.all([
    fs.readFile(DATASET_PATH, "utf8").then((text) => JSON.parse(text)),
    fs.readFile(CONTROL_UOM_PATH, "utf8").then((text) => JSON.parse(text)),
  ]);
  const token = await login();

  const productListResult = await apiRequest(
    "GET",
    withToken("/product/products?page=0&limit=200&sort_updated_at=desc", token),
    token,
  );
  const bomListResult = await apiRequest(
    "GET",
    withToken("/manufacturing/boms?page=0&limit=200", token),
    token,
  );
  if (!productListResult.ok) throw new Error(`Product list failed: ${productListResult.status} ${productListResult.text}`);
  if (!bomListResult.ok) throw new Error(`BOM list failed: ${bomListResult.status} ${bomListResult.text}`);

  const products = productListResult.json.items;
  const productBySku = new Map(products.map((product) => [normalizeCode(product.sku), product]));
  const variantById = new Map();
  for (const product of products) {
    for (const variant of product.variants || []) {
      variantById.set(variant.id, { product, variant });
    }
  }

  const workbookSkus = new Set([
    ...dataset.products.map((item) => normalizeCode(item.code)),
    ...dataset.btp_items.map((item) => normalizeCode(item.code)),
    ...dataset.nl_items.map((item) => normalizeCode(item.code)),
  ]);

  const skuRows = [];
  for (const sku of [...workbookSkus].sort()) {
    const product = productBySku.get(sku);
    if (!product) {
      skuRows.push({
        sku,
        product_type: "MISSING_PRODUCT",
        expected_uom: expectedProductUom(sku, control),
        actual_uom: "",
        status: "MISSING_PRODUCT",
      });
      continue;
    }
    const detailResult = await apiRequest("GET", withToken(`/product/products/${product.id}`, token), token);
    if (!detailResult.ok) {
      skuRows.push({
        sku,
        product_type: product.product_type || "",
        expected_uom: expectedProductUom(sku, control),
        actual_uom: `DETAIL_FETCH_FAILED ${detailResult.status}`,
        status: "FAILED",
      });
      continue;
    }
    const variant = detailResult.json.variants?.[0];
    const expected = expectedProductUom(sku, control);
    const actual = variant?.unit?.name || "";
    skuRows.push({
      sku,
      product_type: detailResult.json.product_type || "",
      expected_uom: expected,
      actual_uom: actual,
      status: actual === expected ? "OK" : "MISSING_OR_MISMATCH",
    });
  }

  const activeBoms = bomListResult.json.items.filter((item) => item.status === "ACTIVE");
  const bomRows = [];
  for (const bom of activeBoms) {
    const detailResult = await apiRequest("GET", withToken(`/manufacturing/boms/${bom.id}`, token), token);
    if (!detailResult.ok) {
      bomRows.push({
        sku: "",
        product_type: "BOM",
        expected_uom: "",
        actual_uom: `DETAIL_FETCH_FAILED ${detailResult.status}`,
        status: "FAILED",
      });
      continue;
    }
    const detail = detailResult.json.data;
    const sku = normalizeCode(detail.bom_header.sku);
    const expectedHeader = expectedProductUom(sku, control);
    bomRows.push({
      sku,
      product_type: sku.startsWith("BTP") ? "BOM_HEADER_BTP" : "BOM_HEADER_SP",
      expected_uom: expectedHeader,
      actual_uom: detail.bom_header.uom || "",
      status: detail.bom_header.uom === expectedHeader ? "OK" : "MISSING_OR_MISMATCH",
      bom_id: bom.id,
      version: detail.bom_header.version,
    });

    for (const line of detail.bom_lines || []) {
      const component = variantById.get(line.component_variant_id);
      const componentSku = normalizeCode(component?.product?.sku || "");
      const expectedLine = expectedBomLineUom(sku, componentSku, control);
      bomRows.push({
        sku,
        product_type: `BOM_LINE -> ${componentSku || line.component_variant_id}`,
        expected_uom: expectedLine,
        actual_uom: line.uom || "",
        status: line.uom === expectedLine ? "OK" : "MISSING_OR_MISMATCH",
        bom_id: bom.id,
        version: detail.bom_header.version,
      });
    }
  }

  const report = {
    workbook: dataset.workbook,
    uomWorkbook: control.workbook,
    generatedAt: new Date().toISOString(),
    sku_rows: skuRows,
    bom_rows: bomRows,
    summary: {
      sku_ok: skuRows.filter((row) => row.status === "OK").length,
      sku_mismatch: skuRows.filter((row) => row.status !== "OK").length,
      bom_ok: bomRows.filter((row) => row.status === "OK").length,
      bom_mismatch: bomRows.filter((row) => row.status !== "OK").length,
    },
  };

  const csvLines = [
    ["SKU", "Product Type", "Expected UOM", "Actual UOM", "Status"].map(csvEscape).join(","),
    ...skuRows.map((row) => [row.sku, row.product_type, row.expected_uom, row.actual_uom, row.status].map(csvEscape).join(",")),
    ...bomRows.map((row) => [row.sku, row.product_type, row.expected_uom, row.actual_uom, row.status].map(csvEscape).join(",")),
  ];

  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  await fs.writeFile(CSV_PATH, csvLines.join("\n"), "utf8");
  console.log(JSON.stringify(report.summary, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
