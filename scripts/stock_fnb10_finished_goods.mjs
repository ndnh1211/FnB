import fs from "node:fs/promises";
import path from "node:path";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const DATASET_PATH = path.join(WORKDIR, "artifacts", "fnb10-source", "dataset.json");
const REPORT_PATH = path.join(WORKDIR, "artifacts", "fnb10-flow", "finished-goods-stock-report.json");
const LOCATION_ID = "c8764951-3bad-4772-abe6-58612c34b03a";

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

async function listProducts(token) {
  const result = await apiRequest("GET", withToken("/product/products?page=0&limit=200&sort_updated_at=desc", token), token);
  if (!result.ok) throw new Error(`Product list failed: ${result.status} ${result.text}`);
  return result.json.items;
}

async function listInventory(token) {
  const result = await apiRequest(
    "GET",
    withToken("/inventory/inventory_items?limit=200&page=0&sort_updated_at=desc&include=variant", token),
    token,
  );
  if (!result.ok) throw new Error(`Inventory list failed: ${result.status} ${result.text}`);
  return result.json.items;
}

async function createStockEntry(token, variantId, quantity, cost, sourceId) {
  const result = await apiRequest(
    "POST",
    withToken("/inventory/stock-entries", token),
    token,
    {
      source_type: "INVENTORY_ADJUSTMENT",
      source_id: sourceId,
      entry_type: "MATERIAL_RECEIPT",
      items: [
        {
          variant_id: variantId,
          quantity,
          cost,
          location_id: LOCATION_ID,
        },
      ],
      location_id: LOCATION_ID,
    },
  );
  if (!result.ok) throw new Error(`Stock entry create failed: ${result.status} ${result.text}`);
  return result.json.data;
}

async function postStockEntry(token, stockEntryId) {
  const result = await apiRequest("POST", withToken(`/inventory/stock-entries/${stockEntryId}/post`, token), token, {});
  if (!result.ok) throw new Error(`Stock entry post failed: ${result.status} ${result.text}`);
  return result.json.data;
}

function computeDemand(dataset) {
  const demand = new Map();
  for (const lines of Object.values(dataset.orders || {})) {
    for (const line of lines) {
      demand.set(line.product_code, (demand.get(line.product_code) || 0) + Number(line.quantity || 0));
    }
  }
  return demand;
}

async function main() {
  const dataset = JSON.parse(await fs.readFile(DATASET_PATH, "utf8"));
  const demand = computeDemand(dataset);
  const token = await login();
  const products = await listProducts(token);
  const productBySku = new Map(products.map((item) => [normalizeCode(item.sku), item]));

  const report = { created: [], finalInventory: [] };

  for (const item of dataset.products.filter((row) => normalizeCode(row.code).startsWith("SP"))) {
    const product = productBySku.get(normalizeCode(item.code));
    if (!product?.variants?.[0]) continue;
    const quantity = Number(demand.get(item.code) || 0);
    if (quantity <= 0) continue;
    const sourceId = `${item.code}-ADJ-${Date.now()}`;
    const entry = await createStockEntry(token, product.variants[0].id, quantity, Number(item.target_cost || 0), sourceId);
    await postStockEntry(token, entry.id);
    report.created.push({
      code: item.code,
      quantity,
      cost: Number(item.target_cost || 0),
      stock_entry_id: entry.id,
      stock_entry_number: entry.number,
    });
  }

  const finalInventory = await listInventory(token);
  for (const item of dataset.products.filter((row) => normalizeCode(row.code).startsWith("SP"))) {
    const inv = finalInventory.find((row) => normalizeCode(row.sku) === normalizeCode(item.code));
    report.finalInventory.push({
      code: item.code,
      expected_cost: Number(item.target_cost || 0),
      on_hand: inv?.on_hand ?? 0,
      available: inv?.available ?? 0,
      actual_cost: inv?.cost ?? 0,
    });
  }

  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
