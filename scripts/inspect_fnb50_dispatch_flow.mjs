import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const POS_BASE = "https://fnb-pos.onexeos.com";
const USERNAME = "FnB_50";
const PASSWORD = "Admin@123";
const OUTPUT_DIR = path.join(process.cwd(), "artifacts", "fnb50-dispatch-inspect");

async function ensureDir() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
}

async function dump(page, name) {
  await page.screenshot({ path: path.join(OUTPUT_DIR, `${name}.png`), fullPage: true }).catch(() => {});
  const body = await page.locator("body").innerText().catch(() => "");
  await fs.writeFile(path.join(OUTPUT_DIR, `${name}.txt`), body, "utf8");
  const buttons = await page.locator("button").evaluateAll((nodes) =>
    nodes.map((node, index) => ({ index, text: (node.textContent || "").trim() })).filter((item) => item.text),
  );
  await fs.writeFile(path.join(OUTPUT_DIR, `${name}-buttons.json`), JSON.stringify(buttons, null, 2), "utf8");
  const divs = await page.locator("div").evaluateAll((nodes) =>
    nodes
      .map((node, index) => ({ index, text: (node.textContent || "").trim() }))
      .filter((item) => item.text && item.text.length < 120),
  );
  await fs.writeFile(path.join(OUTPUT_DIR, `${name}-divs.json`), JSON.stringify(divs, null, 2), "utf8");
}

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
  await ensureDir();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();

  try {
    await login(page);
    await page.goto(`${POS_BASE}/kds`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(5000);
    await dump(page, "kds-home");

    await page.getByText("Điều phối", { exact: true }).click({ force: true }).catch(() => {});
    await page.waitForTimeout(4000);
    await dump(page, "dispatch-tab");

    const servedButtons = page.getByRole("button", { name: /Đã phục vụ/i });
    if (await servedButtons.count()) {
      await servedButtons.first().click({ force: true });
      await page.waitForTimeout(4000);
      await dump(page, "after-served");
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
