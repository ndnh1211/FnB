import fs from "node:fs/promises";
import path from "node:path";
import XLSX from "xlsx";
import { chromium } from "@playwright/test";

const API = "https://platform-apis.onexeos.com";
const POS_BASE = "https://fnb-pos.onexeos.com";
const USERNAME = process.env.POS_USERNAME || "FnB_50";
const PASSWORD = process.env.POS_PASSWORD || "Admin@123";
const WORKDIR = process.cwd();
const OUTPUT_TAG = process.env.OUTPUT_TAG || USERNAME.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const WORKBOOK_REGEX = new RegExp(process.env.WORKBOOK_REGEX || "^PnL FnB \\(50");
const OUTPUT_DIR = path.join(WORKDIR, "artifacts", `${OUTPUT_TAG}-pos-order-batch`);
const RESULT_PATH = path.join(OUTPUT_DIR, "order-results.json");
const SUMMARY_PATH = path.join(OUTPUT_DIR, "summary.json");
const ORDER_LIMIT = Number(process.env.ORDER_LIMIT || 0);
const START_INDEX = Number(process.env.START_INDEX || 0);

function normalizeText(value) {
  return String(value ?? "").trim();
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isOrderLine(row) {
  const orderCode = normalizeText(row[0]);
  const productName = normalizeText(row[1]);
  const qty = Number(row[2] || 0);
  const unitPrice = Number(row[3] || 0);
  const vatRate = Number(row[5] || 0);
  return (
    /^MO-\d+$/i.test(orderCode) &&
    productName.length > 0 &&
    !/^\d+(?:\.\d+)?$/.test(productName) &&
    qty > 0 &&
    qty < 100 &&
    unitPrice > 0 &&
    (vatRate === 0.08 || vatRate === 0.1)
  );
}

async function ensureDir() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
}

async function resolveWorkbookPath() {
  const downloadDir = path.join("C:", "Users", "Admin", "Downloads");
  const names = await fs.readdir(downloadDir);
  const workbookName = names.find((name) => WORKBOOK_REGEX.test(name) && name.endsWith(".xlsx"));
  if (!workbookName) throw new Error(`Workbook not found in Downloads for pattern ${WORKBOOK_REGEX}.`);
  return path.join(downloadDir, workbookName);
}

function parseWorkbook(filePath) {
  const workbook = XLSX.readFile(filePath);
  const sheetName = workbook.SheetNames.find((name) => /Chi tiết Order/i.test(name)) || workbook.SheetNames[1];
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], {
    header: 1,
    defval: "",
    raw: true,
    blankrows: true,
  });

  const detailRows = rows.filter(isOrderLine);
  const grouped = new Map();

  for (const row of detailRows) {
    const orderCode = normalizeText(row[0]);
    const existing = grouped.get(orderCode) || {
      orderCode,
      discount: Number(row[6] || 0),
      expectedSubtotal: Number(row[7] || 0),
      expectedVAT: 0,
      expectedTotal: 0,
      items: [],
    };

    existing.items.push({
      productName: normalizeText(row[1]),
      qty: Number(row[2] || 0),
      unitPrice: Number(row[3] || 0),
      vatRate: Number(row[5] || 0),
      lineTotal: Number(row[12] || 0),
    });
    existing.expectedVAT += Number(row[11] || 0);
    existing.expectedTotal += Number(row[12] || 0);
    grouped.set(orderCode, existing);
  }

  return [...grouped.values()].sort((a, b) => a.orderCode.localeCompare(b.orderCode, undefined, { numeric: true }));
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

async function listOrders(token) {
  const result = await apiRequest("GET", apiUrl("/order/orders?page=0&limit=200&sort_created_at=desc", token), token);
  if (!result.ok || !result.json) throw new Error(`Order list failed: ${result.status} ${result.text}`);
  return result.json.items || [];
}

async function listPaymentMethods(token) {
  const result = await apiRequest("GET", apiUrl("/finance/payment_methods?page=0&limit=50", token), token);
  if (!result.ok || !result.json) throw new Error(`Payment method list failed: ${result.status} ${result.text}`);
  return result.json.items || [];
}

async function listShifts(token) {
  const result = await apiRequest("GET", apiUrl("/pos/shifts?page=0&limit=20&sort_created_at=desc", token), token);
  if (!result.ok || !result.json) throw new Error(`Shift list failed: ${result.status} ${result.text}`);
  return result.json.items || [];
}

async function getInvoiceByOrder(token, orderId) {
  const result = await apiRequest("GET", apiUrl(`/invoice/invoices?source_id=${orderId}&invoice_type=ORDER`, token), token);
  if (!result.ok || !result.json) throw new Error(`Invoice lookup failed: ${result.status} ${result.text}`);
  return (result.json.items || [])[0] || null;
}

async function markInvoicePaid(token, invoiceId, paymentMethodId, shiftId, amount) {
  return apiRequest(
    "POST",
    apiUrl(`/invoice/invoices/${invoiceId}/mark-paid`, token),
    token,
    {
      payment_method_id: paymentMethodId,
      shift_id: shiftId,
      amount,
    },
  );
}

async function getOrder(token, orderId) {
  const result = await apiRequest("GET", apiUrl(`/order/orders/${orderId}`, token), token);
  if (!result.ok || !result.json) throw new Error(`Order detail failed: ${result.status} ${result.text}`);
  return result.json;
}

async function fillInput(locator, text) {
  await locator.click({ force: true });
  await locator.press("Control+A").catch(() => {});
  await locator.press("Backspace").catch(() => {});
  await locator.fill(String(text));
}

async function loginPos(page) {
  await page.goto(`${POS_BASE}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  const inputs = page.locator("input");
  await fillInput(inputs.nth(0), USERNAME);
  await fillInput(inputs.nth(1), PASSWORD);
  await page.getByRole("button").last().click();
  await page.waitForTimeout(5000);

  if (page.url().includes("/setup/location")) {
    await page.getByText("Default", { exact: false }).click().catch(() => {});
    await page.waitForTimeout(3000);
  }

  if (page.url().includes("/setup/shift")) {
    const reuseShift = page.locator("button").filter({ hasText: /FnB|POS/i }).last();
    if (await reuseShift.count()) {
      await reuseShift.click({ force: true }).catch(() => {});
      await page.waitForTimeout(4000);
    }
  }
}

async function openPosHome(page) {
  await page.goto(`${POS_BASE}/pos`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3500);
  await page.getByRole("button", { name: /Mang đi/i }).click({ force: true }).catch(() => {});
  await page.waitForTimeout(500);
}

async function addProduct(page, item) {
  for (let count = 0; count < item.qty; count += 1) {
    const card = page.locator("button").filter({ hasText: new RegExp(escapeRegex(item.productName), "i") }).first();
    if (!(await card.count())) {
      throw new Error(`Product not found on POS: ${item.productName}`);
    }
    await card.click({ force: true });
    await page.waitForTimeout(1000);

    const formattedPrice = new Intl.NumberFormat("vi-VN").format(Math.round(item.unitPrice));
    const addButton = page.locator("button").filter({ hasText: new RegExp(escapeRegex(formattedPrice)) }).last();
    if (!(await addButton.count())) {
      throw new Error(`Add-to-cart button not found for ${item.productName}`);
    }
    await addButton.click({ force: true });
    await page.waitForTimeout(1000);
  }
}

async function applyBillDiscount(page, discount) {
  if (!discount) return;
  await page.getByRole("button", { name: /Thêm giảm đơn hàng/i }).click({ force: true });
  await page.waitForTimeout(800);
  const inputs = page.locator("input");
  const count = await inputs.count();
  if (!count) throw new Error("Discount modal input not found");
  await fillInput(inputs.nth(count - 1), String(discount));
  await page.waitForTimeout(400);
  await page.getByRole("button", { name: /^Lưu$/i }).last().click({ force: true });
  await page.waitForTimeout(1200);
}

async function readCartSummary(page) {
  const body = await page.locator("body").innerText().catch(() => "");
  return body;
}

async function saveOrder(page) {
  await page.getByRole("button", { name: /Lưu vào đơn/i }).click({ force: true });
  await page.waitForTimeout(2500);
}

async function confirmOrder(page) {
  const confirmOrderButton = page.getByRole("button", { name: /Xác nhận đơn/i }).last();
  if (await confirmOrderButton.count()) {
    await confirmOrderButton.click({ force: true });
    await page.waitForTimeout(1000);
  }
  const confirmButton = page.getByRole("button", { name: /^Xác nhận$/i }).last();
  if (await confirmButton.count()) {
    await confirmButton.click({ force: true });
    await page.waitForTimeout(2500);
  }
}

async function sendKitchenIfShown(page) {
  const kitchenButton = page.getByRole("button", { name: /Gửi bếp/i }).last();
  if (await kitchenButton.count()) {
    await kitchenButton.click({ force: true });
    await page.waitForTimeout(1000);
    const confirmButton = page.getByRole("button", { name: /^Xác nhận$/i }).last();
    if (await confirmButton.count()) {
      await confirmButton.click({ force: true });
      await page.waitForTimeout(2500);
    }
  }
}

async function openOrderDetailAndSendKitchen(page, orderId) {
  await page.goto(`${POS_BASE}/orders/${orderId}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  await confirmOrder(page);
  await page.waitForTimeout(1500);
  await sendKitchenIfShown(page);
  await page.waitForTimeout(1500);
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

  const finishBlock = page.locator("div").filter({ hasText: new RegExp(`#${orderNumber}`) }).filter({
    has: page.getByRole("button", { name: /Xong|Hoàn thành|Sẵn sàng/i }),
  }).first();
  if (await finishBlock.count()) {
    await finishBlock.getByRole("button", { name: /Xong|Hoàn thành|Sẵn sàng/i }).first().click({ force: true });
    await page.waitForTimeout(3000);
  }

  const secondFinishBlock = page.locator("div").filter({ hasText: new RegExp(`#${orderNumber}`) }).filter({
    has: page.getByRole("button", { name: /Xong|Hoàn thành|Sẵn sàng/i }),
  }).first();
  if (await secondFinishBlock.count()) {
    await secondFinishBlock.getByRole("button", { name: /Xong|Hoàn thành|Sẵn sàng/i }).first().click({ force: true });
    await page.waitForTimeout(3000);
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

async function payOrder(page) {
  await page.waitForTimeout(1500);
  const payButton = page.getByRole("button", { name: /Thanh toán/i }).last();
  if (!(await payButton.count())) {
    throw new Error("Payment button not found");
  }
  await payButton.click({ force: true });
  await page.waitForTimeout(2000);

  const cashButton = page.getByRole("button", { name: /Tiền mặt/i }).first();
  if (await cashButton.count()) {
    await cashButton.click({ force: true }).catch(() => {});
    await page.waitForTimeout(400);
  }

  const exactButton = page.getByRole("button", { name: /Đúng/i }).last();
  if (await exactButton.count()) {
    await exactButton.click({ force: true }).catch(() => {});
    await page.waitForTimeout(400);
  }

  const finishButton = page.getByRole("button", { name: /Hoàn tất thanh toán/i }).last();
  if (!(await finishButton.count())) {
    throw new Error("Finish payment button not found");
  }
  await finishButton.click({ force: true });
  await page.waitForTimeout(5000);
}

async function screenshot(page, name) {
  await page.screenshot({ path: path.join(OUTPUT_DIR, `${name}.png`), fullPage: true }).catch(() => {});
}

async function payOrderViaApi(token, orderId, paymentMethodId, shiftId) {
  const before = await getOrder(token, orderId);
  let invoice = null;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    invoice = await getInvoiceByOrder(token, orderId);
    if (invoice?.id) break;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  if (!invoice?.id) {
    throw new Error(`Invoice not found for order ${orderId}`);
  }
  const payResult = await markInvoicePaid(token, invoice.id, paymentMethodId, shiftId, Number(before.total || 0));
  let after = await getOrder(token, orderId);
  for (let attempt = 0; attempt < 10 && after.payment_status !== "PAID"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    after = await getOrder(token, orderId);
  }
  if (after.payment_status !== "PAID") {
    throw new Error(`API payment failed: ${payResult.status} ${payResult.text}`);
  }
  return {
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoice_number || null,
    paymentStatus: after.payment_status,
    paymentResultStatus: payResult.status,
    paymentResultOk: payResult.ok,
  };
}

async function main() {
  await ensureDir();

  const workbookPath = await resolveWorkbookPath();
  const allOrderSpecs = parseWorkbook(workbookPath);
  const slicedSpecs = START_INDEX > 0 ? allOrderSpecs.slice(START_INDEX) : allOrderSpecs;
  const orderSpecs = ORDER_LIMIT > 0 ? slicedSpecs.slice(0, ORDER_LIMIT) : slicedSpecs;
  const token = await apiLogin();
  const paymentMethods = await listPaymentMethods(token);
  const cashMethod = paymentMethods.find((item) => item.account?.type === "CASH" || /cash/i.test(item.name || ""));
  if (!cashMethod?.id) throw new Error("Cash payment method not found");
  const shifts = await listShifts(token);
  const activeShift = shifts.find((item) => item.is_closed === false) || shifts[0];
  if (!activeShift?.id) throw new Error("Active shift not found");

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const results = [];

  try {
    await loginPos(page);

    for (const spec of orderSpecs) {
      const beforeOrders = await listOrders(token);
      const beforeIds = new Set(beforeOrders.map((item) => item.id));

      await openPosHome(page);
      for (const item of spec.items) {
        await addProduct(page, item);
      }

      await applyBillDiscount(page, spec.discount);
      const cartBody = await readCartSummary(page);
      await screenshot(page, `${spec.orderCode}-cart`);

      await saveOrder(page);
      await confirmOrder(page);
      await sendKitchenIfShown(page);

      const afterOrders = await listOrders(token);
      const created = afterOrders.find((item) => !beforeIds.has(item.id));
      if (!created) {
        throw new Error(`Could not locate created order for ${spec.orderCode}`);
      }

      await openOrderDetailAndSendKitchen(page, created.id);
      await processKitchenAndDispatch(page, created.number);
      const payment = await payOrderViaApi(token, created.id, cashMethod.id, activeShift.id);
      const detail = await getOrder(token, created.id);
      await page.goto(`${POS_BASE}/orders/${created.id}`, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(2500);
      await screenshot(page, `${spec.orderCode}-paid`);

      results.push({
        sourceOrderCode: spec.orderCode,
        orderId: created.id,
        orderCode: created.number,
        receiptNumber: payment.invoiceNumber || detail?.receipt_number || detail?.receipt?.number || null,
        status: created.status,
        paymentStatus: detail?.payment_status || payment.paymentStatus,
        expectedSubtotal: spec.expectedSubtotal,
        expectedVAT: spec.expectedVAT,
        expectedTotal: spec.expectedTotal,
        actualSubtotal: detail?.sub_total ?? created.subtotal ?? detail?.subtotal ?? null,
        actualVAT: detail?.tax ?? created.tax ?? null,
        actualTotal: detail?.total ?? created.total ?? null,
        discount: spec.discount,
        items: spec.items,
        cartBody,
      });
    }
  } finally {
    await context.close();
    await browser.close();
  }

  const summary = {
    workbook: workbookPath,
    totalOrdersRequested: orderSpecs.length,
    totalOrdersCreated: results.length,
    totalRevenue: results.reduce((sum, item) => sum + Number(item.actualTotal || 0), 0),
    totalVAT: results.reduce((sum, item) => sum + Number(item.actualVAT || 0), 0),
    orderCodes: results.map((item) => item.orderCode),
  };

  await fs.writeFile(RESULT_PATH, JSON.stringify(results, null, 2), "utf8");
  await fs.writeFile(SUMMARY_PATH, JSON.stringify(summary, null, 2), "utf8");
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
