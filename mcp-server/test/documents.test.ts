import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Bridge } from "../src/bridge.js";
import { Confirmations } from "../src/safety.js";
import { registerDocumentTools } from "../src/tools/documents.js";
import { TOKEN, fakeWorld, newHub, until } from "./helpers.js";

let dir: string;
let client: Client;
let calls: Array<{ cmd: string; args: any }>;
let backupsAtWrite: number;
let teardown: () => Promise<void>;
const backups = () => { try { return readdirSync(join(dir, "vtm")); } catch { return []; } };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "docs-"));
  calls = [];
  backupsAtWrite = -1;
  const hub = await newHub();
  const world = fakeWorld(hub.port, "vtm", (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "doc.get") {
      if (args.uuids.includes("missing")) throw Object.assign(new Error("No document"), { code: "NOT_FOUND" });
      return { documents: args.uuids.map((uuid: string) => ({ uuid, name: `n-${uuid}`, documentType: "Actor", type: "spc", folder: null, data: { old: true } })) };
    }
    backupsAtWrite = backups().length;
    return { results: [] };
  });
  await until(() => world.states.includes("connected"));
  const bridge = new Bridge({ port: hub.port, token: TOKEN, world: "vtm", spawnHub: () => {} });
  const server = new McpServer({ name: "t", version: "1" });
  registerDocumentTools(server, bridge, { backupDir: dir });
  client = new Client({ name: "t", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  teardown = async () => { await client.close(); bridge.close(); world.client.stop(); await hub.close(); rmSync(dir, { recursive: true, force: true }); };
});
afterEach(() => teardown());

async function call(name: string, args: object) {
  const r: any = await client.callTool({ name, arguments: args as any });
  return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text);
}
const writes = () => calls.filter((c) => !["doc.get", "doc.search"].includes(c.cmd)).map((c) => c.cmd);

test("delete previews first, then needs the matching token, and backs up before deleting", async () => {
  const preview = await call("foundry_delete", { uuids: ["a"] });
  expect(preview).toMatchObject({ confirmationRequired: true, documents: [{ uuid: "a", name: "n-a" }] });
  expect(writes()).toEqual([]);
  expect((await call("foundry_delete", { uuids: ["a", "b"], confirmationToken: preview.confirmationToken })).error).toContain("CONFIRMATION_MISMATCH");
  expect((await call("foundry_delete", { uuids: ["a"], confirmationToken: preview.confirmationToken })).error).toContain("CONFIRMATION_INVALID");
  expect(writes()).toEqual([]);

  const second = await call("foundry_delete", { uuids: ["a"] });
  const done = await call("foundry_delete", { uuids: ["a"], confirmationToken: second.confirmationToken });
  expect(writes()).toEqual(["doc.delete"]);
  expect(backupsAtWrite).toBe(1);
  expect(JSON.parse(readFileSync(done.backup, "utf8"))[0]).toMatchObject({ uuid: "a", data: { old: true } });
  expect(statSync(done.backup).mode & 0o777).toBe(0o600);
});

test("small updates run at once with a backup; bulk updates need confirmation", async () => {
  const one = (uuid: string) => ({ uuid, changes: { "system.hunger.value": 2 } });
  await call("foundry_update", { updates: [one("a")] });
  expect(writes()).toEqual(["doc.update"]);
  expect(backupsAtWrite).toBe(1);

  const updates = Array.from({ length: 11 }, (_, i) => one(`u${i}`));
  const preview = await call("foundry_update", { updates });
  expect(preview.confirmationRequired).toBe(true);
  expect(writes()).toHaveLength(1);
  await call("foundry_update", { updates, confirmationToken: preview.confirmationToken });
  expect(writes()).toHaveLength(2);
});

test("nothing is written when a target cannot be read for backup", async () => {
  expect((await call("foundry_update", { updates: [{ uuid: "missing", changes: { name: "x" } }] })).error).toContain("NOT_FOUND");
  expect(writes()).toEqual([]);
});

test("confirmation tokens expire and ignore key order", async () => {
  const c = new Confirmations(10);
  c.consume(c.issue({ a: 1, b: { c: 2, d: 3 } }), { b: { d: 3, c: 2 }, a: 1 });
  const stale = c.issue({ a: 1 });
  await new Promise((r) => setTimeout(r, 20));
  expect(() => c.consume(stale, { a: 1 })).toThrow(/expired/);
});
