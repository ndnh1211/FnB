import path from "node:path";
import type { Page } from "@playwright/test";
import { CartPage } from "../pages/CartPage.js";
import { LoginPage } from "../pages/LoginPage.js";
import { PosPage } from "../pages/PosPage.js";
import { ReceiptPage } from "../pages/ReceiptPage.js";
import { ScreenshotManager } from "../evidence/ScreenshotManager.js";
import type { AppConfig, CatalogEntry, OrderInput, RunContextOrder } from "../types.js";

export class OrderCreator {
  private readonly loginPage: LoginPage;
  private readonly posPage: PosPage;
  private readonly cartPage: CartPage;
  private readonly receiptPage: ReceiptPage;

  constructor(
    private readonly page: Page,
    private readonly config: AppConfig,
    private readonly catalog: Map<string, CatalogEntry>,
    private readonly screenshots: ScreenshotManager,
  ) {
    this.loginPage = new LoginPage(page);
    this.posPage = new PosPage(page);
    this.cartPage = new CartPage(page);
    this.receiptPage = new ReceiptPage(page);
  }

  async login(): Promise<void> {
    await this.loginPage.goto(this.config.baseUrl);
    await this.loginPage.login(this.config.username, this.config.password);
    await this.loginPage.completeSetupIfNeeded();
  }

  async createOrder(spec: OrderInput): Promise<RunContextOrder> {
    const folder = await this.screenshots.ensureOrderFolder(spec.orderCode);
    await this.posPage.open(this.config.baseUrl);
    await this.posPage.chooseTakeaway();

    for (const item of spec.items) {
      const catalogEntry = this.catalog.get(item.sku.trim().toUpperCase());
      const fallback = catalogEntry ? [catalogEntry.name] : [];
      for (let index = 0; index < item.qty; index += 1) {
        await this.posPage.addItemFromSearch(item.sku, fallback);
      }
    }

    await this.cartPage.applyDiscount(spec.discount);
    await this.screenshots.capture(this.page, folder, "cart.png");
    await this.cartPage.saveDraft();
    await this.cartPage.confirmAndSendKitchen();
    const orderNumber = await this.receiptPage.getOrderNumberFromReceipt();

    return {
      orderCode: spec.orderCode,
      orderNumber,
      orderId: "",
      screenshotFolder: folder.replace(/\\/g, "/"),
    };
  }

  static receiptFileFor(folder: string): string {
    return path.join(folder, "receipt.png").replace(/\\/g, "/");
  }
}
