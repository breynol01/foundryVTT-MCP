import { afterEach, expect, test } from "vitest";
import { Bridge } from "../src/bridge.js";
import { isAllowedOrigin, type Hub } from "../src/hub.js";
import { TOKEN, closeCode, fakeWorld, newHub, until } from "./helpers.js";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function hub(extra = {}): Promise<Hub> {
  const h = await newHub(extra);
  cleanup.push(() => h.close());
  return h;
}
function bridge(port: number, world?: string, extra = {}) {
  const b = new Bridge({ port, token: TOKEN, world, spawnHub: () => {}, ...extra });
  cleanup.push(() => b.close());
  return b;
}
function world(port: number, id: string, run: (cmd: string, args: any) => unknown = (cmd, args) => ({ id, cmd, args })) {
  const w = fakeWorld(port, id, run);
  cleanup.push(() => w.client.stop());
  return w;
}

test("origins: The Forge and localhost only", () => {
  for (const o of ["https://benjamin.forge-vtt.com", "https://forge-vtt.com", "http://localhost:30000"]) expect(isAllowedOrigin(o)).toBe(true);
  for (const o of ["https://evil.com", "http://x.forge-vtt.com", "https://forge-vtt.com.evil.com", "https://evilforge-vtt.com", "null"]) expect(isAllowedOrigin(o)).toBe(false);
});

test("rejects bad origins, bad tokens, silent peers, and web pages posing as sessions", async () => {
  const logs: string[] = [];
  const { port } = await hub({ helloTimeoutMs: 50, log: (m: string) => logs.push(m) });
  const session = { t: "hello", role: "session", token: TOKEN };
  expect(await closeCode(port, session, { Origin: "https://evil.com" })).toBe(401);
  expect(logs).toEqual(["refused origin: https://evil.com"]);
  expect(await closeCode(port, session, { Origin: "https://a.forge-vtt.com" })).toBe(4401);
  expect(await closeCode(port, { ...session, token: "nope" })).toBe(4401);
  expect(await closeCode(port, null)).toBe(4401);
  expect(await closeCode(port, session)).toBe(0);
});

test("module with a wrong token stops instead of retrying", async () => {
  const { port } = await hub();
  const w = fakeWorld(port, "vtm", () => 1, { token: "wrong" });
  cleanup.push(() => w.client.stop());
  await until(() => w.states.includes("unauthorized"));
  await new Promise((r) => setTimeout(r, 80));
  expect(w.states).toEqual(["unauthorized"]);
});

test("two sessions share one world without mixing replies", async () => {
  const { port } = await hub();
  const w = world(port, "vtm", async (_c, a) => { await new Promise((r) => setTimeout(r, a.wait)); return a.n; });
  await until(() => w.states.includes("connected"));
  const [a, b] = [bridge(port, "vtm"), bridge(port, "vtm")];
  expect(await Promise.all([a.request("x", { n: 1, wait: 30 }), b.request("x", { n: 2, wait: 1 }), a.request("x", { n: 3, wait: 5 })])).toEqual([1, 2, 3]);
});

test("a pinned session never reaches another world; unpinned sessions cannot write", async () => {
  const { port } = await hub();
  const calls: string[] = [];
  const w = world(port, "honkonomicon", (cmd) => calls.push(cmd));
  await until(() => w.states.includes("connected"));
  await expect(bridge(port, "vtm").request("doc.create", {}, { write: true })).rejects.toMatchObject({ code: "WORLD_NOT_CONNECTED" });
  await expect(bridge(port).request("doc.create", {}, { write: true })).rejects.toMatchObject({ code: "WORLD_NOT_PINNED" });
  expect(calls).toEqual([]);
  await bridge(port).request("world.info");
  expect(calls).toEqual(["world.info"]);
});

test("a newer GM tab replaces the old one, which does not fight back", async () => {
  const { port } = await hub();
  const first = world(port, "vtm", () => "first");
  await until(() => first.states.includes("connected"));
  const second = world(port, "vtm", () => "second");
  await until(() => first.states.includes("replaced") && second.states.includes("connected"));
  await new Promise((r) => setTimeout(r, 80));
  expect(await bridge(port, "vtm").request("x")).toBe("second");
});

test("module errors and mid-request disconnects are reported", async () => {
  const { port } = await hub();
  const w = world(port, "vtm", (cmd) => {
    if (cmd === "boom") throw Object.assign(new Error("bad data"), { code: "BAD" });
    return new Promise(() => {});
  });
  await until(() => w.states.includes("connected"));
  const b = bridge(port, "vtm");
  await expect(b.request("boom")).rejects.toMatchObject({ code: "BAD", message: "bad data" });
  const hanging = expect(b.request("hang")).rejects.toMatchObject({ code: "MODULE_GONE" });
  await new Promise((r) => setTimeout(r, 30));
  w.client.stop();
  await hanging;
  await expect(b.request("hang", {}, { timeoutMs: 30 })).rejects.toMatchObject({ code: "WORLD_NOT_CONNECTED" });
});

test("module and session both recover when the hub restarts", async () => {
  const first = await newHub();
  const w = world(first.port, "vtm", () => "ok");
  await until(() => w.states.includes("connected"));
  const b = bridge(first.port, "vtm");
  expect(await b.request("x")).toBe("ok");
  await first.close();
  await until(() => w.states.includes("disconnected"));
  await hub({ port: first.port });
  await until(() => w.states.filter((s) => s === "connected").length === 2);
  expect(await b.request("x")).toBe("ok");
});

test("hub reports idle once everyone leaves", async () => {
  let idle = false;
  const { port } = await hub({ idleMs: 30, onIdle: () => (idle = true) });
  const b = bridge(port);
  await b.status();
  await new Promise((r) => setTimeout(r, 60));
  expect(idle).toBe(false);
  b.close();
  await until(() => idle);
});
