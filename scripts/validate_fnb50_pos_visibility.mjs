import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const POS_BASE = "https://fnb-pos.onexeos.com";
const USERNAME = "Test_FnB_50";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const OUTPUT_DIR = path.join(WORKDIR, "artifacts", "fnb50-pos-validation");
const REPORT_PATH = path.join(OUTPUT_DIR, "pos-validation.json");
const REQUIRED_PRODUCTS = [
  { sku: "SP01001", name: "Má heo nướng Nam Chim Cheo" },
  { sku: "SP02001", name: "Chả giò Hải sản - Sầu riêng" },
  { sku: "SP02003", name: "Chả Cá Chiên" },
  { sku: "SP08004", name: "Hủ Tiếu Hải Sản (Pad Thái Hải Sản)" },
  { sku: "SP09006", name: "Cơm Chiên Mắm Ruốc" },
  { sku: "SP11001", name: "Lẩu Tomyum Hải Sản" },
];

async function ensureDir() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
}

async function fillInput(locator, text) {
  await locator.click();
  await locator.press("Control+A");
  await locator.press("Backspace");
  await locator.type(text);
}

async function posLogin(page) {
  await page.goto(`${POS_BASE}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  const inputs = page.locator("input");
  await fillInput(inputs.nth(0), USERNAME);
  await fillInput(inputs.nth(1), PASSWORD);
  await page.getByRole("button").last().click();
  await page.waitForTimeout(5000);
}

async function openShift(page) {
  await posLogin(page);
  if (page.url().includes("/setup/location")) {
    await page.getByText("Default", { exact: false }).click();
    await page.waitForTimeout(3000);
  }
  if (page.url().includes("/setup/shift")) {
    await page.locator("button").nth(1).click({ force: true }).catch(() => {});
    await page.waitForTimeout(1000);
    await page.getByText("POS", { exact: false }).last().click().catch(() => {});
    await page.waitForTimeout(1000);
    await page.locator("button").filter({ hasText: "0" }).first().click({ force: true }).catch(() => {});
    await page.waitForTimeout(1000);
    await page.locator("button").last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(5000);
  }
  if (page.url().includes("/tables")) {
    await page.getByText("B01", { exact: false }).first().click().catch(() => {});
    await page.waitForTimeout(4000);
  }
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function main() {
  await ensureDir();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();

  const report = {
    generatedAt: new Date().toISOString(),
    finalUrl: "",
    visibleProducts: [],
    missingProducts: [],
  };

  try {
    await openShift(page);
    const body = await page.locator("body").innerText().catch(() => "");
    report.finalUrl = page.url();

    for (const item of REQUIRED_PRODUCTS) {
      const skuVisible = new RegExp(escapeRegex(item.sku), "i").test(body);
      const nameVisible = new RegExp(escapeRegex(item.name), "i").test(body);
      const result = {
        sku: item.sku,
        name: item.name,
        foundBySku: skuVisible,
        foundByName: nameVisible,
        visible: skuVisible || nameVisible,
      };
      if (result.visible) report.visibleProducts.push(result);
      else report.missingProducts.push(result);
    }

    await page.screenshot({ path: path.join(OUTPUT_DIR, "pos-runtime.png"), fullPage: true });
    await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await context.close();
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
