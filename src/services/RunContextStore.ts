import fs from "node:fs/promises";
import type { RunContext } from "../types.js";

export class RunContextStore {
  constructor(private readonly filePath: string) {}

  async save(context: RunContext): Promise<void> {
    await fs.writeFile(this.filePath, JSON.stringify(context, null, 2), "utf8");
  }

  async load(): Promise<RunContext> {
    const raw = await fs.readFile(this.filePath, "utf8");
    return JSON.parse(raw) as RunContext;
  }
}
