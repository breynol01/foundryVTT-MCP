import { readFile } from "node:fs/promises";
import { realpath } from "node:fs/promises";
import { extname, basename, isAbsolute, relative, resolve } from "node:path";
import { z } from "zod";
import { walkVaultFiles } from "../vault/walker.js";
import { readFrontmatter } from "../vault/readFrontmatter.js";
import { renderMarkdown } from "../vault/markdown.js";
import type { VaultNote } from "../types.js";

export interface ReadObsidianResult {
  notes: VaultNote[];
  skipped: number;
}

export const readObsidianSchema = z.object({
  paths: z
    .array(z.string())
    .optional()
    .describe("Specific file paths relative to the vault root. If omitted, scans the entire vault."),
  filter_type: z
    .string()
    .optional()
    .describe('Filter by frontmatter type (case-insensitive). Common values: journal, actor, npc, item'),
  include_content: z
    .boolean()
    .default(true)
    .describe("Whether to include rendered HTML content in results"),
});

export type ReadObsidianInput = z.infer<typeof readObsidianSchema>;

export async function readObsidianNotes(
  input: ReadObsidianInput,
  vaultPath: string,
  maxFiles: number,
  maxContentChars: number,
): Promise<ReadObsidianResult> {
  const root = await realpath(vaultPath);
  let filePaths: string[];

  if (input.paths && input.paths.length > 0) {
    filePaths = await Promise.all(input.paths.map(async (p) => {
      const wanted = resolve(root, p);
      // Links are followed first, so one inside the vault cannot lead out of it. A missing file is skipped below.
      const rel = relative(root, await realpath(wanted).catch(() => wanted));
      if (rel.startsWith("..") || isAbsolute(rel)) throw new Error(`Path traversal blocked: ${p}`);
      if (extname(rel) !== ".md") throw new Error(`Not a note: ${p}`);
      return wanted;
    }));
  } else {
    filePaths = await walkVaultFiles(root, maxFiles);
  }

  const results: VaultNote[] = [];
  let skipped = 0;

  for (const filePath of filePaths) {
    try {
      const raw = await readFile(filePath, "utf-8");
      const { data, content: bodyContent } = readFrontmatter(raw);
      const type = String(data.type || "journal").toLowerCase();

      if (input.filter_type && type !== input.filter_type.toLowerCase()) {
        continue;
      }

      const ext = extname(filePath);
      const name = (data.title as string) || (data.name as string) || basename(filePath, ext);
      const relPath = relative(root, filePath);

      const note: VaultNote = {
        path: relPath,
        name,
        type,
        frontmatter: data,
      };

      if (input.include_content) {
        const clipped =
          bodyContent.length > maxContentChars
            ? bodyContent.slice(0, maxContentChars) + "\n…[truncated]"
            : bodyContent;
        note.content = renderMarkdown(clipped);
      }

      results.push(note);
    } catch (err) {
      skipped++;
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[foundry-mcp] Skipping ${filePath}: ${msg}`);
    }
  }

  return { notes: results, skipped };
}
