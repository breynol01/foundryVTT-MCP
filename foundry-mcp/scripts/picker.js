/**
 * WoD5e's "+" beside Clan and Predator Type only creates a blank item. This offers the ones already
 * in the world's compendiums and Items tab instead, and adds a button to change the current choice.
 */
const LABELS = { clan: "Clan", predatorType: "Predator Type" };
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

async function choose(actor, type, choices) {
  const select = document.createElement("select");
  select.name = "choice";
  select.append(...choices.map(({ uuid, label }) => new Option(label, uuid)));
  const uuid = await foundry.applications.api.DialogV2.prompt({
    window: { title: `Choose ${LABELS[type]}` },
    classes: ["wod5e", actor.system.gamesystem ?? "vampire", "dialog"],
    content: select.outerHTML,
    ok: { label: "Choose", callback: (_event, button) => button.form.elements.choice.value },
    rejectClose: false
  });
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
