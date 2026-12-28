import { runCommand } from "./commands.js";

const UNAUTHORIZED = 4401;
const REPLACED = 4409;

/** Keeps one outgoing WebSocket to the MCP hub on the GM's computer. */
export class BridgeClient {
  constructor({ url, token, world, run = runCommand, onState = () => {}, WebSocketImpl = globalThis.WebSocket, minDelay = 1000, maxDelay = 30000 }) {
    Object.assign(this, { url, token, world, run, onState, WebSocketImpl, minDelay, maxDelay });
    this.delay = minDelay;
    this.state = "stopped";
  }

  setState(state) {
    if (state === this.state) return;
    this.state = state;
    this.onState(state);
  }

  start() {
    this.stopped = false;
    this.open();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.socket?.close();
    this.setState("stopped");
  }

  open() {
    let socket;
    try {
      socket = new this.WebSocketImpl(this.url);
    } catch (error) {
      // A malformed URL, or a page policy that forbids the connection. Retrying cannot help.
      console.error("Foundry MCP: cannot open the bridge connection:", error);
      this.setState("blocked");
      return;
    }
    this.socket = socket;
    socket.addEventListener("open", () => socket.send(JSON.stringify({ t: "hello", role: "module", token: this.token, world: this.world })));
    socket.addEventListener("message", (event) => this.onMessage(socket, event));
    socket.addEventListener("close", (event) => {
      if (this.stopped || socket !== this.socket) return;
      if (event.code === UNAUTHORIZED) return this.setState("unauthorized");
      if (event.code === REPLACED) return this.setState("replaced");
      this.setState("disconnected");
      this.timer = setTimeout(() => this.open(), this.delay);
      this.delay = Math.min(this.delay * 2, this.maxDelay);
    });
  }

  async onMessage(socket, event) {
    const msg = JSON.parse(event.data);
    if (msg.t === "welcome") {
      this.delay = this.minDelay;
      this.setState("connected");
      return;
    }
    if (msg.t !== "req") return;
    let reply;
    try {
      reply = { ok: true, result: await this.run(msg.cmd, msg.args) };
    } catch (error) {
      console.error(`Foundry MCP: ${msg.cmd} failed:`, error);
      reply = { ok: false, error: { code: error.code ?? "FOUNDRY_ERROR", message: error.message } };
    }
    if (socket.readyState === 1) socket.send(JSON.stringify({ t: "res", id: msg.id, ...reply }));
  }
}
