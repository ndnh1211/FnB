import fs from "node:fs/promises";
import path from "node:path";
import XLSX from "xlsx";

const ROOT = process.cwd();
const API = "https://platform-apis.onexeos.com";
const CONFIG = JSON.parse(await fs.readFile(path.join(ROOT, "config", "fnb_test.json"), "utf8"));
const WORKBOOK = path.join("C:", "Users", "Admin", "Downloads", "20 đơn.xlsx");
const SETUP_REPORT = JSON.parse(await fs.readFile(path.join(ROOT, "reports", "erp-setup-report.json"), "utf8"));
const OUT_DIR = path.join(ROOT, "reports", "fnb_test_reaudit");

function cleanCode(value) {
  return String(value || "").replace(/\s+/g, "").trim().toUpperCase();
}

function parseMoney(value) {
  if (typeof value === "number") return value;
  return Number(String(value || "").replace(/[^\d.-]/g, "")) || 0;
}

function parsePercent(value) {
  if (typeof value === "number") return value;
  return Number(String(value || "").replace("%", "").trim()) || 0;
}

async function apiRequest(method, url, token, body) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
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
    const waitSeconds = Number(json?.reset_in_seconds || 2);
    await new Promise((resolve) => setTimeout(resolve, (waitSeconds + 1) * 1000));
  }
  return { ok: false, status: 429, text: "Rate limit persisted", json: null };
}

async function login() {
  const result = await apiRequest("POST", `${API}/auth/login`, null, {
    username: CONFIG.username,
    password: CONFIG.password,
  });
  if (!result.ok) throw new Error(`Login failed: ${result.status} ${result.text}`);
  return result.json.AccessToken;
}

function withToken(pathname, token) {
  return `${API}${pathname}${pathname.includes("?") ? "&" : "?"}access_token=${token}`;
}

function buildProductPayload(detail, baseUomId) {
  const variant = detail.variants?.[0];
  return {
    name: detail.name,
    sku: detail.sku,
    tags: detail.tags,
    description: detail.description || "",
    shortDescription: detail.shortDescription || "",
    brand: detail.brand,
    category: detail.category ? { id: detail.category.id, name: "" } : null,
    images: detail.images || [],
    options: detail.options || [{ name: "Default", values: ["Product"] }],
    prices: detail.prices || [],
    variants: [
      {
        id: variant.id,
        sku: variant.sku,
        name: variant.name,
        option1: variant.option1 || "Product",
        optionTitle1: variant.optionTitle1 || "Default",
        base_uom_id: baseUomId,
      },
    ],
    measurements: detail.measurements,
    tracking_mode: detail.tracking_mode,
    product_type: detail.product_type,
    costing_method: detail.costing_method || "WAC",
    gl_account_code: detail.gl_account_code || null,
    publish: detail.publish,
    locale_data: detail.locale_data,
    is_pre_order: detail.is_pre_order,
    is_batch_order: detail.is_batch_order,
    min_quantity: detail.min_quantity,
    max_quantity: detail.max_quantity,
  };
}

function toCsv(rows, headers) {
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(
      headers
        .map((header) => {
          const value = row[header] ?? "";
          const text = String(value).replace(/"/g, "\"\"");
          return `"${text}"`;
        })
        .join(","),
    );
  }
  return lines.join("\n");
}

function parseSourceProducts() {
  const wb = XLSX.readFile(WORKBOOK);
  const ws = wb.Sheets[wb.SheetNames[0]];
  const products = [];
  const seen = new Set();
  for (let row = 4; row <= 40; row += 1) {
    const code = cleanCode(ws[`P${row}`]?.v);
    if (!code || seen.has(code)) continue;
    seen.add(code);
    products.push({
      code,
      name: String(ws[`Q${row}`]?.v || "").trim(),
      category: String(ws[`R${row}`]?.v || "").trim(),
      mappingCode: String(ws[`S${row}`]?.v || "").trim(),
      sellingPrice: parseMoney(ws[`T${row}`]?.v),
      vatRate: Number(ws[`U${row}`]?.v || 0),
      cost: parseMoney(ws[`V${row}`]?.v),
    });
  }
  return products;
}

async function ensureUnits(token, requiredUnits) {
  const list = await apiRequest("GET", withToken("/product/units?page=0&limit=200", token), token);
  if (!list.ok) throw new Error(`Unit list failed: ${list.status} ${list.text}`);
  const byName = new Map((list.json.items || []).map((item) => [item.name, item]));
  const created = [];

  for (const unit of requiredUnits) {
    if (byName.has(unit.name)) continue;
    const create = await apiRequest("POST", withToken("/product/units", token), token, unit);
    if (create.ok && create.json) {
      byName.set(create.json.name, create.json);
      created.push(create.json.name);
    }
  }

  return { byName, created };
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const token = await login();
  const sourceProducts = parseSourceProducts();
  const dataset = SETUP_REPORT.dataset;

  const productList = await apiRequest("GET", withToken("/product/products?page=0&limit=500&sort_updated_at=desc", token), token);
  const bomList = await apiRequest("GET", withToken("/manufacturing/boms?page=0&limit=500", token), token);
  const locationList = await apiRequest("GET", withToken("/inventory/locations?page=0&limit=50", token), token);
  if (!productList.ok) throw new Error(`Product list failed: ${productList.status}`);
  if (!bomList.ok) throw new Error(`BOM list failed: ${bomList.status}`);
  if (!locationList.ok) throw new Error(`Location list failed: ${locationList.status}`);

  const sourceFood = sourceProducts.filter((item) => item.category === "Món ăn");
  const sourceDrinks = sourceProducts.filter((item) => item.category.includes("Đồ uống"));
  const erpProducts = productList.json.items || [];
  const erpBySku = new Map(erpProducts.map((item) => [cleanCode(item.sku), item]));

  const missingProducts = sourceProducts.filter((item) => !erpBySku.has(item.code));
  const missingDrinks = sourceDrinks.filter((item) => !erpBySku.has(item.code));

  const unitDefs = [
    { name: "gr", ratio: 1000, root_unit_id: null },
    { name: "phần", ratio: 1, root_unit_id: null },
    { name: "bộ", ratio: 1, root_unit_id: null },
    { name: "ml", ratio: 1000, root_unit_id: null },
  ];
  const units = await ensureUnits(token, unitDefs);

  const sourceUomByCode = new Map();
  for (const bom of dataset.boms) {
    sourceUomByCode.set(cleanCode(bom.parentCode), bom.headerUom || "");
    for (const component of bom.components) {
      if (component.uom) sourceUomByCode.set(cleanCode(component.componentCode), component.uom);
    }
  }
  for (const product of sourceProducts) {
    if (!sourceUomByCode.has(product.code) && product.code.startsWith("AL")) sourceUomByCode.set(product.code, "Cái");
  }

  const uomAudit = [];
  const updatedProducts = [];
  for (const source of [...dataset.products, ...sourceProducts.filter((item) => item.code.startsWith("AL")).map((item) => ({
    code: item.code,
    name: item.name,
    kind: "FINISHED_GOOD",
  }))]) {
    const code = cleanCode(source.code);
    const product = erpBySku.get(code);
    if (!product) continue;
    const detail = await apiRequest("GET", withToken(`/product/products/${product.id}`, token), token);
    if (!detail.ok) continue;
    const actualUom = detail.json?.variants?.[0]?.unit?.name || "";
    const expectedUom = sourceUomByCode.get(code) || "";
    let status = expectedUom && actualUom === expectedUom ? "MATCH" : expectedUom ? "MISMATCH" : "SOURCE_GAP";

    if (expectedUom && actualUom !== expectedUom) {
      const unitRecord = units.byName.get(expectedUom);
      if (unitRecord) {
        const payload = buildProductPayload(detail.json, unitRecord.id);
        const update = await apiRequest("PUT", withToken(`/product/products/${product.id}`, token), token, payload);
        if (update.ok) {
          const verify = await apiRequest("GET", withToken(`/product/products/${product.id}`, token), token);
          const verified = verify.json?.variants?.[0]?.unit?.name || "";
          status = verified === expectedUom ? "FIXED" : "MISMATCH";
          updatedProducts.push({ code, from: actualUom, to: verified });
        }
      }
    }

    const verifyAgain = await apiRequest("GET", withToken(`/product/products/${product.id}`, token), token);
    uomAudit.push({
      SKU: code,
      Name: detail.json?.name || product.name,
      ExpectedUOM: expectedUom,
      ActualUOM: verifyAgain.json?.variants?.[0]?.unit?.name || actualUom,
      Status: status,
    });
  }

  const activeBoms = (bomList.json.items || []).filter((item) => item.status === "ACTIVE");
  const activeBomByVariant = new Map(activeBoms.map((item) => [item.variant_id, item]));
  const variantToSku = new Map();
  for (const product of erpProducts) {
    for (const variant of product.variants || []) variantToSku.set(variant.id, cleanCode(product.sku));
  }

  const bomValidation = [];
  for (const sourceBom of dataset.boms) {
    const product = erpBySku.get(cleanCode(sourceBom.parentCode));
    const variantId = product?.variants?.[0]?.id;
    const activeBom = variantId ? activeBomByVariant.get(variantId) : null;
    if (!activeBom) {
      bomValidation.push({
        SKU: sourceBom.parentCode,
        Component: "",
        ExpectedQty: "",
        ActualQty: "",
        ExpectedUOM: sourceBom.headerUom,
        ActualUOM: "",
        ExpectedCost: sourceBom.totalCost ?? "",
        ActualCost: "",
        Status: "MISSING_BOM",
      });
      continue;
    }
    const detail = await apiRequest("GET", withToken(`/manufacturing/boms/${activeBom.id}`, token), token);
    if (!detail.ok) {
      bomValidation.push({
        SKU: sourceBom.parentCode,
        Component: "",
        ExpectedQty: "",
        ActualQty: "",
        ExpectedUOM: sourceBom.headerUom,
        ActualUOM: "",
        ExpectedCost: sourceBom.totalCost ?? "",
        ActualCost: "",
        Status: `FETCH_FAIL_${detail.status}`,
      });
      continue;
    }
    const data = detail.json.data || detail.json;
    const actualLines = data.bom_lines || [];
    const byComponent = new Map(actualLines.map((line) => [variantToSku.get(line.component_variant_id), line]));

    for (const component of sourceBom.components) {
      const actual = byComponent.get(cleanCode(component.componentCode));
      const qtyMatch = Number(actual?.quantity || 0) === Number(component.quantity || 0);
      const uomMatch = String(actual?.uom || "") === String(component.uom || "");
      const wasteMatch = Number(actual?.scrap_rate || 0) === Number(component.wasteRate || 0);
      bomValidation.push({
        SKU: sourceBom.parentCode,
        Component: component.componentCode,
        ExpectedQty: component.quantity,
        ActualQty: actual?.quantity ?? "",
        ExpectedUOM: component.uom,
        ActualUOM: actual?.uom ?? "",
        ExpectedCost: component.componentCost ?? "",
        ActualCost: "",
        Status: qtyMatch && uomMatch && wasteMatch ? "MATCH" : "MISMATCH",
      });
    }
  }

  const locationId = locationList.json.items?.[0]?.id;
  const manufacturingVerification = [];
  for (const sourceBom of dataset.boms) {
    const product = erpBySku.get(cleanCode(sourceBom.parentCode));
    const variantId = product?.variants?.[0]?.id;
    const activeBom = variantId ? activeBomByVariant.get(variantId) : null;
    if (!product?.variants?.[0] || !activeBom || !locationId) continue;

    const create = await apiRequest("POST", withToken("/manufacturing/manufacturing-orders", token), token, {
      title: `AUDIT ${sourceBom.parentCode}`,
      variant_id: variantId,
      bom_id: activeBom.id,
      planned_quantity: 1,
      wip_location_id: locationId,
    });
    if (!create.ok) {
      manufacturingVerification.push({
        SKU: sourceBom.parentCode,
        Number: "",
        HeaderUOM: sourceBom.headerUom,
        ActualHeaderUOM: "",
        MaterialUOMStatus: "FAIL",
        CostStatus: "FAIL",
        Detail: `${create.status} ${create.text}`,
      });
      continue;
    }
    const mo = create.json.data?.manufacturing_order || create.json;
    await apiRequest("POST", withToken(`/manufacturing/manufacturing-orders/${mo.id}/release`, token), token, {});
    const detail = await apiRequest("GET", withToken(`/manufacturing/manufacturing-orders/${mo.id}`, token), token);
    const data = detail.json.data || detail.json;
    const materials = data.materials || [];
    const headerUom = data.manufacturing_order?.uom || "";
    const materialUomOk = materials.every((item) => item.uom && item.uom !== "-");
    const costOk = materials.every((item) => Number(item.cost || 0) > 0) && Number(data.manufacturing_order?.total_production_cost || 0) > 0;
    manufacturingVerification.push({
      SKU: sourceBom.parentCode,
      Number: data.manufacturing_order?.number || "",
      HeaderUOM: sourceBom.headerUom,
      ActualHeaderUOM: headerUom,
      MaterialUOMStatus: materialUomOk ? "PASS" : "FAIL",
      CostStatus: costOk ? "PASS" : "FAIL",
      Detail: costOk ? "Cost loaded" : "Material cost or total cost is zero",
    });
  }

  const productCreationReport = {
    totalFoodProducts: sourceFood.length,
    totalDrinkProducts: sourceDrinks.length,
    totalSourceProducts: sourceProducts.length,
    totalErpSellableProducts: sourceProducts.filter((item) => erpBySku.has(item.code)).length,
    missingProductsFound: missingProducts.map((item) => item.code),
    missingDrinkProductsFound: missingDrinks.map((item) => item.code),
    missingProductsCreated: SETUP_REPORT.report.products.created.filter((code) => code.startsWith("AL")),
    finalReconciliationStatus: sourceProducts.every((item) => erpBySku.has(item.code)) ? "MATCH" : "MISMATCH",
  };

  await fs.writeFile(path.join(OUT_DIR, "product-creation-report.json"), JSON.stringify(productCreationReport, null, 2), "utf8");
  await fs.writeFile(path.join(OUT_DIR, "missing-drink-product-report.json"), JSON.stringify({
    sourceDrinkCodes: sourceDrinks.map((item) => item.code),
    missingDrinkCodes: missingDrinks.map((item) => item.code),
    createdDrinkCodes: SETUP_REPORT.report.products.created.filter((code) => code.startsWith("AL")),
    erpDrinkCodes: sourceDrinks.filter((item) => erpBySku.has(item.code)).map((item) => item.code),
  }, null, 2), "utf8");
  await fs.writeFile(path.join(OUT_DIR, "uom-mapping-audit.csv"), toCsv(uomAudit, ["SKU", "Name", "ExpectedUOM", "ActualUOM", "Status"]), "utf8");
  await fs.writeFile(path.join(OUT_DIR, "bom-validation-report.csv"), toCsv(bomValidation, ["SKU", "Component", "ExpectedQty", "ActualQty", "ExpectedUOM", "ActualUOM", "ExpectedCost", "ActualCost", "Status"]), "utf8");
  await fs.writeFile(path.join(OUT_DIR, "manufacturing-verification-report.csv"), toCsv(manufacturingVerification, ["SKU", "Number", "HeaderUOM", "ActualHeaderUOM", "MaterialUOMStatus", "CostStatus", "Detail"]), "utf8");
  await fs.writeFile(path.join(OUT_DIR, "summary.json"), JSON.stringify({
    productCreationReport,
    updatedProducts,
    uomAuditSummary: {
      total: uomAudit.length,
      mismatches: uomAudit.filter((row) => row.Status === "MISMATCH").length,
      fixed: uomAudit.filter((row) => row.Status === "FIXED").length,
      sourceGap: uomAudit.filter((row) => row.Status === "SOURCE_GAP").length,
    },
    bomValidationSummary: {
      total: bomValidation.length,
      mismatches: bomValidation.filter((row) => row.Status !== "MATCH").length,
    },
    manufacturingSummary: {
      total: manufacturingVerification.length,
      failingUom: manufacturingVerification.filter((row) => row.MaterialUOMStatus !== "PASS").length,
      failingCost: manufacturingVerification.filter((row) => row.CostStatus !== "PASS").length,
    },
  }, null, 2), "utf8");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
