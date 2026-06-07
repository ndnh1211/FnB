import fs from "node:fs/promises";
import path from "node:path";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const DATASET_PATH = path.join(WORKDIR, "artifacts", "fnb10-source", "dataset.json");
const REPORT_PATH = path.join(WORKDIR, "artifacts", "fnb10-flow", "finished-goods-po-report.json");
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

function normalizeCode(code) {
  return String(code || "").trim().toUpperCase();
}

async function listProducts(token) {
  const result = await apiRequest("GET", withToken("/product/products?page=0&limit=200&sort_updated_at=desc", token), token);
  if (!result.ok) throw new Error(`Product list failed: ${result.status} ${result.text}`);
  return result.json.items;
}

async function listSuppliers(token) {
  const result = await apiRequest("GET", withToken("/actor/suppliers?limit=200&page=0&sort_updated_at=desc", token), token);
  if (!result.ok) throw new Error(`Supplier list failed: ${result.status} ${result.text}`);
  return result.json.items;
}

async function listSupplierPrices(token) {
  const result = await apiRequest("GET", withToken("/purchase_order/supplier-price-lists?page=0&limit=500", token), token);
  if (!result.ok) throw new Error(`Supplier price list failed: ${result.status} ${result.text}`);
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

async function createSupplierPrice(token, variantId, productId, price) {
  return apiRequest(
    "POST",
    withToken("/purchase_order/supplier-price-lists", token),
    token,
    {
      supplier_id: SUPPLIER_ID,
      variant_id: variantId,
      product_id: productId,
      unit_price: price,
      price,
    },
  );
}

async function createAndCompletePo(token, supplier, orderLineItems) {
  const create = await apiRequest(
    "POST",
    withToken("/purchase_order/purchase_orders", token),
    token,
    {
      supplier,
      note: "Workbook-driven finished goods fallback stock for POS execution",
      tags: "",
      fees: [],
      location_id: LOCATION_ID,
      contact_informations: [],
      order_line_items: orderLineItems,
    },
  );
  if (!create.ok) throw new Error(`PO create failed: ${create.status} ${create.text}`);
  const poId = create.json.id || create.json.external_id;
  const confirm = await apiRequest("POST", withToken(`/purchase_order/purchase_orders/${poId}/confirm`, token), token, {});
  if (!confirm.ok) throw new Error(`PO confirm failed: ${confirm.status} ${confirm.text}`);
  const complete = await apiRequest("POST", withToken(`/purchase_order/purchase_orders/${poId}/complete`, token), token, {});
  if (!complete.ok) throw new Error(`PO complete failed: ${complete.status} ${complete.text}`);
  const detail = await apiRequest("GET", withToken(`/purchase_order/purchase_orders/${poId}`, token), token);
  if (!detail.ok) throw new Error(`PO detail failed: ${detail.status} ${detail.text}`);
  return detail.json;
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
  const [products, suppliers, supplierPrices, inventory] = await Promise.all([
    listProducts(token),
    listSuppliers(token),
    listSupplierPrices(token),
    listInventory(token),
  ]);

  const supplier = suppliers.find((item) => item.id === SUPPLIER_ID);
  if (!supplier) throw new Error("Default F&B Supplier not found");

  const productBySku = new Map(products.map((item) => [normalizeCode(item.sku), item]));
  const priceByVariant = new Map(supplierPrices.filter((item) => item.supplier_id === SUPPLIER_ID).map((item) => [item.variant_id, item]));
  const inventoryBySku = new Map(inventory.map((item) => [normalizeCode(item.sku), item]));

  const foodProducts = dataset.products.filter((item) => normalizeCode(item.code).startsWith("SP"));
  const report = {
    supplierPrices: { created: [], skipped: [], failed: [] },
    po: null,
    inventory: [],
  };

  const lines = [];
  for (const item of foodProducts) {
    const product = productBySku.get(normalizeCode(item.code));
    if (!product?.variants?.[0]) {
      report.supplierPrices.failed.push({ code: item.code, reason: "Variant not found" });
      continue;
    }
    const variantId = product.variants[0].id;
    if (!priceByVariant.has(variantId)) {
      const create = await createSupplierPrice(token, variantId, product.id, Number(item.target_cost || 0));
      if (!create.ok) {
        report.supplierPrices.failed.push({ code: item.code, reason: `${create.status} ${create.text}` });
        continue;
      }
      report.supplierPrices.created.push({ code: item.code, unit_price: Number(item.target_cost || 0) });
      priceByVariant.set(variantId, create.json);
    } else {
      report.supplierPrices.skipped.push(item.code);
    }

    const currentOnHand = Number(inventoryBySku.get(normalizeCode(item.code))?.on_hand || 0);
    const required = Number(demand.get(item.code) || 0);
    const toBuy = Math.max(0, required - currentOnHand);
    if (toBuy <= 0) continue;
    lines.push({
      variant_id: variantId,
      name: product.name,
      sku: product.sku,
      image_url: "",
      price: Number(item.target_cost || 0),
      request_quantity: toBuy,
      unit_price: Number(item.target_cost || 0),
      sale_price: Number(item.target_cost || 0),
      product_id: product.id,
    });
  }

  if (lines.length) {
    const po = await createAndCompletePo(token, supplier, lines);
    report.po = {
      purchase_order_number: po.purchase_order_number,
      status: po.status,
      lines: lines.map((line) => ({ code: line.sku, quantity: line.request_quantity, unit_price: line.unit_price })),
    };
  }

  const finalInventory = await listInventory(token);
  for (const item of foodProducts) {
    const inv = finalInventory.find((row) => normalizeCode(row.sku) === normalizeCode(item.code));
    report.inventory.push({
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
