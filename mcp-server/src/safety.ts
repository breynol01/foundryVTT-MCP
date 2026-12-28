import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BridgeError } from "./bridge.js";
import { configDir } from "./config.js";

/** JSON with sorted keys, so a re-sent call matches its confirmation whatever its key order. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v ?? null)).join(",")}]`;
  if (!value || typeof value !== "object") return JSON.stringify(value) ?? "null";
  return `{${Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

/** Single-use tokens, each tied to one exact action. */
export class Confirmations {
  private readonly pending = new Map<string, { action: string; expiresAt: number }>();
  constructor(private readonly ttlMs = 15 * 60_000) {}

  issue(action: unknown): string {
    const token = randomUUID();
    this.pending.set(token, { action: stableStringify(action), expiresAt: Date.now() + this.ttlMs });
    return token;
  }

  consume(token: string, action: unknown): void {
    const entry = this.pending.get(token);
    this.pending.delete(token);
    if (!entry || entry.expiresAt < Date.now()) throw new BridgeError("CONFIRMATION_INVALID", "This confirmation token is unknown, used or expired. Call again without it for a new preview.");
    if (entry.action !== stableStringify(action)) throw new BridgeError("CONFIRMATION_MISMATCH", "The arguments differ from the ones that were previewed. Call again without the token.");
  }
}

/** Saves documents as they were before a change. Returns the file path. */
export function saveBackup(world: string, operation: string, documents: unknown, dir = join(configDir(), "backups")): string {
  const folder = join(dir, world.replace(/[^\w-]/g, "_"));
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, `${new Date().toISOString().replace(/[:.]/g, "-")}-${operation}-${randomUUID().slice(0, 8)}.json`);
  writeFileSync(file, JSON.stringify(documents, null, 2), { flag: "wx", mode: 0o600 });
  return file;
}

let last: Promise<unknown> = Promise.resolve();
/** Runs loads one after another: two at once would both find a document missing, and both create it. */
export function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = last.then(task, task);
  last = run.catch(() => {});
  return run;
}
