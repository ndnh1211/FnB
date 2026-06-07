import fs from "node:fs/promises";
import path from "node:path";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const DATASET_PATH = path.join(WORKDIR, "artifacts", "fnb10-source", "dataset.json");
const REPORT_PATH = path.join(WORKDIR, "artifacts", "fnb10-bulk-setup-report.json");
const SUPPLIER_ID = "3a494995-11bd-47e8-9d3d-04cf288cbd6d";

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
  if (!result.ok) {
    throw new Error(`Login failed: ${result.status} ${result.text}`);
  }
  return result.json.AccessToken;
}

function withToken(pathname, token) {
  return `${API}${pathname}${pathname.includes("?") ? "&" : "?"}access_token=${token}`;
}

async function listProducts(token) {
  const result = await apiRequest(
    "GET",
    withToken("/product/products?page=0&limit=200&sort_updated_at=desc", token),
    token,
  );
  if (!result.ok) throw new Error(`Product list failed: ${result.status} ${result.text}`);
  return result.json.items;
}

async function listSupplierPrices(token) {
  const result = await apiRequest(
    "GET",
    withToken("/purchase_order/supplier-price-lists?page=0&limit=500", token),
    token,
  );
  if (!result.ok) throw new Error(`Supplier prices failed: ${result.status} ${result.text}`);
  return result.json.items;
}

async function listBoms(token) {
  const result = await apiRequest(
    "GET",
    withToken("/manufacturing/boms?page=0&limit=200", token),
    token,
  );
  if (!result.ok) throw new Error(`BOM list failed: ${result.status} ${result.text}`);
  return result.json.items;
}

async function createSupplierPrice(token, supplierId, variantId, productId, price) {
  const payload = {
    supplier_id: supplierId,
    variant_id: variantId,
    product_id: productId,
    unit_price: price,
    price,
  };
  return apiRequest("POST", withToken("/purchase_order/supplier-price-lists", token), token, payload);
}

function normalizeCode(code) {
  return String(code || "").trim().toUpperCase();
}

function makeBomName(code, name) {
  return `${code} - ${name}`;
}

function topLevelUomFor(code) {
  return code.startsWith("SP") || code.startsWith("AL") ? "Portion" : "Portion";
}

async function createBom(token, productVariantId, code, name, lines) {
  const payload = {
    bom_name: makeBomName(code, name),
    variant_id: productVariantId,
    uom: topLevelUomFor(code),
    lines,
  };
  return apiRequest("POST", withToken("/manufacturing/boms", token), token, payload);
}

async function activateBom(token, bomId) {
  return apiRequest("POST", withToken(`/manufacturing/boms/${bomId}/activate`, token), token, {});
}

function buildVariantMaps(products) {
  const bySku = new Map();
  for (const product of products) {
    bySku.set(normalizeCode(product.sku), product);
  }
  return { bySku };
}

async function main() {
  const dataset = JSON.parse(await fs.readFile(DATASET_PATH, "utf8"));
  const token = await login();
  const [products, supplierPrices, boms] = await Promise.all([
    listProducts(token),
    listSupplierPrices(token),
    listBoms(token),
  ]);

  const { bySku } = buildVariantMaps(products);
  const supplierPriceByVariant = new Map(
    supplierPrices
      .filter((item) => item.supplier_id === SUPPLIER_ID)
      .map((item) => [item.variant_id, item]),
  );
  const bomByVariant = new Map(boms.map((item) => [item.variant_id, item]));

  const report = {
    supplierPrices: { created: [], skipped: [], failed: [] },
    boms: { created: [], activated: [], skipped: [], failed: [] },
    warnings: [],
  };

  for (const item of dataset.nl_items) {
    const product = bySku.get(normalizeCode(item.code));
    if (!product?.variants?.[0]) {
      report.supplierPrices.failed.push({ code: item.code, reason: "Variant not found" });
      continue;
    }
    const variantId = product.variants[0].id;
    if (supplierPriceByVariant.has(variantId)) {
      report.supplierPrices.skipped.push(item.code);
      continue;
    }
    const result = await createSupplierPrice(token, SUPPLIER_ID, variantId, product.id, item.purchase_cost);
    if (!result.ok) {
      report.supplierPrices.failed.push({ code: item.code, reason: `${result.status} ${result.text}` });
      continue;
    }
    supplierPriceByVariant.set(variantId, result.json);
    report.supplierPrices.created.push(item.code);
  }

  const bomPlans = [];
  for (const [code, lines] of Object.entries(dataset.btp_boms)) {
    const product = bySku.get(normalizeCode(code));
    if (!product?.variants?.[0]) {
      report.boms.failed.push({ code, reason: "Product variant not found" });
      continue;
    }
    const mappedLines = [];
    let missingLine = false;
    for (const line of lines) {
      const component = bySku.get(normalizeCode(line.component_code));
      if (!component?.variants?.[0]) {
        missingLine = true;
        report.boms.failed.push({
          code,
          reason: `Component variant not found: ${line.component_code}`,
        });
        break;
      }
      mappedLines.push({
        component_variant_id: component.variants[0].id,
        quantity: line.quantity,
        scrap_rate: 0,
        require_full: false,
        uom: line.uom,
      });
    }
    if (!missingLine) {
      bomPlans.push({
        code,
        name: product.name,
        variantId: product.variants[0].id,
        lines: mappedLines,
      });
    }
  }

  for (const [code, lines] of Object.entries(dataset.product_boms)) {
    if (code.startsWith("AL")) continue;
    const product = bySku.get(normalizeCode(code));
    if (!product?.variants?.[0]) {
      report.boms.failed.push({ code, reason: "Product variant not found" });
      continue;
    }
    const mappedLines = [];
    let missingLine = false;
    for (const line of lines) {
      if (line.component_code === "-") continue;
      const component = bySku.get(normalizeCode(line.component_code));
      if (!component?.variants?.[0]) {
        missingLine = true;
        report.boms.failed.push({
          code,
          reason: `Component variant not found: ${line.component_code}`,
        });
        break;
      }
      mappedLines.push({
        component_variant_id: component.variants[0].id,
        quantity: line.quantity,
        scrap_rate: 0,
        require_full: false,
        uom: line.uom,
      });
    }
    if (!missingLine) {
      bomPlans.push({
        code,
        name: product.name,
        variantId: product.variants[0].id,
        lines: mappedLines,
      });
    }
  }

  for (const plan of bomPlans) {
    const existing = bomByVariant.get(plan.variantId);
    if (existing) {
      report.boms.skipped.push(plan.code);
      if (existing.status === "DRAFT") {
        const activateResult = await activateBom(token, existing.id);
        if (activateResult.ok) {
          report.boms.activated.push(plan.code);
        } else {
          report.boms.failed.push({ code: plan.code, reason: `${activateResult.status} ${activateResult.text}` });
        }
      }
      continue;
    }
    const createResult = await createBom(token, plan.variantId, plan.code, plan.name, plan.lines);
    if (!createResult.ok) {
      report.boms.failed.push({ code: plan.code, reason: `${createResult.status} ${createResult.text}` });
      continue;
    }
    const bomId = createResult.json?.data?.bom_header?.id || createResult.json?.data?.id;
    report.boms.created.push(plan.code);
    if (bomId) {
      const activateResult = await activateBom(token, bomId);
      if (activateResult.ok) {
        report.boms.activated.push(plan.code);
      } else {
        report.boms.failed.push({ code: plan.code, reason: `${activateResult.status} ${activateResult.text}` });
      }
    } else {
      report.warnings.push(`Missing BOM id after create for ${plan.code}`);
    }
  }

  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
