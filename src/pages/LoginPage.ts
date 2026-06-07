import type { Page } from "@playwright/test";

export class LoginPage {
  constructor(private readonly page: Page) {}

  async goto(baseUrl: string): Promise<void> {
    await this.page.goto(baseUrl.replace(/\/pos$/, "/login"), { waitUntil: "domcontentloaded" });
  }

  async login(username: string, password: string): Promise<void> {
    const inputs = this.page.locator("input");
    await inputs.nth(0).fill(username);
    await inputs.nth(1).fill(password);
    await this.page.getByRole("button").last().click();
    await this.page.waitForTimeout(4000);
  }

  private async chooseDefaultLocation(): Promise<void> {
    if (!this.page.url().includes("/setup/location")) return;
    await this.page.getByText("Default", { exact: false }).click().catch(() => {});
    await this.page.waitForTimeout(2500);
  }

  private async reuseOpenShift(): Promise<boolean> {
    const openShiftBanner = this.page.getByText(/Ca dang mo|Ca đang mở|dang mo|đang mở/i).first();
    const openShiftButton = this.page
      .locator("button")
      .filter({ hasText: /POS|dang mo|đang mở|Da mo|Đã mở/i })
      .last();

    if ((await openShiftBanner.count()) || (await openShiftButton.count())) {
      await openShiftButton.click({ force: true }).catch(() => {});
      await this.page.waitForTimeout(2500);
      return !this.page.url().includes("/setup/shift");
    }

    return false;
  }

  private async openNewShift(): Promise<void> {
    await this.page.locator("div").filter({ hasText: /^POS$/ }).last().click({ force: true }).catch(() => {});
    await this.page.waitForTimeout(500);
    await this.page.getByText("POS", { exact: false }).last().click({ force: true }).catch(() => {});
    await this.page.waitForTimeout(500);

    const openingCashInput = this.page.locator("input").last();
    if (await openingCashInput.count()) {
      await openingCashInput.fill("0").catch(() => {});
    }

    await this.page.getByRole("button", { name: /Mo ca|Mở ca/i }).click({ force: true }).catch(() => {});
    await this.page.waitForTimeout(5000);
  }

  async completeSetupIfNeeded(): Promise<void> {
    await this.chooseDefaultLocation();

    if (this.page.url().includes("/setup/shift")) {
      const reusedShift = await this.reuseOpenShift();
      if (!reusedShift && this.page.url().includes("/setup/shift")) {
        await this.openNewShift();
      }
    }

    if (!this.page.url().includes("/pos")) {
      await this.page.goto("https://fnb-pos.onexeos.com/pos", { waitUntil: "domcontentloaded" }).catch(() => {});
      await this.page.waitForTimeout(3000);
    }
  }
}
