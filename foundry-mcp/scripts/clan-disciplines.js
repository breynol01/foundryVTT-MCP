/**
 * Choosing a clan shows its Disciplines on the sheet at 0 dots; the player assigns the dots.
 * Hooked on the item itself, so it works for the picker and for dragging a clan onto the sheet.
 */
import { savedDisciplines } from "./disciplines.js";

const disciplinesOf = (item) => item.flags?.["foundry-mcp"]?.disciplines ?? [];

/** Only the user who made the change acts, or every connected client would repeat it. */
const applies = (item, userId) =>
  userId === game.user.id && game.system.id === "wod5e" && item.type === "clan" && item.parent?.documentName === "Actor" && item.parent.type === "vampire";

export async function onClanAdded(item, _options, userId) {
  if (!applies(item, userId)) return;
  const known = WOD5E.Disciplines.getList({});
  const changes = Object.fromEntries(disciplinesOf(item).filter((key) => known[key]).map((key) => [`system.disciplines.${key}.visible`, true]));
  // Sent even for Disciplines already on show: when a clan is dragged on, hiding the old clan's may still be on its way.
  if (Object.keys(changes).length) await item.parent.update(changes, { diff: false });
}

/** Hides what the old clan brought, unless it has dots or powers or the current clan shares it. */
export async function onClanRemoved(item, _options, userId) {
  if (!applies(item, userId)) return;
  const actor = item.parent;
  const items = actor.items.filter((i) => i.id !== item.id);
  const saved = savedDisciplines(actor);
  const keep = new Set(items.filter((i) => i.type === "clan").flatMap(disciplinesOf));
  const changes = {};
  for (const key of disciplinesOf(item)) {
    const used = saved[key]?.value > 0 || items.some((i) => i.type === "power" && i.system.discipline === key);
    if (!used && !keep.has(key)) changes[`system.disciplines.${key}.visible`] = false;
  }
  if (Object.keys(changes).length) await actor.update(changes);
}
