import fs from "node:fs/promises";
import path from "node:path";
import XLSX from "xlsx";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "FnB_test";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const OUTPUT_DIR = path.join(WORKDIR, "artifacts", "fnb20-fnb-test-inventory");
const REPORT_PATH = path.join(OUTPUT_DIR, "inventory-audit.json");
const SUPPLIER_NAME = "FnB Test Sellable Supplier";
const PO_NOTE = "FnB_test 20-order sellable PO";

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

function parseSellableDemand(workbook) {
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], {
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
    if (!/^(SP|AL)\d+$/i.test(sku)) continue;

    const name = normalizeText(row[16]);
    const category = normalizeText(row[17]);
    const qty = Number(String(row[2] || "").replace(/[^\d.]/g, "")) || 0;
    const sellingPrice = parseMoney(row[19]);
    const vatRate = parseMoney(row[20]);
    const cost = parseMoney(row[21]);
    const current = bySku.get(sku) || {
      sku,
      name,
      category,
      type: sku.startsWith("AL") ? "ALCOHOL" : "FOOD",
      demandQty: 0,
      sellingPrice,
      vatRate,
      cost,
      orderCodes: new Set(),
    };

    current.demandQty += qty;
    current.orderCodes.add(orderCode);
    if (!current.sellingPrice) current.sellingPrice = sellingPrice;
    if (!current.vatRate) current.vatRate = vatRate;
    if (!current.cost) current.cost = cost;
    bySku.set(sku, current);
  }

  return [...bySku.values()]
    .map((item) => ({ ...item, orderCodes: [...item.orderCodes].sort() }))
    .sort((a, b) => a.sku.localeCompare(b.sku));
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

async function listLocations(token) {
  const result = await apiRequest("GET", apiUrl("/inventory/locations?page=0&limit=50&sort_updated_at=desc", token), token);
  if (!result.ok) throw new Error(`Location list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function listSuppliers(token) {
  const result = await apiRequest("GET", apiUrl("/actor/suppliers?limit=200&page=0&sort_updated_at=desc", token), token);
  if (!result.ok) throw new Error(`Supplier list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function listSupplierPrices(token) {
  const result = await apiRequest("GET", apiUrl("/purchase_order/supplier-price-lists?page=0&limit=200", token), token);
  if (!result.ok) throw new Error(`Supplier price list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function listPurchaseOrders(token) {
  const result = await apiRequest("GET", apiUrl("/purchase_order/purchase_orders?page=0&limit=100&sort_updated_at=desc", token), token);
  if (!result.ok) throw new Error(`Purchase order list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function ensureSupplier(token, suppliers) {
  const existing = suppliers.find((item) => normalizeText(item.name) === SUPPLIER_NAME);
  if (existing) return existing;
  const create = await apiRequest("POST", apiUrl("/actor/suppliers", token), token, {
    name: SUPPLIER_NAME,
    email: "fnb-test-supplier@example.com",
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

async function createSupplierPrice(token, supplierId, productId, variantId, unitPrice) {
  return apiRequest("POST", apiUrl("/purchase_order/supplier-price-lists", token), token, {
    supplier_id: supplierId,
    product_id: productId,
    variant_id: variantId,
    unit_price: unitPrice,
    price: unitPrice,
  });
}

async function createPurchaseOrder(token, supplier, locationId, lines) {
  const create = await apiRequest("POST", apiUrl("/purchase_order/purchase_orders", token), token, {
    supplier,
    note: PO_NOTE,
    tags: "",
    fees: [],
    location_id: locationId,
    contact_informations: [],
    order_line_items: lines,
  });
  if (!create.ok || !create.json) {
    throw new Error(`PO create failed: ${create.status} ${create.text}`);
  }
  const poId = create.json.id || create.json.external_id;
  const confirm = await apiRequest("POST", apiUrl(`/purchase_order/purchase_orders/${poId}/confirm`, token), token, {});
  if (!confirm.ok) throw new Error(`PO confirm failed: ${confirm.status} ${confirm.text}`);
  const complete = await apiRequest("POST", apiUrl(`/purchase_order/purchase_orders/${poId}/complete`, token), token, {});
  if (!complete.ok) throw new Error(`PO complete failed: ${complete.status} ${complete.text}`);
  const detail = await apiRequest("GET", apiUrl(`/purchase_order/purchase_orders/${poId}`, token), token);
  if (!detail.ok || !detail.json) throw new Error(`PO detail failed: ${detail.status} ${detail.text}`);
  return detail.json;
}

async function createStockEntry(token, locationId, variantId, quantity, cost, sourceId) {
  const result = await apiRequest("POST", apiUrl("/inventory/stock-entries", token), token, {
    source_type: "INVENTORY_ADJUSTMENT",
    source_id: sourceId,
    entry_type: "MATERIAL_RECEIPT",
    items: [
      {
        variant_id: variantId,
        quantity,
        cost,
        location_id: locationId,
      },
    ],
    location_id: locationId,
  });
  if (!result.ok || !result.json?.data) {
    throw new Error(`Stock entry create failed: ${result.status} ${result.text}`);
  }
  return result.json.data;
}

async function postStockEntry(token, stockEntryId) {
  const result = await apiRequest("POST", apiUrl(`/inventory/stock-entries/${stockEntryId}/post`, token), token, {});
  if (!result.ok) {
    throw new Error(`Stock entry post failed: ${result.status} ${result.text}`);
  }
}

async function repriceInventory(token, locationId, variantId, sku, onHand, desiredQty, targetCost) {
  if (Number(onHand || 0) > 0) {
    const issue = await apiRequest("POST", apiUrl("/inventory/stock-entries", token), token, {
      source_type: "INVENTORY_ADJUSTMENT",
      source_id: `RESET-${sku}-${Date.now()}`,
      entry_type: "MATERIAL_ISSUE",
      items: [
        {
          variant_id: variantId,
          quantity: Number(onHand),
          location_id: locationId,
        },
      ],
      location_id: locationId,
    });
    if (!issue.ok || !issue.json?.data?.id) {
      throw new Error(`Issue reset failed: ${issue.status} ${issue.text}`);
    }
    await postStockEntry(token, issue.json.data.id);
  }

  const receipt = await createStockEntry(token, locationId, variantId, desiredQty, targetCost, `REPRICE-${sku}-${Date.now()}`);
  await postStockEntry(token, receipt.id);
  return receipt;
}

async function main() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  const workbook = await resolveWorkbook();
  const demand = parseSellableDemand(workbook);
  const token = await login();

  const [products, inventory, locations, suppliers, purchaseOrders] = await Promise.all([
    listProducts(token),
    listInventory(token),
    listLocations(token),
    listSuppliers(token),
    listPurchaseOrders(token),
  ]);

  const report = {
    tenant: USERNAME,
    sourceSummary: {
      totalSellableSku: demand.length,
      totalSp: demand.filter((item) => item.sku.startsWith("SP")).length,
      totalAlcohol: demand.filter((item) => item.sku.startsWith("AL")).length,
      totalDemandQty: demand.reduce((sum, item) => sum + item.demandQty, 0),
    },
    audit: [],
    missingProducts: [],
    shortagesBefore: [],
    supplierPrice: { created: [], existing: [], failed: [] },
    po: null,
    poPriceAudit: [],
    stockBalance: { created: [], skipped: [], failed: [] },
    costCorrection: { corrected: [], skipped: [], failed: [] },
    shortagesAfter: [],
    pass: false,
  };

  const location = locations[0];
  if (!location) throw new Error("No inventory location found.");

  const productBySku = new Map(products.map((item) => [normalizeSku(item.sku), item]));
  const inventoryBySku = new Map(inventory.map((item) => [normalizeSku(item.sku), item]));

  for (const item of demand) {
    const product = productBySku.get(item.sku);
    const variant = product?.variants?.[0];
    const inv = inventoryBySku.get(item.sku);
    const available = Number(inv?.available || 0);
    const shortage = Math.max(0, item.demandQty - available);
    report.audit.push({
      sku: item.sku,
      name: item.name,
      type: item.type,
      demandQty: item.demandQty,
      availableBefore: available,
      shortageBefore: shortage,
      sellingPrice: item.sellingPrice,
      cost: item.cost,
      productExists: Boolean(product && variant),
      orderCodes: item.orderCodes,
    });
    if (!product || !variant) {
      report.missingProducts.push(item.sku);
    }
    if (shortage > 0) {
      report.shortagesBefore.push({
        sku: item.sku,
        demandQty: item.demandQty,
        available,
        shortage,
      });
    }
  }

  const sellableShortages = demand.filter((item) => {
    const available = Number(inventoryBySku.get(item.sku)?.available || 0);
    return Math.max(0, item.demandQty - available) > 0;
  });

  if (!report.missingProducts.length && sellableShortages.length) {
    const supplier = await ensureSupplier(token, suppliers);
    const supplierPrices = await listSupplierPrices(token);
    const supplierPriceByVariant = new Map(
      supplierPrices
        .filter((item) => item.supplier_id === supplier.id)
        .map((item) => [item.variant_id, item]),
    );

    for (const item of sellableShortages) {
      const product = productBySku.get(item.sku);
      const variant = product?.variants?.[0];
      const currentInventory = inventoryBySku.get(item.sku);
      const erpCost = Number(currentInventory?.cost || item.cost || 0);
      if (!product || !variant) continue;

      if (supplierPriceByVariant.has(variant.id)) {
        report.supplierPrice.existing.push(item.sku);
        continue;
      }

      const create = await createSupplierPrice(token, supplier.id, product.id, variant.id, erpCost);
      if (!create.ok) {
        report.supplierPrice.failed.push({ sku: item.sku, reason: `${create.status} ${create.text}` });
      } else {
        supplierPriceByVariant.set(variant.id, create.json);
        report.supplierPrice.created.push(item.sku);
      }
    }

    const poLines = [];
    for (const item of sellableShortages) {
      const product = productBySku.get(item.sku);
      const variant = product?.variants?.[0];
      const currentAvailable = Number(inventoryBySku.get(item.sku)?.available || 0);
      const erpCost = Number(inventoryBySku.get(item.sku)?.cost || item.cost || 0);
      const requiredQty = Math.max(0, item.demandQty - currentAvailable);
      if (!product || !variant || requiredQty <= 0) continue;
      poLines.push({
        variant_id: variant.id,
        name: product.name,
        sku: product.sku,
        image_url: "",
        price: erpCost,
        request_quantity: requiredQty,
        unit_price: erpCost,
        sale_price: erpCost,
        product_id: product.id,
      });
    }

    const existingPo = purchaseOrders.find((item) => normalizeText(item.note) === PO_NOTE);
    if (existingPo) {
      report.po = {
        number: existingPo.purchase_order_number,
        status: existingPo.status,
        lineCount: (existingPo.order_line_items || []).length,
      };
    } else if (poLines.length) {
      const po = await createPurchaseOrder(token, supplier, location.id, poLines);
      report.po = {
        number: po.purchase_order_number,
        status: po.status,
        lineCount: poLines.length,
      };
    } else {
      report.po = { number: null, status: "SKIPPED", lineCount: 0 };
    }

    for (const item of sellableShortages) {
      const product = productBySku.get(item.sku);
      const variant = product?.variants?.[0];
      const currentAvailable = Number(inventoryBySku.get(item.sku)?.available || 0);
      const missingQty = Math.max(0, item.demandQty - currentAvailable);
      if (!product || !variant) {
        report.stockBalance.failed.push({ sku: item.sku, reason: "Product or variant not found" });
        continue;
      }
      if (missingQty <= 0) {
        report.stockBalance.skipped.push({ sku: item.sku, reason: "Inventory already sufficient" });
        continue;
      }
      try {
        const entry = await createStockEntry(
          token,
          location.id,
          variant.id,
          missingQty,
          item.cost,
          `${item.sku}-FNBTEST-${Date.now()}`,
        );
        await postStockEntry(token, entry.id);
        report.stockBalance.created.push({
          sku: item.sku,
          quantity: missingQty,
          cost: item.cost,
          stockEntryId: entry.id,
          stockEntryNumber: entry.number,
        });
      } catch (error) {
        report.stockBalance.failed.push({ sku: item.sku, reason: String(error.message || error) });
      }
    }
  }

  if (!report.missingProducts.length) {
    const latestInventory = await listInventory(token);
    const latestInventoryBySku = new Map(latestInventory.map((item) => [normalizeSku(item.sku), item]));

    for (const item of demand) {
      const product = productBySku.get(item.sku);
      const variant = product?.variants?.[0];
      const inv = latestInventoryBySku.get(item.sku);
      if (!product || !variant || !inv) {
        report.costCorrection.failed.push({ sku: item.sku, reason: "Product, variant, or inventory item missing" });
        continue;
      }

      const actualCost = Number(inv.cost || 0);
      const targetCost = Number(item.cost || 0);
      const desiredQty = Math.max(item.demandQty, Number(inv.available || 0), Number(inv.on_hand || 0), 1);
      if (Math.abs(actualCost - targetCost) <= 0.01) {
        report.costCorrection.skipped.push({ sku: item.sku, actualCost, targetCost });
        continue;
      }

      try {
        const receipt = await repriceInventory(
          token,
          location.id,
          variant.id,
          item.sku,
          Number(inv.on_hand || 0),
          desiredQty,
          targetCost,
        );
        report.costCorrection.corrected.push({
          sku: item.sku,
          onHandReset: Number(inv.on_hand || 0),
          desiredQty,
          targetCost,
          stockEntryId: receipt.id,
          stockEntryNumber: receipt.number,
        });
      } catch (error) {
        report.costCorrection.failed.push({ sku: item.sku, reason: String(error.message || error) });
      }
    }
  }

  const finalInventory = await listInventory(token);
  const finalInventoryBySku = new Map(finalInventory.map((item) => [normalizeSku(item.sku), item]));
  const effectiveCostBySku = new Map();
  for (const item of demand) {
    const inv = finalInventoryBySku.get(item.sku);
    const available = Number(inv?.available || 0);
    const shortage = Math.max(0, item.demandQty - available);
    const effectiveCost = Number(inv?.cost || item.cost || 0);
    effectiveCostBySku.set(item.sku, effectiveCost);
    if (shortage > 0) {
      report.shortagesAfter.push({
        sku: item.sku,
        demandQty: item.demandQty,
        available,
        shortage,
      });
    }
  }

  if (!report.missingProducts.length) {
    const supplier = await ensureSupplier(token, suppliers);
    const supplierPrices = await listSupplierPrices(token);
    const supplierPriceByVariant = new Map(
      supplierPrices
        .filter((item) => item.supplier_id === supplier.id)
        .map((item) => [item.variant_id, item]),
    );

    for (const item of demand) {
      const product = productBySku.get(item.sku);
      const variant = product?.variants?.[0];
      const erpCost = effectiveCostBySku.get(item.sku) ?? Number(item.cost || 0);
      if (!product || !variant) continue;

      const existingPrice = supplierPriceByVariant.get(variant.id);
      if (!existingPrice) continue;
      report.poPriceAudit.push({
        sku: item.sku,
        erpCost,
        supplierPrice: Number(existingPrice.unit_price || existingPrice.price || 0),
        status: Math.abs(Number(existingPrice.unit_price || existingPrice.price || 0) - erpCost) <= 0.01 ? "MATCH" : "MISMATCH",
      });
    }
  }

  report.pass = report.missingProducts.length === 0 && report.shortagesAfter.length === 0;

  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
