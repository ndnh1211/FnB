import fs from "node:fs/promises";
import path from "node:path";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const DATASET_PATH = path.join(WORKDIR, "artifacts", "fnb10-source", "dataset.json");
const CONTROL_UOM_PATH = path.join(WORKDIR, "artifacts", "fnb10-uom-audit", "bom-control-uom.json");
const OUTPUT_PATH = path.join(WORKDIR, "artifacts", "fnb10-uom-audit", "uom-correction-report.json");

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

function expectedProductUom(sku, control) {
  if (control.parent_uom[sku]) return control.parent_uom[sku];
  if (sku.startsWith("AL")) return "Cái";
  if (sku.startsWith("NL")) return "Gr";
  if (sku.startsWith("BTP")) return "Gr";
  if (sku.startsWith("SP")) return "Phần";
  return "";
}

function expectedBomLineUom(parentSku, componentSku, control) {
  return control.line_uom[parentSku]?.[componentSku] || (componentSku.startsWith("NL") || componentSku.startsWith("BTP") ? "Gr" : "");
}

function buildProductPayload(productDetail, baseUomId) {
  const variant = productDetail.variants?.[0];
  return {
    name: productDetail.name,
    sku: productDetail.sku,
    tags: productDetail.tags,
    description: productDetail.description || "",
    shortDescription: productDetail.shortDescription || "",
    brand: productDetail.brand,
    category: productDetail.category ? { id: productDetail.category.id, name: "" } : null,
    images: productDetail.images || [],
    options: productDetail.options || [{ name: "Default", values: ["Product"] }],
    prices: productDetail.prices || [],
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
    measurements: productDetail.measurements,
    tracking_mode: productDetail.tracking_mode,
    product_type: productDetail.product_type,
    costing_method: productDetail.costing_method || "WAC",
    gl_account_code: productDetail.gl_account_code || null,
    publish: productDetail.publish,
    locale_data: productDetail.locale_data,
    is_pre_order: productDetail.is_pre_order,
    is_batch_order: productDetail.is_batch_order,
    min_quantity: productDetail.min_quantity,
    max_quantity: productDetail.max_quantity,
  };
}

async function main() {
  const [dataset, control] = await Promise.all([
    fs.readFile(DATASET_PATH, "utf8").then((text) => JSON.parse(text)),
    fs.readFile(CONTROL_UOM_PATH, "utf8").then((text) => JSON.parse(text)),
  ]);
  const token = await login();

  const report = {
    units: { created: [], reused: [], failed: [] },
    products: { updated: [], unchanged: [], failed: [] },
    boms: { updated: [], unchanged: [], failed: [] },
  };

  const unitByName = new Map([
    ["Cái", "1b6824b3-7dea-410a-8ed3-571a46432abf"],
    ["g", "ec674f2e-fe61-480b-90d9-293468eef3e4"],
    ["Gr", "83963a38-eb42-4301-b550-c2d155de2a99"],
    ["Phần", "e9a31922-aadf-4f09-bf92-2cff8b233773"],
    ["Lẩu", "51f8b4e6-3c9a-4f18-a552-802c94a5e003"],
  ]);

  const productListResult = await apiRequest(
    "GET",
    withToken("/product/products?page=0&limit=200&sort_updated_at=desc", token),
    token,
  );
  const bomListResult = await apiRequest(
    "GET",
    withToken("/manufacturing/boms?page=0&limit=200", token),
    token,
  );
  if (!productListResult.ok) throw new Error(`Product list failed: ${productListResult.status} ${productListResult.text}`);
  if (!bomListResult.ok) throw new Error(`BOM list failed: ${bomListResult.status} ${bomListResult.text}`);

  const products = productListResult.json.items;
  const productBySku = new Map(products.map((product) => [normalizeCode(product.sku), product]));
  const variantById = new Map();
  for (const product of products) {
    for (const variant of product.variants || []) {
      variantById.set(variant.id, { product, variant });
    }
  }

  const workbookSkus = new Set([
    ...dataset.products.map((item) => normalizeCode(item.code)),
    ...dataset.btp_items.map((item) => normalizeCode(item.code)),
    ...dataset.nl_items.map((item) => normalizeCode(item.code)),
  ]);

  for (const sku of [...workbookSkus].sort()) {
    const product = productBySku.get(sku);
    if (!product) {
      report.products.failed.push({ sku, reason: "Product missing" });
      continue;
    }
    const expectedUom = expectedProductUom(sku, control);
    const expectedUnitId = unitByName.get(expectedUom);
    if (!expectedUnitId) {
      report.products.failed.push({ sku, reason: `No tenant unit id mapped for ${expectedUom}` });
      continue;
    }
    const detailResult = await apiRequest("GET", withToken(`/product/products/${product.id}`, token), token);
    if (!detailResult.ok) {
      report.products.failed.push({ sku, reason: `Detail fetch failed: ${detailResult.status}` });
      continue;
    }
    const detail = detailResult.json;
    const actualUom = detail.variants?.[0]?.unit?.name || "";
    if (actualUom === expectedUom) {
      report.products.unchanged.push({ sku, uom: actualUom });
      continue;
    }
    const payload = buildProductPayload(detail, expectedUnitId);
    const updateResult = await apiRequest("PUT", withToken(`/product/products/${product.id}`, token), token, payload);
    if (!updateResult.ok) {
      report.products.failed.push({ sku, reason: `Update failed: ${updateResult.status} ${updateResult.text}` });
      continue;
    }
    const verifyResult = await apiRequest("GET", withToken(`/product/products/${product.id}`, token), token);
    const verifiedUom = verifyResult.json?.variants?.[0]?.unit?.name || "";
    if (verifiedUom !== expectedUom) {
      report.products.failed.push({ sku, reason: `Verify failed: expected ${expectedUom}, got ${verifiedUom}` });
      continue;
    }
    report.products.updated.push({ sku, from: actualUom, to: verifiedUom });
  }

  const activeBoms = bomListResult.json.items.filter((item) => item.status === "ACTIVE");
  for (const bom of activeBoms) {
    const detailResult = await apiRequest("GET", withToken(`/manufacturing/boms/${bom.id}`, token), token);
    if (!detailResult.ok) {
      report.boms.failed.push({ bom_id: bom.id, reason: `Detail fetch failed: ${detailResult.status}` });
      continue;
    }
    const detail = detailResult.json.data;
    const sku = normalizeCode(detail.bom_header.sku);
    const expectedHeaderUom = expectedProductUom(sku, control);
    const expectedLines = (detail.bom_lines || []).map((line) => {
      const component = variantById.get(line.component_variant_id);
      const componentSku = normalizeCode(component?.product?.sku || "");
      return {
        component_variant_id: line.component_variant_id,
        quantity: Number(line.quantity),
        scrap_rate: Number(line.scrap_rate || 0),
        require_full: Boolean(line.require_full),
        uom: expectedBomLineUom(sku, componentSku, control),
      };
    });

    const headerMismatch = detail.bom_header.uom !== expectedHeaderUom;
    const lineMismatch = (detail.bom_lines || []).some((line, index) => line.uom !== expectedLines[index].uom);
    if (!headerMismatch && !lineMismatch) {
      report.boms.unchanged.push({ sku, bom_id: bom.id });
      continue;
    }

    const createPayload = {
      bom_name: `${sku} - ${detail.bom_header.variant_name}`,
      variant_id: detail.bom_header.variant_id,
      uom: expectedHeaderUom,
      lines: expectedLines,
    };
    const createResult = await apiRequest("POST", withToken("/manufacturing/boms", token), token, createPayload);
    if (!createResult.ok) {
      report.boms.failed.push({ sku, bom_id: bom.id, reason: `Create failed: ${createResult.status} ${createResult.text}` });
      continue;
    }
    const newBomId = createResult.json?.data?.bom_header?.id || createResult.json?.data?.id;
    const activateResult = await apiRequest("POST", withToken(`/manufacturing/boms/${newBomId}/activate`, token), token, {});
    if (!activateResult.ok) {
      report.boms.failed.push({ sku, bom_id: bom.id, reason: `Activate failed: ${activateResult.status} ${activateResult.text}` });
      continue;
    }
    const deactivateResult = await apiRequest("POST", withToken(`/manufacturing/boms/${bom.id}/deactivate`, token), token, {});
    if (!deactivateResult.ok) {
      report.boms.failed.push({ sku, bom_id: bom.id, reason: `Deactivate old failed: ${deactivateResult.status} ${deactivateResult.text}` });
      continue;
    }
    const verifyResult = await apiRequest("GET", withToken(`/manufacturing/boms/${newBomId}`, token), token);
    if (!verifyResult.ok) {
      report.boms.failed.push({ sku, bom_id: newBomId, reason: `Verify fetch failed: ${verifyResult.status}` });
      continue;
    }
    const verified = verifyResult.json.data;
    const verifiedHeaderOk = verified.bom_header.uom === expectedHeaderUom;
    const verifiedLinesOk = (verified.bom_lines || []).every((line, index) => line.uom === expectedLines[index].uom);
    if (!verifiedHeaderOk || !verifiedLinesOk) {
      report.boms.failed.push({ sku, bom_id: newBomId, reason: "Verify mismatch after recreate" });
      continue;
    }
    report.boms.updated.push({ sku, from_bom_id: bom.id, to_bom_id: newBomId, header_uom: expectedHeaderUom });
  }

  await fs.writeFile(OUTPUT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
