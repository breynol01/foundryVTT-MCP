import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { Confirmations } from "../src/safety.js";
import { loadGlossary } from "../src/wod5e/glossary.js";

test("creates a journal once, then rewrites only the pages that changed", async () => {
  const vault = mkdtempSync(join(tmpdir(), "glossary-"));
  const write = (terms: object[]) => writeFileSync(join(vault, "a.json"), JSON.stringify({ pack: { name: "vtm-glossary", label: "G" }, journal: "Skills", terms }));
  let entry: any;
  const calls: string[] = [];
  const bridge: any = {
    world: "vtm",
    request: async (cmd: string, args: any) => {
      calls.push(`${cmd} ${args.type ?? ""}`.trim());
      if (cmd === "world.info") return { packs: entry ? [{ id: "world.vtm-glossary" }] : [] };
      if (cmd === "doc.search") return { results: [{ uuid: "J", name: "Skills" }] };
      if (cmd === "doc.get") return { documents: [{ uuid: "J", data: structuredClone(entry) }] };
      if (cmd === "doc.create") {
        if (args.type === "JournalEntry") entry = { ...args.documents[0], pages: [] };
        const pages = args.type === "JournalEntry" ? args.documents[0].pages : args.documents;
        entry.pages.push(...pages.map((p: any) => ({ ...p, _id: p.name })));
        return { created: [] };
      }
      if (cmd === "doc.update") {
        for (const { uuid, changes } of args.updates) Object.assign(entry.pages.find((p: any) => `J.JournalEntryPage.${p._id}` === uuid), changes);
        return { results: args.updates.map(() => ({ ok: true })) };
      }
      return {};
    },
  };
  const load = (token?: string) => loadGlossary(bridge, vault, ["a.json"], confirmations, token, vault) as Promise<any>;
  const confirmations = new Confirmations();
  const term = (name: string, text = "<p>x</p>", aliases: string[] = []) => ({ name, text, aliases, page: "1" });

  write([term("Brawl"), term("Occult")]);
  expect((await load()).loaded[0]).toMatchObject({ created: 2, updated: 0 });
  expect(entry.flags["foundry-mcp"].glossary).toBe(true);

  write([term("Brawl"), term("Occult", "<p>y</p>"), term("Drive")]);
  const second = await load();
  expect(second.loaded[0]).toMatchObject({ created: 1, updated: 1 });
  expect(second.backup).toBeTruthy();
  expect(entry.pages.map((p: any) => [p.name, p.text.content])).toEqual([["Brawl", "<p>x</p>"], ["Occult", "<p>y</p>"], ["Drive", "<p>x</p>"]]);

  calls.length = 0;
  expect((await load()).loaded[0]).toMatchObject({ created: 0, updated: 0 });
  expect(calls).not.toContain("doc.update");

  const many = Array.from({ length: 11 }, (_, i) => term(`T${i}`));
  write(many);
  expect((await load()).loaded[0].notInFile).toEqual(["Brawl", "Occult", "Drive"]);
  write(many.map((t) => ({ ...t, text: "<p>new</p>" })));
  const preview = await load();
  expect(preview.confirmationRequired).toBe(true);
  expect((await load(preview.confirmationToken)).loaded[0].updated).toBe(11);

  write([term("Brawl"), term("Fight", "<p>x</p>", ["Brawl"])]);
  await expect(load()).rejects.toThrow("defined twice");
});

test("a file can keep its pages out of the tooltips", async () => {
  const vault = mkdtempSync(join(tmpdir(), "rules-"));
  const created: any[] = [];
  const bridge: any = { world: "vtm", request: async (cmd: string, args: any) => (cmd === "world.info" ? { packs: [] } : cmd === "doc.create" ? (created.push(args), { created: [] }) : {}) };
  const file = (name: string, journal: string, tooltips: boolean) => writeFileSync(join(vault, name), JSON.stringify({ pack: { name: "vtm-rules", label: "R" }, journal, tooltips, terms: [{ name: "Frenzy", text: "<p>x</p>" }] }));
  file("rules.json", "Rules", false);
  file("terms.json", "Terms", true);
  await loadGlossary(bridge, vault, ["rules.json", "terms.json"], new Confirmations(), undefined, vault);
  expect(created.map((c) => c.documents[0].flags["foundry-mcp"].glossary)).toEqual([false, true]);
});
