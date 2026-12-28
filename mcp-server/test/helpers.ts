import { WebSocket } from "ws";
// @ts-ignore plain JS module shipped to Foundry
import { BridgeClient } from "../../foundry-mcp/scripts/bridge.js";
import { startHub } from "../src/hub.js";

export const TOKEN = "test-token";
export const newHub = (extra = {}) => startHub({ port: 0, token: TOKEN, ...extra });

export function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const tick = () => (check() ? resolve() : Date.now() > end ? reject(new Error("condition not met")) : setTimeout(tick, 5));
    tick();
  });
}

export function fakeWorld(port: number, id: string, run: (cmd: string, args: any) => unknown, extra = {}) {
  const states: string[] = [];
  const client = new BridgeClient({
    url: `ws://127.0.0.1:${port}`,
    token: TOKEN,
    world: { id, title: id, system: "wod5e", systemVersion: "5.3.29", coreVersion: "14.368", moduleVersion: "0.1.0", user: "GM" },
    run,
    WebSocketImpl: WebSocket,
    minDelay: 20,
    onState: (s: string) => states.push(s),
    ...extra,
  });
  client.start();
  return { client, states };
}

export function closeCode(port: number, hello: object | null, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve) => {
    const s = new WebSocket(`ws://127.0.0.1:${port}`, { headers });
    s.on("open", () => hello && s.send(JSON.stringify(hello)));
    s.on("close", (code) => resolve(code));
    s.on("unexpected-response", (_r, res) => resolve(res.statusCode ?? 0));
    s.on("error", () => {});
    s.on("message", () => { resolve(0); s.close(); });
  });
}
