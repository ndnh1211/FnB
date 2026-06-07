import fs from "node:fs/promises";
import path from "node:path";
import XLSX from "xlsx";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "Test_FnB_50";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const OUTPUT_DIR = path.join(WORKDIR, "artifacts", "fnb50-setup");
const REPORT_PATH = path.join(OUTPUT_DIR, "setup-report.json");
const CATEGORY_NAMES = {
  raw: "Nguyên liệu",
  semi: "Bán thành phẩm",
  finished: "Món ăn",
};
const SUPPLIER_NAME = "Default F&B Supplier";

function normalizeText(value) {
  return String(value ?? "").trim();
}

function normalizeSku(value) {
  return normalizeText(value).toUpperCase();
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
  const preferred = names.find((name) => name.startsWith("PnL FnB (50") && name.endsWith(".xlsx"));
  if (!preferred) {
    throw new Error("Workbook 'PnL FnB (50 đơn).xlsx' was not found in Downloads.");
  }
  const workbookPath = path.join(downloadDir, preferred);
  return { workbookPath, workbook: XLSX.readFile(workbookPath) };
}

function parseSource(workbook) {
  const bomSheet = workbook.Sheets["BOM product"];
  const orderSheet = workbook.Sheets[workbook.SheetNames[1]];
  if (!bomSheet || !orderSheet) {
    throw new Error("Workbook does not contain the expected BOM and order sheets.");
  }

  const bomRows = XLSX.utils.sheet_to_json(bomSheet, {
    header: 1,
    raw: false,
    blankrows: false,
    defval: "",
  });
  const orderRows = XLSX.utils.sheet_to_json(orderSheet, {
    header: 1,
    raw: false,
    blankrows: false,
    defval: "",
  });

  const finishedBySku = new Map();
  const semiBySku = new Map();
  const rawBySku = new Map();
  const rawConflicts = new Map();

  for (const row of bomRows.slice(1)) {
    const spSku = normalizeSku(row[0]);
    const spName = normalizeText(row[1]);
    const btpSku = normalizeSku(row[2]);
    const btpName = normalizeText(row[3]);
    const componentSku = normalizeSku(row[6]);
    const componentName = normalizeText(row[7]);
    const purchasePrice = parseMoney(row[13]);

    if (/^SP\d+$/i.test(spSku) && !finishedBySku.has(spSku)) {
      finishedBySku.set(spSku, { sku: spSku, name: spName, sellingPrice: 0 });
    }

    if (/^BTP\d+$/i.test(btpSku) && !semiBySku.has(btpSku)) {
      semiBySku.set(btpSku, { sku: btpSku, name: btpName });
    }

    if (/^BTP\d+$/i.test(componentSku) && !semiBySku.has(componentSku)) {
      semiBySku.set(componentSku, { sku: componentSku, name: componentName });
    }

    if (/^NL\d+$/i.test(componentSku)) {
      const current = rawBySku.get(componentSku);
      if (!current) {
        rawBySku.set(componentSku, { sku: componentSku, name: componentName, purchasePrice });
      } else if (purchasePrice && current.purchasePrice !== purchasePrice) {
        if (!rawConflicts.has(componentSku)) {
          rawConflicts.set(componentSku, new Set([current.purchasePrice]));
        }
        rawConflicts.get(componentSku).add(purchasePrice);
      }
    }
  }

  for (const row of orderRows.slice(2)) {
    const spSku = normalizeSku(row[14]);
    const spName = normalizeText(row[15]);
    const sellingPrice = parseMoney(row[18]);
    if (!/^SP\d+$/i.test(spSku)) continue;
    const current = finishedBySku.get(spSku) || { sku: spSku, name: spName, sellingPrice: 0 };
    if (!current.name) current.name = spName;
    if (!current.sellingPrice && sellingPrice) current.sellingPrice = sellingPrice;
    finishedBySku.set(spSku, current);
  }

  return {
    finished: [...finishedBySku.values()].sort((a, b) => a.sku.localeCompare(b.sku)),
    semi: [...semiBySku.values()].sort((a, b) => a.sku.localeCompare(b.sku)),
    raw: [...rawBySku.values()].sort((a, b) => a.sku.localeCompare(b.sku)),
    rawConflicts: [...rawConflicts.entries()]
      .map(([sku, prices]) => ({
        sku,
        prices: [...prices].sort((a, b) => a - b),
      }))
      .sort((a, b) => a.sku.localeCompare(b.sku)),
  };
}

async function listPagedProducts(token) {
  const result = await apiRequest("GET", apiUrl("/product/products?page=0&limit=500&sort_updated_at=desc", token), token);
  if (!result.ok) throw new Error(`Product list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function listUnits(token) {
  const result = await apiRequest("GET", apiUrl("/product/units?page=0&limit=200", token), token);
  if (!result.ok) throw new Error(`Unit list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function listCategories(token) {
  const result = await apiRequest(
    "GET",
    apiUrl("/product/categories?page=0&limit=1000&include_children=true&hierarchical=true", token),
    token,
  );
  if (!result.ok) throw new Error(`Category list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function listSuppliers(token) {
  const result = await apiRequest("GET", apiUrl("/actor/suppliers?limit=200&page=0&sort_updated_at=desc", token), token);
  if (!result.ok) throw new Error(`Supplier list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function listLocations(token) {
  const result = await apiRequest("GET", apiUrl("/inventory/locations?page=0&limit=50&sort_updated_at=desc", token), token);
  if (!result.ok) throw new Error(`Location list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function listSupplierPrices(token) {
  const result = await apiRequest("GET", apiUrl("/purchase_order/supplier-price-lists?page=0&limit=500", token), token);
  if (!result.ok) throw new Error(`Supplier price list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function listPurchaseOrders(token) {
  const result = await apiRequest("GET", apiUrl("/purchase_order/purchase_orders?page=0&limit=100&sort_updated_at=desc", token), token);
  if (!result.ok) throw new Error(`Purchase order list failed: ${result.status} ${result.text}`);
  return result.json?.items ?? [];
}

async function ensureCategory(token, categories, name) {
  const existing = categories.find((item) => item.name === name);
  if (existing) return existing;
  const payload = {
    name,
    parent_category_id: "",
    image: null,
    description: null,
    kind: "FOOD",
    locale_data: { en: { name, image: null } },
  };
  const create = await apiRequest("POST", apiUrl("/product/categories", token), token, payload);
  if (!create.ok || !create.json) {
    throw new Error(`Category create failed for ${name}: ${create.status} ${create.text}`);
  }
  return create.json;
}

async function ensureRootUnit(token, units, name) {
  const existing = units.find((item) => item.name === name);
  if (existing) return existing;
  const create = await apiRequest("POST", apiUrl("/product/units", token), token, {
    name,
    ratio: 1,
    root_unit_id: null,
  });
  if (!create.ok || !create.json) {
    throw new Error(`Unit create failed for ${name}: ${create.status} ${create.text}`);
  }
  return create.json;
}

function buildCreatePayload(item, categoryId, productType, publish) {
  return {
    name: item.name,
    sku: item.sku,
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
    product_type: productType,
    costing_method: "WAC",
    gl_account_code: null,
    publish,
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

function buildUpdatePayload(detail, baseUomId, publish, sellingPrice) {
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
    prices: sellingPrice ? [{ price: sellingPrice }] : detail.prices || [],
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
    publish,
    locale_data: detail.locale_data,
    is_pre_order: detail.is_pre_order,
    is_batch_order: detail.is_batch_order,
    min_quantity: detail.min_quantity,
    max_quantity: detail.max_quantity,
  };
}

async function ensureSupplier(token, suppliers) {
  const existing = suppliers.find((item) => item.name === SUPPLIER_NAME);
  if (existing) return existing;
  const payload = {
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
  };
  const create = await apiRequest("POST", apiUrl("/actor/suppliers", token), token, payload);
  if (!create.ok || !create.json) {
    throw new Error(`Supplier create failed: ${create.status} ${create.text}`);
  }
  return create.json;
}

async function ensureSupplierPrice(token, existingByVariantId, supplierId, productId, variantId, price) {
  if (existingByVariantId.has(variantId)) return { created: false, record: existingByVariantId.get(variantId) };
  const payload = {
    supplier_id: supplierId,
    variant_id: variantId,
    product_id: productId,
    unit_price: price,
    price,
  };
  const create = await apiRequest("POST", apiUrl("/purchase_order/supplier-price-lists", token), token, payload);
  if (!create.ok || !create.json) {
    throw new Error(`Supplier price create failed for variant ${variantId}: ${create.status} ${create.text}`);
  }
  existingByVariantId.set(variantId, create.json);
  return { created: true, record: create.json };
}

async function main() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  const { workbookPath, workbook } = await resolveWorkbook();
  const source = parseSource(workbook);
  const token = await login();

  const [categories, units, suppliers, locations, existingProducts, existingSupplierPrices, existingPurchaseOrders] = await Promise.all([
    listCategories(token),
    listUnits(token),
    listSuppliers(token),
    listLocations(token),
    listPagedProducts(token),
    listSupplierPrices(token),
    listPurchaseOrders(token),
  ]);

  const rawCategory = await ensureCategory(token, categories, CATEGORY_NAMES.raw);
  const semiCategory = await ensureCategory(token, categories, CATEGORY_NAMES.semi);
  const finishedCategory = await ensureCategory(token, categories, CATEGORY_NAMES.finished);

  const kgUnit = await ensureRootUnit(token, units, "kg");
  const phanUnit = await ensureRootUnit(token, units, "Phần");

  const supplier = await ensureSupplier(token, suppliers);
  const location = locations[0];
  if (!location) throw new Error("No inventory location found in tenant.");

  const productBySku = new Map(existingProducts.map((item) => [normalizeSku(item.sku), item]));
  const report = {
    workbook: workbookPath,
    source_counts: {
      finished: source.finished.length,
      semi: source.semi.length,
      raw: source.raw.length,
      total: source.finished.length + source.semi.length + source.raw.length,
    },
    raw_price_conflicts: source.rawConflicts,
    products: { created: [], updated: [], skipped: [], failed: [] },
    supplier_prices: { created: [], skipped: [], failed: [] },
    purchase_order: null,
    verification: null,
  };

  const plan = [
    ...source.raw.map((item) => ({
      ...item,
      categoryId: rawCategory.id,
      productType: "RAW_MATERIAL",
      publish: false,
      baseUomId: kgUnit.id,
    })),
    ...source.semi.map((item) => ({
      ...item,
      categoryId: semiCategory.id,
      productType: "SEMI_FINISHED",
      publish: false,
      baseUomId: kgUnit.id,
    })),
    ...source.finished.map((item) => ({
      ...item,
      categoryId: finishedCategory.id,
      productType: "FINISHED_GOOD",
      publish: true,
      baseUomId: phanUnit.id,
    })),
  ];

  for (const item of plan) {
    try {
      let product = productBySku.get(item.sku);
      if (!product) {
        const createPayload = buildCreatePayload(item, item.categoryId, item.productType, item.publish);
        const create = await apiRequest("POST", apiUrl("/product/products", token), token, createPayload);
        if (!create.ok || !create.json) {
          throw new Error(`Create failed: ${create.status} ${create.text}`);
        }
        report.products.created.push(item.sku);
        product = create.json;
        productBySku.set(item.sku, product);
      }

      const detail = await apiRequest("GET", apiUrl(`/product/products/${product.id}`, token), token);
      if (!detail.ok || !detail.json) {
        throw new Error(`Detail fetch failed: ${detail.status} ${detail.text}`);
      }

      const updatePayload = buildUpdatePayload(detail.json, item.baseUomId, item.publish, item.sellingPrice || 0);
      const update = await apiRequest("PUT", apiUrl(`/product/products/${product.id}`, token), token, updatePayload);
      if (!update.ok) {
        throw new Error(`Update failed: ${update.status} ${update.text}`);
      }
      report.products.updated.push(item.sku);
    } catch (error) {
      report.products.failed.push({ sku: item.sku, reason: String(error.message || error) });
    }
  }

  const refreshedProducts = await listPagedProducts(token);
  const refreshedBySku = new Map(refreshedProducts.map((item) => [normalizeSku(item.sku), item]));
  const supplierPriceByVariant = new Map(
    existingSupplierPrices
      .filter((item) => item.supplier_id === supplier.id)
      .map((item) => [item.variant_id, item]),
  );

  for (const item of source.raw) {
    try {
      const product = refreshedBySku.get(item.sku);
      const variant = product?.variants?.[0];
      if (!product || !variant) {
        throw new Error("Product variant not found after setup.");
      }
      const result = await ensureSupplierPrice(token, supplierPriceByVariant, supplier.id, product.id, variant.id, item.purchasePrice);
      if (result.created) report.supplier_prices.created.push(item.sku);
      else report.supplier_prices.skipped.push(item.sku);
    } catch (error) {
      report.supplier_prices.failed.push({ sku: item.sku, reason: String(error.message || error) });
    }
  }

  const poLines = source.raw.map((item) => {
    const product = refreshedBySku.get(item.sku);
    const variant = product?.variants?.[0];
    return {
      variant_id: variant.id,
      name: product.name,
      sku: product.sku,
      image_url: "",
      price: item.purchasePrice,
      request_quantity: 1,
      unit_price: item.purchasePrice,
      sale_price: item.purchasePrice,
      product_id: product.id,
    };
  });

  const existingPo = existingPurchaseOrders.find((item) => item.note === "FnB 50 raw material PO");
  let poId = existingPo?.id || existingPo?.external_id || null;
  if (!poId) {
    const poCreate = await apiRequest("POST", apiUrl("/purchase_order/purchase_orders", token), token, {
      supplier,
      note: "FnB 50 raw material PO",
      tags: "",
      fees: [],
      location_id: location.id,
      contact_informations: [],
      order_line_items: poLines,
    });
    if (!poCreate.ok || !poCreate.json) {
      throw new Error(`PO create failed: ${poCreate.status} ${poCreate.text}`);
    }

    poId = poCreate.json.id || poCreate.json.external_id;
    const poConfirm = await apiRequest("POST", apiUrl(`/purchase_order/purchase_orders/${poId}/confirm`, token), token, {});
    if (!poConfirm.ok) throw new Error(`PO confirm failed: ${poConfirm.status} ${poConfirm.text}`);
    const poComplete = await apiRequest("POST", apiUrl(`/purchase_order/purchase_orders/${poId}/complete`, token), token, {});
    if (!poComplete.ok) throw new Error(`PO complete failed: ${poComplete.status} ${poComplete.text}`);
  }

  const poDetail = await apiRequest("GET", apiUrl(`/purchase_order/purchase_orders/${poId}`, token), token);
  if (!poDetail.ok || !poDetail.json) throw new Error(`PO fetch failed: ${poDetail.status} ${poDetail.text}`);

  const finalProducts = await listPagedProducts(token);
  const managedProducts = finalProducts.filter((item) => ["RAW_MATERIAL", "SEMI_FINISHED", "FINISHED_GOOD"].includes(item.product_type));
  const managedSkus = managedProducts.map((item) => normalizeSku(item.sku)).sort();
  const expectedSkus = plan.map((item) => item.sku).sort();
  const missingSkus = expectedSkus.filter((sku) => !managedSkus.includes(sku));
  const extraSkus = managedSkus.filter((sku) => !expectedSkus.includes(sku));
  const publishedFinished = source.finished
    .map((item) => {
      const product = managedProducts.find((candidate) => normalizeSku(candidate.sku) === item.sku);
      return {
        sku: item.sku,
        publish: Boolean(product?.publish),
      };
    });

  report.purchase_order = {
    id: poId,
    number: poDetail.json.purchase_order_number,
    status: poDetail.json.status,
    line_count: poLines.length,
  };
  report.verification = {
    erp_sku_count: managedSkus.length,
    source_sku_count: expectedSkus.length,
    missing_skus: missingSkus,
    extra_skus: extraSkus,
    published_finished_goods: publishedFinished,
  };

  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
