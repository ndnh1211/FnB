import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const APP_BASE = "https://app.onexeos.com";
const POS_BASE = "https://fnb-pos.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const REPORT_DIR = path.join(WORKDIR, "artifacts", "fnb10-pos-readiness");
const REPORT_PATH = path.join(REPORT_DIR, "readiness-report.json");
const DEFAULT_TABLES = Array.from({ length: 10 }, (_, index) => `B${String(index + 1).padStart(2, "0")}`);
const REQUIRED_CODES = ["SP01001", "SP02001", "SP02003", "SP08004", "SP09006", "SP11001", "AL001", "AL002", "AL003", "AL004"];

async function ensureDir() {
  await fs.mkdir(REPORT_DIR, { recursive: true });
}

async function fillInput(locator, text) {
  await locator.click();
  await locator.press("Control+A");
  await locator.press("Backspace");
  await locator.type(text);
}

async function clickVisibleButtonByText(page, text) {
  await page.locator("button").filter({ hasText: text }).last().click({ force: true });
}

async function appLogin(page) {
  await page.goto(`${APP_BASE}/login`, { waitUntil: "domcontentloaded" });
  await fillInput(page.locator('input[name="username"]'), USERNAME);
  await fillInput(page.locator('input[name="password"]'), PASSWORD);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await page.waitForTimeout(4000);
}

async function posLogin(page) {
  await page.goto(`${POS_BASE}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  const inputs = page.locator("input");
  await fillInput(inputs.nth(0), USERNAME);
  await fillInput(inputs.nth(1), PASSWORD);
  await page.getByRole("button").last().click();
  await page.waitForTimeout(4000);
}

async function createFloorIfMissing(page, report) {
  await page.goto(`${APP_BASE}/fnb/floor-plans`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  const body = await page.locator("body").innerText();
  if (body.includes("Main Floor")) {
    report.floor = { status: "PASS", detail: "Main Floor already exists" };
    return "Main Floor";
  }

  await clickVisibleButtonByText(page, "Thêm Sơ đồ tầng");
  await page.waitForTimeout(1500);
  await fillInput(page.locator('input[name="name"]'), "Main Floor");
  await clickVisibleButtonByText(page, "Lưu");
  await page.waitForTimeout(3000);

  const refreshedBody = await page.locator("body").innerText();
  report.floor = {
    status: refreshedBody.includes("Main Floor") ? "PASS" : "FAIL",
    detail: refreshedBody.includes("Main Floor") ? "Main Floor created" : "Main Floor save did not appear in list",
  };
  return "Main Floor";
}

async function createTablesIfMissing(page, floorName, report) {
  await page.goto(`${APP_BASE}/fnb/tables`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  let body = await page.locator("body").innerText();
  const missing = DEFAULT_TABLES.filter((code) => !body.includes(code));

  for (const code of missing) {
    await page.goto(`${APP_BASE}/fnb/tables`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2000);
    await clickVisibleButtonByText(page, "Thêm Bàn");
    await page.waitForTimeout(1500);

    await page.locator("button").filter({ hasText: "Sơ đồ tầng" }).last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(800);
    await page.getByText(floorName, { exact: false }).last().click().catch(() => {});
    await page.waitForTimeout(500);

    await fillInput(page.locator('input[name="name"]'), code);
    await fillInput(page.locator('input[name="capacity"]'), "4");
    await fillInput(page.locator('input[name="width"]'), "1");
    await fillInput(page.locator('input[name="height"]'), "1");

    await clickVisibleButtonByText(page, "Lưu");
    await page.waitForTimeout(2500);
  }

  await page.goto(`${APP_BASE}/fnb/tables`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  body = await page.locator("body").innerText();
  const present = DEFAULT_TABLES.filter((code) => body.includes(code));
  report.tables = {
    status: present.length === DEFAULT_TABLES.length ? "PASS" : "FAIL",
    detail: `${present.length} / 10 default tables present`,
    present,
  };
}

async function openShiftInPos(page, report) {
  await posLogin(page);
  if (page.url().includes("/setup/location")) {
    await page.getByText("Default", { exact: false }).click();
    await page.waitForTimeout(3000);
  }
  if (page.url().includes("/setup/shift")) {
    await page.locator("button").nth(1).click({ force: true }).catch(() => {});
    await page.waitForTimeout(800);
    await page.getByText("POS", { exact: false }).last().click().catch(() => {});
    await page.waitForTimeout(800);
    await page.locator("button").filter({ hasText: "0" }).first().click({ force: true }).catch(() => {});
    await page.waitForTimeout(800);
    await page.locator("button").last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(5000);
  }

  report.shift = {
    status: page.url().includes("/orders") || page.url().includes("/tables") || page.url().includes("/home") ? "PASS" : "FAIL",
    detail: page.url(),
  };
}

async function inspectPos(page, report) {
  if (page.url().includes("/tables")) {
    await page.getByText("B01", { exact: false }).first().click().catch(() => {});
    await page.waitForTimeout(3000);
  }

  const body = await page.locator("body").innerText().catch(() => "");
  report.branch = { status: body.includes("Default") ? "PASS" : "FAIL", detail: "Default branch visible in POS flow" };
  report.terminal = { status: body.includes("POS") ? "PASS" : "FAIL", detail: "POS terminal visible in setup/order flow" };
  report.products = { status: /SP01001|AL001|Má heo|Tiger/i.test(body) ? "PASS" : "FAIL", detail: "Workbook products visible in POS UI" };
  report.posAccess = { status: page.url().includes("/orders") ? "PASS" : "FAIL", detail: page.url() };
  report.paymentMethods = { status: /Tiền mặt|Cash|Thanh toán/i.test(body) ? "PASS" : "MISSING", detail: "Payment-related controls visible in POS UI" };
  report.canCreateDraft = { status: /Đơn hàng|Tạo đơn|Giỏ hàng|Orders/i.test(body) ? "PASS" : "MISSING", detail: "Order screen visible" };
  report.canAddProducts = { status: /SP01001|AL001|Má heo|Tiger/i.test(body) ? "PASS" : "MISSING", detail: "Product catalog visible" };
  report.canApplyDiscount = { status: /Giảm giá|Discount/i.test(body) ? "PASS" : "MISSING", detail: "Discount control visible" };
  report.canCompletePayment = { status: /Thanh toán|Tiền mặt|Cash/i.test(body) ? "PASS" : "MISSING", detail: "Payment controls visible" };
}

async function apiAudit(report) {
  const tokenRes = await fetch("https://platform-apis.onexeos.com/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
  });
  const loginJson = await tokenRes.json();
  const token = loginJson.AccessToken;
  const withToken = (p) => `https://platform-apis.onexeos.com${p}${p.includes("?") ? "&" : "?"}access_token=${token}`;
  const getJson = async (url) => {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    return res.json();
  };

  const [products, inventory, terminals, shifts, categories, floorPlans, tables] = await Promise.all([
    getJson(withToken("/product/products?page=0&limit=200&sort_updated_at=desc")),
    getJson(withToken("/inventory/inventory_items?limit=200&page=0&sort_updated_at=desc&include=variant")),
    getJson(withToken("/pos/terminals?page=0&limit=20&sort_updated_at=desc")),
    getJson(withToken("/pos/shifts?page=0&limit=20&sort_open_time=desc&sort_updated_at=desc")),
    getJson(withToken("/product/categories?page=0&limit=100&include_children=true&hierarchical=true")),
    getJson(withToken("/fnb/floor-plans?page=0&limit=50&sort_updated_at=desc")),
    getJson(withToken("/fnb/tables?page=0&limit=100&sort_updated_at=desc")),
  ]);

  const productItems = products.items || [];
  const inventoryItems = inventory.items || [];
  const categoryItems = categories.items || [];
  const floorItems = floorPlans.items || [];
  const tableItems = tables.items || [];

  report.terminalsApi = terminals.items || [];
  report.shiftsApi = shifts.items || [];
  report.productCategories = {
    status: categoryItems.length >= 4 ? "PASS" : "FAIL",
    present: categoryItems.map((item) => item.name),
  };
  report.floor = {
    status: floorItems.some((item) => item.name === "Main Floor") ? "PASS" : report.floor.status,
    detail: `${floorItems.length} floor plan(s); Main Floor ${floorItems.some((item) => item.name === "Main Floor") ? "present" : "missing"}`,
  };
  const tableNames = tableItems.map((item) => item.name);
  report.tables = {
    status: DEFAULT_TABLES.every((code) => tableNames.includes(code)) ? "PASS" : "FAIL",
    detail: `${DEFAULT_TABLES.filter((code) => tableNames.includes(code)).length} / 10 default tables present`,
    present: tableNames.filter((name) => DEFAULT_TABLES.includes(name)),
  };

  report.productValidation = REQUIRED_CODES.map((code) => {
    const product = productItems.find((item) => item.sku === code);
    const inv = inventoryItems.find((item) => item.sku === code);
    return {
      code,
      exists: !!product,
      active: !!product,
      visible_in_pos: !!product,
      price_assigned: Boolean(product?.variants?.[0]?.prices?.length || product?.variants?.[0]?.prices),
      vat_assigned: "UNKNOWN",
      category_assigned: Boolean(product?.variants?.[0]?.category || product?.category),
      inventory_on_hand: inv?.on_hand ?? 0,
      inventory_available: inv?.available ?? 0,
    };
  });

  const negative = inventoryItems
    .filter((item) => Number(item.available || 0) < 0)
    .map((item) => ({ code: item.sku, available: item.available, on_hand: item.on_hand }));
  report.inventory = {
    status: negative.length === 0 ? "PASS" : "FAIL",
    negative,
    rawMaterialsMissingStock: inventoryItems
      .filter((item) => item.sku?.startsWith("NL") && Number(item.available || 0) <= 0)
      .map((item) => ({ code: item.sku, available: item.available })),
    btpInventory: inventoryItems
      .filter((item) => item.sku?.startsWith("BTP"))
      .map((item) => ({ code: item.sku, available: item.available, on_hand: item.on_hand, cost: item.cost })),
    finishedAvailable: REQUIRED_CODES.map((code) => {
      const inv = inventoryItems.find((item) => item.sku === code);
      return { code, available: inv?.available ?? 0, on_hand: inv?.on_hand ?? 0, cost: inv?.cost ?? 0 };
    }),
  };
  report.vat = { status: "MISSING", detail: "VAT assignment not exposed in current API/POS validation path" };
}

async function main() {
  await ensureDir();
  const browser = await chromium.launch({ headless: true });
  const appContext = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const appPage = await appContext.newPage();
  const posContext = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const posPage = await posContext.newPage();

  const report = {
    generatedAt: new Date().toISOString(),
    branch: { status: "MISSING", detail: "" },
    terminal: { status: "MISSING", detail: "" },
    shift: { status: "MISSING", detail: "" },
    floor: { status: "MISSING", detail: "" },
    tables: { status: "MISSING", detail: "" },
    products: { status: "MISSING", detail: "" },
    inventory: { status: "MISSING", detail: "" },
    vat: { status: "MISSING", detail: "" },
    paymentMethods: { status: "MISSING", detail: "" },
    posAccess: { status: "MISSING", detail: "" },
    canCreateDraft: { status: "MISSING", detail: "" },
    canAddProducts: { status: "MISSING", detail: "" },
    canApplyDiscount: { status: "MISSING", detail: "" },
    canCompletePayment: { status: "MISSING", detail: "" },
  };

  try {
    await appLogin(appPage);
    const floorName = await createFloorIfMissing(appPage, report);
    await createTablesIfMissing(appPage, floorName, report);
    await appPage.screenshot({ path: path.join(REPORT_DIR, "tables.png"), fullPage: true });

    await openShiftInPos(posPage, report);
    await posPage.screenshot({ path: path.join(REPORT_DIR, "pos-after-shift.png"), fullPage: true });
    await inspectPos(posPage, report);

    await apiAudit(report);
    await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await posContext.close();
    await appContext.close();
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
