import { hubPort, loadToken } from "./config.js";
import { startHub } from "./hub.js";

const log = (msg: string) => console.error(`${new Date().toISOString()} ${msg}`);
const allowedOrigins = (process.env.FOUNDRY_ALLOWED_ORIGINS ?? "").split(",").map((v) => v.trim()).filter(Boolean);

try {
  const hub = await startHub({
    port: hubPort(),
    token: loadToken(),
    allowedOrigins,
    log,
    onIdle: () => setTimeout(() => process.exit(0), 100),
  });
  log(`hub listening on 127.0.0.1:${hub.port}`);
} catch (err) {
  // Another session won the race to start the hub; it will serve everyone.
  if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") process.exit(0);
  log(`hub failed to start: ${(err as Error).message}`);
  process.exit(1);
}
