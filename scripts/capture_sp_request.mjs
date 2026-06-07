import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const BASE_URL = "https://app.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const outputDir = path.join(process.cwd(), "artifacts", "fnb10-sp-create-capture");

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
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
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
    await page.goto(`${BASE_URL}/products?page=0&limit=20&publish=true`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2500);
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.waitForTimeout(500);
    const menuItem = page.getByRole("menuitem", { name: "Add product", exact: true });
    if (await menuItem.count()) {
      await menuItem.click();
    }
    await page.waitForTimeout(2500);

    await typeText(page, 'input[name="name"]', "Tiger bạc");
    await page.locator('button[role="combobox"]').filter({ hasText: "Select category" }).click();
    await page.waitForTimeout(1000);
    const option = page.getByRole("option", { name: "Đồ uống có cồn", exact: true });
    if (await option.count()) {
      await option.click();
    } else {
      await page.getByText("Đồ uống có cồn", { exact: true }).click();
    }
    await typeText(page, 'input[name="sku"]', "AL001");
    await page.getByText("Finished Good", { exact: true }).click();
    await page.locator('input[placeholder="Enter price"]').evaluate((el, value) => {
      el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }, "35000");
    const applyButtons = page.getByRole("button", { name: "Apply", exact: true });
    const applyCount = await applyButtons.count();
    if (applyCount >= 2) {
      await applyButtons.nth(1).click();
      await page.waitForTimeout(1000);
    }
    const addButton = page.getByRole("button", { name: "Add", exact: true });
    const addCount = await addButton.count();
    await addButton.nth(addCount - 1).click();
    await page.waitForTimeout(4000);

    await fs.writeFile(path.join(outputDir, "requests.json"), JSON.stringify(captured, null, 2), "utf8");
    await page.screenshot({ path: path.join(outputDir, "after-create.png"), fullPage: true });
    const body = await page.locator("body").innerText();
    await fs.writeFile(path.join(outputDir, "after-create.txt"), body, "utf8");
    console.log(JSON.stringify({ outputDir, count: captured.length }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
