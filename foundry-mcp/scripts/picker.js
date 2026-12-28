/**
 * WoD5e's "+" buttons only create blank items. For clans, predator types, Resonances, merits, flaws,
 * backgrounds, weapons and armor, this offers the ones already
 * in the world's compendiums and Items tab instead, and adds a button to change the current choice.
 */
import { chooseFrom } from "./choose.js";
import { allItems, readable, summary } from "./library.js";
import { onAddPower } from "./powers.js";
import { addTooltips } from "./tooltips.js";
import { barred, choosePredatorGains, gainedFrom, grantsOf } from "./predator.js";

const LABELS = { clan: "Clan", predatorType: "Predator Type", resonance: "Resonance" };
/** Types a character can have many of: the "+" offers the list and adds to what is there. */
const BROWSED = ["feature", "weapon", "armor"];
const BROWSING_ACTORS = ["vampire", "ghoul", "mortal"];
const wired = new WeakSet();
const asking = new Set();
/** One question at a time per sheet and type, so a double click cannot add something twice. */
async function once(actor, kind, task) {
  const id = `${actor.uuid}.${kind}`;
  if (asking.has(id)) return;
  asking.add(id);
  try {
    await task();
  } finally {
    asking.delete(id);
  }
}
/** Which rules panels are open on each sheet, so they survive a re-render. */
const openPanels = new WeakMap();

/** Every item of this type the current user can see. Names found in several places say where they are from. */
export function listChoices(type) {
  const found = game.items.filter((i) => i.type === type && i.visible).map((i) => ({ uuid: i.uuid, name: i.name, source: "Items tab" }));
  for (const pack of game.packs) {
    if (pack.documentName !== "Item" || !pack.visible) continue;
    for (const entry of pack.index) if (entry.type === type) found.push({ uuid: entry.uuid, name: entry.name, source: pack.metadata.label });
  }
  const count = (name) => found.filter((f) => f.name === name).length;
  return found
    .map((f) => ({ uuid: f.uuid, label: count(f.name) > 1 ? `${f.name} (${f.source})` : f.name }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Puts a copy on the actor, then removes the previous one, so a failed copy never leaves the slot empty. */
export async function applyChoice(actor, type, uuid) {
  const source = await fromUuid(uuid);
  if (!source) throw new Error(`Could not find ${uuid}`);
  const previous = actor.items.filter((i) => i.type === type).map((i) => i.id);
  await actor.createEmbeddedDocuments("Item", [game.items.fromCompendium(source)]);
  if (previous.length) await actor.deleteEmbeddedDocuments("Item", previous);
}

/** Every item of this type, with rules text. Features are narrowed to one kind: merit, flaw or background. */
async function browse(type, subtype) {
  return (await allItems(type))
    .filter((i) => type !== "feature" || i.system.featuretype === subtype)
    .map((i) => {
      const { points, weaponvalue, armorvalue, source, description } = i.system;
      const rating = points ? "•".repeat(points) : type === "weapon" ? `Damage +${weaponvalue}` : type === "armor" ? `Armor ${armorvalue}` : "";
      return { uuid: i.uuid, label: i.name, html: readable(description), meta: [rating, i.folder?.name, source?.page && `${source.book} p. ${source.page}`].filter(Boolean).join(" · ") };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

async function addFromList(actor, type, subtype) {
  const kind = subtype || type;
  const choices = await browse(type, subtype);
  const uuid = choices.length ? await chooseFrom({ title: `Add a ${kind}`, choices, classes: [actor.system.gamesystem ?? "vampire"], buttons: [{ action: "blank", label: "Make a blank one" }] }) : "blank";
  if (!uuid) return;
  if (uuid === "blank") {
    await actor.createEmbeddedDocuments("Item", [{ name: `New ${kind}`, type, ...(type === "feature" ? { system: { featuretype: subtype } } : {}) }]);
    return;
  }
  const source = await fromUuid(uuid);
  if (!source) throw new Error(`Could not find ${uuid}`);
  await actor.createEmbeddedDocuments("Item", [game.items.fromCompendium(source)]);
}

/** Starts the list and returns true, or false to leave the click to the system. */
function onBrowse(actor, type, subtype) {
  if (!BROWSED.includes(type) || !BROWSING_ACTORS.includes(actor.type) || (type === "feature" && !subtype) || !listChoices(type).length) return false;
  once(actor, subtype || type, () => addFromList(actor, type, subtype)).catch((error) => {
    console.error("[foundry-mcp]", error);
    ui.notifications.error(`Could not add the ${subtype || type}: ${error.message}`);
  });
  return true;
}

const rulesOf = (item, cut = (html) => html) => readable([cut(item?.system?.description), item?.system?.bane].filter(Boolean).join(""));

/** The sheet prints only the name of these choices. Hovering shows the rules; on the Blood tab a click opens them in place. */
function showRules(app, item, pen) {
  const name = pen.parentElement.querySelector(".data-item");
  const html = rulesOf(item);
  if (!name || !html) return;
  name.dataset.tooltipHtml = `<div style="max-width: 24rem; text-align: left;">${rulesOf(item, summary)}</div>`;
  const row = pen.closest(".flexcol")?.parentElement;
  // The clan sits in the narrow page header, where there is no room to open a panel.
  if (item.type === "clan" || !row || name.dataset.foundryMcpRules) return;
  name.dataset.foundryMcpRules = item.type;
  name.style.cursor = "pointer";

  if (!openPanels.has(app)) openPanels.set(app, new Set());
  const open = openPanels.get(app);
  const draw = () => {
    row.parentElement.querySelector(`.foundry-mcp-rules[data-type="${item.type}"]`)?.remove();
    if (!open.has(item.type)) return;
    const panel = document.createElement("div");
    panel.className = "foundry-mcp-rules resource resource-contents prosemirror-resource";
    panel.dataset.type = item.type;
    panel.style.cssText = "display: block; height: auto; flex: none; text-align: left; padding: 0.5rem;";
    panel.innerHTML = html;
    panel.prepend(Object.assign(document.createElement("strong"), { textContent: item.name }));
    if (item.type === "predatorType" && app.isEditable && app.document.type === "vampire" && !app.document.system.locked) {
      const review = Object.assign(document.createElement("button"), { type: "button", className: "foundry-mcp-gains-button", textContent: gainedFrom(item) ? "Change what you gained" : "Add these to your character" });
      review.addEventListener("click", () => once(app.document, "predatorType", () => reviewGains(app.document, item)).catch(failed("predatorType")));
      panel.append(review);
    }
    row.after(panel);
    addTooltips(panel);
  };
  name.addEventListener("click", () => {
    if (!open.delete(item.type)) open.add(item.type);
    draw();
  });
  draw();
}

async function choose(actor, type, choices) {
  const documents = await Promise.all(choices.map((c) => fromUuid(c.uuid)));
  const described = choices.map((c, i) => ({ ...c, html: rulesOf(documents[i]), locked: type === "predatorType" ? barred(actor, documents[i]) : null }));
  const held = actor.items.find((i) => i.type === type);
  const current = held && (described.find((c) => c.uuid === held._stats?.compendiumSource) ?? described.find((c, i) => documents[i]?.name === held.name));
  if (current) {
    current.meta = "Current";
    current.locked = null;
    described.sort((a, b) => (b === current) - (a === current));
  }
  const uuid = await chooseFrom({ title: `Choose ${LABELS[type]}`, choices: described, classes: [actor.system.gamesystem ?? "vampire"] });
  if (!uuid) return;
  if (type === "predatorType" && actor.type === "vampire") await choosePredatorGains(actor, documents[choices.findIndex((c) => c.uuid === uuid)]);
  else await applyChoice(actor, type, uuid);
}

/** The compendium entry behind the type on the sheet, which may have been copied before gains were listed. */
async function reviewGains(actor, held) {
  const documents = await allItems("predatorType");
  const source = documents.find((d) => d.uuid === held._stats?.compendiumSource) ?? documents.find((d) => d.name === held.name);
  if (!grantsOf(source)) return ui.notifications.warn(`No list of gains was found for ${held.name}.`);
  await choosePredatorGains(actor, source);
}

const failed = (type) => (error) => {
  console.error("[foundry-mcp]", error);
  ui.notifications.error(`Could not set the ${LABELS[type]}: ${error.message}`);
};
const open = (actor, type, choices) => once(actor, type, () => choose(actor, type, choices)).catch(failed(type));

export function onRenderActorSheet(app, element) {
  const actor = app.document;
  if (!(element instanceof HTMLElement)) return;

  if (app.isEditable && !wired.has(element)) {
    wired.add(element);
    // Capture phase, so this runs before the sheet's own handler creates a blank item.
    element.addEventListener("click", (event) => {
      const target = event.target.closest?.('[data-action="createItem"]');
      const type = target?.dataset.type;
      const { subtype } = target?.dataset ?? {};
      if ((type === "power" && onAddPower(actor, subtype)) || onBrowse(actor, type, subtype)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!Object.hasOwn(LABELS, type ?? "")) return;
      const choices = listChoices(type);
      if (!choices.length) return;
      event.preventDefault();
      event.stopPropagation();
      open(actor, type, choices);
    }, { capture: true });
  }

  for (const edit of element.querySelectorAll('.edit-data-item[data-action="itemEdit"]')) {
    const item = actor.items.get(edit.dataset.itemId);
    const type = item?.type;
    if (!Object.hasOwn(LABELS, type ?? "")) continue;
    showRules(app, item, edit);
    if (!app.isEditable || actor.system.locked || edit.parentElement.querySelector(".foundry-mcp-change")) continue;
    const change = document.createElement("a");
    change.className = "edit-data-item foundry-mcp-change";
    change.title = `Change ${LABELS[type]}`;
    change.innerHTML = '<i class="fa-solid fa-right-left"></i>';
    // The system pins its pen 3px and its remove cross 23px from the right edge, so sit left of both.
    const right = edit.parentElement.querySelector(".remove-data-item") ? 43 : 23;
    change.style.right = `${right}px`;
    const name = edit.parentElement.querySelector(".data-item");
    if (name) name.style.maxWidth = `calc(100% - ${2 * right + 40}px)`;
    change.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const choices = listChoices(type);
      if (choices.length) open(actor, type, choices);
      else ui.notifications.warn(`No ${LABELS[type]} items found in your compendiums.`);
    });
    edit.after(change);
  }
}
