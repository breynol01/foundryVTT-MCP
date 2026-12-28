import { BridgeClient } from "./bridge.js";
import { onClanAdded, onClanRemoved } from "./clan-disciplines.js";
import { onRenderActorSheet } from "./picker.js";
import { onPreUpdateActor, onUpdateActor } from "./powers.js";
import { onPredatorCreating, onPredatorRemoved } from "./predator.js";
import { addTooltips, onDefinitionChanged, onRenderWindow, refreshTerms } from "./tooltips.js";

const MODULE_ID = "foundry-mcp";
const DEFAULT_URL = "ws://127.0.0.1:31416";
let client = null;

const MESSAGES = {
  connected: ["info", "Foundry MCP: connected to Claude's bridge."],
  unauthorized: ["error", "Foundry MCP: the pairing token was rejected. Check it in the module settings."],
  replaced: ["warn", "Foundry MCP: another GM tab took over the bridge connection."],
  blocked: ["error", "Foundry MCP: the browser blocked the bridge connection. See the console for details."]
};

function restart() {
  client?.stop();
  client = null;
  if (!game.user?.isGM) return;
  const token = game.settings.get(MODULE_ID, "bridgeToken").trim();
  if (!game.settings.get(MODULE_ID, "bridgeEnabled") || !token) return;
  client = new BridgeClient({
    url: game.settings.get(MODULE_ID, "bridgeUrl").trim() || DEFAULT_URL,
    token,
    world: {
      id: game.world.id,
      title: game.world.title,
      system: game.system.id,
      systemVersion: game.system.version,
      coreVersion: game.version,
      moduleVersion: game.modules.get(MODULE_ID).version,
      user: game.user.name
    },
    onState: (state) => {
      const message = MESSAGES[state];
      if (message) ui.notifications[message[0]](message[1]);
    }
  });
  client.start();
}

Hooks.once("init", () => {
  const onChange = foundry.utils.debounce(restart, 250);
  // Client scope: the token stays in this browser and is never shared with players.
  const register = (key, data) => game.settings.register(MODULE_ID, key, { scope: "client", config: true, onChange, ...data });
  register("bridgeEnabled", { name: "Live bridge", hint: "Let Claude read and edit this world while you have it open as GM.", type: Boolean, default: true });
  register("bridgeToken", { name: "Bridge pairing token", hint: "Paste the token from ~/.config/foundry-mcp/token on this computer.", type: String, default: "" });
  register("bridgeUrl", { name: "Bridge address", hint: "Leave as is unless you use a tunnel.", type: String, default: DEFAULT_URL });
});

Hooks.once("ready", restart);

Hooks.on("renderActorSheetV2", (app, element) => {
  if (game.system.id === "wod5e") onRenderActorSheet(app, element);
});

Hooks.once("ready", () => {
  if (game.system.id !== "wod5e") return;
  refreshTerms().catch((error) => console.error("[foundry-mcp]", error));
  Hooks.on("renderApplicationV2", onRenderWindow);
  Hooks.on("renderChatMessageHTML", (_message, html) => addTooltips(html));
  for (const type of ["Item", "JournalEntry", "JournalEntryPage"]) {
    for (const change of ["create", "update", "delete"]) Hooks.on(`${change}${type}`, onDefinitionChanged);
  }
});

Hooks.on("createItem", onClanAdded);
Hooks.on("deleteItem", onClanRemoved);
Hooks.on("preCreateItem", onPredatorCreating);
Hooks.on("deleteItem", onPredatorRemoved);
Hooks.on("preUpdateActor", onPreUpdateActor);
Hooks.on("updateActor", onUpdateActor);
