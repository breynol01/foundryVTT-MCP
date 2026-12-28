// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
// @ts-ignore plain JS module shipped to Foundry
import { barred, choosePredatorGains, onPredatorCreating, onPredatorRemoved } from "../../foundry-mcp/scripts/predator.js";

const g = globalThis as any;
let actor: any;
let shown: HTMLElement;
let act: (form: HTMLElement) => string | null;
let ids: number;

const feature = (name: string, featuretype: string) => ({ type: "feature", visible: true, uuid: name, name, system: { featuretype, points: 1, description: `<p>About ${name}</p>` } });
const type = (name: string, grants: object) => ({ type: "predatorType", name, uuid: name, system: {}, flags: { "foundry-mcp": { grants } } });
const hunter = type("Hunter", {
  specialties: [{ skill: "brawl", name: "Grappling" }, { skill: "occult", name: "A tradition", ask: "Which tradition?" }],
  disciplines: [{ key: "sorcery", clan: "Tremere" }, { key: "potence" }],
  humanity: -1,
  bloodPotency: 1,
  advantages: [[[{ item: "Contacts", points: 3, ask: "Who?" }]], [[{ item: "Fame", points: 1 }, { item: "Herd", points: 2 }], [{ item: "Herd", points: 3 }]]],
  excludes: { clans: ["Ventrue"], bloodPotency: 3 },
});
const other = type("Other", { specialties: [{ skill: "brawl", name: "Kindred" }], disciplines: [{ key: "animalism" }], humanity: 1, advantages: [] });

/** Applies dotted updates to `_source`, as Foundry does. */
const set = (path: string, value: unknown) => {
  const keys = path.split(".");
  const last = keys.pop()!;
  keys.reduce((o, k) => (o[k] ??= {}), actor._source)[last] = value;
};

beforeEach(() => {
  ids = 0;
  let items: any[] = [{ id: "clan", type: "clan", name: "Brujah", system: {}, flags: { "foundry-mcp": { disciplines: ["potence"] } } }];
  const view = () => Object.assign([...items], { get: (id: string) => items.find((i) => i.id === id) });
  actor = {
    type: "vampire",
    documentName: "Actor",
    name: "Ada",
    system: { gamesystem: "vampire" },
    _source: { system: { humanity: { value: 7 }, blood: { potency: 0 }, disciplines: { potence: { visible: true, value: 2 } }, skills: { brawl: { value: 1, bonuses: [{ source: "Mine" }] }, occult: { value: 1 } } } },
    get items() { return view(); },
    createEmbeddedDocuments: async (_t: string, data: any[], options: any) => {
      expect(options).toMatchObject({ keepId: true });
      items.push(...structuredClone(data).map((d) => ({ ...d, id: d._id })));
    },
    deleteEmbeddedDocuments: async (_t: string, gone: string[]) => { items = items.filter((i) => !gone.includes(i.id)); },
    update: async (changes: Record<string, unknown>) => { for (const [k, v] of Object.entries(changes)) set(k, structuredClone(v)); },
  };
  const names = (keys: string[]) => ({ getList: () => Object.fromEntries(keys.map((k) => [k, { displayName: k }])) });
  g.WOD5E = { Skills: names(["brawl", "occult"]), Disciplines: names(["sorcery", "potence", "animalism"]) };
  g.game = {
    items: Object.assign([feature("Contacts", "background"), feature("Fame", "background"), feature("Herd", "background")], { fromCompendium: (d: any) => structuredClone({ name: d.name, type: d.type, system: d.system, flags: d.flags }) }),
    packs: [],
    user: { id: "me" },
    system: { id: "wod5e" },
  };
  g.ui = { notifications: { info: () => {} } };
  g.foundry = {
    utils: { randomID: () => `id${++ids}` },
    applications: { api: { DialogV2: { wait: async (d: any) => {
      shown = document.createElement("form");
      shown.innerHTML = d.content;
      const action = act(shown);
      if (!action) return null;
      const button = d.buttons.find((b: any) => b.action === action);
      return button.callback ? button.callback(null, { form: shown }) : action;
    } } } },
  };
  act = () => "add";
});

const system = () => actor._source.system;
const features = () => actor.items.filter((i: any) => i.type === "feature").map((i: any) => `${i.name} ${i.system.points}`);
const pick = (form: HTMLElement, name: string, value: number) => { form.querySelector<HTMLInputElement>(`[name="${name}"][value="${value}"]`)!.checked = true; };

test("adds the specialty, dot, ratings and advantages that were picked, and keeps what was there", async () => {
  act = (form) => {
    pick(form, "group-0", 1);
    form.querySelector<HTMLInputElement>('[name="note-0-1-0"]')!.value = "Voodoo";
    form.querySelector<HTMLInputElement>('[name="note-2-0-0"]')!.value = "smugglers";
    return "add";
  };
  await choosePredatorGains(actor, hunter);
  expect(shown.textContent).toContain("Tremere only");
  expect(shown.textContent).toContain("Humanity −1 (7 → 6)");
  expect(system()).toMatchObject({ humanity: { value: 6 }, blood: { potency: 1 }, disciplines: { potence: { value: 3 } } });
  expect(system().disciplines.sorcery).toBeUndefined();
  expect(system().skills.occult.bonuses).toEqual([{ source: "Voodoo", value: 1, paths: ["skills.occult"], displayWhenInactive: true }]);
  expect(system().skills.brawl.bonuses).toEqual([{ source: "Mine" }]);
  expect(features()).toEqual(["Contacts: smugglers 3", "Fame 1", "Herd 2"]);
});

test("switching type takes back exactly what the old one gave", async () => {
  await choosePredatorGains(actor, hunter);
  expect(system().skills.brawl.bonuses.map((b: any) => b.source)).toEqual(["Mine", "Grappling"]);
  await choosePredatorGains(actor, other);
  expect(shown.textContent).toContain("takes back what Hunter gave you");
  expect(shown.textContent).toContain("(7 → 8)");
  expect(system()).toMatchObject({ humanity: { value: 8 }, blood: { potency: 0 }, disciplines: { potence: { value: 2, visible: true }, animalism: { value: 1, visible: true } } });
  expect(system().skills.brawl.bonuses.map((b: any) => b.source)).toEqual(["Mine", "Kindred"]);
  expect(features()).toEqual([]);
  expect(actor.items.filter((i: any) => i.type === "predatorType").map((i: any) => i.name)).toEqual(["Other"]);
  act = () => "type";
  await choosePredatorGains(actor, hunter);
  expect(system()).toMatchObject({ humanity: { value: 7 }, disciplines: { animalism: { value: 0, visible: false } } });
  expect(features()).toEqual([]);
});

test("reopening the same type remembers the choices and never adds twice", async () => {
  act = (form) => { pick(form, "group-3", 1); form.querySelector<HTMLInputElement>('[name="note-2-0-0"]')!.value = "smugglers"; return "add"; };
  await choosePredatorGains(actor, hunter);
  const after = structuredClone(system());
  act = () => "add";
  await choosePredatorGains(actor, hunter);
  expect(features()).toEqual(["Contacts: smugglers 3", "Herd 3"]);
  expect(system()).toEqual(after);
});

test("closing the window changes nothing", async () => {
  await choosePredatorGains(actor, hunter);
  const before = JSON.stringify([system(), actor.items]);
  act = () => null;
  await choosePredatorGains(actor, other);
  expect(JSON.stringify([system(), actor.items])).toBe(before);
});

test("says who may not take a type", () => {
  expect(barred(actor, hunter)).toBeNull();
  system().blood.potency = 3;
  expect(barred(actor, hunter)).toBe("Not with Blood Potency 3 or more");
  actor.items[0].name = "Ventrue";
  expect(barred(actor, hunter)).toBe("Not for Ventrue");
});

test("a specialty in a Skill the character lacks becomes a dot in that Skill, and is taken back as one", async () => {
  system().skills.occult.value = 0;
  act = (form) => { pick(form, "group-0", 1); expect(form.textContent).toContain("you gain one instead"); return "add"; };
  await choosePredatorGains(actor, hunter);
  expect(system().skills.occult).toEqual({ value: 1 });
  act = () => "add";
  await choosePredatorGains(actor, hunter);
  expect(system().skills.occult).toEqual({ value: 1 });
  await choosePredatorGains(actor, other);
  expect(system().skills.occult).toEqual({ value: 0 });
});

test("an advantage picked again keeps what was changed on it", async () => {
  await choosePredatorGains(actor, hunter);
  const contacts = actor.items.find((i: any) => i.name === "Contacts");
  contacts.system.points = 5;
  await choosePredatorGains(actor, hunter);
  expect(shown.textContent).toContain("Contacts •••••");
  expect(features()).toEqual(["Contacts 5", "Fame 1", "Herd 2"]);
});

test("Blood Potency never goes below 0", async () => {
  await choosePredatorGains(actor, hunter);
  system().blood.potency = 0;
  await choosePredatorGains(actor, other);
  expect(system().blood.potency).toBe(0);
});

test("removing the type, as dragging another one on does, takes its gains back once", async () => {
  const before = structuredClone(system());
  await choosePredatorGains(actor, hunter);
  const held = actor.items.find((i: any) => i.type === "predatorType");
  await actor.deleteEmbeddedDocuments("Item", [held.id]);
  await onPredatorRemoved({ ...held, parent: actor }, {}, "someone else");
  await onPredatorRemoved({ ...held, parent: actor }, { foundryMcpPredator: true }, "me");
  expect(features()).toHaveLength(3);
  await onPredatorRemoved({ ...held, parent: actor }, {}, "me");
  expect(features()).toEqual([]);
  expect(system()).toEqual(before);
});

test("a type copied from another character drops that character's record", () => {
  const updateSource = vi.fn();
  const copied = { type: "predatorType", flags: { "foundry-mcp": { gained: { humanity: -1 } } }, updateSource };
  onPredatorCreating(copied, {}, { foundryMcpPredator: true });
  expect(updateSource).not.toHaveBeenCalled();
  onPredatorCreating(copied, {}, {});
  expect(updateSource).toHaveBeenCalledWith({ "flags.foundry-mcp.-=gained": null });
});
