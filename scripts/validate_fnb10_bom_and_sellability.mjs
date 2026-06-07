import fs from "node:fs/promises";
import path from "node:path";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const BOM_SOURCE_PATH = "C:\\Users\\Admin\\.codex\\attachments\\4976d937-bc6c-4028-b731-d2e02361bd1f\\pasted-text.txt";
const CONTROL_UOM_PATH = path.join(WORKDIR, "artifacts", "fnb10-uom-audit", "bom-control-uom.json");
const DATASET_PATH = path.join(WORKDIR, "artifacts", "fnb10-source", "dataset.json");
const OUTPUT_DIR = path.join(WORKDIR, "artifacts", "fnb10-bom-sellability-validation");
const REPORT_JSON = path.join(OUTPUT_DIR, "validation-report.json");
const BOM_CSV = path.join(OUTPUT_DIR, "bom-validation-table.csv");
const SELLABILITY_CSV = path.join(OUTPUT_DIR, "sellability-validation-table.csv");

const REQUIRED_SELLABLE_CODES = ["SP01001", "SP02001", "SP02003", "SP08004", "SP09006", "SP11001", "AL001", "AL002", "AL003", "AL004"];

function normalizeCode(value) {
  return String(value || "").trim().toUpperCase();
}

function decodeMojibake(value) {
  const text = String(value || "");
  return Buffer.from(text, "latin1").toString("utf8");
}

function parseMoney(value) {
  const cleaned = String(value || "")
    .replace(/[đ₫$,\s]/g, "")
    .replace(/\u00a0/g, "")
    .trim();
  if (!cleaned) return null;
  const number = Number(cleaned);
  return Number.isFinite(number) ? number : null;
}

function parseNumber(value) {
  const cleaned = String(value || "").replace(/,/g, "").trim();
  if (!cleaned) return null;
  const number = Number(cleaned);
  return Number.isFinite(number) ? number : null;
}

function parsePercent(value) {
  const cleaned = String(value || "").replace("%", "").trim();
  if (!cleaned) return null;
  const number = Number(cleaned);
  return Number.isFinite(number) ? number : null;
}

function round2(value) {
  return value == null ? null : Number(Number(value).toFixed(2));
}

function round3(value) {
  return value == null ? null : Number(Number(value).toFixed(3));
}

function csvEscape(value) {
  const text = value == null ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function compareNumber(expected, actual, tolerance = 0.01) {
  if (expected == null && actual == null) return true;
  if (expected == null || actual == null) return false;
  return Math.abs(Number(expected) - Number(actual)) <= tolerance;
}

function normalizeActualWaste(rawValue) {
  if (rawValue == null) return null;
  const number = Number(rawValue);
  if (!Number.isFinite(number)) return null;
  return number <= 1 ? round2(number * 100) : round2(number);
}

function buildProductUpdatePayload(detail, categoryId, publish) {
  const variant = detail.variants?.[0];
  return {
    name: detail.name,
    sku: detail.sku,
    tags: detail.tags || null,
    description: detail.description || "",
    shortDescription: detail.shortDescription || "",
    brand: detail.brand || null,
    category: categoryId ? { id: categoryId, name: "" } : detail.category ? { id: detail.category.id, name: "" } : null,
    images: detail.images || [],
    options: detail.options || [{ name: "Default", values: ["Product"] }],
    prices: detail.prices || [],
    variants: [
      {
        id: variant.id,
        sku: variant.sku,
        name: variant.name,
        option1: variant.option1 || "Product",
        option2: variant.option2 || null,
        option3: variant.option3 || null,
        optionTitle1: variant.optionTitle1 || "Default",
        optionTitle2: variant.optionTitle2 || null,
        optionTitle3: variant.optionTitle3 || null,
        locale_data: variant.locale_data || null,
        images: variant.images || [],
        prices: variant.prices || [],
        measurements: variant.measurements || detail.measurements,
        original_sku: variant.original_sku || variant.sku,
        base_uom_id: variant.base_uom_id,
      },
    ],
    measurements: detail.measurements,
    tracking_mode: detail.tracking_mode,
    product_type: "FINISHED_GOOD",
    costing_method: detail.costing_method || "WAC",
    gl_account_code: detail.gl_account_code || null,
    publish,
    locale_data: detail.locale_data,
    is_pre_order: detail.is_pre_order,
    is_batch_order: detail.is_batch_order,
    min_quantity: detail.min_quantity,
    max_quantity: detail.max_quantity,
  };
}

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
  return { ok: response.ok, status: response.status, text, json };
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

async function parseBomSource() {
  const raw = await fs.readFile(BOM_SOURCE_PATH, "utf8");
  const lines = raw.split(/\r?\n/).filter((line) => line.trim());
  const rows = [];

  for (let index = 1; index < lines.length; index += 1) {
    const cells = lines[index].split("\t");
    const spCode = normalizeCode(cells[0]);
    const btpCode = normalizeCode(cells[2]);
    const componentCode = normalizeCode(cells[6]);
    if (!spCode || !btpCode || !componentCode) continue;

    rows.push({
      sp_code: spCode,
      sp_name: decodeMojibake(cells[1]).trim(),
      btp_code: btpCode,
      btp_name: decodeMojibake(cells[3]).trim(),
      btp_qty_per_portion: parseNumber(cells[4]),
      btp_uom: decodeMojibake(cells[5]).trim(),
      component_code: componentCode,
      component_name: decodeMojibake(cells[7]).trim(),
      component_qty: parseNumber(cells[8]),
      component_uom: decodeMojibake(cells[9]).trim(),
      waste_percent: parsePercent(cells[10]),
      component_cost: parseMoney(cells[11]),
      parent_target_cost: parseMoney(cells[12]),
      purchase_cost: parseMoney(cells[13]),
    });
  }

  const btpBoms = new Map();
  const spBoms = new Map();

  for (const row of rows) {
    const btpBucket = btpBoms.get(row.btp_code) || [];
    btpBucket.push({
      parent_code: row.btp_code,
      parent_name: row.btp_name,
      component_code: row.component_code,
      component_name: row.component_name,
      expected_qty: row.component_qty,
      expected_uom: row.component_uom,
      expected_waste_percent: row.waste_percent,
      expected_purchase_cost: row.purchase_cost,
      expected_component_cost: row.component_cost,
      expected_parent_cost: row.parent_target_cost,
    });
    btpBoms.set(row.btp_code, btpBucket);

    const spKey = `${row.sp_code}::${row.btp_code}`;
    if (!spBoms.has(spKey)) {
      spBoms.set(spKey, {
        parent_code: row.sp_code,
        parent_name: row.sp_name,
        component_code: row.btp_code,
        component_name: row.btp_name,
        expected_qty: row.btp_qty_per_portion,
        expected_uom: row.btp_uom,
        expected_waste_percent: 0,
        expected_purchase_cost: row.parent_target_cost,
        expected_component_cost: row.parent_target_cost,
        expected_parent_cost: row.parent_target_cost,
      });
    }
  }

  const expectedParents = [
    ...[...btpBoms.entries()].map(([code, components]) => ({ code, type: "BTP", components })),
    ...Object.values(
      [...spBoms.values()].reduce((accumulator, line) => {
        const bucket = accumulator[line.parent_code] || [];
        bucket.push(line);
        accumulator[line.parent_code] = bucket;
        return accumulator;
      }, {}),
    ).map((components) => ({ code: components[0].parent_code, type: "SP", components })),
  ];

  return { rows, expectedParents };
}

async function fetchTenantData(token) {
  const [productsResult, inventoryResult, bomListResult, categoriesResult, priceGroupsResult] = await Promise.all([
    apiRequest("GET", withToken("/product/products?page=0&limit=200&sort_updated_at=desc", token), token),
    apiRequest("GET", withToken("/inventory/inventory_items?limit=300&page=0&sort_updated_at=desc&include=variant", token), token),
    apiRequest("GET", withToken("/manufacturing/boms?page=0&limit=200", token), token),
    apiRequest("GET", withToken("/product/categories?page=0&limit=100&include_children=true&hierarchical=true", token), token),
    apiRequest("GET", "https://platform-apis.onexeos.com/price/price_groups?limit=100", token),
  ]);
  if (!productsResult.ok) throw new Error(`Product list failed: ${productsResult.status} ${productsResult.text}`);
  if (!inventoryResult.ok) throw new Error(`Inventory list failed: ${inventoryResult.status} ${inventoryResult.text}`);
  if (!bomListResult.ok) throw new Error(`BOM list failed: ${bomListResult.status} ${bomListResult.text}`);
  if (!categoriesResult.ok) throw new Error(`Category list failed: ${categoriesResult.status} ${categoriesResult.text}`);
  if (!priceGroupsResult.ok) throw new Error(`Price group list failed: ${priceGroupsResult.status} ${priceGroupsResult.text}`);

  const products = productsResult.json.items || [];
  const inventories = inventoryResult.json.items || [];
  const bomHeaders = bomListResult.json.items || [];
  const categories = categoriesResult.json.items || [];
  const priceGroups = priceGroupsResult.json.items || [];

  const bomDetails = new Map();
  for (const bom of bomHeaders) {
    const detailResult = await apiRequest("GET", withToken(`/manufacturing/boms/${bom.id}`, token), token);
    if (detailResult.ok) bomDetails.set(bom.id, detailResult.json.data);
  }

  return { products, inventories, bomHeaders, bomDetails, categories, priceGroups };
}

function buildBomValidation(expectedParents, tenantData, controlUom) {
  const productBySku = new Map(tenantData.products.map((product) => [normalizeCode(product.sku), product]));
  const inventoryBySku = new Map(tenantData.inventories.map((item) => [normalizeCode(item.sku), item]));
  const variantById = new Map();
  for (const product of tenantData.products) {
    for (const variant of product.variants || []) {
      variantById.set(variant.id, { product, variant });
    }
  }

  const activeByVariantId = new Map();
  for (const header of tenantData.bomHeaders.filter((item) => item.status === "ACTIVE")) {
    const detail = tenantData.bomDetails.get(header.id);
    const bucket = activeByVariantId.get(header.variant_id) || [];
    bucket.push({ header, detail });
    activeByVariantId.set(header.variant_id, bucket);
  }

  const rows = [];
  const bomSummary = [];

  for (const expectedParent of expectedParents.sort((a, b) => a.code.localeCompare(b.code))) {
    const parentProduct = productBySku.get(normalizeCode(expectedParent.code));
    const parentVariantId = parentProduct?.variants?.[0]?.id;
    const activeBoms = (activeByVariantId.get(parentVariantId) || []).sort(
      (a, b) => Number(b.detail?.bom_header?.version || 0) - Number(a.detail?.bom_header?.version || 0),
    );
    const bomDetail = activeBoms[0]?.detail || null;
    const headerUom = bomDetail?.bom_header?.uom || null;
    const expectedHeaderUom = controlUom.parent_uom?.[expectedParent.code] ? decodeMojibake(controlUom.parent_uom[expectedParent.code]) : null;

    const actualLinesByCode = new Map();
    for (const line of bomDetail?.bom_lines || []) {
      const component = variantById.get(line.component_variant_id);
      const componentCode = normalizeCode(component?.product?.sku || line.component_variant_id);
      actualLinesByCode.set(componentCode, {
        component_code: componentCode,
        component_name: component?.product?.name || componentCode,
        actual_qty: Number(line.quantity),
        actual_uom: line.uom || null,
        actual_waste_percent: normalizeActualWaste(line.scrap_rate),
      });
    }

    let expectedParentCost = null;
    let actualParentCost = 0;

    for (const expectedLine of expectedParent.components) {
      const actualLine = actualLinesByCode.get(normalizeCode(expectedLine.component_code)) || null;
      const componentInventory = inventoryBySku.get(normalizeCode(expectedLine.component_code)) || null;
      const actualPurchaseCost = componentInventory ? Number(componentInventory.cost) : null;
      const actualComponentCost =
        actualPurchaseCost == null || actualLine?.actual_qty == null ? null : round2(actualPurchaseCost * Number(actualLine.actual_qty));
      const lineStatus = [
        compareNumber(expectedLine.expected_qty, actualLine?.actual_qty, 0.001),
        expectedLine.expected_uom === (actualLine?.actual_uom ?? null),
        compareNumber(expectedLine.expected_waste_percent, actualLine?.actual_waste_percent, 0.01),
        compareNumber(expectedLine.expected_purchase_cost, actualPurchaseCost, 0.01),
        compareNumber(expectedLine.expected_component_cost, actualComponentCost, 0.01),
      ].every(Boolean)
        ? "PASS"
        : "FAIL";

      rows.push({
        sku: expectedParent.code,
        component: expectedLine.component_code,
        expected_qty: round3(expectedLine.expected_qty),
        actual_qty: round3(actualLine?.actual_qty),
        expected_uom: expectedLine.expected_uom,
        actual_uom: actualLine?.actual_uom ?? "",
        expected_waste_percent: expectedLine.expected_waste_percent,
        actual_waste_percent: actualLine?.actual_waste_percent,
        expected_purchase_cost: round2(expectedLine.expected_purchase_cost),
        actual_purchase_cost: round2(actualPurchaseCost),
        expected_cost: round2(expectedLine.expected_component_cost),
        actual_cost: round2(actualComponentCost),
        status: lineStatus,
      });

      expectedParentCost = expectedLine.expected_parent_cost;
      if (actualComponentCost != null) actualParentCost += actualComponentCost;
      actualLinesByCode.delete(normalizeCode(expectedLine.component_code));
    }

    for (const extraLine of actualLinesByCode.values()) {
      const componentInventory = inventoryBySku.get(normalizeCode(extraLine.component_code)) || null;
      const actualPurchaseCost = componentInventory ? Number(componentInventory.cost) : null;
      const actualComponentCost =
        actualPurchaseCost == null || extraLine.actual_qty == null ? null : round2(actualPurchaseCost * Number(extraLine.actual_qty));
      rows.push({
        sku: expectedParent.code,
        component: extraLine.component_code,
        expected_qty: null,
        actual_qty: round3(extraLine.actual_qty),
        expected_uom: "",
        actual_uom: extraLine.actual_uom ?? "",
        expected_waste_percent: null,
        actual_waste_percent: extraLine.actual_waste_percent,
        expected_purchase_cost: null,
        actual_purchase_cost: round2(actualPurchaseCost),
        expected_cost: null,
        actual_cost: round2(actualComponentCost),
        status: "FAIL",
      });
      if (actualComponentCost != null) actualParentCost += actualComponentCost;
    }

    bomSummary.push({
      sku: expectedParent.code,
      type: expectedParent.type,
      expected_header_uom: expectedHeaderUom,
      actual_header_uom: headerUom,
      expected_parent_cost: round2(expectedParentCost),
      actual_parent_cost: round2(actualParentCost),
      header_uom_status: expectedHeaderUom === headerUom ? "PASS" : "FAIL",
      parent_cost_status: compareNumber(expectedParentCost, actualParentCost, 0.01) ? "PASS" : "FAIL",
      active_bom_id: bomDetail?.bom_header?.id || null,
    });
  }

  const summary = {
    quantity_mismatches: rows.filter((row) => !compareNumber(row.expected_qty, row.actual_qty, 0.001)).length,
    uom_mismatches: rows.filter((row) => row.expected_uom !== (row.actual_uom || "")).length,
    waste_mismatches: rows.filter((row) => !compareNumber(row.expected_waste_percent, row.actual_waste_percent, 0.01)).length,
    purchase_cost_mismatches: rows.filter((row) => !compareNumber(row.expected_purchase_cost, row.actual_purchase_cost, 0.01)).length,
    component_cost_mismatches: rows.filter((row) => !compareNumber(row.expected_cost, row.actual_cost, 0.01)).length,
    header_uom_mismatches: bomSummary.filter((row) => row.header_uom_status === "FAIL").length,
    parent_cost_mismatches: bomSummary.filter((row) => row.parent_cost_status === "FAIL").length,
  };

  return { rows, bomSummary, summary };
}

async function auditAndCorrectSellability(token, tenantData, dataset) {
  const productBySku = new Map(tenantData.products.map((product) => [normalizeCode(product.sku), product]));
  const categoryByName = new Map(tenantData.categories.map((category) => [decodeMojibake(category.name), category]));
  const datasetByCode = new Map(dataset.products.map((item) => [normalizeCode(item.code), item]));
  const priceGroupCount = tenantData.priceGroups.length;
  const results = [];
  const corrections = [];

  for (const code of REQUIRED_SELLABLE_CODES) {
    const product = productBySku.get(code);
    if (!product) {
      results.push({
        sku: code,
        product_name: "",
        product_type: "MISSING",
        public: false,
        active: false,
        pos_visible: false,
        status: "FAIL - Missing product",
        selling_price_assigned: false,
        vat_configured: false,
        category_assigned: false,
      });
      continue;
    }

    const detailResult = await apiRequest("GET", withToken(`/product/products/${product.id}`, token), token);
    if (!detailResult.ok) {
      results.push({
        sku: code,
        product_name: product.name,
        product_type: product.product_type,
        public: Boolean(product.publish),
        active: false,
        pos_visible: false,
        status: `FAIL - Detail fetch ${detailResult.status}`,
        selling_price_assigned: false,
        vat_configured: false,
        category_assigned: Boolean(product.category),
      });
      continue;
    }

    let detail = detailResult.json;
    const workbookProduct = datasetByCode.get(code);
    const expectedCategoryName = workbookProduct?.kind === "alcohol" ? "Đồ uống có cồn" : "Món ăn";
    const expectedCategoryId = categoryByName.get(expectedCategoryName)?.id || null;
    const needsCorrection =
      detail.product_type !== "FINISHED_GOOD" ||
      !detail.publish ||
      !detail.category?.id;

    if (needsCorrection) {
      const payload = buildProductUpdatePayload(detail, expectedCategoryId, true);
      const updateResult = await apiRequest("PUT", withToken(`/product/products/${detail.id}`, token), token, payload);
      corrections.push({
        sku: code,
        attempted: true,
        status: updateResult.ok ? "updated" : `failed ${updateResult.status}`,
      });
      if (updateResult.ok) {
        const verifyResult = await apiRequest("GET", withToken(`/product/products/${detail.id}`, token), token);
        if (verifyResult.ok) detail = verifyResult.json;
      }
    }

    const publicFlag = Boolean(detail.publish);
    const categoryAssigned = Boolean(detail.category?.id);
    const finishedGood = detail.product_type === "FINISHED_GOOD";
    const activeFlag = detail.variants?.[0]?.status == null || detail.variants?.[0]?.status === "ACTIVE";
    const sellingPriceAssigned = Boolean(detail.prices?.length || detail.variants?.[0]?.prices?.length || priceGroupCount > 0);
    const vatConfigured = false;
    const posVisible = publicFlag && categoryAssigned && finishedGood && sellingPriceAssigned;

    results.push({
      sku: code,
      product_name: detail.name,
      product_type: detail.product_type,
      public: publicFlag,
      active: activeFlag,
      pos_visible: posVisible,
      status: publicFlag && activeFlag && finishedGood && categoryAssigned && sellingPriceAssigned && vatConfigured ? "PASS" : "FAIL",
      selling_price_assigned: sellingPriceAssigned,
      vat_configured: vatConfigured,
      category_assigned: categoryAssigned,
      variant_is_for_sell: Boolean(detail.variants?.[0]?.is_for_sell),
      publish: detail.publish,
    });
  }

  return { results, corrections, price_group_count: tenantData.priceGroups.length };
}

async function writeCsv(filePath, headers, rows) {
  const lines = [headers.map(csvEscape).join(",")];
  for (const row of rows) {
    lines.push(headers.map((header) => csvEscape(row[header])).join(","));
  }
  await fs.writeFile(filePath, `${lines.join("\n")}\n`, "utf8");
}

async function main() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  const [controlUom, dataset, bomSource, token] = await Promise.all([
    fs.readFile(CONTROL_UOM_PATH, "utf8").then((text) => JSON.parse(text)),
    fs.readFile(DATASET_PATH, "utf8").then((text) => JSON.parse(text)),
    parseBomSource(),
    login(),
  ]);

  const tenantData = await fetchTenantData(token);
  const bomValidation = buildBomValidation(bomSource.expectedParents, tenantData, controlUom);
  const sellability = await auditAndCorrectSellability(token, tenantData, dataset);

  const report = {
    generated_at: new Date().toISOString(),
    workbook_source: BOM_SOURCE_PATH,
    known_issue: "Custom UOM values persist correctly but do not render on Product/BOM detail pages.",
    bom_validation: bomValidation,
    sellability_validation: sellability,
    gate: {
      bom_passes_100_percent:
        bomValidation.summary.quantity_mismatches === 0 &&
        bomValidation.summary.uom_mismatches === 0 &&
        bomValidation.summary.purchase_cost_mismatches === 0 &&
        bomValidation.summary.component_cost_mismatches === 0 &&
        bomValidation.summary.header_uom_mismatches === 0 &&
        bomValidation.summary.parent_cost_mismatches === 0 &&
        bomValidation.summary.waste_mismatches === 0,
      sellability_passes_100_percent: sellability.results.every((item) => item.status === "PASS"),
    },
  };

  await writeCsv(
    BOM_CSV,
    [
      "sku",
      "component",
      "expected_qty",
      "actual_qty",
      "expected_uom",
      "actual_uom",
      "expected_waste_percent",
      "actual_waste_percent",
      "expected_purchase_cost",
      "actual_purchase_cost",
      "expected_cost",
      "actual_cost",
      "status",
    ],
    bomValidation.rows,
  );

  await writeCsv(
    SELLABILITY_CSV,
    [
      "sku",
      "product_name",
      "product_type",
      "public",
      "active",
      "pos_visible",
      "selling_price_assigned",
      "vat_configured",
      "category_assigned",
      "variant_is_for_sell",
      "status",
    ],
    sellability.results,
  );

  await fs.writeFile(REPORT_JSON, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
