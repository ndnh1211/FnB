import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const BASE_URL = "https://app.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const outputDir = path.join(process.cwd(), "artifacts", "fnb10-open-create");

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

async function dump(page, name) {
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(outputDir, `${name}.png`), fullPage: true }).catch(() => {});
  const text = await page.locator("body").innerText().catch(() => "");
  await fs.writeFile(path.join(outputDir, `${name}.txt`), text, "utf8");
}

async function main() {
  await fs.mkdir(outputDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const page = await context.newPage();
  try {
    await login(page);

    await page.goto(`${BASE_URL}/purchase-orders`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2000);
    await page.getByRole("button", { name: "Add", exact: true }).click().catch(() => {});
    await page.waitForTimeout(2000);
    await dump(page, "po-after-top-add");

    await page.goto(`${BASE_URL}/manufactory/bom`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2000);
    await page.getByText("Nothing in here", { exact: false }).click().catch(() => {});
    await page.getByRole("button", { name: "Add", exact: true }).click().catch(() => {});
    await page.waitForTimeout(2000);
    await dump(page, "bom-after-add");

    await page.goto(`${BASE_URL}/purchase-orders`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2000);
    const noDataAdd = page.locator("button").filter({ hasText: "Add" });
    const count = await noDataAdd.count();
    if (count) {
      await noDataAdd.nth(count - 1).click().catch(() => {});
      await page.waitForTimeout(2000);
    }
    await dump(page, "po-after-last-add");

    console.log(JSON.stringify({ outputDir }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
