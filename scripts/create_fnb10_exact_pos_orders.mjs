import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const API = "https://platform-apis.onexeos.com";
const POS_BASE = "https://fnb-pos.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const REPORT_DIR = path.join(process.cwd(), "artifacts", "fnb10-pos-order-batch");
const REPORT_PATH = path.join(REPORT_DIR, "batch-report.json");

const ORDER_SPECS = [
  {
    source_code: "MO-011",
    discount: 10000,
    expected_total: 195252,
    items: [
      { name: "CÆ¡m ChiÃªn Máº¯m Ruá»‘c", quantity: 1 },
      { name: "Strongbow", quantity: 1 },
    ],
  },
  {
    source_code: "MO-012",
    discount: 0,
    expected_total: 442200,
    items: [
      { name: "Há»§ Tiáº¿u Háº£i Sáº£n (Pad ThÃ¡i Háº£i Sáº£n)", quantity: 2 },
      { name: "Tiger báº¡c", quantity: 2 },
    ],
  },
  {
    source_code: "MO-013",
    discount: 20000,
    expected_total: 493974,
    items: [
      { name: "Láº©u Tomyum Háº£i Sáº£n - Product", quantity: 1 },
      { name: "Heineken", quantity: 2 },
      { name: "Cháº£ CÃ¡ ChiÃªn", quantity: 1 },
    ],
  },
  {
    source_code: "MO-014",
    discount: 5000,
    expected_total: 313987,
    items: [
      { name: "MÃ¡ heo nÆ°á»›ng Nam Chim Cheo", quantity: 1 },
      { name: "Soju Jinro", quantity: 1 },
    ],
  },
  {
    source_code: "MO-015",
    discount: 15000,
    expected_total: 455860,
    items: [
      { name: "Cháº£ giÃ² Háº£i sáº£n - Sáº§u riÃªng", quantity: 2 },
      { name: "Tiger báº¡c", quantity: 3 },
    ],
  },
  {
    source_code: "MO-016",
    discount: 0,
    expected_total: 199500,
    items: [
      { name: "CÆ¡m ChiÃªn Máº¯m Ruá»‘c", quantity: 1 },
      { name: "Heineken", quantity: 1 },
    ],
  },
  {
    source_code: "MO-017",
    discount: 30000,
    expected_total: 481206,
    items: [
      { name: "Há»§ Tiáº¿u Háº£i Sáº£n (Pad ThÃ¡i Háº£i Sáº£n)", quantity: 1 },
      { name: "Strongbow", quantity: 2 },
      { name: "Láº©u Tomyum Háº£i Sáº£n - Product", quantity: 1 },
    ],
  },
  {
    source_code: "MO-018",
    discount: 25000,
    expected_total: 574299,
    items: [
      { name: "MÃ¡ heo nÆ°á»›ng Nam Chim Cheo", quantity: 2 },
      { name: "Tiger báº¡c", quantity: 4 },
    ],
  },
  {
    source_code: "MO-019",
    discount: 0,
    expected_total: 402320,
    items: [
      { name: "Cháº£ CÃ¡ ChiÃªn", quantity: 1 },
      { name: "Soju Jinro", quantity: 2 },
    ],
  },
  {
    source_code: "MO-020",
    discount: 10000,
    expected_total: 409877,
    items: [
      { name: "Cháº£ giÃ² Háº£i sáº£n - Sáº§u riÃªng", quantity: 1 },
      { name: "Heineken", quantity: 1 },
      { name: "CÆ¡m ChiÃªn Máº¯m Ruá»‘c", quantity: 1 },
      { name: "Strongbow", quantity: 1 },
    ],
  },
];

async function ensureDir() {
  await fs.mkdir(REPORT_DIR, { recursive: true });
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
  return { ok: response.ok, status: response.status, json, text };
}

async function apiLogin() {
  const result = await apiRequest("POST", `${API}/auth/login`, null, {
    username: USERNAME,
    password: PASSWORD,
  });
  if (!result.ok) throw new Error(`API login failed: ${result.status} ${result.text}`);
  return result.json.AccessToken;
}

function withToken(pathname, token) {
  return `${API}${pathname}${pathname.includes("?") ? "&" : "?"}access_token=${token}`;
}

async function listOrders(token) {
  const result = await apiRequest(
    "GET",
    withToken("/order/orders?page=0&limit=100&sort_updated_at=desc", token),
    token,
  );
  if (!result.ok) throw new Error(`List orders failed: ${result.status} ${result.text}`);
  return result.json.items || [];
}

async function cancelOrder(token, orderId) {
  return apiRequest("POST", withToken(`/order/orders/${orderId}/cancel`, token), token, {});
}

async function getOrder(token, orderId) {
  return apiRequest("GET", withToken(`/order/orders/${orderId}`, token), token);
}

async function openPos(page) {
  await page.goto(`${POS_BASE}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  const inputs = page.locator("input");
  await inputs.nth(0).fill(USERNAME);
  await inputs.nth(1).fill(PASSWORD);
  await page.getByRole("button").last().click();
  await page.waitForTimeout(4000);

  if (page.url().includes("/setup/location")) {
    await page.getByText("Default", { exact: false }).click();
    await page.waitForTimeout(2500);
  }

  if (page.url().includes("/setup/shift")) {
    await page.locator("div").filter({ hasText: /^POS$/ }).last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(500);
    await page.getByText("POS", { exact: false }).last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: /Má»Ÿ ca/i }).click({ force: true }).catch(() => {});
    await page.waitForTimeout(5000);
  }

  await page.goto(`${POS_BASE}/pos`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
}

async function screenshot(page, name) {
  await page.screenshot({ path: path.join(REPORT_DIR, `${name}.png`), fullPage: true }).catch(() => {});
}

async function clickProductCard(page, productName) {
  await page.locator('input[placeholder*="TÃ¬m"]').fill("");
  await page.waitForTimeout(300);
  const card = page.locator(`text=${productName}`).first();
  await card.click({ force: true });
  await page.waitForTimeout(1000);
}

async function addProductUnits(page, productName, quantity) {
  for (let index = 0; index < quantity; index += 1) {
    await clickProductCard(page, productName);
    await page.getByText(/ThÃªm vÃ o Ä‘Æ¡n/i).last().click({ force: true });
    await page.waitForTimeout(1000);
  }
}

async function applyDiscount(page, discount) {
  if (!discount) return;
  await page.getByText(/ThÃªm giáº£m Ä‘Æ¡n hÃ ng/i).click({ force: true });
  await page.waitForTimeout(500);
  await page.getByText(/^đ$/i).click({ force: true }).catch(() => {});
  await page.waitForTimeout(200);
  const inputs = page.locator("input");
  const count = await inputs.count();
  const discountInput = inputs.nth(count - 1);
  await discountInput.click({ force: true });
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Backspace");
  await page.keyboard.type(String(discount));
  await page.waitForTimeout(300);
  await page.getByText(/^LÆ°u$/).last().click({ force: true });
  await page.waitForTimeout(1000);
}

async function saveOrder(page) {
  await page.getByText(/LÆ°u vÃ o Ä‘Æ¡n/i).last().click({ force: true });
  await page.waitForTimeout(2500);
}

async function confirmAndSendKitchen(page) {
  await page.getByText(/XÃ¡c nháº­n Ä‘Æ¡n/i).last().click({ force: true });
  await page.waitForTimeout(1000);
  await page.getByText(/^XÃ¡c nháº­n$/).last().click({ force: true });
  await page.waitForTimeout(2000);
  await page.getByText(/Gá»­i báº¿p/i).last().click({ force: true });
  await page.waitForTimeout(1000);
  await page.getByText(/^XÃ¡c nháº­n$/).last().click({ force: true });
  await page.waitForTimeout(2500);
}

async function main() {
  await ensureDir();
  const token = await apiLogin();
  const report = {
    executedAt: new Date().toISOString(),
    canceled_test_orders: [],
    created_orders: [],
    failed: [],
  };

  const existingOrders = await listOrders(token);
  for (const order of existingOrders.filter((item) => item.order_type === "POS" && item.payment_status === "UNPAID")) {
    const canceled = await cancelOrder(token, order.id);
    report.canceled_test_orders.push({
      number: order.number,
      status: canceled.status,
      ok: canceled.ok,
      message: canceled.ok ? canceled.json?.message || "Canceled" : canceled.text,
    });
  }

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();

  try {
    await openPos(page);
    await screenshot(page, "pos-start");

    for (const spec of ORDER_SPECS) {
      try {
        const beforeOrders = await listOrders(token);
        const beforeIds = new Set(beforeOrders.map((item) => item.id));

        await page.goto(`${POS_BASE}/pos`, { waitUntil: "domcontentloaded" });
        await page.waitForTimeout(2500);
        await page.getByText("Mang Ä‘i", { exact: false }).click({ force: true }).catch(() => {});
        await page.waitForTimeout(500);

        for (const item of spec.items) {
          await addProductUnits(page, item.name, item.quantity);
        }

        await applyDiscount(page, spec.discount);
        await screenshot(page, `${spec.source_code}-cart`);
        await saveOrder(page);
        await confirmAndSendKitchen(page);
        await screenshot(page, `${spec.source_code}-detail`);

        const freshOrders = await listOrders(token);
        const apiRow = freshOrders.find((item) => !beforeIds.has(item.id));
        if (!apiRow) throw new Error("Could not locate newly created order from API");
        const detail = await getOrder(token, apiRow.id);

        report.created_orders.push({
          source_code: spec.source_code,
          system_order_number: apiRow.number,
          expected_total: spec.expected_total,
          status: apiRow?.status || null,
          payment_status: apiRow?.payment_status || null,
          actual_total: apiRow?.total || detail?.json?.total || null,
          discount: spec.discount,
          items: spec.items,
        });
      } catch (error) {
        report.failed.push({ source_code: spec.source_code, reason: error.message });
      }
    }
  } finally {
    await browser.close();
  }

  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
