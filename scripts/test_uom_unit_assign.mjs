const API = "https://platform-apis.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";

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

function withToken(pathname, token) {
  return `${API}${pathname}${pathname.includes("?") ? "&" : "?"}access_token=${token}`;
}

function buildPayload(detail, baseUomId) {
  const variant = detail.variants[0];
  return {
    name: detail.name,
    sku: detail.sku,
    tags: detail.tags,
    description: detail.description || "",
    shortDescription: detail.shortDescription || "",
    brand: detail.brand,
    category: { id: detail.category.id, name: "" },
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

async function main() {
  const login = await apiRequest("POST", `${API}/auth/login`, null, {
    username: USERNAME,
    password: PASSWORD,
  });
  const token = login.json.AccessToken;

  const createPart = await apiRequest("POST", withToken("/product/units", token), token, { name: "Phần", ratio: 1, root_unit_id: null });
  const createLau = await apiRequest("POST", withToken("/product/units", token), token, { name: "Lẩu", ratio: 1, root_unit_id: null });
  const createGr = await apiRequest("POST", withToken("/product/units", token), token, { name: "Gr", ratio: 1, root_unit_id: null });

  console.log("created", JSON.stringify({
    phần: createPart.json,
    lẩu: createLau.json,
    gr: createGr.json,
  }, null, 2));

  const unitMap = {
    "SP01001": createPart.json.id,
    "BTP00015": createGr.json.id,
  };

  const list = await apiRequest("GET", withToken("/product/products?page=0&limit=200&sort_updated_at=desc", token), token);
  for (const sku of Object.keys(unitMap)) {
    const product = list.json.items.find((item) => item.sku === sku);
    const detail = await apiRequest("GET", withToken(`/product/products/${product.id}`, token), token);
    console.log("before", sku, JSON.stringify({
      base_uom_id: detail.json.variants?.[0]?.base_uom_id,
      unit: detail.json.variants?.[0]?.unit,
    }, null, 2));
    const update = await apiRequest("PUT", withToken(`/product/products/${product.id}`, token), token, buildPayload(detail.json, unitMap[sku]));
    console.log("update", sku, update.status);
    const verify = await apiRequest("GET", withToken(`/product/products/${product.id}`, token), token);
    console.log("after", sku, JSON.stringify({
      base_uom_id: verify.json.variants?.[0]?.base_uom_id,
      unit: verify.json.variants?.[0]?.unit,
    }, null, 2));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
