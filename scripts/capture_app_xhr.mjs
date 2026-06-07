import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const BASE_URL = "https://app.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const outputDir = path.join(process.cwd(), "artifacts", "fnb10-xhr");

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

async function main() {
  await fs.mkdir(outputDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();

  const seen = [];
  page.on("response", async (response) => {
    const request = response.request();
    const type = request.resourceType();
    if (!["xhr", "fetch"].includes(type)) return;
    seen.push({
      url: response.url(),
      status: response.status(),
      method: request.method(),
      type,
    });
  });

  try {
    await login(page);
    const routes = [
      "/products?page=0&limit=20&publish=true",
      "/suppliers",
      "/categories",
      "/manufactory/bom",
      "/purchase-orders",
      "/pos/terminals",
      "/pos/shifts",
    ];
    for (const route of routes) {
      await page.goto(`${BASE_URL}${route}`, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(4000);
    }
    const unique = [];
    const keys = new Set();
    for (const item of seen) {
      const key = `${item.method} ${item.url}`;
      if (keys.has(key)) continue;
      keys.add(key);
      unique.push(item);
    }
    await fs.writeFile(path.join(outputDir, "xhr.json"), JSON.stringify(unique, null, 2), "utf8");
    console.log(JSON.stringify({ outputDir, count: unique.length }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
