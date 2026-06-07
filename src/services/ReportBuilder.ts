import fs from "node:fs/promises";
import path from "node:path";
import * as XLSX from "xlsx";
import type { ValidationResult } from "../types.js";

function fmt(value: number): string {
  return new Intl.NumberFormat("vi-VN").format(Math.round(value));
}

export class ReportBuilder {
  constructor(private readonly reportsDir: string) {}

  async writeHtml(results: ValidationResult[]): Promise<string> {
    const rows = results
      .map(
        (row) => `
        <tr>
          <td>${row.orderCode}</td>
          <td>${fmt(row.expectedSubtotal)}</td>
          <td>${fmt(row.actualSubtotal)}</td>
          <td>${fmt(row.expectedVAT)}</td>
          <td>${fmt(row.actualVAT)}</td>
          <td>${fmt(row.expectedGrandTotal)}</td>
          <td>${fmt(row.actualGrandTotal)}</td>
          <td>${row.status}</td>
          <td>${row.rootCause}</td>
          <td><a href="${row.screenshotFolder}">${row.screenshotFolder}</a></td>
        </tr>`,
      )
      .join("\n");

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>PnL Validation Report</title>
  <style>
    body { font-family: Arial, sans-serif; padding: 24px; }
    table { border-collapse: collapse; width: 100%; }
    th, td { border: 1px solid #ccc; padding: 8px; text-align: left; }
    th { background: #f5f5f5; }
    .PASS { color: #0a7f35; font-weight: 700; }
    .FAIL { color: #b42318; font-weight: 700; }
  </style>
</head>
<body>
  <h1>PnL Validation Report</h1>
  <table>
    <thead>
      <tr>
        <th>OrderCode</th>
        <th>ExpectedSubtotal</th>
        <th>ActualSubtotal</th>
        <th>ExpectedVAT</th>
        <th>ActualVAT</th>
        <th>ExpectedGrandTotal</th>
        <th>ActualGrandTotal</th>
        <th>Status</th>
        <th>RootCause</th>
        <th>ScreenshotFolder</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>
</body>
</html>`;

    const output = path.join(this.reportsDir, "PnL-Validation-Report.html");
    await fs.mkdir(this.reportsDir, { recursive: true });
    await fs.writeFile(output, html, "utf8");
    return output;
  }

  async writeWorkbook(results: ValidationResult[]): Promise<string> {
    const workbook = XLSX.utils.book_new();
    const rows = results.map((row) => ({
      OrderCode: row.orderCode,
      ExpectedSubtotal: row.expectedSubtotal,
      ActualSubtotal: row.actualSubtotal,
      ExpectedVAT: row.expectedVAT,
      ActualVAT: row.actualVAT,
      ExpectedGrandTotal: row.expectedGrandTotal,
      ActualGrandTotal: row.actualGrandTotal,
      Status: row.status,
      ScreenshotFolder: row.screenshotFolder,
      RootCause: row.rootCause,
    }));
    const sheet = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(workbook, sheet, "Validation");
    const output = path.join(this.reportsDir, "PnL-Validation-Report.xlsx");
    XLSX.writeFile(workbook, output);
    return output;
  }
}
