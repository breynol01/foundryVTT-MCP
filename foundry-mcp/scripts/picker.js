/**
 * WoD5e's "+" buttons only create blank items. For clans, predator types, Resonances, merits, flaws,
 * backgrounds, weapons and armor, this offers the ones already
 * in the world's compendiums and Items tab instead, and adds a button to change the current choice.
 */
import { chooseFrom } from "./choose.js";
import { onAddPower } from "./powers.js";

const LABELS = { clan: "Clan", predatorType: "Predator Type", resonance: "Resonance" };
/** Types a character can have many of: the "+" offers the list and adds to what is there. */
const BROWSED = ["feature", "weapon", "armor"];
const BROWSING_ACTORS = ["vampire", "ghoul", "mortal"];
const wired = new WeakSet();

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
  const found = game.items.filter((i) => i.type === type && i.visible);
  const packs = [...game.packs].filter((p) => p.documentName === "Item" && p.visible && [...p.index].some((e) => e.type === type));
  for (const documents of await Promise.all(packs.map((p) => p.getDocuments({ type })))) found.push(...documents);
  return found
    .filter((i) => type !== "feature" || i.system.featuretype === subtype)
    .map((i) => {
      const { points, weaponvalue, armorvalue, source, description } = i.system;
      const rating = points ? "•".repeat(points) : type === "weapon" ? `Damage +${weaponvalue}` : type === "armor" ? `Armor ${armorvalue}` : "";
      return { uuid: i.uuid, label: i.name, html: description, meta: [rating, i.folder?.name, source?.page && `${source.book} p. ${source.page}`].filter(Boolean).join(" · ") };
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
  addFromList(actor, type, subtype).catch((error) => {
    console.error("[foundry-mcp]", error);
    ui.notifications.error(`Could not add the ${subtype || type}: ${error.message}`);
  });
  return true;
}

async function choose(actor, type, choices) {
  const documents = await Promise.all(choices.map((c) => fromUuid(c.uuid)));
  const described = choices.map((c, i) => ({ ...c, html: [documents[i]?.system?.description, documents[i]?.system?.bane].filter(Boolean).join("") }));
  const uuid = await chooseFrom({ title: `Choose ${LABELS[type]}`, choices: described, classes: [actor.system.gamesystem ?? "vampire"] });
  if (uuid) await applyChoice(actor, type, uuid);
}

const open = (actor, type, choices) =>
  choose(actor, type, choices).catch((error) => {
    console.error("[foundry-mcp]", error);
    ui.notifications.error(`Could not set the ${LABELS[type]}: ${error.message}`);
  });

export function onRenderActorSheet(app, element) {
  const actor = app.document;
  if (!app.isEditable || !(element instanceof HTMLElement)) return;

  if (!wired.has(element)) {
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

  if (actor.system.locked) return;
  for (const edit of element.querySelectorAll('.edit-data-item[data-action="itemEdit"]')) {
    const type = actor.items.get(edit.dataset.itemId)?.type;
    if (!Object.hasOwn(LABELS, type ?? "") || edit.parentElement.querySelector(".foundry-mcp-change")) continue;
    const change = document.createElement("a");
    change.className = "edit-data-item foundry-mcp-change";
    change.title = `Change ${LABELS[type]}`;
    change.innerHTML = '<i class="fa-solid fa-right-left"></i>';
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
