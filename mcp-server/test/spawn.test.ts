import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, test } from "vitest";

const dist = new URL("../dist/", import.meta.url).pathname;
const freePort = () => new Promise<number>((resolve) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as any; s.close(() => resolve(port)); }); });

test("two built servers started together share one spawned hub and token", async () => {
  expect(existsSync(join(dist, "hub-main.js")), "run npm run build first").toBe(true);
  const home = mkdtempSync(join(tmpdir(), "foundry-mcp-"));
  const env = { PATH: process.env.PATH!, FOUNDRY_MCP_HOME: home, FOUNDRY_HUB_PORT: String(await freePort()), FOUNDRY_WORLD: "vtm", VAULT_PATH: home };
  const clients = [0, 1].map(() => new Client({ name: "t", version: "1" }));
  try {
    await Promise.all(clients.map((c) => c.connect(new StdioClientTransport({ command: process.execPath, args: [join(dist, "server.js")], env, stderr: "ignore" }))));
    const replies = await Promise.all(clients.map((c) => c.callTool({ name: "foundry_status", arguments: {} })));
    for (const r of replies) expect(JSON.parse((r.content as any)[0].text)).toMatchObject({ pinnedWorld: "vtm", ready: false, connectedWorlds: [] });
    expect(statSync(join(home, "token")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(home, "hub.log"), "utf8").match(/listening/g)).toHaveLength(1);
  } finally {
    await Promise.all(clients.map((c) => c.close()));
    // Stop the detached hub through its own protocol.
    const stop = `import("${dist}../node_modules/ws/wrapper.mjs").then(({WebSocket})=>{const s=new WebSocket("ws://127.0.0.1:${env.FOUNDRY_HUB_PORT}");s.on("open",()=>s.send(JSON.stringify({t:"hello",role:"session",token:${JSON.stringify(readFileSync(join(home, "token"), "utf8").trim())}})));s.on("message",()=>s.send(JSON.stringify({t:"req",id:1,cmd:"hub.shutdown"})));s.on("close",()=>process.exit(0))})`;
    await new Promise((r) => spawn(process.execPath, ["-e", stop]).on("exit", r));
    rmSync(home, { recursive: true, force: true });
  }
}, 20_000);
