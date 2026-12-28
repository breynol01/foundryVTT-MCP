import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Bridge } from "../bridge.js";
import { guarded } from "./result.js";

export function registerWorldTools(server: McpServer, bridge: Bridge): void {
  server.tool(
    "foundry_status",
    "Check the live connection to Foundry VTT: which worlds are connected, and which world this server is pinned to. Use first when any other Foundry tool fails.",
    {},
    () =>
      guarded(async () => {
        const { worlds } = await bridge.status();
        const pinned = bridge.world ?? null;
        return {
          pinnedWorld: pinned,
          ready: pinned ? worlds.some((w) => w.id === pinned) : false,
          connectedWorlds: worlds,
          hint: worlds.length ? undefined : "No world is connected. Open the world as GM in a browser on this Mac, with the Foundry MCP module enabled and its pairing token set.",
        };
      }),
  );

  server.tool(
    "foundry_world_info",
    "Describe the connected Foundry world: game system and versions, document counts, folders, compendium packs, users, active modules, document subtypes and (for WoD5e) valid attribute, skill and Discipline keys.",
    {},
    () =>
      guarded(async () => {
        const [info, schema] = await Promise.all([bridge.request<object>("world.info"), bridge.request<object>("world.schema")]);
        return { ...info, schema };
      }),
  );
}
