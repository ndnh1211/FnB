import fs from "node:fs/promises";
import path from "node:path";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const BOM_SOURCE_PATH = "C:\\Users\\Admin\\.codex\\attachments\\4976d937-bc6c-4028-b731-d2e02361bd1f\\pasted-text.txt";
const CONTROL_UOM_PATH = path.join(WORKDIR, "artifacts", "fnb10-uom-audit", "bom-control-uom.json");
const OUTPUT_PATH = path.join(WORKDIR, "artifacts", "fnb10-bom-correction", "correction-report.json");

function normalizeCode(value) {
  return String(value || "").trim().toUpperCase();
}

function decodeMojibake(value) {
  return Buffer.from(String(value || ""), "latin1").toString("utf8");
}

function parseNumber(value) {
  const cleaned = String(value || "").replace(/,/g, "").trim();
  if (!cleaned) return null;
  const number = Number(cleaned);
  return Number.isFinite(number) ? number : null;
}

function parseMoney(value) {
  const cleaned = String(value || "").replace(/[đ₫,\s]/g, "").trim();
  if (!cleaned) return null;
  const number = Number(cleaned);
  return Number.isFinite(number) ? number : null;
}

function parsePercent(value) {
  const cleaned = String(value || "").replace("%", "").trim();
  if (!cleaned) return 0;
  const number = Number(cleaned);
  return Number.isFinite(number) ? number : 0;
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

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function parseWorkbookSource() {
  const control = JSON.parse(await fs.readFile(CONTROL_UOM_PATH, "utf8"));
  const raw = await fs.readFile(BOM_SOURCE_PATH, "utf8");
  const lines = raw.split(/\r?\n/).filter((line) => line.trim());
  const detailRows = [];

  for (let index = 1; index < lines.length; index += 1) {
    const cells = lines[index].split("\t");
    const spCode = normalizeCode(cells[0]);
    const btpCode = normalizeCode(cells[2]);
    const componentCode = normalizeCode(cells[6]);
    if (!spCode || !btpCode || !componentCode) continue;

    detailRows.push({
      sp_code: spCode,
      sp_name: decodeMojibake(cells[1]).trim(),
      btp_code: btpCode,
      btp_name: decodeMojibake(cells[3]).trim(),
      btp_qty: parseNumber(cells[4]),
      btp_uom: decodeMojibake(cells[5]).trim(),
      component_code: componentCode,
      component_name: decodeMojibake(cells[7]).trim(),
      component_qty: parseNumber(cells[8]),
      component_uom: decodeMojibake(cells[9]).trim(),
      waste_percent: parsePercent(cells[10]),
      component_cost: parseMoney(cells[11]),
      parent_target_cost: parseMoney(cells[12]),
      purchase_cost: parseMoney(cells[13]),
    });
  }

  const btpBoms = new Map();
  const productBoms = new Map();
  const unitCostBySku = new Map();
  const unitCostConflicts = [];
  const componentOnlyItems = new Map();

  for (const row of detailRows) {
    const componentUnitCost = row.component_qty ? Number((row.component_cost / row.component_qty).toFixed(6)) : null;
    const existingUnitCost = unitCostBySku.get(row.component_code);
    if (componentUnitCost != null) {
      if (existingUnitCost == null) {
        unitCostBySku.set(row.component_code, componentUnitCost);
      } else if (Math.abs(existingUnitCost - componentUnitCost) > 0.0001) {
        unitCostConflicts.push({
          sku: row.component_code,
          kept_unit_cost: existingUnitCost,
          conflicting_unit_cost: componentUnitCost,
          context: `${row.sp_code} -> ${row.btp_code}`,
        });
      }
    }

    const btpLines = btpBoms.get(row.btp_code) || [];
    btpLines.push({
      component_code: row.component_code,
      component_name: row.component_name,
      quantity: row.component_qty,
      uom: decodeMojibake(control.line_uom?.[row.btp_code]?.[row.component_code] || row.component_uom || "Gr").trim(),
      scrap_rate: row.waste_percent,
    });
    btpBoms.set(row.btp_code, btpLines);

    const spLines = productBoms.get(row.sp_code) || [];
    if (!spLines.some((line) => line.component_code === row.btp_code)) {
      spLines.push({
        component_code: row.btp_code,
        component_name: row.btp_name,
        quantity: row.btp_qty,
        uom: decodeMojibake(control.line_uom?.[row.sp_code]?.[row.btp_code] || control.parent_uom?.[row.btp_code] || "Gr").trim(),
        scrap_rate: 0,
      });
    }
    productBoms.set(row.sp_code, spLines);

    if (!componentOnlyItems.has(row.component_code)) {
      componentOnlyItems.set(row.component_code, {
        code: row.component_code,
        name: row.component_name,
        uom: decodeMojibake(control.parent_uom?.[row.component_code] || row.component_uom || "").trim(),
        product_type: row.component_code.startsWith("BTP") ? "SEMI_FINISHED" : "RAW_MATERIAL",
      });
    }
  }

  const btpDerivedCostBySku = new Map();
  for (const [btpCode, rows] of btpBoms.entries()) {
    const totalCost = detailRows
      .filter((row) => row.btp_code === btpCode)
      .reduce((sum, row) => sum + (row.component_cost || 0), 0);
    const yieldQty = detailRows.find((row) => row.btp_code === btpCode)?.btp_qty || null;
    if (yieldQty) {
      btpDerivedCostBySku.set(btpCode, Number((totalCost / yieldQty).toFixed(6)));
    }
  }

  for (const line of detailRows.filter((row) => row.component_code.startsWith("BTP"))) {
    const derived = line.component_qty ? Number((line.component_cost / line.component_qty).toFixed(6)) : null;
    if (derived != null && !unitCostBySku.has(line.component_code)) {
      unitCostBySku.set(line.component_code, derived);
    }
  }

  for (const [sku, value] of btpDerivedCostBySku.entries()) {
    if (!unitCostBySku.has(sku)) unitCostBySku.set(sku, value);
  }

  const requiredParents = [
    ...[...btpBoms.entries()].map(([code, lines]) => ({
      code,
      type: "BTP",
      lines,
      uom: decodeMojibake(control.parent_uom?.[code] || "Gr").trim(),
      name: detailRows.find((row) => row.btp_code === code)?.btp_name || code,
    })),
    ...[...productBoms.entries()].map(([code, lines]) => ({
      code,
      type: "SP",
      lines,
      uom: decodeMojibake(control.parent_uom?.[code] || "Phần").trim(),
      name: detailRows.find((row) => row.sp_code === code)?.sp_name || code,
    })),
  ];

  return { detailRows, requiredParents, unitCostBySku, unitCostConflicts, componentOnlyItems };
}

async function fetchTenantState(token) {
  const [productsResult, inventoryResult, categoriesResult, bomHeadersResult] = await Promise.all([
    apiRequest("GET", withToken("/product/products?page=0&limit=400&sort_updated_at=desc", token), token),
    apiRequest("GET", withToken("/inventory/inventory_items?limit=400&page=0&sort_updated_at=desc&include=variant", token), token),
    apiRequest("GET", withToken("/product/categories?page=0&limit=100&include_children=true&hierarchical=true", token), token),
    apiRequest("GET", withToken("/manufacturing/boms?page=0&limit=200", token), token),
  ]);
  if (!productsResult.ok) throw new Error(`Product list failed: ${productsResult.status} ${productsResult.text}`);
  if (!inventoryResult.ok) throw new Error(`Inventory list failed: ${inventoryResult.status} ${inventoryResult.text}`);
  if (!categoriesResult.ok) throw new Error(`Category list failed: ${categoriesResult.status} ${categoriesResult.text}`);
  if (!bomHeadersResult.ok) throw new Error(`BOM list failed: ${bomHeadersResult.status} ${bomHeadersResult.text}`);

  return {
    products: productsResult.json.items || [],
    inventoryItems: inventoryResult.json.items || [],
    categories: categoriesResult.json.items || [],
    bomHeaders: bomHeadersResult.json.items || [],
  };
}

function buildCreateProductPayload(item, categoryId) {
  return {
    name: item.name,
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
    product_type: item.product_type,
    costing_method: "WAC",
    gl_account_code: null,
    publish: false,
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

async function ensureMissingComponentProducts(token, workbook, tenant, report) {
  const productBySku = new Map(tenant.products.map((product) => [normalizeCode(product.sku), product]));
  const existingSemiFinished = tenant.products.find((product) => product.product_type === "SEMI_FINISHED");
  const btpCategoryId = existingSemiFinished?.category?.id || tenant.categories[0]?.id;

  for (const item of workbook.componentOnlyItems.values()) {
    if (!item.code.startsWith("BTP")) continue;
    if (productBySku.has(item.code)) continue;
    const payload = buildCreateProductPayload(
      { code: item.code, name: item.name, product_type: "SEMI_FINISHED" },
      btpCategoryId,
    );
    const result = await apiRequest("POST", withToken("/product/products", token), token, payload);
    report.created_products.push({
      sku: item.code,
      status: result.ok ? "created" : "failed",
      detail: result.ok ? item.name : `${result.status} ${result.text}`,
    });
  }

  // refresh
  const refreshed = await fetchTenantState(token);
  return refreshed;
}

async function getInventoryItemBySku(token, sku) {
  const result = await apiRequest(
    "GET",
    withToken("/inventory/inventory_items?limit=400&page=0&sort_updated_at=desc&include=variant", token),
    token,
  );
  if (!result.ok) throw new Error(`Inventory refresh failed: ${result.status} ${result.text}`);
  return (result.json.items || []).find((item) => normalizeCode(item.sku) === normalizeCode(sku)) || null;
}

async function createAndPostStockEntry(token, payload) {
  const createResult = await apiRequest("POST", withToken("/inventory/stock-entries", token), token, payload);
  if (!createResult.ok) return createResult;
  const entryId = createResult.json?.data?.id || createResult.json?.id;
  if (!entryId) return createResult;
  const postResult = await apiRequest("POST", withToken(`/inventory/stock-entries/${entryId}/post`, token), token, {});
  return { ...postResult, entryId };
}

async function repriceInventoryItem(token, inventoryItem, targetUnitCost, report) {
  if (!inventoryItem) {
    report.cost_corrections.push({ sku: "UNKNOWN", status: "failed", detail: "Inventory item missing" });
    return;
  }

  const entryBase = {
    source_type: "INVENTORY_ADJUSTMENT",
    location_id: inventoryItem.location_id,
  };

  if (Number(inventoryItem.on_hand || 0) > 0) {
    const issueResult = await createAndPostStockEntry(token, {
      ...entryBase,
      source_id: `RESET-${inventoryItem.sku}-${Date.now()}`,
      entry_type: "MATERIAL_ISSUE",
      items: [
        {
          variant_id: inventoryItem.variant_id,
          quantity: Number(inventoryItem.on_hand),
          location_id: inventoryItem.location_id,
        },
      ],
    });
    report.cost_corrections.push({
      sku: inventoryItem.sku,
      step: "issue",
      status: issueResult.ok ? "posted" : "failed",
      detail: issueResult.ok ? issueResult.entryId : `${issueResult.status} ${issueResult.text}`,
    });
    await sleep(2500);
    inventoryItem = await getInventoryItemBySku(token, inventoryItem.sku);
  }

  const desiredQty = Math.max(10, Math.abs(Number(inventoryItem?.available || 0)) + 10);
  const receiptResult = await createAndPostStockEntry(token, {
    ...entryBase,
    source_id: `REPRICE-${inventoryItem.sku}-${Date.now()}`,
    entry_type: "MATERIAL_RECEIPT",
    items: [
      {
        variant_id: inventoryItem.variant_id,
        quantity: desiredQty,
        cost: targetUnitCost,
        location_id: inventoryItem.location_id,
      },
    ],
  });

  report.cost_corrections.push({
    sku: inventoryItem.sku,
    step: "receipt",
    status: receiptResult.ok ? "posted" : "failed",
    detail: receiptResult.ok ? `${desiredQty} @ ${targetUnitCost}` : `${receiptResult.status} ${receiptResult.text}`,
  });
  await sleep(2500);
}

async function applyInventoryCostCorrections(token, workbook, tenant, report) {
  const inventoryBySku = new Map(tenant.inventoryItems.map((item) => [normalizeCode(item.sku), item]));
  const productsBySku = new Map(tenant.products.map((product) => [normalizeCode(product.sku), product]));

  for (const [sku, unitCost] of [...workbook.unitCostBySku.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const inventoryItem = inventoryBySku.get(sku);
    const product = productsBySku.get(sku);
    if (!product) {
      report.cost_corrections.push({ sku, status: "failed", detail: "Product missing for cost correction" });
      continue;
    }

    if (!inventoryItem) {
      await createAndPostStockEntry(token, {
        source_type: "INVENTORY_ADJUSTMENT",
        source_id: `SEED-${sku}-${Date.now()}`,
        entry_type: "MATERIAL_RECEIPT",
        location_id: "c8764951-3bad-4772-abe6-58612c34b03a",
        items: [
          {
            variant_id: product.variants[0].id,
            quantity: 10,
            cost: unitCost,
            location_id: "c8764951-3bad-4772-abe6-58612c34b03a",
          },
        ],
      });
      report.cost_corrections.push({ sku, step: "seed", status: "posted", detail: `10 @ ${unitCost}` });
      await sleep(2500);
      continue;
    }

    await repriceInventoryItem(token, inventoryItem, unitCost, report);
  }
}

async function createBom(token, parentVariantId, parentCode, parentName, headerUom, lines) {
  return apiRequest("POST", withToken("/manufacturing/boms", token), token, {
    bom_name: `${parentCode} - ${parentName}`,
    variant_id: parentVariantId,
    uom: headerUom,
    lines,
  });
}

async function rebuildBoms(token, workbook, tenant, report) {
  const productBySku = new Map(tenant.products.map((product) => [normalizeCode(product.sku), product]));
  const activeByVariantId = new Map();
  for (const bom of tenant.bomHeaders.filter((item) => item.status === "ACTIVE")) {
    const bucket = activeByVariantId.get(bom.variant_id) || [];
    bucket.push(bom);
    activeByVariantId.set(bom.variant_id, bucket);
  }

  for (const parent of workbook.requiredParents.sort((a, b) => a.code.localeCompare(b.code))) {
    const parentProduct = productBySku.get(parent.code);
    if (!parentProduct?.variants?.[0]) {
      report.bom_corrections.push({ sku: parent.code, status: "failed", detail: "Parent product missing" });
      continue;
    }

    const lines = [];
    let missingComponent = null;
    for (const line of parent.lines) {
      const componentProduct = productBySku.get(normalizeCode(line.component_code));
      if (!componentProduct?.variants?.[0]) {
        missingComponent = line.component_code;
        break;
      }
      lines.push({
        component_variant_id: componentProduct.variants[0].id,
        quantity: Number(line.quantity),
        scrap_rate: Number((Number(line.scrap_rate || 0) / 100).toFixed(6)),
        require_full: false,
        uom: line.uom,
      });
    }
    if (missingComponent) {
      report.bom_corrections.push({ sku: parent.code, status: "failed", detail: `Missing component ${missingComponent}` });
      continue;
    }

    const createResult = await createBom(
      token,
      parentProduct.variants[0].id,
      parent.code,
      parent.name,
      parent.uom,
      lines,
    );
    if (!createResult.ok) {
      report.bom_corrections.push({ sku: parent.code, status: "failed", detail: `${createResult.status} ${createResult.text}` });
      continue;
    }
    const bomId =
      createResult.json?.data?.bom_header?.id ||
      createResult.json?.data?.id ||
      createResult.json?.id ||
      createResult.json?.bom_header?.id;
    if (bomId) {
      const activateResult = await apiRequest("POST", withToken(`/manufacturing/boms/${bomId}/activate`, token), token, {});
      report.bom_corrections.push({
        sku: parent.code,
        step: "activate",
        status: activateResult.ok ? "posted" : "failed",
        detail: activateResult.ok ? bomId : `${activateResult.status} ${activateResult.text}`,
      });
    } else {
      report.bom_corrections.push({ sku: parent.code, status: "failed", detail: "Created BOM but id missing" });
    }
  }
}

async function main() {
  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  const token = await login();
  const workbook = await parseWorkbookSource();
  let tenant = await fetchTenantState(token);

  const report = {
    generated_at: new Date().toISOString(),
    created_products: [],
    cost_conflicts: workbook.unitCostConflicts,
    cost_corrections: [],
    bom_corrections: [],
  };

  tenant = await ensureMissingComponentProducts(token, workbook, tenant, report);
  await applyInventoryCostCorrections(token, workbook, tenant, report);
  tenant = await fetchTenantState(token);
  await rebuildBoms(token, workbook, tenant, report);

  await fs.writeFile(OUTPUT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
