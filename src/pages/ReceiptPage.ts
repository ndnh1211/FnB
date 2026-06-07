import type { Page } from "@playwright/test";

export class ReceiptPage {
  constructor(private readonly page: Page) {}

  async getOrderNumberFromReceipt(): Promise<string> {
    const text = await this.page.locator("body").innerText();
    const match = text.match(/#(SOO\d{8,})/);
    if (!match) throw new Error("Could not read order number from receipt page");
    return match[1];
  }
}
