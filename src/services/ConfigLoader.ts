import fs from "node:fs/promises";
import type { AppConfig } from "../types.js";

export class ConfigLoader {
  static async load(filePath: string): Promise<AppConfig> {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw) as AppConfig;
  }
}
