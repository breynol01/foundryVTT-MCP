import { readFile, realpath, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve as resolvePath } from "node:path";
import { BridgeError, type Bridge } from "../bridge.js";
import { type Confirmations, saveBackup } from "../safety.js";
import { BULK_UPDATE_LIMIT, type StoredDocument } from "../tools/documents.js";
import { walkVaultFiles } from "../vault/walker.js";
import { buildNpc, type Wod5eSchema } from "./build.js";
import { journalPages, npcFromNote, parseNote, withUuid, type Note } from "./note.js";

const FLAG = "foundry-mcp";
const FOLDERS: Record<string, string> = { npc: "NPCs", location: "Locations", faction: "Factions", plot: "Plots", event: "Timeline", scene: "Scenes" };
type Update = { uuid: string; changes: Record<string, unknown> };
type Results = { results: Array<{ uuid: string; ok: boolean; error?: string; mismatches?: string[] }> };
type Created = { created: Array<{ uuid: string; mismatches: string[] }> };

export async function readInside(vault: string, path: string, extension = ".md"): Promise<{ path: string; raw: string }> {
  const root = await realpath(vault);
  const full = await realpath(resolvePath(root, path)).catch(() => { throw new BridgeError("NOTE_NOT_FOUND", `No file at ${path}`); });
  const rel = relative(root, full);
  if (rel.startsWith("..") || isAbsolute(rel) || !rel.endsWith(extension)) throw new BridgeError("BAD_PATH", `${path} is not a ${extension} file in this vault.`);
  return { path: rel, raw: await readFile(full, "utf8") };
}

/** Note name and aliases to Foundry UUID, for turning wikilinks into Foundry links. */
async function linkIndex(vault: string): Promise<Map<string, string>> {
  const root = await realpath(vault);
  const index = new Map<string, string>();
  for (const file of await walkVaultFiles(root, 5000)) {
    if (relative(root, file).startsWith("_Archive")) continue;
    try {
      const { uuid } = parseNote(file, await readFile(file, "utf8"));
      if (uuid) index.set(basename(file, ".md").toLowerCase(), uuid);
    } catch { /* a note with broken frontmatter just stays unlinked */ }
  }
  return index;
}

const getOne = (bridge: Bridge, uuid: string) =>
  bridge.request<{ documents: StoredDocument[] }>("doc.get", { uuids: [uuid] }, { write: true }).then(
    (r) => r.documents[0],
    (err) => { if (err instanceof BridgeError && err.code === "NOT_FOUND") return null; throw err; },
  );

const flagOf = (doc: StoredDocument) => (doc.data.flags as Record<string, { note?: string }> | undefined)?.[FLAG]?.note;

/** A copied note still carries the original's foundry_uuid, and would overwrite its document. */
async function checkOwner(vault: string, note: Note, doc: StoredDocument): Promise<void> {
  const refuse = (why: string) => { throw new BridgeError("WRONG_DOCUMENT", `${note.path}: its foundry_uuid points at "${doc.name}", ${why}. Clear foundry_uuid in this note to give it its own document.`); };
  if (doc.documentType !== (note.type === "npc" ? "Actor" : "JournalEntry")) refuse(`which is ${/^[AI]/.test(doc.documentType) ? "an" : "a"} ${doc.documentType}`);
  const owner = flagOf(doc);
  if (owner === note.path) return;
  if (!owner && doc.name !== note.name) refuse("which was not made from this note");
  if (owner && await readInside(vault, owner).then(() => true, () => false)) refuse(`which belongs to ${owner}`);
}

/** By foundry_uuid, or by the flag left on a document whose UUID never made it back to the note. */
async function findExisting(bridge: Bridge, vault: string, note: Note): Promise<StoredDocument | null> {
  if (note.uuid) {
    const doc = await getOne(bridge, note.uuid);
    if (doc) {
      await checkOwner(vault, note, doc);
      return doc;
    }
  }
  const type = note.type === "npc" ? "Actor" : "JournalEntry";
  const { results } = await bridge.request<{ results: Array<{ uuid: string; name: string }> }>("doc.search", { type, query: note.name, limit: 50 }, { write: true });
  for (const hit of results.filter((r) => r.name === note.name)) {
    const doc = await getOne(bridge, hit.uuid);
    if (doc && flagOf(doc) === note.path) return doc;
  }
  return null;
}

export async function syncNotes(
  bridge: Bridge,
  schema: Wod5eSchema,
  vault: string,
  paths: string[],
  confirmations: Confirmations,
  confirmationToken?: string,
  backupDir?: string,
) {
  const files = [...new Map((await Promise.all(paths.map((p) => readInside(vault, p)))).map((f) => [f.path, f])).values()];
  const notes = files.map((f) => parseNote(f.path, f.raw));
  const pc = notes.find((n) => n.type === "pc");
  if (pc) throw new BridgeError("UNSUPPORTED_NOTE", `${pc.path} is a PC. Use vtm_create_pc, so a sync can never overwrite a player's sheet.`);

  const existing = await Promise.all(notes.map((n) => findExisting(bridge, vault, n)));
  const claimed = existing.map((d) => d?.uuid);
  const shared = notes.find((_, i) => claimed[i] && claimed.indexOf(claimed[i]) !== i);
  if (shared) throw new BridgeError("WRONG_DOCUMENT", `${shared.path} has the same foundry_uuid as another note in this list.`);
  const known = existing.filter((d) => d !== null);
  const action = { op: "sync", files, targets: claimed };
  if (known.length > BULK_UPDATE_LIMIT) {
    if (!confirmationToken) {
      return { confirmationRequired: true, message: `This updates ${known.length} documents already in Foundry. Nothing has been changed yet.`, documents: known.map((d) => ({ uuid: d.uuid, name: d.name })), confirmationToken: confirmations.issue(action) };
    }
    confirmations.consume(confirmationToken, action);
  }
  const backup = known.length ? saveBackup(bridge.world!, "sync", known, backupDir) : null;

  // Every document exists, with its UUID in the note, before any text is written: links between new notes then resolve.
  const targets: Array<{ note: Note; doc: StoredDocument | null; uuid: string }> = [];
  const report = [];
  const failed = (note: Note, err: unknown) => report.push({ note: note.path, action: "failed", problems: [(err as Error).message] });
  for (const [i, note] of notes.entries()) try {
    let uuid = existing[i]?.uuid;
    if (!uuid) {
      const shell = { name: note.name, flags: { [FLAG]: { note: note.path } }, ...(note.type === "npc" ? { type: "spc" } : {}) };
      const reply = await bridge.request<Created>("doc.create", { type: note.type === "npc" ? "Actor" : "JournalEntry", documents: [shell], folder: FOLDERS[note.type] ?? "Notes" }, { write: true });
      uuid = reply.created[0].uuid;
    }
    if (uuid !== note.uuid) {
      const file = join(await realpath(vault), note.path);
      await writeFile(file, withUuid(await readFile(file, "utf8"), uuid));
    }
    targets.push({ note, doc: existing[i], uuid });
  } catch (err) { failed(note, err); }

  const index = await linkIndex(vault);
  const resolve = (target: string) => index.get(basename(target).toLowerCase());
  for (const { note, doc, uuid } of targets) try {
    const updates: Update[] = [];
    const problems: string[] = [];
    let gaps: string[] = [];
    if (note.type === "npc") {
      const parsed = npcFromNote(schema, note, resolve);
      gaps = parsed.gaps;
      const { name, system } = buildNpc(schema, parsed.npc);
      // An NPC rebuilt by hand as a full sheet keeps its numbers; only the text follows the note.
      const changes = doc && doc.type !== "spc" ? { biography: system.biography, privatenotes: system.privatenotes } : system;
      updates.push({ uuid, changes: { name, system: changes, ...(doc && flagOf(doc) !== note.path ? { flags: { [FLAG]: { note: note.path } } } : {}) } });
    } else {
      const { open, gm } = journalPages(note, resolve);
      const current = (doc?.data.pages ?? []) as Array<{ _id: string; flags?: Record<string, { page?: string }> }>;
      const wanted = [
        { key: "open", name: note.name, content: open, ownership: { default: -1 }, sort: 100000 },
        { key: "gm", name: "Storyteller Notes", content: gm, ownership: { default: 0 }, sort: 200000 },
      ];
      if (doc && (doc.name !== note.name || flagOf(doc) !== note.path)) updates.push({ uuid, changes: { name: note.name, flags: { [FLAG]: { note: note.path } } } });
      const fresh = [];
      for (const { key, content, ...page } of wanted) {
        const match = current.find((p) => p.flags?.[FLAG]?.page === key);
        const textField = { content, format: 1 };
        if (match) updates.push({ uuid: `${uuid}.JournalEntryPage.${match._id}`, changes: { name: page.name, text: textField, ...(key === "gm" ? { ownership: page.ownership } : {}) } });
        else if (content) fresh.push({ ...page, type: "text", text: textField, flags: { [FLAG]: { page: key } } });
      }
      if (fresh.length) {
        const reply = await bridge.request<Created>("doc.create", { type: "JournalEntryPage", parentUuid: uuid, documents: fresh }, { write: true });
        problems.push(...reply.created.flatMap((c) => c.mismatches));
      }
    }
    if (updates.length) {
      const { results } = await bridge.request<Results>("doc.update", { updates }, { write: true });
      for (const r of results) problems.push(...(r.ok ? r.mismatches ?? [] : [r.error ?? "update failed"]));
    }
    report.push({ note: note.path, uuid, action: doc ? "updated" : "created", ...(gaps.length ? { gaps } : {}), ...(problems.length ? { problems } : {}) });
  } catch (err) { failed(note, err); }
  return { synced: report, backup };
}
