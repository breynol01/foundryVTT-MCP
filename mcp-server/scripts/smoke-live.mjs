// Live round trip against the pinned world. Creates "ZZ Test" documents and deletes only those.
// Usage: FOUNDRY_WORLD=vtm node scripts/smoke-live.mjs   (world open as GM, bridge connected)
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "smoke", version: "1" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [new URL("../dist/server.js", import.meta.url).pathname], env: process.env, stderr: "ignore" }));
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 190_000 });
  if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
  return JSON.parse(r.content[0].text);
};
const snapshot = async () => {
  const { counts, folders } = await call("foundry_world_info");
  return { counts, folders: folders.map((f) => f.id).sort() };
};
const made = [];
const remove = async (uuids) => {
  const { confirmationToken } = await call("foundry_delete", { uuids });
  const { results } = await call("foundry_delete", { uuids, confirmationToken });
  assert.ok(results.every((r) => r.ok), JSON.stringify(results));
};
const before = await snapshot();
const step = (msg) => console.log(`ok  ${msg}`);

try {
  const make = async (type, documents, extra = {}) => {
    const { created } = await call("foundry_create", { type, documents, ...extra });
    if (!extra.parentUuid) made.push(...created.map((c) => c.uuid));
    for (const c of created) assert.deepEqual(c.mismatches, [], `${type} ${c.type}: dropped ${c.mismatches}`);
    return created;
  };
  const attributes = { strength: { value: 2 }, dexterity: { value: 3 }, stamina: { value: 2 } };
  const [pc] = await make("Actor", [{ name: "ZZ Test PC", type: "vampire", system: {
    attributes, skills: { stealth: { value: 3 } }, disciplines: { auspex: { value: 2, visible: true } },
    hunger: { value: 2 }, humanity: { value: 6 }, blood: { potency: 1, generation: "12th" }, health: { max: 5 }, headers: { concept: "Test" } } }], { folder: "ZZ Test/PCs" });
  step("create PC in nested folder");
  await make("Actor", [{ name: "ZZ Test NPC", type: "spc", system: {
    spcType: "vampire", standarddicepools: { physical: { value: 4 }, social: { value: 3 }, mental: { value: 5 } },
    exceptionaldicepools: { politics: { value: 7, active: true } }, generaldifficulty: { normal: 3, strongest: 4 }, settings: { enableDisciplines: true } } }], { folder: "ZZ Test" });
  step("create NPC");
  const types = ["power", "clan", "predatorType", "feature", "boon", "resonance", "weapon", "armor", "gear"];
  const source = { book: "Test", page: "1" };
  const items = await make("Item", types.map((type) => ({ name: `ZZ Test ${type}`, type, system: { description: "<p>x</p>", source } })), { folder: "ZZ Test" });
  step(`create ${items.length} item types`);
  const power = { name: "ZZ Test Power", type: "power", system: { discipline: "auspex", level: 1, cost: 1, dicepool: { aaaaaaaa: { path: "attributes.resolve" }, bbbbbbbb: { path: "disciplines.auspex" } }, source } };
  const [embedded] = await make("Item", [power], { parentUuid: pc.uuid });
  step("embed a power on the PC");
  await make("JournalEntry", [{ name: "ZZ Test Journal", pages: [{ name: "Public", type: "text", text: { content: "<p>a</p>", format: 1 } }, { name: "Secrets", type: "text", text: { content: "<p>b</p>", format: 1 }, ownership: { default: 0 } }] }], { folder: "ZZ Test" });
  step("create journal with a GM-only page");

  const found = await call("foundry_search", { type: "Actor", query: "zz test", folder: "ZZ Test" });
  assert.equal(found.total, 2);
  const { results, backup } = await call("foundry_update", { updates: [{ uuid: pc.uuid, changes: { "system.hunger.value": 4, name: "ZZ Test PC edited" } }, { uuid: embedded.uuid, changes: { "system.level": 2 } }] });
  assert.ok(backup && results.every((r) => r.ok && r.mismatches.length === 0), JSON.stringify(results));
  const { documents: [stored] } = await call("foundry_get", { uuids: [pc.uuid] });
  assert.equal(stored.data.system.hunger.value, 4);
  assert.equal(stored.data.system.skills.stealth.value, 3);
  assert.equal(stored.data.items[0].system.level, 2);
  step("search, update and read back");

  const track = ({ created }) => {
    made.push(...created.map((c) => c.uuid));
    for (const c of created) assert.deepEqual(c.mismatches, [], `${c.name}: dropped ${c.mismatches}`);
    return created[0].uuid;
  };
  const nine = Object.fromEntries(["Strength", "Dexterity", "Stamina", "Charisma", "Manipulation", "Composure", "Intelligence", "Wits", "Resolve"].map((a) => [a, 2]));
  const ada = track(await call("vtm_create_pc", { name: "ZZ Test Ada", folder: "ZZ Test", attributes: nine, skills: { "Animal Ken": 1, Stealth: 3 }, specialties: { Stealth: ["Crowds"] }, disciplines: { "Blood Sorcery": 1, Auspex: 2 },
    items: [{ type: "power", name: "ZZ Power", discipline: "Auspex", level: 1, dicePool: "Resolve + Auspex" }, { type: "clan", name: "ZZ Clan", bane: "<p>x</p>" }, { type: "feature", name: "ZZ Merit", featureType: "merit", points: 2 }] }));
  const npc = track(await call("vtm_create_npc", { name: "ZZ Test Ned", folder: "ZZ Test", kind: "vampire", pools: { physical: 5, social: 3 }, exceptional: { Politics: 7 }, disciplines: { Potence: 2, Celerity: null }, difficulty: { normal: 3, strongest: 4 }, health: 6 }));
  const coterie = await call("vtm_create_coterie", { name: "ZZ Test Coterie", folder: "ZZ Test", memberUuids: [ada, npc], chasse: 1 });
  const group = track(coterie);
  assert.ok(coterie.members.results.every((r) => r.ok && !r.mismatches.length), JSON.stringify(coterie.members));
  const { documents } = await call("foundry_get", { uuids: [ada, npc, group] });
  assert.equal(documents[0].data.system.health.max, 5);
  assert.equal(documents[0].data.items.length, 3);
  assert.equal(documents[1].data.system.group, documents[2].uuid.split(".").pop());
  assert.deepEqual(documents[2].data.system.members, [ada, npc]);
  step("vtm_* builders: PC, NPC and coterie");
} finally {
  if (made.length) await remove(made);
  const leftover = (await call("foundry_world_info")).folders.filter((f) => !before.folders.includes(f.id) && f.path.startsWith("ZZ Test"));
  if (leftover.length) await remove(leftover.sort((a, b) => b.path.length - a.path.length).map((f) => `Folder.${f.id}`));
  assert.deepEqual(await snapshot(), before, "world differs from before the run");
  step("clean up; world matches its starting state");
  await client.close();
}
