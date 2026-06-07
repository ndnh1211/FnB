import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const POS_BASE = "https://fnb-pos.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const OUTPUT_DIR = path.join(process.cwd(), "artifacts", "fnb10-kds-transition");

async function ensureDir() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
}

async function dump(page, name) {
  await page.screenshot({ path: path.join(OUTPUT_DIR, `${name}.png`), fullPage: true }).catch(() => {});
  const body = await page.locator("body").innerText().catch(() => "");
  await fs.writeFile(path.join(OUTPUT_DIR, `${name}.txt`), body, "utf8");
  const buttons = await page.locator("button").evaluateAll((nodes) =>
    nodes.map((node) => (node.textContent || "").trim()).filter(Boolean),
  );
  await fs.writeFile(path.join(OUTPUT_DIR, `${name}-buttons.json`), JSON.stringify(buttons, null, 2), "utf8");
}

async function login(page) {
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
}

async function main() {
  await ensureDir();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();

  try {
    await login(page);
    await page.goto(`${POS_BASE}/kds`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(4000);
    await dump(page, "before");

    const startButton = page.getByRole("button", { name: "Bắt đầu" });
    if (await startButton.count()) {
      await startButton.first().click({ force: true });
      await page.waitForTimeout(4000);
      await dump(page, "after-start");
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
