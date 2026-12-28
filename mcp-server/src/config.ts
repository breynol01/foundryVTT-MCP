import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const HUB_VERSION = 2;
export const DEFAULT_PORT = 31416;

export function configDir(): string {
  return process.env.FOUNDRY_MCP_HOME || join(homedir(), ".config", "foundry-mcp");
}

export function hubPort(): number {
  const parsed = Number.parseInt(process.env.FOUNDRY_HUB_PORT ?? "", 10);
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65536 ? parsed : DEFAULT_PORT;
}

/**
 * Pairing token shared by the hub, the MCP sessions and the Foundry module. Created on first use,
 * readable only by the current user. The exclusive create means two processes starting together
 * agree on one token.
 */
export function loadToken(dir: string = configDir()): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "token");
  try {
    writeFileSync(file, randomBytes(24).toString("base64url") + "\n", { flag: "wx", mode: 0o600 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
  const token = readFileSync(file, "utf8").trim();
  if (!token) throw new Error(`Pairing token file is empty: ${file}. Delete it to generate a new one.`);
  return token;
}
