import { beforeEach, expect, test } from "vitest";
// @ts-ignore plain JS module shipped to Foundry
import { onClanAdded, onClanRemoved } from "../../foundry-mcp/scripts/clan-disciplines.js";

let actor: any;
let updates: object[];
const clan = (id: string, disciplines?: string[]) => ({ id, type: "clan", parent: actor, flags: disciplines ? { "foundry-mcp": { disciplines } } : {} });

beforeEach(() => {
  updates = [];
  (globalThis as any).game = { user: { id: "me" }, system: { id: "wod5e" } };
  const none = { value: 0, visible: false };
  actor = { documentName: "Actor", type: "vampire", items: [], system: { disciplines: { auspex: { ...none }, celerity: { ...none }, presence: { value: 2, visible: true }, potence: { ...none } } }, update: async (c: object) => { updates.push(c); } };
});

test("a new clan shows its Disciplines and never touches dots", async () => {
  await onClanAdded(clan("t", ["auspex", "celerity", "presence"]), {}, "me");
  expect(updates).toEqual([{ "system.disciplines.auspex.visible": true, "system.disciplines.celerity.visible": true }]);
});

test("changing clan hides only unused Disciplines the new clan lacks", async () => {
  for (const key of ["auspex", "celerity"]) actor.system.disciplines[key].visible = true;
  const old = clan("t", ["auspex", "celerity", "presence"]);
  actor.items = [old, clan("b", ["celerity", "potence", "presence"])];
  await onClanRemoved(old, {}, "me");
  expect(updates).toEqual([{ "system.disciplines.auspex.visible": false }]);
});

test("a Discipline with a power stays", async () => {
  const old = clan("t", ["auspex"]);
  actor.items = [old, { id: "p", type: "power", system: { discipline: "auspex" } }];
  await onClanRemoved(old, {}, "me");
  expect(updates).toEqual([]);
});

test("ignores other users, other actor types and clans without the list", async () => {
  await onClanAdded(clan("t", ["auspex"]), {}, "someone else");
  await onClanAdded(clan("x"), {}, "me");
  actor.type = "ghoul";
  await onClanAdded(clan("t", ["auspex"]), {}, "me");
  expect(updates).toEqual([]);
});
