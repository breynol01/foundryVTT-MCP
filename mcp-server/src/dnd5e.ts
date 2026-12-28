import yaml from "js-yaml";
import { renderMarkdown, escapeHtml } from "./vault/markdown.js";

/**
 * Fantasy Statblocks plugin YAML schema (Obsidian).
 * All fields optional — real-world notes vary.
 */
export interface FantasyStatblock {
  layout?: string;
  name?: string;
  size?: string;
  type?: string;
  subtype?: string;
  alignment?: string;
  ac?: number | string;
  hp?: number | string;
  hit_dice?: string;
  speed?: string;
  stats?: number[];
  skillsaves?: Array<Record<string, number>>;
  senses?: string;
  languages?: string;
  cr?: number | string;
  traits?: Array<{ name?: string; desc?: string }>;
  actions?: Array<{ name?: string; desc?: string }>;
  reactions?: Array<{ name?: string; desc?: string }>;
  [key: string]: unknown;
}

export interface NpcPayload {
  /** dnd5e Actor `system` block — shape is loose because dnd5e has dozens of optional fields. */
  system: Record<string, unknown>;
  /** Embedded Items (traits/actions/reactions as feats). */
  items: Array<Record<string, unknown>>;
  /** True if a Fantasy Statblocks fence was found and parsed. */
  hadStatblock: boolean;
}

export interface BuildNpcInput {
  /** Raw markdown body for the NPC (the ```statblock``` fence should still be embedded). */
  rawMarkdown: string;
  /** Parsed YAML frontmatter from the NPC note (optional but recommended). */
  frontmatter?: Record<string, unknown>;
}

const STATBLOCK_FENCE_RE = /```statblock\s*\n([\s\S]*?)\n```/;

const SIZE_MAP: Record<string, string> = {
  tiny: "tiny",
  small: "sm",
  medium: "med",
  large: "lg",
  huge: "huge",
  gargantuan: "grg",
};

const ABILITY_KEYS = ["str", "dex", "con", "int", "wis", "cha"] as const;
const MOVEMENT_KINDS = ["walk", "fly", "swim", "burrow", "climb"] as const;

export function extractStatblock(rawMarkdown: string): {
  statblock: FantasyStatblock | null;
  contentWithoutFence: string;
} {
  if (typeof rawMarkdown !== "string" || rawMarkdown.length === 0) {
    return { statblock: null, contentWithoutFence: rawMarkdown ?? "" };
  }

  const match = rawMarkdown.match(STATBLOCK_FENCE_RE);
  if (!match || match.index === undefined) {
    return { statblock: null, contentWithoutFence: rawMarkdown };
  }

  let parsed: FantasyStatblock | null = null;
  try {
    const loaded = yaml.load(match[1]);
    if (loaded && typeof loaded === "object" && !Array.isArray(loaded)) {
      parsed = loaded as FantasyStatblock;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[dnd5e] Failed to parse statblock fence: ${msg}`);
  }

  const contentWithoutFence =
    rawMarkdown.slice(0, match.index) +
    rawMarkdown.slice(match.index + match[0].length);

  return { statblock: parsed, contentWithoutFence };
}

export function stripObsidianLayoutBlocks(markdown: string): string {
  if (typeof markdown !== "string") return markdown;
  return markdown
    .replace(/^---\s*start-multi-column.*$/gm, "")
    .replace(/^---\s*column-break\s*---\s*$/gm, "")
    .replace(/^---\s*end-multi-column\s*$/gm, "")
    .replace(/```column-settings[\s\S]*?```/g, "");
}

function toInt(value: unknown, fallback: number | null = null): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string") {
    const m = value.match(/-?\d+/);
    if (m) return parseInt(m[0], 10);
  }
  return fallback;
}

function parseCr(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+\/\d+$/.test(trimmed)) {
      const [n, d] = trimmed.split("/").map(Number);
      if (d) return n / d;
    }
    const n = parseFloat(trimmed);
    if (!Number.isNaN(n)) return n;
  }
  return 0;
}

export function parseMovement(speedValue: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = { units: "ft" };
  if (typeof speedValue !== "string" || !speedValue.trim()) return out;
  const segments = speedValue.split(",").map((s) => s.trim()).filter(Boolean);
  let walkAssigned = false;
  for (const seg of segments) {
    const lower = seg.toLowerCase();
    let kind: string | null = null;
    for (const k of MOVEMENT_KINDS) {
      if (lower.startsWith(k)) {
        kind = k;
        break;
      }
    }
    const n = toInt(seg);
    if (n === null) continue;
    if (kind) {
      out[kind] = n;
      if (kind === "walk") walkAssigned = true;
    } else if (!walkAssigned) {
      out.walk = n;
      walkAssigned = true;
    }
    if (/\(hover\)/i.test(seg)) out.hover = true;
  }
  return out;
}

export function parseSenses(sensesValue: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = { units: "ft", special: "" };
  if (typeof sensesValue !== "string" || !sensesValue.trim()) return out;
  const segments = sensesValue.split(",").map((s) => s.trim());
  const knownSenses = ["darkvision", "blindsight", "tremorsense", "truesight"];
  for (const seg of segments) {
    const lower = seg.toLowerCase();
    if (/^passive\s+perception/i.test(seg)) {
      const n = toInt(seg);
      if (n !== null) out.passive = n;
      continue;
    }
    let matched = false;
    for (const sense of knownSenses) {
      if (lower.startsWith(sense)) {
        const n = toInt(seg);
        if (n !== null) out[sense] = n;
        matched = true;
        break;
      }
    }
    if (!matched && seg) {
      out.special = out.special ? `${out.special}, ${seg}` : seg;
    }
  }
  return out;
}

export function parseLanguages(langValue: unknown): {
  value: string[];
  custom: string;
} {
  if (typeof langValue !== "string") return { value: [], custom: "" };
  const trimmed = langValue.trim();
  if (!trimmed || trimmed === "—" || trimmed === "-") {
    return { value: [], custom: "" };
  }
  return { value: [], custom: trimmed };
}

interface SkillSave {
  skill: string;
  bonus: number;
}

export function parseSkillSaves(skillSaves: unknown): SkillSave[] {
  const out: SkillSave[] = [];
  if (!Array.isArray(skillSaves)) return out;
  for (const entry of skillSaves) {
    if (!entry || typeof entry !== "object") continue;
    for (const [skill, bonus] of Object.entries(entry as Record<string, unknown>)) {
      if (typeof bonus === "number") {
        out.push({ skill, bonus });
      }
    }
  }
  return out;
}

export function normalizeSize(size: unknown): string {
  if (!size) return "med";
  const lower = String(size).toLowerCase().trim();
  return SIZE_MAP[lower] || "med";
}

function buildFeatureItem(
  entry: { name?: string; desc?: string } | undefined,
  activationType = ""
): Record<string, unknown> | null {
  if (!entry || typeof entry !== "object") return null;
  const name = String(entry.name ?? "").trim();
  const desc = String(entry.desc ?? "").trim();
  if (!name) return null;
  const system: Record<string, unknown> = {
    description: {
      value: desc ? `<p>${escapeHtml(desc)}</p>` : "",
      chat: "",
    },
    source: { custom: "Honkonomicon" },
  };
  if (activationType) {
    system.activation = {
      type: activationType,
      cost: activationType === "action" ? 1 : null,
      condition: "",
    };
  }
  return {
    name,
    type: "feat",
    system,
  };
}

export function translateStatblock(statblock: FantasyStatblock | null): {
  system: Record<string, unknown>;
  items: Array<Record<string, unknown>>;
  extras: { skillSaves: SkillSave[] };
} {
  if (!statblock || typeof statblock !== "object") {
    return { system: {}, items: [], extras: { skillSaves: [] } };
  }

  const stats = Array.isArray(statblock.stats) ? statblock.stats : [];
  const abilities: Record<string, { value: number; proficient: number }> = {};
  ABILITY_KEYS.forEach((key, idx) => {
    abilities[key] = {
      value: toInt(stats[idx], 10) ?? 10,
      proficient: 0,
    };
  });

  const hp = toInt(statblock.hp, 1) ?? 1;
  const ac = toInt(statblock.ac, 10) ?? 10;

  const system: Record<string, unknown> = {
    abilities,
    attributes: {
      hp: { value: hp, max: hp, formula: String(statblock.hit_dice ?? "") },
      ac: { flat: ac, calc: "flat", formula: "" },
      movement: parseMovement(statblock.speed),
      senses: parseSenses(statblock.senses),
      init: { ability: "dex", bonus: "" },
      spellcasting: "",
    },
    details: {
      type: {
        value: String(statblock.type ?? "humanoid").toLowerCase(),
        subtype: String(statblock.subtype ?? ""),
        swarm: "",
        custom: "",
      },
      alignment: String(statblock.alignment ?? ""),
      cr: parseCr(statblock.cr),
      biography: { value: "", public: "" },
      source: { custom: "Honkonomicon" },
    },
    traits: {
      size: normalizeSize(statblock.size),
      languages: parseLanguages(statblock.languages),
    },
  };

  const items: Array<Record<string, unknown>> = [];
  if (Array.isArray(statblock.traits)) {
    for (const trait of statblock.traits) {
      const item = buildFeatureItem(trait, "");
      if (item) items.push(item);
    }
  }
  if (Array.isArray(statblock.actions)) {
    for (const action of statblock.actions) {
      const item = buildFeatureItem(action, "action");
      if (item) items.push(item);
    }
  }
  if (Array.isArray(statblock.reactions)) {
    for (const reaction of statblock.reactions) {
      const item = buildFeatureItem(reaction, "reaction");
      if (item) items.push(item);
    }
  }

  return {
    system,
    items,
    extras: { skillSaves: parseSkillSaves(statblock.skillsaves) },
  };
}

function renderSkillsAddendum(skillSaves: SkillSave[]): string {
  if (!Array.isArray(skillSaves) || skillSaves.length === 0) return "";
  const lines = skillSaves
    .map((s) => {
      const label = s.skill.replace(/\b\w/g, (c) => c.toUpperCase());
      const bonus = s.bonus >= 0 ? `+${s.bonus}` : String(s.bonus);
      return `<li><strong>${escapeHtml(label)}</strong>: ${escapeHtml(bonus)}</li>`;
    })
    .join("");
  return `<h3>Skill Saves</h3><ul>${lines}</ul>`;
}

/**
 * Build the dnd5e Actor `system` block + embedded items list for an NPC.
 * Mirrors the logic in obsidian-agent/src/dnd5e.js so both paths produce the
 * same Foundry payload shape.
 */
export function buildNpcPayload({ rawMarkdown, frontmatter }: BuildNpcInput): NpcPayload {
  const { statblock, contentWithoutFence } = extractStatblock(rawMarkdown);
  const cleanedMarkdown = stripObsidianLayoutBlocks(contentWithoutFence);
  const biographyBaseHtml = renderMarkdown(cleanedMarkdown);

  const { system, items, extras } = translateStatblock(statblock);

  const skillsAddendum = renderSkillsAddendum(extras.skillSaves);
  const biographyHtml = skillsAddendum
    ? `${biographyBaseHtml}\n${skillsAddendum}`
    : biographyBaseHtml;

  const details = (system.details ??= {}) as Record<string, unknown>;
  const biography = (details.biography ??= { value: "", public: "" }) as Record<string, unknown>;
  biography.value = biographyHtml;

  if (frontmatter && typeof frontmatter === "object") {
    const sourceBits: string[] = [];
    const fm = frontmatter as Record<string, unknown>;
    if (typeof fm.role === "string" && fm.role) sourceBits.push(`Role: ${fm.role}`);
    if (typeof fm.faction === "string" && fm.faction && fm.faction !== "None") {
      sourceBits.push(`Faction: ${fm.faction}`);
    }
    if (typeof fm.location === "string" && fm.location) sourceBits.push(`Location: ${fm.location}`);
    if (sourceBits.length) {
      details.source = {
        custom: `Honkonomicon — ${sourceBits.join(" • ")}`,
      };
    }
  }

  return { system, items, hadStatblock: Boolean(statblock) };
}
