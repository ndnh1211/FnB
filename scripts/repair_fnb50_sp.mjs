import fs from "node:fs/promises";
import path from "node:path";
import XLSX from "xlsx";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "Test_FnB_50";
const PASSWORD = "Admin@123";

function normalizeText(value) {
  return String(value ?? "").trim();
}

function normalizeSku(value) {
  return normalizeText(value).toUpperCase();
}

function parseMoney(value) {
  if (typeof value === "number") return value;
  const digits = String(value ?? "").replace(/[^\d]/g, "");
  return digits ? Number(digits) : 0;
}

function apiUrl(pathname, token) {
  return `${API}${pathname}${pathname.includes("?") ? "&" : "?"}access_token=${token}`;
}

async function apiRequest(method, url, token, body) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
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
    if (response.status !== 429) return { ok: response.ok, status: response.status, text, json };
    const resetSeconds = Number(json?.reset_in_seconds || 3);
    await new Promise((resolve) => setTimeout(resolve, (resetSeconds + 1) * 1000));
  }
  return { ok: false, status: 429, text: "Rate limit persisted", json: null };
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

async function resolveWorkbook() {
  const downloadDir = path.join("C:", "Users", "Admin", "Downloads");
  const names = await fs.readdir(downloadDir);
  const preferred = names.find((name) => name.startsWith("PnL FnB (50") && name.endsWith(".xlsx"));
  if (!preferred) throw new Error("Workbook not found.");
  return XLSX.readFile(path.join(downloadDir, preferred));
}

function parseSpSource(workbook) {
  const bomRows = XLSX.utils.sheet_to_json(workbook.Sheets["BOM product"], {
    header: 1,
    raw: false,
    blankrows: false,
    defval: "",
  });
  const orderRows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[1]], {
    header: 1,
    raw: false,
    blankrows: false,
    defval: "",
  });
  const bySku = new Map();
  for (const row of bomRows.slice(1)) {
    const sku = normalizeSku(row[0]);
    if (!/^SP\d+$/i.test(sku)) continue;
    if (!bySku.has(sku)) bySku.set(sku, { sku, name: normalizeText(row[1]), sellingPrice: 0 });
  }
  for (const row of orderRows.slice(2)) {
    const sku = normalizeSku(row[14]);
    if (!/^SP\d+$/i.test(sku)) continue;
    const current = bySku.get(sku) || { sku, name: normalizeText(row[15]), sellingPrice: 0 };
    if (!current.name) current.name = normalizeText(row[15]);
    if (!current.sellingPrice) current.sellingPrice = parseMoney(row[18]);
    bySku.set(sku, current);
  }
  return [...bySku.values()].sort((a, b) => a.sku.localeCompare(b.sku));
}

function buildCreatePayload(item, categoryId) {
  return {
    name: item.name,
    sku: item.sku,
    tags: null,
    description: "",
    shortDescription: "",
    brand: null,
    category: { id: categoryId, name: "" },
    images: [],
    options: [{ name: "Default", values: ["Product"] }],
    prices: [],
    variants: [],
    measurements: {
      weight_value: 0,
      weight_unit: "g",
      height_value: 0,
      height_unit: "cm",
      width_value: 0,
      width_unit: "cm",
      length_value: 0,
      length_unit: "cm",
    },
    tracking_mode: "SKU_ONLY",
    product_type: "FINISHED_GOOD",
    costing_method: "WAC",
    gl_account_code: null,
    publish: true,
    locale_data: {
      vi: {
        name: item.name,
        description: "",
        shortDescription: "",
        images: [],
        options: [{ name: "Default", values: ["Product"] }],
      },
    },
    is_pre_order: false,
    is_batch_order: false,
    min_quantity: 1,
    max_quantity: 999,
  };
}

function buildUpdatePayload(detail, phanUnitId, sellingPrice) {
  const variant = detail.variants?.[0];
  return {
    name: detail.name,
    sku: detail.sku,
    tags: detail.tags,
    description: detail.description || "",
    shortDescription: detail.shortDescription || "",
    brand: detail.brand,
    category: detail.category ? { id: detail.category.id, name: "" } : null,
    images: detail.images || [],
    options: detail.options || [{ name: "Default", values: ["Product"] }],
    prices: [{ price: sellingPrice }],
    variants: [
      {
        id: variant.id,
        sku: variant.sku,
        name: variant.name,
        option1: variant.option1 || "Product",
        optionTitle1: variant.optionTitle1 || "Default",
        base_uom_id: phanUnitId,
      },
    ],
    measurements: detail.measurements,
    tracking_mode: detail.tracking_mode,
    product_type: detail.product_type,
    costing_method: detail.costing_method || "WAC",
    gl_account_code: detail.gl_account_code || null,
    publish: true,
    locale_data: detail.locale_data,
    is_pre_order: detail.is_pre_order,
    is_batch_order: detail.is_batch_order,
    min_quantity: detail.min_quantity,
    max_quantity: detail.max_quantity,
  };
}

const token = await login();
const workbook = await resolveWorkbook();
const spItems = parseSpSource(workbook);
const [productList, categoryList, unitList] = await Promise.all([
  apiRequest("GET", apiUrl("/product/products?page=0&limit=500&sort_updated_at=desc", token), token),
  apiRequest("GET", apiUrl("/product/categories?page=0&limit=1000&include_children=true&hierarchical=true", token), token),
  apiRequest("GET", apiUrl("/product/units?page=0&limit=200", token), token),
]);

const products = productList.json?.items ?? [];
const productBySku = new Map(products.map((item) => [normalizeSku(item.sku), item]));
const category = (categoryList.json?.items ?? []).find((item) => item.name === "Món ăn");
const phanUnit = (unitList.json?.items ?? []).find((item) => item.name === "Phần");
if (!category || !phanUnit) throw new Error("Required category/unit not found.");

const report = { repaired: [], failed: [] };
for (const item of spItems) {
  try {
    let product = productBySku.get(item.sku);
    if (!product) {
      const create = await apiRequest("POST", apiUrl("/product/products", token), token, buildCreatePayload(item, category.id));
      if (!create.ok || !create.json) throw new Error(`Create failed: ${create.status} ${create.text}`);
      product = create.json;
      productBySku.set(item.sku, product);
    }
    const detail = await apiRequest("GET", apiUrl(`/product/products/${product.id}`, token), token);
    if (!detail.ok || !detail.json) throw new Error(`Detail failed: ${detail.status} ${detail.text}`);
    const update = await apiRequest("PUT", apiUrl(`/product/products/${product.id}`, token), token, buildUpdatePayload(detail.json, phanUnit.id, item.sellingPrice));
    if (!update.ok) throw new Error(`Update failed: ${update.status} ${update.text}`);
    report.repaired.push(item.sku);
  } catch (error) {
    report.failed.push({ sku: item.sku, reason: String(error.message || error) });
  }
}

console.log(JSON.stringify(report, null, 2));
