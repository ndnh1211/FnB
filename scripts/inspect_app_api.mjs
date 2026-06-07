import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const BASE_URL = "https://app.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const outputDir = path.join(process.cwd(), "artifacts", "fnb10-api-inspect");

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
  await page.waitForTimeout(5000);
  await page.waitForLoadState("networkidle").catch(() => {});
  const currentUrl = page.url();
  const body = await page.locator("body").innerText().catch(() => "");
  if (!/erp-dashboard|onexeos-dashboard/i.test(currentUrl)) {
    throw new Error(`Login failed at ${currentUrl}: ${body.slice(0, 400)}`);
  }
}

async function main() {
  await fs.mkdir(outputDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();

  try {
    await login(page);
    await page.goto(`${BASE_URL}/erp-dashboard`, { waitUntil: "domcontentloaded" });
    const result = await page.evaluate(async () => {
      const paths = [
        "/product/categories",
        "/actor/suppliers",
        "/inventory/locations",
        "/product/units",
        "/product/products?page=0&limit=5",
        "/manufacturing/boms?page=0&limit=5",
        "/purchase_order/supplier-price-lists?page=0&limit=5",
        "/pos/terminals?page=0&limit=5",
        "/pos/shifts?page=0&limit=5",
      ];
      const out = [];
      for (const path of paths) {
        try {
          const res = await fetch(path, { credentials: "include" });
          const text = await res.text();
          out.push({
            path,
            status: res.status,
            ok: res.ok,
            body: text.slice(0, 5000),
          });
        } catch (error) {
          out.push({ path, error: String(error) });
        }
      }
      return out;
    });
    await fs.writeFile(path.join(outputDir, "api-sample.json"), JSON.stringify(result, null, 2), "utf8");
    console.log(JSON.stringify({ outputDir, entries: result.length }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
