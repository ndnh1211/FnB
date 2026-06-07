import type { Page } from "@playwright/test";

export class PaymentPage {
  constructor(private readonly page: Page) {}

  async openPayment(): Promise<void> {
    await this.page.getByRole("button", { name: /Thanh toán/i }).last().click({ force: true });
    await this.page.waitForTimeout(2500);
  }

  async payInCash(): Promise<void> {
    const cashButton = this.page.getByRole("button", { name: "Tiền mặt" });
    if (await cashButton.count()) {
      await cashButton.first().click({ force: true }).catch(() => {});
      await this.page.waitForTimeout(200);
    }
    const exactButton = this.page.getByRole("button", { name: /Đúng/i });
    if (await exactButton.count()) {
      await exactButton.last().click({ force: true });
      await this.page.waitForTimeout(300);
    }
    await this.page.getByRole("button", { name: /Hoàn tất thanh toán/i }).last().click({ force: true });
    await this.page.waitForTimeout(5000);
  }
}
