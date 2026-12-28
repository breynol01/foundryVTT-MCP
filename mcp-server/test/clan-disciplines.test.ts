import { beforeEach, expect, test } from "vitest";
// @ts-ignore plain JS module shipped to Foundry
import { onClanAdded, onClanRemoved } from "../../foundry-mcp/scripts/clan-disciplines.js";

const g = globalThis as any;
let actor: any;
let updates: object[];
const clan = (id: string, disciplines?: string[]) => ({ id, type: "clan", parent: actor, flags: disciplines ? { "foundry-mcp": { disciplines } } : {} });

beforeEach(() => {
  updates = [];
  g.game = { user: { id: "me" }, system: { id: "wod5e" } };
  g.WOD5E = { Disciplines: { getList: () => ({ auspex: {}, celerity: {}, presence: {}, potence: {} }) } };
  // The prepared copy is empty while hooks run, as on a live sheet; only _source can be trusted.
  actor = { documentName: "Actor", type: "vampire", items: [], system: { disciplines: {} }, _source: { system: { disciplines: { presence: { value: 2, visible: true } } as any } }, update: async (c: object) => { updates.push(c); } };
});

test("a new clan shows its Disciplines and never touches dots", async () => {
  await onClanAdded(clan("t", ["auspex", "celerity", "presence", "not-in-this-world"]), {}, "me");
  expect(updates).toEqual([{ "system.disciplines.auspex.visible": true, "system.disciplines.celerity.visible": true, "system.disciplines.presence.visible": true }]);
});

test("changing clan hides only unused Disciplines the new clan lacks", async () => {
  for (const key of ["auspex", "celerity"]) actor._source.system.disciplines[key] = { visible: true };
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
