import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const POS_BASE = "https://fnb-pos.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const OUTPUT_DIR = path.join(process.cwd(), "artifacts", "fnb10-pos-ui-inspect");

async function ensureDir() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
}

async function screenshot(page, name) {
  await page.screenshot({ path: path.join(OUTPUT_DIR, `${name}.png`), fullPage: true }).catch(() => {});
  const body = await page.locator("body").innerText().catch(() => "");
  await fs.writeFile(path.join(OUTPUT_DIR, `${name}.txt`), body, "utf8");
}

async function loginAndOpenPos(page) {
  await page.goto(`${POS_BASE}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  const inputs = page.locator("input");
  await inputs.nth(0).fill(USERNAME);
  await inputs.nth(1).fill(PASSWORD);
  await page.getByRole("button").last().click();
  await page.waitForTimeout(4000);

  if (page.url().includes("/setup/location")) {
    await page.getByText("Default", { exact: false }).click();
    await page.waitForTimeout(2500);
  }

  if (page.url().includes("/setup/shift")) {
    await page.locator("div").filter({ hasText: /^POS$/ }).last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(500);
    await page.getByText("POS", { exact: false }).last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: /Mở ca/i }).click({ force: true }).catch(() => {});
    await page.waitForTimeout(5000);
  }

  if (!page.url().includes("/pos")) {
    await page.goto(`${POS_BASE}/pos`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(4000);
  }
}

async function main() {
  await ensureDir();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();

  try {
    await loginAndOpenPos(page);
    await screenshot(page, "pos-home");

    await page.getByText("Mang đi", { exact: false }).click({ force: true }).catch(() => {});
    await page.waitForTimeout(1000);
    await screenshot(page, "pos-mang-di");

    const card = page.locator("text=Má heo nướng Nam Chim Cheo").first();
    await card.click({ force: true }).catch(async () => {
      await card.locator("..").click({ force: true }).catch(() => {});
    });
    await page.waitForTimeout(2000);
    await screenshot(page, "after-add-sp01001");

    await page.getByText(/Thêm vào đơn/i).last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(2500);
    await screenshot(page, "after-confirm-add");

    await page.getByText(/Thêm giảm đơn hàng/i).click({ force: true }).catch(() => {});
    await page.waitForTimeout(1500);
    await screenshot(page, "after-open-discount");

    await page.getByText(/Lưu vào đơn/i).last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(2500);
    await screenshot(page, "after-save-order");

    await page.getByText(/Xác nhận đơn/i).last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(3000);
    await screenshot(page, "after-confirm-order");

    await page.getByText(/^Xác nhận$/).last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(4000);
    await screenshot(page, "after-final-confirm");

    await page.getByText(/Gửi bếp/i).last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(4000);
    await screenshot(page, "after-send-kitchen");

    await page.getByText(/^Xác nhận$/).last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(5000);
    await screenshot(page, "after-final-send-kitchen");

    await page.getByText(/Thanh toán/i).last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(4000);
    await screenshot(page, "after-open-payment");

    const buttons = await page.locator("button").evaluateAll((nodes) =>
      nodes.map((node) => (node.textContent || "").trim()).filter(Boolean),
    );
    await fs.writeFile(path.join(OUTPUT_DIR, "buttons.json"), JSON.stringify(buttons, null, 2), "utf8");

    const inputs = await page.locator("input").evaluateAll((nodes) =>
      nodes.map((node) => ({
        placeholder: node.getAttribute("placeholder"),
        value: node.value,
        type: node.getAttribute("type"),
      })),
    );
    await fs.writeFile(path.join(OUTPUT_DIR, "inputs.json"), JSON.stringify(inputs, null, 2), "utf8");
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
