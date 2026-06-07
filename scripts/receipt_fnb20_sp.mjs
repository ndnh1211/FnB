import fs from "node:fs/promises";
import path from "node:path";
import XLSX from "xlsx";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "Test_FnB_50";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const OUTPUT_DIR = path.join(WORKDIR, "artifacts", "fnb20-sp-stock");
const REPORT_PATH = path.join(OUTPUT_DIR, "sp-receipt-report.json");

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
    if (!/^SP\d+$/.test(sku)) continue;
    const name = normalizeText(row[16]);
    const qty = Number(String(row[2] || "").replace(/[^\d.]/g, "")) || 0;
    const expectedCost = parseMoney(row[21]);
    const current = bySku.get(sku) || { sku, name, demandQty: 0, expectedCost };
    current.demandQty += qty;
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

async function listLocations(token) {
  const result = await apiRequest("GET", apiUrl("/inventory/locations?page=0&limit=50&sort_updated_at=desc", token), token);
  if (!result.ok) throw new Error(`Location list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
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
  return result.json?.data ?? null;
}

async function main() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  const workbook = await resolveWorkbook();
  const sourceProducts = parseFinishedGoodsDemand(workbook);
  const token = await login();
  const [products, inventory, locations] = await Promise.all([
    listProducts(token),
    listInventory(token),
    listLocations(token),
  ]);

  const location = locations[0];
  if (!location) throw new Error("No inventory location found.");

  const productBySku = new Map(products.map((item) => [normalizeSku(item.sku), item]));
  const inventoryBySku = new Map(inventory.map((item) => [normalizeSku(item.sku), item]));

  const report = { created: [], skipped: [], failed: [], inventory: [] };

  for (const item of sourceProducts) {
    const product = productBySku.get(item.sku);
    const variant = product?.variants?.[0];
    const currentAvailable = Number(inventoryBySku.get(item.sku)?.available || 0);
    const missingQty = Math.max(0, item.demandQty - currentAvailable);
    if (!product || !variant) {
      report.failed.push({ sku: item.sku, reason: "Product or variant not found" });
      continue;
    }
    if (missingQty <= 0) {
      report.skipped.push({ sku: item.sku, reason: "Inventory already sufficient" });
      continue;
    }
    try {
      const entry = await createStockEntry(
        token,
        location.id,
        variant.id,
        missingQty,
        item.expectedCost,
        `${item.sku}-RECEIPT-${Date.now()}`,
      );
      await postStockEntry(token, entry.id);
      report.created.push({
        sku: item.sku,
        quantity: missingQty,
        cost: item.expectedCost,
        stock_entry_id: entry.id,
        stock_entry_number: entry.number,
      });
    } catch (error) {
      report.failed.push({ sku: item.sku, reason: String(error.message || error) });
    }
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
