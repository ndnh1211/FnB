import type { Page } from "@playwright/test";

export class PosPage {
  constructor(private readonly page: Page) {}

  async open(baseUrl: string): Promise<void> {
    await this.page.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await this.page.waitForTimeout(3500);
  }

  async chooseTakeaway(): Promise<void> {
    await this.page.getByText("Mang đi", { exact: false }).click({ force: true }).catch(() => {});
    await this.page.waitForTimeout(500);
  }

  async addItemFromSearch(searchTerm: string, fallbackNames: string[] = []): Promise<void> {
    const search = this.page.locator('input[placeholder*="Tìm"]');
    const candidates = [searchTerm, ...fallbackNames];

    for (const candidate of candidates) {
      if (await search.count()) {
        await search.first().fill(candidate);
        await this.page.waitForTimeout(800);
      }

      const directMatch = this.page.locator(`text=${candidate}`).first();
      if (await directMatch.count()) {
        await directMatch.click({ force: true });
        await this.page.waitForTimeout(800);
        await this.page.getByText(/Thêm vào đơn/i).last().click({ force: true });
        await this.page.waitForTimeout(800);
        return;
      }
    }

    throw new Error(`Could not find product card for ${searchTerm}`);
  }
}
