import { timingSafeEqual } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { HUB_VERSION } from "./config.js";

/** Close codes the peers act on. */
export const CLOSE = { UNAUTHORIZED: 4401, REPLACED: 4409, SHUTDOWN: 4410, WORLD_IN_USE: 4411 } as const;

export interface WorldIdentity {
  id: string;
  title: string;
  system: string;
  systemVersion: string;
  coreVersion: string;
  moduleVersion: string;
  user: string;
}

interface HubOptions {
  port: number;
  token: string;
  allowedOrigins?: string[];
  idleMs?: number;
  helloTimeoutMs?: number;
  pingMs?: number;
  onIdle?: () => void;
  log?: (msg: string) => void;
}

interface Pending {
  session: WebSocket;
  clientId: string;
  module: WebSocket;
}

export interface Hub {
  port: number;
  close: () => Promise<void>;
}

/** The Forge's game hosts, plus locally hosted Foundry. */
export function isAllowedOrigin(origin: string, extra: string[] = []): boolean {
  if (extra.includes(origin)) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return true;
  return url.protocol === "https:" && (url.hostname === "forge-vtt.com" || url.hostname.endsWith(".forge-vtt.com"));
}

function sameToken(a: unknown, b: string): boolean {
  if (typeof a !== "string") return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Relay between MCP sessions and the Foundry module(s) running in a GM's browser. Requests are
 * routed by world id; the hub never interprets document data.
 */
export function startHub(options: HubOptions): Promise<Hub> {
  const { token, allowedOrigins = [], idleMs = 30 * 60_000, helloTimeoutMs = 5_000, pingMs = 30_000 } = options;
  const log = options.log ?? (() => {});
  const modules = new Map<string, { socket: WebSocket; world: WorldIdentity; origin: string }>();
  const pending = new Map<string, Pending>();
  const alive = new WeakSet<WebSocket>();
  let seq = 0;
  let idleTimer: NodeJS.Timeout | undefined;

  const wss = new WebSocketServer({
    host: "127.0.0.1",
    port: options.port,
    maxPayload: 64 * 1024 * 1024,
    verifyClient: ({ origin }: { origin?: string }) => {
      const allowed = !origin || isAllowedOrigin(origin, allowedOrigins);
      if (!allowed) log(`refused origin: ${origin}`);
      return allowed;
    },
  });

  const send = (socket: WebSocket, msg: unknown) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
  };

  const armIdle = () => {
    clearTimeout(idleTimer);
    if (wss.clients.size === 0) {
      idleTimer = setTimeout(() => {
        log("idle, exiting");
        options.onIdle?.();
      }, idleMs);
      idleTimer.unref();
    }
  };

  const failPendingFor = (gone: WebSocket) => {
    for (const [id, p] of pending) {
      if (p.module === gone) {
        pending.delete(id);
        send(p.session, {
          t: "res",
          id: p.clientId,
          ok: false,
          error: { code: "MODULE_GONE", message: "Foundry disconnected before replying. The change may or may not have been made; read the document before retrying." },
        });
      } else if (p.session === gone) {
        pending.delete(id);
      }
    }
  };

  const onRequest = (socket: WebSocket, msg: Record<string, unknown>) => {
    const clientId = String(msg.id);
    const fail = (code: string, message: string) => send(socket, { t: "res", id: clientId, ok: false, error: { code, message } });

    if (msg.cmd === "hub.status") {
      send(socket, { t: "res", id: clientId, ok: true, result: { hubVersion: HUB_VERSION, worlds: [...modules.values()].map((m) => m.world) } });
      return;
    }
    if (msg.cmd === "hub.shutdown") {
      log("shutdown requested by a newer session");
      for (const client of wss.clients) client.close(CLOSE.SHUTDOWN, "hub restarting");
      options.onIdle?.();
      return;
    }

    const world = typeof msg.world === "string" ? msg.world : "";
    const target = modules.get(world);
    if (!target) {
      const open = [...modules.keys()].join(", ") || "none";
      fail("WORLD_NOT_CONNECTED", `World "${world}" is not connected. Connected worlds: ${open}.`);
      return;
    }
    // Two servers can hold a world with the same id. A session stays with the one it first reached.
    if (typeof msg.origin === "string" && msg.origin !== target.origin) {
      fail("WORLD_MOVED", `World "${world}" is now connected from ${target.origin || "another program"}, not ${msg.origin}. Nothing was sent. If that is intended, restart this MCP session.`);
      return;
    }
    const id = String(++seq);
    pending.set(id, { session: socket, clientId, module: target.socket });
    send(target.socket, { t: "req", id, cmd: msg.cmd, args: msg.args ?? {} });
  };

  wss.on("connection", (socket, req) => {
    clearTimeout(idleTimer);
    const origin = req.headers.origin ?? "";
    const fromBrowser = Boolean(origin);
    let role: "module" | "session" | undefined;
    let worldId = "";
    alive.add(socket);

    const helloTimer = setTimeout(() => socket.close(CLOSE.UNAUTHORIZED, "no hello"), helloTimeoutMs);
    socket.on("pong", () => alive.add(socket));
    socket.on("error", (err) => log(`socket error: ${err.message}`));

    socket.on("message", (raw) => {
      let msg: Record<string, any>;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        socket.close(1003, "invalid JSON");
        return;
      }
      if (!msg || typeof msg !== "object") {
        socket.close(1003, "not an object");
        return;
      }

      if (!role) {
        clearTimeout(helloTimer);
        // A web page may only ever act as a module; sessions are local processes without an Origin.
        const roleOk = msg.role === "module" || (msg.role === "session" && !fromBrowser);
        if (msg.t !== "hello" || !roleOk || !sameToken(msg.token, token)) {
          log(`rejected connection (origin ${req.headers.origin ?? "none"})`);
          socket.close(CLOSE.UNAUTHORIZED, "unauthorized");
          return;
        }
        if (msg.role === "module") {
          if (typeof msg.world?.id !== "string" || !msg.world.id) {
            socket.close(1008, "missing world");
            return;
          }
          worldId = msg.world.id;
          const previous = modules.get(worldId);
          if (previous && previous.origin !== origin) {
            log(`refused a second "${worldId}" from ${origin || "a program"}: ${previous.origin} is connected`);
            socket.close(CLOSE.WORLD_IN_USE, "a world with this id is connected from another address");
            return;
          }
          modules.set(worldId, { socket, world: msg.world, origin });
          previous?.socket.close(CLOSE.REPLACED, "another GM tab took over");
          log(`world connected: ${worldId}`);
        }
        role = msg.role;
        send(socket, { t: "welcome", hubVersion: HUB_VERSION });
        return;
      }

      if (role === "session" && msg.t === "req") {
        onRequest(socket, msg);
      } else if (role === "module" && msg.t === "res") {
        const p = pending.get(String(msg.id));
        if (!p || p.module !== socket) return;
        pending.delete(String(msg.id));
        send(p.session, { t: "res", id: p.clientId, ok: msg.ok === true, result: msg.result, error: msg.error, origin });
      }
    });

    socket.on("close", () => {
      clearTimeout(helloTimer);
      if (modules.get(worldId)?.socket === socket) {
        modules.delete(worldId);
        log(`world disconnected: ${worldId}`);
      }
      failPendingFor(socket);
      armIdle();
    });
  });

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (!alive.has(client)) {
        client.terminate();
        continue;
      }
      alive.delete(client);
      client.ping();
    }
  }, pingMs);
  heartbeat.unref();

  return new Promise((resolve, reject) => {
    wss.once("error", reject);
    wss.once("listening", () => {
      wss.off("error", reject);
      wss.on("error", (err) => log(`server error: ${err.message}`));
      armIdle();
      resolve({
        port: (wss.address() as { port: number }).port,
        close: () =>
          new Promise<void>((done) => {
            clearInterval(heartbeat);
            clearTimeout(idleTimer);
            for (const client of wss.clients) client.terminate();
            wss.close(() => done());
          }),
      });
    });
  });
}
