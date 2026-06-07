import { chromium } from "@playwright/test";

const POS_BASE = "https://fnb-pos.onexeos.com";
const USERNAME = "FnB_50";
const PASSWORD = "Admin@123";
const ORDER_ID = process.env.ORDER_ID || "";

async function login(page) {
  await page.goto(`${POS_BASE}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  const inputs = page.locator("input");
  await inputs.nth(0).fill(USERNAME);
  await inputs.nth(1).fill(PASSWORD);
  await page.getByRole("button").last().click();
  await page.waitForTimeout(5000);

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
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();

  try {
    await login(page);
    await page.goto(`${POS_BASE}/orders/${ORDER_ID}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(5000);
    await page.getByRole("button", { name: /Thanh toán/i }).last().click({ force: true });
    await page.waitForTimeout(3000);

    const cashButton = page.getByRole("button", { name: /Tiền mặt/i }).first();
    if (await cashButton.count()) {
      await cashButton.click({ force: true }).catch(() => {});
      await page.waitForTimeout(400);
    }

    const exactButton = page.getByRole("button", { name: /Đúng/i }).last();
    if (await exactButton.count()) {
      await exactButton.click({ force: true }).catch(() => {});
      await page.waitForTimeout(400);
    }

    const finishButton = page.getByRole("button", { name: /Hoàn tất thanh toán/i }).last();
    if (!(await finishButton.count())) throw new Error("Finish payment button not found");
    await finishButton.click({ force: true });
    await page.waitForTimeout(6000);

    console.log(await page.locator("body").innerText().catch(() => ""));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
