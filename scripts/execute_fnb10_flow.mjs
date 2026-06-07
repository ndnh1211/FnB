import fs from "node:fs/promises";
import path from "node:path";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const DATASET_PATH = path.join(WORKDIR, "artifacts", "fnb10-source", "dataset.json");
const REPORT_DIR = path.join(WORKDIR, "artifacts", "fnb10-flow");
const REPORT_PATH = path.join(REPORT_DIR, "execution-report.json");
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

function round(value, digits = 3) {
  return Number(Number(value || 0).toFixed(digits));
}

function add(map, key, qty) {
  map.set(key, round((map.get(key) || 0) + Number(qty || 0), 6));
}

function computeProductDemand(dataset) {
  const demand = new Map();
  for (const lines of Object.values(dataset.orders || {})) {
    for (const line of lines) add(demand, line.product_code, line.quantity);
  }
  return demand;
}

function buildBtpPlan(dataset, productDemand) {
  const yieldByBtp = new Map((dataset.btp_items || []).map((item) => [normalizeCode(item.code), Number(item.yield_qty || 0)]));
  const plan = new Map();

  for (const [productCode, orderedQty] of productDemand.entries()) {
    const productBom = dataset.product_boms?.[productCode] || [];
    for (const line of productBom) {
      const componentCode = normalizeCode(line.component_code);
      const yieldQty = yieldByBtp.get(componentCode) || 0;
      const batches = yieldQty > 0 ? orderedQty * Number(line.quantity || 0) / yieldQty : 0;
      if (componentCode.startsWith("BTP")) add(plan, componentCode, batches);
    }
  }

  return plan;
}

function buildPurchasedItems(dataset, productDemand, btpPlan) {
  const alDemand = [];
  for (const product of dataset.products || []) {
    const code = normalizeCode(product.code);
    if (code.startsWith("AL") && productDemand.get(code)) {
      alDemand.push({
        code,
        quantity: productDemand.get(code),
        unitPrice: Number(product.target_cost || 0),
      });
    }
  }

  // Workbook-backed purchased semi-finished input with no standalone recipe.
  const btp00069Batches = btpPlan.get("BTP00069") || 0;
  const btp00098Qty = round(btp00069Batches * 10.87, 3);
  const purchasedBtp = btp00098Qty > 0 ? [{
    code: "BTP00098",
    quantity: btp00098Qty,
    unitPrice: round(65226 / 1000, 6),
  }] : [];

  return [...alDemand, ...purchasedBtp];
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

async function listBoms(token) {
  const result = await apiRequest("GET", withToken("/manufacturing/boms?page=0&limit=200", token), token);
  if (!result.ok) throw new Error(`BOM list failed: ${result.status} ${result.text}`);
  return result.json.items;
}

async function listManufacturingOrders(token) {
  const result = await apiRequest(
    "GET",
    withToken("/manufacturing/manufacturing-orders?limit=200&page=0&sort_updated_at=desc&type=STANDARD", token),
    token,
  );
  if (!result.ok) throw new Error(`Manufacturing order list failed: ${result.status} ${result.text}`);
  return result.json.items || [];
}

async function createSupplierPrice(token, supplierId, variantId, productId, price) {
  return apiRequest(
    "POST",
    withToken("/purchase_order/supplier-price-lists", token),
    token,
    {
      supplier_id: supplierId,
      variant_id: variantId,
      product_id: productId,
      unit_price: price,
      price,
    },
  );
}

async function createAndCompletePo(token, supplier, lineItems, note) {
  const create = await apiRequest(
    "POST",
    withToken("/purchase_order/purchase_orders", token),
    token,
    {
      supplier,
      note,
      tags: "",
      fees: [],
      location_id: LOCATION_ID,
      contact_informations: [],
      order_line_items: lineItems,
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

async function createManufacturingOrder(token, variantId, bomId, title, plannedQuantity) {
  const create = await apiRequest(
    "POST",
    withToken("/manufacturing/manufacturing-orders", token),
    token,
    {
      title,
      variant_id: variantId,
      bom_id: bomId,
      planned_quantity: plannedQuantity,
      wip_location_id: LOCATION_ID,
    },
  );
  if (!create.ok) throw new Error(`MO create failed: ${create.status} ${create.text}`);
  return create.json.data?.manufacturing_order || create.json;
}

async function getManufacturingOrder(token, moId) {
  const result = await apiRequest("GET", withToken(`/manufacturing/manufacturing-orders/${moId}`, token), token);
  if (!result.ok) throw new Error(`MO detail failed: ${result.status} ${result.text}`);
  return result.json.data;
}

async function releaseManufacturingOrder(token, moId) {
  const result = await apiRequest("POST", withToken(`/manufacturing/manufacturing-orders/${moId}/release`, token), token, {});
  if (!result.ok) throw new Error(`MO release failed: ${result.status} ${result.text}`);
  return result.json;
}

async function createIssueStockEntry(token, moId, materials) {
  const result = await apiRequest(
    "POST",
    withToken("/inventory/stock-entries", token),
    token,
    {
      source_type: "MANUFACTURING_ORDER",
      source_id: moId,
      entry_type: "MATERIAL_ISSUE",
      items: materials.map((material) => ({
        variant_id: material.component_variant_id,
        quantity: Number(material.required_quantity),
      })),
      location_id: LOCATION_ID,
      priority: 3,
    },
  );
  if (!result.ok) throw new Error(`Issue stock entry failed: ${result.status} ${result.text}`);
  return result.json.data;
}

async function postStockEntry(token, stockEntryId) {
  const result = await apiRequest("POST", withToken(`/inventory/stock-entries/${stockEntryId}/post`, token), token, {});
  if (!result.ok) throw new Error(`Stock entry post failed: ${result.status} ${result.text}`);
  return result.json.data;
}

async function startManufacturingOrder(token, moId) {
  const result = await apiRequest("POST", withToken(`/manufacturing/manufacturing-orders/${moId}/start`, token), token, {});
  if (!result.ok) throw new Error(`MO start failed: ${result.status} ${result.text}`);
  return result.json;
}

async function createOutputs(token, moId, variantId, quantity) {
  const result = await apiRequest(
    "POST",
    withToken(`/manufacturing/manufacturing-orders/${moId}/outputs`, token),
    token,
    {
      location_id: LOCATION_ID,
      outputs: [{ variant_id: variantId, quantity: String(quantity), type: "FINISHED" }],
    },
  );
  if (!result.ok) throw new Error(`MO output failed: ${result.status} ${result.text}`);
  return result.json.data;
}

async function completeManufacturingOrder(token, moId) {
  const result = await apiRequest("POST", withToken(`/manufacturing/manufacturing-orders/${moId}/complete`, token), token, {});
  if (!result.ok) throw new Error(`MO complete failed: ${result.status} ${result.text}`);
  return result.json;
}

function collectInventoryRows(inventory, codes) {
  const wanted = new Set(codes.map(normalizeCode));
  return inventory
    .filter((item) => wanted.has(normalizeCode(item.sku)))
    .map((item) => ({
      code: item.sku,
      on_hand: item.on_hand,
      available: item.available,
      cost: item.cost,
      min_cost: item.min_cost,
      max_cost: item.max_cost,
    }))
    .sort((a, b) => a.code.localeCompare(b.code));
}

async function main() {
  await fs.mkdir(REPORT_DIR, { recursive: true });
  const dataset = JSON.parse(await fs.readFile(DATASET_PATH, "utf8"));
  const productDemand = computeProductDemand(dataset);
  const btpPlan = buildBtpPlan(dataset, productDemand);
  const purchasedItems = buildPurchasedItems(dataset, productDemand, btpPlan);

  const token = await login();
  const [products, suppliers, supplierPrices, boms] = await Promise.all([
    listProducts(token),
    listSuppliers(token),
    listSupplierPrices(token),
    listBoms(token),
  ]);

  const supplier = suppliers.find((item) => item.id === SUPPLIER_ID);
  if (!supplier) throw new Error("Default F&B Supplier not found");

  const productBySku = new Map(products.map((item) => [normalizeCode(item.sku), item]));
  const supplierPriceByVariant = new Map(
    supplierPrices
      .filter((item) => item.supplier_id === SUPPLIER_ID)
      .map((item) => [item.variant_id, item]),
  );

  const variantToActiveBoms = new Map();
  for (const bom of boms.filter((item) => item.status === "ACTIVE")) {
    const bucket = variantToActiveBoms.get(bom.variant_id) || [];
    bucket.push(bom);
    variantToActiveBoms.set(bom.variant_id, bucket);
  }

  const report = {
    workbook: dataset.workbook,
    executedAt: new Date().toISOString(),
    knownIssues: [
      {
        severity: "Medium",
        issue: "Custom UOM values persist correctly but do not render on Product/BOM detail pages.",
      },
    ],
    purchasedItems,
    supplierPrices: { created: [], skipped: [], failed: [] },
    purchaseOrders: [],
    manufacturing: [],
    inventoryValidation: {},
    costValidation: [],
  };

  for (const item of purchasedItems) {
    const product = productBySku.get(normalizeCode(item.code));
    if (!product?.variants?.[0]) {
      report.supplierPrices.failed.push({ code: item.code, reason: "Variant not found" });
      continue;
    }
    const variantId = product.variants[0].id;
    if (supplierPriceByVariant.has(variantId)) {
      report.supplierPrices.skipped.push(item.code);
      continue;
    }
    const create = await createSupplierPrice(token, SUPPLIER_ID, variantId, product.id, item.unitPrice);
    if (!create.ok) {
      report.supplierPrices.failed.push({ code: item.code, reason: `${create.status} ${create.text}` });
      continue;
    }
    report.supplierPrices.created.push({ code: item.code, unit_price: item.unitPrice });
    supplierPriceByVariant.set(variantId, create.json);
  }

  const purchasedPoLines = [];
  for (const item of purchasedItems) {
    const product = productBySku.get(normalizeCode(item.code));
    if (!product?.variants?.[0]) continue;
    purchasedPoLines.push({
      variant_id: product.variants[0].id,
      name: product.name,
      sku: product.sku,
      image_url: "",
      price: item.unitPrice,
      request_quantity: item.quantity,
      unit_price: item.unitPrice,
      sale_price: item.unitPrice,
      product_id: product.id,
    });
  }
  if (purchasedPoLines.length) {
    const po = await createAndCompletePo(token, supplier, purchasedPoLines, "Workbook-driven purchased finished/semi-finished items");
    report.purchaseOrders.push({
      purchase_order_number: po.purchase_order_number,
      status: po.status,
      lines: purchasedPoLines.map((line) => ({
        code: line.sku,
        quantity: line.request_quantity,
        unit_price: line.unit_price,
      })),
    });
  }

  const manufacturingPlan = [];
  for (const [btpCode, plannedQuantity] of [...btpPlan.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (plannedQuantity <= 0) continue;
    manufacturingPlan.push({ code: btpCode, plannedQuantity: round(plannedQuantity, 3), title: `MO ${btpCode}` });
  }
  for (const [productCode, plannedQuantity] of [...productDemand.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (!productCode.startsWith("SP")) continue;
    manufacturingPlan.push({ code: productCode, plannedQuantity: round(plannedQuantity, 3), title: `MO ${productCode}` });
  }

  for (const plan of manufacturingPlan) {
    const product = productBySku.get(normalizeCode(plan.code));
    const activeBoms = (variantToActiveBoms.get(product?.variants?.[0]?.id) || []).sort((a, b) => Number(b.version || 0) - Number(a.version || 0));
    const bom = activeBoms[0];
    if (!product?.variants?.[0] || !bom) {
      report.manufacturing.push({ code: plan.code, status: "failed", reason: "Product variant or active BOM missing" });
      continue;
    }

    try {
      const created = await createManufacturingOrder(token, product.variants[0].id, bom.id, plan.title, plan.plannedQuantity);
      const moId = created.id;
      await releaseManufacturingOrder(token, moId);
      const detailBeforeIssue = await getManufacturingOrder(token, moId);
      const issueDraft = await createIssueStockEntry(token, moId, detailBeforeIssue.materials || []);
      await postStockEntry(token, issueDraft.id);
      await startManufacturingOrder(token, moId);
      const outputs = await createOutputs(token, moId, product.variants[0].id, plan.plannedQuantity);
      const outputEntry = outputs.stock_entries?.[0];
      if (outputEntry?.id) {
        await postStockEntry(token, outputEntry.id);
      }
      await completeManufacturingOrder(token, moId);
      const detailAfter = await getManufacturingOrder(token, moId);
      report.manufacturing.push({
        code: plan.code,
        status: "completed",
        mo_id: moId,
        number: detailAfter.manufacturing_order.number,
        planned_quantity: plan.plannedQuantity,
        unit_production_cost: Number(detailAfter.manufacturing_order.unit_production_cost || 0),
        total_production_cost: Number(detailAfter.manufacturing_order.total_production_cost || 0),
      });
    } catch (error) {
      report.manufacturing.push({
        code: plan.code,
        status: "failed",
        planned_quantity: plan.plannedQuantity,
        reason: error.message,
      });
    }
  }

  const finalInventory = await listInventory(token);
  report.inventoryValidation = {
    purchased: collectInventoryRows(finalInventory, purchasedItems.map((item) => item.code)),
    btp: collectInventoryRows(finalInventory, [...btpPlan.keys()]),
    finished: collectInventoryRows(finalInventory, [...productDemand.keys()]),
  };

  const targetCostByCode = new Map([
    ...(dataset.products || []).map((item) => [normalizeCode(item.code), Number(item.target_cost || 0)]),
    ...(dataset.btp_items || []).map((item) => [normalizeCode(item.code), Number(item.target_cost || 0)]),
  ]);

  for (const row of [...report.inventoryValidation.btp, ...report.inventoryValidation.finished]) {
    const expected = targetCostByCode.get(normalizeCode(row.code));
    if (expected == null) continue;
    report.costValidation.push({
      code: row.code,
      expected_cost: expected,
      actual_inventory_cost: Number(row.cost || 0),
      delta: round(Number(row.cost || 0) - expected, 6),
      status: Math.abs(Number(row.cost || 0) - expected) <= 0.01 ? "MATCH" : "MISMATCH",
    });
  }

  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
