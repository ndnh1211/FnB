import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const API = "https://platform-apis.onexeos.com";
const POS_BASE = "https://fnb-pos.onexeos.com";
const USERNAME = "FnB_10";
const PASSWORD = "Admin@123";
const OUTPUT_DIR = path.join(process.cwd(), "artifacts", "mo001-mo010-pos-run");
const REPORT_PATH = path.join(process.cwd(), "POS-PNL-Validation-Report.md");
const EXISTING_MO001_ORDER_NUMBER = "SOO00000060";

const ORDER_SPECS = [
  {
    code: "MO-001",
    discount: 0,
    expected_subtotal: 503000,
    expected_vat: 42340,
    expected_total: 545340,
    items: [
      { name: "Má heo nướng Nam Chim Cheo", quantity: 2 },
      { name: "Tiger bạc", quantity: 3 },
    ],
  },
  {
    code: "MO-002",
    discount: 10000,
    expected_subtotal: 534000,
    expected_vat: 44982,
    expected_total: 568982,
    items: [
      { name: "Chả giò Hải sản - Sầu riêng", quantity: 1 },
      { name: "Heineken", quantity: 4 },
      { name: "Lẩu Tomyum Hải Sản", quantity: 1, aliases: ["Lẩu Tomyum Hải Sản - Product"] },
    ],
  },
  {
    code: "MO-003",
    discount: 5000,
    expected_subtotal: 548000,
    expected_vat: 47206,
    expected_total: 590206,
    items: [
      { name: "Chả Cá Chiên", quantity: 2 },
      { name: "Soju Jinro", quantity: 2 },
    ],
  },
  {
    code: "MO-004",
    discount: 50400,
    expected_subtotal: 525000,
    expected_vat: 39595,
    expected_total: 514195,
    items: [
      { name: "Cơm Chiên Mắm Ruốc", quantity: 3 },
      { name: "Strongbow", quantity: 2 },
    ],
  },
  {
    code: "MO-005",
    discount: 50000,
    expected_subtotal: 664000,
    expected_vat: 52356,
    expected_total: 666356,
    items: [
      { name: "Hủ Tiếu Hải Sản (Pad Thái Hải Sản)", quantity: 2 },
      { name: "Tiger bạc", quantity: 5 },
      { name: "Chả giò Hải sản - Sầu riêng", quantity: 1 },
    ],
  },
  {
    code: "MO-006",
    discount: 30000,
    expected_subtotal: 555000,
    expected_vat: 44214,
    expected_total: 569214,
    items: [
      { name: "Lẩu Tomyum Hải Sản", quantity: 2, aliases: ["Lẩu Tomyum Hải Sản - Product"] },
      { name: "Heineken", quantity: 3 },
    ],
  },
  {
    code: "MO-007",
    discount: 15000,
    expected_subtotal: 529000,
    expected_vat: 47533,
    expected_total: 561533,
    items: [
      { name: "Má heo nướng Nam Chim Cheo", quantity: 1 },
      { name: "Soju Jinro", quantity: 3 },
      { name: "Strongbow", quantity: 1 },
    ],
  },
  {
    code: "MO-008",
    discount: 20000,
    expected_subtotal: 249000,
    expected_vat: 19608,
    expected_total: 248608,
    items: [
      { name: "Chả Cá Chiên", quantity: 1 },
      { name: "Tiger bạc", quantity: 2 },
    ],
  },
  {
    code: "MO-009",
    discount: 0,
    expected_subtotal: 329000,
    expected_vat: 27100,
    expected_total: 356100,
    items: [
      { name: "Cơm Chiên Mắm Ruốc", quantity: 2 },
      { name: "Heineken", quantity: 1 },
    ],
  },
  {
    code: "MO-010",
    discount: 75800,
    expected_subtotal: 574000,
    expected_vat: 43154,
    expected_total: 541354,
    items: [
      { name: "Hủ Tiếu Hải Sản (Pad Thái Hải Sản)", quantity: 1 },
      { name: "Lẩu Tomyum Hải Sản", quantity: 1, aliases: ["Lẩu Tomyum Hải Sản - Product"] },
      { name: "Soju Jinro", quantity: 2 },
    ],
  },
];

async function ensureDir() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
}

async function apiRequest(method, url, token, body) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  return { ok: response.ok, status: response.status, json, text };
}

async function apiLogin() {
  const result = await apiRequest("POST", `${API}/auth/login`, null, {
    username: USERNAME,
    password: PASSWORD,
  });
  if (!result.ok) throw new Error(`API login failed: ${result.status} ${result.text}`);
  return result.json.AccessToken;
}

function withToken(pathname, token) {
  return `${API}${pathname}${pathname.includes("?") ? "&" : "?"}access_token=${token}`;
}

async function listOrders(token) {
  const result = await apiRequest(
    "GET",
    withToken("/order/orders?page=0&limit=200&sort_updated_at=desc", token),
    token,
  );
  if (!result.ok) throw new Error(`List orders failed: ${result.status} ${result.text}`);
  return result.json.items || [];
}

async function getOrder(token, orderId) {
  const result = await apiRequest("GET", withToken(`/order/orders/${orderId}`, token), token);
  if (!result.ok) throw new Error(`Get order failed: ${result.status} ${result.text}`);
  return result.json;
}

async function loginPos(page) {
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

async function saveShot(page, fileName) {
  await page.screenshot({ path: path.join(OUTPUT_DIR, `${fileName}.png`), fullPage: true });
}

async function clickProductCard(page, productNames) {
  const search = page.locator('input[placeholder*="Tìm"]');
  const names = Array.isArray(productNames) ? productNames : [productNames];
  for (const productName of names) {
    if (await search.count()) {
      await search.first().fill(productName);
      await page.waitForTimeout(700);
    }
    const card = page.locator(`text=${productName}`).first();
    if (await card.count()) {
      await card.click({ force: true });
      await page.waitForTimeout(1000);
      return;
    }
  }
  throw new Error(`Product card not found: ${names.join(" | ")}`);
}

async function addProductUnits(page, item) {
  const names = [item.name, ...(item.aliases || [])];
  for (let index = 0; index < item.quantity; index += 1) {
    await clickProductCard(page, names);
    await page.getByText(/Thêm vào đơn/i).last().click({ force: true });
    await page.waitForTimeout(800);
  }
}

async function applyDiscount(page, discount) {
  if (!discount) return;
  await page.getByText(/Thêm giảm đơn hàng/i).click({ force: true });
  await page.waitForTimeout(500);
  await page.getByText(/^đ$/i).click({ force: true }).catch(() => {});
  await page.waitForTimeout(200);
  const inputs = page.locator("input");
  const count = await inputs.count();
  const discountInput = inputs.nth(count - 1);
  await discountInput.click({ force: true });
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Backspace");
  await page.keyboard.type(String(discount));
  await page.waitForTimeout(300);
  await page.getByText(/^Lưu$/).last().click({ force: true });
  await page.waitForTimeout(1000);
}

async function saveOrder(page) {
  await page.getByText(/Lưu vào đơn/i).last().click({ force: true });
  await page.waitForTimeout(3000);
}

async function confirmAndSendKitchen(page) {
  await page.getByRole("button", { name: "Xác nhận đơn" }).last().click({ force: true });
  await page.waitForTimeout(1000);
  await page.getByRole("button", { name: "Xác nhận" }).last().click({ force: true });
  await page.waitForTimeout(2500);
  await page.getByRole("button", { name: /Gửi bếp/i }).last().click({ force: true });
  await page.waitForTimeout(1000);
  await page.getByRole("button", { name: "Xác nhận" }).last().click({ force: true });
  await page.waitForTimeout(3500);
}

async function processKitchen(page, orderNumber) {
  await page.goto(`${POS_BASE}/kds`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);

  const startBlock = page.locator("div").filter({ hasText: new RegExp(`#${orderNumber}`) }).filter({
    has: page.getByRole("button", { name: "Bắt đầu" }),
  }).first();
  if (await startBlock.count()) {
    await startBlock.getByRole("button", { name: "Bắt đầu" }).click({ force: true });
    await page.waitForTimeout(2500);
  }

  const finishNames = [/Hoàn thành/i, /Xong/i, /Sẵn sàng/i];
  for (const name of finishNames) {
    const finishBlock = page.locator("div").filter({ hasText: new RegExp(`#${orderNumber}`) }).filter({
      has: page.getByRole("button", { name }),
    }).first();
    if (await finishBlock.count()) {
      await finishBlock.getByRole("button", { name }).click({ force: true });
      await page.waitForTimeout(2500);
      return;
    }
  }
}

async function payOrder(page, orderId, orderNumber) {
  await page.goto(`${POS_BASE}/orders/${orderId}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  await saveShot(page, `${orderNumber}-invoice-before-pay`);

  await page.getByRole("button", { name: /Thanh toán/i }).last().click({ force: true });
  await page.waitForTimeout(2000);
  await saveShot(page, `${orderNumber}-payment`);

  const cashButton = page.getByRole("button", { name: "Tiền mặt" });
  if (await cashButton.count()) {
    await cashButton.first().click({ force: true }).catch(() => {});
    await page.waitForTimeout(300);
  }
  const exactButton = page.getByRole("button", { name: /Đúng/i });
  if (await exactButton.count()) {
    await exactButton.last().click({ force: true });
    await page.waitForTimeout(300);
  }
  await page.getByRole("button", { name: /Hoàn tất thanh toán/i }).last().click({ force: true });
  await page.waitForTimeout(5000);
  await saveShot(page, `${orderNumber}-after-paid`);
}

function makeResult(spec, finalOrder, paths) {
  const actual = {
    subtotal: toMoney(finalOrder.sub_total),
    discount: toMoney(finalOrder.discount),
    vat: toMoney(finalOrder.tax),
    total: toMoney(finalOrder.total),
  };
  const pass =
    closeEnough(actual.subtotal, spec.expected_subtotal) &&
    closeEnough(actual.discount, spec.discount) &&
    closeEnough(actual.vat, spec.expected_vat) &&
    closeEnough(actual.total, spec.expected_total);

  return {
    code: spec.code,
    order_number: finalOrder.number,
    expected_subtotal: spec.expected_subtotal,
    actual_subtotal: actual.subtotal,
    expected_vat: spec.expected_vat,
    actual_vat: actual.vat,
    expected_total: spec.expected_total,
    actual_total: actual.total,
    actual_discount: actual.discount,
    result: pass ? "PASS" : `FAIL - ${buildFailureNotes(spec, actual)}`,
    cart_path: paths.cart,
    payment_path: paths.payment,
    after_paid_path: paths.afterPaid,
  };
}

function toMoney(value) {
  return Number.parseFloat(value || 0);
}

function fmt(value) {
  return new Intl.NumberFormat("vi-VN").format(Math.round(value || 0));
}

function closeEnough(actual, expected) {
  return Math.abs((actual || 0) - (expected || 0)) <= 2;
}

function buildFailureNotes(spec, actual) {
  const notes = [];
  if (!closeEnough(actual.subtotal, spec.expected_subtotal)) {
    notes.push(`Subtotal lệch: expected ${fmt(spec.expected_subtotal)}, actual ${fmt(actual.subtotal)}. Có thể sai giá sản phẩm hoặc số lượng.`);
  }
  if (!closeEnough(actual.discount, spec.discount)) {
    notes.push(`Discount lệch: expected ${fmt(spec.discount)}, actual ${fmt(actual.discount)}.`);
  }
  if (!closeEnough(actual.vat, spec.expected_vat)) {
    notes.push(`VAT lệch: expected ${fmt(spec.expected_vat)}, actual ${fmt(actual.vat)}.`);
  }
  if (!closeEnough(actual.total, spec.expected_total)) {
    notes.push(`Grand Total lệch: expected ${fmt(spec.expected_total)}, actual ${fmt(actual.total)}.`);
  }
  if (!notes.length) return "PASS";
  return notes.join(" ");
}

async function writeReport(results) {
  const lines = [
    "# POS-PNL-Validation-Report",
    "",
    `Generated: ${new Date().toISOString()}`,
    "",
    "| Order | Expected Subtotal | Actual Subtotal | Expected VAT | Actual VAT | Expected Total | Actual Total | Result |",
    "|---|---:|---:|---:|---:|---:|---:|---|",
  ];

  for (const row of results) {
    lines.push(
      `| ${row.code} | ${fmt(row.expected_subtotal)} | ${fmt(row.actual_subtotal)} | ${fmt(row.expected_vat)} | ${fmt(row.actual_vat)} | ${fmt(row.expected_total)} | ${fmt(row.actual_total)} | ${row.result} |`,
    );
  }

  lines.push("", "## Evidence", "");
  for (const row of results) {
    lines.push(`### ${row.code}`);
    lines.push(`- Cart: [${row.order_number}-cart.png](${row.cart_path})`);
    lines.push(`- Payment: [${row.order_number}-payment.png](${row.payment_path})`);
    lines.push(`- After Paid: [${row.order_number}-after-paid.png](${row.after_paid_path})`);
    lines.push(`- Order Number: \`${row.order_number}\``);
    lines.push(`- Discount Applied: ${fmt(row.actual_discount)}`);
    lines.push(`- VAT: ${fmt(row.actual_vat)}`);
    lines.push(`- Grand Total: ${fmt(row.actual_total)}`);
    lines.push("");
  }

  await fs.writeFile(REPORT_PATH, `${lines.join("\n")}\n`, "utf8");
}

async function main() {
  await ensureDir();
  const token = await apiLogin();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const results = [];

  try {
    await loginPos(page);
    const existingOrders = await listOrders(token);
    const existingMo001 = existingOrders.find((item) => item.number === EXISTING_MO001_ORDER_NUMBER);
    if (existingMo001) {
      const finalOrder = await getOrder(token, existingMo001.id);
      results.push(
        makeResult(
          ORDER_SPECS[0],
          finalOrder,
          {
            cart: path.join(OUTPUT_DIR, "MO-001-cart.png").replace(/\\/g, "/"),
            payment: path.join(OUTPUT_DIR, `${EXISTING_MO001_ORDER_NUMBER}-payment.png`).replace(/\\/g, "/"),
            afterPaid: path.join(OUTPUT_DIR, `${EXISTING_MO001_ORDER_NUMBER}-after-paid.png`).replace(/\\/g, "/"),
          },
        ),
      );
    }

    for (const spec of ORDER_SPECS.filter((item) => item.code !== "MO-001")) {
      const beforeOrders = await listOrders(token);
      const beforeIds = new Set(beforeOrders.map((item) => item.id));

      await page.goto(`${POS_BASE}/pos`, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(2500);
      await page.getByText("Mang đi", { exact: false }).click({ force: true }).catch(() => {});
      await page.waitForTimeout(500);

      for (const item of spec.items) {
        await addProductUnits(page, item);
      }

      await applyDiscount(page, spec.discount);
      await saveShot(page, `${spec.code}-cart`);
      await saveOrder(page);
      await confirmAndSendKitchen(page);

      const freshOrders = await listOrders(token);
      const apiRow = freshOrders.find((item) => !beforeIds.has(item.id));
      if (!apiRow) throw new Error(`Could not locate newly created order for ${spec.code}`);

      await processKitchen(page, apiRow.number);
      await payOrder(page, apiRow.id, apiRow.number);

      const finalOrder = await getOrder(token, apiRow.id);
      results.push(
        makeResult(
          spec,
          finalOrder,
          {
            cart: path.join(OUTPUT_DIR, `${spec.code}-cart.png`).replace(/\\/g, "/"),
            payment: path.join(OUTPUT_DIR, `${finalOrder.number}-payment.png`).replace(/\\/g, "/"),
            afterPaid: path.join(OUTPUT_DIR, `${finalOrder.number}-after-paid.png`).replace(/\\/g, "/"),
          },
        ),
      );
    }
  } finally {
    await browser.close();
  }

  await fs.writeFile(path.join(OUTPUT_DIR, "results.json"), JSON.stringify(results, null, 2), "utf8");
  await writeReport(results);
  console.log(JSON.stringify(results, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
