import fs from "node:fs/promises";
import path from "node:path";
import { test } from "@playwright/test";
import { ConfigLoader } from "../src/services/ConfigLoader.js";
import { ExcelReader } from "../src/services/ExcelReader.js";
import { OnexApiClient } from "../src/services/OnexApiClient.js";
import { ErpSetupService } from "../src/services/ErpSetupService.js";
import { BOMValidator } from "../src/services/BOMValidator.js";

const ROOT = process.cwd();
const CONFIG_PATH = process.env.CONFIG_FILE || path.join(ROOT, "config", "config.json");
const DATA_PATH = process.env.DATA_FILE || path.join(ROOT, "data", "orders.xlsx");
const REPORTS_DIR = path.join(ROOT, "reports");

test("setup ERP master data and BOMs from workbook", async () => {
  const config = await ConfigLoader.load(CONFIG_PATH);
  const workbook = ExcelReader.readBomWorkbook(DATA_PATH);
  const api = new OnexApiClient(config);
  const setup = new ErpSetupService(api);

  await api.login();
  const { dataset, report } = await setup.setupFromWorkbook(workbook);
  const summary = BOMValidator.summarizeDataset(dataset, workbook.lines.length);

  await fs.mkdir(REPORTS_DIR, { recursive: true });
  await fs.writeFile(
    path.join(REPORTS_DIR, "erp-setup-report.json"),
    JSON.stringify(
      {
        sourceFile: DATA_PATH,
        summary,
        dataset,
        report,
      },
      null,
      2,
    ),
    "utf8",
  );
});
