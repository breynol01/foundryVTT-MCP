import { basename } from "node:path";
import matter from "gray-matter";
import { renderMarkdown } from "../vault/markdown.js";
import { findKey, type NpcInput, type Wod5eSchema } from "./build.js";

export interface Section { heading: string; body: string }
export interface Note { path: string; name: string; type: string; data: Record<string, unknown>; uuid: string | null; sections: Section[] }

/** Sections players must not see. They go on the Storyteller-only page or in private notes. */
const GM_SECTION = /^(secrets?|notes|the twist|the complication|fallout|storyteller.*|gm.*)$/i;
/** Machine-read by the scene engine; not useful on a sheet. */
const SKIP_SECTION = /^engine cast$/i;
const HIDDEN_PROPERTIES = new Set(["aliases", "tags", "foundry_uuid", "type", "image", "images"]);

export function parseNote(path: string, raw: string): Note {
  const { data, content } = matter(raw, {});
  const sections: Section[] = [{ heading: "", body: "" }];
  let fenced = false;
  for (const line of content.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const heading = !fenced && line.match(/^# (.+)$/);
    if (heading) sections.push({ heading: heading[1].trim(), body: "" });
    else sections[sections.length - 1].body += `${line}\n`;
  }
  return {
    path,
    name: basename(path, ".md").replace(/^(NPC|PC|Loc|Faction|Plot|Event|Scene) - /, ""),
    type: String(data.type ?? "note").toLowerCase(),
    data,
    uuid: typeof data.foundry_uuid === "string" && data.foundry_uuid.trim() ? data.foundry_uuid.trim() : null,
    sections: sections.filter((s) => s.body.replace(/^\s*-?\s*$/gm, "") && !SKIP_SECTION.test(s.heading)),
  };
}

/** Sets foundry_uuid and leaves every other byte of the note alone. */
export function withUuid(raw: string, uuid: string): string {
  const front = raw.match(/^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/);
  if (!front) return `---\nfoundry_uuid: ${uuid}\n---\n\n${raw}`;
  const updated = /^foundry_uuid:.*$/m.test(front[0])
    ? front[0].replace(/^foundry_uuid:[^\r\n]*/m, `foundry_uuid: ${uuid}`)
    : front[0].replace(/---$/, `foundry_uuid: ${uuid}\n---`);
  return updated + raw.slice(front[0].length);
}

export type LinkResolver = (target: string) => string | undefined;

function resolveLinks(markdown: string, resolve: LinkResolver): string {
  return markdown
    .replace(/!\[\[[^\]]+\]\]/g, "")
    .replace(/\[\[([^\]]+)\]\]/g, (_all, inner: string) => {
      const [target, display] = inner.split(/\\?\|/);
      const page = target.split("#")[0].trim();
      const label = (display ?? target).trim().replace(/^(NPC|PC|Loc|Faction|Plot|Event|Scene) - /, "");
      const uuid = resolve(page);
      return uuid ? `@UUID[${uuid}]{${label}}` : label;
    });
}

export const renderSections = (sections: Section[], resolve: LinkResolver): string =>
  sections.map((s) => (s.heading ? `<h2>${renderMarkdown(resolveLinks(s.heading, resolve)).replace(/<\/?p>/g, "").trim()}</h2>\n` : "") + renderMarkdown(resolveLinks(s.body, resolve))).join("\n");

function propertySection(note: Note): Section[] {
  const lines = Object.entries(note.data).flatMap(([key, value]) => {
    if (HIDDEN_PROPERTIES.has(key) || value === null || value === undefined || value === "") return [];
    const shown = Array.isArray(value) ? value.join(", ") : value instanceof Date ? value.toISOString().slice(0, 10) : String(value);
    return shown ? [`- **${key.replace(/_/g, " ")}:** ${shown}`] : [];
  });
  return lines.length ? [{ heading: "Details", body: lines.join("\n") }] : [];
}

export function journalPages(note: Note, resolve: LinkResolver): { open: string; gm: string } {
  return {
    open: renderSections(note.sections.filter((s) => !GM_SECTION.test(s.heading)), resolve),
    gm: renderSections([...propertySection(note), ...note.sections.filter((s) => GM_SECTION.test(s.heading))], resolve),
  };
}

/** Reads the Quick Stats section. Anything the note does not state is listed in `gaps`, never guessed. */
export function npcFromNote(schema: Wod5eSchema, note: Note, resolve: LinkResolver): { npc: NpcInput; gaps: string[] } {
  const gaps: string[] = [];
  const pools: Record<string, number> = {};
  const exceptional: Record<string, number> = {};
  const disciplines: Record<string, number | null> = {};
  const tracks: { health?: number; willpower?: number } = {};
  const stats = note.sections.find((s) => /^quick stats$/i.test(s.heading))?.body ?? "";

  for (const line of stats.split("\n").filter((l) => /^- /.test(l))) {
    const plain = resolveLinks(line.slice(2), () => undefined);
    if (/^powers in/i.test(plain)) {
      if (!/^powers in[^:]*: none/i.test(plain)) gaps.push("special powers are in the private notes, not rollable");
      continue;
    }
    if (/^disciplines/i.test(plain)) {
      for (const part of plain.replace(/^disciplines:?/i, "").split(/[,;(]/)) {
        const match = part.trim().match(/^([A-Z][A-Za-z -]*?)(?: (\d+))?(?=$|[ .)])/);
        if (!match) continue;
        const key = findKey(schema, "disciplines", match[1]);
        if (key) disciplines[key] = match[2] ? Number(match[2]) : null;
        else if (!/^disciplines:? none/i.test(plain)) gaps.push(`${match[1]} is not a V5 Discipline in this world`);
      }
      continue;
    }
    for (const [, rawName, value] of plain.replace(/\([^)]*\)/g, "").matchAll(/([A-Z][A-Za-z ]*?) (\d+)/g)) {
      const name = rawName.replace(/^Exceptional /, "");
      const lower = name.toLowerCase();
      const skill = findKey(schema, "skills", name);
      if (["physical", "social", "mental"].includes(lower)) pools[lower] = Number(value);
      else if (lower === "health" || lower === "willpower") tracks[lower] = Number(value);
      else if (skill) exceptional[skill] = Number(value);
      else gaps.push(`"${name} ${value}" was not understood`);
    }
  }

  const missing = ["physical", "social", "mental"].filter((k) => !(k in pools));
  if (missing.length) gaps.push(`no ${missing.join(", ")} pool stated`);
  const unrated = Object.entries(disciplines).filter(([, v]) => v === null).map(([k]) => schema.disciplines[k].label);
  if (unrated.length) gaps.push(`no dots stated for ${unrated.join(", ")}`);

  const identity = `${note.data.clan ?? ""} ${note.data.status ?? ""}`;
  const line = String(note.data.line ?? "");
  const kind = /ghoul/i.test(identity) ? "ghoul" : /undead|torpor/i.test(identity) ? "vampire" : /garou|werewolf/i.test(line) ? "werewolf" : /hunter/i.test(line) ? "hunter" : "mortal";
  const isPublic = (s: Section) => /^(description)?$/i.test(s.heading);
  return {
    npc: {
      name: note.name, kind, pools, exceptional, disciplines, ...tracks, items: [],
      biography: renderSections(note.sections.filter(isPublic), resolve),
      privateNotes: renderSections([...propertySection(note), ...note.sections.filter((s) => !isPublic(s))], resolve),
    },
    gaps,
  };
}
