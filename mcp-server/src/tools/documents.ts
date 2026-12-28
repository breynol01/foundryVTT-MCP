import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Bridge } from "../bridge.js";
import { Confirmations, saveBackup } from "../safety.js";
import { guarded } from "./result.js";

export const BULK_UPDATE_LIMIT = 10;

const topLevel = z.enum(["Actor", "Item", "JournalEntry", "Folder", "Scene", "RollTable", "Macro"]);
const anyType = z.enum([
  "Actor", "Item", "JournalEntry", "Folder", "Scene", "RollTable", "Macro",
  "ActiveEffect", "JournalEntryPage", "JournalEntryCategory", "TableResult", "Token", "Note", "Tile", "Drawing", "AmbientLight", "AmbientSound",
]);
const record = z.record(z.string(), z.unknown());
/** Documents a change touches: itself, plus any embedded ones it carries. */
const EMBEDDED_LISTS = ["items", "effects", "pages", "tokens", "notes", "tiles", "drawings", "lights", "sounds", "walls", "templates", "regions", "results", "categories"];
const embeddedIn = (changes: Record<string, unknown>) => EMBEDDED_LISTS.reduce((n, key) => n + (Array.isArray(changes[key]) ? (changes[key] as unknown[]).length : 0), 0);
const uuids = z.array(z.string().min(1)).min(1).max(200);

export interface StoredDocument {
  uuid: string;
  name: string;
  documentType: string;
  type: string | null;
  folder: string | null;
  data: Record<string, unknown>;
}

export function registerDocumentTools(server: McpServer, bridge: Bridge, options: { backupDir?: string } = {}): void {
  const confirmations = new Confirmations();
  const read = (ids: string[], write = false) => bridge.request<{ documents: StoredDocument[] }>("doc.get", { uuids: ids }, { write });
  const brief = (d: StoredDocument) => ({ uuid: d.uuid, name: d.name, documentType: d.documentType, type: d.type, folder: d.folder });

  server.tool(
    "foundry_search",
    "Find documents in the live Foundry world, or in one compendium pack, by name, subtype or folder. Returns UUIDs for use with the other foundry_* tools.",
    {
      type: topLevel,
      query: z.string().optional().describe("Part of the name, case-insensitive"),
      subtype: z.string().optional().describe("Document subtype, e.g. vampire, spc, power"),
      folder: z.string().optional().describe("Folder path, e.g. 'Kindred/Court'. Includes subfolders."),
      pack: z.string().optional().describe("Compendium pack id, e.g. world.disciplines"),
      limit: z.number().int().min(1).max(500).default(50),
      offset: z.number().int().min(0).default(0),
    },
    (args) => guarded(() => bridge.request("doc.search", args)),
  );

  server.tool("foundry_get", "Read the full stored data of documents by UUID, including embedded items and journal pages.", { uuids }, (args) => guarded(() => read(args.uuids)));

  server.tool(
    "foundry_create",
    "Create documents in the live Foundry world, in a compendium pack, or embedded in a parent (items on an actor, pages in a journal). `mismatches` in the reply lists fields Foundry dropped or changed; it should be empty. Prefer the vtm_* tools for Vampire characters.",
    {
      type: anyType,
      documents: z.array(record).min(1).max(200).describe("Foundry document data; each needs a name, and a type where the document has subtypes"),
      folder: z.string().optional().describe("Folder path; created if missing"),
      pack: z.string().optional(),
      parentUuid: z.string().optional().describe("Parent UUID, for embedded documents only"),
    },
    (args) => guarded(() => bridge.request("doc.create", args, { write: true, timeoutMs: 180_000 })),
  );

  server.tool(
    "foundry_ensure_pack",
    "Create a compendium pack in the world if it does not exist yet. Returns its id (world.<name>).",
    { name: z.string().regex(/^[a-z0-9-]+$/), label: z.string().min(1), type: topLevel.exclude(["Folder"]) },
    (args) => guarded(() => bridge.request("pack.ensure", args, { write: true })),
  );

  server.tool(
    "foundry_update",
    `Change fields on existing documents. Saves a copy of each document first. More than ${BULK_UPDATE_LIMIT} documents returns a preview and a confirmationToken: show the user, and send the same call with the token only once they agree. Arrays are replaced whole, not merged.`,
    {
      updates: z.array(z.object({ uuid: z.string().min(1), changes: record.describe("Dotted paths ('system.hunger.value') or nested objects") })).min(1).max(200),
      confirmationToken: z.string().optional(),
    },
    ({ updates, confirmationToken }) =>
      guarded(async () => {
        const action = { op: "update", updates };
        const targets = [...new Set(updates.map((u) => u.uuid))];
        const before = await read(targets, true);
        const touched = targets.length + updates.reduce((n, u) => n + embeddedIn(u.changes), 0);
        if (touched > BULK_UPDATE_LIMIT) {
          if (!confirmationToken) {
            return { confirmationRequired: true, message: `This changes ${touched} documents. Nothing has been changed yet.`, documents: before.documents.map(brief), confirmationToken: confirmations.issue(action) };
          }
          confirmations.consume(confirmationToken, action);
        }
        const backup = saveBackup(bridge.world!, "update", before.documents, options.backupDir);
        const reply = await bridge.request<object>("doc.update", { updates }, { write: true, timeoutMs: 180_000 });
        return { ...reply, backup };
      }),
  );

  server.tool(
    "foundry_delete",
    "Delete documents. The first call only returns a preview and a confirmationToken: show the user what will be deleted, and send the same uuids with the token only once they agree. A copy of each document is saved first.",
    { uuids, confirmationToken: z.string().optional() },
    ({ uuids: ids, confirmationToken }) =>
      guarded(async () => {
        const action = { op: "delete", uuids: ids };
        const before = await read(ids, true);
        if (!confirmationToken) {
          return { confirmationRequired: true, message: `This deletes ${ids.length} document(s). Nothing has been deleted yet.`, documents: before.documents.map(brief), confirmationToken: confirmations.issue(action) };
        }
        confirmations.consume(confirmationToken, action);
        const backup = saveBackup(bridge.world!, "delete", before.documents, options.backupDir);
        const reply = await bridge.request<object>("doc.delete", { uuids: ids }, { write: true, timeoutMs: 180_000 });
        return { ...reply, backup };
      }),
  );
}
