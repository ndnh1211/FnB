import fs from "node:fs/promises";
import path from "node:path";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "FnB_test";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const OUTPUT_DIR = path.join(WORKDIR, "artifacts", "fnb20-cleanup");
const BEFORE_PATH = path.join(OUTPUT_DIR, "before-cleanup.json");
const AFTER_PATH = path.join(OUTPUT_DIR, "after-cleanup.json");
const REPORT_PATH = path.join(OUTPUT_DIR, "cleanup-report.json");
const BAD_ORDER_NUMBERS = ["SOO00000001", "SOO00000002"];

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

function apiUrl(pathname, token) {
  return `${API}${pathname}${pathname.includes("?") ? "&" : "?"}access_token=${token}`;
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

async function listOrders(token) {
  const result = await apiRequest("GET", apiUrl("/order/orders?page=0&limit=100&sort_created_at=desc", token), token);
  if (!result.ok || !result.json) throw new Error(`Order list failed: ${result.status} ${result.text}`);
  return result.json.items || [];
}

async function getOrder(token, orderId) {
  const result = await apiRequest("GET", apiUrl(`/order/orders/${orderId}`, token), token);
  if (!result.ok || !result.json) throw new Error(`Order detail failed: ${result.status} ${result.text}`);
  return result.json;
}

async function deleteOrder(token, orderId) {
  return apiRequest("DELETE", apiUrl(`/order/orders/${orderId}`, token), token);
}

function compactOrder(order) {
  return {
    id: order.id,
    number: order.number,
    status: order.status,
    payment_status: order.payment_status,
    sub_total: Number(order.sub_total || 0),
    tax: Number(order.tax || 0),
    total: Number(order.total || 0),
    created_at: order.created_at,
    updated_at: order.updated_at,
    invoice_id: order.invoice_id || null,
    order_line_items: (order.order_line_items || []).map((item) => ({
      sku: item.sku,
      qty: Number(item.quantity || 0),
      unit_price: Number(item.unit_price || 0),
      tax_rate: Number(item.tax_rate || 0),
      name: item.name,
    })),
  };
}

async function snapshot(token) {
  const list = await listOrders(token);
  const details = [];
  for (const item of list) {
    const detail = await getOrder(token, item.id);
    details.push(compactOrder(detail));
  }
  return {
    generated_at: new Date().toISOString(),
    total_orders: details.length,
    bad_orders: details.filter((order) => BAD_ORDER_NUMBERS.includes(order.number)),
    all_orders: details,
  };
}

async function main() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  const token = await login();
  const before = await snapshot(token);
  await fs.writeFile(BEFORE_PATH, JSON.stringify(before, null, 2), "utf8");

  const deletions = [];
  for (const order of before.bad_orders) {
    const result = await deleteOrder(token, order.id);
    deletions.push({
      order_number: order.number,
      order_id: order.id,
      status_before: order.status,
      payment_status_before: order.payment_status,
      delete_status: result.status,
      delete_ok: result.ok,
      delete_response: result.json || result.text,
    });
  }

  const after = await snapshot(token);
  await fs.writeFile(AFTER_PATH, JSON.stringify(after, null, 2), "utf8");

  const report = {
    tenant: USERNAME,
    deleted_order_numbers: deletions.map((row) => row.order_number),
    deletions,
    before_summary: {
      total_orders: before.total_orders,
      bad_order_count: before.bad_orders.length,
      revenue_total: before.all_orders.reduce((sum, order) => sum + order.total, 0),
    },
    after_summary: {
      total_orders: after.total_orders,
      bad_order_count: after.bad_orders.length,
      revenue_total: after.all_orders.reduce((sum, order) => sum + order.total, 0),
    },
  };

  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
