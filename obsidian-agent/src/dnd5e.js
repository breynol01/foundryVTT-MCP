"use strict";

const yaml = require("js-yaml");
const { renderMarkdown } = require("./markdown");

const STATBLOCK_FENCE_RE = /```statblock\s*\n([\s\S]*?)\n```/;

const SIZE_MAP = {
  tiny: "tiny",
  small: "sm",
  medium: "med",
  large: "lg",
  huge: "huge",
  gargantuan: "grg",
};

const ABILITY_KEYS = ["str", "dex", "con", "int", "wis", "cha"];

const MOVEMENT_KINDS = ["walk", "fly", "swim", "burrow", "climb"];

/**
 * Pull the first ```statblock``` fenced YAML block out of the raw markdown body.
 *
 * Returns:
 *   { statblock, contentWithoutFence }
 * where `statblock` is the parsed YAML object (or null if none found / parse failed)
 * and `contentWithoutFence` is the markdown with that fence removed (so callers can
 * render the rest as biography without duplicating the statblock as a code block).
 */
function extractStatblock(rawMarkdown) {
  if (typeof rawMarkdown !== "string" || rawMarkdown.length === 0) {
    return { statblock: null, contentWithoutFence: rawMarkdown };
  }

  const match = rawMarkdown.match(STATBLOCK_FENCE_RE);
  if (!match) {
    return { statblock: null, contentWithoutFence: rawMarkdown };
  }

  let parsed = null;
  try {
    parsed = yaml.load(match[1]);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      parsed = null;
    }
  } catch (err) {
    console.warn(`[dnd5e] Failed to parse statblock fence: ${err.message}`);
    parsed = null;
  }

  const contentWithoutFence =
    rawMarkdown.slice(0, match.index) +
    rawMarkdown.slice(match.index + match[0].length);

  return { statblock: parsed, contentWithoutFence };
}

/**
 * Strip Obsidian multi-column wrappers and the `column-settings` code fence so they
 * don't end up as visible noise in the Foundry biography.
 *
 * Removes:
 *   - `--- start-multi-column: <id>`
 *   - `--- column-break ---`
 *   - `--- end-multi-column`
 *   - ```column-settings ... ``` fences
 */
function stripObsidianLayoutBlocks(markdown) {
  if (typeof markdown !== "string") return markdown;
  return markdown
    .replace(/^---\s*start-multi-column.*$/gm, "")
    .replace(/^---\s*column-break\s*---\s*$/gm, "")
    .replace(/^---\s*end-multi-column\s*$/gm, "")
    .replace(/```column-settings[\s\S]*?```/g, "");
}

function toInt(value, fallback = null) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string") {
    const m = value.match(/-?\d+/);
    if (m) return parseInt(m[0], 10);
  }
  return fallback;
}

function parseCr(value) {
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

function parseMovement(speedValue) {
  // Examples we need to handle:
  //   "30 ft."
  //   "25 ft."
  //   "30 ft., fly 60 ft."
  //   "swim 40 ft., climb 20 ft."
  //   "0 ft., fly 80 ft. (hover)"
  const out = { units: "ft" };
  if (typeof speedValue !== "string" || !speedValue.trim()) return out;
  const segments = speedValue.split(",").map((s) => s.trim()).filter(Boolean);
  let walkAssigned = false;
  for (const seg of segments) {
    const lower = seg.toLowerCase();
    let kind = null;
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

function parseSenses(sensesValue) {
  // Examples:
  //   "passive Perception 13"
  //   "darkvision 60 ft., passive Perception 11"
  //   "blindsight 30 ft., darkvision 120 ft., passive Perception 16"
  const out = { units: "ft", special: "" };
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

function parseLanguages(langValue) {
  // Fantasy Statblocks stores as a comma-separated string. dnd5e v4 wants
  // languages.value (array of canonical keys) + languages.custom (free text).
  // Canonical key mapping is brittle (and varies by system version), so we put
  // everything in `custom` and leave `value: []` — Foundry will display custom
  // languages in the language list without trying to translate them.
  if (typeof langValue !== "string") return { value: [], custom: "" };
  const trimmed = langValue.trim();
  if (!trimmed || /^—$/.test(trimmed) || /^-$/.test(trimmed)) {
    return { value: [], custom: "" };
  }
  return { value: [], custom: trimmed };
}

function parseSkillSaves(skillSaves) {
  // Fantasy Statblocks: list of single-key dicts: `- perception: 3` etc.
  // Returns array of { skill, bonus } for embedding in description (we don't
  // try to set dnd5e skill proficiency flags here — bonus math is fiddly and
  // version-sensitive. Surfaced in biography for now.)
  const out = [];
  if (!Array.isArray(skillSaves)) return out;
  for (const entry of skillSaves) {
    if (!entry || typeof entry !== "object") continue;
    for (const [skill, bonus] of Object.entries(entry)) {
      out.push({ skill, bonus });
    }
  }
  return out;
}

function buildFeatureItem(entry, activationType = "") {
  // Fantasy Statblocks trait/action/reaction shape: { name, desc }
  if (!entry || typeof entry !== "object") return null;
  const name = String(entry.name || "").trim();
  const desc = String(entry.desc || "").trim();
  if (!name) return null;
  const system = {
    description: { value: desc ? `<p>${escapeHtml(desc)}</p>` : "", chat: "" },
    source: { custom: "Honkonomicon" },
  };
  if (activationType) {
    system.activation = { type: activationType, cost: activationType === "action" ? 1 : null, condition: "" };
  }
  return {
    name,
    type: "feat",
    system,
  };
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeSize(size) {
  if (!size) return "med";
  const lower = String(size).toLowerCase().trim();
  return SIZE_MAP[lower] || "med";
}

/**
 * Build a dnd5e v4-style NPC `system` block + embedded item list from a parsed
 * Fantasy Statblocks YAML object. Tolerates missing fields — anything absent
 * just gets a sensible default that Foundry will accept.
 *
 * Returns { system, items, extras } where:
 *   - `system` is the actor's data.system payload
 *   - `items` is the actor's embedded item array (traits + actions + reactions as feats)
 *   - `extras` is an object with extra data we couldn't fit into the schema cleanly
 *     (currently: skillSaves) for inclusion in the biography
 */
function translateStatblock(statblock) {
  if (!statblock || typeof statblock !== "object") {
    return { system: {}, items: [], extras: {} };
  }

  const stats = Array.isArray(statblock.stats) ? statblock.stats : [];
  const abilities = {};
  ABILITY_KEYS.forEach((key, idx) => {
    abilities[key] = {
      value: toInt(stats[idx], 10) ?? 10,
      proficient: 0,
    };
  });

  const hp = toInt(statblock.hp, 1) ?? 1;
  const ac = toInt(statblock.ac, 10) ?? 10;

  const system = {
    abilities,
    attributes: {
      hp: { value: hp, max: hp, formula: String(statblock.hit_dice || "") },
      ac: { flat: ac, calc: "flat", formula: "" },
      movement: parseMovement(statblock.speed),
      senses: parseSenses(statblock.senses),
      init: { ability: "dex", bonus: "" },
      spellcasting: "",
    },
    details: {
      type: {
        value: String(statblock.type || "humanoid").toLowerCase(),
        subtype: String(statblock.subtype || ""),
        swarm: "",
        custom: "",
      },
      alignment: String(statblock.alignment || ""),
      cr: parseCr(statblock.cr),
      biography: { value: "", public: "" },
      source: { custom: "Honkonomicon" },
    },
    traits: {
      size: normalizeSize(statblock.size),
      languages: parseLanguages(statblock.languages),
    },
  };

  const items = [];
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

  const extras = {
    skillSaves: parseSkillSaves(statblock.skillsaves),
  };

  return { system, items, extras };
}

/**
 * Render a "Skill Saves" addendum block to append to the biography, since we don't
 * push skill bonuses into the dnd5e skills tree (version-sensitive math).
 */
function renderSkillsAddendum(skillSaves) {
  if (!Array.isArray(skillSaves) || skillSaves.length === 0) return "";
  const lines = skillSaves
    .map((s) => {
      const label = String(s.skill || "").replace(/\b\w/g, (c) => c.toUpperCase());
      const bonus = typeof s.bonus === "number" && s.bonus >= 0 ? `+${s.bonus}` : String(s.bonus);
      return `<li><strong>${escapeHtml(label)}</strong>: ${escapeHtml(bonus)}</li>`;
    })
    .join("");
  return `<h3>Skill Saves</h3><ul>${lines}</ul>`;
}

/**
 * Public entry point used by index.js. Given the raw markdown body and the
 * frontmatter object for an NPC, return the dnd5e Actor payload pieces:
 *   { system, items }
 * suitable for setting on `data.system` and `data.items` of an Actor document.
 */
function buildNpcPayload({ rawMarkdown, frontmatter }) {
  const { statblock, contentWithoutFence } = extractStatblock(rawMarkdown);
  const cleanedMarkdown = stripObsidianLayoutBlocks(contentWithoutFence);
  const biographyBaseHtml = renderMarkdown(cleanedMarkdown);

  const { system, items, extras } = translateStatblock(statblock);

  // Pin the biography into system.details.biography.value. Append a Skill Saves
  // addendum so the bonuses aren't lost (we don't push them into dnd5e skills).
  const skillsAddendum = renderSkillsAddendum(extras.skillSaves);
  const biographyHtml = skillsAddendum
    ? `${biographyBaseHtml}\n${skillsAddendum}`
    : biographyBaseHtml;

  if (!system.details) system.details = {};
  if (!system.details.biography) system.details.biography = { value: "", public: "" };
  system.details.biography.value = biographyHtml;

  // Surface useful frontmatter into the source line so users can see where the
  // NPC came from inside Foundry.
  if (frontmatter && typeof frontmatter === "object") {
    const sourceBits = [];
    if (frontmatter.role) sourceBits.push(`Role: ${frontmatter.role}`);
    if (frontmatter.faction && frontmatter.faction !== "None") {
      sourceBits.push(`Faction: ${frontmatter.faction}`);
    }
    if (frontmatter.location) sourceBits.push(`Location: ${frontmatter.location}`);
    if (sourceBits.length) {
      system.details.source = {
        custom: `Honkonomicon — ${sourceBits.join(" • ")}`,
      };
    }
  }

  return { system, items, hadStatblock: Boolean(statblock) };
}

module.exports = {
  extractStatblock,
  stripObsidianLayoutBlocks,
  translateStatblock,
  buildNpcPayload,
  // Exposed for unit testing if needed
  parseMovement,
  parseSenses,
  parseLanguages,
  parseSkillSaves,
  parseCr,
  normalizeSize,
};
