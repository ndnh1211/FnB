import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const POS_BASE = "https://fnb-pos.onexeos.com";
const USERNAME = "FnB_50";
const PASSWORD = "Admin@123";
const ORDER_ID = process.env.ORDER_ID || "";
const OUTPUT_DIR = path.join(process.cwd(), "artifacts", "fnb50-payment-capture");

async function ensureDir() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
}

async function login(page) {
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
    const reuseShift = page.locator("button").filter({ hasText: /FnB 50 đơn|POS/i }).last();
    if (await reuseShift.count()) {
      await reuseShift.click({ force: true }).catch(() => {});
      await page.waitForTimeout(4000);
    }
  }
}

async function main() {
  if (!ORDER_ID) throw new Error("ORDER_ID is required");
  await ensureDir();

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const seen = [];

  page.on("request", async (request) => {
    const type = request.resourceType();
    if (!["xhr", "fetch", "document"].includes(type)) return;
    let postData = null;
    try {
      postData = request.postData();
    } catch {}
    seen.push({
      kind: "request",
      type,
      method: request.method(),
      url: request.url(),
      postData,
    });
  });

  page.on("response", async (response) => {
    const request = response.request();
    const type = request.resourceType();
    if (!["xhr", "fetch", "document"].includes(type)) return;
    let bodySnippet = "";
    try {
      bodySnippet = (await response.text()).slice(0, 4000);
    } catch {}
    seen.push({
      kind: "response",
      type,
      method: request.method(),
      url: response.url(),
      status: response.status(),
      bodySnippet,
    });
  });

  try {
    await login(page);
    await page.goto(`${POS_BASE}/orders/${ORDER_ID}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(5000);
    const payButton = page.getByRole("button", { name: /Thanh toán/i }).last();
    if (await payButton.count()) {
      await payButton.click({ force: true }).catch(() => {});
      await page.waitForTimeout(3000);
    }
    const transferButton = page.getByRole("button", { name: /Thẻ|Chuyển khoản/i }).first();
    if (await transferButton.count()) {
      await transferButton.click({ force: true }).catch(() => {});
      await page.waitForTimeout(1000);
    }
    const exactButton = page.getByRole("button", { name: /Đúng/i }).last();
    if (await exactButton.count()) {
      await exactButton.click({ force: true }).catch(() => {});
      await page.waitForTimeout(1000);
    }
    const finishButton = page.getByRole("button", { name: /Hoàn tất thanh toán/i }).last();
    if (await finishButton.count()) {
      await finishButton.click({ force: true }).catch(() => {});
      await page.waitForTimeout(8000);
    }
    await page.screenshot({ path: path.join(OUTPUT_DIR, "after-click.png"), fullPage: true }).catch(() => {});
    await fs.writeFile(path.join(OUTPUT_DIR, "network.json"), JSON.stringify(seen, null, 2), "utf8");
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
