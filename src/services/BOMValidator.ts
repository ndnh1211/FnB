import type { BomImportDataset, BomWorkbookData } from "../types.js";
import { BOMImporter } from "./BOMImporter.js";

export interface BomValidationSummary {
  spCount: number;
  btpCount: number;
  nlCount: number;
  nestedBtpCount: number;
  lineCount: number;
  bomCount: number;
}

function cleanCode(value: string): string {
  return String(value || "").replace(/\s+/g, "").trim().toUpperCase();
}

export class BOMValidator {
  static summarize(workbook: BomWorkbookData): BomValidationSummary {
    const dataset = BOMImporter.buildDataset(workbook);
    return this.summarizeDataset(dataset, workbook.lines.length);
  }

  static summarizeDataset(dataset: BomImportDataset, lineCount = 0): BomValidationSummary {
    const nestedBtp = new Set(
      dataset.boms
        .flatMap((bom) => bom.components)
        .filter((component) => component.componentKind === "BTP")
        .map((component) => cleanCode(component.componentCode)),
    );

    return {
      spCount: dataset.spItems.length,
      btpCount: dataset.btpItems.length,
      nlCount: dataset.nlItems.length,
      nestedBtpCount: nestedBtp.size,
      lineCount,
      bomCount: dataset.boms.length,
    };
  }
}
