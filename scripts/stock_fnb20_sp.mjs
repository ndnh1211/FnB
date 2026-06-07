import fs from "node:fs/promises";
import path from "node:path";
import XLSX from "xlsx";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "Test_FnB_50";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const OUTPUT_DIR = path.join(WORKDIR, "artifacts", "fnb20-sp-stock");
const REPORT_PATH = path.join(OUTPUT_DIR, "sp-stock-report.json");
const SUPPLIER_NAME = "Default F&B Supplier";
const PO_NOTE = "FnB 20 finished goods PO";

function normalizeText(value) {
  return String(value ?? "").trim();
}

function normalizeSku(value) {
  return normalizeText(value).replace(/\s+/g, "").toUpperCase();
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
    if (response.status !== 429) {
      return { ok: response.ok, status: response.status, text, json };
    }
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
  const workbookName = names.find((name) => name.startsWith("20 ") && name.endsWith(".xlsx"));
  if (!workbookName) throw new Error("20-order workbook not found in Downloads.");
  return XLSX.readFile(path.join(downloadDir, workbookName));
}

function parseFinishedGoodsDemand(workbook) {
  const orderSheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(orderSheet, {
    header: 1,
    raw: false,
    blankrows: false,
    defval: "",
  });

  const bySku = new Map();
  for (const row of rows.slice(2)) {
    const orderCode = normalizeText(row[0]);
    if (!orderCode.startsWith("MO-")) continue;
    const sku = normalizeSku(row[15]);
    if (!/^SP\d+$/.test(sku)) continue;
    const name = normalizeText(row[16]);
    const qty = Number(String(row[2] || "").replace(/[^\d.]/g, "")) || 0;
    const sellingPrice = parseMoney(row[19]);
    const expectedCost = parseMoney(row[21]);

    const current = bySku.get(sku) || {
      sku,
      name,
      demandQty: 0,
      sellingPrice,
      expectedCost,
    };
    current.demandQty += qty;
    if (!current.sellingPrice) current.sellingPrice = sellingPrice;
    if (!current.expectedCost) current.expectedCost = expectedCost;
    bySku.set(sku, current);
  }

  return [...bySku.values()].sort((a, b) => a.sku.localeCompare(b.sku));
}

async function listProducts(token) {
  const result = await apiRequest("GET", apiUrl("/product/products?page=0&limit=500&sort_updated_at=desc", token), token);
  if (!result.ok) throw new Error(`Product list failed: ${result.status} ${result.text}`);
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

async function listLocations(token) {
  const result = await apiRequest("GET", apiUrl("/inventory/locations?page=0&limit=50&sort_updated_at=desc", token), token);
  if (!result.ok) throw new Error(`Location list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function listPurchaseOrders(token) {
  const result = await apiRequest("GET", apiUrl("/purchase_order/purchase_orders?page=0&limit=100&sort_updated_at=desc", token), token);
  if (!result.ok) throw new Error(`Purchase order list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function ensureSupplier(token, suppliers) {
  const existing = suppliers.find((item) => item.name === SUPPLIER_NAME);
  if (existing) return existing;
  const create = await apiRequest("POST", apiUrl("/actor/suppliers", token), token, {
    name: SUPPLIER_NAME,
    email: "fnb-supplier@example.com",
    phone: "",
    note: "",
    country: "VN",
    province: "",
    district: "",
    ward: "",
    address: "",
    zip_code: "",
    contact_name: "",
    contact_phone: "",
    contact_email: "",
    tax_code: "",
    website: "",
    payment_term: 0,
    active: true,
  });
  if (!create.ok || !create.json) {
    throw new Error(`Supplier create failed: ${create.status} ${create.text}`);
  }
  return create.json;
}

async function createSupplierPrice(token, supplierId, variantId, productId, price) {
  return apiRequest("POST", apiUrl("/purchase_order/supplier-price-lists", token), token, {
    supplier_id: supplierId,
    variant_id: variantId,
    product_id: productId,
    unit_price: price,
    price,
  });
}

async function createFinishedGoodsPo(token, supplier, locationId, lines) {
  const create = await apiRequest("POST", apiUrl("/purchase_order/purchase_orders", token), token, {
    supplier,
    note: PO_NOTE,
    tags: "",
    fees: [],
    location_id: locationId,
    contact_informations: [],
    order_line_items: lines,
  });
  if (!create.ok || !create.json) throw new Error(`PO create failed: ${create.status} ${create.text}`);
  const poId = create.json.id || create.json.external_id;
  const confirm = await apiRequest("POST", apiUrl(`/purchase_order/purchase_orders/${poId}/confirm`, token), token, {});
  if (!confirm.ok) throw new Error(`PO confirm failed: ${confirm.status} ${confirm.text}`);
  const complete = await apiRequest("POST", apiUrl(`/purchase_order/purchase_orders/${poId}/complete`, token), token, {});
  if (!complete.ok) throw new Error(`PO complete failed: ${complete.status} ${complete.text}`);
  const detail = await apiRequest("GET", apiUrl(`/purchase_order/purchase_orders/${poId}`, token), token);
  if (!detail.ok || !detail.json) throw new Error(`PO detail failed: ${detail.status} ${detail.text}`);
  return detail.json;
}

async function main() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  const workbook = await resolveWorkbook();
  const sourceProducts = parseFinishedGoodsDemand(workbook);
  const token = await login();

  const [products, inventory, suppliers, supplierPrices, locations, purchaseOrders] = await Promise.all([
    listProducts(token),
    listInventory(token),
    listSuppliers(token),
    listSupplierPrices(token),
    listLocations(token),
    listPurchaseOrders(token),
  ]);

  const supplier = await ensureSupplier(token, suppliers);
  const location = locations[0];
  if (!location) throw new Error("No inventory location found.");

  const productBySku = new Map(products.map((item) => [normalizeSku(item.sku), item]));
  const inventoryBySku = new Map(inventory.map((item) => [normalizeSku(item.sku), item]));
  const supplierPriceByVariant = new Map(
    supplierPrices
      .filter((item) => item.supplier_id === supplier.id)
      .map((item) => [item.variant_id, item]),
  );

  const report = {
    sourceSummary: {
      totalSp: sourceProducts.length,
      items: sourceProducts,
    },
    supplierPrices: { created: [], existing: [], failed: [] },
    po: null,
    inventory: [],
  };

  for (const item of sourceProducts) {
    const product = productBySku.get(item.sku);
    const variant = product?.variants?.[0];
    if (!product || !variant) {
      report.supplierPrices.failed.push({ sku: item.sku, reason: "Product or variant not found" });
      continue;
    }
    if (supplierPriceByVariant.has(variant.id)) {
      report.supplierPrices.existing.push(item.sku);
      continue;
    }
    const create = await createSupplierPrice(token, supplier.id, variant.id, product.id, item.expectedCost);
    if (!create.ok) {
      report.supplierPrices.failed.push({ sku: item.sku, reason: `${create.status} ${create.text}` });
      continue;
    }
    supplierPriceByVariant.set(variant.id, create.json);
    report.supplierPrices.created.push(item.sku);
  }

  const existingPo = purchaseOrders.find((item) => item.note === PO_NOTE);
  if (!existingPo) {
    const lines = [];
    for (const item of sourceProducts) {
      const product = productBySku.get(item.sku);
      const variant = product?.variants?.[0];
      const currentAvailable = Number(inventoryBySku.get(item.sku)?.available || 0);
      const requiredQty = Math.max(0, item.demandQty - currentAvailable);
      if (!product || !variant || requiredQty <= 0) continue;
      lines.push({
        variant_id: variant.id,
        name: product.name,
        sku: product.sku,
        image_url: "",
        price: item.expectedCost,
        request_quantity: requiredQty,
        unit_price: item.expectedCost,
        sale_price: item.expectedCost,
        product_id: product.id,
      });
    }

    if (lines.length) {
      const po = await createFinishedGoodsPo(token, supplier, location.id, lines);
      report.po = {
        number: po.purchase_order_number,
        status: po.status,
        lines: lines.map((line) => ({
          sku: line.sku,
          quantity: line.request_quantity,
          unit_price: line.unit_price,
        })),
      };
    } else {
      report.po = { number: null, status: "SKIPPED", lines: [] };
    }
  } else {
    report.po = {
      number: existingPo.purchase_order_number,
      status: existingPo.status,
      lines: (existingPo.order_line_items || []).map((line) => ({
        sku: line.sku,
        quantity: line.request_quantity,
        unit_price: line.unit_price,
      })),
    };
  }

  const finalInventory = await listInventory(token);
  const finalInventoryBySku = new Map(finalInventory.map((item) => [normalizeSku(item.sku), item]));

  for (const item of sourceProducts) {
    const inv = finalInventoryBySku.get(item.sku);
    report.inventory.push({
      sku: item.sku,
      demandQty: item.demandQty,
      available: Number(inv?.available || 0),
      onHand: Number(inv?.on_hand || 0),
      cost: Number(inv?.cost || 0),
      enoughForOrders: Number(inv?.available || 0) >= item.demandQty,
    });
  }

  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
