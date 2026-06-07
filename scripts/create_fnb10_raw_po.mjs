import fs from "node:fs/promises";
import path from "node:path";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const DATASET_PATH = path.join(WORKDIR, "artifacts", "fnb10-source", "dataset.json");
const REPORT_PATH = path.join(WORKDIR, "artifacts", "fnb10-raw-po-report.json");
const SUPPLIER_ID = "3a494995-11bd-47e8-9d3d-04cf288cbd6d";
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

function add(map, key, qty) {
  map.set(key, (map.get(key) || 0) + Number(qty || 0));
}

function normalizeCode(code) {
  return String(code || "").trim().toUpperCase();
}

function computeDemand(dataset) {
  const productDemand = new Map();
  const btpDemand = new Map();
  const nlDemand = new Map();
  const unresolved = [];

  for (const lines of Object.values(dataset.orders)) {
    for (const line of lines) add(productDemand, line.product_code, line.quantity);
  }

  for (const [productCode, qty] of productDemand.entries()) {
    const bom = dataset.product_boms[productCode] || [];
    for (const line of bom) {
      if (!line.component_code || line.component_code === "-") continue;
      add(btpDemand, line.component_code, qty * Number(line.quantity || 0));
    }
  }

  const queue = [...btpDemand.entries()];
  while (queue.length) {
    const [btpCode, qty] = queue.shift();
    const bom = dataset.btp_boms[btpCode];
    if (!bom) {
      unresolved.push({ code: btpCode, quantity: qty });
      continue;
    }
    for (const line of bom) {
      const lineQty = qty * Number(line.quantity || 0);
      if (line.component_type === "nl") {
        add(nlDemand, line.component_code, lineQty);
      } else if (line.component_type === "btp") {
        add(btpDemand, line.component_code, lineQty);
        queue.push([line.component_code, lineQty]);
      }
    }
  }

  return { productDemand, btpDemand, nlDemand, unresolved };
}

async function main() {
  const dataset = JSON.parse(await fs.readFile(DATASET_PATH, "utf8"));
  const token = await login();

  const [productsResult, suppliersResult] = await Promise.all([
    apiRequest("GET", withToken("/product/products?page=0&limit=200&sort_updated_at=desc", token), token),
    apiRequest("GET", withToken("/actor/suppliers?limit=200&page=0&sort_updated_at=desc", token), token),
  ]);
  if (!productsResult.ok) throw new Error(`Product list failed: ${productsResult.status} ${productsResult.text}`);
  if (!suppliersResult.ok) throw new Error(`Supplier list failed: ${suppliersResult.status} ${suppliersResult.text}`);

  const products = productsResult.json.items;
  const supplier = suppliersResult.json.items.find((item) => item.id === SUPPLIER_ID);
  if (!supplier) throw new Error("Default F&B Supplier not found");

  const bySku = new Map(products.map((item) => [normalizeCode(item.sku), item]));
  const byNlCode = new Map(dataset.nl_items.map((item) => [normalizeCode(item.code), item]));
  const demand = computeDemand(dataset);

  const orderLineItems = [];
  const skipped = [];
  for (const [code, qty] of [...demand.nlDemand.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const product = bySku.get(normalizeCode(code));
    const source = byNlCode.get(normalizeCode(code));
    if (!product?.variants?.[0] || !source) {
      skipped.push({ code, reason: "Product or source row missing" });
      continue;
    }
    orderLineItems.push({
      variant_id: product.variants[0].id,
      name: product.name,
      sku: product.sku,
      image_url: "",
      price: source.purchase_cost,
      request_quantity: Number(qty.toFixed(3)),
      unit_price: source.purchase_cost,
      sale_price: source.purchase_cost,
      product_id: product.id,
    });
  }

  const createPayload = {
    supplier,
    note: "Workbook-driven raw material receipt for 10-order validation flow",
    tags: "",
    fees: [],
    location_id: LOCATION_ID,
    contact_informations: [],
    order_line_items: orderLineItems,
  };

  const createResult = await apiRequest(
    "POST",
    withToken("/purchase_order/purchase_orders", token),
    token,
    createPayload,
  );
  if (!createResult.ok) throw new Error(`PO create failed: ${createResult.status} ${createResult.text}`);

  const poId = createResult.json.id || createResult.json.external_id;
  const confirmResult = await apiRequest(
    "POST",
    withToken(`/purchase_order/purchase_orders/${poId}/confirm`, token),
    token,
    {},
  );
  if (!confirmResult.ok) throw new Error(`PO confirm failed: ${confirmResult.status} ${confirmResult.text}`);

  const completeResult = await apiRequest(
    "POST",
    withToken(`/purchase_order/purchase_orders/${poId}/complete`, token),
    token,
    {},
  );
  if (!completeResult.ok) throw new Error(`PO complete failed: ${completeResult.status} ${completeResult.text}`);

  const [poResult, inventoryResult] = await Promise.all([
    apiRequest("GET", withToken(`/purchase_order/purchase_orders/${poId}`, token), token),
    apiRequest(
      "GET",
      withToken("/inventory/inventory_items?limit=200&page=0&sort_updated_at=desc&include=variant", token),
      token,
    ),
  ]);
  if (!poResult.ok) throw new Error(`PO fetch failed: ${poResult.status} ${poResult.text}`);
  if (!inventoryResult.ok) throw new Error(`Inventory fetch failed: ${inventoryResult.status} ${inventoryResult.text}`);

  const inventoryBySku = new Map(inventoryResult.json.items.map((item) => [normalizeCode(item.sku), item]));
  const inventoryCheck = orderLineItems.map((line) => {
    const item = inventoryBySku.get(normalizeCode(line.sku));
    return {
      code: line.sku,
      requested: line.request_quantity,
      on_hand: item?.on_hand ?? null,
      available: item?.available ?? null,
      cost: item?.cost ?? null,
    };
  });

  const report = {
    unresolved: demand.unresolved,
    skipped,
    poId,
    poNumber: poResult.json.purchase_order_number,
    poStatus: poResult.json.status,
    lineCount: orderLineItems.length,
    inventoryCheck,
  };
  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
