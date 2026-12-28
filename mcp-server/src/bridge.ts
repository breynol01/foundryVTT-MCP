import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { HUB_VERSION, configDir, hubPort, loadToken } from "./config.js";
import { CLOSE, type WorldIdentity } from "./hub.js";

export class BridgeError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
  }
}

export interface HubStatus {
  hubVersion: number;
  worlds: WorldIdentity[];
}

interface BridgeOptions {
  /** World this server is pinned to. Without it, only reads are allowed. */
  world?: string;
  port?: number;
  token?: string;
  timeoutMs?: number;
  /** Starts the hub when nothing is listening. Replaced in tests. */
  spawnHub?: () => void;
}

function spawnHubProcess(): void {
  const log = openSync(join(configDir(), "hub.log"), "a", 0o600);
  const child = spawn(process.execPath, [fileURLToPath(new URL("./hub-main.js", import.meta.url))], {
    detached: true,
    stdio: ["ignore", "ignore", log],
  });
  child.on("error", (err) => console.error(`[foundry-mcp] could not start hub: ${err.message}`));
  child.unref();
  closeSync(log);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class Bridge {
  private socket?: WebSocket;
  private connecting?: Promise<WebSocket>;
  private seq = 0;
  private readonly waiting = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  readonly world?: string;
  /** Address of the Foundry server the pinned world was first reached at. */
  private origin?: string;

  constructor(private readonly options: BridgeOptions = {}) {
    this.world = options.world || undefined;
  }

  async status(): Promise<HubStatus> {
    return (await this.send("hub.status", {}, undefined)) as HubStatus;
  }

  async request<T = unknown>(cmd: string, args: Record<string, unknown> = {}, opts: { write?: boolean; timeoutMs?: number } = {}): Promise<T> {
    const world = await this.resolveWorld(opts.write === true);
    return (await this.send(cmd, args, world, opts.timeoutMs)) as T;
  }

  close(): void {
    this.socket?.close();
  }

  private async resolveWorld(write: boolean): Promise<string> {
    if (this.world) return this.world;
    const { worlds } = await this.status();
    if (write) {
      throw new BridgeError("WORLD_NOT_PINNED", `This server has no FOUNDRY_WORLD set, so it can only read. Connected worlds: ${worlds.map((w) => w.id).join(", ") || "none"}.`);
    }
    if (worlds.length === 1) return worlds[0].id;
    throw new BridgeError(
      "WORLD_NOT_CONNECTED",
      worlds.length ? `Several worlds are connected (${worlds.map((w) => w.id).join(", ")}); set FOUNDRY_WORLD to choose one.` : "No Foundry world is connected. Open the world as GM with the Foundry MCP module enabled and paired.",
    );
  }

  private async send(cmd: string, args: Record<string, unknown>, world?: string, timeoutMs = this.options.timeoutMs ?? 60_000): Promise<unknown> {
    const socket = await this.connect();
    const id = String(++this.seq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new BridgeError("TIMEOUT", `Foundry did not reply to ${cmd} within ${timeoutMs / 1000}s. If this was a write, check the document before retrying.`));
      }, timeoutMs);
      this.waiting.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ t: "req", id, cmd, args, world, origin: world ? this.origin : undefined }));
    });
  }

  private connect(): Promise<WebSocket> {
    if (this.socket?.readyState === WebSocket.OPEN) return Promise.resolve(this.socket);
    this.connecting ??= this.connectWithSpawn().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  private async connectWithSpawn(): Promise<WebSocket> {
    const token = this.options.token ?? loadToken();
    const spawnHub = this.options.spawnHub ?? spawnHubProcess;
    let spawned = false;
    let replaced = false;
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        const { socket, hubVersion } = await this.open(token);
        if (hubVersion < HUB_VERSION && !replaced) {
          replaced = true;
          socket.send(JSON.stringify({ t: "req", id: "0", cmd: "hub.shutdown" }));
          await sleep(300);
          spawned = false;
          continue;
        }
        this.adopt(socket);
        return socket;
      } catch (err) {
        if (err instanceof BridgeError) throw err;
        if (!spawned) {
          spawned = true;
          spawnHub();
        }
        await sleep(100);
      }
    }
    throw new BridgeError("HUB_UNAVAILABLE", `Could not start or reach the local hub. See ${join(configDir(), "hub.log")}.`);
  }

  private open(token: string): Promise<{ socket: WebSocket; hubVersion: number }> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${this.options.port ?? hubPort()}`, { maxPayload: 64 * 1024 * 1024, handshakeTimeout: 3_000 });
      socket.once("open", () => socket.send(JSON.stringify({ t: "hello", role: "session", token })));
      socket.once("message", (raw) => {
        socket.removeAllListeners("close");
        resolve({ socket, hubVersion: Number(JSON.parse(raw.toString()).hubVersion) || 0 });
      });
      socket.once("close", (code) =>
        reject(code === CLOSE.UNAUTHORIZED ? new BridgeError("UNAUTHORIZED", "The hub rejected this session's pairing token.") : new Error(`closed ${code}`)),
      );
      socket.on("error", reject);
    });
  }

  private adopt(socket: WebSocket): void {
    this.socket = socket;
    socket.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      const waiter = this.waiting.get(String(msg.id));
      if (msg.t !== "res" || !waiter) return;
      this.waiting.delete(String(msg.id));
      clearTimeout(waiter.timer);
      if (this.world && typeof msg.origin === "string") this.origin ??= msg.origin;
      if (msg.ok) waiter.resolve(msg.result);
      else waiter.reject(new BridgeError(msg.error?.code ?? "FOUNDRY_ERROR", msg.error?.message ?? "Unknown Foundry error"));
    });
    socket.on("close", () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      for (const [id, waiter] of this.waiting) {
        clearTimeout(waiter.timer);
        waiter.reject(new BridgeError("HUB_GONE", "The local hub closed before replying. If this was a write, check the document before retrying."));
        this.waiting.delete(id);
      }
    });
  }
}
