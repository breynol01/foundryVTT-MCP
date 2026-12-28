import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { readObsidianNotes } from "../src/tools/readObsidian.js";
import { journalPages, npcFromNote, parseNote, withUuid } from "../src/wod5e/note.js";

const schema: any = { attributes: {}, skills: {}, disciplines: {}, features: {} };
const secret: Record<string, string> = {
  plain: "# Secrets\nLEAK",
  "level 2": "## Secrets\nLEAK",
  "sub-heading inside": "# Secrets\nx\n## More\nLEAK",
  qualified: "# Secrets (ST only)\nLEAK",
  bold: "# **Secrets**\nLEAK",
  "closing hash": "# Secrets #\nLEAK",
  colon: "# Secrets:\nLEAK",
  indented: " # Secrets\nLEAK",
  tab: "#\tSecrets\nLEAK",
  underlined: "Secrets\n===\nLEAK",
  "underlined, level 2": "Secrets\n---\nLEAK",
  "after a one-line fence": "```one line```\n\n# Secrets\nLEAK",
  "after mixed fences": "```\n~~~\n```\n\n# Secrets\nLEAK",
  "after nested fences": "````\n```\n````\n\n# Secrets\nLEAK",
  "after an unclosed fence": "```\ncode\n\n# Secrets\nLEAK",
  callout: "> [!secret]\n> LEAK",
  "titled callout": "> [!tip]- Storyteller only\n> x\nLEAK",
  "quoted heading": "> # Secrets\n> LEAK",
  comment: "hi %%LEAK%%",
  "long comment": "hi\n%%\nLEAK\n%%",
  "HTML comment": "hi <!-- LEAK -->",
  frontmatter: "hi",
};

for (const [name, body] of Object.entries(secret)) {
  for (const eol of ["\n", "\r\n"]) {
    test(`hidden from players: ${name}${eol === "\n" ? "" : " (Windows line ends)"}`, () => {
      const note = (type: string, heading: string) => parseNote("X.md", `---\ntype: ${type}\ntrue_name: LEAK\n---\n\n# ${heading}\nOPEN\n\n${body}\n`.replaceAll("\n", eol));
      const { open, gm } = journalPages(note("location", "Overview"), () => undefined);
      expect(open).toContain("OPEN");
      expect(open).not.toContain("LEAK");
      expect(gm).toContain("LEAK");
      const { npc } = npcFromNote(schema, note("npc", "Description"), () => undefined);
      expect(npc.biography).toContain("OPEN");
      expect(npc.biography).not.toContain("LEAK");
    });
  }
}

test("public text after a secret sub-section stays public, but only under a public heading", () => {
  const body = "# Description\nA\n## Secrets\nLEAK\n## Manner\nB\n\nC\n---\nD\n# Haunts\nE\n### Private\nLEAK\n### Bar\nF\n";
  const open = journalPages(parseNote("X.md", body), () => undefined).open;
  for (const shown of ["A", "Manner", "B", "C", "D", "E", "Bar", "F"]) expect(open).toContain(shown);
  expect(open).not.toContain("LEAK");
  const { biography, privateNotes } = npcFromNote(schema, parseNote("X.md", body), () => undefined).npc;
  expect(biography).toContain("Manner");
  expect(biography).not.toMatch(/LEAK|Haunts|Bar/);
  expect(privateNotes).toMatch(/LEAK[\s\S]*Bar/);
});

test("frontmatter is never run as code, and a byte-order mark does not add a second block", () => {
  (globalThis as any).ran = false;
  expect(() => parseNote("X.md", "---js\n(globalThis.ran = true, {})\n---\nx")).toThrow("JavaScript frontmatter");
  expect((globalThis as any).ran).toBe(false);
  expect(withUuid("\uFEFF---\ntype: npc\n---\nB", "Actor.1")).toBe("\uFEFF---\ntype: npc\nfoundry_uuid: Actor.1\n---\nB");
});

test("reading notes does not follow links out of the vault", async () => {
  const dir = mkdtempSync(join(tmpdir(), "outside-"));
  const vault = mkdtempSync(join(tmpdir(), "vault-"));
  writeFileSync(join(dir, "out.md"), "OUTSIDE");
  writeFileSync(join(vault, "in.md"), "INSIDE");
  symlinkSync(join(dir, "out.md"), join(vault, "ln.md"));
  symlinkSync(dir, join(vault, "d"));
  const read = (path: string) => readObsidianNotes({ paths: [path], include_content: true }, vault, 10, 100);
  await expect(read("ln.md")).rejects.toThrow("traversal");
  await expect(read("d/out.md")).rejects.toThrow("traversal");
  expect((await read("in.md")).notes[0]).toMatchObject({ path: "in.md", content: expect.stringContaining("INSIDE") });
});
