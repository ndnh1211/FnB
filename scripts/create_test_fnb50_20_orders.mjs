import fs from "node:fs/promises";
import path from "node:path";
import XLSX from "xlsx";
import { chromium } from "@playwright/test";

const API = "https://platform-apis.onexeos.com";
const POS_BASE = "https://fnb-pos.onexeos.com";
const USERNAME = "FnB_test";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const OUTPUT_DIR = path.join(WORKDIR, "artifacts", "test-fnb50-20-orders");
const RESULT_PATH = path.join(OUTPUT_DIR, "order-results.json");
const SUMMARY_PATH = path.join(OUTPUT_DIR, "summary.json");
const ORDER_LIMIT = Number(process.env.ORDER_LIMIT || 0);

function normalizeText(value) {
  return String(value ?? "").trim();
}

function normalizeName(value) {
  return normalizeText(value)
    .normalize("NFC")
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function normalizeSku(value) {
  return normalizeText(value).replace(/\s+/g, "").toUpperCase();
}

async function ensureDir() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
}

async function resolveWorkbookPath() {
  const downloadDir = path.join("C:", "Users", "Admin", "Downloads");
  const names = await fs.readdir(downloadDir);
  const workbookName = names.find((name) => name.startsWith("20 ") && name.endsWith(".xlsx"));
  if (!workbookName) throw new Error("20-order workbook not found in Downloads.");
  return path.join(downloadDir, workbookName);
}

function parseWorkbook(filePath) {
  const workbook = XLSX.readFile(filePath);
  const sheetName = workbook.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], {
    header: 1,
    defval: "",
    raw: true,
    blankrows: true,
  });

  const dataRows = rows.slice(3).filter((row) => normalizeText(row[0]).startsWith("MO-") && Number(row[2] || 0) > 0);

  const grouped = new Map();
  for (const row of dataRows) {
    const orderCode = normalizeText(row[0]);
    const productName = normalizeText(row[1]);
    const qty = Number(row[2] || 0);
    const unitPrice = Number(row[3] || 0);
    const vatRate = Number(row[5] || 0);
    const vatAmount = Number(row[11] || 0);
    const lineTotal = Number(row[12] || 0);

    const existing = grouped.get(orderCode) || {
      orderCode,
      items: [],
      expectedSubtotal: 0,
      expectedVAT: 0,
      expectedTotal: 0,
    };
    existing.items.push({
      productName,
      qty,
      unitPrice,
      vatRate,
      lineTotal,
    });
    existing.expectedSubtotal += unitPrice * qty;
    existing.expectedVAT += vatAmount;
    existing.expectedTotal += lineTotal;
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

async function getOrder(token, orderId) {
  const result = await apiRequest("GET", apiUrl(`/order/orders/${orderId}`, token), token);
  if (!result.ok || !result.json) throw new Error(`Order detail failed: ${result.status} ${result.text}`);
  return result.json;
}

async function loginPos(page) {
  await page.goto(`${POS_BASE}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  const inputs = page.locator("input");
  await inputs.nth(0).fill(USERNAME);
  await inputs.nth(1).fill(PASSWORD);
  await page.getByRole("button").last().click();
  await page.waitForTimeout(4000);

  if (page.url().includes("/setup/location")) {
    await page.getByText("Default", { exact: false }).click().catch(() => {});
    await page.waitForTimeout(2500);
  }

  if (page.url().includes("/setup/shift")) {
    const reuseShift = page.locator("button").filter({ hasText: /POS|dang mo|đang mở|Da mo|Đã mở/i }).last();
    if (await reuseShift.count()) {
      await reuseShift.click({ force: true }).catch(() => {});
      await page.waitForTimeout(2500);
    } else {
      await page.locator("div").filter({ hasText: /^POS$/ }).last().click({ force: true }).catch(() => {});
      await page.waitForTimeout(500);
      await page.getByText("POS", { exact: false }).last().click({ force: true }).catch(() => {});
      await page.waitForTimeout(500);
      const openingCashInput = page.locator("input").last();
      if (await openingCashInput.count()) {
        await openingCashInput.fill("0").catch(() => {});
      }
      await page.getByRole("button", { name: /Mo ca|Mở ca/i }).click({ force: true }).catch(() => {});
      await page.waitForTimeout(5000);
    }
  }
}

async function openPosHome(page) {
  await page.goto(`${POS_BASE}/pos`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3500);
  await page.getByText("Mang đi", { exact: false }).click({ force: true }).catch(() => {});
  await page.waitForTimeout(500);
}

async function addProduct(page, item) {
  for (let count = 0; count < item.qty; count += 1) {
    const card = page.locator("button").filter({ hasText: item.productName }).first();
    if (!(await card.count())) {
      throw new Error(`Product not found on POS: ${item.productName}`);
    }
    await card.click({ force: true });
    await page.waitForTimeout(1000);

    const formattedPrice = new Intl.NumberFormat("vi-VN").format(Math.round(item.unitPrice));
    const addButton = page.locator("button").filter({ hasText: new RegExp(formattedPrice.replace(/\./g, "\\.")) }).last();
    if (!(await addButton.count())) {
      throw new Error(`Add-to-cart button not found for ${item.productName}`);
    }
    await addButton.click({ force: true });
    await page.waitForTimeout(1200);
  }
}

async function saveAndSendKitchen(page) {
  await page.getByText(/Lưu vào đơn|Luu vao don/i).last().click({ force: true });
  await page.waitForTimeout(2500);
  await page.getByRole("button", { name: /Xác nhận đơn|Xac nhan don/i }).last().click({ force: true });
  await page.waitForTimeout(1000);
  await page.getByRole("button", { name: /Xác nhận|Xac nhan/i }).last().click({ force: true });
  await page.waitForTimeout(2500);
  await page.getByRole("button", { name: /Gửi bếp|Gui bep/i }).last().click({ force: true });
  await page.waitForTimeout(1000);
  await page.getByRole("button", { name: /Xác nhận|Xac nhan/i }).last().click({ force: true });
  await page.waitForTimeout(3500);
}

async function processKitchen(page, orderNumber) {
  await page.goto(`${POS_BASE}/kds`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);

  const startBlock = page.locator("div").filter({ hasText: new RegExp(`#${orderNumber}`) }).filter({
    has: page.getByRole("button", { name: /Bắt đầu|Bat dau/i }),
  }).first();
  if (await startBlock.count()) {
    await startBlock.getByRole("button", { name: /Bắt đầu|Bat dau/i }).click({ force: true });
    await page.waitForTimeout(2500);
  }

  for (const label of [/Hoàn thành|Hoan thanh/i, /Xong/i, /Sẵn sàng|San sang/i]) {
    const finishBlock = page.locator("div").filter({ hasText: new RegExp(`#${orderNumber}`) }).filter({
      has: page.getByRole("button", { name: label }),
    }).first();
    if (await finishBlock.count()) {
      await finishBlock.getByRole("button", { name: label }).click({ force: true });
      await page.waitForTimeout(2500);
      break;
    }
  }
}

async function payOrder(page, orderId) {
  await page.goto(`${POS_BASE}/orders/${orderId}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  await page.getByRole("button", { name: /Thanh toán|Thanh toan/i }).last().click({ force: true });
  await page.waitForTimeout(2000);
  const cashButton = page.getByRole("button", { name: /Tiền mặt|Tien mat/i });
  if (await cashButton.count()) {
    await cashButton.first().click({ force: true }).catch(() => {});
    await page.waitForTimeout(300);
  }
  const exactButton = page.getByRole("button", { name: /Đúng|Dung/i });
  if (await exactButton.count()) {
    await exactButton.last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(300);
  }
  await page.getByRole("button", { name: /Hoàn tất thanh toán|Hoan tat thanh toan/i }).last().click({ force: true });
  await page.waitForTimeout(5000);
}

async function main() {
  await ensureDir();

  const workbookPath = await resolveWorkbookPath();
  const allOrderSpecs = parseWorkbook(workbookPath);
  const orderSpecs = ORDER_LIMIT > 0 ? allOrderSpecs.slice(0, ORDER_LIMIT) : allOrderSpecs;
  const token = await apiLogin();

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
      await saveAndSendKitchen(page);

      const freshOrders = await listOrders(token);
      const apiRow = freshOrders.find((item) => !beforeIds.has(item.id));
      if (!apiRow) {
        throw new Error(`Could not find newly created order for ${spec.orderCode}`);
      }

      await processKitchen(page, apiRow.number);
      await payOrder(page, apiRow.id);

      const finalOrder = await getOrder(token, apiRow.id);
      results.push({
        orderCode: spec.orderCode,
        receiptNumber: finalOrder.number,
        totalAmount: Number(finalOrder.total || 0),
        vatAmount: Number(finalOrder.tax || 0),
        paymentAmount: Number(finalOrder.total || 0),
      });
    }
  } finally {
    await browser.close();
  }

  const summary = {
    orderCount: results.length,
    totalRevenue: results.reduce((sum, row) => sum + row.totalAmount, 0),
    totalVAT: results.reduce((sum, row) => sum + row.vatAmount, 0),
    orderCodes: results.map((row) => row.orderCode),
  };

  await fs.writeFile(RESULT_PATH, JSON.stringify(results, null, 2), "utf8");
  await fs.writeFile(SUMMARY_PATH, JSON.stringify(summary, null, 2), "utf8");
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
