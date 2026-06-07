import type { Page } from "@playwright/test";

export class CartPage {
  constructor(private readonly page: Page) {}

  async applyDiscount(discount: number): Promise<void> {
    if (!discount) return;
    await this.page.getByText(/Thêm giảm đơn hàng/i).click({ force: true });
    await this.page.waitForTimeout(500);
    await this.page.getByText(/^đ$/i).click({ force: true }).catch(() => {});
    await this.page.waitForTimeout(200);
    const inputs = this.page.locator("input");
    const target = inputs.nth((await inputs.count()) - 1);
    await target.click({ force: true });
    await this.page.keyboard.press("Control+A");
    await this.page.keyboard.press("Backspace");
    await this.page.keyboard.type(String(discount));
    await this.page.waitForTimeout(200);
    await this.page.getByText(/^Lưu$/).last().click({ force: true });
    await this.page.waitForTimeout(800);
  }

  async saveDraft(): Promise<void> {
    await this.page.getByText(/Lưu vào đơn/i).last().click({ force: true });
    await this.page.waitForTimeout(2500);
  }

  async confirmAndSendKitchen(): Promise<void> {
    await this.page.getByRole("button", { name: "Xác nhận đơn" }).last().click({ force: true });
    await this.page.waitForTimeout(1000);
    await this.page.getByRole("button", { name: "Xác nhận" }).last().click({ force: true });
    await this.page.waitForTimeout(2500);
    await this.page.getByRole("button", { name: /Gửi bếp/i }).last().click({ force: true });
    await this.page.waitForTimeout(1000);
    await this.page.getByRole("button", { name: "Xác nhận" }).last().click({ force: true });
    await this.page.waitForTimeout(3000);
  }
}
