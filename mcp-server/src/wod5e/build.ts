import { z } from "zod";
import { BridgeError } from "../bridge.js";

type Definitions = Record<string, { label: string }>;
export interface Wod5eSchema {
  attributes: Definitions;
  skills: Definitions;
  disciplines: Definitions;
  features: Definitions;
}
type Kind = keyof Wod5eSchema;

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Turns "Animal Ken" or "Blood Sorcery" into the key this world uses, or null. */
export function findKey(schema: Wod5eSchema, kind: Kind, name: string): string | null {
  const wanted = normalize(name);
  for (const [key, { label }] of Object.entries(schema[kind])) {
    if (normalize(key) === wanted || normalize(label) === wanted) return key;
  }
  return null;
}

function requireKey(schema: Wod5eSchema, kind: Kind, name: string): string {
  const key = findKey(schema, kind, name);
  if (!key) throw new BridgeError("UNKNOWN_KEY", `"${name}" is not one of this world's ${kind}: ${Object.keys(schema[kind]).join(", ")}.`);
  return key;
}

const dots = z.number().int().min(0).max(10);
const dotMap = z.record(z.string(), dots);
const text = z.string();
const common = {
  name: z.string().trim().min(1),
  folder: text.optional().describe("Folder path; created if missing"),
  biography: text.optional().describe("HTML"),
  privateNotes: text.optional().describe("HTML, Storyteller only"),
};

const itemBase = { name: z.string().trim().min(1), description: text.default("").describe("HTML"), book: text.default(""), page: text.default("").describe("Printed page number"), labelOnly: z.boolean().default(false).describe("The name is also an ordinary word: explain it on hover as a label, not inside sentences") };
const pool = text.optional().describe("Dice pool such as 'Resolve + Auspex'");
const advantage = z.object({ item: text.describe("Name of the feature in the compendiums"), name: text.optional().describe("Name on the sheet, if different"), points: dots, ask: text.optional().describe("Prompt for a detail to add to the name") }).strict();
const grants = z.object({
  specialties: z.array(z.object({ skill: text, name: text, ask: text.optional().describe("Prompt that lets the player replace the name") }).strict()).default([]).describe("The player picks one"),
  disciplines: z.array(z.object({ discipline: text, clan: text.optional().describe("Only this clan may pick it") }).strict()).default([]).describe("One dot in one of these"),
  humanity: z.number().int().optional(),
  bloodPotency: z.number().int().optional(),
  advantages: z.array(z.array(z.array(advantage).min(1)).min(1)).default([]).describe("Gains; each is a list of options; each option is the features it gives"),
  excludes: z.object({ clans: z.array(text).default([]), bloodPotency: z.number().int().optional().describe("Not at this Blood Potency or higher") }).strict().optional(),
}).strict();

export const itemSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("power"), ...itemBase, discipline: text, level: z.number().int().min(0).max(5), cost: z.number().int().min(0).default(0).describe("Rouse checks"), dicePool: pool, amalgam: z.record(text, dots).default({}).describe("Other Disciplines and dots needed to take it"), prerequisites: z.array(text).default([]).describe("Powers needed first") }).strict(),
  z.object({ type: z.literal("clan"), ...itemBase, bane: text.default("").describe("HTML"), disciplines: z.array(text).default([]).describe("Clan Disciplines; the module shows them on a sheet when the clan is chosen") }).strict(),
  z.object({ type: z.literal("predatorType"), ...itemBase, dicePool: pool, grants: grants.optional().describe("What choosing it gives; the module offers it on the sheet") }).strict(),
  z.object({ type: z.literal("feature"), ...itemBase, featureType: z.enum(["merit", "flaw", "background", "boon"]), points: dots.default(0) }).strict(),
  z.object({ type: z.literal("boon"), ...itemBase, boonType: text.default(""), points: dots.default(0) }).strict(),
  z.object({ type: z.literal("resonance"), ...itemBase }).strict(),
  z.object({ type: z.literal("weapon"), ...itemBase, weaponType: z.enum(["melee", "ranged"]), damage: z.number().int().min(0), dicePool: pool }).strict(),
  z.object({ type: z.literal("armor"), ...itemBase, armorValue: z.number().int().min(0) }).strict(),
  z.object({ type: z.literal("gear"), ...itemBase, quantity: z.number().int().min(0).default(1) }).strict(),
]);
export type ItemInput = z.output<typeof itemSchema>;

export function buildDicePool(schema: Wod5eSchema, expression: string): Record<string, { path: string }> {
  return Object.fromEntries(
    expression.split("+").map((part, i) => {
      for (const kind of ["attributes", "skills", "disciplines"] as const) {
        const key = findKey(schema, kind, part);
        if (key) return [`pool${String(i).padStart(4, "0")}`, { path: `${kind}.${key}` }];
      }
      throw new BridgeError("UNKNOWN_KEY", `"${part.trim()}" in the pool "${expression}" is not an attribute, skill or Discipline in this world.`);
    }),
  );
}

export function buildItem(schema: Wod5eSchema, item: ItemInput): { name: string; type: string; system: Record<string, unknown>; flags?: Record<string, unknown> } {
  const system: Record<string, unknown> = { description: item.description, source: { book: item.book, page: item.page } };
  if ("dicePool" in item && item.dicePool) system.dicepool = buildDicePool(schema, item.dicePool);
  switch (item.type) {
    case "power":
      Object.assign(system, { discipline: requireKey(schema, "disciplines", item.discipline), level: item.level, cost: item.cost });
      break;
    case "clan":
      system.bane = item.bane;
      break;
    case "feature":
      Object.assign(system, { featuretype: requireKey(schema, "features", item.featureType), points: item.points });
      break;
    case "boon":
      Object.assign(system, { boontype: item.boonType, points: item.points });
      break;
    case "weapon":
      Object.assign(system, { weaponType: item.weaponType, weaponvalue: item.damage });
      break;
    case "armor":
      system.armorvalue = item.armorValue;
      break;
    case "gear":
      system.quantity = item.quantity;
      break;
  }
  // Read by the module's sheet helpers: clan-disciplines.js, powers.js and predator.js.
  let own: Record<string, unknown> | undefined;
  if (item.type === "clan") own = { disciplines: item.disciplines.map((d) => requireKey(schema, "disciplines", d)) };
  if (item.type === "power" && (Object.keys(item.amalgam).length || item.prerequisites.length)) {
    own = { requires: { disciplines: Object.fromEntries(Object.entries(item.amalgam).map(([d, n]) => [requireKey(schema, "disciplines", d), n])), powers: item.prerequisites } };
  }
  if (item.type === "predatorType" && item.grants) {
    const { specialties, disciplines } = item.grants;
    own = {
      grants: {
        ...item.grants,
        specialties: specialties.map((s) => ({ ...s, skill: requireKey(schema, "skills", s.skill) })),
        disciplines: disciplines.map(({ discipline, ...rest }) => ({ key: requireKey(schema, "disciplines", discipline), ...rest })),
      },
    };
  }
  if (item.labelOnly) own = { ...own, labelOnly: true };
  return { name: item.name, type: item.type, system, ...(own ? { flags: { "foundry-mcp": own } } : {}) };
}

export const pcShape = {
  ...common,
  attributes: dotMap.describe("All nine, e.g. {Strength: 2, ...}"),
  skills: dotMap.default({}),
  specialties: z.record(z.string(), z.array(text)).default({}).describe("Skill to specialty names"),
  disciplines: dotMap.default({}),
  hunger: z.number().int().min(0).max(5).default(1),
  humanity: dots.default(7),
  bloodPotency: dots.default(1),
  generation: text.default(""),
  concept: text.default(""),
  chronicle: text.default(""),
  ambition: text.default(""),
  desire: text.default(""),
  sire: text.default(""),
  touchstones: text.default("").describe("HTML"),
  tenets: text.default("").describe("HTML"),
  experience: z.number().int().min(0).default(0),
  items: z.array(itemSchema).default([]).describe("Clan, predator type, powers, merits, gear"),
};
export type PcInput = z.output<z.ZodObject<typeof pcShape>>;

const keyed = <T>(schema: Wod5eSchema, kind: Kind, values: Record<string, number>, wrap: (n: number) => T) =>
  Object.fromEntries(Object.entries(values).map(([name, n]) => [requireKey(schema, kind, name), wrap(n)]));
const track = (max: number) => ({ max, value: max });

export function buildPc(schema: Wod5eSchema, pc: PcInput): Record<string, unknown> {
  const attributes = keyed(schema, "attributes", pc.attributes, (value) => ({ value }));
  const missing = Object.keys(schema.attributes).filter((k) => !(k in attributes));
  if (missing.length) throw new BridgeError("MISSING_ATTRIBUTES", `Give all nine attributes. Missing: ${missing.join(", ")}.`);
  const skills: Record<string, Record<string, unknown>> = keyed(schema, "skills", pc.skills, (value) => ({ value }));
  for (const [name, list] of Object.entries(pc.specialties)) {
    const key = requireKey(schema, "skills", name);
    // Same shape the sheet's own "add specialty" dialog stores.
    skills[key] = { ...skills[key], bonuses: list.map((source) => ({ source, value: 1, paths: [`skills.${key}`], displayWhenInactive: true })) };
  }
  const { concept, chronicle, ambition, desire, sire, touchstones, tenets, generation } = pc;
  return {
    name: pc.name,
    type: "vampire",
    system: {
      attributes,
      skills,
      disciplines: keyed(schema, "disciplines", pc.disciplines, (value) => ({ value, visible: true })),
      health: track(attributes.stamina.value + 3),
      willpower: track(attributes.composure.value + attributes.resolve.value),
      hunger: { value: pc.hunger },
      humanity: { value: pc.humanity },
      blood: { potency: pc.bloodPotency, generation },
      headers: { concept, chronicle, ambition, desire, sire, touchstones, tenets, generation },
      exp: { value: pc.experience, max: pc.experience },
      biography: pc.biography ?? "",
      privatenotes: pc.privateNotes ?? "",
    },
    items: pc.items.map((item) => buildItem(schema, item)),
  };
}

export const npcShape = {
  ...common,
  kind: z.enum(["vampire", "ghoul", "mortal", "werewolf", "hunter"]),
  pools: z.object({ physical: dots, social: dots, mental: dots }).partial().strict().default({}),
  exceptional: dotMap.default({}).describe("Skill to pool size, e.g. {Politics: 7}"),
  disciplines: z.record(z.string(), dots.nullable()).default({}).describe("Dots, or null when unknown"),
  difficulty: z.object({ normal: dots, strongest: dots }).strict().optional(),
  health: z.number().int().min(1).optional(),
  willpower: z.number().int().min(1).optional(),
  items: z.array(itemSchema).default([]),
};
export type NpcInput = z.output<z.ZodObject<typeof npcShape>>;

/** Only stated numbers are sent, so updating an NPC never resets a value set in Foundry. */
export function buildNpc(schema: Wod5eSchema, npc: NpcInput): { name: string; type: "spc"; system: Record<string, unknown>; items: unknown[] } {
  const system: Record<string, unknown> = { spcType: npc.kind };
  if (Object.keys(npc.pools).length) system.standarddicepools = Object.fromEntries(Object.entries(npc.pools).map(([k, value]) => [k, { value }]));
  if (Object.keys(npc.exceptional).length) system.exceptionaldicepools = keyed(schema, "skills", npc.exceptional, (value) => ({ value, active: true }));
  const disciplines = Object.entries(npc.disciplines);
  if (disciplines.length) {
    system.settings = { enableDisciplines: true };
    system.disciplines = Object.fromEntries(disciplines.map(([name, value]) => [requireKey(schema, "disciplines", name), value === null ? { visible: true } : { value, visible: true }]));
  }
  if (npc.difficulty) system.generaldifficulty = npc.difficulty;
  if (npc.health) system.health = track(npc.health);
  if (npc.willpower) system.willpower = track(npc.willpower);
  if (npc.biography !== undefined) system.biography = npc.biography;
  if (npc.privateNotes !== undefined) system.privatenotes = npc.privateNotes;
  return { name: npc.name, type: "spc", system, items: npc.items.map((item) => buildItem(schema, item)) };
}
