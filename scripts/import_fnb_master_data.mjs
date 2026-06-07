import fs from "node:fs/promises";
import path from "node:path";

const API_BASE = "https://platform-apis.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const datasetPath = path.join(process.cwd(), "artifacts", "fnb10-source", "dataset.json");
const outputDir = path.join(process.cwd(), "artifacts", "fnb10-master-import");

const categoryPlan = [
  { slug: "nguyen-lieu", name: "Nguyên liệu", kind: "FOOD" },
  { slug: "ban-thanh-pham", name: "Bán thành phẩm", kind: "FOOD" },
  { slug: "mon-an", name: "Món ăn", kind: "FOOD" },
  { slug: "do-uong-co-con", name: "Đồ uống có cồn", kind: "FOOD" },
];

function normalizeName(text) {
  return (text || "").trim();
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
  return { status: response.status, ok: response.ok, text, json };
}

async function login() {
  const result = await apiRequest("POST", `${API_BASE}/auth/login`, null, {
    username: USERNAME,
    password: PASSWORD,
  });
  if (!result.ok) throw new Error(`Login failed: ${result.status} ${result.text}`);
  return result.json.AccessToken;
}

function withToken(pathname, token) {
  return `${API_BASE}${pathname}${pathname.includes("?") ? "&" : "?"}access_token=${token}`;
}

async function listAllCategories(token) {
  const result = await apiRequest(
    "GET",
    withToken("/product/categories?page=0&limit=1000&include_children=true&hierarchical=true", token),
    token,
  );
  if (!result.ok) throw new Error(`Category list failed: ${result.status} ${result.text}`);
  return result.json.items;
}

async function ensureCategories(token) {
  const existing = await listAllCategories(token);
  const bySlug = new Map(existing.map((item) => [item.slug, item]));
  const created = [];
  const updated = [];

  for (const plan of categoryPlan) {
    const payload = {
      name: plan.name,
      parent_category_id: "",
      image: null,
      description: null,
      kind: plan.kind,
      locale_data: { en: { name: plan.name, image: null } },
    };
    const current = bySlug.get(plan.slug) || existing.find((item) => item.name === plan.name);
    if (!current) {
      const createResult = await apiRequest("POST", withToken("/product/categories", token), token, payload);
      if (!createResult.ok) throw new Error(`Category create failed for ${plan.name}: ${createResult.status} ${createResult.text}`);
      created.push(plan.name);
      bySlug.set(createResult.json.slug, createResult.json);
      continue;
    }
    if (current.name !== plan.name) {
      const updateResult = await apiRequest("PUT", withToken(`/product/categories/${current.id}`, token), token, payload);
      if (!updateResult.ok) throw new Error(`Category update failed for ${plan.name}: ${updateResult.status} ${updateResult.text}`);
      updated.push(plan.name);
      bySlug.set(updateResult.json.slug, updateResult.json);
    }
  }

  const refreshed = await listAllCategories(token);
  return {
    created,
    updated,
    byName: new Map(refreshed.map((item) => [item.name, item])),
  };
}

async function listProducts(token) {
  const result = await apiRequest(
    "GET",
    withToken("/product/products?page=0&limit=200&sort_updated_at=desc&publish=true", token),
    token,
  );
  if (!result.ok) throw new Error(`Product list failed: ${result.status} ${result.text}`);
  return result.json.items;
}

function makeProductPayload(item, categoryId, productType) {
  return {
    name: normalizeName(item.name),
    sku: item.code,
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
    product_type: productType,
    costing_method: "WAC",
    gl_account_code: null,
    publish: false,
    locale_data: {
      vi: {
        name: normalizeName(item.name),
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

async function createProducts(token, dataset, categories) {
  const existing = await listProducts(token);
  const bySku = new Map(existing.map((item) => [item.sku, item]));
  const created = [];
  const skipped = [];
  const failures = [];

  const rawCategory = categories.byName.get("Nguyên liệu")?.id;
  const btpCategory = categories.byName.get("Bán thành phẩm")?.id;
  const foodCategory = categories.byName.get("Món ăn")?.id;
  const alcoholCategory = categories.byName.get("Đồ uống có cồn")?.id;

  for (const item of dataset.nl_items) {
    if (bySku.has(item.code)) {
      skipped.push(item.code);
      continue;
    }
    const payload = makeProductPayload(item, rawCategory, "RAW_MATERIAL");
    const result = await apiRequest("POST", withToken("/product/products", token), token, payload);
    if (!result.ok) {
      failures.push({ code: item.code, reason: `${result.status} ${result.text}` });
      continue;
    }
    created.push(item.code);
  }

  for (const item of dataset.btp_items) {
    if (bySku.has(item.code)) {
      skipped.push(item.code);
      continue;
    }
    const payload = makeProductPayload(item, btpCategory, "SEMI_FINISHED");
    const result = await apiRequest("POST", withToken("/product/products", token), token, payload);
    if (!result.ok) {
      failures.push({ code: item.code, reason: `${result.status} ${result.text}` });
      continue;
    }
    created.push(item.code);
  }

  for (const item of dataset.products) {
    if (bySku.has(item.code)) {
      skipped.push(item.code);
      continue;
    }
    const categoryId = item.kind === "alcohol" ? alcoholCategory : foodCategory;
    const payload = makeProductPayload(item, categoryId, "FINISHED_GOOD");
    const result = await apiRequest("POST", withToken("/product/products", token), token, payload);
    if (!result.ok) {
      failures.push({ code: item.code, reason: `${result.status} ${result.text}` });
      continue;
    }
    created.push(item.code);
  }

  return { created, skipped, failures };
}

async function main() {
  await fs.mkdir(outputDir, { recursive: true });
  const dataset = JSON.parse(await fs.readFile(datasetPath, "utf8"));
  const token = await login();
  const categories = await ensureCategories(token);
  const products = await createProducts(token, dataset, categories);
  const report = { categories, products };
  await fs.writeFile(path.join(outputDir, "report.json"), JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
