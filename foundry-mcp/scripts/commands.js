/**
 * The fixed set of commands the MCP server can run in this world. Everything goes through
 * Foundry's document API as the logged-in GM; there is no script-execution command.
 */

const TOP_LEVEL = ["Actor", "Item", "JournalEntry", "Folder", "Scene", "RollTable", "Macro"];
const EMBEDDED = ["Item", "ActiveEffect", "JournalEntryPage", "JournalEntryCategory", "TableResult", "Token", "Note", "Tile", "Drawing", "AmbientLight", "AmbientSound"];

export class CommandError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function assertType(type, allowed = TOP_LEVEL) {
  if (!allowed.includes(type)) {
    throw new CommandError("UNSUPPORTED_TYPE", `Unsupported document type "${type}". Allowed: ${allowed.join(", ")}.`);
  }
}

function getPack(id) {
  const pack = game.packs.get(id);
  if (!pack) throw new CommandError("PACK_NOT_FOUND", `Compendium pack not found: ${id}`);
  return pack;
}

async function resolve(uuid) {
  const doc = await fromUuid(uuid);
  if (!doc) throw new CommandError("NOT_FOUND", `No document with UUID ${uuid}`);
  if (![...TOP_LEVEL, ...EMBEDDED].includes(doc.documentName)) {
    throw new CommandError("UNSUPPORTED_TYPE", `${doc.documentName} documents are not available over MCP.`);
  }
  return doc;
}

function folderPath(folder) {
  const names = [];
  for (let f = folder; f; f = f.folder) names.unshift(f.name);
  return names.join("/");
}

function summary(doc) {
  return {
    uuid: doc.uuid,
    id: doc.id ?? doc._id,
    documentType: doc.documentName,
    name: doc.name,
    type: doc.type ?? null,
    folder: doc.folder ? folderPath(doc.folder) : null
  };
}

const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Paths whose stored value differs from what was sent. Foundry silently drops fields that are not
 * in the system's schema, so callers need this to know that a write really landed.
 */
export function findMismatches(sent, stored, path = "", out = []) {
  if (isPlain(sent) && isPlain(stored)) {
    for (const [key, value] of Object.entries(sent)) {
      if (value === undefined || key.startsWith("-=")) continue;
      findMismatches(value, stored[key], path ? `${path}.${key}` : key, out);
    }
  } else if (Array.isArray(sent) && Array.isArray(stored)) {
    if (sent.length !== stored.length) out.push(path);
    else sent.forEach((value, i) => findMismatches(value, stored[i], `${path}.${i}`, out));
  } else if (!(sent === stored || (sent === null && stored === undefined))) {
    out.push(path);
  }
  return out;
}

export async function ensureFolder({ type, path, pack }) {
  const collection = pack ? getPack(pack) : null;
  const folders = collection ? collection.folders : game.folders;
  let parent = null;
  for (const name of String(path).split("/").map((s) => s.trim()).filter(Boolean)) {
    const parentId = parent?.id ?? null;
    let next = folders.find((f) => f.type === type && f.name === name && (f.folder?.id ?? null) === parentId);
    next ??= await CONFIG.Folder.documentClass.create({ name, type, folder: parentId }, pack ? { pack } : {});
    parent = next;
  }
  return parent;
}

const listDefinitions = (def) => {
  if (!def?.getList) return null;
  return Object.fromEntries(
    Object.entries(def.getList({})).map(([key, v]) => [key, { label: v.displayName ?? game.i18n.localize(v.label ?? key), type: v.type ?? null }])
  );
};

export const commands = {
  async "world.info"() {
    return {
      world: { id: game.world.id, title: game.world.title },
      core: game.version,
      system: { id: game.system.id, title: game.system.title, version: game.system.version },
      user: { id: game.user.id, name: game.user.name, isGM: game.user.isGM },
      counts: {
        Actor: game.actors.size,
        Item: game.items.size,
        JournalEntry: game.journal.size,
        Scene: game.scenes.size,
        RollTable: game.tables.size,
        Macro: game.macros.size
      },
      folders: game.folders.contents.map((f) => ({ id: f.id, type: f.type, path: folderPath(f) })),
      packs: game.packs.contents.map((p) => ({ id: p.collection, label: p.metadata.label, type: p.documentName, locked: p.locked, count: p.index.size })),
      users: game.users.contents.map((u) => ({ id: u.id, name: u.name, role: u.role, active: u.active })),
      modules: game.modules.filter((m) => m.active).map((m) => ({ id: m.id, version: m.version }))
    };
  },

  /** Document subtypes, plus the WoD5e keys the character builders validate against. */
  async "world.schema"() {
    const wod = globalThis.WOD5E;
    return {
      system: game.system.id,
      documentTypes: Object.fromEntries(TOP_LEVEL.map((t) => [t, game.documentTypes?.[t] ?? []])),
      wod5e: wod
        ? {
            attributes: listDefinitions(wod.Attributes),
            skills: listDefinitions(wod.Skills),
            disciplines: listDefinitions(wod.Disciplines),
            features: listDefinitions(wod.Features)
          }
        : null
    };
  },

  async "doc.search"({ type, query = "", subtype, folder, pack, limit = 50, offset = 0 }) {
    assertType(type);
    let entries;
    if (pack) {
      const target = getPack(pack);
      if (target.documentName !== type) throw new CommandError("BAD_REQUEST", `Pack ${pack} holds ${target.documentName}, not ${type}.`);
      const index = await target.getIndex();
      entries = index.contents.map((e) => ({
        uuid: e.uuid ?? `Compendium.${pack}.${type}.${e._id}`,
        id: e._id,
        documentType: type,
        name: e.name,
        type: e.type ?? null,
        folder: e.folder ? folderPath(target.folders.get(e.folder)) : null
      }));
    } else {
      entries = (type === "Folder" ? game.folders : game.collections.get(type)).contents.map(summary);
    }
    const needle = query.trim().toLowerCase();
    const matches = entries.filter(
      (e) =>
        (!needle || e.name.toLowerCase().includes(needle)) &&
        (!subtype || e.type === subtype) &&
        (!folder || e.folder === folder || e.folder?.startsWith(`${folder}/`))
    );
    return { total: matches.length, results: matches.slice(offset, offset + limit) };
  },

  async "doc.get"({ uuids }) {
    const documents = [];
    for (const uuid of uuids) {
      const doc = await resolve(uuid);
      documents.push({ ...summary(doc), data: doc.toObject() });
    }
    return { documents };
  },

  async "doc.create"({ type, documents, folder, pack, parentUuid }) {
    let created;
    if (parentUuid) {
      assertType(type, EMBEDDED);
      const parent = await resolve(parentUuid);
      created = await parent.createEmbeddedDocuments(type, documents);
    } else {
      assertType(type);
      if (pack) getPack(pack);
      const folderId = folder ? (await ensureFolder({ type, path: folder, pack })).id : undefined;
      const data = documents.map((d) => (folderId ? { ...d, folder: folderId } : d));
      created = await CONFIG[type].documentClass.createDocuments(data, pack ? { pack } : {});
    }
    if (created.length !== documents.length) {
      throw new CommandError("PARTIAL_CREATE", `Foundry created ${created.length} of ${documents.length} documents: ${created.map((d) => d.uuid).join(", ") || "none"}.`);
    }
    return {
      created: created.map((doc, i) => ({ ...summary(doc), mismatches: findMismatches(documents[i], doc.toObject()) }))
    };
  },

  /** Each change is applied on its own, so one bad entry is reported without hiding the others. */
  async "doc.update"({ updates }) {
    const results = [];
    for (const { uuid, changes } of updates) {
      try {
        const doc = await resolve(uuid);
        await doc.update(changes);
        const fresh = await resolve(uuid);
        results.push({ ...summary(fresh), ok: true, mismatches: findMismatches(foundry.utils.expandObject(changes), fresh.toObject()) });
      } catch (error) {
        results.push({ uuid, ok: false, error: error.message });
      }
    }
    return { results };
  },

  async "doc.delete"({ uuids }) {
    const results = [];
    for (const uuid of uuids) {
      try {
        const doc = await resolve(uuid);
        const info = summary(doc);
        await doc.delete();
        results.push({ ...info, ok: true });
      } catch (error) {
        results.push({ uuid, ok: false, error: error.message });
      }
    }
    return { results };
  },

  async "pack.ensure"({ name, label, type }) {
    assertType(type);
    const id = `world.${name}`;
    const existing = game.packs.get(id);
    if (existing) {
      if (existing.documentName !== type) throw new CommandError("BAD_REQUEST", `Pack ${id} already exists and holds ${existing.documentName}.`);
      return { id, created: false };
    }
    const pack = await foundry.documents.collections.CompendiumCollection.createCompendium({ name, label, type });
    return { id: pack.collection, created: true };
  }
};

export async function runCommand(cmd, args) {
  if (!Object.hasOwn(commands, cmd)) throw new CommandError("UNKNOWN_COMMAND", `This module does not support "${cmd}". Update the Foundry MCP module.`);
  if (!game.user.isGM) throw new CommandError("NOT_GM", "The connected user is not a GM.");
  return commands[cmd](args ?? {});
}
