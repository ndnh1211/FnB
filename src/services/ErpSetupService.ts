import { BOMImporter } from "./BOMImporter.js";
import { OnexApiClient, type OnexBom, type OnexCategory, type OnexProduct, type OnexSupplier } from "./OnexApiClient.js";
import type { BomImportDataset, BomSeed, BomWorkbookData, ErpSetupReport } from "../types.js";

function normalizeCode(value: string): string {
  return String(value || "").replace(/\s+/g, "").trim().toUpperCase();
}

function bomName(code: string, name: string): string {
  return `${code} - ${name}`;
}

export class ErpSetupService {
  constructor(private readonly api: OnexApiClient) {}

  async setupFromWorkbook(workbook: BomWorkbookData): Promise<{ dataset: BomImportDataset; report: ErpSetupReport }> {
    const dataset = BOMImporter.buildDataset(workbook);
    const report: ErpSetupReport = {
      categories: { created: [], existing: [], failed: [] },
      suppliers: { created: [], existing: [], failed: [] },
      products: { created: [], existing: [], failed: [] },
      boms: { created: [], activated: [], existing: [], failed: [] },
    };

    const categories = await this.ensureCategories(dataset, report);
    await this.ensureDefaultSupplier(report);
    const products = await this.ensureProducts(dataset, categories, report);
    await this.ensureBoms(dataset, products, report);

    return { dataset, report };
  }

  private async ensureCategories(dataset: BomImportDataset, report: ErpSetupReport): Promise<Map<string, OnexCategory>> {
    const existing = await this.api.listCategories();
    const byName = new Map(existing.map((item) => [item.name, item]));
    const names = [...new Set(dataset.products.map((item) => item.categoryName))];

    for (const name of names) {
      if (byName.has(name)) {
        report.categories.existing.push(name);
        continue;
      }
      try {
        const created = await this.api.createCategory(name);
        byName.set(name, created);
        report.categories.created.push(name);
      } catch (error) {
        report.categories.failed.push({ name, reason: error instanceof Error ? error.message : String(error) });
      }
    }

    return byName;
  }

  private async ensureDefaultSupplier(report: ErpSetupReport): Promise<OnexSupplier | null> {
    const target = "Default F&B Supplier";
    const suppliers = await this.api.listSuppliers();
    const existing = suppliers.find((item) => item.name === target);
    if (existing) {
      report.suppliers.existing.push(target);
      return existing;
    }

    try {
      const created = await this.api.createSupplier(target);
      report.suppliers.created.push(target);
      return created;
    } catch (error) {
      report.suppliers.failed.push({ name: target, reason: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  private async ensureProducts(
    dataset: BomImportDataset,
    categories: Map<string, OnexCategory>,
    report: ErpSetupReport,
  ): Promise<Map<string, OnexProduct>> {
    const existing = await this.api.listProducts();
    const byCode = new Map(existing.map((item) => [normalizeCode(item.sku), item]));

    for (const item of dataset.products) {
      if (byCode.has(item.code)) {
        report.products.existing.push(item.code);
        continue;
      }
      const category = categories.get(item.categoryName);
      if (!category) {
        report.products.failed.push({ code: item.code, reason: `Missing category: ${item.categoryName}` });
        continue;
      }
      try {
        const created = await this.api.createProduct(item, category.id);
        byCode.set(item.code, created);
        report.products.created.push(item.code);
      } catch (error) {
        report.products.failed.push({ code: item.code, reason: error instanceof Error ? error.message : String(error) });
      }
    }

    return byCode;
  }

  private async ensureBoms(
    dataset: BomImportDataset,
    products: Map<string, OnexProduct>,
    report: ErpSetupReport,
  ): Promise<void> {
    const existingBoms = await this.api.listBoms();
    const bomByVariantId = new Map(existingBoms.map((item) => [item.variant_id, item]));
    const seedProducts = new Map(dataset.products.map((item) => [item.code, item]));

    for (const bom of dataset.boms) {
      const product = products.get(bom.parentCode);
      const variant = product?.variants?.[0];
      if (!variant?.id) {
        report.boms.failed.push({ code: bom.parentCode, reason: "Missing product variant" });
        continue;
      }

      const existing = bomByVariantId.get(variant.id);
      if (existing) {
        report.boms.existing.push(bom.parentCode);
        if (existing.status === "DRAFT") {
          await this.tryActivate(existing, bom.parentCode, report);
        }
        continue;
      }

      const lines = this.mapBomLines(bom, products, seedProducts, report);
      if (!lines) continue;

      try {
        const response = await this.api.createBom(variant.id, bomName(bom.parentCode, bom.parentName), bom.headerUom, lines);
        const createdId = response?.data?.bom_header?.id || response?.data?.id || response?.id;
        report.boms.created.push(bom.parentCode);
        if (createdId) {
          await this.tryActivate({ id: createdId, variant_id: variant.id, status: "DRAFT", bom_name: bomName(bom.parentCode, bom.parentName) }, bom.parentCode, report);
          bomByVariantId.set(variant.id, { id: createdId, variant_id: variant.id, status: "ACTIVE", bom_name: bomName(bom.parentCode, bom.parentName) });
        }
      } catch (error) {
        report.boms.failed.push({ code: bom.parentCode, reason: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  private mapBomLines(
    bom: BomSeed,
    products: Map<string, OnexProduct>,
    seedProducts: Map<string, BomImportDataset["products"][number]>,
    report: ErpSetupReport,
  ): Array<{ component_variant_id: string; quantity: number; scrap_rate: number; require_full: boolean; uom: string }> | null {
    const lines = [];
    for (const component of bom.components) {
      const product = products.get(component.componentCode);
      const variant = product?.variants?.[0];
      const seed = seedProducts.get(component.componentCode);
      if (!variant?.id) {
        report.boms.failed.push({ code: bom.parentCode, reason: `Missing component variant: ${component.componentCode}` });
        return null;
      }
      const uom = component.uom || seed?.uom || variant.unit?.name || "";
      if (!uom) {
        report.boms.failed.push({ code: bom.parentCode, reason: `Missing UOM for component: ${component.componentCode}` });
        return null;
      }
      lines.push({
        component_variant_id: variant.id,
        quantity: component.quantity,
        scrap_rate: component.wasteRate,
        require_full: false,
        uom,
      });
    }
    return lines;
  }

  private async tryActivate(bom: OnexBom, code: string, report: ErpSetupReport): Promise<void> {
    try {
      await this.api.activateBom(bom.id);
      report.boms.activated.push(code);
    } catch (error) {
      report.boms.failed.push({ code, reason: error instanceof Error ? error.message : String(error) });
    }
  }
}
