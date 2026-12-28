// @vitest-environment jsdom
import { beforeEach, expect, test } from "vitest";
// @ts-ignore plain JS module shipped to Foundry
import { addTooltips, onRenderWindow, refreshTerms, tooltipStatus } from "../../foundry-mcp/scripts/tooltips.js";

const g = globalThis as any;
const page = (name: string, content: string, aliases: string[] = []) => ({ name, text: { content }, flags: { "foundry-mcp": { term: { aliases, book: "Core", page: "155" } } } });
const item = (type: string, name: string, description: string) => ({ type, name, visible: true, system: { description, source: { book: "Core", page: "184" } } });

beforeEach(async () => {
  const glossary = { flags: { "foundry-mcp": { glossary: true } }, pages: [page("Strength", "<p>Lifting</p>"), page("Performance", "<p>Arts</p>"), page("Blood Potency", "<p>Power</p>"), page("Rouse Check", "<p>Roll one die</p>", ["Rouse Checks"])] };
  const plain = { flags: {}, pages: [page("Prince", "<p>Not a rule</p>")] };
  g.game = {
    journal: [],
    items: [item("feature", "Fame", "<p>Known</p>"), item("feature", "Performance", "<p>Wrong one</p>"), item("feature", "New merit", "")],
    packs: [{ documentName: "JournalEntry", visible: true, getIndex: async () => [glossary, plain], getDocuments: async () => [glossary, plain] }],
  };
  await refreshTerms();
});
const make = (html: string) => {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root;
};
const tips = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>("[data-tooltip-html]")].map((e) => e.textContent!.trim());

test("a clickable label gets the tooltip itself and keeps its structure, so clicking still rolls", () => {
  const root = make('<label data-action="roll" data-attribute="strength" title="Strength">Strength</label>');
  addTooltips(root);
  const label = root.querySelector<HTMLElement>("label")!;
  expect(label.children.length).toBe(0);
  expect(label.dataset.tooltipHtml).toContain("Lifting");
  expect(label.dataset.tooltipHtml).toContain("Core p. 155");
  expect(label.hasAttribute("title")).toBe(false);
  // Foundry 13 shows the aria-label instead of the HTML when an empty data-tooltip is present.
  expect(label.hasAttribute("data-tooltip")).toBe(false);
});

test("every keyword in running text is explained, and the text itself is unchanged", () => {
  const root = make("<p>Specialty: Performance or Strength. Make two Rouse Checks at Blood Potency 2. Fame (•••)</p>");
  const before = root.textContent;
  addTooltips(root);
  addTooltips(root);
  expect(tips(root)).toEqual(["Performance", "Strength", "Rouse Checks", "Blood Potency", "Fame"]);
  expect(root.textContent).toBe(before);
  expect(root.querySelector<HTMLElement>(".foundry-mcp-term")!.dataset.tooltipHtml).toContain("Arts");
});

test("leaves editors, inputs, partial words and unknown names alone", () => {
  const html = '<prose-mirror><p>Strength</p></prose-mirror><div contenteditable="true">Fame</div><select><option>Strength</option></select><p>Strengthen the Famed strength, New merit, Prince</p><header class="window-header">Fame</header>';
  const root = make(html);
  addTooltips(root);
  expect(root.innerHTML).toBe(html);
});

test("an ordinary-word term is explained as a label, not inside a sentence; gear is explained too", async () => {
  g.game.items.push({ ...item("power", "Mask", "<p>False identity</p>"), flags: { "foundry-mcp": { labelOnly: true } } }, item("weapon", "Broadsword", "<p>Damage +3</p>"));
  await refreshTerms();
  const root = make("<label>Mask</label><strong>Mask:</strong><p>Mask your scent with a Broadsword.</p>");
  addTooltips(root);
  expect(tips(root)).toEqual(["Mask", "Mask:", "Broadsword"]);
});

test("a long entry shows only the part above its divider, and still its bane", async () => {
  const clan = item("clan", "Brujah", "<p>Rebels</p><hr /><p>Long history</p>");
  g.game.items.push({ ...clan, system: { ...clan.system, bane: "<p>Rage</p>" } });
  await refreshTerms();
  const root = make("<p>Brujah</p>");
  addTooltips(root);
  expect(root.innerHTML).toMatch(/Rebels.*Rage/);
  expect(root.innerHTML).not.toContain("Long history");
});

test("reports what is live", () => {
  const root = make("<p>Fame</p>");
  document.body.append(root);
  addTooltips(root);
  expect(tooltipStatus()).toEqual({ keywords: 6, onScreen: 1 });
  root.remove();
});

test("only touches game windows", () => {
  const sheet = make("<p>Fame</p>");
  onRenderWindow({ element: sheet }, sheet);
  expect(tips(sheet)).toEqual([]);
  sheet.className = "application wod5e";
  onRenderWindow({ element: sheet }, sheet);
  expect(tips(sheet)).toEqual(["Fame"]);
});

test("a keyword on a line of its own does not take over the lines around it", () => {
  const root = make("<p>Fame<br>Strength is good<br>more</p><div>Fame <span>and more</span></div>");
  addTooltips(root);
  expect(tips(root)).toEqual(["Fame", "Strength", "Fame"]);
  expect(root.querySelector("p")!.dataset.tooltipHtml).toBeUndefined();
});

test("players never see hidden pages or secret blocks in a tooltip", async () => {
  const hidden = { ...page("Hidden", "<p>no</p>"), testUserPermission: () => false };
  const shown = { ...page("Shown", '<p>yes</p><section class="secret"><p>LEAK</p></section><section class="secret revealed">told</section>'), testUserPermission: () => true };
  g.game.journal = [{ visible: true, flags: { "foundry-mcp": { glossary: true } }, pages: [hidden, shown] }];
  g.game.user = { isGM: false };
  await refreshTerms();
  const root = make("<p>Hidden</p><p>Shown</p>");
  addTooltips(root);
  expect(tips(root)).toEqual(["Shown"]);
  expect(root.innerHTML).toContain("told");
  expect(root.innerHTML).not.toContain("LEAK");
});
