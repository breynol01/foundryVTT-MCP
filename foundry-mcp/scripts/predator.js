/**
 * A predator type gives a specialty, a Discipline dot, Humanity or Blood Potency, and Advantages or Flaws.
 * One window shows all of it, asks for the choices, and adds everything. What was added is recorded on the
 * predator type item, so changing the type or the choices takes the old gains back first.
 */
import { savedDisciplines } from "./disciplines.js";
import { allItems } from "./library.js";

const FLAG = "foundry-mcp";
const dots = (n) => "•".repeat(n);
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const unique = (list) => [...new Set(list)];
const clanOf = (actor) => actor.items.find((i) => i.type === "clan")?.name ?? "";
const signed = (n) => (n > 0 ? `+${n}` : `−${-n}`);

export const grantsOf = (item) => item?.flags?.[FLAG]?.grants;
export const gainedFrom = (item) => item?.flags?.[FLAG]?.gained;

/** Why this character cannot take the type, or null. */
export function barred(actor, item) {
  const { clans = [], bloodPotency } = grantsOf(item)?.excludes ?? {};
  if (clans.some((c) => same(c, clanOf(actor)))) return `Not for ${clanOf(actor)}`;
  if (bloodPotency && (actor._source.system.blood?.potency ?? 0) >= bloodPotency) return `Not with Blood Potency ${bloodPotency} or more`;
  return null;
}

/** The character's stored values with an earlier type's gains taken back. Nothing is saved here. */
export function valuesWithout(actor, gained) {
  const source = actor._source.system;
  const values = {
    humanity: source.humanity?.value ?? 7,
    potency: source.blood?.potency ?? 0,
    disciplines: Object.fromEntries(Object.entries(savedDisciplines(actor)).map(([key, d]) => [key, d.value ?? 0])),
    bonuses: Object.fromEntries(Object.entries(source.skills ?? {}).map(([key, s]) => [key, [...(s.bonuses ?? [])]]))
  };
  if (!gained) return values;
  values.humanity -= gained.humanity ?? 0;
  values.potency -= gained.potency ?? 0;
  if (gained.discipline) values.disciplines[gained.discipline] = Math.max(0, (values.disciplines[gained.discipline] ?? 0) - 1);
  const { skill, name } = gained.specialty ?? {};
  const at = (values.bonuses[skill] ?? []).findIndex((b) => b.source === name);
  if (at >= 0) values.bonuses[skill].splice(at, 1);
  return values;
}

/** The questions to ask: one group per gain, each a list of options where locked ones say why. */
export async function buildGroups(actor, grants, values) {
  const skills = WOD5E.Skills.getList({});
  const disciplines = WOD5E.Disciplines.getList({});
  const features = await allItems("feature");
  const groups = [];
  if (grants.specialties?.length) {
    groups.push({
      kind: "specialty",
      title: "Specialty",
      options: grants.specialties.map(({ skill, name, ask }) => {
        const rating = actor._source.system.skills?.[skill]?.value ?? 0;
        const have = !ask && values.bonuses[skill]?.some((b) => same(b.source ?? "", name));
        return { label: `${skills[skill]?.displayName ?? skill}: ${name}`, meta: rating ? dots(rating) : "no dots in this Skill yet", locked: have ? "You already have it" : null, asks: [ask], value: { skill, name } };
      })
    });
  }
  if (grants.disciplines?.length) {
    groups.push({
      kind: "discipline",
      title: "Discipline dot",
      options: grants.disciplines.map(({ key, clan }) => {
        const now = values.disciplines[key] ?? 0;
        const locked = clan && !same(clan, clanOf(actor)) ? `${clan} only` : now >= 5 ? "Already at 5" : null;
        return { label: disciplines[key]?.displayName ?? key, meta: `${now} → ${now + 1}`, locked, asks: [], value: key };
      })
    });
  }
  for (const options of grants.advantages ?? []) {
    const built = options.map((parts) => {
      const found = parts.map((part) => features.find((f) => same(f.name, part.item)));
      const missing = parts.filter((_, i) => !found[i]).map((p) => p.item);
      return {
        label: parts.map((p) => `${p.name ?? p.item} ${dots(p.points)}`).join(" + "),
        locked: missing.length ? `${missing.join(", ")} is not in your compendiums` : null,
        asks: parts.map((p) => p.ask),
        html: unique(found).filter(Boolean).map((f) => `<p><strong>${f.name}</strong></p>${f.system.description ?? ""}`).join(""),
        value: parts.map((part, i) => ({ ...part, source: found[i] })),
        kinds: found.map((f) => f?.system.featuretype)
      };
    });
    const kinds = unique(built.flatMap((o) => o.kinds).filter(Boolean));
    groups.push({ kind: "advantage", title: kinds.length === 1 ? kinds[0][0].toUpperCase() + kinds[0].slice(1) : "Advantages", options: built });
  }
  return groups;
}

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

/** Builds the window's form. Earlier picks and typed details are filled in again. */
export function renderGroups(groups, { intro = [], fixed = [], picks = [] }) {
  const root = el("div", { className: "foundry-mcp-gains" });
  root.style.cssText = "max-height: 65vh; overflow-y: auto; text-align: left;";
  // Ask for details only under the chosen option. If Foundry ever strips the style, every box simply shows.
  root.append(el("style", { textContent: '.foundry-mcp-gains input[type="text"] { display: block; } .foundry-mcp-gains fieldset > div:not(:has(input[type="radio"]:checked)) input[type="text"] { display: none; }' }));
  for (const line of intro) root.append(el("p", { textContent: line }));
  groups.forEach((group, g) => {
    const box = el("fieldset", {}, el("legend", { textContent: group.options.length > 1 ? `${group.title}: choose one` : group.title }));
    const before = group.options[picks[g]?.option];
    const chosen = before && !before.locked ? before : group.options.find((o) => !o.locked);
    group.options.forEach((option, o) => {
      const radio = el("input", { type: "radio", name: `group-${g}` });
      radio.setAttribute("value", String(o));
      radio.toggleAttribute("disabled", !!option.locked);
      radio.toggleAttribute("checked", option === chosen);
      const meta = [option.meta, option.locked].filter(Boolean).join(" · ");
      const row = el("div", {}, el("label", {}, radio, " ", el("strong", { textContent: option.label }), el("small", { textContent: meta ? ` ${meta}` : "" })));
      row.style.cssText = `margin: 0.3rem 0;${option.locked ? " opacity: 0.6;" : ""}`;
      option.asks.forEach((ask, a) => {
        if (!ask || option.locked) return;
        const input = el("input", { type: "text", name: `note-${g}-${o}-${a}` });
        input.setAttribute("placeholder", ask);
        input.setAttribute("aria-label", ask);
        input.style.cssText = "width: calc(100% - 1.5rem); margin: 0.2rem 0 0.2rem 1.5rem; box-sizing: border-box;";
        if (option === before) input.setAttribute("value", picks[g].notes?.[a] ?? "");
        row.append(input);
      });
      if (option.html) row.append(el("details", {}, el("summary", { textContent: "What it does" }), el("div", { innerHTML: option.html })));
      box.append(row);
    });
    root.append(box);
  });
  if (fixed.length) root.append(el("fieldset", {}, el("legend", { textContent: "Also" }), ...fixed.map((line) => el("p", { textContent: line }))));
  return root;
}

/** What the player picked in each group; null for a group with nothing available. */
export const readPicks = (form, groups) => groups.map((group, g) => {
  const checked = form.querySelector(`[name="group-${g}"]:checked`);
  if (!checked) return null;
  const option = Number(checked.value);
  return { option, notes: group.options[option].asks.map((_, a) => form.querySelector(`[name="note-${g}-${option}-${a}"]`)?.value.trim() ?? "") };
});

/**
 * Saves the type and its gains, and takes back what the previous type gave. New items are made first, so a
 * failure never leaves the character without a type. `picks` null sets the type alone.
 */
export async function applyPredator(actor, source, groups, picks) {
  const previous = actor.items.filter((i) => i.type === "predatorType");
  const gained = gainedFrom(previous[0]);
  const values = valuesWithout(actor, gained);
  const grants = grantsOf(source) ?? {};
  const record = { items: [] };
  const created = [];

  if (picks) {
    record.picks = picks;
    record.humanity = Math.min(10, Math.max(0, values.humanity + (grants.humanity ?? 0))) - values.humanity;
    record.potency = Math.min(10, values.potency + (grants.bloodPotency ?? 0)) - values.potency;
    groups.forEach((group, g) => {
      const pick = picks[g];
      if (!pick) return;
      const { value } = group.options[pick.option];
      if (group.kind === "specialty") record.specialty = { skill: value.skill, name: pick.notes[0] || value.name };
      if (group.kind === "discipline") record.discipline = value;
      if (group.kind === "advantage") {
        value.forEach((part, i) => {
          const data = game.items.fromCompendium(part.source);
          const name = part.name ?? part.item;
          const _id = foundry.utils.randomID();
          record.items.push(_id);
          created.push({ ...data, _id, name: pick.notes[i] ? `${name}: ${pick.notes[i]}` : name, system: { ...data.system, points: part.points, description: `${data.system?.description ?? ""}<p><em>From your predator type, ${source.name}.</em></p>` } });
        });
      }
    });
  }

  const before = savedDisciplines(actor);
  const { discipline, specialty } = record;
  if (discipline) {
    values.disciplines[discipline] = (values.disciplines[discipline] ?? 0) + 1;
    record.revealed = !before[discipline]?.visible || (gained?.revealed && gained.discipline === discipline) || false;
  }
  if (specialty) (values.bonuses[specialty.skill] ??= []).push({ source: specialty.name, value: 1, paths: [`skills.${specialty.skill}`], displayWhenInactive: true });

  const changes = {};
  if (gained?.humanity || record.humanity) changes["system.humanity.value"] = values.humanity + (record.humanity ?? 0);
  if (gained?.potency || record.potency) changes["system.blood.potency"] = values.potency + (record.potency ?? 0);
  for (const key of unique([gained?.discipline, discipline].filter(Boolean))) {
    if ((before[key]?.value ?? 0) !== values.disciplines[key]) changes[`system.disciplines.${key}.value`] = values.disciplines[key];
  }
  if (discipline && !before[discipline]?.visible) changes[`system.disciplines.${discipline}.visible`] = true;
  const old = gained?.discipline;
  const usesOld = actor.items.some((i) => (i.type === "power" && i.system.discipline === old) || (i.type === "clan" && i.flags?.[FLAG]?.disciplines?.includes(old)));
  if (old && old !== discipline && gained.revealed && !values.disciplines[old] && !usesOld) changes[`system.disciplines.${old}.visible`] = false;
  for (const skill of unique([gained?.specialty?.skill, specialty?.skill].filter(Boolean))) changes[`system.skills.${skill}.bonuses`] = values.bonuses[skill] ?? [];

  const type = game.items.fromCompendium(source);
  if (picks) type.flags = { ...type.flags, [FLAG]: { ...type.flags?.[FLAG], gained: record } };
  await actor.createEmbeddedDocuments("Item", [{ ...type, _id: foundry.utils.randomID() }, ...created], { keepId: true });
  if (Object.keys(changes).length) await actor.update(changes);
  const remove = [...previous.map((i) => i.id), ...(gained?.items ?? []).filter((id) => actor.items.get(id))];
  if (remove.length) await actor.deleteEmbeddedDocuments("Item", remove);
}

/** The whole conversation after a type is picked. Closing the window changes nothing. */
export async function choosePredatorGains(actor, source) {
  const held = actor.items.find((i) => i.type === "predatorType");
  const grants = grantsOf(source);
  const gained = gainedFrom(held);
  if (!grants) return applyPredator(actor, source, [], null);

  const values = valuesWithout(actor, gained);
  const groups = await buildGroups(actor, grants, values);
  const again = held?.name === source.name;
  const intro = [];
  if (gained) intro.push(again ? "This replaces your earlier choices for this type." : `This also takes back what ${held.name} gave you.`);
  const fixed = [];
  if (grants.humanity) fixed.push(`Humanity ${signed(grants.humanity)} (${values.humanity} → ${values.humanity + grants.humanity})`);
  if (grants.bloodPotency) fixed.push(`Blood Potency ${signed(grants.bloodPotency)} (${values.potency} → ${values.potency + grants.bloodPotency})`);
  const content = renderGroups(groups, { intro, fixed, picks: again ? gained?.picks : [] });

  const result = await foundry.applications.api.DialogV2.wait({
    window: { title: `${source.name}: what you gain`, resizable: true },
    position: { width: 600 },
    classes: ["wod5e", "dialog", actor.system.gamesystem ?? "vampire"],
    content: content.outerHTML,
    buttons: [
      { action: "add", label: "Add to character", default: true, callback: (_event, button) => readPicks(button.form, groups) },
      { action: "type", label: "Set the type only" }
    ],
    rejectClose: false
  });
  if (!result) return;
  await applyPredator(actor, source, groups, result === "type" ? null : result);
}
