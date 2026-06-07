import { chromium } from "@playwright/test";

const API = "https://platform-apis.onexeos.com";
const POS_BASE = "https://fnb-pos.onexeos.com";
const USERNAME = "FnB_50";
const PASSWORD = "Admin@123";
const ORDER_ID = process.env.ORDER_ID || "";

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

async function apiLogin() {
  const result = await apiRequest("POST", `${API}/auth/login`, null, {
    username: USERNAME,
    password: PASSWORD,
  });
  if (!result.ok || !result.json?.AccessToken) {
    throw new Error(`API login failed: ${result.status} ${result.text}`);
  }
  return result.json.AccessToken;
}

async function getOrder(token, orderId) {
  const result = await apiRequest("GET", apiUrl(`/order/orders/${orderId}`, token), token);
  if (!result.ok || !result.json) throw new Error(`Order detail failed: ${result.status} ${result.text}`);
  return result.json;
}

async function getInvoiceByOrder(token, orderId) {
  const result = await apiRequest("GET", apiUrl(`/invoice/invoices?source_id=${orderId}&invoice_type=ORDER`, token), token);
  if (!result.ok || !result.json) throw new Error(`Invoice lookup failed: ${result.status} ${result.text}`);
  return (result.json.items || [])[0] || null;
}

async function listPaymentMethods(token) {
  const result = await apiRequest("GET", apiUrl("/finance/payment_methods?page=0&limit=50", token), token);
  if (!result.ok || !result.json) throw new Error(`Payment methods failed: ${result.status} ${result.text}`);
  return result.json.items || [];
}

async function listShifts(token) {
  const result = await apiRequest("GET", apiUrl("/pos/shifts?page=0&limit=20&sort_created_at=desc", token), token);
  if (!result.ok || !result.json) throw new Error(`Shifts failed: ${result.status} ${result.text}`);
  return result.json.items || [];
}

async function markInvoicePaid(token, invoiceId, paymentMethodId, shiftId, amount) {
  return apiRequest(
    "POST",
    apiUrl(`/invoice/invoices/${invoiceId}/mark-paid`, token),
    token,
    { payment_method_id: paymentMethodId, shift_id: shiftId, amount },
  );
}

async function login(page) {
  await page.goto(`${POS_BASE}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  const inputs = page.locator("input");
  await inputs.nth(0).fill(USERNAME);
  await inputs.nth(1).fill(PASSWORD);
  await page.getByRole("button").last().click();
  await page.waitForTimeout(5000);

  if (page.url().includes("/setup/location")) {
    await page.getByText("Default", { exact: false }).click().catch(() => {});
    await page.waitForTimeout(2500);
  }

  if (page.url().includes("/setup/shift")) {
    const reuseShift = page.locator("button").filter({ hasText: /FnB 50 đơn|POS/i }).last();
    if (await reuseShift.count()) {
      await reuseShift.click({ force: true }).catch(() => {});
      await page.waitForTimeout(4000);
    }
  }
}

async function processKitchenAndDispatch(page, orderNumber) {
  await page.goto(`${POS_BASE}/kds`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(5000);

  const startBlock = page.locator("div").filter({ hasText: new RegExp(`#${orderNumber}`) }).filter({
    has: page.getByRole("button", { name: /Bắt đầu/i }),
  }).first();
  if (await startBlock.count()) {
    await startBlock.getByRole("button", { name: /Bắt đầu/i }).first().click({ force: true });
    await page.waitForTimeout(2500);
  }

  const finishButtons = page.locator("div").filter({ hasText: new RegExp(`#${orderNumber}`) }).getByRole("button", {
    name: /Xong|Hoàn thành|Sẵn sàng/i,
  });
  const finishCount = await finishButtons.count();
  for (let i = 0; i < finishCount; i += 1) {
    await finishButtons.first().click({ force: true }).catch(() => {});
    await page.waitForTimeout(2500);
  }

  await page.getByText("Điều phối", { exact: true }).click({ force: true }).catch(() => {});
  await page.waitForTimeout(3000);
  const servedBlock = page.locator("div").filter({ hasText: new RegExp(`#${orderNumber}`) }).filter({
    has: page.getByRole("button", { name: /Đã phục vụ/i }),
  }).first();
  if (await servedBlock.count()) {
    await servedBlock.getByRole("button", { name: /Đã phục vụ/i }).click({ force: true });
    await page.waitForTimeout(3000);
  }
}

async function confirmAndSendKitchen(page, orderId) {
  await page.goto(`${POS_BASE}/orders/${orderId}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);

  const confirmOrderButton = page.getByRole("button", { name: /Xác nhận đơn/i }).last();
  if (await confirmOrderButton.count()) {
    await confirmOrderButton.click({ force: true }).catch(() => {});
    await page.waitForTimeout(1000);
  }

  const confirmButton = page.getByRole("button", { name: /^Xác nhận$/i }).last();
  if (await confirmButton.count()) {
    await confirmButton.click({ force: true }).catch(() => {});
    await page.waitForTimeout(2500);
  }

  const kitchenButton = page.getByRole("button", { name: /Gửi bếp/i }).last();
  if (await kitchenButton.count()) {
    await kitchenButton.click({ force: true }).catch(() => {});
    await page.waitForTimeout(1000);
  }

  const secondConfirmButton = page.getByRole("button", { name: /^Xác nhận$/i }).last();
  if (await secondConfirmButton.count()) {
    await secondConfirmButton.click({ force: true }).catch(() => {});
    await page.waitForTimeout(2500);
  }
}

async function main() {
  if (!ORDER_ID) throw new Error("ORDER_ID is required");

  const token = await apiLogin();
  const before = await getOrder(token, ORDER_ID);
  const paymentMethods = await listPaymentMethods(token);
  const cashMethod = paymentMethods.find((item) => item.account?.type === "CASH" || /cash/i.test(item.name || ""));
  if (!cashMethod?.id) throw new Error("Cash payment method not found");
  const shifts = await listShifts(token);
  const activeShift = shifts.find((item) => item.is_closed === false) || shifts[0];
  if (!activeShift?.id) throw new Error("Active shift not found");

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();

  try {
    await login(page);
    await confirmAndSendKitchen(page, ORDER_ID);
    await processKitchenAndDispatch(page, before.number);
  } finally {
    await context.close();
    await browser.close();
  }

  let invoice = null;
  for (let i = 0; i < 10; i += 1) {
    invoice = await getInvoiceByOrder(token, ORDER_ID);
    if (invoice?.id) break;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  if (!invoice?.id) throw new Error(`Invoice still missing for ${ORDER_ID}`);

  const payResult = await markInvoicePaid(token, invoice.id, cashMethod.id, activeShift.id, Number(before.total || 0));
  const after = await getOrder(token, ORDER_ID);
  console.log(JSON.stringify({
    beforeStatus: before.status,
    beforePaymentStatus: before.payment_status,
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoice_number || null,
    payResultStatus: payResult.status,
    payResultText: payResult.text,
    afterStatus: after.status,
    afterPaymentStatus: after.payment_status,
    orderNumber: after.number,
    total: after.total,
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
