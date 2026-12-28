import { z } from "zod";
import type { ImportPayload, FoundryDocument } from "../types.js";
import { buildNpcPayload } from "../dnd5e.js";

export const createActorsSchema = z.object({
  actors: z
    .array(
      z.object({
        name: z
          .string()
          .describe(
            "Actor name as it should appear in Foundry. Conventionally the canonical entity name (e.g. 'Nim Bramble'), not the vault file basename ('NPC - Nim Bramble').",
          ),
        markdown: z
          .string()
          .describe(
            "Raw markdown body of the NPC note. Should still contain the original ```statblock``` fence (if any) — the tool extracts and translates it. Body prose becomes the actor's dnd5e biography (system.details.biography.value).",
          ),
        frontmatter: z
          .record(z.string(), z.unknown())
          .optional()
          .describe(
            "Parsed YAML frontmatter object from the source note. Used to enrich source metadata (role, faction, location) — not required.",
          ),
        folder: z
          .string()
          .optional()
          .describe("Foundry folder name to place the actor in (e.g. 'Honkonomicon NPCs')."),
        pack: z
          .string()
          .optional()
          .describe("Target compendium pack ID (e.g. 'world.honkonomicon-npcs'). Omit to create in the world's loose Actors list."),
        foundryId: z
          .string()
          .optional()
          .describe("Existing Foundry document ID, for upsert against an already-created actor."),
      }),
    )
    .min(1)
    .describe("Array of NPCs to create as dnd5e Actors. Statblock translation is per-actor."),
});

export type CreateActorsInput = z.infer<typeof createActorsSchema>;

/**
 * Build a Foundry import payload from a batch of NPC inputs. Each input gets
 * its Fantasy Statblocks fence parsed (if present) and translated into the
 * dnd5e v4 NPC `system` schema, with traits/actions/reactions emitted as
 * embedded `feat` items.
 *
 * The returned payload is consumed by the foundry-mcp module's
 * `window.FoundryMCP.importPayload()` (or the Import dialog) which calls
 * `documentClass.create()` for each entry.
 */
export function buildImportPayload(input: CreateActorsInput): ImportPayload {
  const documents: FoundryDocument[] = input.actors.map((actor) => {
    const { system, items } = buildNpcPayload({
      rawMarkdown: actor.markdown,
      frontmatter: actor.frontmatter,
    });

    const data: Record<string, unknown> = {
      name: actor.name,
      type: "npc",
      system,
      items,
    };
    if (actor.folder) data.folder = actor.folder;
    if (actor.foundryId) data._id = actor.foundryId;

    return {
      type: "Actor",
      pack: actor.pack,
      data,
    };
  });

  return { documents };
}
