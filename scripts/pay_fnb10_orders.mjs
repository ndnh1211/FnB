import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const POS_BASE = "https://fnb-pos.onexeos.com";
const API = "https://platform-apis.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const OUTPUT_DIR = path.join(process.cwd(), "artifacts", "fnb10-payment-batch");

async function ensureDir() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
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

async function getOrder(token, orderId) {
  return apiRequest("GET", withToken(`/order/orders/${orderId}`, token), token);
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
    await page.getByText("Default", { exact: false }).click();
    await page.waitForTimeout(2500);
  }

  if (page.url().includes("/setup/shift")) {
    await page.locator("div").filter({ hasText: /^POS$/ }).last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(500);
    await page.getByText("POS", { exact: false }).last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: /Mở ca/i }).click({ force: true }).catch(() => {});
    await page.waitForTimeout(5000);
  }
}

async function saveArtifact(page, name) {
  await page.screenshot({ path: path.join(OUTPUT_DIR, `${name}.png`), fullPage: true }).catch(() => {});
  const body = await page.locator("body").innerText().catch(() => "");
  await fs.writeFile(path.join(OUTPUT_DIR, `${name}.txt`), body, "utf8");
}

async function payOne(page, token, order) {
  const result = {
    number: order.number,
    id: order.id,
    before_status: order.status,
    before_payment_status: order.payment_status,
  };

  await page.goto(`${POS_BASE}/orders/${order.id}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3500);
  await saveArtifact(page, `${order.number}-before-payment`);

  const payButton = page.getByRole("button", { name: /Thanh toán/i });
  if (!(await payButton.count())) {
    throw new Error("Payment button not found");
  }
  await payButton.last().click({ force: true });
  await page.waitForTimeout(2500);
  await saveArtifact(page, `${order.number}-payment-modal`);

  const cashButton = page.getByRole("button", { name: "Tiền mặt" });
  if (await cashButton.count()) {
    await cashButton.first().click({ force: true }).catch(() => {});
    await page.waitForTimeout(300);
  }

  const exactButton = page.getByRole("button", { name: /Đúng/i });
  if (await exactButton.count()) {
    await exactButton.last().click({ force: true });
    await page.waitForTimeout(500);
  }

  const completeButton = page.getByRole("button", { name: /Hoàn tất thanh toán/i });
  if (!(await completeButton.count())) {
    throw new Error("Complete payment button not found");
  }
  await completeButton.last().click({ force: true });
  await page.waitForTimeout(5000);
  await saveArtifact(page, `${order.number}-after-payment`);

  const apiOrder = await getOrder(token, order.id);
  result.after_status = apiOrder.json?.status ?? null;
  result.after_payment_status = apiOrder.json?.payment_status ?? null;
  result.total = apiOrder.json?.total ?? order.total ?? null;
  return result;
}

async function main() {
  await ensureDir();
  const token = await apiLogin();
  const orders = (await listOrders(token))
    .filter((item) => /^SOO000000(07|08|09|10|11|12|13|14|15|16)$/.test(item.number))
    .sort((a, b) => a.number.localeCompare(b.number));

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const report = { executedAt: new Date().toISOString(), paid: [], failed: [] };

  try {
    await loginPos(page);
    for (const order of orders) {
      try {
        report.paid.push(await payOne(page, token, order));
      } catch (error) {
        report.failed.push({ number: order.number, id: order.id, reason: error.message });
      }
    }
  } finally {
    await browser.close();
  }

  await fs.writeFile(path.join(OUTPUT_DIR, "payment-report.json"), JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
