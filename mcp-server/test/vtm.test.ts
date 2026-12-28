import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Bridge } from "../src/bridge.js";
import { registerVtmTools } from "../src/tools/vtm.js";
import { npcFromNote, parseNote, withUuid } from "../src/wod5e/note.js";
import { TOKEN, fakeWorld, newHub, until } from "./helpers.js";

const defs = (...labels: string[]) => Object.fromEntries(labels.map((label) => [label.toLowerCase().replace(/[^a-z]/g, ""), { label }]));
const schema = {
  attributes: defs("Strength", "Dexterity", "Stamina", "Charisma", "Manipulation", "Composure", "Intelligence", "Wits", "Resolve"),
  skills: defs("Animal Ken", "Finance", "Awareness", "Occult", "Stealth", "Subterfuge", "Intimidation"),
  disciplines: { ...defs("Auspex", "Potence", "Presence", "Obfuscate"), sorcery: { label: "Blood Sorcery" } },
  features: defs("Merit", "Flaw", "Background", "Boon"),
};
const attributes = { Strength: 1, Dexterity: 2, Stamina: 2, Charisma: 3, Manipulation: 2, Composure: 3, Intelligence: 2, Wits: 4, Resolve: 2 };
const npcNote = (stats: string, extra = "") => `---\ntype: npc\nclan: Brujah\nstatus: undead\nfoundry_uuid:\ntags: [npc]\n---\n\n# Description\n- Met [[Loc - Abbey|the Abbey]].\n\n# Secrets\n- Hidden thing.\n\n# Quick Stats\n${stats}\n${extra}\n# Notes\n-\n`;
const stats = (text: string) => npcFromNote(schema, parseNote("NPC - X.md", npcNote(text)), () => undefined);

test("quick stats: every phrasing used in the vault", () => {
  expect(stats("- General pool (good at): Social 4 / Mental 4\n- Secondary pool: Physical 3\n- Exceptional dice pools: Finance 6, Subterfuge 5\n- Health 5, Willpower 6\n- Disciplines: Presence 2, Potence 1").npc)
    .toMatchObject({ kind: "vampire", pools: { social: 4, mental: 4, physical: 3 }, exceptional: { finance: 6, subterfuge: 5 }, health: 5, willpower: 6, disciplines: { presence: 2, potence: 1 } });
  expect(stats("- General pool (good at): Physical 3, Social 3, Mental 3\n- Secondary pool: Exceptional Finance 5 (futures, a crowd's fear), Awareness 5 (spirits)\n- Disciplines: none (Gifts as Disciplines, below)").npc)
    .toMatchObject({ exceptional: { finance: 5, awareness: 5 }, disciplines: {} });
  expect(stats("- Disciplines: none; ghoul (Potence 1 from [[NPC - H|H]]'s blood)").npc.disciplines).toEqual({ potence: 1 });
  expect(stats("- Elder. Social 7, Mental 6.").npc.pools).toEqual({ social: 7, mental: 6 });
});

test("quick stats: gaps are reported, not filled", () => {
  const { npc, gaps } = stats("- General pool (good at): Mental 6\n- Disciplines: Auspex, Dementation");
  expect(npc.pools).toEqual({ mental: 6 });
  expect(npc.disciplines).toEqual({ auspex: null });
  expect(gaps.join("|")).toMatch(/Dementation.*no physical, social pool.*no dots stated for Auspex/);
});

test("writing the UUID changes only that line", () => {
  const raw = "---\ntype: npc\nfoundry_uuid:\ntags: [a,  b]\n---\n\nBody foundry_uuid: x\n";
  expect(withUuid(raw, "Actor.1")).toBe(raw.replace("foundry_uuid:\n", "foundry_uuid: Actor.1\n"));
  expect(withUuid(withUuid(raw, "Actor.1"), "Actor.2")).toContain("\nfoundry_uuid: Actor.2\ntags");
  expect(withUuid("---\ntype: event\n---\nB", "J.1")).toBe("---\ntype: event\nfoundry_uuid: J.1\n---\nB");
});

let dir: string;
let vault: string;
let docs: Map<string, any>;
let packs: Array<{ id: string }>;
let client: Client;
/** A pack whose writes fail, as a locked one does. */
let broken: string | undefined;
let teardown: () => Promise<void>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "vtm-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  docs = new Map();
  packs = [];
  broken = undefined;
  const hub = await newHub();
  const missing = () => Object.assign(new Error("No document"), { code: "NOT_FOUND" });
  const world = fakeWorld(hub.port, "vtm", (cmd, args) => {
    if (cmd === "world.schema") return { system: "wod5e", wod5e: schema };
    if (cmd === "world.info") return { packs };
    if (cmd === "pack.ensure") { if (broken === `world.${args.name}`) throw new Error("pack is locked"); if (!packs.some((p) => p.id === `world.${args.name}`)) packs.push({ id: `world.${args.name}` }); return {}; }
    if (cmd === "doc.search" && args.pack) return { results: [...docs].filter(([, d]) => d.pack === args.pack).map(([uuid, d]) => ({ uuid, name: d.name, type: d.type })) };
    if (cmd === "doc.search") return { results: [...docs].filter(([, d]) => d.documentType === args.type && d.name.includes(args.query)).map(([uuid, d]) => ({ uuid, name: d.name })) };
    if (cmd === "doc.get") return { documents: args.uuids.map((uuid: string) => { if (!docs.has(uuid)) throw missing(); return docs.get(uuid); }) };
    if (cmd === "doc.create") {
      return { created: args.documents.map((data: any) => {
        const id = `id${docs.size}`;
        const uuid = args.parentUuid ? `${args.parentUuid}.${args.type}.${id}` : `${args.type}.${id}`;
        const doc = { uuid, name: data.name, documentType: args.type, type: data.type ?? null, folder: args.folder ?? null, pack: args.pack, data: { pages: [], ...structuredClone(data), _id: id } };
        docs.set(uuid, doc);
        if (args.parentUuid) docs.get(args.parentUuid).data.pages.push(doc.data);
        return { uuid, mismatches: [] };
      }) };
    }
    if (cmd === "doc.update") {
      return { results: args.updates.map(({ uuid, changes }: any) => {
        const doc = docs.get(uuid);
        if (changes["system.group"]) doc.data.system.group = changes["system.group"];
        else Object.assign(doc.data, changes);
        if (changes.name) doc.name = changes.name;
        return { uuid, ok: true, mismatches: [] };
      }) };
    }
    throw new Error(cmd);
  });
  await until(() => world.states.includes("connected"));
  const bridge = new Bridge({ port: hub.port, token: TOKEN, world: "vtm", spawnHub: () => {} });
  const server = new McpServer({ name: "t", version: "1" });
  registerVtmTools(server, bridge, { vaultPath: vault, backupDir: join(dir, "backups") });
  client = new Client({ name: "t", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  teardown = async () => { await client.close(); bridge.close(); world.client.stop(); await hub.close(); rmSync(dir, { recursive: true, force: true }); };
});
afterEach(() => teardown());

async function call(name: string, args: object) {
  const r: any = await client.callTool({ name, arguments: args as any });
  return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text);
}
const only = () => [...docs.values()][0];

test("PC: derived tracks, specialties, embedded powers", async () => {
  await call("vtm_create_pc", {
    name: "Ada", attributes, skills: { "Animal Ken": 2, Stealth: 3 }, specialties: { Stealth: ["Crowds"] }, disciplines: { "Blood Sorcery": 1 },
    items: [{ type: "power", name: "P", discipline: "Auspex", level: 1, dicePool: "Resolve + Auspex", book: "Core", page: "249" }],
  });
  expect(only().data).toMatchObject({
    type: "vampire",
    system: { health: { max: 5, value: 5 }, willpower: { max: 5 }, skills: { animalken: { value: 2 }, stealth: { value: 3, bonuses: [{ source: "Crowds", value: 1, paths: ["skills.stealth"] }] } }, disciplines: { sorcery: { value: 1, visible: true } } },
    items: [{ type: "power", system: { discipline: "auspex", dicepool: { pool0000: { path: "attributes.resolve" }, pool0001: { path: "disciplines.auspex" } }, source: { book: "Core", page: "249" } } }],
  });
});

test("unknown names and missing attributes are refused before anything is written", async () => {
  expect((await call("vtm_create_pc", { name: "A", attributes, skills: { Juggling: 1 } })).error).toContain('UNKNOWN_KEY: "Juggling"');
  expect((await call("vtm_create_pc", { name: "A", attributes: { Strength: 1 } })).error).toContain("MISSING_ATTRIBUTES");
  expect((await call("vtm_create_npc", { name: "A", kind: "vampire", disciplines: { Dementation: 2 } })).error).toContain("UNKNOWN_KEY");
  expect(docs.size).toBe(0);
});

test("coterie links both ways and refuses a member who already has one", async () => {
  await call("vtm_create_npc", { name: "M", kind: "mortal" });
  const uuid = only().uuid;
  await call("vtm_create_coterie", { name: "C", memberUuids: [uuid] });
  const group = [...docs.values()].find((d) => d.type === "group");
  expect(group.data.system.members).toEqual([uuid]);
  expect(docs.get(uuid).data.system.group).toBe(group.data._id);
  expect((await call("vtm_create_coterie", { name: "D", memberUuids: [uuid] })).error).toContain("ALREADY_GROUPED");
});

test("sync: links resolve between new notes, secrets stay private, re-running makes no duplicates", async () => {
  writeFileSync(join(vault, "NPC - Dex.md"), npcNote("- General pool (good at): Physical 6\n- Disciplines: Potence"));
  writeFileSync(join(vault, "Loc - Abbey.md"), "---\ntype: location\ndistrict: Soho\n---\n\n# Overview\n- Run by [[NPC - Dex|Dex]] and [[NPC - Nobody]].\n\n# Notes\n- Wrinkle.\n");
  const paths = ["NPC - Dex.md", "Loc - Abbey.md"];
  const first = await call("vtm_sync_note", { paths });
  expect(first.synced.map((s: any) => s.action)).toEqual(["created", "created"]);
  const actor = [...docs.values()].find((d) => d.documentType === "Actor");
  const journal = [...docs.values()].find((d) => d.documentType === "JournalEntry");
  expect(readFileSync(join(vault, "NPC - Dex.md"), "utf8")).toContain(`foundry_uuid: ${actor.uuid}\n`);
  expect(actor.data.system.biography).toContain(`@UUID[${journal.uuid}]{the Abbey}`);
  expect(actor.data.system.biography).not.toContain("Hidden");
  expect(actor.data.system.privatenotes).toContain("Hidden thing");
  const [open, gm] = journal.data.pages;
  expect(open.text.content).toContain(`@UUID[${actor.uuid}]{Dex} and Nobody.`);
  expect(open.text.content).not.toMatch(/Wrinkle|Soho/);
  expect(gm).toMatchObject({ ownership: { default: 0 } });
  expect(gm.text.content).toMatch(/Soho[\s\S]*Wrinkle/);

  const size = docs.size;
  const again = await call("vtm_sync_note", { paths });
  expect(again.synced.map((s: any) => s.action)).toEqual(["updated", "updated"]);
  expect(again.backup).toBeTruthy();
  expect(docs.size).toBe(size);

  // The UUID was lost from the note: the flag still finds the document.
  writeFileSync(join(vault, "NPC - Dex.md"), npcNote("- Physical 6"));
  expect((await call("vtm_sync_note", { paths: ["NPC - Dex.md"] })).synced[0]).toMatchObject({ action: "updated", uuid: actor.uuid });
  expect(docs.size).toBe(size);
});

test("sync: stays inside the vault, leaves PCs alone, confirms bulk updates", async () => {
  writeFileSync(join(dir, "outside.md"), "x");
  writeFileSync(join(vault, "PC - Ada.md"), "---\ntype: pc\n---\n");
  expect((await call("vtm_sync_note", { paths: ["../outside.md"] })).error).toContain("BAD_PATH");
  expect((await call("vtm_sync_note", { paths: ["PC - Ada.md"] })).error).toContain("UNSUPPORTED_NOTE");
  const paths = Array.from({ length: 11 }, (_, i) => `Event - ${i}x.md`);
  for (const p of paths) writeFileSync(join(vault, p), "---\ntype: event\n---\n\nText\n");
  expect((await call("vtm_sync_note", { paths })).synced).toHaveLength(11);
  const preview = await call("vtm_sync_note", { paths });
  expect(preview.confirmationRequired).toBe(true);
  expect((await call("vtm_sync_note", { paths, confirmationToken: preview.confirmationToken })).synced).toHaveLength(11);
});

test("library: loads a pack, updates in place, confirms bulk overwrites, rejects bad files", async () => {
  const power = (i: number, dicePool = "Resolve + Auspex") => ({ type: "power", name: `P${i}`, discipline: "Auspex", level: 1, dicePool });
  const write = (items: object[]) => writeFileSync(join(vault, "a.json"), JSON.stringify({ pack: { name: "vtm-x", label: "X", folder: "Auspex" }, items }));
  const paths = ["a.json"];
  write([power(1)]);
  expect((await call("vtm_load_library", { paths })).loaded[0]).toMatchObject({ pack: "world.vtm-x", created: 1, updated: 0 });
  write([power(1, "Auspex"), power(2)]);
  const second = await call("vtm_load_library", { paths });
  expect(second.loaded[0]).toMatchObject({ created: 1, updated: 1 });
  expect(second.backup).toBeTruthy();
  expect(docs.size).toBe(2);
  expect(only().data.system.dicepool).toEqual({ pool0000: { path: "disciplines.auspex" }, "-=pool0001": null });

  const many = Array.from({ length: 11 }, (_, i) => power(i));
  write(many);
  await call("vtm_load_library", { paths });
  const preview = await call("vtm_load_library", { paths });
  expect(preview.confirmationRequired).toBe(true);
  write(many.map((p) => ({ ...p, level: 2 })));
  expect((await call("vtm_load_library", { paths, confirmationToken: preview.confirmationToken })).error).toContain("CONFIRMATION_MISMATCH");

  write([power(1), power(1)]);
  expect((await call("vtm_load_library", { paths })).error).toContain("twice");
  write([{ ...power(1), colour: "red" }]);
  expect((await call("vtm_load_library", { paths })).error).toContain("BAD_LIBRARY_FILE");
});

test("library: loads ready-made characters", async () => {
  const wolf = { sheet: "npc", name: "Wolf", kind: "mortal", pools: { physical: 6 }, health: 6 };
  const write = (file: object) => writeFileSync(join(vault, "npcs.json"), JSON.stringify({ pack: { name: "vtm-foes", label: "Foes" }, ...file }));
  const load = () => call("vtm_load_library", { paths: ["npcs.json"] });
  const size = docs.size;
  write({ actors: [wolf] });
  expect((await load()).loaded[0]).toMatchObject({ pack: "world.vtm-foes", created: 1, updated: 0 });
  expect([...docs.values()].at(-1)).toMatchObject({ documentType: "Actor", data: { name: "Wolf", type: "spc" } });
  write({ actors: [{ ...wolf, health: 7 }] });
  expect((await load()).loaded[0]).toMatchObject({ created: 0, updated: 1 });
  expect(docs.size).toBe(size + 1);
  expect([...docs.values()].at(-1).data.system.health.max).toBe(7);
  write({ actors: [wolf], items: [{ type: "gear", name: "Bag" }] });
  expect((await load()).error).toContain("not both");
});

test("sync: a copied note cannot overwrite the original's document", async () => {
  writeFileSync(join(vault, "NPC - Dex.md"), npcNote("- Physical 6"));
  const [{ uuid }] = (await call("vtm_sync_note", { paths: ["NPC - Dex.md"] })).synced;
  const copy = readFileSync(join(vault, "NPC - Dex.md"), "utf8");
  writeFileSync(join(vault, "NPC - Eve.md"), copy);
  expect((await call("vtm_sync_note", { paths: ["NPC - Eve.md"] })).error).toMatch(/WRONG_DOCUMENT.*belongs to NPC - Dex.md/);
  writeFileSync(join(vault, "Loc - Eve.md"), copy.replace("type: npc", "type: location"));
  expect((await call("vtm_sync_note", { paths: ["Loc - Eve.md"] })).error).toContain("which is an Actor");
  expect(docs.get(uuid).name).toBe("Dex");
  // Renaming the note keeps its document.
  rmSync(join(vault, "NPC - Dex.md"));
  expect((await call("vtm_sync_note", { paths: ["NPC - Eve.md"] })).synced[0]).toMatchObject({ action: "updated", uuid });
  expect(docs.get(uuid)).toMatchObject({ name: "Eve", data: { flags: { "foundry-mcp": { note: "NPC - Eve.md" } } } });
});

test("sync: a confirmation covers the text and the documents that were previewed", async () => {
  const paths = Array.from({ length: 11 }, (_, i) => `Event - ${i}x.md`);
  for (const p of paths) writeFileSync(join(vault, p), "---\ntype: event\n---\n\nText\n");
  await call("vtm_sync_note", { paths });
  const { confirmationToken } = await call("vtm_sync_note", { paths });
  writeFileSync(join(vault, paths[0]), `${readFileSync(join(vault, paths[0]), "utf8")}More\n`);
  expect((await call("vtm_sync_note", { paths, confirmationToken })).error).toContain("CONFIRMATION_MISMATCH");
});

test("two loads at once make one document, and one failing file does not hide the others", async () => {
  writeFileSync(join(vault, "Loc - A.md"), "---\ntype: location\n---\n# O\nx\n");
  await Promise.all([1, 2].map(() => call("vtm_sync_note", { paths: ["Loc - A.md"] })));
  expect([...docs.values()].filter((d) => d.documentType === "JournalEntry")).toHaveLength(1);

  const write = (file: string, pack: string, items: object[]) => writeFileSync(join(vault, file), JSON.stringify({ pack: { name: pack, label: pack }, items }));
  const gear = (name: string) => ({ type: "gear", name });
  write("a.json", "p", [gear("A ")]);
  write("b.json", "p", [gear("A")]);
  write("c.json", "q", [gear("C")]);
  expect((await call("vtm_load_library", { paths: ["a.json", "b.json"] })).error).toContain("twice");
  expect((await call("vtm_load_library", { paths: ["a.json", "./a.json", "c.json"] })).loaded).toHaveLength(2);
  expect((await call("vtm_load_library", { paths: ["a.json"] })).loaded[0]).toMatchObject({ created: 0, updated: 1 });
  broken = "world.p";
  const { loaded } = await call("vtm_load_library", { paths: ["a.json", "c.json"] });
  expect(loaded).toMatchObject([{ failed: expect.stringContaining("locked") }, { updated: 1 }]);
});

test("library: what a file no longer says is removed from the item", async () => {
  const load = async (extra: object) => {
    writeFileSync(join(vault, "a.json"), JSON.stringify({ pack: { name: "p", label: "P" }, items: [{ type: "power", name: "X", discipline: "Auspex", level: 1, ...extra }] }));
    await call("vtm_load_library", { paths: ["a.json"] });
    return only().data.flags["foundry-mcp"];
  };
  await load({ amalgam: { Obfuscate: 2 }, labelOnly: true });
  expect(await load({ amalgam: { Potence: 1 } })).toEqual({ requires: { disciplines: { potence: 1, "-=obfuscate": null }, powers: [] }, "-=labelOnly": null });
});
