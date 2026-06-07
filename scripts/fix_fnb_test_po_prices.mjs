import fs from "node:fs/promises";
import path from "node:path";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "FnB_test";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const OUTPUT_DIR = path.join(WORKDIR, "artifacts", "fnb20-fnb-test-inventory");
const REPORT_PATH = path.join(OUTPUT_DIR, "po-price-fix-report.json");
const SUPPLIER_NAME = "FnB Test Sellable Supplier";
const PO_NOTE = "FnB_test 20-order sellable PO";

function normalizeSku(value) {
  return String(value ?? "").trim().toUpperCase();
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

function apiUrl(pathname, token) {
  return `${API}${pathname}${pathname.includes("?") ? "&" : "?"}access_token=${token}`;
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

async function listSuppliers(token) {
  const result = await apiRequest("GET", apiUrl("/actor/suppliers?limit=200&page=0&sort_updated_at=desc", token), token);
  if (!result.ok) throw new Error(`Supplier list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function listSupplierPrices(token) {
  const result = await apiRequest("GET", apiUrl("/purchase_order/supplier-price-lists?page=0&limit=500", token), token);
  if (!result.ok) throw new Error(`Supplier price list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function listInventory(token) {
  const result = await apiRequest(
    "GET",
    apiUrl("/inventory/inventory_items?limit=500&page=0&sort_updated_at=desc&include=variant", token),
    token,
  );
  if (!result.ok) throw new Error(`Inventory list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function listPurchaseOrders(token) {
  const result = await apiRequest("GET", apiUrl("/purchase_order/purchase_orders?page=0&limit=100&sort_updated_at=desc", token), token);
  if (!result.ok) throw new Error(`Purchase order list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function getPurchaseOrder(token, id) {
  const result = await apiRequest("GET", apiUrl(`/purchase_order/purchase_orders/${id}`, token), token);
  if (!result.ok || !result.json) throw new Error(`PO detail failed: ${result.status} ${result.text}`);
  return result.json;
}

async function updateSupplierPrice(token, id, payload) {
  return apiRequest("PUT", apiUrl(`/purchase_order/supplier-price-lists/${id}`, token), token, payload);
}

async function updatePurchaseOrder(token, id, payload) {
  return apiRequest("PUT", apiUrl(`/purchase_order/purchase_orders/${id}`, token), token, payload);
}

async function main() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  const token = await login();
  const [, supplierPrices, inventory, purchaseOrders] = await Promise.all([
    listSuppliers(token),
    listSupplierPrices(token),
    listInventory(token),
    listPurchaseOrders(token),
  ]);

  const poHeader = purchaseOrders.find((item) => item.note === PO_NOTE);
  if (!poHeader) throw new Error(`PO ${PO_NOTE} not found`);

  const po = await getPurchaseOrder(token, poHeader.id);
  const supplierId = po.supplier?.id;
  if (!supplierId) throw new Error("PO supplier id not found");
  const inventoryBySku = new Map(inventory.map((item) => [normalizeSku(item.sku), item]));
  const report = {
    supplierPriceUpdates: [],
    poUpdate: null,
    verification: [],
  };

  const relevantSupplierPrices = supplierPrices.filter((item) => item.supplier_id === supplierId);
  for (const row of relevantSupplierPrices) {
    const sku = normalizeSku(
      po.order_line_items?.find((line) => line.variant_id === row.variant_id)?.sku
      || inventory.find((item) => item.variant_id === row.variant_id)?.sku,
    );
    const inventoryItem = inventoryBySku.get(sku);
    if (!sku || !inventoryItem) continue;
    const targetCost = Number(inventoryItem.cost || 0);
    const currentPrice = Number(row.unit_price || row.price || 0);
    if (Math.abs(currentPrice - targetCost) <= 0.01) {
      report.supplierPriceUpdates.push({ sku, status: "SKIPPED", currentPrice, targetCost });
      continue;
    }

    const payload = {
      supplier_id: row.supplier_id,
      product_id: row.product_id,
      variant_id: row.variant_id,
      unit_price: targetCost,
      price: targetCost,
      min_qty: Number(row.min_qty || 1),
      lead_time_days: Number(row.lead_time_days || 0),
      is_preferred: Boolean(row.is_preferred),
      currency: row.currency || "VND",
      note: row.note || null,
    };
    const update = await updateSupplierPrice(token, row.id, payload);
    report.supplierPriceUpdates.push({
      sku,
      status: update.ok ? "UPDATED" : "FAILED",
      currentPrice,
      targetCost,
      detail: update.ok ? update.json?.id || row.id : `${update.status} ${update.text}`,
    });
  }

  const updatedPoLines = (po.order_line_items || []).map((line) => {
    const sku = normalizeSku(line.sku);
    const inventoryItem = inventoryBySku.get(sku);
    const targetCost = Number(inventoryItem?.cost || 0);
    return {
      variant_id: line.variant_id,
      name: line.name,
      sku: line.sku,
      image_url: line.image_url || "",
      price: targetCost,
      request_quantity: Number(line.request_quantity || line.quantity || 0),
      unit_price: targetCost,
      sale_price: targetCost,
      product_id: line.product_id,
    };
  });

  const poPayload = {
    supplier: po.supplier,
    note: po.note,
    tags: po.tags || "",
    fees: po.fees || [],
    location_id: po.location_id,
    contact_informations: po.contact_informations || [],
    order_line_items: updatedPoLines,
  };
  const poUpdate = await updatePurchaseOrder(token, po.id, poPayload);
  report.poUpdate = {
    status: poUpdate.ok ? "UPDATED" : "FAILED",
    detail: poUpdate.ok ? po.id : `${poUpdate.status} ${poUpdate.text}`,
  };

  const verifyPo = await getPurchaseOrder(token, po.id);
  for (const line of verifyPo.order_line_items || []) {
    const sku = normalizeSku(line.sku);
    const inventoryItem = inventoryBySku.get(sku);
    const targetCost = Number(inventoryItem?.cost || 0);
    const poUnitPrice = Number(line.unit_price || line.price || 0);
    report.verification.push({
      sku,
      poUnitPrice,
      inventoryCost: targetCost,
      status: Math.abs(poUnitPrice - targetCost) <= 0.01 ? "MATCH" : "MISMATCH",
    });
  }

  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
