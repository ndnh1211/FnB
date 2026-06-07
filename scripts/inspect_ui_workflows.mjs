import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const BASE_URL = "https://app.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const outputDir = path.join(process.cwd(), "artifacts", "fnb10-ui-inspect");

async function typeText(page, selector, text) {
  await page.locator(selector).click();
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Backspace");
  await page.keyboard.type(text);
}

async function login(page) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
  await typeText(page, 'input[name="username"]', USERNAME);
  await typeText(page, 'input[name="password"]', PASSWORD);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await page.waitForURL(/erp-dashboard|onexeos-dashboard/i, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(3000);
}

async function snapshot(page, name) {
  await page.waitForTimeout(1500);
  const text = await page.locator("body").innerText().catch(() => "");
  await page.screenshot({ path: path.join(outputDir, `${name}.png`), fullPage: true }).catch(() => {});
  await fs.writeFile(path.join(outputDir, `${name}.txt`), text, "utf8");
}

async function openProductMenu(page) {
  await page.goto(`${BASE_URL}/products?page=0&limit=20&publish=true`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2000);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.waitForTimeout(500);
  const menuItem = page.getByRole("menuitem", { name: "Add product", exact: true });
  if (await menuItem.count()) {
    await menuItem.click();
    await page.waitForTimeout(2000);
  }
}

async function main() {
  await fs.mkdir(outputDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const page = await context.newPage();

  try {
    await login(page);

    await page.goto(`${BASE_URL}/suppliers`, { waitUntil: "domcontentloaded" });
    await snapshot(page, "suppliers-list");
    const supplierRow = page.getByText("Default F&B Supplier", { exact: false });
    if (await supplierRow.count()) {
      await supplierRow.first().click().catch(() => {});
      await page.waitForTimeout(2000);
      await snapshot(page, "supplier-detail");
    }

    await page.goto(`${BASE_URL}/purchase-orders`, { waitUntil: "domcontentloaded" });
    await snapshot(page, "purchase-orders-list");
    await page.getByRole("button", { name: "Add", exact: true }).click().catch(() => {});
    await page.waitForTimeout(2000);
    await snapshot(page, "purchase-orders-create");

    await page.goto(`${BASE_URL}/manufactory/bom`, { waitUntil: "domcontentloaded" });
    await snapshot(page, "bom-list");
    await page.getByRole("button", { name: "Add", exact: true }).click().catch(() => {});
    await page.waitForTimeout(2000);
    await snapshot(page, "bom-create");

    await page.goto(`${BASE_URL}/manufactory/manufacturing-order`, { waitUntil: "domcontentloaded" });
    await snapshot(page, "manufacturing-list");
    await page.getByRole("button", { name: "Add", exact: true }).click().catch(() => {});
    await page.waitForTimeout(2000);
    await snapshot(page, "manufacturing-create");

    await page.goto(`${BASE_URL}/inventory-items`, { waitUntil: "domcontentloaded" });
    await snapshot(page, "inventory-items");

    await page.goto(`${BASE_URL}/stock-adjustments`, { waitUntil: "domcontentloaded" });
    await snapshot(page, "stock-adjustments-list");
    await page.getByText("Add Stock Adjustment", { exact: false }).click().catch(() => {});
    await page.waitForTimeout(2000);
    await snapshot(page, "stock-adjustments-create");

    await page.goto(`${BASE_URL}/pos/shifts`, { waitUntil: "domcontentloaded" });
    await snapshot(page, "shifts-list");

    await openProductMenu(page);
    await snapshot(page, "product-create");

    console.log(JSON.stringify({ outputDir }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
