import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { BridgeError, type Bridge } from "../bridge.js";
import { Confirmations, oneAtATime, saveBackup } from "../safety.js";
import { buildItem, buildNpc, buildPc, itemSchema, npcShape, pcShape, type Wod5eSchema } from "../wod5e/build.js";
import { loadGlossary } from "../wod5e/glossary.js";
import { loadLibrary } from "../wod5e/library.js";
import { syncNotes } from "../wod5e/sync.js";
import type { StoredDocument } from "./documents.js";
import { guarded } from "./result.js";

export function registerVtmTools(server: McpServer, bridge: Bridge, options: { vaultPath?: string; backupDir?: string } = {}): void {
  const confirmations = new Confirmations();
  const loadSchema = async (): Promise<Wod5eSchema> => {
    const { system, wod5e } = await bridge.request<{ system: string; wod5e: Wod5eSchema | null }>("world.schema", {}, { write: true });
    if (!wod5e) throw new BridgeError("WRONG_SYSTEM", `The vtm_* tools need a World of Darkness 5e world; this one runs ${system}.`);
    return wod5e;
  };
  const create = (args: Record<string, unknown>) => bridge.request("doc.create", args, { write: true, timeoutMs: 180_000 });

  server.tool("vtm_create_pc", "Create a V5 vampire player character. Health and Willpower are worked out from the attributes. Names are checked against the live world.", pcShape, (pc) =>
    guarded(async () => create({ type: "Actor", documents: [buildPc(await loadSchema(), pc)], folder: pc.folder ?? "Coterie" })));

  server.tool("vtm_create_npc", "Create a V5 Storyteller character with simplified dice pools. For an NPC with a vault note, use vtm_sync_note instead.", npcShape, (npc) =>
    guarded(async () => create({ type: "Actor", documents: [buildNpc(await loadSchema(), npc)], folder: npc.folder ?? "NPCs" })));

  server.tool(
    "vtm_create_item",
    "Create V5 items: Discipline powers, clans, predator types, merits/flaws/backgrounds, boons, resonances, weapons, armor, gear. They go on an actor (actorUuid), into a compendium (pack) or into the world.",
    { items: z.array(itemSchema).min(1).max(200), actorUuid: z.string().optional(), pack: z.string().optional(), folder: z.string().optional() },
    ({ items, actorUuid, pack, folder }) =>
      guarded(async () => {
        if (actorUuid && (pack || folder)) throw new BridgeError("BAD_REQUEST", "Give actorUuid, or pack/folder, not both.");
        const schema = await loadSchema();
        return create({ type: "Item", documents: items.map((i) => buildItem(schema, i)), parentUuid: actorUuid, pack, folder });
      }),
  );

  server.tool(
    "vtm_create_coterie",
    "Create a coterie (group actor) and link its members both ways, as the system does.",
    { name: z.string().min(1), memberUuids: z.array(z.string()).max(10), chasse: z.number().int().min(0).max(5).default(0), lien: z.number().int().min(0).max(5).default(0), portillon: z.number().int().min(0).max(5).default(0), folder: z.string().default("Coterie") },
    ({ name, memberUuids, chasse, lien, portillon, folder }) =>
      guarded(async () => {
        await loadSchema();
        const members = [...new Set(memberUuids)];
        const { documents } = members.length ? await bridge.request<{ documents: StoredDocument[] }>("doc.get", { uuids: members }, { write: true }) : { documents: [] };
        for (const d of documents) {
          if (d.documentType !== "Actor" || d.type === "group") throw new BridgeError("BAD_MEMBER", `${d.name} is not a character.`);
          if ((d.data.system as { group?: string }).group) throw new BridgeError("ALREADY_GROUPED", `${d.name} is already in a group.`);
        }
        const backup = documents.length ? saveBackup(bridge.world!, "coterie", documents, options.backupDir) : null;
        const reply = (await create({
          type: "Actor", folder,
          documents: [{ name, type: "group", system: { groupType: "coterie", members, chasse: { value: chasse }, lien: { value: lien }, portillon: { value: portillon } } }],
        })) as { created: Array<{ uuid: string }> };
        const group = reply.created[0].uuid.split(".").pop();
        const linked = members.length ? await bridge.request<object>("doc.update", { updates: members.map((uuid) => ({ uuid, changes: { "system.group": group } })) }, { write: true }) : {};
        return { ...reply, members: linked, backup };
      }),
  );

  server.tool(
    "vtm_sync_note",
    "Create or update Foundry documents from vault notes. NPC notes become Storyteller characters; other notes become journals, Storyteller-only by default, with secrets on their own hidden page. Writes foundry_uuid back to each note, so running it again updates the same document. Reports stats the note does not state; do not invent them. Updating more than 10 existing documents returns a confirmationToken first: show the user, and repeat the call with it only once they agree.",
    { paths: z.array(z.string().min(1)).min(1).max(100).describe("Paths relative to the vault, e.g. '03_Kindred/NPC - Dex Mallory.md'"), confirmationToken: z.string().optional() },
    ({ paths, confirmationToken }) =>
      guarded(async () => {
        if (!options.vaultPath) throw new BridgeError("NO_VAULT", "VAULT_PATH is not set for this server.");
        const { vaultPath } = options;
        const schema = await loadSchema();
        return oneAtATime(() => syncNotes(bridge, schema, vaultPath, paths, confirmations, confirmationToken, options.backupDir));
      }),
  );

  server.tool(
    "vtm_load_library",
    "Load rules files (JSON) from the vault's '09_Rules/Foundry Data/' into world compendiums. A file holds items, or ready-made characters (actors). Those that already exist with the same type and name are updated in place. Overwriting more than 10 items returns a confirmationToken first: show the user, and repeat the call with it only once they agree.",
    { paths: z.array(z.string().min(1)).min(1).max(50).describe("Paths relative to the vault"), confirmationToken: z.string().optional() },
    ({ paths, confirmationToken }) =>
      guarded(async () => {
        if (!options.vaultPath) throw new BridgeError("NO_VAULT", "VAULT_PATH is not set for this server.");
        const { vaultPath } = options;
        const schema = await loadSchema();
        return oneAtATime(() => loadLibrary(bridge, schema, vaultPath, paths, confirmations, confirmationToken, options.backupDir));
      }),
  );

  server.tool(
    "vtm_load_glossary",
    "Load glossary or rules files (JSON: pack, journal, terms) from the vault's '09_Rules/Foundry Data/' into a journal compendium. The module shows each term's text when it is hovered over on sheets, in dialogs, chat and journals, unless the file sets tooltips to false. Only pages that differ are rewritten; more than 10 of those returns a confirmationToken first: show the user, and repeat the call with it only once they agree.",
    { paths: z.array(z.string().min(1)).min(1).max(50).describe("Paths relative to the vault"), confirmationToken: z.string().optional() },
    ({ paths, confirmationToken }) =>
      guarded(async () => {
        if (!options.vaultPath) throw new BridgeError("NO_VAULT", "VAULT_PATH is not set for this server.");
        await loadSchema();
        const { vaultPath } = options;
        return oneAtATime(() => loadGlossary(bridge, vaultPath, paths, confirmations, confirmationToken, options.backupDir));
      }),
  );
}
