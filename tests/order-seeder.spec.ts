import fs from "node:fs/promises";
import path from "node:path";
import { test } from "@playwright/test";
import { ConfigLoader } from "../src/services/ConfigLoader.js";
import { BOMImporter } from "../src/services/BOMImporter.js";
import { BOMValidator } from "../src/services/BOMValidator.js";
import { ExcelReader } from "../src/services/ExcelReader.js";
import { OnexApiClient } from "../src/services/OnexApiClient.js";
import { ScreenshotManager } from "../src/evidence/ScreenshotManager.js";
import { OrderCreator } from "../src/services/OrderCreator.js";
import { PaymentService } from "../src/services/PaymentService.js";
import { PnlValidator } from "../src/services/PnlValidator.js";
import { ReportBuilder } from "../src/services/ReportBuilder.js";
import { RunContextStore } from "../src/services/RunContextStore.js";
import type { ActualOrderMetrics, RunContext, RunContextOrder } from "../src/types.js";

const ROOT = process.cwd();
const CONFIG_PATH = process.env.CONFIG_FILE || path.join(ROOT, "config", "config.json");
const DATA_PATH = process.env.DATA_FILE || path.join(ROOT, "data", "orders.xlsx");
const REPORTS_DIR = path.join(ROOT, "reports");
const EVIDENCE_DIR = path.join(REPORTS_DIR, "evidence");
const RUN_CONTEXT_PATH = path.join(REPORTS_DIR, "latest-run.json");

async function toActualOrderMetrics(api: OnexApiClient, orderId: string): Promise<ActualOrderMetrics> {
  const order = await api.getOrder(orderId);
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

test("seed orders and validate pnl", async ({ page }) => {
  const mode = (process.env.AUDIT_MODE || "full").toLowerCase();
  const config = await ConfigLoader.load(CONFIG_PATH);
  const orders = ExcelReader.readOrders(DATA_PATH);
  const bomWorkbook = ExcelReader.readBomWorkbook(DATA_PATH);
  const bomSummary = BOMValidator.summarize(bomWorkbook);
  const bomImportPlan = BOMImporter.buildImportPlan(bomWorkbook);
  const screenshots = new ScreenshotManager(EVIDENCE_DIR);
  const api = new OnexApiClient(config);
  const validator = new PnlValidator();
  const reportBuilder = new ReportBuilder(REPORTS_DIR);
  const runStore = new RunContextStore(RUN_CONTEXT_PATH);

  await screenshots.ensureBase();
  await api.login();

  let runContextOrders: RunContextOrder[] = [];

  if (mode === "seed" || mode === "full" || mode === "create-only") {
    const catalog = await api.getCatalog();
    const creator = new OrderCreator(page, config, catalog, screenshots);
    const paymentService = new PaymentService(page, config.baseUrl, screenshots);
    await creator.login();

    // POS readiness gate for creation-only and full runs.
    if (!page.url().includes("/pos")) {
      throw new Error(`POS did not open correctly after login. Current URL: ${page.url()}`);
    }

    for (const order of orders) {
      const created = await creator.createOrder(order);
      const liveOrders = await api.listOrders();
      const liveOrder = liveOrders.find((item) => item.number === created.orderNumber);
      if (!liveOrder) {
        throw new Error(`Could not find created order ${created.orderNumber}`);
      }
      created.orderId = liveOrder.id;
      if (mode !== "create-only") {
        await paymentService.processKitchen(created.orderNumber);
        await paymentService.payOrder(created.orderId, created.orderNumber, created.screenshotFolder);
      }
      runContextOrders.push(created);
    }

    const context: RunContext = {
      generatedAt: new Date().toISOString(),
      configBaseUrl: config.baseUrl,
      dataFile: DATA_PATH,
      orders: runContextOrders,
    };
    await runStore.save(context);
  } else {
    runContextOrders = (await runStore.load()).orders;
  }

  if (mode === "validate" || mode === "full") {
    const validationResults = [];
    for (const spec of orders) {
      const runOrder = runContextOrders.find((item) => item.orderCode === spec.orderCode);
      if (!runOrder) {
        throw new Error(`Missing run context for ${spec.orderCode}`);
      }
      const actual = await toActualOrderMetrics(api, runOrder.orderId);
      validationResults.push(validator.validate(spec, actual, runOrder.screenshotFolder));
    }

    await reportBuilder.writeWorkbook(validationResults);
    await reportBuilder.writeHtml(validationResults);
    await fs.writeFile(
      path.join(REPORTS_DIR, "validation-results.json"),
      JSON.stringify(validationResults, null, 2),
      "utf8",
    );
  }

  await fs.writeFile(
    path.join(REPORTS_DIR, "bom-workbook-summary.json"),
    JSON.stringify(
      {
        sourceFile: DATA_PATH,
        bomSheetName: bomWorkbook.bomSheetName,
        orderSheetName: bomWorkbook.orderSheetName,
        summary: bomSummary,
        importPlan: bomImportPlan,
      },
      null,
      2,
    ),
    "utf8",
  );
});
