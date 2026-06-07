import fs from "node:fs/promises";
import path from "node:path";
import { test } from "@playwright/test";
import { ConfigLoader } from "../src/services/ConfigLoader.js";
import { ExcelReader } from "../src/services/ExcelReader.js";
import { OnexApiClient } from "../src/services/OnexApiClient.js";
import { ScreenshotManager } from "../src/evidence/ScreenshotManager.js";
import { OrderCreator } from "../src/services/OrderCreator.js";
import { PaymentService } from "../src/services/PaymentService.js";
import { PnlValidator } from "../src/services/PnlValidator.js";
import type { ActualOrderMetrics, OrderInput, ValidationResult } from "../src/types.js";

const ROOT = process.cwd();
const CONFIG_PATH = process.env.CONFIG_FILE || path.join(ROOT, "config", "fnb_test.json");
const DATA_PATH = process.env.DATA_FILE || path.join(ROOT, "data", "orders.xlsx");
const OUTPUT_DIR = path.join(ROOT, "reports", "fnb20-fnb-test");
const EVIDENCE_DIR = path.join(OUTPUT_DIR, "evidence");

type CatalogProduct = {
  code: string;
  name: string;
  categoryName: string;
  sellingPrice?: number;
  vatRate?: number;
  targetCost?: number;
};

type DetailedOrder = {
  id: string;
  number: string;
  status: string;
  payment_status: string;
  sub_total: number;
  discount: number;
  tax: number;
  total: number;
  order_line_items: Array<{
    sku: string;
    quantity: number;
    unit_price: number;
    tax_rate: number;
    tax: number;
  }>;
};

type ExecutionRow = {
  orderCode: string;
  source: "existing" | "created";
  orderId: string;
  orderNumber: string;
  paymentStatus: string;
  status: string;
  expectedSubtotal: number;
  actualSubtotal: number;
  expectedVAT: number;
  actualVAT: number;
  expectedGrandTotal: number;
  actualGrandTotal: number;
  screenshotFolder: string;
};

function closeEnough(actual: number, expected: number, tolerance = 2): boolean {
  return Math.abs(actual - expected) <= tolerance;
}

function round(value: number, digits = 6): number {
  return Number(Number(value || 0).toFixed(digits));
}

function normalizeSku(value: string): string {
  return String(value || "").trim().toUpperCase();
}

function formatMoney(value: number): string {
  return new Intl.NumberFormat("vi-VN").format(Math.round(value));
}

function toActualOrderMetrics(order: DetailedOrder): ActualOrderMetrics {
  return {
    orderNumber: order.number,
    subtotal: Number(order.sub_total || 0),
    discount: Number(order.discount || 0),
    vat: Number(order.tax || 0),
    grandTotal: Number(order.total || 0),
    paymentStatus: order.payment_status || "",
    status: order.status || "",
  };
}

function aggregateSpecItems(spec: OrderInput): Map<string, { qty: number; unitPrice: number | undefined }> {
  const map = new Map<string, { qty: number; unitPrice: number | undefined }>();
  for (const item of spec.items) {
    const sku = normalizeSku(item.sku);
    const existing = map.get(sku) || { qty: 0, unitPrice: item.unitPrice };
    existing.qty += Number(item.qty || 0);
    if (existing.unitPrice == null && item.unitPrice != null) existing.unitPrice = item.unitPrice;
    map.set(sku, existing);
  }
  return map;
}

function aggregateActualItems(order: DetailedOrder): Map<string, { qty: number; unitPrice: number; taxRate: number }> {
  const map = new Map<string, { qty: number; unitPrice: number; taxRate: number }>();
  for (const item of order.order_line_items || []) {
    const sku = normalizeSku(item.sku);
    const existing = map.get(sku) || {
      qty: 0,
      unitPrice: Number(item.unit_price || 0),
      taxRate: Number(item.tax_rate || 0),
    };
    existing.qty += Number(item.quantity || 0);
    if (!existing.unitPrice) existing.unitPrice = Number(item.unit_price || 0);
    if (!existing.taxRate) existing.taxRate = Number(item.tax_rate || 0);
    map.set(sku, existing);
  }
  return map;
}

function matchesSpec(order: DetailedOrder, spec: OrderInput, productBySku: Map<string, CatalogProduct>): boolean {
  if (order.status === "CANCELLED") return false;
  if (order.payment_status !== "PAID") return false;
  if (!closeEnough(order.sub_total, spec.expectedSubtotal)) return false;
  if (!closeEnough(order.discount, spec.discount)) return false;
  if (!closeEnough(order.tax, spec.expectedVAT)) return false;
  if (!closeEnough(order.total, spec.expectedGrandTotal)) return false;

  const expectedItems = aggregateSpecItems(spec);
  const actualItems = aggregateActualItems(order);
  if (expectedItems.size !== actualItems.size) return false;

  for (const [sku, expected] of expectedItems.entries()) {
    const actual = actualItems.get(sku);
    if (!actual) return false;
    if (!closeEnough(actual.qty, expected.qty, 0.001)) return false;
    if (expected.unitPrice != null && !closeEnough(actual.unitPrice, expected.unitPrice)) return false;
    const expectedVatRate = Number(productBySku.get(sku)?.vatRate || 0);
    if (expectedVatRate && !closeEnough(actual.taxRate, expectedVatRate, 0.001)) return false;
  }

  return true;
}

async function fetchDetailedOrders(api: OnexApiClient): Promise<DetailedOrder[]> {
  const headers = await api.listOrders();
  const details: DetailedOrder[] = [];
  for (const row of headers) {
    const detail = await api.getOrder(row.id);
    details.push({
      id: detail.id,
      number: detail.number,
      status: detail.status,
      payment_status: detail.payment_status,
      sub_total: Number(detail.sub_total || 0),
      discount: Number(detail.discount || 0),
      tax: Number(detail.tax || 0),
      total: Number(detail.total || 0),
      order_line_items: (detail.order_line_items || []).map((item: any) => ({
        sku: String(item.sku || ""),
        quantity: Number(item.quantity || 0),
        unit_price: Number(item.unit_price || 0),
        tax_rate: Number(item.tax_rate || 0),
        tax: Number(item.tax || 0),
      })),
    });
  }
  return details;
}

async function fetchInventoryCostBySku(configPath: string): Promise<Map<string, number>> {
  const config = await ConfigLoader.load(configPath);
  const login = await fetch("https://platform-apis.onexeos.com/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: config.username, password: config.password }),
  });
  const loginJson = await login.json();
  const token = loginJson.AccessToken;
  const response = await fetch(
    `https://platform-apis.onexeos.com/inventory/inventory_items?limit=500&page=0&sort_updated_at=desc&include=variant&access_token=${token}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  const json = await response.json();
  return new Map((json.items || []).map((item: any) => [normalizeSku(item.sku), Number(item.cost || 0)]));
}

function sumExpectedByProduct(orders: OrderInput[]): Map<string, { qty: number; revenue: number; vat: number }> {
  const map = new Map<string, { qty: number; revenue: number; vat: number }>();
  for (const order of orders) {
    for (const item of order.items) {
      const sku = normalizeSku(item.sku);
      const row = map.get(sku) || { qty: 0, revenue: 0, vat: 0 };
      const lineRevenue = Number(item.unitPrice || 0) * Number(item.qty || 0);
      row.qty += Number(item.qty || 0);
      row.revenue += lineRevenue;
      map.set(sku, row);
    }
  }
  return map;
}

function sumActualByProduct(orders: DetailedOrder[]): Map<string, { qty: number; revenue: number; vat: number }> {
  const map = new Map<string, { qty: number; revenue: number; vat: number }>();
  for (const order of orders) {
    for (const item of order.order_line_items || []) {
      const sku = normalizeSku(item.sku);
      const row = map.get(sku) || { qty: 0, revenue: 0, vat: 0 };
      row.qty += Number(item.quantity || 0);
      row.revenue += Number(item.unit_price || 0) * Number(item.quantity || 0);
      row.vat += Number(item.tax || 0);
      map.set(sku, row);
    }
  }
  return map;
}

function makeMetricRow(metric: string, excel: number, erp: number, tolerance = 0.01) {
  const diff = round(erp - excel, 6);
  return {
    metric,
    excel,
    erp,
    diff,
    status: Math.abs(diff) <= tolerance ? "PASS" : "FAIL",
  };
}

test("resume-safe create 20 valid FnB orders and reconcile pnl", async ({ page }) => {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  const config = await ConfigLoader.load(CONFIG_PATH);
  const orders = ExcelReader.readOrders(DATA_PATH);
  const workbook = ExcelReader.readBomWorkbook(DATA_PATH);
  const productBySku = new Map<string, CatalogProduct>(
    (workbook.catalogProducts || []).map((item) => [normalizeSku(item.code), item]),
  );
  const screenshots = new ScreenshotManager(EVIDENCE_DIR);
  const api = new OnexApiClient(config);
  const validator = new PnlValidator();

  await screenshots.ensureBase();
  await api.login();

  let existingOrders = await fetchDetailedOrders(api);
  const usedOrderIds = new Set<string>();
  const executionRows: ExecutionRow[] = [];
  const validationResults: ValidationResult[] = [];
  const missingSpecs: OrderInput[] = [];

  for (const spec of orders) {
    const matched = existingOrders.find((order) => !usedOrderIds.has(order.id) && matchesSpec(order, spec, productBySku));
    if (matched) {
      usedOrderIds.add(matched.id);
      const folder = await screenshots.ensureOrderFolder(spec.orderCode);
      const actual = toActualOrderMetrics(matched);
      validationResults.push(validator.validate(spec, actual, folder.replace(/\\/g, "/")));
      executionRows.push({
        orderCode: spec.orderCode,
        source: "existing",
        orderId: matched.id,
        orderNumber: matched.number,
        paymentStatus: matched.payment_status,
        status: matched.status,
        expectedSubtotal: spec.expectedSubtotal,
        actualSubtotal: actual.subtotal,
        expectedVAT: spec.expectedVAT,
        actualVAT: actual.vat,
        expectedGrandTotal: spec.expectedGrandTotal,
        actualGrandTotal: actual.grandTotal,
        screenshotFolder: folder.replace(/\\/g, "/"),
      });
      continue;
    }
    missingSpecs.push(spec);
  }

  if (missingSpecs.length) {
    const catalog = await api.getCatalog();
    const creator = new OrderCreator(page, config, catalog, screenshots);
    const paymentService = new PaymentService(page, config.baseUrl, screenshots);
    await creator.login();

    for (const spec of missingSpecs) {
      const created = await creator.createOrder(spec);
      const liveOrders = await api.listOrders();
      const liveOrder = liveOrders.find((item) => item.number === created.orderNumber);
      if (!liveOrder) {
        throw new Error(`Could not find created order ${created.orderNumber} for ${spec.orderCode}`);
      }

      await paymentService.processKitchen(created.orderNumber);
      await paymentService.payOrder(liveOrder.id, created.orderNumber, created.screenshotFolder);

      const detail = await api.getOrder(liveOrder.id);
      const normalized: DetailedOrder = {
        id: detail.id,
        number: detail.number,
        status: detail.status,
        payment_status: detail.payment_status,
        sub_total: Number(detail.sub_total || 0),
        discount: Number(detail.discount || 0),
        tax: Number(detail.tax || 0),
        total: Number(detail.total || 0),
        order_line_items: (detail.order_line_items || []).map((item: any) => ({
          sku: String(item.sku || ""),
          quantity: Number(item.quantity || 0),
          unit_price: Number(item.unit_price || 0),
          tax_rate: Number(item.tax_rate || 0),
          tax: Number(item.tax || 0),
        })),
      };
      const actual = toActualOrderMetrics(normalized);
      validationResults.push(validator.validate(spec, actual, created.screenshotFolder));
      executionRows.push({
        orderCode: spec.orderCode,
        source: "created",
        orderId: normalized.id,
        orderNumber: normalized.number,
        paymentStatus: normalized.payment_status,
        status: normalized.status,
        expectedSubtotal: spec.expectedSubtotal,
        actualSubtotal: actual.subtotal,
        expectedVAT: spec.expectedVAT,
        actualVAT: actual.vat,
        expectedGrandTotal: spec.expectedGrandTotal,
        actualGrandTotal: actual.grandTotal,
        screenshotFolder: created.screenshotFolder,
      });
    }
  }

  existingOrders = await fetchDetailedOrders(api);
  const finalUsedIds = new Set<string>();
  const matchedFinalOrders: Array<{ spec: OrderInput; order: DetailedOrder }> = [];
  const unmatchedSpecs: string[] = [];

  for (const spec of orders) {
    const matched = existingOrders.find((order) => !finalUsedIds.has(order.id) && matchesSpec(order, spec, productBySku));
    if (!matched) {
      unmatchedSpecs.push(spec.orderCode);
      continue;
    }
    finalUsedIds.add(matched.id);
    matchedFinalOrders.push({ spec, order: matched });
  }

  const inventoryCostBySku = await fetchInventoryCostBySku(CONFIG_PATH);
  const expectedByProduct = sumExpectedByProduct(orders);
  const actualByProduct = sumActualByProduct(matchedFinalOrders.map((row) => row.order));

  const revenueByProduct = [...expectedByProduct.entries()].map(([sku, expected]) => {
    const actual = actualByProduct.get(sku) || { qty: 0, revenue: 0, vat: 0 };
    return {
      sku,
      productName: productBySku.get(sku)?.name || sku,
      category: productBySku.get(sku)?.categoryName || "",
      expectedQty: expected.qty,
      actualQty: actual.qty,
      expectedRevenue: expected.revenue,
      actualRevenue: actual.revenue,
      expectedVAT: round(expected.revenue * (Number(productBySku.get(sku)?.vatRate || 0) / 100), 6),
      actualVAT: actual.vat,
      status:
        closeEnough(actual.qty, expected.qty, 0.001) &&
        closeEnough(actual.revenue, expected.revenue) &&
        closeEnough(actual.vat, round(expected.revenue * (Number(productBySku.get(sku)?.vatRate || 0) / 100), 6))
          ? "PASS"
          : "FAIL",
    };
  });

  const categories = ["Món ăn", "Đồ uống", "Đồ uống có cồn"];
  const categoryRows = categories.map((category) => {
    const productRows = revenueByProduct.filter((row) => row.category === category);
    return {
      category,
      expectedRevenue: productRows.reduce((sum, row) => sum + row.expectedRevenue, 0),
      actualRevenue: productRows.reduce((sum, row) => sum + row.actualRevenue, 0),
      expectedVAT: productRows.reduce((sum, row) => sum + row.expectedVAT, 0),
      actualVAT: productRows.reduce((sum, row) => sum + row.actualVAT, 0),
    };
  });

  const expectedRevenue = orders.reduce((sum, order) => sum + order.expectedSubtotal, 0);
  const actualRevenue = matchedFinalOrders.reduce((sum, row) => sum + row.order.sub_total, 0);
  const expectedVAT = orders.reduce((sum, order) => sum + order.expectedVAT, 0);
  const actualVAT = matchedFinalOrders.reduce((sum, row) => sum + row.order.tax, 0);
  const expectedCost = orders.reduce((sum, order) => {
    const orderCost = order.items.reduce(
      (itemSum, item) => itemSum + (Number(productBySku.get(normalizeSku(item.sku))?.targetCost || 0) * Number(item.qty || 0)),
      0,
    );
    return sum + orderCost;
  }, 0);
  const actualCost = orders.reduce((sum, order) => {
    const orderCost = order.items.reduce(
      (itemSum, item) => itemSum + (Number(inventoryCostBySku.get(normalizeSku(item.sku)) || 0) * Number(item.qty || 0)),
      0,
    );
    return sum + orderCost;
  }, 0);
  const expectedGrossProfit = expectedRevenue - expectedCost;
  const actualGrossProfit = actualRevenue - actualCost;
  const expectedMargin = expectedRevenue ? round(expectedGrossProfit / expectedRevenue, 6) : 0;
  const actualMargin = actualRevenue ? round(actualGrossProfit / actualRevenue, 6) : 0;

  const metricTable = [
    makeMetricRow("Order Count", orders.length, matchedFinalOrders.length, 0),
    makeMetricRow("Revenue", expectedRevenue, actualRevenue),
    makeMetricRow("VAT", expectedVAT, actualVAT),
    makeMetricRow("Cost", expectedCost, actualCost),
    makeMetricRow("Gross Profit", expectedGrossProfit, actualGrossProfit),
    makeMetricRow("Margin", expectedMargin, actualMargin, 0.0001),
  ];

  const orderSummary = {
    totalOrdersInFile: orders.length,
    validOrdersCreated: executionRows.filter((row) => row.source === "created").length,
    missingOrdersCreated: missingSpecs.length,
    finalValidOrderCount: matchedFinalOrders.length,
    unmatchedOrderCodes: unmatchedSpecs,
  };

  const revenueValidation = {
    totals: {
      expectedRevenue,
      actualRevenue,
      expectedVAT,
      actualVAT,
    },
    byProduct: revenueByProduct,
    byCategory: categoryRows,
    foodRevenue: categoryRows.find((row) => row.category === "Món ăn")?.actualRevenue || 0,
    drinkRevenue: categoryRows.find((row) => row.category === "Đồ uống")?.actualRevenue || 0,
    alcoholRevenue: categoryRows.find((row) => row.category === "Đồ uống có cồn")?.actualRevenue || 0,
  };

  const vatValidation = {
    totalExpectedVAT: expectedVAT,
    totalActualVAT: actualVAT,
    productVatRows: revenueByProduct.map((row) => ({
      sku: row.sku,
      expectedVAT: row.expectedVAT,
      actualVAT: row.actualVAT,
      status: closeEnough(row.actualVAT, row.expectedVAT) ? "PASS" : "FAIL",
    })),
  };

  const pnlValidation = {
    metrics: metricTable,
    expectedCost,
    actualCost,
    expectedGrossProfit,
    actualGrossProfit,
    expectedMargin,
    actualMargin,
  };

  const finalStatus =
    orderSummary.finalValidOrderCount === orders.length &&
    unmatchedSpecs.length === 0 &&
    validationResults.every((row) => row.status === "PASS") &&
    metricTable.every((row) => row.status === "PASS")
      ? "PASS"
      : "FAIL";

  await fs.writeFile(path.join(OUTPUT_DIR, "order-execution-report.json"), JSON.stringify(executionRows, null, 2), "utf8");
  await fs.writeFile(path.join(OUTPUT_DIR, "order-summary.json"), JSON.stringify(orderSummary, null, 2), "utf8");
  await fs.writeFile(path.join(OUTPUT_DIR, "revenue-validation.json"), JSON.stringify(revenueValidation, null, 2), "utf8");
  await fs.writeFile(path.join(OUTPUT_DIR, "vat-validation.json"), JSON.stringify(vatValidation, null, 2), "utf8");
  await fs.writeFile(path.join(OUTPUT_DIR, "pnl-validation.json"), JSON.stringify(pnlValidation, null, 2), "utf8");
  await fs.writeFile(path.join(OUTPUT_DIR, "validation-results.json"), JSON.stringify(validationResults, null, 2), "utf8");

  const finalLines = [
    "# FnB_test 20-Order Validation",
    "",
    `Final Status: ${finalStatus}`,
    "",
    "| Metric | Excel | ERP | Diff | Status |",
    "| --- | ---: | ---: | ---: | --- |",
    ...metricTable.map((row) => `| ${row.metric} | ${formatMoney(row.excel)} | ${formatMoney(row.erp)} | ${formatMoney(row.diff)} | ${row.status} |`),
    "",
    `Total Orders In File: ${orderSummary.totalOrdersInFile}`,
    `Valid Orders Created: ${orderSummary.validOrdersCreated}`,
    `Missing Orders Created: ${orderSummary.missingOrdersCreated}`,
    `Final Valid Order Count: ${orderSummary.finalValidOrderCount}`,
    `Unmatched Order Codes: ${orderSummary.unmatchedOrderCodes.join(", ") || "None"}`,
  ];
  await fs.writeFile(path.join(OUTPUT_DIR, "final-report.md"), finalLines.join("\n"), "utf8");

  if (finalStatus !== "PASS") {
    throw new Error(`Final validation failed. Unmatched orders: ${unmatchedSpecs.join(", ") || "None"}`);
  }
});
