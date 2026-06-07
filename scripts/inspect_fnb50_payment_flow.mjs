import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const POS_BASE = "https://fnb-pos.onexeos.com";
const USERNAME = "FnB_50";
const PASSWORD = "Admin@123";
const ORDER_ID = process.env.ORDER_ID || "";
const ORDER_NUMBER = process.env.ORDER_NUMBER || "";
const OUTPUT_DIR = path.join(process.cwd(), "artifacts", "fnb50-payment-inspect");

async function ensureDir() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
}

async function dump(page, name) {
  await page.screenshot({ path: path.join(OUTPUT_DIR, `${name}.png`), fullPage: true }).catch(() => {});
  const body = await page.locator("body").innerText().catch(() => "");
  await fs.writeFile(path.join(OUTPUT_DIR, `${name}.txt`), body, "utf8");
  const buttons = await page.locator("button").evaluateAll((nodes) =>
    nodes.map((node, index) => ({ index, text: (node.textContent || "").trim() })).filter((item) => item.text),
  );
  await fs.writeFile(path.join(OUTPUT_DIR, `${name}-buttons.json`), JSON.stringify(buttons, null, 2), "utf8");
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

async function completeKitchen(page) {
  if (!ORDER_NUMBER) return;
  await page.goto(`${POS_BASE}/kds`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(5000);
  await dump(page, "kds-before");

  const startBlock = page.locator("div").filter({ hasText: new RegExp(`#${ORDER_NUMBER}`) }).filter({
    has: page.getByRole("button", { name: /Bắt đầu/i }),
  }).first();
  if (await startBlock.count()) {
    await startBlock.getByRole("button", { name: /Bắt đầu/i }).click({ force: true });
    await page.waitForTimeout(2500);
  }

  const finishBlock = page.locator("div").filter({ hasText: new RegExp(`#${ORDER_NUMBER}`) }).filter({
    has: page.getByRole("button", { name: /Xong|Hoàn thành|Sẵn sàng/i }),
  }).first();
  if (await finishBlock.count()) {
    await finishBlock.getByRole("button", { name: /Xong|Hoàn thành|Sẵn sàng/i }).first().click({ force: true });
    await page.waitForTimeout(3000);
  }

  await dump(page, "kds-after");
}

async function main() {
  if (!ORDER_ID) throw new Error("ORDER_ID is required");
  await ensureDir();

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();

  try {
    await login(page);
    await completeKitchen(page);
    await page.goto(`${POS_BASE}/orders/${ORDER_ID}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(4000);
    await dump(page, "before-payment");

    const payButton = page.getByRole("button", { name: /Thanh toán/i }).last();
    if (await payButton.count()) {
      await payButton.click({ force: true });
      await page.waitForTimeout(4000);
      await dump(page, "after-open-payment");
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
