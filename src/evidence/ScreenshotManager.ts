import fs from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";

export class ScreenshotManager {
  constructor(private readonly baseDir: string) {}

  async ensureBase(): Promise<void> {
    await fs.mkdir(this.baseDir, { recursive: true });
  }

  async ensureOrderFolder(orderCode: string): Promise<string> {
    const folder = path.join(this.baseDir, orderCode);
    await fs.mkdir(folder, { recursive: true });
    return folder;
  }

  async capture(page: Page, folder: string, fileName: string): Promise<string> {
    const fullPath = path.join(folder, fileName);
    await page.screenshot({ path: fullPath, fullPage: true });
    return fullPath.replace(/\\/g, "/");
  }
}
