import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const BASE_URL = "https://app.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";

const outputDir = path.join(process.cwd(), "artifacts", "fnb10-app-audit");

async function ensureDir() {
  await fs.mkdir(outputDir, { recursive: true });
}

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
  await Promise.all([
    page.waitForURL(/erp-dashboard|onexeos-dashboard/i, { timeout: 30000 }),
    page.getByRole("button", { name: "Log in", exact: true }).click(),
  ]);
  await page.waitForLoadState("networkidle").catch(() => {});
}

async function captureRoute(page, key, route) {
  await page.goto(`${BASE_URL}${route}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  const screenshotPath = path.join(outputDir, `${key}.png`);
  await page.screenshot({ path: screenshotPath, fullPage: true });
  const body = await page.locator("body").innerText().catch(() => "");
  return {
    key,
    route,
    url: page.url(),
    screenshotPath,
    bodySnippet: body.slice(0, 4000),
  };
}

const routes = [
  ["dashboard", "/erp-dashboard"],
  ["products", "/products?page=0&limit=20&publish=true"],
  ["categories", "/categories"],
  ["suppliers", "/suppliers"],
  ["locations", "/locations"],
  ["inventoryItems", "/inventory-items"],
  ["bom", "/manufactory/bom"],
  ["manufacturingOrders", "/manufactory/manufacturing-order"],
  ["purchaseOrders", "/purchase-orders"],
  ["floorPlans", "/fnb/floor-plans"],
  ["tables", "/fnb/tables"],
  ["shifts", "/pos/shifts"],
  ["terminals", "/pos/terminals"],
];

async function main() {
  await ensureDir();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();

  try {
    await login(page);
    const results = [];
    for (const [key, route] of routes) {
      results.push(await captureRoute(page, key, route));
    }
    await fs.writeFile(path.join(outputDir, "audit-report.json"), JSON.stringify(results, null, 2), "utf8");
    console.log(JSON.stringify({ outputDir, count: results.length }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
