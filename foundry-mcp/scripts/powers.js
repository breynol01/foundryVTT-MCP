/**
 * Each dot in a Discipline gives one power of that dot's level or lower, chosen by the player. Raising
 * dots on an open sheet asks which; the sheet's own "+" offers the same list at any time.
 */
import { chooseFrom } from "./choose.js";
import { savedDisciplines } from "./disciplines.js";

const ACTOR_TYPES = ["vampire", "ghoul"];
/** Rituals have no dots of their own: Blood Sorcery sets the highest level you can learn. */
const RATED_BY = { rituals: "sorcery", ceremonies: "oblivion" };
const asking = new Set();

const dotsIn = (actor, key) => savedDisciplines(actor)[RATED_BY[key] ?? key]?.value ?? 0;
const owned = (actor, key) => actor.items.filter((i) => i.type === "power" && i.system.discipline === key);
const labelOf = (key) => WOD5E.Disciplines.getList({})[key]?.displayName ?? key;
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Highest level the next power may have. The third power needs the third dot, whatever the others are. */
export function levelCap(actor, key) {
  const dots = dotsIn(actor, key);
  return RATED_BY[key] ? dots : Math.min(owned(actor, key).length + 1, dots);
}

const hasPowerPacks = () =>
  game.items.some((i) => i.type === "power" && i.visible) ||
  [...game.packs].some((p) => p.documentName === "Item" && p.visible && [...p.index].some((e) => e.type === "power"));

/** Every power of this Discipline the actor lacks. `locked` says why one cannot be taken now. */
export async function listPowers(actor, key, cap = levelCap(actor, key)) {
  const found = game.items.filter((i) => i.type === "power" && i.visible);
  const packs = [...game.packs].filter((p) => p.documentName === "Item" && p.visible && [...p.index].some((e) => e.type === "power"));
  for (const documents of await Promise.all(packs.map((p) => p.getDocuments({ type: "power" })))) found.push(...documents);

  const mine = owned(actor, key);
  const seen = new Set();
  const choices = [];
  for (const power of found) {
    const id = power.name.trim().toLowerCase();
    if (power.system.discipline !== key || seen.has(id) || mine.some((i) => same(i.name, power.name))) continue;
    seen.add(id);
    const { level, cost, source, description } = power.system;
    const requires = power.flags?.["foundry-mcp"]?.requires ?? {};
    const needs = Object.entries(requires.disciplines ?? {}).filter(([k, dots]) => dotsIn(actor, k) < dots).map(([k, dots]) => `${labelOf(k)} ${dots}`);
    needs.push(...(requires.powers ?? []).filter((name) => !actor.items.some((i) => i.type === "power" && same(i.name, name))));
    if (level > cap) needs.unshift(`a level ${level} pick`);
    choices.push({
      uuid: power.uuid,
      label: power.name,
      level,
      meta: [`Level ${level}`, cost ? `${cost} Rouse Check${cost > 1 ? "s" : ""}` : "Free", source?.page && `${source.book} p. ${source.page}`].filter(Boolean).join(" · "),
      html: description,
      locked: needs.length ? `Needs ${needs.join(", ")}` : null
    });
  }
  return choices.sort((a, b) => !!a.locked - !!b.locked || a.level - b.level || a.label.localeCompare(b.label));
}

async function addPower(actor, uuid) {
  const source = await fromUuid(uuid);
  if (!source) throw new Error(`Could not find ${uuid}`);
  await actor.createEmbeddedDocuments("Item", [game.items.fromCompendium(source)]);
}

const addBlank = (actor, key) =>
  actor.createEmbeddedDocuments("Item", [{ name: `New ${labelOf(key)} Power`, type: "power", system: { discipline: key } }]);

/** Runs one conversation per actor and Discipline, however fast the dots are clicked. */
async function once(actor, key, task) {
  const id = `${actor.uuid}.${key}`;
  if (asking.has(id)) return;
  asking.add(id);
  try {
    await task();
  } catch (error) {
    console.error("[foundry-mcp]", error);
    ui.notifications.error(`Could not add the ${labelOf(key)} power: ${error.message}`);
  } finally {
    asking.delete(id);
  }
}

/** Asks until the actor has as many powers as dots, or the player closes the list. */
export const fillPowers = (actor, key) => once(actor, key, async () => {
  const missing = () => dotsIn(actor, key) - owned(actor, key).length;
  while (missing() > 0) {
    const pick = owned(actor, key).length + 1;
    const choices = await listPowers(actor, key);
    const legal = choices.filter((c) => !c.locked);
    if (!legal.length) return;
    const name = labelOf(key);
    let uuid = legal[0].uuid;
    if (legal.length > 1) {
      uuid = await chooseFrom({ title: `${name}: choose power ${pick} of ${dotsIn(actor, key)}`, intro: `Pick any ${name} power up to level ${levelCap(actor, key)}. Close this to decide later with the + beside ${name}.`, choices, classes: ["vampire"] });
      if (!uuid) return;
      if (missing() <= 0) return;
    }
    const before = owned(actor, key).length;
    await addPower(actor, uuid);
    if (owned(actor, key).length <= before) return;
    if (legal.length === 1) ui.notifications.info(`${actor.name} gains ${legal[0].label}, the only ${name} power available.`);
  }
});

const offerStartingRitual = (actor) => once(actor, "rituals", async () => {
  if (owned(actor, "rituals").length) return;
  const choices = (await listPowers(actor, "rituals", 1)).filter((c) => !c.locked);
  if (!choices.length) return;
  const uuid = await chooseFrom({ title: "Blood Sorcery: starting ritual", intro: "A new character with Blood Sorcery also knows one level 1 ritual. Close this if the dot was bought later in play.", choices, classes: ["vampire"] });
  if (uuid) await addPower(actor, uuid);
});

/** Handles the sheet's "+" beside a Discipline. Returns false to leave it to the system. */
export function onAddPower(actor, key) {
  if (!key || !ACTOR_TYPES.includes(actor.type) || !hasPowerPacks()) return false;
  once(actor, key, async () => {
    const choices = await listPowers(actor, key);
    if (!choices.length) return addBlank(actor, key);
    const picked = await chooseFrom({ title: `Add a ${labelOf(key)} power`, choices, classes: ["vampire"], buttons: [{ action: "blank", label: "Make a blank one" }] });
    if (picked === "blank") await addBlank(actor, key);
    else if (picked) await addPower(actor, picked);
  });
  return true;
}

/** WoD5e leaves the last power on show when another Discipline is selected, so it appears under the wrong heading. */
function clearStalePower(actor, changes) {
  const key = changes.system?.selectedDiscipline;
  if (!key || changes.system.selectedDisciplinePower !== undefined) return;
  const shown = actor.items.find((i) => i.id === actor._source.system.selectedDisciplinePower);
  if (!shown || shown.system.discipline === key) return;
  changes.system.selectedDisciplinePower = "";
  shown.update({ "system.selected": false });
}

/** Remembers the old dots, because the update hook only sees the new ones. */
export function onPreUpdateActor(actor, changes, options) {
  if (game.system.id !== "wod5e" || !ACTOR_TYPES.includes(actor.type)) return;
  clearStalePower(actor, changes);
  const before = {};
  for (const [key, change] of Object.entries(changes.system?.disciplines ?? {})) {
    if (change?.value !== undefined) before[key] = savedDisciplines(actor)[key]?.value ?? 0;
  }
  if (Object.keys(before).length) options.foundryMcpDots = before;
}

/** Only for changes made by hand on an open sheet; imports and Claude's own edits never open a dialog. */
export async function onUpdateActor(actor, _changes, options, userId) {
  if (userId !== game.user.id || !options.foundryMcpDots || options.foundryMcpBridge || !actor.sheet?.rendered) return;
  for (const [key, before] of Object.entries(options.foundryMcpDots)) {
    const dots = dotsIn(actor, key);
    const powers = owned(actor, key).length;
    if (dots > before) {
      await fillPowers(actor, key);
      if (key === "sorcery" && before === 0) await offerStartingRitual(actor);
    } else if (dots < before && powers > dots) {
      ui.notifications.info(`${actor.name} has ${powers} ${labelOf(key)} powers but ${dots} dots. Remove the extra ones from the sheet.`);
    }
  }
}
