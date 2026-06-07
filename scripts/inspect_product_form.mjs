import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const BASE_URL = "https://app.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const outputDir = path.join(process.cwd(), "artifacts", "fnb10-product-form-inspect");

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

    const info = {
      buttons: await page.locator("button").evaluateAll((els) =>
        els.map((el) => ({
          text: el.textContent?.trim() || "",
          role: el.getAttribute("role"),
          aria: el.getAttribute("aria-label"),
          type: el.getAttribute("type"),
        })),
      ),
      inputs: await page.locator("input").evaluateAll((els) =>
        els.map((el) => ({
          name: el.getAttribute("name"),
          placeholder: el.getAttribute("placeholder"),
          type: el.getAttribute("type"),
          value: el.getAttribute("value"),
          aria: el.getAttribute("aria-label"),
        })),
      ),
      textareas: await page.locator("textarea").evaluateAll((els) =>
        els.map((el) => ({
          name: el.getAttribute("name"),
          placeholder: el.getAttribute("placeholder"),
        })),
      ),
      body: await page.locator("body").innerText(),
    };

    await page.screenshot({ path: path.join(outputDir, "form.png"), fullPage: true });
    await fs.writeFile(path.join(outputDir, "form.json"), JSON.stringify(info, null, 2), "utf8");
    console.log(JSON.stringify({ outputDir }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
