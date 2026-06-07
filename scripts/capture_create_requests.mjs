import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const BASE_URL = "https://app.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const outputDir = path.join(process.cwd(), "artifacts", "fnb10-create-capture");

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
  const captured = [];

  page.on("request", (request) => {
    if (!["POST", "PUT", "PATCH"].includes(request.method())) return;
    const url = request.url();
    if (!url.includes("platform-apis.onexeos.com")) return;
    captured.push({
      method: request.method(),
      url,
      headers: request.headers(),
      postData: request.postData(),
    });
  });

  try {
    await login(page);
    await page.goto(`${BASE_URL}/categories`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1500);
    await page.getByRole("button", { name: "Add Category", exact: true }).click();
    await page.waitForTimeout(1000);
    await typeText(page, 'input[placeholder="Enter name"]', "Nguyên liệu");
    const buttons = page.locator('button[role="combobox"]');
    await buttons.nth(1).click();
    await page.waitForTimeout(500);
    await page.locator('[role="option"]').first().click().catch(() => {});
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.waitForTimeout(3000);

    await fs.writeFile(path.join(outputDir, "requests.json"), JSON.stringify(captured, null, 2), "utf8");
    await page.screenshot({ path: path.join(outputDir, "after-category-create.png"), fullPage: true });
    console.log(JSON.stringify({ outputDir, count: captured.length }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
