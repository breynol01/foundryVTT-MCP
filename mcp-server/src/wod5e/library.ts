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
type Built = { items?: unknown[]; name: string; type: string; system: Record<string, unknown>; flags?: Record<string, unknown> };
type Pruned = { [key: string]: unknown };
type Write = { name?: string; uuid?: string; ok?: boolean; error?: string; mismatches?: string[] };

/** Updates merge, so whatever the new value no longer has must be removed by name. */
function replacing(was: unknown, now: Record<string, unknown>): Pruned {
  const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  if (!isPlain(was)) return now;
  return {
    ...Object.fromEntries(Object.entries(now).map(([k, v]) => [k, isPlain(v) ? replacing(was[k], v) : v])),
    ...Object.fromEntries(Object.keys(was).filter((k) => !(k in now)).map((k) => [`-=${k}`, null])),
  };
}
/** Set from the file by buildItem; other flags on the item are left alone. */
const OWN_FLAGS = ["disciplines", "requires", "grants", "labelOnly"];

/**
 * Loads rules files from the vault into world compendiums. A file holds items or ready-made characters. One with the
 * same type and name is updated in place; what a character carries is only set when it is first created.
 */
export async function loadLibrary(bridge: Bridge, schema: Wod5eSchema, vault: string, paths: string[], confirmations: Confirmations, token?: string, backupDir?: string) {
  const sources = new Map((await Promise.all(paths.map((p) => readInside(vault, p, ".json")))).map((f) => [f.path, f.raw]));
  const files = [...sources].map(([path, raw]) => {
    let parsed;
    try {
      parsed = librarySchema.parse(JSON.parse(raw));
    } catch (err) {
      throw new BridgeError("BAD_LIBRARY_FILE", `${path}: ${(err as Error).message}`);
    }
    const type = parsed.actors ? "Actor" : "Item";
    const items = (parsed.items?.map((item) => buildItem(schema, item)) ?? parsed.actors!.map((a) => (a.sheet === "pc" ? buildPc(schema, a) : buildNpc(schema, a)))) as Built[];
    return { path, type, pack: parsed.pack, items };
  });
  const names = files.flatMap((f) => f.items.map((i) => `${i.type} "${i.name}" in ${f.pack.name}`));
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) throw new BridgeError("BAD_LIBRARY_FILE", `These files list ${twice} twice.`);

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
    const action = { op: "library", files, targets };
    if (!token) {
      return { confirmationRequired: true, message: `This overwrites ${targets.length} compendium items. Nothing has been changed yet.`, items: plan.flatMap((p) => p.changed.map((c) => c.item.name)), confirmationToken: confirmations.issue(action) };
    }
    confirmations.consume(token, action);
  }
  const before = targets.length ? (await bridge.request<{ documents: StoredDocument[] }>("doc.get", { uuids: targets }, { write: true, timeoutMs: 180_000 })).documents : [];
  const backup = before.length ? saveBackup(bridge.world!, "library", before, backupDir) : null;
  const stored = new Map(before.map((d) => [d.uuid, d]));

  const loaded = [];
  for (const { path, type, pack, id, fresh, changed } of plan) try {
    await bridge.request("pack.ensure", { name: pack.name, label: pack.label, type }, { write: true });
    const writes: Write[] = [];
    if (fresh.length) writes.push(...(await bridge.request<{ created: Write[] }>("doc.create", { type, documents: fresh, pack: id, folder: pack.folder }, { write: true, timeoutMs: 180_000 })).created);
    if (changed.length) {
      const updates = changed.map(({ item, uuid }) => {
        if (type === "Actor") return { uuid, changes: { system: item.system } };
        const old = stored.get(uuid)?.data as { system?: { dicepool?: unknown }; flags?: Record<string, Record<string, unknown>> } | undefined;
        const dicepool = replacing(old?.system?.dicepool, (item.system.dicepool ?? {}) as Pruned);
        const oldFlags = Object.fromEntries(Object.entries(old?.flags?.["foundry-mcp"] ?? {}).filter(([k]) => OWN_FLAGS.includes(k)));
        const flags = replacing(oldFlags, (item.flags as Record<string, Pruned> | undefined)?.["foundry-mcp"] ?? {});
        return { uuid, changes: { system: { ...item.system, ...(Object.keys(dicepool).length ? { dicepool } : {}) }, ...(Object.keys(flags).length ? { flags: { "foundry-mcp": flags } } : {}) } };
      });
      writes.push(...(await bridge.request<{ results: Write[] }>("doc.update", { updates }, { write: true, timeoutMs: 180_000 })).results);
    }
    const problems = writes.filter((w) => w.ok === false || w.mismatches?.length).map((w) => ({ item: w.name ?? w.uuid, problem: w.error ?? w.mismatches }));
    loaded.push({ path, pack: id, created: fresh.length, updated: changed.length - writes.filter((w) => w.ok === false).length, ...(type === "Actor" && changed.some((c) => c.item.items?.length) ? { note: "What existing characters carry was not changed." } : {}), ...(problems.length ? { problems } : {}) });
  } catch (err) {
    loaded.push({ path, pack: id, failed: (err as Error).message });
  }
  return { loaded, backup };
}
