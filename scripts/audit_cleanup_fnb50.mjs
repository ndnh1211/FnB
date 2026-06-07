import fs from "node:fs/promises";
import path from "node:path";
import XLSX from "xlsx";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "Test_FnB_50";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const COPY_WORKBOOK = "C:\\Users\\Admin\\Downloads\\Bản sao của PnL FnB (50 đơn).xlsx";
const ORIGINAL_WORKBOOK = "C:\\Users\\Admin\\Downloads\\PnL FnB (50 đơn).xlsx";
const OUTPUT_DIR = path.join(WORKDIR, "artifacts", "fnb50-cleanup");
const REPORT_PATH = path.join(OUTPUT_DIR, "cleanup-report.json");

const FORBIDDEN_NAME_PATTERNS = [
  /^SP\s*TEST\b/i,
  /^BTP\s*TEST\b/i,
  /^NL\s*TEST\b/i,
  /^DUMMY\b/i,
  /^SAMPLE\b/i,
  /^DEMO\b/i,
];

const FORBIDDEN_SKU_PATTERNS = [
  /^SPTEST/i,
  /^BTPTEST/i,
  /^NLTEST/i,
  /^DUMMY/i,
  /^SAMPLE/i,
  /^DEMO/i,
];

function normalizeText(value) {
  return String(value ?? "").trim();
}

function normalizeSku(value) {
  return normalizeText(value).toUpperCase();
}

function apiUrl(pathname, token) {
  return `${API}${pathname}${pathname.includes("?") ? "&" : "?"}access_token=${token}`;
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
  if (!result.ok || !result.json?.AccessToken) {
    throw new Error(`Login failed: ${result.status} ${result.text}`);
  }
  return result.json.AccessToken;
}

function chooseWorkbook() {
  const copyWorkbook = XLSX.readFile(COPY_WORKBOOK, { cellDates: false });
  if (copyWorkbook.SheetNames.includes("BOM product")) {
    return {
      workbook: copyWorkbook,
      workbookPath: COPY_WORKBOOK,
      fallbackUsed: false,
      reason: null,
    };
  }

  const originalWorkbook = XLSX.readFile(ORIGINAL_WORKBOOK, { cellDates: false });
  if (!originalWorkbook.SheetNames.includes("BOM product")) {
    throw new Error("No workbook with sheet 'BOM product' was found.");
  }

  return {
    workbook: originalWorkbook,
    workbookPath: ORIGINAL_WORKBOOK,
    fallbackUsed: true,
    reason: "The provided copy does not contain the BOM sheet, so the original companion workbook was used.",
  };
}

function buildSourceSkuSet(workbook) {
  const bomSheet = workbook.Sheets["BOM product"];
  if (!bomSheet) {
    throw new Error("Sheet 'BOM product' not found.");
  }

  const rows = XLSX.utils.sheet_to_json(bomSheet, {
    header: 1,
    raw: false,
    blankrows: false,
    defval: "",
  });

  const finishedGoods = new Set();
  const semiFinished = new Set();
  const rawMaterials = new Set();

  for (const row of rows) {
    const spCode = normalizeSku(row[0]);
    const btpCode = normalizeSku(row[2]);
    const componentCode = normalizeSku(row[6]);

    if (/^(SP|AL)\d+$/i.test(spCode)) finishedGoods.add(spCode);
    if (/^BTP\d+$/i.test(btpCode)) semiFinished.add(btpCode);
    if (/^NL\d+$/i.test(componentCode)) rawMaterials.add(componentCode);
    if (/^BTP\d+$/i.test(componentCode)) semiFinished.add(componentCode);
  }

  const all = new Set([...finishedGoods, ...semiFinished, ...rawMaterials]);
  return {
    finishedGoods: [...finishedGoods].sort(),
    semiFinished: [...semiFinished].sort(),
    rawMaterials: [...rawMaterials].sort(),
    all: [...all].sort(),
  };
}

async function listProducts(token) {
  const result = await apiRequest(
    "GET",
    apiUrl("/product/products?page=0&limit=500&sort_updated_at=desc", token),
    token,
  );
  if (!result.ok) {
    throw new Error(`Product list failed: ${result.status} ${result.text}`);
  }
  return result.json?.items ?? [];
}

function isForbiddenRecord(product) {
  const sku = normalizeSku(product.sku);
  const name = normalizeText(product.name);
  return FORBIDDEN_SKU_PATTERNS.some((pattern) => pattern.test(sku)) ||
    FORBIDDEN_NAME_PATTERNS.some((pattern) => pattern.test(name));
}

function isManagedProductType(product) {
  return ["RAW_MATERIAL", "SEMI_FINISHED", "FINISHED_GOOD"].includes(product.product_type);
}

async function deleteProduct(token, product) {
  return apiRequest("DELETE", apiUrl(`/product/products/${product.id}`, token), token);
}

function compareSets(sourceSkus, erpSkus) {
  const sourceSet = new Set(sourceSkus);
  const erpSet = new Set(erpSkus);
  const extra = erpSkus.filter((sku) => !sourceSet.has(sku)).sort();
  const missing = sourceSkus.filter((sku) => !erpSet.has(sku)).sort();
  return {
    extra,
    missing,
    countMatches: erpSkus.length === sourceSkus.length,
    setMatches: extra.length === 0 && missing.length === 0,
  };
}

async function main() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  const source = chooseWorkbook();
  const sourceSkus = buildSourceSkuSet(source.workbook);
  const token = await login();

  const beforeProducts = (await listProducts(token))
    .filter(isManagedProductType)
    .map((product) => ({
      id: product.id,
      sku: normalizeSku(product.sku),
      name: normalizeText(product.name),
      type: product.product_type,
      forbidden: isForbiddenRecord(product),
    }));

  const sourceSkuSet = new Set(sourceSkus.all);
  const deletionCandidates = beforeProducts.filter((product) =>
    !sourceSkuSet.has(product.sku) || product.forbidden
  );

  const deletions = [];
  for (const product of deletionCandidates) {
    const result = await deleteProduct(token, product);
    deletions.push({
      sku: product.sku,
      name: product.name,
      type: product.type,
      status: result.status,
      ok: result.ok,
      response: result.json ?? result.text,
    });
  }

  const afterProducts = (await listProducts(token))
    .filter(isManagedProductType)
    .map((product) => ({
      id: product.id,
      sku: normalizeSku(product.sku),
      name: normalizeText(product.name),
      type: product.product_type,
    }))
    .sort((a, b) => a.sku.localeCompare(b.sku));

  const erpSkus = afterProducts.map((product) => product.sku);
  const comparison = compareSets(sourceSkus.all, erpSkus);

  const report = {
    run_at: new Date().toISOString(),
    tenant: USERNAME,
    source: {
      workbook_used: source.workbookPath,
      fallback_used: source.fallbackUsed,
      fallback_reason: source.reason,
      sheet_names: source.workbook.SheetNames,
      counts: {
        finished_goods: sourceSkus.finishedGoods.length,
        semi_finished: sourceSkus.semiFinished.length,
        raw_materials: sourceSkus.rawMaterials.length,
        total_unique_skus: sourceSkus.all.length,
      },
      sku_in_file: sourceSkus.all,
    },
    erp_before_cleanup: {
      count: beforeProducts.length,
      skus: beforeProducts.map((product) => product.sku).sort(),
      records: beforeProducts,
    },
    cleanup: {
      attempted: deletionCandidates.length,
      deleted: deletions.filter((item) => item.ok).map((item) => item.sku).sort(),
      failed: deletions.filter((item) => !item.ok),
      details: deletions,
    },
    erp_after_cleanup: {
      count: afterProducts.length,
      sku_hien_co_tren_erp: erpSkus,
      records: afterProducts,
    },
    comparison: {
      sku_trong_file: sourceSkus.all,
      sku_du: comparison.extra,
      sku_thieu: comparison.missing,
      erp_sku_count: erpSkus.length,
      source_sku_count: sourceSkus.all.length,
      erp_sku_count_equals_source_sku_count: comparison.countMatches,
      erp_sku_set_equals_source_sku_set: comparison.setMatches,
      pass: comparison.countMatches && comparison.setMatches,
    },
  };

  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
