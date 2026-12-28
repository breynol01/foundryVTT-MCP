// @vitest-environment jsdom
import { beforeEach, expect, test } from "vitest";
// @ts-ignore plain JS module shipped to Foundry
import { onAddPower, onPreUpdateActor, onUpdateActor, listPowers } from "../../foundry-mcp/scripts/powers.js";

const g = globalThis as any;
let actor: any;
let answers: any[];
let dialogs: any[];
let notes: string[];
const power = (name: string, discipline: string, level: number, requires?: object) => ({
  uuid: name, name, type: "power", visible: true, system: { discipline, level, cost: 1, source: { book: "Core", page: "1" }, description: `<p>About ${name}</p>` },
  flags: requires ? { "foundry-mcp": { requires } } : {},
});
const library = [
  power("Cloak", "obfuscate", 1), power("Silence", "obfuscate", 1), power("Passage", "obfuscate", 2),
  power("Conceal", "obfuscate", 2, { disciplines: { auspex: 3 }, powers: [] }), power("Vanish", "obfuscate", 2, { disciplines: {}, powers: ["Cloak"] }),
  power("Only", "potence", 1), power("Taste", "sorcery", 1), power("Walk", "rituals", 1), power("Babel", "rituals", 2), power("Bloodstone", "rituals", 1),
];
const saved = () => actor._source.system.disciplines;
const names = () => actor.items.map((i: any) => i.name);
const setDots = async (key: string, value: number, options: any = {}, user = "me") => {
  const changes = { system: { disciplines: { [key]: { value } } } };
  onPreUpdateActor(actor, changes, options);
  // Foundry resets the prepared copy to the stored one; WoD5e only refills it after the hooks have run.
  saved()[key] = { ...saved()[key], value };
  await onUpdateActor(actor, changes, options, user);
};
const settle = () => new Promise((r) => setTimeout(r, 5));

beforeEach(() => {
  answers = []; dialogs = []; notes = [];
  actor = {
    uuid: "Actor.a", name: "Ada", type: "vampire", sheet: { rendered: true }, items: [] as any[],
    system: { disciplines: {} }, _source: { system: { disciplines: {} as any } },
    createEmbeddedDocuments: async (_t: string, data: any[]) => { actor.items.push(...data); },
  };
  g.WOD5E = { Disciplines: { getList: () => Object.fromEntries(["obfuscate", "auspex", "potence", "sorcery", "rituals"].map((k) => [k, { displayName: k }])) } };
  g.ui = { notifications: { info: (m: string) => notes.push(m), error: (m: string) => notes.push(m) } };
  g.fromUuid = async (uuid: string) => library.find((p) => p.uuid === uuid) ?? null;
  g.game = {
    user: { id: "me" }, system: { id: "wod5e" }, i18n: { localize: (s: string) => s },
    items: Object.assign([], { fromCompendium: (d: any) => ({ name: d.name, type: d.type, system: d.system }) }),
    packs: [{ documentName: "Item", visible: true, index: library, getDocuments: async () => library }],
  };
  g.foundry = { applications: { api: { DialogV2: { wait: async (d: any) => { dialogs.push(d); const a = answers.shift() ?? null; return typeof a === "function" ? a() : a; } } } } };
});

test("two new dots ask twice, the first time for a level 1 power only", async () => {
  answers = ["Silence", "Passage"];
  await setDots("obfuscate", 2);
  expect(names()).toEqual(["Silence", "Passage"]);
  const first = new DOMParser().parseFromString(dialogs[0].content, "text/html");
  expect([...first.querySelectorAll("input:not([disabled])")].map((i: any) => i.value)).toEqual(["Cloak", "Silence"]);
  expect(first.body.textContent).toContain("About Passage");
});

test("amalgams, prerequisites and level say why a power is locked", async () => {
  saved().obfuscate = { value: 1 };
  const locked = Object.fromEntries((await listPowers(actor, "obfuscate")).map((c: any) => [c.label, c.locked]));
  expect(locked).toEqual({ Cloak: null, Silence: null, Passage: "Needs a level 2 pick", Conceal: "Needs a level 2 pick, auspex 3", Vanish: "Needs a level 2 pick, Cloak" });
  actor.items = [library[0]];
  saved().obfuscate = { value: 2 };
  saved().auspex = { value: 3 };
  expect((await listPowers(actor, "obfuscate")).every((c: any) => !c.locked)).toBe(true);
});

test("a single legal power is added without asking; closing the list adds nothing", async () => {
  await setDots("potence", 1);
  expect([names(), dialogs.length, notes.length]).toEqual([["Only"], 0, 1]);
  await setDots("obfuscate", 1);
  expect([names(), dialogs.length]).toEqual([["Only"], 1]);
});

test("the first Blood Sorcery dot also offers one level 1 ritual", async () => {
  answers = ["Walk"];
  await setDots("sorcery", 1);
  expect(names()).toEqual(["Taste", "Walk"]);
  expect(dialogs[0].content).not.toContain("Babel");
});

test("lowering dots never asks, and points out extra powers", async () => {
  actor.items = [library[0], library[1]];
  saved().obfuscate = { value: 2 };
  await setDots("obfuscate", 1);
  expect([dialogs.length, notes.length, names().length]).toEqual([0, 1, 2]);
});

test("dots lowered while the list is open add nothing", async () => {
  answers = [() => { saved().obfuscate = { value: 0 }; return "Cloak"; }];
  await setDots("obfuscate", 1);
  expect(names()).toEqual([]);
});

test("ignores bridge edits, closed sheets, other users and NPCs", async () => {
  await setDots("obfuscate", 1, { foundryMcpBridge: true });
  await setDots("obfuscate", 2, {}, "someone else");
  actor.sheet.rendered = false;
  await setDots("obfuscate", 3);
  actor.sheet.rendered = true;
  actor.type = "spc";
  await setDots("obfuscate", 4);
  expect(onAddPower(actor, "obfuscate")).toBe(false);
  expect(dialogs).toEqual([]);
});

test("the + offers the list, with a blank power as a way out", async () => {
  saved().obfuscate = { value: 1 };
  answers = ["blank"];
  expect(onAddPower(actor, "obfuscate")).toBe(true);
  await settle();
  expect(actor.items).toMatchObject([{ name: "New obfuscate Power", system: { discipline: "obfuscate" } }]);
  expect(onAddPower(actor, undefined)).toBe(false);
});

test("selecting another Discipline clears the power shown; its own Discipline keeps it", () => {
  const updates: object[] = [];
  actor.items = [{ ...library[0], id: "cloak", update: (c: object) => updates.push(c) }];
  actor._source.system.selectedDisciplinePower = "cloak";
  const select = (system: object) => { const changes: any = { system }; onPreUpdateActor(actor, changes, {}); return changes.system; };
  expect(select({ selectedDiscipline: "obfuscate" })).toEqual({ selectedDiscipline: "obfuscate" });
  expect(select({ selectedDisciplinePower: "other" })).toEqual({ selectedDisciplinePower: "other" });
  expect(updates).toEqual([]);
  expect(select({ selectedDiscipline: "auspex" })).toEqual({ selectedDiscipline: "auspex", selectedDisciplinePower: "" });
  expect(updates).toEqual([{ "system.selected": false }]);
});
