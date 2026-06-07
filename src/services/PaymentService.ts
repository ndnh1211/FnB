import type { Page } from "@playwright/test";
import { PaymentPage } from "../pages/PaymentPage.js";
import { ScreenshotManager } from "../evidence/ScreenshotManager.js";

export class PaymentService {
  private readonly paymentPage: PaymentPage;

  constructor(
    private readonly page: Page,
    private readonly baseUrl: string,
    private readonly screenshots: ScreenshotManager,
  ) {
    this.paymentPage = new PaymentPage(page);
  }

  async processKitchen(orderNumber: string): Promise<void> {
    await this.page.goto(this.baseUrl.replace(/\/pos$/, "/kds"), { waitUntil: "domcontentloaded" });
    await this.page.waitForTimeout(4000);

    const startBlock = this.page.locator("div").filter({ hasText: new RegExp(`#${orderNumber}`) }).filter({
      has: this.page.getByRole("button", { name: "Bắt đầu" }),
    }).first();
    if (await startBlock.count()) {
      await startBlock.getByRole("button", { name: "Bắt đầu" }).click({ force: true });
      await this.page.waitForTimeout(2500);
    }

    for (const label of [/Hoàn thành/i, /Xong/i, /Sẵn sàng/i]) {
      const finishBlock = this.page.locator("div").filter({ hasText: new RegExp(`#${orderNumber}`) }).filter({
        has: this.page.getByRole("button", { name: label }),
      }).first();
      if (await finishBlock.count()) {
        await finishBlock.getByRole("button", { name: label }).click({ force: true });
        await this.page.waitForTimeout(2500);
        break;
      }
    }
  }

  async payOrder(orderId: string, orderNumber: string, screenshotFolder: string): Promise<void> {
    await this.page.goto(this.baseUrl.replace(/\/pos$/, `/orders/${orderId}`), { waitUntil: "domcontentloaded" });
    await this.page.waitForTimeout(3000);
    await this.screenshots.capture(this.page, screenshotFolder, "summary.png");
    await this.paymentPage.openPayment();
    await this.screenshots.capture(this.page, screenshotFolder, "payment.png");
    await this.paymentPage.payInCash();
    await this.screenshots.capture(this.page, screenshotFolder, "receipt.png");
  }
}
