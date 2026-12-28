import { z } from "zod";
import { BridgeError, type Bridge } from "../bridge.js";
import { type Confirmations, saveBackup } from "../safety.js";
import { BULK_UPDATE_LIMIT, type StoredDocument } from "../tools/documents.js";
import { readInside } from "./sync.js";

const text = z.string();
const name = text.trim().min(1);
const glossarySchema = z.object({
  pack: z.object({ name: z.string().regex(/^[a-z0-9-]+$/), label: text.min(1) }).strict(),
  journal: name,
  tooltips: z.boolean().default(true),
  terms: z.array(z.object({ name, aliases: z.array(name).default([]), book: text.default(""), page: text.default(""), text: text.min(1), labelOnly: z.boolean().default(false) }).strict()).min(1),
}).strict();
type Page = { _id?: string; name: string; text?: { content?: string }; flags?: { "foundry-mcp"?: { term?: unknown } } };
type Write = { name?: string; uuid?: string; ok?: boolean; error?: string; mismatches?: string[] };

/**
 * Loads glossary files into a journal compendium, one journal per file and one page per term. The module turns
 * these terms into tooltips, unless the file sets "tooltips": false (a rules reference, say). Pages are matched by name, and only the ones that differ are rewritten.
 */
export async function loadGlossary(bridge: Bridge, vault: string, paths: string[], confirmations: Confirmations, token?: string, backupDir?: string) {
  const sources = new Map((await Promise.all(paths.map((p) => readInside(vault, p, ".json")))).map((f) => [f.path, f.raw]));
  const files = [...sources].map(([path, raw]) => {
    try {
      return { path, ...glossarySchema.parse(JSON.parse(raw)) };
    } catch (err) {
      throw new BridgeError("BAD_GLOSSARY_FILE", `${path}: ${(err as Error).message}`);
    }
  });
  const journals = files.map((f) => `"${f.journal}" in ${f.pack.name}`);
  const sharedJournal = journals.find((j, i) => journals.indexOf(j) !== i);
  if (sharedJournal) throw new BridgeError("BAD_GLOSSARY_FILE", `Two files both write the journal ${sharedJournal}.`);
  const names = files.flatMap((f) => f.terms.flatMap((t) => [t.name, ...t.aliases].map((n) => (f.tooltips ? n : `${f.journal}: ${n}`))));
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) throw new BridgeError("BAD_GLOSSARY_FILE", `"${twice}" is defined twice.`);

  const { packs } = await bridge.request<{ packs: Array<{ id: string }> }>("world.info", {}, { write: true });
  const plan = [];
  for (const { path, pack, journal, tooltips, terms } of files) {
    const id = `world.${pack.name}`;
    const listed = packs.some((p) => p.id === id)
      ? (await bridge.request<{ results: Array<{ uuid: string; name: string }> }>("doc.search", { type: "JournalEntry", pack: id, limit: 5000 }, { write: true })).results.find((r) => r.name === journal)
      : undefined;
    const entry = listed && (await bridge.request<{ documents: StoredDocument[] }>("doc.get", { uuids: [listed.uuid] }, { write: true })).documents[0];
    const old = new Map(((entry?.data.pages ?? []) as Page[]).map((p) => [p.name, p]));
    const pages = terms.map(({ name, aliases, book, page, labelOnly, text: content }) => ({ name, type: "text", text: { format: 1, content }, flags: { "foundry-mcp": { term: { aliases, book, page, labelOnly } } } }));
    const same = (page: (typeof pages)[number], was: Page) => {
      const term = was.flags?.["foundry-mcp"]?.term as Record<string, unknown> | undefined;
      const { aliases, labelOnly, ...rest } = page.flags["foundry-mcp"].term;
      return was.text?.content === page.text.content && JSON.stringify(term?.aliases) === JSON.stringify(aliases) && !!term?.labelOnly === labelOnly && Object.entries(rest).every(([k, v]) => term?.[k] === v);
    };
    plan.push({
      path, pack, id, journal, tooltips, entry,
      fresh: pages.filter((p) => !old.has(p.name)),
      changed: pages.filter((p) => old.has(p.name) && !same(p, old.get(p.name)!)).map((p) => ({ uuid: `${entry!.uuid}.JournalEntryPage.${old.get(p.name)!._id}`, changes: p })),
      unlisted: [...old.keys()].filter((n) => !pages.some((p) => p.name === n)),
    });
  }

  const updates = plan.flatMap((p) => p.changed);
  if (updates.length > BULK_UPDATE_LIMIT) {
    const action = { op: "glossary", updates };
    if (!token) {
      return { confirmationRequired: true, message: `This rewrites ${updates.length} glossary pages. Nothing has been changed yet.`, items: updates.map((u) => u.changes.name), confirmationToken: confirmations.issue(action) };
    }
    confirmations.consume(token, action);
  }
  const before = plan.filter((p) => p.changed.length).map((p) => p.entry);
  const backup = before.length ? saveBackup(bridge.world!, "glossary", before, backupDir) : null;

  const loaded = [];
  for (const { path, pack, id, journal, tooltips, entry, fresh, changed, unlisted } of plan) try {
    await bridge.request("pack.ensure", { name: pack.name, label: pack.label, type: "JournalEntry" }, { write: true });
    const writes: Write[] = [];
    const create = async (args: Record<string, unknown>) => writes.push(...(await bridge.request<{ created: Write[] }>("doc.create", args, { write: true, timeoutMs: 180_000 })).created);
    if (!entry) await create({ type: "JournalEntry", pack: id, documents: [{ name: journal, flags: { "foundry-mcp": { glossary: tooltips } }, pages: fresh }] });
    else if (fresh.length) await create({ type: "JournalEntryPage", parentUuid: entry.uuid, documents: fresh });
    if (changed.length) writes.push(...(await bridge.request<{ results: Write[] }>("doc.update", { updates: changed }, { write: true, timeoutMs: 180_000 })).results);
    const flags = entry?.data.flags as Record<string, { glossary?: boolean }> | undefined;
    if (entry && !!flags?.["foundry-mcp"]?.glossary !== tooltips) writes.push(...(await bridge.request<{ results: Write[] }>("doc.update", { updates: [{ uuid: entry.uuid, changes: { flags: { "foundry-mcp": { glossary: tooltips } } } }] }, { write: true })).results);
    const problems = writes.filter((w) => w.ok === false || w.mismatches?.length).map((w) => ({ page: w.name ?? w.uuid, problem: w.error ?? w.mismatches }));
    loaded.push({ path, pack: id, journal, created: fresh.length, updated: changed.length - writes.filter((w) => w.ok === false).length, ...(unlisted.length ? { notInFile: unlisted } : {}), ...(problems.length ? { problems } : {}) });
  } catch (err) {
    loaded.push({ path, pack: id, journal, failed: (err as Error).message });
  }
  return { loaded, backup };
}
