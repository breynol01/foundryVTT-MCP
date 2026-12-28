import { z } from "zod";
import { BridgeError, type Bridge } from "../bridge.js";
import { type Confirmations, saveBackup } from "../safety.js";
import { BULK_UPDATE_LIMIT, type StoredDocument } from "../tools/documents.js";
import { buildItem, buildNpc, buildPc, itemSchema, npcShape, pcShape, type Wod5eSchema } from "./build.js";
import { readInside } from "./sync.js";

const librarySchema = z.object({
  pack: z.object({ name: z.string().regex(/^[a-z0-9-]+$/), label: z.string().min(1), folder: z.string().optional() }).strict(),
  items: z.array(itemSchema).min(1).optional(),
  actors: z.array(z.discriminatedUnion("sheet", [z.object({ sheet: z.literal("npc"), ...npcShape }).strict(), z.object({ sheet: z.literal("pc"), ...pcShape }).strict()])).min(1).optional(),
}).strict().refine((f) => !f.items !== !f.actors, "Give items or actors, not both.");
type Built = { name: string; type: string; system: Record<string, unknown>; flags?: unknown };
type Write = { name?: string; uuid?: string; ok?: boolean; error?: string; mismatches?: string[] };

/**
 * Loads rules files from the vault into world compendiums. A file holds items or ready-made characters. One with the
 * same type and name is updated in place; what a character carries is only set when it is first created.
 */
export async function loadLibrary(bridge: Bridge, schema: Wod5eSchema, vault: string, paths: string[], confirmations: Confirmations, token?: string, backupDir?: string) {
  const files = await Promise.all([...new Set(paths)].map(async (path) => {
    const { raw } = await readInside(vault, path, ".json");
    let parsed;
    try {
      parsed = librarySchema.parse(JSON.parse(raw));
    } catch (err) {
      throw new BridgeError("BAD_LIBRARY_FILE", `${path}: ${(err as Error).message}`);
    }
    const type = parsed.actors ? "Actor" : "Item";
    const items = (parsed.items?.map((item) => buildItem(schema, item)) ?? parsed.actors!.map((a) => (a.sheet === "pc" ? buildPc(schema, a) : buildNpc(schema, a)))) as Built[];
    const names = items.map((i) => `${i.type} ${i.name}`);
    const twice = names.find((n, i) => names.indexOf(n) !== i);
    if (twice) throw new BridgeError("BAD_LIBRARY_FILE", `${path} lists "${twice}" twice.`);
    return { path, type, pack: parsed.pack, items };
  }));

  const { packs } = await bridge.request<{ packs: Array<{ id: string }> }>("world.info", {}, { write: true });
  const plan = [];
  for (const { path, type, pack, items } of files) {
    const id = `world.${pack.name}`;
    const current = packs.some((p) => p.id === id)
      ? (await bridge.request<{ results: Array<{ uuid: string; name: string; type: string }> }>("doc.search", { type, pack: id, limit: 5000 }, { write: true })).results
      : [];
    const matches = items.map((item) => ({ item, uuid: current.find((c) => c.type === item.type && c.name === item.name)?.uuid }));
    plan.push({ path, type, pack, id, fresh: matches.filter((m) => !m.uuid).map((m) => m.item), changed: matches.filter((m): m is { item: Built; uuid: string } => !!m.uuid) });
  }

  const targets = plan.flatMap((p) => p.changed.map((c) => c.uuid));
  if (targets.length > BULK_UPDATE_LIMIT) {
    const action = { op: "library", files: files.map(({ path, items }) => ({ path, items })) };
    if (!token) {
      return { confirmationRequired: true, message: `This overwrites ${targets.length} compendium items. Nothing has been changed yet.`, items: plan.flatMap((p) => p.changed.map((c) => c.item.name)), confirmationToken: confirmations.issue(action) };
    }
    confirmations.consume(token, action);
  }
  const before = targets.length ? (await bridge.request<{ documents: StoredDocument[] }>("doc.get", { uuids: targets }, { write: true, timeoutMs: 180_000 })).documents : [];
  const backup = before.length ? saveBackup(bridge.world!, "library", before, backupDir) : null;
  const stored = new Map(before.map((d) => [d.uuid, d]));

  const loaded = [];
  for (const { path, type, pack, id, fresh, changed } of plan) {
    await bridge.request("pack.ensure", { name: pack.name, label: pack.label, type }, { write: true });
    const writes: Write[] = [];
    if (fresh.length) writes.push(...(await bridge.request<{ created: Write[] }>("doc.create", { type, documents: fresh, pack: id, folder: pack.folder }, { write: true, timeoutMs: 180_000 })).created);
    if (changed.length) {
      const updates = changed.map(({ item, uuid }) => {
        const system = item.system as { dicepool?: Record<string, unknown> };
        const old = Object.keys((stored.get(uuid)?.data.system as typeof system | undefined)?.dicepool ?? {}).filter((k) => !(k in (system.dicepool ?? {})));
        // Updates merge, so dice the new pool no longer has must be removed by name.
        const dicepool = { ...system.dicepool, ...Object.fromEntries(old.map((k) => [`-=${k}`, null])) };
        return { uuid, changes: { system: Object.keys(dicepool).length ? { ...system, dicepool } : system, ...(item.flags ? { flags: item.flags } : {}) } };
      });
      writes.push(...(await bridge.request<{ results: Write[] }>("doc.update", { updates }, { write: true, timeoutMs: 180_000 })).results);
    }
    const problems = writes.filter((w) => w.ok === false || w.mismatches?.length).map((w) => ({ item: w.name ?? w.uuid, problem: w.error ?? w.mismatches }));
    loaded.push({ path, pack: id, created: fresh.length, updated: changed.length, ...(problems.length ? { problems } : {}) });
  }
  return { loaded, backup };
}
