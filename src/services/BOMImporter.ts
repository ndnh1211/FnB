import type {
  BomComponentSeed,
  BomImportDataset,
  BomSeed,
  BomWorkbookData,
  BomSourceLine,
  ProductKind,
  ProductSeed,
} from "../types.js";

export interface BomImportPlan {
  spCodes: string[];
  btpCodes: string[];
  nlCodes: string[];
  nestedBtpCodes: string[];
}

function cleanCode(value: string): string {
  return String(value || "").replace(/\s+/g, "").trim().toUpperCase();
}

function cleanName(value: string): string {
  return String(value || "").replace(/^[\s\u2500-\u257f└├│]+/, "").trim();
}

function normalizeUom(value: string, fallback = ""): string {
  return String(value || fallback).trim();
}

function toPercent(value: string | number): number {
  if (typeof value === "number") return value;
  const parsed = Number(String(value || "").replace("%", "").trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

function categoryFor(kind: ProductKind, code: string): string {
  if (kind === "RAW_MATERIAL") return "Nguyên liệu";
  if (kind === "SEMI_FINISHED") return "Bán thành phẩm";
  return code.startsWith("AL") ? "Đồ uống có cồn" : "Món ăn";
}

function pushUniqueProduct(bucket: Map<string, ProductSeed>, seed: ProductSeed): void {
  const existing = bucket.get(seed.code);
  if (!existing) {
    bucket.set(seed.code, seed);
    return;
  }

  bucket.set(seed.code, {
    ...existing,
    name: existing.name || seed.name,
    uom: existing.uom || seed.uom,
    purchaseCost: existing.purchaseCost ?? seed.purchaseCost,
    sellingPrice: existing.sellingPrice ?? seed.sellingPrice,
  });
}

function seedFromLine(line: BomSourceLine, kind: ProductKind, code: string, name: string, uom: string, sourceSheet: string): ProductSeed {
  return {
    code,
    sku: code,
    name: cleanName(name),
    kind,
    uom: normalizeUom(uom),
    categoryName: categoryFor(kind, code),
    purchaseCost: kind === "RAW_MATERIAL" ? line.purchasePrice || undefined : undefined,
    sourceSheet,
  };
}

function seedFromCatalog(
  code: string,
  name: string,
  categoryName: string,
  sellingPrice: number | undefined,
  sourceSheet: string,
): ProductSeed {
  return {
    code,
    sku: code,
    name: cleanName(name),
    kind: "FINISHED_GOOD",
    uom: "",
    categoryName: categoryName || categoryFor("FINISHED_GOOD", code),
    sellingPrice,
    sourceSheet,
  };
}

function ensureBom(bucket: Map<string, BomSeed>, code: string, name: string, kind: ProductKind, headerUom: string, totalCost?: number): BomSeed {
  const existing = bucket.get(code);
  if (existing) {
    existing.headerUom = existing.headerUom || normalizeUom(headerUom);
    existing.totalCost = existing.totalCost ?? totalCost;
    return existing;
  }

  const created: BomSeed = {
    parentCode: code,
    parentName: cleanName(name),
    parentKind: kind,
    headerUom: normalizeUom(headerUom),
    totalCost,
    components: [],
  };
  bucket.set(code, created);
  return created;
}

function pushComponent(bom: BomSeed, component: BomComponentSeed): void {
  const existing = bom.components.find((item) => item.componentCode === component.componentCode);
  if (existing) {
    existing.quantity = component.quantity;
    existing.uom = component.uom;
    existing.wasteRate = component.wasteRate;
    existing.purchaseCost = component.purchaseCost ?? existing.purchaseCost;
    existing.componentCost = component.componentCost ?? existing.componentCost;
    return;
  }
  bom.components.push(component);
}

export class BOMImporter {
  static buildImportPlan(workbook: BomWorkbookData): BomImportPlan {
    const dataset = this.buildDataset(workbook);
    return {
      spCodes: dataset.spItems.map((item) => item.code),
      btpCodes: dataset.btpItems.map((item) => item.code),
      nlCodes: dataset.nlItems.map((item) => item.code),
      nestedBtpCodes: dataset.boms
        .flatMap((bom) => bom.components)
        .filter((item) => item.componentKind === "BTP")
        .map((item) => item.componentCode)
        .filter((value, index, all) => all.indexOf(value) === index),
    };
  }

  static buildDataset(workbook: BomWorkbookData): BomImportDataset {
    const products = new Map<string, ProductSeed>();
    const boms = new Map<string, BomSeed>();

    for (const line of workbook.lines) {
      const spCode = cleanCode(line.spCode);
      const btpCode = cleanCode(line.btpCode);
      const componentCode = cleanCode(line.componentCode);
      const componentType = cleanCode(line.componentType);
      const spName = cleanName(line.spName);
      const btpName = cleanName(line.btpName || line.componentName);
      const componentName = cleanName(line.componentName);

      if (!spCode) continue;

      pushUniqueProduct(
        products,
        seedFromLine(line, "FINISHED_GOOD", spCode, spName, line.level === 0 ? line.unit : "Phần", workbook.bomSheetName),
      );

      if (line.level === 0) {
        const totalCost = line.purchasePrice || line.unitPrice || undefined;
        ensureBom(boms, spCode, spName, "FINISHED_GOOD", line.unit, totalCost);
        continue;
      }

      if (!btpCode) continue;

      pushUniqueProduct(
        products,
        seedFromLine(line, "SEMI_FINISHED", btpCode, btpName, line.unit, workbook.bomSheetName),
      );

      if (componentType === "BTP" && componentCode === btpCode) {
        const spBom = ensureBom(boms, spCode, spName, "FINISHED_GOOD", "Phần", line.purchasePrice || line.unitPrice || undefined);
        pushComponent(spBom, {
          componentCode: btpCode,
          componentName: btpName,
          componentKind: "BTP",
          quantity: line.qty,
          uom: normalizeUom(line.unit),
          wasteRate: 0,
          componentCost: line.unitPrice || undefined,
        });
        ensureBom(boms, btpCode, btpName, "SEMI_FINISHED", line.unit, line.unitPrice || undefined);
        continue;
      }

      if (componentCode.startsWith("NL")) {
        pushUniqueProduct(
          products,
          seedFromLine(line, "RAW_MATERIAL", componentCode, componentName, line.unit || "Gr", workbook.bomSheetName),
        );
      } else if (componentCode.startsWith("BTP")) {
        pushUniqueProduct(
          products,
          seedFromLine(line, "SEMI_FINISHED", componentCode, componentName, line.unit, workbook.bomSheetName),
        );
      } else {
        continue;
      }

      const bom = ensureBom(boms, btpCode, btpName, "SEMI_FINISHED", line.unit, line.unitPrice || undefined);
      pushComponent(bom, {
        componentCode,
        componentName,
        componentKind: componentCode.startsWith("NL") ? "NL" : "BTP",
        quantity: line.usageQty || line.qty,
        uom: normalizeUom(line.unit),
        wasteRate: toPercent(line.wasteRate),
        purchaseCost: line.purchasePrice || undefined,
        componentCost: line.unitPrice || undefined,
      });
    }

    for (const catalogProduct of workbook.catalogProducts || []) {
      const code = cleanCode(catalogProduct.code);
      if (!code) continue;
      pushUniqueProduct(
        products,
        seedFromCatalog(
          code,
          catalogProduct.name,
          catalogProduct.categoryName || categoryFor("FINISHED_GOOD", code),
          catalogProduct.sellingPrice,
          workbook.orderSheetName || workbook.bomSheetName,
        ),
      );
    }

    const productList = [...products.values()].sort((a, b) => a.code.localeCompare(b.code));
    const bomList = [...boms.values()].sort((a, b) => a.parentCode.localeCompare(b.parentCode));

    return {
      sourceFile: workbook.sourceFile,
      bomSheetName: workbook.bomSheetName,
      orderSheetName: workbook.orderSheetName,
      products: productList,
      spItems: productList.filter((item) => item.kind === "FINISHED_GOOD"),
      btpItems: productList.filter((item) => item.kind === "SEMI_FINISHED"),
      nlItems: productList.filter((item) => item.kind === "RAW_MATERIAL"),
      boms: bomList,
    };
  }
}
