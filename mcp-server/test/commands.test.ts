import { beforeEach, expect, test, vi } from "vitest";
// @ts-ignore plain JS module shipped to Foundry
import { commands, findMismatches, runCommand } from "../../foundry-mcp/scripts/commands.js";

let folders: any[];
let actors: Map<string, any>;
const g = globalThis as any;

beforeEach(() => {
  folders = [];
  actors = new Map();
  let n = 0;
  class Folder {
    static async create(data: any) {
      const f = { id: `f${++n}`, name: data.name, type: data.type, folder: folders.find((x) => x.id === data.folder) ?? null };
      folders.push(f);
      return f;
    }
  }
  class Actor {
    static async createDocuments(list: any[]) {
      return [...list].reverse().map((d) => {
        const { bogus: _dropped, ...system } = d.system ?? {};
        const doc: any = { id: d._id, documentName: "Actor", name: d.name, type: d.type, folder: folders.find((f) => f.id === d.folder) ?? null, system };
        doc.uuid = `Actor.${doc.id}`;
        doc.toObject = () => ({ _id: doc.id, name: doc.name, type: doc.type, folder: doc.folder?.id ?? null, system: doc.system });
        doc.update = async (c: any) => { if (c.name === "") throw new Error("name required"); Object.assign(doc, c); };
        doc.delete = async () => actors.delete(doc.uuid);
        actors.set(doc.uuid, doc);
        return doc;
      });
    }
  }
  g.CONFIG = { Folder: { documentClass: Folder }, Actor: { documentClass: Actor } };
  g.foundry = { utils: { expandObject: (o: any) => o, randomID: () => `a${++n}` } };
  g.fromUuid = async (u: string) => actors.get(u) ?? (u === "User.x" ? { documentName: "User" } : null);
  g.game = {
    user: { isGM: true },
    folders,
    packs: new Map(),
    collections: { get: () => ({ get contents() { return [...actors.values()]; } }) },
  };
});

test("creates in a nested folder, reuses it, and reports dropped fields", async () => {
  const make = (name: string) => commands["doc.create"]({ type: "Actor", folder: "Kindred/Court", documents: [{ name, type: "spc", system: { hunger: 1, bogus: 2 } }] });
  const { created } = await make("Anne");
  await make("Ambrose");
  expect(created[0]).toMatchObject({ name: "Anne", folder: "Kindred/Court", mismatches: ["system.bogus"] });
  expect(folders.map((f) => f.name)).toEqual(["Kindred", "Court"]);
  const found = await commands["doc.search"]({ type: "Actor", query: "amb", folder: "Kindred" });
  expect(found.results.map((r: any) => r.name)).toEqual(["Ambrose"]);
});

test("a batch is reported in the order it was sent", async () => {
  const { created } = await commands["doc.create"]({ type: "Actor", documents: ["A", "B", "C"].map((name) => ({ name, type: "spc" })) });
  expect(created.map((c: any) => [c.name, c.mismatches])).toEqual([["A", []], ["B", []], ["C", []]]);
});

test("update and delete report each document separately", async () => {
  const { created } = await commands["doc.create"]({ type: "Actor", documents: [{ name: "A", type: "spc" }] });
  const uuid = created[0].uuid;
  const { results } = await commands["doc.update"]({ updates: [{ uuid, changes: { name: "B" } }, { uuid, changes: { name: "" } }, { uuid: "Actor.none", changes: {} }] });
  expect(results.map((r: any) => r.ok)).toEqual([true, false, false]);
  expect((await commands["doc.delete"]({ uuids: [uuid] })).results[0].ok).toBe(true);
  expect(actors.size).toBe(0);
});

test("refuses users, unknown commands and non-GMs", async () => {
  await expect(commands["doc.get"]({ uuids: ["User.x"] })).rejects.toMatchObject({ code: "UNSUPPORTED_TYPE" });
  await expect(commands["doc.create"]({ type: "User", documents: [{}] })).rejects.toMatchObject({ code: "UNSUPPORTED_TYPE" });
  for (const cmd of ["eval", "constructor", "toString"]) await expect(runCommand(cmd, {})).rejects.toMatchObject({ code: "UNKNOWN_COMMAND" });
  g.game.user.isGM = false;
  await expect(runCommand("world.info", {})).rejects.toMatchObject({ code: "NOT_GM" });
});

test("mismatch detection", () => {
  expect(findMismatches({ a: 1, b: { c: [1, { d: 2 }] } }, { a: 1, b: { c: [1, { d: 2, e: 3 }] }, z: 9 })).toEqual([]);
  expect(findMismatches({ a: 1, b: { c: [1] }, n: null }, { a: "1", b: { c: [1, 2] } })).toEqual(["a", "b.c"]);
});

test("two creates into one new folder share it", async () => {
  await Promise.all(["A", "B"].map((name) => commands["doc.create"]({ type: "Actor", folder: "NPCs", documents: [{ name, type: "spc" }] })));
  expect(folders.map((f) => f.name)).toEqual(["NPCs"]);
});

test("a delete that Foundry stopped is reported as failed", async () => {
  g.fromUuid = async () => ({ documentName: "Actor", uuid: "Actor.a", delete: async () => undefined });
  expect((await commands["doc.delete"]({ uuids: ["Actor.a"] })).results[0]).toMatchObject({ ok: false });
});

test("never writes script code", async () => {
  const create = (type: string, data: object) => commands["doc.create"]({ type, documents: [data] });
  await expect(create("Macro", { name: "m", type: "script", command: "x" })).rejects.toThrow("Script macros");
  await expect(create("Scene", { name: "s", regions: [{ behaviors: [{ type: "executeScript" }] }] })).rejects.toThrow("Script macros");
  const update = vi.fn();
  g.fromUuid = async () => ({ documentName: "Macro", uuid: "Macro.a", type: "script", update, toObject: () => ({}) });
  expect((await commands["doc.update"]({ updates: [{ uuid: "Macro.a", changes: { command: "x" } }] })).results[0].ok).toBe(false);
  expect((await commands["doc.update"]({ updates: [{ uuid: "Macro.a", changes: { name: "x" } }] })).results[0].ok).toBe(true);
  expect(update).toHaveBeenCalledTimes(1);
});
