export interface AppConfig {
  baseUrl: string;
  username: string;
  password: string;
  erpUrl?: string;
}

export interface OrderRow {
  OrderCode: string;
  Discount: number;
  Customer?: string;
  Notes?: string;
}

export interface ItemRow {
  OrderCode: string;
  SKU: string;
  Qty: number;
}

export interface ExpectedRow {
  OrderCode: string;
  ExpectedSubtotal: number;
  ExpectedVAT: number;
  ExpectedGrandTotal: number;
}

export interface OrderInput {
  orderCode: string;
  discount: number;
  customer?: string;
  notes?: string;
  items: Array<{ sku: string; qty: number; unitPrice?: number }>;
  expectedSubtotal: number;
  expectedVAT: number;
  expectedGrandTotal: number;
}

export interface ActualOrderMetrics {
  orderNumber: string;
  subtotal: number;
  discount: number;
  vat: number;
  grandTotal: number;
  paymentStatus: string;
  status: string;
}

export interface ValidationResult {
  orderCode: string;
  orderNumber: string;
  expectedSubtotal: number;
  actualSubtotal: number;
  expectedVAT: number;
  actualVAT: number;
  expectedGrandTotal: number;
  actualGrandTotal: number;
  expectedDiscount: number;
  actualDiscount: number;
  status: "PASS" | "FAIL";
  rootCause: string;
  screenshotFolder: string;
}

export interface RunContextOrder {
  orderCode: string;
  orderNumber: string;
  orderId: string;
  screenshotFolder: string;
}

export interface RunContext {
  generatedAt: string;
  configBaseUrl: string;
  dataFile: string;
  orders: RunContextOrder[];
}

export interface CatalogEntry {
  sku: string;
  name: string;
}

export interface BomSourceLine {
  level: number;
  spCode: string;
  spName: string;
  btpCode: string;
  btpName: string;
  qty: number;
  unit: string;
  componentType: string;
  componentCode: string;
  componentName: string;
  purchasePrice: number;
  purchaseUnit: string;
  conversionRate: number;
  unitPrice: number;
  usageQty: number;
  wasteRate: string;
}

export interface BomWorkbookData {
  sourceFile: string;
  bomSheetName: string;
  orderSheetName?: string;
  lines: BomSourceLine[];
  catalogProducts?: Array<{
    code: string;
    name: string;
    categoryName: string;
    mappingCode?: string;
    sellingPrice?: number;
    vatRate?: number;
    targetCost?: number;
  }>;
}

export type ProductKind = "RAW_MATERIAL" | "SEMI_FINISHED" | "FINISHED_GOOD";

export interface ProductSeed {
  code: string;
  sku: string;
  name: string;
  kind: ProductKind;
  uom: string;
  categoryName: string;
  purchaseCost?: number;
  sellingPrice?: number;
  sourceSheet: string;
}

export interface BomComponentSeed {
  componentCode: string;
  componentName: string;
  componentKind: "NL" | "BTP";
  quantity: number;
  uom: string;
  wasteRate: number;
  purchaseCost?: number;
  componentCost?: number;
}

export interface BomSeed {
  parentCode: string;
  parentName: string;
  parentKind: ProductKind;
  headerUom: string;
  totalCost?: number;
  components: BomComponentSeed[];
}

export interface BomImportDataset {
  sourceFile: string;
  bomSheetName: string;
  orderSheetName?: string;
  products: ProductSeed[];
  spItems: ProductSeed[];
  btpItems: ProductSeed[];
  nlItems: ProductSeed[];
  boms: BomSeed[];
}

export interface ErpSetupReport {
  categories: { created: string[]; existing: string[]; failed: Array<{ name: string; reason: string }> };
  suppliers: { created: string[]; existing: string[]; failed: Array<{ name: string; reason: string }> };
  products: { created: string[]; existing: string[]; failed: Array<{ code: string; reason: string }> };
  boms: { created: string[]; activated: string[]; existing: string[]; failed: Array<{ code: string; reason: string }> };
}
