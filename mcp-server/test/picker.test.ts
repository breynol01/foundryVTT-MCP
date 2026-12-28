// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
// @ts-ignore plain JS module shipped to Foundry
import { applyChoice, listChoices, onRenderActorSheet } from "../../foundry-mcp/scripts/picker.js";

const g = globalThis as any;
let actor: any;
let log: string[];
let choice: string | null;
let systemHandler: any;
let element: HTMLElement;
const pack = (label: string, entries: object[], visible = true) => ({ documentName: "Item", visible, metadata: { label }, index: entries });
const collection = (items: any[]) => Object.assign([...items], { get: (id: string) => items.find((i) => i.id === id) });

beforeEach(() => {
  log = [];
  choice = "c.toreador";
  actor = {
    system: { locked: false },
    items: collection([]),
    createEmbeddedDocuments: async (_t: string, [d]: any[]) => { log.push(`create ${d.name}`); },
    deleteEmbeddedDocuments: async (_t: string, ids: string[]) => { log.push(`delete ${ids}`); },
  };
  g.game = {
    items: Object.assign([{ type: "clan", visible: true, uuid: "i.toreador", name: "Toreador" }], { fromCompendium: (d: any) => ({ name: d.name }) }),
    packs: [
      pack("Clans", [{ type: "clan", uuid: "c.toreador", name: "Toreador" }, { type: "clan", uuid: "c.brujah", name: "Brujah" }, { type: "power", uuid: "p", name: "X" }]),
      pack("Hidden", [{ type: "clan", uuid: "h", name: "Secret" }], false),
    ],
  };
  g.fromUuid = async (uuid: string) => (uuid === "gone" ? null : { name: uuid });
  g.ui = { notifications: { error: (m: string) => log.push(m), warn: (m: string) => log.push(m) } };
  g.foundry = { applications: { api: { DialogV2: { wait: async () => choice } } } };
  element = document.createElement("form");
  element.innerHTML = '<div><a data-action="createItem" data-type="clan"><i></i></a></div><div><a data-action="createItem" data-type="predatorType"></a></div><div><a data-action="createItem" data-type="power"></a></div>';
  systemHandler = vi.fn();
  element.addEventListener("click", systemHandler);
});
const render = () => onRenderActorSheet({ document: actor, isEditable: true }, element);
const click = async (selector: string) => {
  element.querySelector(selector)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 5));
};

test("lists visible choices once each, saying where duplicates come from", () => {
  expect(listChoices("clan").map((c: any) => c.label)).toEqual(["Brujah", "Toreador (Clans)", "Toreador (Items tab)"]);
});

test("the clan + opens the picker instead of making a blank clan, even after re-rendering", async () => {
  render();
  render();
  await click('[data-type="clan"] i');
  expect(systemHandler).not.toHaveBeenCalled();
  expect(log).toEqual(["create c.toreador"]);
});

test("other + buttons, and types with nothing to offer, keep the system's behaviour", async () => {
  render();
  await click('[data-type="power"]');
  await click('[data-type="predatorType"]');
  expect(systemHandler).toHaveBeenCalledTimes(2);
  expect(log).toEqual([]);
});

test("the change button swaps the clan; cancelling changes nothing", async () => {
  actor.items = collection([{ id: "old", type: "clan" }]);
  element.innerHTML = '<div><a class="edit-data-item" data-action="itemEdit" data-item-id="old"></a></div>';
  render();
  render();
  expect(element.querySelectorAll(".foundry-mcp-change")).toHaveLength(1);
  choice = null;
  await click(".foundry-mcp-change");
  expect(log).toEqual([]);
  choice = "c.brujah";
  await click(".foundry-mcp-change");
  expect(log).toEqual(["create c.brujah", "delete old"]);
});

test("a missing source leaves the current clan alone", async () => {
  actor.items = collection([{ id: "old", type: "clan" }]);
  await expect(applyChoice(actor, "clan", "gone")).rejects.toThrow("Could not find");
  expect(log).toEqual([]);
});

test("the + for merits lists only merits with their rules, and adds to what is there", async () => {
  const feature = (name: string, featuretype: string) => ({ uuid: name, name, type: "feature", folder: { name: "Merits" }, system: { featuretype, points: 2, source: { book: "Core", page: "179" }, description: `<p>About ${name}</p>` } });
  const all = [feature("Beautiful", "merit"), feature("Ugly", "flaw")];
  g.game.packs = [{ ...pack("Traits", all), getDocuments: async () => all }];
  let shown = "";
  g.foundry.applications.api.DialogV2.wait = async (d: any) => { shown = d.content; return choice; };
  element.innerHTML = '<div><a data-action="createItem" data-type="feature" data-subtype="merit"></a></div>';
  actor.type = "vampire";
  render();
  choice = "Beautiful";
  await click("a");
  expect(systemHandler).not.toHaveBeenCalled();
  expect(shown).toContain("About Beautiful");
  expect(shown).toContain("•• · Merits · Core p. 179");
  expect(shown).not.toContain("Ugly");
  choice = "blank";
  await click("a");
  choice = null;
  await click("a");
  expect(log).toEqual(["create Beautiful", "create New merit"]);
  actor.type = "hunter";
  await click("a");
  expect(systemHandler).toHaveBeenCalledTimes(1);
});

test("predator type rules open in place on click, stay open after a re-render, and show on hover", () => {
  const item = { id: "p", type: "predatorType", name: "Bagger", system: { description: "<p>Preserved blood</p>" } };
  const clan = { id: "c", type: "clan", name: "Nosferatu", system: { description: "<p>Hidden</p>", bane: "<p>Repulsive</p>" } };
  actor.items = collection([item, clan]);
  const html = ["p", "c"].map((id) => `<section><div class="row"><div class="flexcol"><div class="resource"><span class="data-item">x</span><a class="edit-data-item" data-action="itemEdit" data-item-id="${id}"></a></div></div></div></section>`).join("");
  const app = { document: actor, isEditable: true };
  const draw = () => { element.innerHTML = html; onRenderActorSheet(app, element); onRenderActorSheet(app, element); };
  const panels = () => [...element.querySelectorAll(".foundry-mcp-rules")].map((p) => p.textContent);
  draw();
  const names = () => element.querySelectorAll<HTMLElement>(".data-item");
  expect(names()[1].dataset.tooltipHtml).toContain("Repulsive");
  expect(names()[1].hasAttribute("data-tooltip")).toBe(false);
  expect(panels()).toEqual([]);
  names()[0].click();
  names()[1].click();
  expect(panels()).toEqual(["BaggerPreserved blood"]);
  draw();
  expect(panels()).toEqual(["BaggerPreserved blood"]);
  names()[0].click();
  expect(panels()).toEqual([]);
});

test("the list opens on the current choice, marked as such", async () => {
  actor.items = collection([{ id: "old", type: "clan", name: "Toreador", _stats: { compendiumSource: "c.toreador" }, system: {} }]);
  element.innerHTML = '<div><a class="edit-data-item" data-action="itemEdit" data-item-id="old"></a></div>';
  let shown = "";
  g.foundry.applications.api.DialogV2.wait = async (d: any) => { shown = d.content; return null; };
  render();
  await click(".foundry-mcp-change");
  const dialog = new DOMParser().parseFromString(shown, "text/html");
  expect(dialog.querySelector("input[checked]")!.getAttribute("value")).toBe("c.toreador");
  expect(dialog.querySelector("label")!.textContent).toContain("Current");
});

test("the change button sits clear of the system's pen and remove cross", () => {
  actor.items = collection([{ id: "c", type: "clan" }, { id: "r", type: "resonance" }]);
  element.innerHTML = '<div><a class="edit-data-item" data-action="itemEdit" data-item-id="c"></a></div><div><a class="edit-data-item" data-action="itemEdit" data-item-id="r"></a><a class="remove-data-item"></a></div>';
  render();
  expect([...element.querySelectorAll<HTMLElement>(".foundry-mcp-change")].map((c) => c.style.right)).toEqual(["23px", "43px"]);
});

test("a double click asks once", async () => {
  let answer!: (v: string | null) => void;
  const wait = vi.fn(() => new Promise<string | null>((resolve) => { answer = resolve; }));
  g.foundry.applications.api.DialogV2.wait = wait;
  render();
  await click('[data-type="clan"] i');
  await click('[data-type="clan"] i');
  expect(wait).toHaveBeenCalledTimes(1);
  answer(null);
  await new Promise((r) => setTimeout(r, 5));
  await click('[data-type="clan"] i');
  expect(wait).toHaveBeenCalledTimes(2);
  answer(null);
});
